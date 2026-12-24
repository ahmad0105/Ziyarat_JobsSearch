import { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  MessageCircle,
  Phone,
  PhoneCall,
  X,
  CheckCircle2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { apiFetchWithOfflineQueue, isQueuedResult } from '../lib/offlineQueue';
import type { CallOutcome, Company, UserProfile } from '../../shared/types';
import { CALL_OUTCOME_LABELS, PHONE_TYPE_LABELS } from '../../shared/utils';

interface CallSprintModalProps {
  companies: Company[];
  onClose: () => void;
  onLogged: () => void;
  onOpenCompany: (id: string) => void;
}

const OUTCOME_COLORS: Record<CallOutcome, string> = {
  visit_welcomed: 'bg-emerald-700 hover:bg-emerald-800 text-white border-emerald-700',
  send_email: 'bg-teal-700 hover:bg-teal-800 text-white border-teal-700',
  call_later: 'bg-amber-600 hover:bg-amber-700 text-white border-amber-600',
  no_answer: 'bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 border-stone-200 dark:border-stone-700',
  no_openings: 'bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 border-stone-200 dark:border-stone-700',
  wrong_number: 'bg-red-50 dark:bg-red-950/60 hover:bg-red-100 text-red-700 dark:text-red-300 border-red-200 dark:border-red-900',
};

export function CallSprintModal({ companies, onClose, onLogged, onOpenCompany }: CallSprintModalProps) {
  const callable = companies.filter((c) => c.primary_phone && c.do_not_contact !== 1);
  const [idx, setIdx] = useState(0);
  const [notes, setNotes] = useState('');
  const [script, setScript] = useState('');
  const [saving, setSaving] = useState(false);
  const [loggedCount, setLoggedCount] = useState(0);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ profile: UserProfile }>('/api/settings')
      .then((res) => setScript(res.profile?.call_script ?? ''))
      .catch(() => {});
  }, []);

  if (callable.length === 0) {
    return (
      <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
        <div className="bg-white dark:bg-stone-900 rounded-2xl max-w-sm w-full p-6 text-center space-y-4">
          <PhoneCall className="w-10 h-10 mx-auto text-stone-400" />
          <p className="font-bold text-sm">لا توجد شركات بأرقام هواتف في الصفحة الحالية</p>
          <p className="text-xs text-stone-500">جرّب تفعيل فلتر «يوجد رقم» أو «جوال» ثم افتح جلسة الاتصالات.</p>
          <button type="button" onClick={onClose} className="w-full touch-target rounded-xl bg-teal-700 text-white text-sm font-medium">
            إغلاق
          </button>
        </div>
      </div>
    );
  }

  const done = idx >= callable.length;
  const cur = callable[Math.min(idx, callable.length - 1)];
  const waDigits = cur.primary_phone?.replace(/\D/g, '') ?? '';

  const handleLog = async (outcome: CallOutcome) => {
    setSaving(true);
    setStatusMsg(null);
    try {
      const res = await apiFetchWithOfflineQueue(`/api/companies/${cur.id}/calls`, {
        method: 'POST',
        offlineLabel: `مكالمة سريعة: ${cur.name_display}`,
        body: JSON.stringify({
          outcome,
          notes: notes.trim() || null,
        }),
      });
      setLoggedCount((n) => n + 1);
      setNotes('');
      setStatusMsg(
        isQueuedResult(res)
          ? 'حُفظت في طابور الأوفلاين ✓'
          : `تم تسجيل: ${CALL_OUTCOME_LABELS[outcome]} ✓`
      );
      onLogged();
      setTimeout(() => {
        setStatusMsg(null);
        setIdx((i) => i + 1);
      }, 350);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'تعذر حفظ المكالمة');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white dark:bg-stone-900 w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl max-h-[94vh] overflow-y-auto p-5 space-y-4 shadow-2xl">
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
            onClick={onClose}
            aria-label="إغلاق"
            className="touch-target flex items-center justify-center rounded-xl hover:bg-stone-100 dark:hover:bg-stone-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Progress bar */}
        <div className="h-1.5 rounded-full bg-stone-100 dark:bg-stone-800 overflow-hidden">
          <div
            className="h-full bg-sky-600 transition-all duration-300"
            style={{ width: `${Math.round((Math.min(idx, callable.length) / callable.length) * 100)}%` }}
          />
        </div>

        {done ? (
          <div className="py-8 text-center space-y-3">
            <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
            <h4 className="font-bold text-lg">أحسنت! انهيت جلسة الاتصالات 🎉</h4>
            <p className="text-sm text-stone-500">سجّلت {loggedCount} مكالمة من أصل {callable.length} شركة.</p>
            <button
              type="button"
              onClick={onClose}
              className="touch-target px-6 rounded-xl bg-teal-700 text-white font-medium text-sm"
            >
              العودة للشركات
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
                    {cur.primary_phone_type && PHONE_TYPE_LABELS[cur.primary_phone_type] && (
                      <span className={`text-[10px] px-1.5 py-0.5 rounded ${PHONE_TYPE_LABELS[cur.primary_phone_type].badge}`}>
                        {PHONE_TYPE_LABELS[cur.primary_phone_type].ar}
                      </span>
                    )}
                    {cur.careers_url && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-950 text-purple-700 dark:text-purple-300">
                        رابط وظائف ✓
                      </span>
                    )}
                  </div>
                  <h4 className="font-bold text-lg leading-snug">{cur.name_display}</h4>
                  <p className="text-xs text-stone-500">
                    {cur.district || cur.address || 'جدة'}
                    {cur.hub_building ? ` · ${cur.hub_building.split('(')[0].trim()}` : ''}
                    {cur.specialty || cur.category ? ` · ${cur.specialty || cur.category}` : ''}
                  </p>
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
              {cur.detected_tech_stack && (
                <div className="flex flex-wrap gap-1 pt-1">
                  {cur.detected_tech_stack.split(',').slice(0, 4).map((t) => (
                    <span key={t.trim()} dir="ltr" className="text-[10px] px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300">
                      {t.trim()}
                    </span>
                  ))}
                </div>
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
              {cur.primary_phone_type === 'mobile' ? (
                <a
                  href={`https://wa.me/${waDigits}`}
                  target="_blank"
                  rel="noreferrer"
                  className="touch-target h-12 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm flex items-center justify-center gap-2"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>واتساب</span>
                </a>
              ) : (
                <div className="h-12 rounded-xl border border-dashed border-stone-200 dark:border-stone-700 text-xs text-stone-400 flex items-center justify-center">
                  رقم غير جوال (اتصال فقط)
                </div>
              )}
            </div>

            {/* Call script reminder */}
            {script && (
              <details className="rounded-xl bg-teal-50/70 dark:bg-teal-950/30 border border-teal-200/80 dark:border-teal-900/60 p-3 text-xs">
                <summary className="cursor-pointer font-bold text-teal-900 dark:text-teal-200 select-none">
                  نص المكالمة السريع ▾
                </summary>
                <p className="mt-2 whitespace-pre-wrap leading-relaxed text-stone-700 dark:text-stone-300">
                  {script}
                </p>
              </details>
            )}

            {/* Quick note */}
            <input
              placeholder="ملاحظة سريعة (اسم الشخص / أفضل وقت)..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />

            {statusMsg && (
              <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-xs text-center font-medium">
                {statusMsg}
              </div>
            )}

            {/* 1-tap Outcome Grid (auto-advances!) */}
            <div className="space-y-1.5">
              <div className="text-[11px] text-stone-500 font-medium">سجّل النتيجة للانتقال التلقائي للتالية:</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {(['visit_welcomed', 'send_email', 'call_later', 'no_answer', 'no_openings', 'wrong_number'] as CallOutcome[]).map((outcome) => (
                  <button
                    key={outcome}
                    type="button"
                    disabled={saving}
                    onClick={() => handleLog(outcome)}
                    className={`touch-target px-3 rounded-xl border text-xs font-bold transition-colors disabled:opacity-50 ${OUTCOME_COLORS[outcome]}`}
                  >
                    {CALL_OUTCOME_LABELS[outcome]}
                  </button>
                ))}
              </div>
            </div>

            {/* Navigation */}
            <div className="flex items-center justify-between pt-2 border-t border-stone-100 dark:border-stone-800">
              <button
                type="button"
                disabled={idx === 0}
                onClick={() => { setNotes(''); setIdx((i) => Math.max(0, i - 1)); }}
                className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 text-xs font-medium inline-flex items-center gap-1 disabled:opacity-40"
              >
                <ChevronRight className="w-4 h-4" />
                <span>السابقة</span>
              </button>
              <button
                type="button"
                onClick={() => { setNotes(''); setIdx((i) => i + 1); }}
                className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 text-xs font-medium inline-flex items-center gap-1"
              >
                <span>تخطي للتالية</span>
                <ChevronLeft className="w-4 h-4" />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
