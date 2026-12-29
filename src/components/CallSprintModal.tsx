import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  MessageCircle,
  Phone,
  PhoneCall,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { apiFetchWithOfflineQueue, isQueuedResult } from '../lib/offlineQueue';
import { useBodyScrollLock } from '../lib/scrollLock';
import { useToast } from './ToastConfirm';
import type { CallOutcome, Company, UserProfile } from '../../shared/types';
import { CALL_OUTCOME_LABELS, PHONE_TYPE_LABELS, normalizeSaudiPhone } from '../../shared/utils';

interface CallSprintModalProps {
  companies: Company[];
  onClose: () => void;
  onLogged: () => void;
  onOpenCompany: (id: string) => void;
  preferPriority?: boolean;
}

interface PriorityApiItem {
  id: string;
  name_display: string;
  company_class: 'A' | 'B' | 'excluded';
  district: string | null;
  category: string | null;
  specialty: string | null;
  pipeline_status: Company['pipeline_status'];
  primary_phone: string | null;
  primary_phone_type?: Company['primary_phone_type'];
  primary_whatsapp_consent?: number;
  fit_score?: number | null;
  score_reason?: string | null;
  hub_building?: string | null;
  score?: number;
  reasons?: string[];
}

const OUTCOMES_ORDER: CallOutcome[] = [
  'visit_welcomed',
  'send_email',
  'call_later',
  'no_answer',
  'no_openings',
  'wrong_number',
];

const OUTCOME_COLORS: Record<CallOutcome, string> = {
  visit_welcomed: 'bg-emerald-700 hover:bg-emerald-800 text-white border-emerald-700',
  send_email: 'bg-teal-700 hover:bg-teal-800 text-white border-teal-700',
  call_later: 'bg-amber-600 hover:bg-amber-700 text-white border-amber-600',
  no_answer: 'bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 border-stone-200 dark:border-stone-700',
  no_openings: 'bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 border-stone-200 dark:border-stone-700',
  wrong_number: 'bg-red-50 dark:bg-red-950/60 hover:bg-red-100 text-red-700 dark:text-red-300 border-red-200 dark:border-red-900',
};

