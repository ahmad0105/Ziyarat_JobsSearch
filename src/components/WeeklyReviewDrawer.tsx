import { useEffect, useState } from 'react';
import { CheckCircle2, ChevronLeft, Clock, Flame, Sparkles, TrendingUp, X } from 'lucide-react';
import { apiFetchWithOfflineQueue } from '../lib/offlineQueue';
import { useBodyScrollLock } from '../lib/scrollLock';
import { useToast } from './ToastConfirm';
import { addSaudiBusinessDaysIso } from '../../shared/saudiCalendar';
import { PIPELINE_LABELS } from '../../shared/utils';

export interface WeeklyReviewData {
  weeklySummary: {
    calls_7d: number;
    calls_prev7d: number;
    visits_7d: number;
    visits_prev7d: number;
    messages_7d: number;
    messages_prev7d: number;
    cv_views_7d: number;
    cv_views_prev7d: number;
  };
  bestCallHours: { riyadh_hour: number; total: number; positive: number }[];
  fitBandRoi: { band: string; total: number; contacted: number; interviewing: number }[];
  staleWarm: {
    id: string;
    name_display: string;
    district: string | null;
    pipeline_status: string;
    last_contact_at: string;
    fit_score: number | null;
  }[];
}

interface WeeklyReviewDrawerProps {
  data: WeeklyReviewData;
  onClose: () => void;
  onOpenCompany: (id: string) => void;
  onRescued: () => void;
}

const BAND_LABELS: Record<string, string> = {
  hot: 'ملاءمة عالية (60+)',
  warm: 'ملاءمة متوسطة (35–59)',
  other: 'أخرى / غير مقيّمة',
};

