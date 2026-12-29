import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Briefcase,
  CheckCircle2,
  ExternalLink,
  Globe,
  Mail,
  MapPin,
  MessageCircle,
  Navigation,
  Pencil,
  Phone,
  PhoneCall,
  Plus,
  QrCode,
  Search,
  Trash2,
} from 'lucide-react';
import { QrHandshakeModal } from '../components/QrHandshakeModal';
import { CallTab, VisitTab } from '../components/company/CallVisitTabs';
import { InterviewTab } from '../components/company/InterviewTab';
import { OutreachTab } from '../components/company/OutreachTab';
import {
  SHARED_CACHE_TTL_MS,
  pickTemplateForStatus,
  type DetailData,
  type InterviewFormState,
  type SharedCompanyAssets,
  type SubTab,
} from '../components/company/types';
import {
  ApiError,
  apiFetch,
  clearDraft,
  compressPhotoUnder200KB,
  loadDraft,
  saveDraft,
} from '../lib/api';
import { requestCurrentPosition } from '../lib/geo';
import { apiFetchWithOfflineQueue, isQueuedResult } from '../lib/offlineQueue';
import { useToast } from '../components/ToastConfirm';
import type {
  AccessType,
  CallOutcome,
  CallRecord,
  Company,
  CompanyClass,
  CvVersion,
  HasDevelopers,
  HiringSignal,
  HiringStage,
  MessageTemplate,
  PipelineStatus,
  UserProfile,
  VisitOutcome,
  VisitRecord,
} from '../../shared/types';
import {
  ACCESS_TYPE_LABELS,
  CALL_OUTCOME_LABELS,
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
import { EditCallModal, EditCompanyModal, EditVisitModal } from '../components/company/CompanyModals';
import { useBodyScrollLock } from '../lib/scrollLock';
import type { CardApplyPayload } from '../lib/cardParser';

interface CompanyDetailPageProps {
  companyId: string;
  initialTab?: SubTab;
  backLabel?: string;
  onBack: () => void;
}

let sharedCache: SharedCompanyAssets | null = null;

export function CompanyDetailPage({ companyId, initialTab = 'overview', backLabel = 'الشركات', onBack }: CompanyDetailPageProps) {
  const { confirm, toastError, toastSuccess } = useToast();
  const [data, setData] = useState<DetailData | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [cvs, setCvs] = useState<CvVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<SubTab>(initialTab);
  const [briefFields, setBriefFields] = useState({ work_hours: '', referred_by: '', careers_url: '' });
  const [photoBusy, setPhotoBusy] = useState(false);
  const [lightboxPhoto, setLightboxPhoto] = useState<string | null>(null);
  const [showEditCompany, setShowEditCompany] = useState(false);
  const [editingCall, setEditingCall] = useState<CallRecord | null>(null);
  const [editingVisit, setEditingVisit] = useState<VisitRecord | null>(null);
  const [postCallSuggestion, setPostCallSuggestion] = useState<{ label: string; tab: SubTab } | null>(null);
  useBodyScrollLock(Boolean(lightboxPhoto) || showEditCompany || Boolean(editingCall) || Boolean(editingVisit));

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

  // Inline Edit Contact state
  const [editingContactId, setEditingContactId] = useState<string | null>(null);
  const [editCtForm, setEditCtForm] = useState({
    contact_type: 'phone' as 'phone' | 'email',
    value: '',
    owner_name: '',
    owner_role: '',
    linkedin_url: '',
    warmth_tag: '' as '' | 'champion' | 'decision_maker' | 'gatekeeper',
    whatsapp_consent: false,
    is_primary: false,
    mark_verified: true,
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
  const [ivForm, setIvForm] = useState<InterviewFormState>({
    stage: 'hr',
    scheduled_at: '',
    meeting_url: '',
    location: '',
    interviewers: '',
    salary_range: '',
    outcome: 'scheduled',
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

  const showToast = (msg: string, _durationMs = 3000) => {
    toastSuccess(msg);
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
      setBriefFields({
        work_hours: detail.company.work_hours ?? '',
        referred_by: detail.company.referred_by ?? '',
        careers_url: detail.company.careers_url ?? '',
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

  const patchCompany = async (patch: Record<string, unknown>, msg?: string): Promise<boolean> => {
    try {
      const res = await apiFetchWithOfflineQueue<{ company: Company }>(`/api/companies/${companyId}`, {
        method: 'PATCH',
        offlineLabel: 'تحديث بيانات الشركة',
        body: JSON.stringify(patch),
      });
      if (isQueuedResult(res)) {
        setData((prev) => (prev ? { ...prev, company: { ...prev.company, ...patch } as Company } : prev));
        showToast('تم حفظ العملية في طابور المزامنة — ستُرفع تلقائياً عند عودة الاتصال', 4000);
        return true;
      } else {
        setData((prev) => (prev ? { ...prev, company: res.company } : prev));
        if (msg) showToast(msg);
        return true;
      }
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'فشل التحديث');
      return false;
    }
  };

  const handleSaveMyLocation = () => {
    requestCurrentPosition(
      async (coords) => {
        await patchCompany(
          {
            lat: Number(coords.lat.toFixed(6)),
            lng: Number(coords.lng.toFixed(6)),
            coords_source: 'gps_visit',
            last_verified: new Date().toISOString(),
          },
          'تم حفظ موقعك الحالي كموقع الشركة ✓'
        );
      },
      (msg) => toastError(msg),
      { exactForSave: true }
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

  const startEditContact = (ct: DetailData['contacts'][number]) => {
    setEditingContactId(ct.id);
    setEditCtForm({
      contact_type: ct.contact_type,
      value: ct.value,
      owner_name: ct.owner_name ?? '',
      owner_role: ct.owner_role ?? '',
      linkedin_url: ct.linkedin_url ?? '',
      warmth_tag: (ct.warmth_tag as '' | 'champion' | 'decision_maker' | 'gatekeeper') ?? '',
      whatsapp_consent: ct.whatsapp_consent === 1,
      is_primary: ct.is_primary === 1,
      mark_verified: true,
    });
  };

  const handleSaveEditContact = async () => {
    if (!editingContactId || actionBusy) return;
    if (!editCtForm.value.trim()) {
      toastError('أدخل الرقم أو البريد الإلكتروني');
      return;
    }
    setActionBusy(true);
    try {
      await apiFetch(`/api/companies/${companyId}/contacts/${editingContactId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          contact_type: editCtForm.contact_type,
          value: editCtForm.value.trim(),
          owner_name: editCtForm.owner_name.trim(),
          owner_role: editCtForm.owner_role.trim(),
          linkedin_url: editCtForm.linkedin_url.trim(),
          warmth_tag: editCtForm.warmth_tag || null,
          whatsapp_consent: editCtForm.contact_type === 'phone' ? editCtForm.whatsapp_consent : false,
          is_primary: editCtForm.is_primary,
          mark_verified: editCtForm.mark_verified,
        }),
      });
      setEditingContactId(null);
      await loadAll();
      showToast('تم تحديث جهة الاتصال ✓');
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'فشل تحديث جهة الاتصال');
    } finally {
      setActionBusy(false);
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
    setPhotoBusy(true);
    try {
      const dataUrl = await compressPhotoUnder200KB(file);
      setVisitForm((prev) => ({ ...prev, photo_data: dataUrl }));
      showToast('تمت معالجة الصورة بجودة عالية للقراءة ✓');
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذر ضغط الصورة');
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleApplyCardScan = async (payload: CardApplyPayload) => {
    // 1. Fill Visit Form fields
    setVisitForm((prev) => ({
      ...prev,
      met_person: payload.met_person || prev.met_person,
      met_role: payload.met_role || prev.met_role,
      notes: payload.extra_notes
        ? prev.notes.trim()
          ? `${prev.notes.trim()}\n${payload.extra_notes}`
          : payload.extra_notes
        : prev.notes,
    }));

    // 2. Save selected new contacts to D1 (or offline queue)
    let needsReload = false;
    for (const ct of payload.contactsToAdd) {
      try {
        await apiFetchWithOfflineQueue(`/api/companies/${companyId}/contacts`, {
          method: 'POST',
          offlineLabel: `جهة اتصال من كرت: ${ct.value}`,
          body: JSON.stringify({
            contact_type: ct.contact_type,
            value: ct.value,
            owner_name: ct.owner_name ?? null,
            owner_role: ct.owner_role ?? null,
            linkedin_url: ct.linkedin_url ?? null,
            source_type: 'card_scan',
          }),
        });
        needsReload = true;
      } catch (err) {
        // Ignore duplicate contact errors (409) gracefully so remaining contacts & company fields still save
        if (err instanceof ApiError && err.status === 409) continue;
        throw err;
      }
    }

    // 3. Patch company office / doorplate fields if selected
    const companyPatch: Partial<Company> = {};
    if (payload.floor_suite) companyPatch.floor_suite = payload.floor_suite;
    if (payload.work_hours) companyPatch.work_hours = payload.work_hours;
    if (payload.website && !data?.company.website) companyPatch.website = payload.website;
    if (payload.linkedin_url && !data?.company.linkedin_url) companyPatch.linkedin_url = payload.linkedin_url;

    if (Object.keys(companyPatch).length > 0) {
      await patchCompany(companyPatch);
      needsReload = false; // patchCompany already reloads
    }

    if (needsReload) {
      await loadAll();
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
      if (!res.ok) throw new Error('تعذر تحميل ملف السيرة الذاتية للمشاركة');
      const blob = await res.blob();
      const file = new File([blob], cv.filename, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: cv.label, files: [file] });
      } else if (navigator.share) {
        await navigator.share({ title: cv.label, url: publicUrl });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      toastError(err instanceof Error ? err.message : 'تعذرت مشاركة ملف السيرة الذاتية');
    }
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
      {/* Top Back + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="touch-target px-3 rounded-xl hover:bg-stone-100 dark:hover:bg-stone-800 inline-flex items-center gap-1.5 text-sm font-medium"
        >
          <ArrowRight className="w-4 h-4" />
          <span>{backLabel}</span>
        </button>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowEditCompany(true)}
            className="touch-target px-3 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 text-stone-700 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800"
          >
            <Pencil className="w-3.5 h-3.5" />
            <span>تعديل البيانات</span>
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

      {/* Action Sub-Tabs with compact activity counters */}
      <div role="tablist" className="grid grid-cols-5 gap-1 p-1 rounded-2xl bg-stone-200/70 dark:bg-stone-900 border border-stone-200 dark:border-stone-800">
        {[
          { id: 'overview', label: 'التفاصيل', icon: MapPin, count: 0 },
          { id: 'call', label: 'مكالمة', icon: PhoneCall, count: calls.length },
          { id: 'visit', label: 'زيارة', icon: CheckCircle2, count: visits.length },
          { id: 'interview', label: 'مقابلة', icon: Briefcase, count: (data.interviews ?? []).length },
          { id: 'outreach', label: 'رسالة', icon: MessageCircle, count: messages.length },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={subTab === t.id}
              onClick={() => setSubTab(t.id as SubTab)}
              className={`relative touch-target rounded-xl text-[11px] sm:text-sm font-medium flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 py-1 transition-colors ${
                subTab === t.id
                  ? 'bg-white dark:bg-stone-800 text-teal-700 dark:text-teal-300 shadow-xs'
                  : 'text-stone-600 dark:text-stone-400'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{t.label}</span>
              {t.count > 0 && (
                <span className="text-[10px] font-bold px-1 rounded-full bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300 leading-tight">
                  {t.count}
                </span>
              )}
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
          {/* Doorstep Pre-Visit & Hiring Brief (collapsed by default on mobile so Contacts appear first!) */}
          <details
            className="group rounded-2xl bg-teal-50/60 dark:bg-teal-950/20 border border-teal-200/80 dark:border-teal-900/60 overflow-hidden"
            open={typeof window !== 'undefined' && window.innerWidth >= 640}
          >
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
                value={briefFields.work_hours}
                onChange={(e) => setBriefFields((prev) => ({ ...prev, work_hours: e.target.value }))}
                onBlur={() => {
                  if (briefFields.work_hours !== (company.work_hours ?? '')) {
                    void patchCompany({ work_hours: briefFields.work_hours }, 'تم حفظ ساعات الدوام');
                  }
                }}
                placeholder="ساعات الدوام (مثلاً: أحد-خميس 9-5)"
                className="h-10 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs"
              />
              <input
                value={briefFields.referred_by}
                onChange={(e) => setBriefFields((prev) => ({ ...prev, referred_by: e.target.value }))}
                onBlur={() => {
                  if (briefFields.referred_by !== (company.referred_by ?? '')) {
                    void patchCompany({ referred_by: briefFields.referred_by }, 'تم حفظ التوصية');
                  }
                }}
                placeholder="توصية من (Referral)..."
                className="h-10 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs"
              />
              <input
                dir="ltr"
                value={briefFields.careers_url}
                onChange={(e) => setBriefFields((prev) => ({ ...prev, careers_url: e.target.value }))}
                onBlur={() => {
                  if (briefFields.careers_url !== (company.careers_url ?? '')) {
                    void patchCompany({ careers_url: briefFields.careers_url }, 'تم حفظ رابط الوظائف');
                  }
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
                {contacts.map((ct) => {
                  const isEditing = editingContactId === ct.id;
                  const editPreviewNorm =
                    isEditing && editCtForm.contact_type === 'phone' && editCtForm.value
                      ? normalizeSaudiPhone(editCtForm.value)
                      : null;
                  const editPreviewType = editPreviewNorm ? classifySaudiPhone(editPreviewNorm) : null;
                  const warmthLabel =
                    ct.warmth_tag === 'champion'
                      ? 'داعم ★'
                      : ct.warmth_tag === 'decision_maker'
                        ? 'صاحب قرار'
                        : ct.warmth_tag === 'gatekeeper'
                          ? 'استقبال / بوابة'
                          : null;

                  if (isEditing) {
                    return (
                      <div
                        key={ct.id}
                        className="py-3 px-3 my-1 rounded-xl bg-stone-50 dark:bg-stone-950 border border-teal-300 dark:border-teal-800 space-y-2.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-teal-800 dark:text-teal-300">
                            تعديل جهة الاتصال
                          </span>
                          <button
                            type="button"
                            onClick={() => setEditingContactId(null)}
                            className="text-xs text-stone-500 hover:text-stone-700 dark:hover:text-stone-300 px-2 py-1"
                          >
                            إلغاء
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <select
                            value={editCtForm.contact_type}
                            onChange={(e) =>
                              setEditCtForm({
                                ...editCtForm,
                                contact_type: e.target.value === 'email' ? 'email' : 'phone',
                              })
                            }
                            className="h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm"
                          >
                            <option value="phone">رقم هاتف (+966)</option>
                            <option value="email">بريد إلكتروني</option>
                          </select>
                          <input
                            dir="ltr"
                            value={editCtForm.value}
                            onChange={(e) => setEditCtForm({ ...editCtForm, value: e.target.value })}
                            placeholder={editCtForm.contact_type === 'phone' ? '+9665XXXXXXXX' : 'hr@company.sa'}
                            className="w-full h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm"
                          />
                        </div>

                        {editPreviewType && (
                          <div className="text-xs flex items-center gap-2">
                            <span>التصنيف التلقائي:</span>
                            <span className={`px-2 py-0.5 rounded font-medium ${PHONE_TYPE_LABELS[editPreviewType].badge}`}>
                              {PHONE_TYPE_LABELS[editPreviewType].ar}
                            </span>
                            <span dir="ltr" className="text-stone-500">{editPreviewNorm}</span>
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            placeholder="اسم صاحب الرقم (مثلاً: أحمد العتيبي)"
                            value={editCtForm.owner_name}
                            onChange={(e) => setEditCtForm({ ...editCtForm, owner_name: e.target.value })}
                            className="h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm"
                          />
                          <input
                            placeholder="المنصب (مثلاً: HR / CTO)"
                            value={editCtForm.owner_role}
                            onChange={(e) => setEditCtForm({ ...editCtForm, owner_role: e.target.value })}
                            className="h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm"
                          />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            dir="ltr"
                            placeholder="رابط LinkedIn للشخص (اختياري)"
                            value={editCtForm.linkedin_url}
                            onChange={(e) => setEditCtForm({ ...editCtForm, linkedin_url: e.target.value })}
                            className="w-full h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm"
                          />
                          <select
                            value={editCtForm.warmth_tag}
                            onChange={(e) =>
                              setEditCtForm({
                                ...editCtForm,
                                warmth_tag: e.target.value as '' | 'champion' | 'decision_maker' | 'gatekeeper',
                              })
                            }
                            className="h-11 px-3 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-sm"
                          >
                            <option value="">دور الشخص: غير محدد</option>
                            <option value="champion">داعم / يرشّحني (Champion)</option>
                            <option value="decision_maker">صاحب قرار (CTO / HR Manager)</option>
                            <option value="gatekeeper">استقبال / بوابة</option>
                          </select>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                          {editCtForm.contact_type === 'phone' && (
                            <label className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={editCtForm.whatsapp_consent}
                                onChange={(e) =>
                                  setEditCtForm({ ...editCtForm, whatsapp_consent: e.target.checked })
                                }
                                className="w-4 h-4 rounded"
                              />
                              <span>موافقة واتساب</span>
                            </label>
                          )}
                          <label className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={editCtForm.is_primary}
                              onChange={(e) =>
                                setEditCtForm({ ...editCtForm, is_primary: e.target.checked })
                              }
                              className="w-4 h-4 rounded"
                            />
                            <span>تعيين كأساسي</span>
                          </label>
                          <label className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={editCtForm.mark_verified}
                              onChange={(e) =>
                                setEditCtForm({ ...editCtForm, mark_verified: e.target.checked })
                              }
                              className="w-4 h-4 rounded"
                            />
                            <span>تحديث تاريخ التحقق لليوم</span>
                          </label>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={handleSaveEditContact}
                            className="flex-1 touch-target rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium disabled:opacity-50"
                          >
                            {actionBusy ? 'جارٍ الحفظ...' : 'حفظ التعديلات'}
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => setEditingContactId(null)}
                            className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-700 text-sm"
                          >
                            إلغاء
                          </button>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div key={ct.id} className="py-3 flex items-center justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span dir="ltr" className="font-medium text-sm">{ct.value}</span>
                          {ct.phone_type && (
                            <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${PHONE_TYPE_LABELS[ct.phone_type].badge}`}>
                              {PHONE_TYPE_LABELS[ct.phone_type].ar}
                            </span>
                          )}
                          {ct.is_primary === 1 && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300 font-medium">
                              أساسي
                            </span>
                          )}
                          {warmthLabel && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 font-medium">
                              {warmthLabel}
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
                        <button
                          type="button"
                          onClick={() => startEditContact(ct)}
                          aria-label="تعديل جهة الاتصال"
                          title="تعديل المعلومات"
                          className="touch-target w-10 h-10 rounded-xl bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-teal-50 dark:hover:bg-teal-950 hover:text-teal-700 dark:hover:text-teal-300 flex items-center justify-center"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        {ct.contact_type === 'phone' ? (
                          <>
                            <a
                              href={`tel:${ct.value}`}
                              className="touch-target w-11 h-11 rounded-xl bg-sky-50 dark:bg-sky-950 text-sky-700 dark:text-sky-300 flex items-center justify-center"
                              aria-label="اتصال"
                            >
                              <Phone className="w-4 h-4" />
                            </a>
                            <button
                              type="button"
                              onClick={() => {
                                setOutChannel('whatsapp');
                                setOutContactId(ct.id);
                                setSubTab('outreach');
                                window.scrollTo({ top: 0, behavior: 'smooth' });
                              }}
                              className="touch-target w-11 h-11 rounded-xl bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 flex items-center justify-center"
                              aria-label="رسالة واتساب لهذا الرقم"
                              title="رسالة واتساب لهذا الرقم"
                            >
                              <MessageCircle className="w-4 h-4" />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => { setOutChannel('email'); setOutContactId(ct.id); setSubTab('outreach'); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                            className="touch-target w-11 h-11 rounded-xl bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 flex items-center justify-center"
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
                  );
                })}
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
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="text-stone-500">{formatRiyadhDateTime(v.visited_at)}</span>
                          <button
                            type="button"
                            onClick={() => setEditingVisit(v)}
                            aria-label="تعديل الزيارة"
                            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-stone-500 hover:bg-white/70 dark:hover:bg-stone-800"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!(await confirm({ title: 'حذف الزيارة', message: 'حذف هذه الزيارة؟ ستُعاد حالة الشركة تلقائياً.', confirmText: 'حذف', danger: true }))) return;
                              try {
                                await apiFetch(`/api/companies/${companyId}/visits/${v.id}`, { method: 'DELETE' });
                                toastSuccess('تم حذف الزيارة وتحديث الحالة ✓');
                                await loadAll();
                              } catch (err) {
                                toastError(err instanceof Error ? err.message : 'تعذر حذف الزيارة');
                              }
                            }}
                            aria-label="حذف الزيارة"
                            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      {v.met_person && <div className="text-xs">قابلت: {v.met_person} {v.met_role ? `(${v.met_role})` : ''}</div>}
                      {v.tech_stack && <div className="text-xs text-stone-600 dark:text-stone-300">التقنيات: {v.tech_stack}</div>}
                      {v.notes && <p className="text-xs text-stone-600 dark:text-stone-300">{v.notes}</p>}
                      {v.photo_data && (
                        <button
                          type="button"
                          onClick={() => setLightboxPhoto(v.photo_data!)}
                          className="mt-2 block text-right group"
                          title="اضغط لتكبير الصورة"
                        >
                          <img
                            src={v.photo_data}
                            alt="صورة الزيارة"
                            className="rounded-lg max-h-44 object-cover border border-stone-200 dark:border-stone-800 cursor-zoom-in group-hover:opacity-90 transition-opacity"
                          />
                          <span className="text-[10px] text-teal-700 dark:text-teal-400">اضغط لتكبير الصورة</span>
                        </button>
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
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="text-stone-500">{formatRiyadhDateTime(cl.called_at)}</span>
                          <button
                            type="button"
                            onClick={() => setEditingCall(cl)}
                            aria-label="تعديل المكالمة"
                            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-stone-500 hover:bg-white/70 dark:hover:bg-stone-800"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!(await confirm({ title: 'حذف المكالمة', message: 'حذف هذه المكالمة؟ ستُعاد حالة الشركة تلقائياً.', confirmText: 'حذف', danger: true }))) return;
                              try {
                                await apiFetch(`/api/companies/${companyId}/calls/${cl.id}`, { method: 'DELETE' });
                                toastSuccess('تم حذف المكالمة وتحديث الحالة ✓');
                                await loadAll();
                              } catch (err) {
                                toastError(err instanceof Error ? err.message : 'تعذر حذف المكالمة');
                              }
                            }}
                            aria-label="حذف المكالمة"
                            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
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

      {subTab === 'call' && (
        <CallTab
          company={company}
          phones={phones}
          callScriptText={callScriptText}
          callForm={callForm}
          setCallForm={setCallForm}
          actionBusy={actionBusy}
          onLogCall={handleLogCall}
        />
      )}

      {subTab === 'visit' && (
        <VisitTab
          visitForm={visitForm}
          setVisitForm={setVisitForm}
          existingContacts={contacts}
          actionBusy={actionBusy}
          photoBusy={photoBusy}
          onPhotoUpload={handlePhotoUpload}
          onPreviewPhoto={(src) => setLightboxPhoto(src)}
          onApplyCardScan={handleApplyCardScan}
          onLogVisit={handleLogVisit}
        />
      )}

      {subTab === 'interview' && (
        <InterviewTab
          companyId={companyId}
          company={company}
          interviews={data.interviews ?? []}
          ivForm={ivForm}
          setIvForm={setIvForm}
          editingInterviewId={editingInterviewId}
          setEditingInterviewId={setEditingInterviewId}
          actionBusy={actionBusy}
          setActionBusy={setActionBusy}
          showToast={showToast}
          onReload={loadAll}
          onOpenOutreachStage={(stage) => {
            const match = templates.find((t) => t.stage === stage);
            if (match) setOutTemplateId(match.id);
            setSubTab('outreach');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        />
      )}

      {subTab === 'outreach' && (
        <OutreachTab
          companyId={companyId}
          company={company}
          phones={phones}
          emails={emails}
          templates={templates}
          cvs={cvs}
          outChannel={outChannel}
          setOutChannel={setOutChannel}
          outContactId={outContactId}
          setOutContactId={setOutContactId}
          outTemplateId={outTemplateId}
          setOutTemplateId={setOutTemplateId}
          outCvId={outCvId}
          setOutCvId={setOutCvId}
          outContactName={outContactName}
          setOutContactName={setOutContactName}
          outActivity={outActivity}
          setOutActivity={setOutActivity}
          outSubject={outSubject}
          setOutSubject={setOutSubject}
          outBody={outBody}
          setOutBody={setOutBody}
          outMissing={outMissing}
          selectedOutContact={selectedOutContact}
          actionBusy={actionBusy}
          onSend={handleSendOutreach}
          onCopyAndLog={handleCopyAndLogOutreach}
          onShareCvFile={handleShareCvFile}
          onToggleConsent={handleToggleConsent}
          showToast={showToast}
          onReload={loadAll}
        />
      )}

      {showEditCompany && (
        <EditCompanyModal
          company={company}
          onClose={() => setShowEditCompany(false)}
          onSave={async (patch) => {
            return await patchCompany(patch, 'تم تحديث بيانات الشركة ✓');
          }}
          onDelete={async () => {
            if (!(await confirm({ title: 'حذف الشركة نهائياً', message: `هل أنت متأكد من حذف «${company.name_display}» وكل مكالماتها وزياراتها وجهات اتصالها؟ لا يمكن التراجع.`, confirmText: 'حذف نهائي', danger: true }))) {
              return;
            }
            try {
              await apiFetch(`/api/companies/${companyId}`, { method: 'DELETE' });
              clearDraft(`call:${companyId}`);
              clearDraft(`visit:${companyId}`);
              toastSuccess('تم حذف الشركة ✓');
              onBack();
            } catch (err) {
              toastError(err instanceof Error ? err.message : 'تعذر حذف الشركة');
            }
          }}
        />
      )}

      {editingCall && (
        <EditCallModal
          call={editingCall}
          onClose={() => setEditingCall(null)}
          onSave={async (patch) => {
            try {
              await apiFetch(`/api/companies/${companyId}/calls/${editingCall.id}`, {
                method: 'PATCH',
                body: JSON.stringify(patch),
              });
              toastSuccess('تم تعديل المكالمة وتحديث الحالة ✓');
              await loadAll();
            } catch (err) {
              toastError(err instanceof Error ? err.message : 'تعذر تعديل المكالمة');
              throw err;
            }
          }}
        />
      )}

      {editingVisit && (
        <EditVisitModal
          visit={editingVisit}
          onClose={() => setEditingVisit(null)}
          onSave={async (patch) => {
            try {
              await apiFetch(`/api/companies/${companyId}/visits/${editingVisit.id}`, {
                method: 'PATCH',
                body: JSON.stringify(patch),
              });
              toastSuccess('تم تعديل الزيارة وتحديث الحالة ✓');
              await loadAll();
            } catch (err) {
              toastError(err instanceof Error ? err.message : 'تعذر تعديل الزيارة');
              throw err;
            }
          }}
        />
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

      {/* Full-Screen Photo Lightbox for reading business cards & doorplates */}
      {lightboxPhoto && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[130] bg-black/90 backdrop-blur-xs flex flex-col items-center justify-center p-3"
          onClick={() => setLightboxPhoto(null)}
        >
          <div className="w-full max-w-3xl flex items-center justify-between gap-2 pb-2" onClick={(e) => e.stopPropagation()}>
            <a
              href={lightboxPhoto}
              download={`ziyarat-visit-${company.name_display.replace(/\s+/g, '_')}.webp`}
              className="touch-target px-3.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-medium inline-flex items-center gap-1.5"
            >
              حفظ الصورة
            </a>
            <button
              type="button"
              onClick={() => setLightboxPhoto(null)}
              className="touch-target px-3.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold"
            >
              إغلاق ✕
            </button>
          </div>
          <img
            src={lightboxPhoto}
            alt="صورة مكبّرة"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[82vh] max-w-full rounded-xl object-contain shadow-2xl"
          />
        </div>
      )}

      {/* Sticky Mobile Field Action Bar (replaces bottom nav inside CompanyDetailPage) */}
      <div className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-stone-900/95 backdrop-blur border-t border-stone-200 dark:border-stone-800 px-2.5 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] shadow-lg">
        <div className="grid grid-cols-4 gap-1.5">
          {phones[0] ? (
            <a
              href={`tel:${phones[0].value}`}
              className="touch-target rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold flex items-center justify-center gap-1"
            >
              <Phone className="w-4 h-4" />
              <span>اتصال</span>
            </a>
          ) : (
            <button
              type="button"
              onClick={() => setSubTab('call')}
              className="touch-target rounded-xl bg-stone-100 dark:bg-stone-800 text-stone-500 text-xs font-medium flex items-center justify-center gap-1"
            >
              <Phone className="w-4 h-4" />
              <span>مكالمة</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setSubTab('outreach');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="touch-target rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1"
          >
            <MessageCircle className="w-4 h-4" />
            <span>رسالة</span>
          </button>
          <button
            type="button"
            onClick={() => setShowQr(true)}
            className="touch-target rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold flex items-center justify-center gap-1"
          >
            <QrCode className="w-4 h-4" />
            <span>QR</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSubTab('visit');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="touch-target rounded-xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-xs font-bold flex items-center justify-center gap-1"
          >
            <MapPin className="w-4 h-4" />
            <span>زيارة</span>
          </button>
        </div>
      </div>
    </div>
  );
}