export function CallSprintModal({
  companies,
  onClose,
  onLogged,
  onOpenCompany,
  preferPriority = true,
}: CallSprintModalProps) {
  const { toastError } = useToast();
  useBodyScrollLock(true);
  const [source, setSource] = useState<'priority' | 'page'>(preferPriority ? 'priority' : 'page');
  const [priorityQueue, setPriorityQueue] = useState<(Company & { _reasons?: string[]; _score?: number; _waConsent?: number })[]>([]);
  const [priorityLoading, setPriorityLoading] = useState(preferPriority);
  const [idx, setIdx] = useState(0);
  const [notes, setNotes] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [appointmentAt, setAppointmentAt] = useState('');
  const [waConsent, setWaConsent] = useState(false);
  const [script, setScript] = useState('');
  const [saving, setSaving] = useState(false);
  const [loggedCount, setLoggedCount] = useState(0);
  const [pendingCommit, setPendingCommit] = useState<{
    company: Company;
    outcome: CallOutcome;
    notes: string;
    contactPerson: string;
    appointmentAt: string;
    waConsent: boolean;
    prevIdx: number;
  } | null>(null);
  const timerRef = useRef<number | null>(null);
  const pendingRef = useRef<typeof pendingCommit>(null);
  pendingRef.current = pendingCommit;

  useEffect(() => {
    apiFetch<{ profile: UserProfile }>('/api/settings')
      .then((res) => setScript(res.profile?.call_script ?? ''))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!preferPriority && source !== 'priority') return;
    if (priorityQueue.length > 0) return;
    setPriorityLoading(true);
    apiFetch<{ items: PriorityApiItem[] }>('/api/priority')
      .then((res) => {
        const mapped = (res.items ?? [])
          .filter((i) => i.primary_phone)
          .map((i) => ({
            id: i.id,
            name_display: i.name_display,
            company_class: i.company_class,
            district: i.district,
            category: i.category,
            specialty: i.specialty,
            pipeline_status: i.pipeline_status,
            primary_phone: i.primary_phone,
            primary_phone_type: i.primary_phone_type ?? null,
            fit_score: i.fit_score ?? null,
            score_reason: i.score_reason ?? null,
            hub_building: i.hub_building ?? null,
            do_not_contact: 0,
            _reasons: i.reasons,
            _score: i.score,
            _waConsent: i.primary_whatsapp_consent ?? 0,
          })) as (Company & { _reasons?: string[]; _score?: number; _waConsent?: number })[];
        setPriorityQueue(mapped);
      })
      .catch(() => setSource('page'))
      .finally(() => setPriorityLoading(false));
  }, [preferPriority, source, priorityQueue.length]);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      // Flush any uncommitted outcome on sudden unmount/back-nav so no call is ever silently dropped
      const pending = pendingRef.current;
      if (pending) {
        pendingRef.current = null;
        let appointmentIso: string | null = null;
        if (pending.appointmentAt) {
          const parsed = new Date(`${pending.appointmentAt}:00+03:00`);
          if (!Number.isNaN(parsed.getTime())) appointmentIso = parsed.toISOString();
        }
        void apiFetchWithOfflineQueue(`/api/companies/${pending.company.id}/calls`, {
          method: 'POST',
          offlineLabel: `مكالمة سريعة: ${pending.company.name_display}`,
          body: JSON.stringify({
            outcome: pending.outcome,
            contact_person: pending.contactPerson.trim() || null,
            appointment_at: appointmentIso,
            whatsapp_consent: pending.waConsent,
            notes: pending.notes.trim() || null,
          }),
        }).catch(() => {});
      }
    };
  }, []);

  const pageCallable = companies.filter((c) => c.primary_phone && c.do_not_contact !== 1) as (Company & {
    _reasons?: string[];
    _score?: number;
    _waConsent?: number;
  })[];
  const callable = source === 'priority' ? priorityQueue : pageCallable;

  const commitCall = async (payload: NonNullable<typeof pendingCommit>) => {
    pendingRef.current = null;
    setSaving(true);
    try {
      let appointmentIso: string | null = null;
      if (payload.appointmentAt) {
        const parsed = new Date(`${payload.appointmentAt}:00+03:00`);
        if (!Number.isNaN(parsed.getTime())) appointmentIso = parsed.toISOString();
      }
      const res = await apiFetchWithOfflineQueue(`/api/companies/${payload.company.id}/calls`, {
        method: 'POST',
        offlineLabel: `مكالمة سريعة: ${payload.company.name_display}`,
        body: JSON.stringify({
          outcome: payload.outcome,
          contact_person: payload.contactPerson.trim() || null,
          appointment_at: appointmentIso,
          whatsapp_consent: payload.waConsent,
          notes: payload.notes.trim() || null,
        }),
      });
      setLoggedCount((n) => n + 1);
      if (!isQueuedResult(res)) onLogged();
    } catch (err) {
      toastError(err instanceof Error ? `فشل حفظ المكالمة (${payload.company.name_display}): ${err.message}` : 'تعذر حفظ المكالمة');
    } finally {
      setSaving(false);
    }
  };

  const handleOutcome = (outcome: CallOutcome) => {
    if (done || saving || !cur) return;
    if (pendingCommit && timerRef.current) {
      window.clearTimeout(timerRef.current);
      void commitCall(pendingCommit);
    }
    const payload = {
      company: cur,
      outcome,
      notes,
      contactPerson,
      appointmentAt,
      waConsent,
      prevIdx: idx,
    };
    setPendingCommit(payload);
    setNotes('');
    setContactPerson('');
    setAppointmentAt('');
    setWaConsent(false);
    setIdx((i) => i + 1);

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setPendingCommit(null);
      void commitCall(payload);
    }, 2200);
  };

  const handleUndo = () => {
    if (!pendingCommit) return;
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setIdx(pendingCommit.prevIdx);
    setNotes(pendingCommit.notes);
    setContactPerson(pendingCommit.contactPerson);
    setAppointmentAt(pendingCommit.appointmentAt);
    setWaConsent(pendingCommit.waConsent);
    setPendingCommit(null);
  };

  const done = !priorityLoading && idx >= callable.length;
  const cur = callable[Math.min(idx, Math.max(0, callable.length - 1))];
  const waDigits = (normalizeSaudiPhone(cur?.primary_phone ?? '') ?? cur?.primary_phone ?? '').replace(/\D/g, '');

  // Laptop 1-6 hotkeys for rapid calling triage
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.key === 'Escape') {
        if (pendingCommit && timerRef.current) {
          window.clearTimeout(timerRef.current);
          void commitCall(pendingCommit);
        }
        onClose();
        return;
      }
      const num = Number.parseInt(e.key, 10);
      if (num >= 1 && num <= 6 && !done && cur) {
        e.preventDefault();
        handleOutcome(OUTCOMES_ORDER[num - 1]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!priorityLoading && callable.length === 0) {
    return (
      <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4" onClick={onClose}>
        <div role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} className="bg-white dark:bg-stone-900 rounded-2xl max-w-sm w-full p-6 text-center space-y-4">
          <PhoneCall className="w-10 h-10 mx-auto text-stone-400" />
          <p className="font-bold text-sm">لا توجد شركات بأرقام هواتف في هذه القائمة</p>
          <div className="flex gap-2 justify-center">
            <button
              type="button"
              onClick={() => {
                setSource(source === 'priority' ? 'page' : 'priority');
                setIdx(0);
              }}
              className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium"
            >
              تبديل المصدر
            </button>
            <button type="button" onClick={onClose} className="touch-target px-5 rounded-xl bg-teal-700 text-white text-xs font-medium">
              إغلاق
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={() => {
        if (pendingCommit && timerRef.current) {
          window.clearTimeout(timerRef.current);
          void commitCall(pendingCommit);
        }
        onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-stone-900 w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl max-h-[94vh] overflow-y-auto p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-4 shadow-2xl"
      >
        {/* Top bar */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300 flex items-center justify-center">
              <PhoneCall className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-base">جلسة الاتصالات السريعة</h3>
              <p className="text-[11px] text-stone-500">
                {done ? 'اكتملت الجلسة!' : `الشركة ${idx + 1} من ${callable.length}`} · مسجّل: {loggedCount}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              if (pendingCommit && timerRef.current) {
                window.clearTimeout(timerRef.current);
                void commitCall(pendingCommit);
              }
              onClose();
            }}
            aria-label="إغلاق"
            className="touch-target w-11 h-11 flex items-center justify-center rounded-xl hover:bg-stone-100 dark:hover:bg-stone-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Source switch (hidden when opened without page companies, e.g. from TodayPage) */}
        {pageCallable.length > 0 && (
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-stone-100 dark:bg-stone-800">
            <button
              type="button"
              onClick={() => {
                setSource('priority');
                setIdx(0);
              }}
              className={`h-9 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1 ${
                source === 'priority' ? 'bg-white dark:bg-stone-900 text-teal-700 dark:text-teal-300 shadow-xs' : 'text-stone-500'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>قائمة الأولوية ({priorityQueue.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSource('page');
                setIdx(0);
              }}
              className={`h-9 rounded-lg text-xs font-bold ${
                source === 'page' ? 'bg-white dark:bg-stone-900 text-teal-700 dark:text-teal-300 shadow-xs' : 'text-stone-500'
              }`}
            >
              الصفحة الحالية ({pageCallable.length})
            </button>
          </div>
        )}

        {/* 2s Undo Snackbar */}
        {pendingCommit && (
          <div className="p-3 rounded-xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 flex items-center justify-between gap-2 text-xs font-medium shadow-lg">
            <span className="truncate">
              تم تسجيل «{CALL_OUTCOME_LABELS[pendingCommit.outcome]}» لـ {pendingCommit.company.name_display}
            </span>
            <button
              type="button"
              onClick={handleUndo}
              className="px-3 py-1.5 rounded-lg bg-amber-400 text-stone-900 font-bold inline-flex items-center gap-1 shrink-0"
            >
              <Undo2 className="w-3.5 h-3.5" />
              <span>تراجع</span>
            </button>
          </div>
        )}

        {/* Progress bar */}
        <div className="h-1.5 rounded-full bg-stone-100 dark:bg-stone-800 overflow-hidden">
          <div
            className="h-full bg-sky-600 transition-all duration-300"
            style={{ width: `${callable.length ? Math.round((Math.min(idx, callable.length) / callable.length) * 100) : 0}%` }}
          />
        </div>

        {priorityLoading ? (
          <div className="h-44 rounded-2xl bg-stone-100 dark:bg-stone-800 animate-pulse" />
        ) : done ? (
          <div className="py-8 text-center space-y-3">
            <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
            <h4 className="font-bold text-lg">أحسنت! أنهيت جلسة الاتصالات 🎉</h4>
            <p className="text-sm text-stone-500">سجّلت {loggedCount} مكالمة من أصل {callable.length} شركة.</p>
            <button
              type="button"
              onClick={onClose}
              className="touch-target px-6 rounded-xl bg-teal-700 text-white font-medium text-sm"
            >
              العودة
            </button>
          </div>
        ) : (
          <>
            {/* Active company card */}
            <div className="p-4 rounded-2xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                        cur.company_class === 'A'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                      }`}
                    >
                      فئة {cur.company_class}
                    </span>
                    {cur.fit_score !== null && cur.fit_score !== undefined && cur.fit_score > 0 && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300">
                        ملاءمة {cur.fit_score}
                      </span>
                    )}
                    {cur.primary_phone_type && PHONE_TYPE_LABELS[cur.primary_phone_type] && (
                      <span className={`text-[10px] px-1.5 py-0.5 rounded ${PHONE_TYPE_LABELS[cur.primary_phone_type].badge}`}>
                        {PHONE_TYPE_LABELS[cur.primary_phone_type].ar}
                      </span>
                    )}
                  </div>
                  <h4 className="font-bold text-lg leading-snug">{cur.name_display}</h4>
                  <p className="text-xs text-stone-500">
                    {cur.district || cur.address || 'جدة'}
                    {cur.hub_building ? ` · ${cur.hub_building.split('(')[0].trim()}` : ''}
                    {cur.specialty || cur.category ? ` · ${cur.specialty || cur.category}` : ''}
                  </p>
                  {cur._reasons && cur._reasons.length > 0 && (
                    <p className="text-[11px] text-teal-700 dark:text-teal-400">
                      {cur._reasons.slice(0, 3).join(' · ')}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenCompany(cur.id);
                  }}
                  className="text-xs text-teal-700 dark:text-teal-400 inline-flex items-center gap-1 shrink-0"
                >
                  <span>التفاصيل</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
              {cur.score_reason && (
                <p className="text-[11px] text-stone-500 dark:text-stone-400">{cur.score_reason}</p>
              )}
            </div>

            {/* Big Call / WhatsApp Actions */}
            <div className="grid grid-cols-2 gap-2.5">
              <a
                href={`tel:${cur.primary_phone}`}
                className="touch-target h-12 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-sm"
              >
                <Phone className="w-4 h-4" />
                <span dir="ltr">{cur.primary_phone}</span>
              </a>
              {cur.primary_phone_type === 'mobile' || (!cur.primary_phone_type && cur.primary_phone?.startsWith('+9665')) ? (
                <a
                  href={`https://wa.me/${waDigits}?text=${encodeURIComponent(`السلام عليكم فريق ${cur.name_display}، تشرفت بالتواصل معكم بخصوص فرص هندسة البرمجيات في جدة.`)}`}
                  target="_blank"
                  rel="noreferrer"
                  title={cur._waConsent === 1 ? 'موافقة واتساب موثّقة' : 'تنبيه: لم تُوثّق موافقة واتساب بعد'}
                  className="touch-target h-12 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm flex items-center justify-center gap-1.5"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>{cur._waConsent === 1 ? 'واتساب ✓' : 'واتساب'}</span>
                </a>
              ) : (
                <div className="h-12 rounded-xl border border-dashed border-stone-200 dark:border-stone-700 text-xs text-stone-400 flex items-center justify-center">
                  اتصال هاتفي
                </div>
              )}
            </div>

            {/* Call script */}
            {script && (
              <details className="rounded-xl bg-teal-50/70 dark:bg-teal-950/30 border border-teal-200/80 dark:border-teal-900/60 p-3 text-xs">
                <summary className="cursor-pointer font-bold text-teal-900 dark:text-teal-200 select-none">
                  نص المكالمة السريع ▾
                </summary>
                <p className="mt-2 whitespace-pre-wrap leading-relaxed text-stone-700 dark:text-stone-300">{script}</p>
              </details>
            )}

            {/* Quick capture note + collapsible person/appointment/consent */}
            <input
              placeholder="ملاحظة سريعة..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
            <details className="rounded-xl border border-stone-200 dark:border-stone-800 px-3 py-2 text-xs">
              <summary className="cursor-pointer font-medium text-stone-600 dark:text-stone-300 select-none">
                + حفظ اسم الشخص / موعد زيارة / موافقة واتساب
              </summary>
              <div className="mt-2.5 space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    placeholder="اسم الشخص"
                    value={contactPerson}
                    onChange={(e) => setContactPerson(e.target.value)}
                    className="h-10 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs"
                  />
                  <input
                    type="datetime-local"
                    value={appointmentAt}
                    onChange={(e) => setAppointmentAt(e.target.value)}
                    className="h-10 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={waConsent}
                    onChange={(e) => setWaConsent(e.target.checked)}
                    className="w-4 h-4 rounded"
                  />
                  <span>وافق على استلام السيرة عبر واتساب</span>
                </label>
              </div>
            </details>

            {/* 1-tap Outcome Grid (keys 1-6 on laptop!) */}
            <div className="space-y-1.5">
              <div className="text-[11px] text-stone-500 font-medium">
                سجّل النتيجة (أو اضغط 1–6 على اللابتوب) للانتقال مع إمكانية التراجع:
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {OUTCOMES_ORDER.map((outcome, i) => (
                  <button
                    key={outcome}
                    type="button"
                    disabled={saving}
                    onClick={() => handleOutcome(outcome)}
                    className={`touch-target rounded-xl border text-xs font-bold transition-colors disabled:opacity-50 ${OUTCOME_COLORS[outcome]}`}
                  >
                    <span className="hidden sm:inline opacity-60 ml-1">{i + 1}.</span>
                    {CALL_OUTCOME_LABELS[outcome]}
                  </button>
                ))}
              </div>
            </div>

            {/* Skip / Prev controls */}
            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                disabled={idx <= 0}
                onClick={() => setIdx((i) => Math.max(0, i - 1))}
                className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 text-xs inline-flex items-center gap-1 disabled:opacity-40"
              >
                <ChevronRight className="w-4 h-4" />
                <span>السابقة</span>
              </button>
              <button
                type="button"
                onClick={() => setIdx((i) => i + 1)}
                className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 text-xs inline-flex items-center gap-1"
              >
                <span>تخطي</span>
                <ChevronLeft className="w-4 h-4" />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
