import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Briefcase,
  Calendar,
  Camera,
  CheckCircle2,
  ExternalLink,
  Globe,
  Mail,
  MapPin,
  MessageCircle,
  Navigation,
  Phone,
  PhoneCall,
  Plus,
  QrCode,
  Search,
  Share2,
  Trash2,
  Video,
} from 'lucide-react';
import { QrHandshakeModal } from '../components/QrHandshakeModal';
import {
  apiFetch,
  clearDraft,
  compressPhotoUnder200KB,
  loadDraft,
  saveDraft,
} from '../lib/api';
import { downloadIcsEvent } from '../lib/ics';
import { apiFetchWithOfflineQueue, isQueuedResult } from '../lib/offlineQueue';
import { useToast } from '../components/ToastConfirm';
import type {
  AccessType,
  CallOutcome,
  CallRecord,
  Company,
  CompanyClass,
  CompanyContact,
  CvVersion,
  CvViewRecord,
  HasDevelopers,
  HiringSignal,
  HiringStage,
  InterviewOutcome,
  InterviewRecord,
  InterviewStage,
  MessageLog,
  MessageTemplate,
  PipelineStatus,
  UserProfile,
  VisitOutcome,
  VisitRecord,
} from '../../shared/types';
import {
  ACCESS_TYPE_LABELS,
  CALL_OUTCOME_LABELS,
  COMMON_TECH_STACKS,
  HIRING_SIGNAL_LABELS,
  HIRING_STAGE_LABELS,
  INTERVIEW_OUTCOME_LABELS,
  INTERVIEW_STAGE_LABELS,
  JEDDAH_DISTRICTS,
  JEDDAH_HUB_BUILDINGS,
  PHONE_TYPE_LABELS,
  PIPELINE_LABELS,
  VISIT_OUTCOME_LABELS,
  classifySaudiPhone,
  formatRiyadhDateTime,
  normalizeSaudiPhone,
  renderTemplate,
} from '../../shared/utils';
import { CompanyPhase3Tools } from '../components/CompanyPhase3Tools';

interface DetailData {
  company: Company;
  contacts: CompanyContact[];
  calls: CallRecord[];
  visits: VisitRecord[];
  messages: MessageLog[];
  interviews?: InterviewRecord[];
  cv_views?: CvViewRecord[];
}

interface CompanyDetailPageProps {
  companyId: string;
  onBack: () => void;
}

type SubTab = 'overview' | 'call' | 'visit' | 'interview' | 'outreach';

// Lightweight module-level cache (60s TTL) to avoid re-fetching settings/templates/cvs on every company open
const SHARED_CACHE_TTL_MS = 60_000;
let sharedCache: {
  fetchedAt: number;
  profile: UserProfile;
  templates: MessageTemplate[];
  cvs: CvVersion[];
} | null = null;

function pickTemplateForStatus(
  templates: MessageTemplate[],
  status: PipelineStatus,
  hiringStage?: HiringStage
): MessageTemplate | undefined {
  if (hiringStage === 'interview') {
    const t = templates.find((x) => x.stage === 'interview_confirm') ?? templates.find((x) => x.stage === 'after_interview');
    if (t) return t;
  }
  if (hiringStage === 'tech_test') {
    const t = templates.find((x) => x.stage === 'tech_test_submit');
    if (t) return t;
  }
  const desiredStage =
    status === 'visited'
      ? 'after_visit'
      : status === 'follow_up'
        ? 'follow_up'
        : status === 'called' || status === 'visit_scheduled'
          ? 'after_call'
          : 'first_contact';
  return templates.find((t) => t.stage === desiredStage) ?? templates[0];
}

