import { useRef } from 'react';
import { Briefcase, Calendar, MessageCircle, Trash2, Video } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { downloadIcsEvent } from '../../lib/ics';
import { apiFetchWithOfflineQueue } from '../../lib/offlineQueue';
import { useToast } from '../ToastConfirm';
import { addSaudiBusinessDaysIso } from '../../../shared/saudiCalendar';
import type { Company, InterviewOutcome, InterviewRecord, InterviewStage } from '../../../shared/types';
import {
  INTERVIEW_OUTCOME_LABELS,
  INTERVIEW_STAGE_LABELS,
  formatRiyadhDateTime,
} from '../../../shared/utils';
import type { InterviewFormState } from './types';

interface InterviewTabProps {
  companyId: string;
  company: Company;
  interviews: InterviewRecord[];
  ivForm: InterviewFormState;
  setIvForm: React.Dispatch<React.SetStateAction<InterviewFormState>>;
  editingInterviewId: string | null;
  setEditingInterviewId: React.Dispatch<React.SetStateAction<string | null>>;
  actionBusy: boolean;
  setActionBusy: React.Dispatch<React.SetStateAction<boolean>>;
  showToast: (msg: string) => void;
  onReload: () => Promise<void>;
  onOpenOutreachStage?: (stage: 'interview_confirm' | 'after_interview') => void;
}

const EMPTY_IV_FORM: InterviewFormState = {
  stage: 'hr',
  scheduled_at: '',
  meeting_url: '',
  location: '',
  interviewers: '',
  salary_range: '',
  outcome: 'scheduled',
  feedback: '',
  notes: '',
};

export function InterviewTab({
  companyId,
  company,
  interviews,
  ivForm,
  setIvForm,
  editingInterviewId,
  setEditingInterviewId,
  actionBusy,
  setActionBusy,
  showToast,
  onReload,
  onOpenOutreachStage,
}: InterviewTabProps) {
  const { confirm, toastError } = useToast();
  const formRef = useRef<HTMLDivElement>(null);

  return (
    <div className="space-y-4">
      <div ref={formRef} className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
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
                  scheduled_at: ivForm.scheduled_at
                    ? new Date(`${ivForm.scheduled_at}:00+03:00`).toISOString()
                    : null,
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
                setIvForm(EMPTY_IV_FORM);
                await onReload();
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
                setIvForm(EMPTY_IV_FORM);
              }}
              className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium"
            >
              إلغاء التعديل
            </button>
          )}
        </div>
      </div>

      {interviews.length > 0 && (
        <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-2.5">
          <h4 className="font-bold text-sm">سجل المقابلات ({interviews.length})</h4>
          <div className="divide-y divide-stone-100 dark:divide-stone-800">
            {interviews.map((iv) => (
              <div key={iv.id} className="py-3 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-sm">
                    {INTERVIEW_STAGE_LABELS[iv.stage]} · <span className="text-purple-700 dark:text-purple-400">{INTERVIEW_OUTCOME_LABELS[iv.outcome]}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {iv.meeting_url && (
                      <a
                        href={/^https?:\/\//i.test(iv.meeting_url) ? iv.meeting_url : `https://${iv.meeting_url}`}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2.5 py-1 rounded-lg bg-purple-50 dark:bg-purple-950 text-purple-700 dark:text-purple-300 text-xs inline-flex items-center gap-1"
                      >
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
                            ? new Date(new Date(iv.scheduled_at).getTime() + 3 * 3600 * 1000).toISOString().slice(0, 16)
                            : '',
                          meeting_url: iv.meeting_url ?? '',
                          location: iv.location ?? '',
                          interviewers: iv.interviewers ?? '',
                          salary_range: iv.salary_range ?? '',
                          outcome: iv.outcome,
                          feedback: iv.feedback ?? '',
                          notes: iv.notes ?? '',
                        });
                        formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
                          await onReload();
                        } catch (err) {
                          toastError(err instanceof Error ? err.message : 'فشل حذف المقابلة');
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
                {onOpenOutreachStage && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {iv.outcome === 'scheduled' && (
                      <button
                        type="button"
                        onClick={() => onOpenOutreachStage('interview_confirm')}
                        className="px-2.5 py-1.5 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 text-[11px] font-medium inline-flex items-center gap-1 hover:bg-teal-100"
                      >
                        <MessageCircle className="w-3 h-3" />
                        <span>رسالة تأكيد الموعد</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await apiFetchWithOfflineQueue(`/api/companies/${companyId}/snooze`, {
                            method: 'POST',
                            offlineLabel: 'جدولة متابعة بعد المقابلة',
                            body: JSON.stringify({ until: addSaudiBusinessDaysIso(3) }),
                          });
                          showToast('تمت جدولة متابعة بعد 3 أيام عمل ✓');
                        } catch {
                          // still open outreach
                        }
                        onOpenOutreachStage('after_interview');
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium inline-flex items-center gap-1 hover:bg-emerald-100"
                    >
                      <MessageCircle className="w-3 h-3" />
                      <span>شكر + متابعة (+3 أيام عمل)</span>
                    </button>
                  </div>
                )}
                {iv.feedback && <p className="text-xs text-stone-600 dark:text-stone-300">{iv.feedback}</p>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