function deltaBadge(cur: number, prev: number) {
  const diff = cur - prev;
  if (diff === 0) return <span className="text-[11px] text-stone-400">نفس الأسبوع الماضي</span>;
  return (
    <span className={`text-[11px] font-bold ${diff > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
      {diff > 0 ? `+${diff}` : diff} مقارنة بالسابق
    </span>
  );
}

export function WeeklyReviewDrawer({ data, onClose, onOpenCompany, onRescued }: WeeklyReviewDrawerProps) {
  const { toastError } = useToast();
  useBodyScrollLock(true);
  const [step, setStep] = useState(0);
  const [rescuedIds, setRescuedIds] = useState<string[]>([]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const ws = data.weeklySummary;
  const handleRescue = async (companyId: string) => {
    try {
      await apiFetchWithOfflineQueue(`/api/companies/${companyId}/snooze`, {
        method: 'POST',
        offlineLabel: 'إعادة جدولة فرصة دافئة',
        body: JSON.stringify({ until: addSaudiBusinessDaysIso(1) }),
      });
      setRescuedIds((prev) => [...prev, companyId]);
      onRescued();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذرت إعادة جدولة الشركة');
    }
  };

  const steps = ['إنجاز الأسبوع', 'ما الذي ينجح فعلاً؟', 'إنقاذ الفرص الصامتة'];

  return (
    <div
      className="fixed inset-0 z-[110] bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-stone-900 rounded-t-3xl sm:rounded-2xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-4 shadow-2xl border-t sm:border border-stone-200 dark:border-stone-800"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-teal-100 dark:bg-teal-950 text-teal-700 dark:text-teal-300 flex items-center justify-center">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base">مراجعة الخميس الأسبوعية (5 دقائق)</h3>
              <p className="text-[11px] text-stone-500">خطوة {step + 1} من {steps.length} · {steps[step]}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="touch-target w-11 h-11 rounded-xl flex items-center justify-center hover:bg-stone-100 dark:hover:bg-stone-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Step dots */}
        <div className="grid grid-cols-3 gap-1.5">
          {steps.map((label, i) => (
            <button
              key={label}
              type="button"
              onClick={() => setStep(i)}
              className={`h-2 rounded-full transition-colors ${
                i <= step ? 'bg-teal-600' : 'bg-stone-200 dark:bg-stone-800'
              }`}
              aria-label={label}
            />
          ))}
        </div>

        {step === 0 && (
          <div className="grid grid-cols-2 gap-2.5">
            {[
              { label: 'مكالمات', cur: ws.calls_7d, prev: ws.calls_prev7d },
              { label: 'زيارات', cur: ws.visits_7d, prev: ws.visits_prev7d },
              { label: 'رسائل', cur: ws.messages_7d, prev: ws.messages_prev7d },
              { label: 'فتحات CV بشرية', cur: ws.cv_views_7d, prev: ws.cv_views_prev7d },
            ].map((item) => (
              <div key={item.label} className="p-3.5 rounded-2xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-1">
                <div className="text-xs text-stone-500">{item.label}</div>
                <div className="text-2xl font-bold tabular-nums">{item.cur}</div>
                {deltaBadge(item.cur, item.prev)}
              </div>
            ))}
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <div className="space-y-2">
              <h4 className="font-bold text-xs flex items-center gap-1.5 text-stone-700 dark:text-stone-200">
                <TrendingUp className="w-3.5 h-3.5 text-teal-600" />
                <span>عائد شرائح الملاءمة (Fit Score)</span>
              </h4>
              {data.fitBandRoi.length === 0 ? (
                <p className="text-xs text-stone-400">لا توجد بيانات كافية بعد.</p>
              ) : (
                <div className="space-y-1.5">
                  {data.fitBandRoi.map((b) => (
                    <div key={b.band} className="p-2.5 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 flex items-center justify-between text-xs">
                      <span className="font-medium">{BAND_LABELS[b.band] ?? b.band}</span>
                      <span className="text-stone-500">
                        {b.contacted}/{b.total} تواصل · <strong className="text-purple-700 dark:text-purple-400">{b.interviewing} مقابلة</strong>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <h4 className="font-bold text-xs flex items-center gap-1.5 text-stone-700 dark:text-stone-200">
                <Clock className="w-3.5 h-3.5 text-sky-600" />
                <span>أفضل ساعات الرد (توقيت جدة)</span>
              </h4>
              {data.bestCallHours.length === 0 ? (
                <p className="text-xs text-stone-400">سجّل المزيد من المكالمات لمعرفة أفضل أوقات الرد.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {data.bestCallHours.map((h) => (
                    <div key={h.riyadh_hour} className="px-3 py-1.5 rounded-xl bg-sky-50 dark:bg-sky-950/50 border border-sky-200 dark:border-sky-900 text-xs">
                      <strong dir="ltr">{String(h.riyadh_hour).padStart(2, '0')}:00</strong>
                      <span className="text-stone-500 mr-1.5">{h.positive}/{h.total} إيجابي</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-2.5">
            <h4 className="font-bold text-xs flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
              <Flame className="w-3.5 h-3.5 text-amber-600" />
              <span>فرص دافئة صامتة منذ أكثر من 7 أيام</span>
            </h4>
            {data.staleWarm.length === 0 ? (
              <div className="p-6 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-center space-y-1.5">
                <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
                <p className="text-sm font-bold text-emerald-800 dark:text-emerald-300">ممتاز! لا توجد فرص دافئة منسية.</p>
              </div>
            ) : (
              <div className="space-y-2">
                {data.staleWarm.map((co) => {
                  const done = rescuedIds.includes(co.id);
                  return (
                    <div key={co.id} className="p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenCompany(co.id);
                        }}
                        className="text-right min-w-0 flex-1"
                      >
                        <div className="font-bold text-sm truncate">{co.name_display}</div>
                        <div className="text-[11px] text-stone-500">
                          {co.district || 'جدة'} · {PIPELINE_LABELS[co.pipeline_status] ?? co.pipeline_status}
                        </div>
                      </button>
                      <button
                        type="button"
                        disabled={done}
                        onClick={() => handleRescue(co.id)}
                        className={`touch-target px-3 rounded-xl text-xs font-bold shrink-0 ${
                          done
                            ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                            : 'bg-teal-700 hover:bg-teal-800 text-white'
                        }`}
                      >
                        {done ? 'أُضيفت ✓' : 'لأول يوم عمل'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-2">
          <button
            type="button"
            disabled={step === 0}
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium disabled:opacity-40"
          >
            السابق
          </button>
          {step < steps.length - 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => s + 1)}
              className="touch-target px-5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold inline-flex items-center gap-1"
            >
              <span>التالي</span>
              <ChevronLeft className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="touch-target px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold"
            >
              إنهاء المراجعة ✓
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