export function CompanyDetailPage({ companyId, onBack }: CompanyDetailPageProps) {
  const { confirm, toastError } = useToast();
  const [data, setData] = useState<DetailData | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [cvs, setCvs] = useState<CvVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<SubTab>('overview');
  const [toast, setToast] = useState<string | null>(null);
  const [postCallSuggestion, setPostCallSuggestion] = useState<{ label: string; tab: SubTab } | null>(null);

  // Add Contact form
  const [showAddContact, setShowAddContact] = useState(false);
  const [ctForm, setCtForm] = useState({
    contact_type: 'phone',
    value: '',
    owner_name: '',
    owner_role: '',
    linkedin_url: '',
    whatsapp_consent: false,
  });

  // Editable overview fields with explicit Save button
  const [infoForm, setInfoForm] = useState({ specialty: '', address: '', notes: '' });
  const [infoDirty, setInfoDirty] = useState(false);
  const [infoSaving, setInfoSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [showQr, setShowQr] = useState(false);

  // Call form (draft preserved offline)
  const [callForm, setCallForm] = useState(() =>
    loadDraft(`call:${companyId}`, {
      contact_id: '',
      outcome: 'visit_welcomed' as CallOutcome,
      contact_person: '',
      contact_role: '',
      appointment_at: '',
      whatsapp_consent: false,
      notes: '',
    })
  );

  // Visit form (draft preserved offline)
  const [visitForm, setVisitForm] = useState(() =>
    loadDraft(`visit:${companyId}`, {
      outcome: 'interested' as VisitOutcome,
      met_person: '',
      met_role: '',
      tech_stack: '',
      cv_handed: true,
      notes: '',
      follow_up_date: '',
      photo_data: '',
    })
  );

  // Interview form (supports adding & editing existing interview)
  const [editingInterviewId, setEditingInterviewId] = useState<string | null>(null);
  const [ivForm, setIvForm] = useState({
    stage: 'hr' as InterviewStage,
    scheduled_at: '',
    meeting_url: '',
    location: '',
    interviewers: '',
    salary_range: '',
    outcome: 'scheduled' as InterviewOutcome,
    feedback: '',
    notes: '',
  });

  // Outreach form
  const [outChannel, setOutChannel] = useState<'whatsapp' | 'email'>('whatsapp');
  const [outContactId, setOutContactId] = useState('');
  const [outTemplateId, setOutTemplateId] = useState('');
  const [outCvId, setOutCvId] = useState('');
  const [outContactName, setOutContactName] = useState('');
  const [outActivity, setOutActivity] = useState('');
  const [outSubject, setOutSubject] = useState('');
  const [outBody, setOutBody] = useState('');
  const [outMissing, setOutMissing] = useState<string[]>([]);

  const showToast = (msg: string, durationMs = 3000) => {
    setToast(msg);
    setTimeout(() => setToast(null), durationMs);
  };

  const loadAll = async (forceRefreshShared = false) => {
    setLoading(true);
    setError(null);
    try {
      const now = Date.now();
      const cacheFresh = !forceRefreshShared && sharedCache && now - sharedCache.fetchedAt < SHARED_CACHE_TTL_MS;

      const detailPromise = apiFetch<DetailData>(`/api/companies/${companyId}`);
      const [detail, shared] = cacheFresh && sharedCache
        ? [await detailPromise, sharedCache]
        : await Promise.all([
            detailPromise,
            Promise.all([
              apiFetch<{ profile: UserProfile }>('/api/settings'),
              apiFetch<{ templates: MessageTemplate[] }>('/api/templates'),
              apiFetch<{ cvs: CvVersion[] }>('/api/cvs'),
            ]).then(([s, t, cv]) => {
              const entry = { fetchedAt: Date.now(), profile: s.profile, templates: t.templates, cvs: cv.cvs };
              sharedCache = entry;
              return entry;
            }),
          ]);

      setData(detail);
      setProfile(shared.profile);
      setTemplates(shared.templates);
      setCvs(shared.cvs);
      setInfoForm({
        specialty: detail.company.specialty ?? '',
        address: detail.company.address ?? '',
        notes: detail.company.notes ?? '',
      });
      setInfoDirty(false);

      // Set sensible defaults for outreach (auto-pick template matching pipeline_status)
      const defaultCv =
        shared.cvs.find((x) => x.is_default === 1 && x.is_revoked === 0) ??
        shared.cvs.find((x) => x.is_revoked === 0);
      if (defaultCv) setOutCvId((cur) => cur || defaultCv.id);
      const suggestedTpl = pickTemplateForStatus(shared.templates, detail.company.pipeline_status, detail.company.hiring_stage);
      if (suggestedTpl) setOutTemplateId((cur) => cur || suggestedTpl.id);
      setOutActivity((cur) => cur || detail.company.specialty || detail.company.category || 'تقنية المعلومات');

      const firstMobile =
        detail.contacts.find((c) => c.contact_type === 'phone' && c.phone_type === 'mobile') ??
        detail.contacts.find((c) => c.contact_type === 'phone');
      const firstEmail = detail.contacts.find((c) => c.contact_type === 'email');
      if (firstMobile) {
        setCallForm((f) => ({ ...f, contact_id: f.contact_id || firstMobile.id }));
        setOutContactId((cur) => cur || firstMobile.id);
        if (firstMobile.owner_name) setOutContactName((cur) => cur || firstMobile.owner_name || '');
      } else if (firstEmail) {
        // Auto-select Email when company has no phone number
        setOutChannel('email');
        setOutContactId((cur) => cur || firstEmail.id);
        if (firstEmail.owner_name) setOutContactName((cur) => cur || firstEmail.owner_name || '');
      }
      // Fallback recipient name from last visit/call person if still empty
      const lastPerson =
        detail.visits.find((v) => v.met_person?.trim())?.met_person ??
        detail.calls.find((cl) => cl.contact_person?.trim())?.contact_person ??
        '';
      if (lastPerson) setOutContactName((cur) => cur || lastPerson);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات الشركة');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId]);

  useEffect(() => { saveDraft(`call:${companyId}`, callForm); }, [companyId, callForm]);
  useEffect(() => { saveDraft(`visit:${companyId}`, visitForm); }, [companyId, visitForm]);

  // Re-render template preview whenever template / variables change
  useEffect(() => {
    if (!data) return;
    const tpl = templates.find((t) => t.id === outTemplateId);
    if (!tpl) return;
    const cv = cvs.find((x) => x.id === outCvId && x.is_revoked === 0);
    const cvLink = cv
      ? `${window.location.origin}/cv/${cv.share_token}?c=${encodeURIComponent(companyId)}`
      : '';
    const vars = {
      contact_name: outContactName,
      company_name: data.company.name_display,
      activity: outActivity,
      my_name: profile?.name ?? '',
      cv_link: cvLink,
      github: profile?.github ?? '',
      linkedin: profile?.linkedin ?? '',
      phone: profile?.phone ?? '',
      tech_stack: data.company.detected_tech_stack ?? '',
      district: data.company.district ?? '',
      hub_building: data.company.hub_building ?? '',
      referred_by: data.company.referred_by ?? '',
    };
    const renderedBody = renderTemplate(tpl.body, vars);
    const renderedSubj = tpl.subject ? renderTemplate(tpl.subject, vars) : { text: '', missingVars: [] };
    setOutBody(renderedBody.text);
    setOutSubject(renderedSubj.text);
    setOutMissing(Array.from(new Set([...renderedBody.missingVars, ...renderedSubj.missingVars])));
  }, [outTemplateId, outCvId, outContactName, outActivity, data, templates, cvs, profile, companyId]);

  const patchCompany = async (patch: Record<string, unknown>, msg?: string) => {
    try {
      const res = await apiFetchWithOfflineQueue<{ company: Company }>(`/api/companies/${companyId}`, {
        method: 'PATCH',
        offlineLabel: 'تحديث بيانات الشركة',
        body: JSON.stringify(patch),
      });
      if (isQueuedResult(res)) {
        setData((prev) => (prev ? { ...prev, company: { ...prev.company, ...patch } as Company } : prev));
        showToast('تم حفظ العملية في طابور المزامنة — ستُرفع تلقائياً عند عودة الاتصال', 4000);
      } else {
        setData((prev) => (prev ? { ...prev, company: res.company } : prev));
        if (msg) showToast(msg);
      }
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'فشل التحديث');
    }
  };

  const handleSaveMyLocation = () => {
    if (!navigator.geolocation) {
      toastError('المتصفح لا يدعم تحديد الموقع');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        await patchCompany(
          {
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
            coords_source: 'gps_visit',
            last_verified: new Date().toISOString(),
          },
          'تم حفظ موقعك الحالي كموقع الشركة ✓'
        );
      },
      () => toastError('تعذر الحصول على الموقع الحالي')
    );
  };

  const handleAddContact = async () => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      const res = await apiFetchWithOfflineQueue(`/api/companies/${companyId}/contacts`, {
        method: 'POST',
        offlineLabel: 'إضافة جهة اتصال',
        body: JSON.stringify(ctForm),
      });
      setCtForm({ contact_type: 'phone', value: '', owner_name: '', owner_role: '', linkedin_url: '', whatsapp_consent: false });
      setShowAddContact(false);
      if (isQueuedResult(res)) {
        showToast('تم حفظ العملية في طابور المزامنة — ستُرفع تلقائياً عند عودة الاتصال', 4000);
      } else {
        await loadAll();
        showToast('تمت إضافة جهة الاتصال ✓');
      }
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'فشل إضافة جهة الاتصال');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteContact = async (contactId: string) => {
    if (!(await confirm({ title: 'حذف جهة الاتصال', message: 'حذف جهة الاتصال هذه؟', confirmText: 'حذف', danger: true }))) return;
    try {
      await apiFetch(`/api/companies/${companyId}/contacts/${contactId}`, { method: 'DELETE' });
      await loadAll();
      showToast('تم حذف جهة الاتصال ✓');
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'فشل حذف جهة الاتصال');
    }
  };

  const handleToggleConsent = async (contactId: string, nextValue: boolean) => {
    try {
      await apiFetch(`/api/companies/${companyId}/contacts/${contactId}`, {
        method: 'PATCH',
        body: JSON.stringify({ whatsapp_consent: nextValue }),
      });
      await loadAll();
      showToast(nextValue ? 'تم توثيق موافقة واتساب ✓' : 'تم إلغاء موافقة واتساب');
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذر تحديث الموافقة');
    }
  };

  const handleCopyAndLogOutreach = async () => {
    if (!data || actionBusy) return;
    setActionBusy(true);
    try {
      await navigator.clipboard.writeText(outBody);
      const ct = data.contacts.find((x) => x.id === outContactId);
      await apiFetchWithOfflineQueue(`/api/companies/${companyId}/messages`, {
        method: 'POST',
        offlineLabel: 'نسخ وتسجيل رسالة',
        body: JSON.stringify({
          contact_id: ct?.id ?? null,
          channel: outChannel,
          recipient: ct?.value ?? data.company.name_display,
          template_id: outTemplateId || null,
          cv_id: outCvId || null,
          subject: outChannel === 'email' ? outSubject : null,
          body: outBody,
          consent_present: ct?.whatsapp_consent === 1,
        }),
      });
      await loadAll();
      showToast('تم نسخ الرسالة وتسجيلها في السجل ✓');
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذر النسخ أو التسجيل');
    } finally {
      setActionBusy(false);
    }
  };

  const handleLogCall = async () => {
    if (actionBusy) return;
    setActionBusy(true);
    const loggedOutcome = callForm.outcome;
    // Convert naive datetime-local (Riyadh UTC+3) to proper UTC ISO string so /today never drifts 3h
    let appointmentIso = callForm.appointment_at;
    if (appointmentIso && !appointmentIso.endsWith('Z') && !/[+-]\d{2}:\d{2}$/.test(appointmentIso)) {
      const parsed = new Date(`${appointmentIso}:00+03:00`);
      if (!Number.isNaN(parsed.getTime())) appointmentIso = parsed.toISOString();
    }
    try {
      const res = await apiFetchWithOfflineQueue(`/api/companies/${companyId}/calls`, {
        method: 'POST',
        offlineLabel: 'تسجيل مكالمة',
        body: JSON.stringify({ ...callForm, appointment_at: appointmentIso }),
      });
      clearDraft(`call:${companyId}`);
      setCallForm({
        contact_id: callForm.contact_id,
        outcome: 'visit_welcomed',
        contact_person: '',
        contact_role: '',
        appointment_at: '',
        whatsapp_consent: false,
        notes: '',
      });
      if (loggedOutcome === 'send_email') {
        const afterCallTpl = templates.find((t) => t.stage === 'after_call');
        if (afterCallTpl) setOutTemplateId(afterCallTpl.id);
        setPostCallSuggestion({ label: 'طلبوا إرسال إيميل — اضغط لإرسال السيرة الذاتية الآن (قالب بعد المكالمة)', tab: 'outreach' });
      } else if (loggedOutcome === 'visit_welcomed') {
        setPostCallSuggestion({ label: 'رحّبوا بالزيارة! اضغط هنا عند وصولك لتسجيل الزيارة فوراً', tab: 'visit' });
      } else if (loggedOutcome === 'no_openings') {
        setPostCallSuggestion({
          label: 'لا شواغر اليوم = خطوة أقرب للفرصة الصح! اضغط هنا لو حبيت ترسل رسالة لطيفة لطلب ترشيح أو حفظ سيرتك.',
          tab: 'outreach',
        });
      } else {
        setPostCallSuggestion(null);
      }
      setSubTab('overview');
      if (isQueuedResult(res)) {
        showToast('تم حفظ العملية في طابور المزامنة — ستُرفع تلقائياً عند عودة الاتصال', 4000);
      } else {
        await loadAll();
        showToast('تم تسجيل المكالمة ✓');
      }
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'فشل تسجيل المكالمة');
    } finally {
      setActionBusy(false);
    }
  };

  const handlePhotoUpload = async (file: File) => {
    try {
      const dataUrl = await compressPhotoUnder200KB(file);
      setVisitForm((prev) => ({ ...prev, photo_data: dataUrl }));
    } catch {
      toastError('تعذر ضغط الصورة');
    }
  };

  const handleLogVisit = async () => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      const res = await apiFetchWithOfflineQueue(`/api/companies/${companyId}/visits`, {
        method: 'POST',
        offlineLabel: 'تسجيل زيارة',
        body: JSON.stringify(visitForm),
      });
      clearDraft(`visit:${companyId}`);
      setVisitForm({
        outcome: 'interested',
        met_person: '',
        met_role: '',
        tech_stack: '',
        cv_handed: true,
        notes: '',
        follow_up_date: '',
        photo_data: '',
      });
      const afterVisitTpl = templates.find((t) => t.stage === 'after_visit');
      if (afterVisitTpl) setOutTemplateId(afterVisitTpl.id);
      if (visitForm.met_person.trim()) setOutContactName(visitForm.met_person.trim());
      setPostCallSuggestion({
        label: 'تم تسجيل الزيارة! اضغط لإرسال رسالة شكر مع السيرة الذاتية (قالب بعد الزيارة)',
        tab: 'outreach',
      });
      setSubTab('overview');
      if (isQueuedResult(res)) {
        showToast('تم حفظ العملية في طابور المزامنة — ستُرفع تلقائياً عند عودة الاتصال', 4000);
      } else {
        await loadAll();
        showToast('تم تسجيل الزيارة ✓');
      }
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'فشل تسجيل الزيارة');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSendOutreach = async () => {
    if (!data) return;
    if (
      data.company.do_not_contact === 1 &&
      !(await confirm({
        title: 'تحذير: عدم التواصل',
        message: 'هذه الشركة مُعلّمة بـ «عدم التواصل». هل تريد بالتأكيد تجاوز المنع وإرسال الرسالة؟',
        confirmText: 'تجاوز وإرسال',
        danger: true,
      }))
    ) {
      return;
    }
    // Block sending if any variable placeholder remains empty
    if (outMissing.length > 0 || /\{(contact_name|company_name|activity|my_name|cv_link|github|linkedin|phone)\}/.test(outBody)) {
      toastError('لا يمكن الإرسال: توجد متغيرات فارغة في الرسالة (تأكد من اسمك، اسم الشخص، النشاط، ورابط السيرة الذاتية).');
      return;
    }
    const ct = data.contacts.find((x) => x.id === outContactId);
    if (!ct) {
      toastError('يرجى اختيار رقم هاتف أو بريد إلكتروني أولاً');
      return;
    }

    try {
      // Log message in D1 first (or queue if offline)
      const res = await apiFetchWithOfflineQueue(`/api/companies/${companyId}/messages`, {
        method: 'POST',
        offlineLabel: 'تسجيل رسالة تواصل',
        body: JSON.stringify({
          contact_id: ct.id,
          channel: outChannel,
          recipient: ct.value,
          template_id: outTemplateId || null,
          cv_id: outCvId || null,
          subject: outChannel === 'email' ? outSubject : null,
          body: outBody,
          consent_present: ct.whatsapp_consent === 1,
        }),
      });

      // Open wa.me or mailto: so user reviews/sends manually (never automated/bulk)
      if (outChannel === 'whatsapp') {
        const digits = ct.value.replace(/\D+/g, '');
        window.open(`https://wa.me/${digits}?text=${encodeURIComponent(outBody)}`, '_blank', 'noopener,noreferrer');
      } else {
        window.location.href = `mailto:${encodeURIComponent(ct.value)}?subject=${encodeURIComponent(outSubject)}&body=${encodeURIComponent(outBody)}`;
      }
      if (isQueuedResult(res)) {
        showToast('تم حفظ العملية في طابور المزامنة — ستُرفع تلقائياً عند عودة الاتصال', 4000);
      } else {
        await loadAll();
        showToast('تم تسجيل الرسالة وفتح تطبيق المراسلة ✓');
      }
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'فشل تسجيل الرسالة');
    }
  };

  const handleShareCvFile = async () => {
    const cv = cvs.find((x) => x.id === outCvId && x.is_revoked === 0);
    if (!cv) return;
    const publicUrl = `${window.location.origin}/cv/${cv.share_token}?c=${encodeURIComponent(companyId)}`;
    try {
      // Use ?self=1 so fetching the file to attach does not count as a recruiter view
      const res = await fetch(`${window.location.origin}/cv/${cv.share_token}?self=1`);
      const blob = await res.blob();
      const file = new File([blob], cv.filename, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: cv.label, files: [file] });
      } else if (navigator.share) {
        await navigator.share({ title: cv.label, url: publicUrl });
      }
    } catch { /* cancelled */ }
  };

  if (loading) return <div className="h-48 rounded-2xl bg-white dark:bg-stone-900 animate-pulse" />;
  if (error || !data) {
    return (
      <div className="space-y-3">
        <button type="button" onClick={onBack} className="touch-target inline-flex items-center gap-1.5 text-sm text-teal-700">
          <ArrowRight className="w-4 h-4" /> العودة للشركات
        </button>
        <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-sm">{error || 'الشركة غير موجودة'}</div>
      </div>
    );
  }

  const { company, contacts, calls, visits, messages } = data;
  const phones = contacts.filter((c) => c.contact_type === 'phone');
  const emails = contacts.filter((c) => c.contact_type === 'email');
  const selectedOutContact = contacts.find((c) => c.id === outContactId);
  const ctPreviewNorm = ctForm.contact_type === 'phone' && ctForm.value ? normalizeSaudiPhone(ctForm.value) : null;
  const ctPreviewType = ctPreviewNorm ? classifySaudiPhone(ctPreviewNorm) : null;

  // Render Call Script with user profile & company activity
  const callScriptText = (profile?.call_script ?? '')
    .replace(/\{my_name\}/g, profile?.name || '[اسمك]')
    .replace(/\{company_name\}/g, company.name_display)
    .replace(/\{activity\}/g, company.specialty || company.category || 'تقنية المعلومات');

  const searchQuery = encodeURIComponent(`${company.name_display} جدة`);

  return (
    <div className="space-y-4">
      {toast && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-teal-700 text-white text-sm font-medium shadow-lg">
          {toast}
        </div>
      )}

      {/* Top Back + Actions */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="touch-target px-3 rounded-xl hover:bg-stone-100 dark:hover:bg-stone-800 inline-flex items-center gap-1.5 text-sm font-medium"
        >
          <ArrowRight className="w-4 h-4" />
          <span>الشركات</span>
        </button>
        <button
          type="button"
          onClick={() => patchCompany({ do_not_contact: company.do_not_contact ? 0 : 1 }, company.do_not_contact ? 'تم إلغاء عدم التواصل' : 'تم تفعيل عدم التواصل')}
          className={`touch-target px-3 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 border ${
            company.do_not_contact
              ? 'bg-red-600 text-white border-red-600'
              : 'border-stone-200 dark:border-stone-800 text-stone-600 dark:text-stone-300'
          }`}
        >
          <Ban className="w-3.5 h-3.5" />
          <span>{company.do_not_contact ? 'ممنوع التواصل ✓' : 'عدم التواصل'}</span>
        </button>
      </div>

      {/* Company Header Card */}
      <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-4">
        <div className="space-y-1">
          <h2 className="text-xl font-bold leading-snug">{company.name_display}</h2>
          <p className="text-xs text-stone-500 dark:text-stone-400">
            {company.category || 'شركة تقنية'} {company.district ? `· حي ${company.district}` : ''} {company.cr_number ? `· س.ت ${company.cr_number}` : ''}
          </p>
        </div>

        {/* Pipeline + Class + Has Developers quick controls */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div>
            <label className="block text-[11px] text-stone-500 mb-1">مرحلة التواصل</label>
            <select
              value={company.pipeline_status}
              onChange={(e) => patchCompany({ pipeline_status: e.target.value as PipelineStatus }, 'تم تحديث المرحلة')}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm font-medium"
            >
              {Object.entries(PIPELINE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-stone-500 mb-1">التصنيف (تجاوز يدوي)</label>
            <select
              value={company.company_class}
              onChange={(e) => patchCompany({ company_class: e.target.value as CompanyClass }, 'تم تحديث التصنيف')}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm font-medium"
            >
              <option value="A">فئة A (مطورون / برمجيات)</option>
              <option value="B">فئة B (تحتاج تأكيد)</option>
              <option value="excluded">مستبعدة (مخفية)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-stone-500 mb-1">هل لديهم مطورون؟</label>
            <select
              value={company.has_developers}
              onChange={(e) => patchCompany({ has_developers: e.target.value as HasDevelopers }, 'تم التحديث')}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm font-medium"
            >
              <option value="unknown">غير معروف</option>
              <option value="yes">نعم — لديهم مطورون</option>
              <option value="no">لا يوجد مطورون</option>
            </select>
          </div>
        </div>

        {/* Location + Website + 1-Tap Smart Search Links */}
        <div className="flex flex-wrap gap-2 pt-1">
          {company.lat !== null && company.lng !== null && (
            <a
              href={`https://www.google.com/maps/dir/?api=1&destination=${company.lat},${company.lng}`}
              target="_blank"
              rel="noreferrer"
              className="touch-target px-3.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Navigation className="w-4 h-4" />
              <span>اتجاهات Google Maps</span>
            </a>
          )}
          <button
            type="button"
            onClick={() => setShowQr(true)}
            className="touch-target px-3.5 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 text-xs font-bold inline-flex items-center gap-1.5"
          >
            <QrCode className="w-4 h-4" />
            <span>بطاقتي QR</span>
          </button>
          <button
            type="button"
            onClick={handleSaveMyLocation}
            className="touch-target px-3.5 rounded-xl border border-stone-200 dark:border-stone-800 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-stone-50 dark:hover:bg-stone-800"
          >
            <MapPin className="w-4 h-4 text-teal-700" />
            <span>حفظ موقعي كموقع الشركة</span>
          </button>
          {company.website && (
            <a
              href={company.website.startsWith('http') ? company.website : `https://${company.website}`}
              target="_blank"
              rel="noreferrer"
              className="touch-target px-3.5 rounded-xl border border-stone-200 dark:border-stone-800 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Globe className="w-4 h-4" />
              <span>الموقع</span>
            </a>
          )}
          {/* Smart Search Links (zero scraping!) */}
          <a
            href={`https://www.google.com/search?q=${searchQuery}`}
            target="_blank"
            rel="noreferrer"
            className="touch-target px-3 rounded-xl bg-stone-100 dark:bg-stone-800 text-xs inline-flex items-center gap-1"
          >
            <Search className="w-3.5 h-3.5" />
            <span>بحث Google</span>
            <ExternalLink className="w-3 h-3 opacity-60" />
          </a>
          <a
            href={`https://www.linkedin.com/search/results/companies/?keywords=${encodeURIComponent(company.name_display)}`}
            target="_blank"
            rel="noreferrer"
            className="touch-target px-3 rounded-xl bg-stone-100 dark:bg-stone-800 text-xs inline-flex items-center gap-1"
          >
            <span>LinkedIn</span>
            <ExternalLink className="w-3 h-3 opacity-60" />
          </a>
        </div>
      </div>

      {/* Action Sub-Tabs */}
      <div className="grid grid-cols-5 gap-1 p-1 rounded-2xl bg-stone-200/70 dark:bg-stone-900 border border-stone-200 dark:border-stone-800">
        {[
          { id: 'overview', label: 'التفاصيل', icon: MapPin },
          { id: 'call', label: 'مكالمة', icon: PhoneCall },
          { id: 'visit', label: 'زيارة', icon: CheckCircle2 },
          { id: 'interview', label: 'مقابلة', icon: Briefcase },
          { id: 'outreach', label: 'رسالة', icon: MessageCircle },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as SubTab)}
              className={`touch-target rounded-xl text-[11px] sm:text-sm font-medium flex items-center justify-center gap-1 transition-colors ${
                subTab === t.id
                  ? 'bg-white dark:bg-stone-800 text-teal-700 dark:text-teal-300 shadow-xs'
                  : 'text-stone-600 dark:text-stone-400'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Smart post-call jump banner */}
      {postCallSuggestion && (
        <div className="p-3 rounded-2xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 flex flex-wrap items-center justify-between gap-2 text-xs text-teal-900 dark:text-teal-200">
          <span className="font-medium">{postCallSuggestion.label}</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setSubTab(postCallSuggestion.tab);
                setPostCallSuggestion(null);
              }}
              className="px-3 py-1.5 rounded-xl bg-teal-700 text-white font-medium"
            >
              انتقل الآن
            </button>
            <button
              type="button"
              onClick={() => setPostCallSuggestion(null)}
              className="px-2 py-1.5 text-stone-500"
            >
              إغلاق
            </button>
          </div>
        </div>
      )}

      {/* SUBTAB 1: OVERVIEW (Doorstep Brief + Contacts + Info + Timeline + Provenance) */}
      {subTab === 'overview' && (
        <div className="space-y-4">
          {/* Doorstep Pre-Visit & Hiring Brief (collapsible accordion on mobile) */}
          <details className="group rounded-2xl bg-teal-50/60 dark:bg-teal-950/20 border border-teal-200/80 dark:border-teal-900/60 overflow-hidden" open>
            <summary className="list-none cursor-pointer p-4 flex flex-wrap items-center justify-between gap-2 select-none">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-bold text-sm text-teal-900 dark:text-teal-200">
                  ملخص قبل الدخول ومسار التوظيف
                </h3>
                {company.hiring_stage && company.hiring_stage !== 'none' && (
                  <span className="text-[10px] px-2 py-0.5 rounded bg-purple-100 dark:bg-purple-950 text-purple-800 dark:text-purple-300 font-medium">
                    {HIRING_STAGE_LABELS[company.hiring_stage]}
                  </span>
                )}
                {company.access_type && company.access_type !== 'unknown' && (
                  <span className="text-[10px] px-2 py-0.5 rounded bg-white/80 dark:bg-stone-900 text-stone-600 dark:text-stone-300">
                    {ACCESS_TYPE_LABELS[company.access_type]}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {company.fit_score !== null && company.fit_score !== undefined && company.fit_score > 0 && (
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                      company.fit_score >= 60
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                        : company.fit_score >= 35
                        ? 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300'
                        : 'bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300'
                    }`}
                  >
                    ملاءمة {company.fit_score}
                  </span>
                )}
                {company.ats_platform && (
                  <span dir="ltr" className="text-[10px] px-2 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 font-medium">
                    {company.ats_platform}
                  </span>
                )}
                {company.has_mobile_app === 1 && (
                  <span className="text-[10px] px-2 py-0.5 rounded bg-cyan-50 dark:bg-cyan-950/70 text-cyan-700 dark:text-cyan-300 font-medium">
                    تطبيق جوال
                  </span>
                )}
                {company.linkedin_url && (
                  <a
                    href={company.linkedin_url.startsWith('http') ? company.linkedin_url : `https://${company.linkedin_url}`}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="px-2.5 py-1 rounded-lg bg-sky-700 text-white text-xs font-medium inline-flex items-center gap-1"
                  >
                    <span>LinkedIn</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                {company.whatsapp_url && (
                  <a
                    href={company.whatsapp_url.startsWith('http') ? company.whatsapp_url : `https://${company.whatsapp_url}`}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="px-2.5 py-1 rounded-lg bg-emerald-700 text-white text-xs font-medium inline-flex items-center gap-1"
                  >
                    <MessageCircle className="w-3 h-3" />
                    <span>واتساب الموقع</span>
                  </a>
                )}
                {company.careers_url && (
                  <a
                    href={company.careers_url.startsWith('http') ? company.careers_url : `https://${company.careers_url}`}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="px-2.5 py-1 rounded-lg bg-teal-700 text-white text-xs font-medium inline-flex items-center gap-1"
                  >
                    <span>صفحة الوظائف</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                <span className="text-xs text-teal-700 dark:text-teal-400 group-open:hidden">عرض ▾</span>
                <span className="text-xs text-teal-700 dark:text-teal-400 hidden group-open:inline">إخفاء ▴</span>
              </div>
            </summary>
            <div className="px-4 pb-4 space-y-3">
            {(company.score_reason || company.engineering_proof) && (
              <div className="p-2.5 rounded-xl bg-white/80 dark:bg-stone-900/70 border border-teal-200/60 dark:border-teal-900/50 text-xs space-y-1 text-stone-600 dark:text-stone-300">
                {company.score_reason && (
                  <div>
                    <span className="font-bold text-teal-800 dark:text-teal-300">سبب التقييم: </span>
                    <span>{company.score_reason}</span>
                  </div>
                )}
                {company.engineering_proof && (
                  <div>
                    <span className="font-bold text-teal-800 dark:text-teal-300">دليل الفريق التقني: </span>
                    <span>{company.engineering_proof}</span>
                  </div>
                )}
              </div>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <label className="block text-[11px] text-stone-500 mb-1">مرحلة التوظيف</label>
                <select
                  value={company.hiring_stage ?? 'none'}
                  onChange={(e) => patchCompany({ hiring_stage: e.target.value as HiringStage }, 'تم تحديث مرحلة التوظيف')}
                  className="w-full h-10 px-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs font-medium"
                >
                  {Object.entries(HIRING_STAGE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-stone-500 mb-1">سياسة الدخول</label>
                <select
                  value={company.access_type ?? 'unknown'}
                  onChange={(e) => patchCompany({ access_type: e.target.value as AccessType }, 'تم حفظ سياسة الدخول')}
                  className="w-full h-10 px-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs font-medium"
                >
                  {Object.entries(ACCESS_TYPE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-stone-500 mb-1">إشارة التوظيف</label>
                <select
                  value={company.hiring_signal ?? 'unknown'}
                  onChange={(e) => patchCompany({ hiring_signal: e.target.value as HiringSignal }, 'تم تحديث إشارة التوظيف')}
                  className="w-full h-10 px-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs font-medium"
                >
                  {Object.entries(HIRING_SIGNAL_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-stone-500 mb-1">البرج / المجمع</label>
                <select
                  value={company.hub_building ?? ''}
                  onChange={(e) => patchCompany({ hub_building: e.target.value }, 'تم حفظ المجمع')}
                  className="w-full h-10 px-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs"
                >
                  <option value="">غير محدد</option>
                  {JEDDAH_HUB_BUILDINGS.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                defaultValue={company.work_hours ?? ''}
                onBlur={(e) => {
                  if (e.target.value !== (company.work_hours ?? '')) patchCompany({ work_hours: e.target.value }, 'تم حفظ ساعات الدوام');
                }}
                placeholder="ساعات الدوام (مثلاً: أحد-خميس 9-5)"
                className="h-10 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs"
              />
              <input
                defaultValue={company.referred_by ?? ''}
                onBlur={(e) => {
                  if (e.target.value !== (company.referred_by ?? '')) patchCompany({ referred_by: e.target.value }, 'تم حفظ التوصية');
                }}
                placeholder="توصية من (Referral)..."
                className="h-10 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs"
              />
              <input
                dir="ltr"
                defaultValue={company.careers_url ?? ''}
                onBlur={(e) => {
                  if (e.target.value !== (company.careers_url ?? '')) patchCompany({ careers_url: e.target.value }, 'تم حفظ رابط الوظائف');
                }}
                placeholder="https://company.sa/careers"
                className="h-10 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs"
              />
            </div>
            {company.detected_tech_stack && (
              <div className="text-xs text-teal-900 dark:text-teal-200">
                <span className="font-semibold">التقنيات المكتشفة: </span>
                <span>{company.detected_tech_stack}</span>
              </div>
            )}
            {(() => {
              const humanViews = (data.cv_views ?? []).filter((v) => v.is_bot === 0);
              if (humanViews.length === 0) return null;
              return (
                <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-300 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">
                    👀 هذه الشركة فتحت سيرتك الذاتية {humanViews.length} مرة
                  </span>
                  <span>آخر فتح: {formatRiyadhDateTime(humanViews[0].viewed_at)}</span>
                </div>
              );
            })()}
            </div>
          </details>

          {/* Phase 3 Verification & Website Tools (collapsed by default to keep Contacts visible first) */}
          <details className="group rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 overflow-hidden">
            <summary className="list-none cursor-pointer px-4 py-3 flex items-center justify-between gap-2 text-sm font-bold select-none">
              <span>أدوات التحقق (Google Places وجلب الموقع)</span>
              <span className="text-xs font-normal text-stone-500 group-open:hidden">فتح ▾</span>
              <span className="text-xs font-normal text-stone-500 hidden group-open:inline">إغلاق ▴</span>
            </summary>
            <div className="p-2 pt-0">
              <CompanyPhase3Tools company={company} onUpdated={loadAll} />
            </div>
          </details>

          {/* Contacts */}
          <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm">جهات الاتصال ({contacts.length})</h3>
              <button
                type="button"
                onClick={() => setShowAddContact((v) => !v)}
                className="px-3 py-2 rounded-xl bg-teal-50 dark:bg-teal-950 text-teal-800 dark:text-teal-300 text-xs font-medium inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>إضافة رقم / إيميل</span>
              </button>
            </div>

            {showAddContact && (
              <div className="p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={ctForm.contact_type}
                    onChange={(e) => setCtForm({ ...ctForm, contact_type: e.target.value })}
                    className="h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm"
                  >
                    <option value="phone">رقم هاتف (+966)</option>
                    <option value="email">بريد إلكتروني</option>
                  </select>
                  <div className="relative">
                    <input
                      dir="ltr"
                      placeholder={ctForm.contact_type === 'phone' ? '05XXXXXXXX' : 'hr@company.sa'}
                      value={ctForm.value}
                      onChange={(e) => setCtForm({ ...ctForm, value: e.target.value })}
                      className="w-full h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm"
                    />
                  </div>
                </div>
                {ctPreviewType && (
                  <div className="text-xs flex items-center gap-2">
                    <span>التصنيف التلقائي:</span>
                    <span className={`px-2 py-0.5 rounded font-medium ${PHONE_TYPE_LABELS[ctPreviewType].badge}`}>
                      {PHONE_TYPE_LABELS[ctPreviewType].ar}
                    </span>
                    <span dir="ltr" className="text-stone-500">{ctPreviewNorm}</span>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <input
                    placeholder="اسم صاحب الرقم (اختياري)"
                    value={ctForm.owner_name}
                    onChange={(e) => setCtForm({ ...ctForm, owner_name: e.target.value })}
                    className="h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm"
                  />
                  <input
                    placeholder="المنصب (مثلاً: HR / CTO)"
                    value={ctForm.owner_role}
                    onChange={(e) => setCtForm({ ...ctForm, owner_role: e.target.value })}
                    className="h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm"
                  />
                </div>
                <input
                  dir="ltr"
                  placeholder="رابط LinkedIn للشخص (اختياري)"
                  value={ctForm.linkedin_url}
                  onChange={(e) => setCtForm({ ...ctForm, linkedin_url: e.target.value })}
                  className="w-full h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm"
                />
                {ctForm.contact_type === 'phone' && (
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={ctForm.whatsapp_consent}
                      onChange={(e) => setCtForm({ ...ctForm, whatsapp_consent: e.target.checked })}
                      className="w-4 h-4 rounded"
                    />
                    <span>لديه موافقة على التواصل عبر واتساب</span>
                  </label>
                )}
                <button
                  type="button"
                  onClick={handleAddContact}
                  className="w-full touch-target rounded-xl bg-teal-700 text-white text-sm font-medium"
                >
                  حفظ جهة الاتصال
                </button>
              </div>
            )}

            {contacts.length === 0 ? (
              <p className="text-xs text-stone-500 text-center py-3">لا توجد أرقام أو إيميلات مسجلة بعد.</p>
            ) : (
              <div className="divide-y divide-stone-100 dark:divide-stone-800">
                {contacts.map((ct) => (
                  <div key={ct.id} className="py-3 flex items-center justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span dir="ltr" className="font-medium text-sm">{ct.value}</span>
                        {ct.phone_type && (
                          <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${PHONE_TYPE_LABELS[ct.phone_type].badge}`}>
                            {PHONE_TYPE_LABELS[ct.phone_type].ar}
                          </span>
                        )}
                        {ct.whatsapp_consent === 1 && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                            موافقة واتساب ✓
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-stone-500 flex flex-wrap items-center gap-x-2">
                        <span>
                          {ct.owner_name || 'عام'}{ct.owner_role ? ` (${ct.owner_role})` : ''}
                          {ct.source_type ? ` · المصدر: ${ct.source_type}` : ''}
                        </span>
                        {ct.linkedin_url && (
                          <a
                            href={ct.linkedin_url.startsWith('http') ? ct.linkedin_url : `https://${ct.linkedin_url}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-sky-700 dark:text-sky-400 underline"
                          >
                            LinkedIn ↗
                          </a>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {ct.contact_type === 'phone' && (
                        <button
                          type="button"
                          onClick={() => handleToggleConsent(ct.id, ct.whatsapp_consent !== 1)}
                          title={ct.whatsapp_consent === 1 ? 'إلغاء موافقة واتساب' : 'توثيق موافقة واتساب'}
                          className={`touch-target px-2 rounded-xl text-[10px] font-bold border ${
                            ct.whatsapp_consent === 1
                              ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                              : 'border-stone-200 dark:border-stone-700 text-stone-500'
                          }`}
                        >
                          {ct.whatsapp_consent === 1 ? 'موافقة ✓' : '+ موافقة'}
                        </button>
                      )}
                      {ct.contact_type === 'phone' ? (
                        <a
                          href={`tel:${ct.value}`}
                          className="touch-target w-10 h-10 rounded-xl bg-sky-50 dark:bg-sky-950 text-sky-700 dark:text-sky-300 flex items-center justify-center"
                          aria-label="اتصال"
                        >
                          <Phone className="w-4 h-4" />
                        </a>
                      ) : (
                        <button
                          type="button"
                          onClick={() => { setOutChannel('email'); setOutContactId(ct.id); setSubTab('outreach'); }}
                          className="touch-target w-10 h-10 rounded-xl bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 flex items-center justify-center"
                          aria-label="إيميل"
                        >
                          <Mail className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeleteContact(ct.id)}
                        className="touch-target w-10 h-10 rounded-xl text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center justify-center"
                        aria-label="حذف جهة الاتصال"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Editable District / Address / Notes with explicit Save button */}
          <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-sm">بيانات وملاحظات</h3>
              <button
                type="button"
                disabled={infoSaving || !infoDirty}
                onClick={async () => {
                  setInfoSaving(true);
                  await patchCompany(
                    { specialty: infoForm.specialty, address: infoForm.address, notes: infoForm.notes },
                    'تم حفظ البيانات والملاحظات ✓'
                  );
                  setInfoDirty(false);
                  setInfoSaving(false);
                }}
                className="px-3.5 py-1.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-40 text-white text-xs font-medium"
              >
                {infoSaving ? 'جارٍ الحفظ...' : infoDirty ? 'حفظ التعديلات *' : 'محفوظ ✓'}
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-stone-500 mb-1">الحي</label>
                <select
                  value={company.district ?? ''}
                  onChange={(e) => patchCompany({ district: e.target.value }, 'تم حفظ الحي')}
                  className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                >
                  <option value="">غير محدد</option>
                  {JEDDAH_DISTRICTS.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs text-stone-500 mb-1">التخصص / النشاط</label>
                <input
                  value={infoForm.specialty}
                  onChange={(e) => { setInfoForm({ ...infoForm, specialty: e.target.value }); setInfoDirty(true); }}
                  placeholder="مثلاً: SaaS / تطبيقات / ERP"
                  className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs text-stone-500 mb-1">العنوان</label>
              <input
                value={infoForm.address}
                onChange={(e) => { setInfoForm({ ...infoForm, address: e.target.value }); setInfoDirty(true); }}
                className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-stone-500 mb-1">ملاحظات</label>
              <textarea
                rows={3}
                value={infoForm.notes}
                onChange={(e) => { setInfoForm({ ...infoForm, notes: e.target.value }); setInfoDirty(true); }}
                className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              />
            </div>
            <div className="text-[11px] text-stone-500 flex flex-wrap gap-x-4 gap-y-1 pt-1 border-t border-stone-100 dark:border-stone-800">
              <span>المصدر: {company.source_type || '—'}</span>
              <span>تاريخ الجلب: {formatRiyadhDateTime(company.fetched_at)}</span>
              <span>آخر تحقق: {formatRiyadhDateTime(company.last_verified)}</span>
              {company.filter_reason && <span>سبب التصنيف: {company.filter_reason}</span>}
            </div>
          </section>

          {/* Unified Chronological Story Timeline (Calls + Visits + Messages + Interviews + CV Views) */}
          <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
            {(() => {
              const interviewsList = data.interviews ?? [];
              const humanCvViews = (data.cv_views ?? []).filter((v) => v.is_bot === 0);
              type EventItem = {
                key: string;
                ts: string;
                node: React.ReactNode;
              };
              const events: EventItem[] = [
                ...visits.map((v) => ({
                  key: `v-${v.id}`,
                  ts: v.visited_at,
                  node: (
                    <div className="p-3 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-emerald-800 dark:text-emerald-300">
                          📍 زيارة: {VISIT_OUTCOME_LABELS[v.outcome] ?? v.outcome} {v.cv_handed ? '· تم تسليم السيرة' : ''}
                        </span>
                        <span className="text-stone-500 shrink-0">{formatRiyadhDateTime(v.visited_at)}</span>
                      </div>
                      {v.met_person && <div className="text-xs">قابلت: {v.met_person} {v.met_role ? `(${v.met_role})` : ''}</div>}
                      {v.tech_stack && <div className="text-xs text-stone-600 dark:text-stone-300">التقنيات: {v.tech_stack}</div>}
                      {v.notes && <p className="text-xs text-stone-600 dark:text-stone-300">{v.notes}</p>}
                      {v.photo_data && (
                        <img src={v.photo_data} alt="صورة الزيارة" className="mt-2 rounded-lg max-h-40 object-cover border border-stone-200 dark:border-stone-800" />
                      )}
                    </div>
                  ),
                })),
                ...calls.map((cl) => ({
                  key: `c-${cl.id}`,
                  ts: cl.called_at,
                  node: (
                    <div className="p-3 rounded-xl bg-sky-50/60 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-900 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-sky-800 dark:text-sky-300">
                          📞 مكالمة: {CALL_OUTCOME_LABELS[cl.outcome] ?? cl.outcome}
                        </span>
                        <span className="text-stone-500 shrink-0">{formatRiyadhDateTime(cl.called_at)}</span>
                      </div>
                      {cl.contact_person && <div className="text-xs">المتحدث: {cl.contact_person} {cl.contact_role ? `(${cl.contact_role})` : ''}</div>}
                      {cl.notes && <p className="text-xs text-stone-600 dark:text-stone-300">{cl.notes}</p>}
                    </div>
                  ),
                })),
                ...interviewsList.map((iv) => ({
                  key: `i-${iv.id}`,
                  ts: iv.scheduled_at || iv.created_at,
                  node: (
                    <div className="p-3 rounded-xl bg-purple-50/60 dark:bg-purple-950/30 border border-purple-200/70 dark:border-purple-900 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-purple-800 dark:text-purple-300">
                          💼 {INTERVIEW_STAGE_LABELS[iv.stage]} · {INTERVIEW_OUTCOME_LABELS[iv.outcome]}
                        </span>
                        <span className="text-stone-500 shrink-0">{formatRiyadhDateTime(iv.scheduled_at || iv.created_at)}</span>
                      </div>
                      {iv.interviewers && <div className="text-xs">المحاورون: {iv.interviewers}</div>}
                      {iv.feedback && <p className="text-xs text-stone-600 dark:text-stone-300">{iv.feedback}</p>}
                    </div>
                  ),
                })),
                ...humanCvViews.map((cv) => ({
                  key: `cv-${cv.id}`,
                  ts: cv.viewed_at,
                  node: (
                    <div className="p-2.5 rounded-xl bg-amber-50/60 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-900 flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-amber-800 dark:text-amber-300">
                        👀 فتحوا رابط السيرة الذاتية{cv.cv_label ? ` (${cv.cv_label})` : ''}
                      </span>
                      <span className="text-stone-500 shrink-0">{formatRiyadhDateTime(cv.viewed_at)}</span>
                    </div>
                  ),
                })),
                ...messages.map((m) => ({
                  key: `m-${m.id}`,
                  ts: m.sent_at,
                  node: (
                    <div className="p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-bold">💬 {m.channel === 'whatsapp' ? 'واتساب' : 'إيميل'} ← {m.recipient}</span>
                        <span className="text-stone-500 shrink-0">{formatRiyadhDateTime(m.sent_at)}</span>
                      </div>
                      <p className="text-xs text-stone-600 dark:text-stone-300 line-clamp-3 whitespace-pre-wrap">{m.body}</p>
                    </div>
                  ),
                })),
              ].sort((a, b) => (Date.parse(b.ts) || 0) - (Date.parse(a.ts) || 0));

              return (
                <>
                  <h3 className="font-bold text-sm">
                    الخط الزمني الموحد ({calls.length} مكالمة · {visits.length} زيارة · {messages.length} رسالة · {interviewsList.length} مقابلة)
                  </h3>
                  {events.length === 0 ? (
                    <p className="text-xs text-stone-500 text-center py-3">لا يوجد سجل تواصل مع هذه الشركة بعد.</p>
                  ) : (
                    <div className="space-y-2.5">
                      {events.map((ev) => (
                        <div key={ev.key}>{ev.node}</div>
                      ))}
                    </div>
                  )}
                </>
              );
            })()}
          </section>
        </div>
      )}

      {/* SUBTAB 2: CALL (with visible call script) */}
      {subTab === 'call' && (
        <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-4">
          {/* Visible Call Script */}
          <div className="p-3.5 rounded-xl bg-teal-50/70 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-900 space-y-1.5">
            <div className="text-xs font-bold text-teal-800 dark:text-teal-300">نص المكالمة (Call Script)</div>
            <p className="text-sm whitespace-pre-wrap leading-relaxed">{callScriptText}</p>
          </div>

          {phones.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {phones.map((p) => (
                <a
                  key={p.id}
                  href={`tel:${p.value}`}
                  onClick={() => setCallForm((f) => ({ ...f, contact_id: p.id }))}
                  className="touch-target px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-medium inline-flex items-center gap-2"
                >
                  <Phone className="w-4 h-4" />
                  <span dir="ltr">{p.value}</span>
                </a>
              ))}
            </div>
          )}

          <div className="space-y-3">
            <div>
              <label className="block text-xs text-stone-500 mb-1.5">نتيجة المكالمة *</label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {(Object.entries(CALL_OUTCOME_LABELS) as [CallOutcome, string][]).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setCallForm({ ...callForm, outcome: k })}
                    className={`touch-target px-3 rounded-xl text-xs font-medium border transition-colors ${
                      callForm.outcome === k
                        ? 'bg-teal-700 text-white border-teal-700'
                        : 'bg-stone-50 dark:bg-stone-950 border-stone-200 dark:border-stone-800'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                placeholder="اسم الشخص الذي تحدثت معه"
                value={callForm.contact_person}
                onChange={(e) => setCallForm({ ...callForm, contact_person: e.target.value })}
                className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              />
              <input
                placeholder="منصبه (مثلاً: موارد بشرية / مدير تقني)"
                value={callForm.contact_role}
                onChange={(e) => setCallForm({ ...callForm, contact_role: e.target.value })}
                className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs text-stone-500 mb-1">موعد زيارة أو متابعة (اختياري)</label>
              <div className="flex gap-2">
                <input
                  type="datetime-local"
                  value={callForm.appointment_at}
                  onChange={(e) => setCallForm({ ...callForm, appointment_at: e.target.value })}
                  className="flex-1 h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
                />
                {callForm.appointment_at && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadIcsEvent({
                        title: `موعد: ${company.name_display}`,
                        location: company.address || company.district || 'جدة',
                        description: callForm.notes,
                        startIso: new Date(callForm.appointment_at).toISOString(),
                        durationMinutes: 45,
                      })
                    }
                    className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-700 text-xs inline-flex items-center gap-1"
                  >
                    <Calendar className="w-4 h-4 text-teal-700" />
                    <span>تقويم</span>
                  </button>
                )}
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-sm py-1">
              <input
                type="checkbox"
                checked={callForm.whatsapp_consent}
                onChange={(e) => setCallForm({ ...callForm, whatsapp_consent: e.target.checked })}
                className="w-5 h-5 rounded"
              />
              <span>وافق على استلام السيرة الذاتية عبر واتساب (يُسجّل مع التاريخ)</span>
            </label>

            <textarea
              rows={3}
              placeholder="ملاحظات المكالمة..."
              value={callForm.notes}
              onChange={(e) => setCallForm({ ...callForm, notes: e.target.value })}
              className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />

            <button
              type="button"
              disabled={actionBusy}
              onClick={handleLogCall}
              className="w-full touch-target rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-medium text-sm"
            >
              {actionBusy ? 'جارٍ الحفظ...' : 'حفظ المكالمة'}
            </button>
          </div>
        </div>
      )}

      {/* SUBTAB 3: VISIT (30-second visit logger + photo < 200KB) */}
      {subTab === 'visit' && (
        <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-4">
          <div>
            <label className="block text-xs text-stone-500 mb-1.5">نتيجة الزيارة *</label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {(Object.entries(VISIT_OUTCOME_LABELS) as [VisitOutcome, string][]).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setVisitForm({ ...visitForm, outcome: k })}
                  className={`touch-target px-3 rounded-xl text-xs font-medium border transition-colors ${
                    visitForm.outcome === k
                      ? 'bg-teal-700 text-white border-teal-700'
                      : 'bg-stone-50 dark:bg-stone-950 border-stone-200 dark:border-stone-800'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              placeholder="من قابلت؟"
              value={visitForm.met_person}
              onChange={(e) => setVisitForm({ ...visitForm, met_person: e.target.value })}
              className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
            <input
              placeholder="منصبه (HR / CTO / استقبال)"
              value={visitForm.met_role}
              onChange={(e) => setVisitForm({ ...visitForm, met_role: e.target.value })}
              className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
            <input
              placeholder="التقنيات المستخدمة (Tech Stack)"
              value={visitForm.tech_stack}
              onChange={(e) => setVisitForm({ ...visitForm, tech_stack: e.target.value })}
              className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {COMMON_TECH_STACKS.slice(0, 12).map((tech) => {
              const active = visitForm.tech_stack.toLowerCase().includes(tech.toLowerCase());
              return (
                <button
                  key={tech}
                  type="button"
                  onClick={() => {
                    const list = visitForm.tech_stack
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean);
                    const next = active
                      ? list.filter((s) => s.toLowerCase() !== tech.toLowerCase())
                      : [...list, tech];
                    setVisitForm({ ...visitForm, tech_stack: next.join(', ') });
                  }}
                  className={`px-2.5 py-1 rounded-lg text-[11px] border ${
                    active
                      ? 'bg-teal-700 text-white border-teal-700'
                      : 'bg-stone-50 dark:bg-stone-950 border-stone-200 dark:border-stone-800 text-stone-600 dark:text-stone-300'
                  }`}
                >
                  + {tech}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
            <label className="flex items-center gap-2.5 text-sm py-2">
              <input
                type="checkbox"
                checked={visitForm.cv_handed}
                onChange={(e) => setVisitForm({ ...visitForm, cv_handed: e.target.checked })}
                className="w-5 h-5 rounded"
              />
              <span>تم تسليم السيرة الذاتية ورقياً</span>
            </label>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs text-stone-500">تاريخ المتابعة القادمة</label>
                <div className="flex gap-1">
                  {[
                    { label: '+1ي', days: 1 },
                    { label: '+3ي', days: 3 },
                    { label: '+أسبوع', days: 7 },
                    { label: '+أسبوعين', days: 14 },
                  ].map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={() => {
                        const riyadhMs = Date.now() + 3 * 3600 * 1000 + chip.days * 86400 * 1000;
                        const d = new Date(riyadhMs).toISOString().slice(0, 10);
                        setVisitForm({ ...visitForm, follow_up_date: d });
                      }}
                      className="px-2 py-0.5 rounded bg-stone-100 dark:bg-stone-800 text-[11px] hover:bg-teal-100 dark:hover:bg-teal-900"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              </div>
              <input
                type="date"
                value={visitForm.follow_up_date}
                onChange={(e) => setVisitForm({ ...visitForm, follow_up_date: e.target.value })}
                className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              />
            </div>
          </div>

          <textarea
            rows={3}
            placeholder="ملاحظات الزيارة..."
            value={visitForm.notes}
            onChange={(e) => setVisitForm({ ...visitForm, notes: e.target.value })}
            className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
          />

          <div className="flex flex-wrap items-center gap-3">
            <label className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-800 text-xs font-medium inline-flex items-center gap-2 cursor-pointer">
              <Camera className="w-4 h-4 text-teal-700" />
              <span>إضافة صورة (تُضغط تلقائياً &lt; 200KB)</span>
              <input
                type="file"
                accept="image/*"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handlePhotoUpload(f);
                }}
                className="hidden"
              />
            </label>
            {visitForm.photo_data && (
              <div className="flex items-center gap-2">
                <img src={visitForm.photo_data} alt="معاينة" className="h-12 w-12 rounded-lg object-cover border" />
                <button type="button" onClick={() => setVisitForm({ ...visitForm, photo_data: '' })} className="text-xs text-red-600">
                  إزالة
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={actionBusy}
            onClick={handleLogVisit}
            className="w-full touch-target rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-medium text-sm"
          >
            {actionBusy ? 'جارٍ الحفظ...' : 'حفظ الزيارة'}
          </button>
        </div>
      )}

      {/* SUBTAB 4: INTERVIEWS & OFFERS */}
      {subTab === 'interview' && (
        <div className="space-y-4">
          <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <Briefcase className="w-4 h-4 text-purple-600" />
              <span>تسجيل مقابلة أو اختبار تقني / عرض</span>
            </h3>
            <div className="grid grid-cols-2 gap-2.5">
              <select
                value={ivForm.stage}
                onChange={(e) => setIvForm({ ...ivForm, stage: e.target.value as InterviewStage })}
                className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              >
                {Object.entries(INTERVIEW_STAGE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <select
                value={ivForm.outcome}
                onChange={(e) => setIvForm({ ...ivForm, outcome: e.target.value as InterviewOutcome })}
                className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              >
                {Object.entries(INTERVIEW_OUTCOME_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="datetime-local"
                value={ivForm.scheduled_at}
                onChange={(e) => setIvForm({ ...ivForm, scheduled_at: e.target.value })}
                className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              />
              <input
                dir="ltr"
                placeholder="رابط الاجتماع (Zoom / Meet / Teams)"
                value={ivForm.meeting_url}
                onChange={(e) => setIvForm({ ...ivForm, meeting_url: e.target.value })}
                className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                placeholder="أسماء المحاورين"
                value={ivForm.interviewers}
                onChange={(e) => setIvForm({ ...ivForm, interviewers: e.target.value })}
                className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              />
              <input
                placeholder="نطاق الراتب / المزايا (اختياري)"
                value={ivForm.salary_range}
                onChange={(e) => setIvForm({ ...ivForm, salary_range: e.target.value })}
                className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              />
            </div>
            <textarea
              rows={2}
              placeholder="ملاحظات التحضير أو التغذية الراجعة (Feedback)..."
              value={ivForm.feedback}
              onChange={(e) => setIvForm({ ...ivForm, feedback: e.target.value })}
              className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
            <div className="flex gap-2">
              <button
                type="button"
                disabled={actionBusy}
                onClick={async () => {
                  if (actionBusy) return;
                  setActionBusy(true);
                  try {
                    const payload = {
                      ...ivForm,
                      scheduled_at: ivForm.scheduled_at ? new Date(ivForm.scheduled_at).toISOString() : null,
                    };
                    if (editingInterviewId) {
                      await apiFetchWithOfflineQueue(`/api/interviews/${editingInterviewId}`, {
                        method: 'PATCH',
                        offlineLabel: 'تعديل مقابلة',
                        body: JSON.stringify(payload),
                      });
                      showToast('تم تحديث المقابلة ✓');
                    } else {
                      await apiFetchWithOfflineQueue(`/api/companies/${companyId}/interviews`, {
                        method: 'POST',
                        offlineLabel: 'تسجيل مقابلة',
                        body: JSON.stringify(payload),
                      });
                      showToast('تم حفظ المقابلة ✓');
                    }
                    setEditingInterviewId(null);
                    setIvForm({
                      stage: 'hr', scheduled_at: '', meeting_url: '', location: '',
                      interviewers: '', salary_range: '', outcome: 'scheduled', feedback: '', notes: '',
                    });
                    await loadAll();
                  } catch (err) {
                    toastError(err instanceof Error ? err.message : 'فشل حفظ المقابلة');
                  } finally {
                    setActionBusy(false);
                  }
                }}
                className="flex-1 touch-target rounded-xl bg-purple-700 hover:bg-purple-800 disabled:opacity-50 text-white font-medium text-sm"
              >
                {editingInterviewId ? 'تحديث المقابلة' : 'حفظ المقابلة'}
              </button>
              {editingInterviewId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingInterviewId(null);
                    setIvForm({
                      stage: 'hr', scheduled_at: '', meeting_url: '', location: '',
                      interviewers: '', salary_range: '', outcome: 'scheduled', feedback: '', notes: '',
                    });
                  }}
                  className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium"
                >
                  إلغاء التعديل
                </button>
              )}
            </div>
          </div>

          {(data.interviews?.length ?? 0) > 0 && (
            <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-2.5">
              <h4 className="font-bold text-sm">سجل المقابلات ({data.interviews?.length})</h4>
              <div className="divide-y divide-stone-100 dark:divide-stone-800">
                {data.interviews?.map((iv) => (
                  <div key={iv.id} className="py-3 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold text-sm">
                        {INTERVIEW_STAGE_LABELS[iv.stage]} · <span className="text-purple-700 dark:text-purple-400">{INTERVIEW_OUTCOME_LABELS[iv.outcome]}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {iv.meeting_url && (
                          <a href={iv.meeting_url} target="_blank" rel="noreferrer" className="px-2.5 py-1 rounded-lg bg-purple-50 dark:bg-purple-950 text-purple-700 dark:text-purple-300 text-xs inline-flex items-center gap-1">
                            <Video className="w-3.5 h-3.5" />
                            <span>اجتماع</span>
                          </a>
                        )}
                        {iv.scheduled_at && (
                          <button
                            type="button"
                            onClick={() =>
                              downloadIcsEvent({
                                title: `مقابلة ${INTERVIEW_STAGE_LABELS[iv.stage]} — ${company.name_display}`,
                                location: iv.location || iv.meeting_url || 'جدة',
                                description: [iv.interviewers, iv.feedback].filter(Boolean).join('\n'),
                                startIso: iv.scheduled_at!,
                                durationMinutes: 60,
                              })
                            }
                            className="px-2.5 py-1 rounded-lg border border-stone-200 dark:border-stone-700 text-xs inline-flex items-center gap-1"
                          >
                            <Calendar className="w-3.5 h-3.5" />
                            <span>.ics</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingInterviewId(iv.id);
                            setIvForm({
                              stage: iv.stage,
                              scheduled_at: iv.scheduled_at
                                ? (() => {
                                    const dt = new Date(iv.scheduled_at!);
                                    const local = new Date(dt.getTime() - dt.getTimezoneOffset() * 60000);
                                    return local.toISOString().slice(0, 16);
                                  })()
                                : '',
                              meeting_url: iv.meeting_url ?? '',
                              location: iv.location ?? '',
                              interviewers: iv.interviewers ?? '',
                              salary_range: iv.salary_range ?? '',
                              outcome: iv.outcome,
                              feedback: iv.feedback ?? '',
                              notes: iv.notes ?? '',
                            });
                          }}
                          className="px-2.5 py-1 rounded-lg bg-stone-100 dark:bg-stone-800 text-xs font-medium hover:bg-stone-200 dark:hover:bg-stone-700"
                        >
                          تعديل
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (!(await confirm({ title: 'حذف المقابلة', message: 'هل تريد حذف هذه المقابلة؟', confirmText: 'حذف', danger: true }))) return;
                            try {
                              await apiFetch(`/api/interviews/${iv.id}`, { method: 'DELETE' });
                              showToast('تم حذف المقابلة ✓');
                              await loadAll();
                            } catch (err) {
                              showToast(err instanceof Error ? err.message : 'فشل حذف المقابلة');
                            }
                          }}
                          className="p-1.5 rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                          aria-label="حذف المقابلة"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="text-xs text-stone-500">
                      {iv.scheduled_at ? formatRiyadhDateTime(iv.scheduled_at) : 'بدون موعد'}
                      {iv.interviewers ? ` · ${iv.interviewers}` : ''}
                      {iv.salary_range ? ` · الراتب: ${iv.salary_range}` : ''}
                    </div>
                    {iv.feedback && <p className="text-xs text-stone-600 dark:text-stone-300">{iv.feedback}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* SUBTAB 5: OUTREACH (WhatsApp & Email with variable guard + consent warning) */}
      {subTab === 'outreach' && (
        <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-4">
          {company.do_not_contact === 1 && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>تنبيه: هذه الشركة مُعلّمة بـ «عدم التواصل».</span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setOutChannel('whatsapp');
                if (phones[0]) setOutContactId(phones[0].id);
              }}
              className={`touch-target rounded-xl text-sm font-medium inline-flex items-center justify-center gap-2 border ${
                outChannel === 'whatsapp'
                  ? 'bg-emerald-700 text-white border-emerald-700'
                  : 'border-stone-200 dark:border-stone-800'
              }`}
            >
              <MessageCircle className="w-4 h-4" />
              <span>واتساب (wa.me)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setOutChannel('email');
                if (emails[0]) setOutContactId(emails[0].id);
              }}
              className={`touch-target rounded-xl text-sm font-medium inline-flex items-center justify-center gap-2 border ${
                outChannel === 'email'
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'border-stone-200 dark:border-stone-800'
              }`}
            >
              <Mail className="w-4 h-4" />
              <span>بريد إلكتروني (mailto)</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-stone-500 mb-1">المستلم</label>
              <select
                value={outContactId}
                onChange={(e) => setOutContactId(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              >
                <option value="">اختر جهة اتصال</option>
                {(outChannel === 'whatsapp' ? phones : emails).map((ct) => (
                  <option key={ct.id} value={ct.id}>
                    {ct.value} {ct.phone_type ? `(${PHONE_TYPE_LABELS[ct.phone_type].ar})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-stone-500 mb-1">القالب</label>
              <select
                value={outTemplateId}
                onChange={(e) => setOutTemplateId(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              >
                {templates.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs text-stone-500 mb-1">نسخة السيرة الذاتية</label>
              <select
                value={outCvId}
                onChange={(e) => setOutCvId(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              >
                <option value="">بدون سيرة</option>
                {cvs.filter((x) => x.is_revoked === 0).map((cv) => (
                  <option key={cv.id} value={cv.id}>{cv.label}{cv.is_default ? ' (افتراضية)' : ''}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <input
                placeholder="اسم المستلم {contact_name} (مثلاً: فريق التوظيف)"
                value={outContactName}
                onChange={(e) => setOutContactName(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
              />
              <div className="flex gap-1.5">
                {['فريق التوظيف', 'Hiring Team'].map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => setOutContactName(chip)}
                    className="px-2 py-0.5 rounded-lg bg-stone-100 dark:bg-stone-800 text-[11px] hover:bg-teal-100 dark:hover:bg-teal-900"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>
            <input
              placeholder="النشاط {activity}"
              value={outActivity}
              onChange={(e) => setOutActivity(e.target.value)}
              className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
          </div>

          {outChannel === 'whatsapp' && selectedOutContact && selectedOutContact.whatsapp_consent !== 1 && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300 text-xs flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>تنبيه: لم تُسجّل موافقة واتساب لهذا الرقم بعد. يفضّل الاتصال أولاً أو توثيق الموافقة.</span>
              </div>
              <button
                type="button"
                onClick={() => handleToggleConsent(selectedOutContact.id, true)}
                className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-bold text-[11px] shrink-0"
              >
                توثيق الموافقة الآن ✓
              </button>
            </div>
          )}

          {outMissing.length > 0 && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-xs">
              الإرسال محظور حتى تُملأ المتغيرات الفارغة: <code dir="ltr">{outMissing.join(', ')}</code>
              {outMissing.includes('my_name') && ' (أضف اسمك من الإعدادات)'}
              {outMissing.includes('cv_link') && ' (ارفع سيرتك الذاتية من تبويب السيرة)'}
            </div>
          )}

          {outChannel === 'email' && (
            <input
              placeholder="موضوع الرسالة"
              value={outSubject}
              onChange={(e) => setOutSubject(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
          )}

          <textarea
            rows={6}
            value={outBody}
            onChange={(e) => setOutBody(e.target.value)}
            className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm leading-relaxed"
          />

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={company.do_not_contact === 1 || outMissing.length > 0 || !outContactId}
              onClick={handleSendOutreach}
              className="flex-1 touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm disabled:opacity-40"
            >
              {company.do_not_contact === 1
                ? 'الإرسال محظور (عدم التواصل)'
                : outChannel === 'whatsapp'
                  ? 'فتح واتساب وتسجيل الرسالة'
                  : 'فتح الإيميل وتسجيل الرسالة'}
            </button>
            <button
              type="button"
              disabled={actionBusy || !outBody.trim()}
              onClick={handleCopyAndLogOutreach}
              className="touch-target px-3.5 rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium inline-flex items-center gap-1.5"
            >
              نسخ وتسجيل
            </button>
            {outCvId && (
              <button
                type="button"
                onClick={handleShareCvFile}
                className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-800 text-sm font-medium inline-flex items-center gap-1.5"
              >
                <Share2 className="w-4 h-4" />
                <span>مشاركة ملف السيرة</span>
              </button>
            )}
          </div>

          {/* 3-7-14 Follow-up Cadence Quick Chips */}
          <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-stone-500">
            <span>جدولة متابعة بعد الإرسال:</span>
            {[
              { label: '+3 أيام (متابعة 1)', days: 3 },
              { label: '+7 أيام (متابعة 2)', days: 7 },
              { label: '+14 يوم (متابعة أخيرة)', days: 14 },
            ].map((cad) => (
              <button
                key={cad.days}
                type="button"
                onClick={async () => {
                  try {
                    await apiFetchWithOfflineQueue(`/api/companies/${companyId}/snooze`, {
                      method: 'POST',
                      offlineLabel: `جدولة متابعة +${cad.days} يوم`,
                      body: JSON.stringify({ days: cad.days }),
                    });
                    showToast(`تمت جدولة المتابعة بعد ${cad.days} أيام ✓`);
                    await loadAll();
                  } catch (err) {
                    toastError(err instanceof Error ? err.message : 'تعذرت الجدولة');
                  }
                }}
                className="px-2.5 py-1.5 rounded-lg bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-200 hover:bg-teal-100 dark:hover:bg-teal-900 font-medium"
              >
                {cad.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {showQr && (
        <QrHandshakeModal
          onClose={() => setShowQr(false)}
          profile={profile}
          cv={cvs.find((x) => x.id === outCvId && x.is_revoked === 0) ?? cvs.find((x) => x.is_default === 1 && x.is_revoked === 0) ?? cvs.find((x) => x.is_revoked === 0) ?? null}
          companyId={companyId}
          companyName={company.name_display}
        />
      )}
    </div>
  );
}
