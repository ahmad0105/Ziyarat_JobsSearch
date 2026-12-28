import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Briefcase,
  Building2,
  Calendar,
  CalendarClock,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  MapPin,
  MessageCircle,
  Navigation,
  Phone,
  PhoneCall,
  Plus,
  RefreshCw,
  Route,
  Target,
  Video,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { apiFetchWithOfflineQueue, isQueuedResult } from '../lib/offlineQueue';
import { useToast } from '../components/ToastConfirm';
import { CallSprintModal } from '../components/CallSprintModal';
import { addSaudiBusinessDaysIso, getSaudiFieldRhythmHint } from '../../shared/saudiCalendar';
import { downloadIcsEvent } from '../lib/ics';
import {
  ACCESS_TYPE_LABELS,
  CALL_OUTCOME_LABELS,
  INTERVIEW_STAGE_LABELS,
  PIPELINE_LABELS,
  VISIT_OUTCOME_LABELS,
  formatRiyadhDateTime,
  normalizeSaudiPhone,
} from '../../shared/utils';
import type { DailyTargets, InterviewRecord } from '../../shared/types';

interface TodayData {
  hotCvViews?: {
    id: string;
    name_display: string;
    company_class: string;
    district: string | null;
    pipeline_status: string;
    fit_score: number | null;
    view_count: number;
    last_viewed_at: string;
    primary_phone: string | null;
  }[];
  dueFollowUps: {
    id: string;
    name_display: string;
    company_class: string;
    district: string | null;
    pipeline_status: string;
    hiring_stage?: string;
    access_type?: string;
    primary_phone?: string | null;
    primary_phone_type?: string | null;
    next_follow_up_at: string;
  }[];
  scheduledVisits: {
    id: string;
    name_display: string;
    company_class: string;
    district: string | null;
    address: string | null;
    hub_building?: string | null;
    access_type?: string;
    work_hours?: string | null;
    primary_phone?: string | null;
    lat: number | null;
    lng: number | null;
    next_follow_up_at: string | null;
  }[];
  upcomingInterviews?: InterviewRecord[];
  dailyProgress?: {
    calls_today: number;
    visits_today: number;
    messages_today: number;
  };
  dailyTargets?: DailyTargets;
  missingNextAction?: number;
  activeDaysThisWeek?: string[];
  stats: {
    active_total?: number;
    class_a?: number;
    class_b?: number;
    st_new?: number;
    st_called?: number;
    st_scheduled?: number;
    st_visited?: number;
    st_followup?: number;
    st_interviewing?: number;
  };
  recentCalls: {
    id: string;
    company_id: string;
    company_name: string;
    outcome: string;
    contact_person: string | null;
    called_at: string;
  }[];
  recentVisits: {
    id: string;
    company_id: string;
    company_name: string;
    outcome: string;
    met_person: string | null;
    cv_handed: number;
    visited_at: string;
  }[];
}

interface TodayPageProps {
  onOpenCompany: (id: string, initialTab?: 'overview' | 'call' | 'visit' | 'interview' | 'outreach') => void;
  onGoCompanies: (opts?: boolean | { openAdd?: boolean; addMode?: 'manual' | 'paste' | 'scan'; status?: string; hiringStage?: string; missingFollowUp?: boolean }) => void;
  onStartTour?: () => void;
  onNavigateTab?: (tab: 'settings' | 'cv' | 'templates' | 'companies') => void;
}

interface ReadinessState {
  profileReady: boolean;
  cvReady: boolean;
  templatesReady: boolean;
}

export function TodayPage({ onOpenCompany, onGoCompanies, onStartTour, onNavigateTab }: TodayPageProps) {
  const { confirm, toastSuccess, toastError } = useToast();
  const [data, setData] = useState<TodayData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showSprint, setShowSprint] = useState(false);
  const [triaging, setTriaging] = useState(false);
  const [readiness, setReadiness] = useState<ReadinessState | null>(null);
  const rhythmHint = getSaudiFieldRhythmHint();
  const READINESS_DONE_KEY = 'ziyarat_readiness_complete_v1';

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<TodayData>('/api/today');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات اليوم');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    try {
      if (localStorage.getItem(READINESS_DONE_KEY) === '1') return;
    } catch { /* ignore */ }
    Promise.all([
      apiFetch<{ profile?: { name?: string; phone?: string } }>('/api/settings').catch(() => null),
      apiFetch<{ cvs?: { is_default?: number; is_revoked?: number }[] }>('/api/cvs').catch(() => null),
      apiFetch<{ templates?: unknown[] }>('/api/templates').catch(() => null),
    ]).then(([s, c, t]) => {
      if (!s && !c && !t) return;
      const next = {
        profileReady: Boolean(s?.profile?.name?.trim() && s?.profile?.phone?.trim()),
        cvReady: Boolean(c?.cvs?.some((x) => x.is_revoked !== 1)),
        templatesReady: Boolean((t?.templates?.length ?? 0) > 0),
      };
      setReadiness(next);
      if (next.profileReady && next.cvReady && next.templatesReady) {
        try { localStorage.setItem(READINESS_DONE_KEY, '1'); } catch { /* ignore */ }
      }
    });
  }, []);

  const handleSnooze = async (companyId: string, opts: { days?: number; clear?: boolean; until?: string }) => {
    setBusyId(companyId);
    try {
      const res = await apiFetchWithOfflineQueue(`/api/companies/${companyId}/snooze`, {
        method: 'POST',
        offlineLabel: opts.clear ? 'إكمال متابعة' : 'تأجيل متابعة',
        body: JSON.stringify(opts),
      });
      if (isQueuedResult(res)) {
        toastSuccess('تم حفظ التأجيل في طابور الأوفلاين ✓');
        setData((prev) =>
          prev
            ? { ...prev, dueFollowUps: prev.dueFollowUps.filter((f) => f.id !== companyId) }
            : prev
        );
      } else {
        await load();
      }
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذر تحديث المتابعة');
    } finally {
      setBusyId(null);
    }
  };

  // Zero-Guilt Backlog Triage: spreads stale overdue follow-ups across next 5 Saudi business days in 1 atomic batch
  const handleTriageBacklog = async () => {
    if (!data?.dueFollowUps.length || triaging) return;
    const items = data.dueFollowUps.slice(3); // keep top 3 urgent for today
    if (items.length === 0) return;
    if (
      !(await confirm({
        title: 'توزيع المتأخرات على الأسبوع',
        message: `سيتم الإبقاء على أهم 3 متابعات لليوم، وتوزيع ${items.length} متابعة أخرى على أيام العمل الخمسة القادمة (الأحد–الخميس). متابعة؟`,
        confirmText: 'توزيع الآن',
      }))
    ) {
      return;
    }
    setTriaging(true);
    try {
      const payload = items.map((item, i) => ({
        companyId: item.id,
        follow_up_at: addSaudiBusinessDaysIso((i % 5) + 1),
      }));
      await apiFetchWithOfflineQueue('/api/followups/bulk-snooze', {
        method: 'POST',
        offlineLabel: `توزيع ${items.length} متابعة`,
        body: JSON.stringify({ items: payload }),
      });
      toastSuccess(`تم توزيع ${items.length} متابعة بهدوء على أيام العمل القادمة (الأحد–الخميس) ✓`);
      await load();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذر تنظيم المتأخرات');
    } finally {
      setTriaging(false);
    }
  };

  const st = data?.stats ?? {};
  const prog = data?.dailyProgress ?? { calls_today: 0, visits_today: 0, messages_today: 0 };
  const targets = data?.dailyTargets ?? { calls: 10, visits: 3, followups: 5 };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight">اليوم</h2>
          <p className="text-sm text-stone-500 dark:text-stone-400">
            هدف اليوم، المقابلات، المتابعات المستحقة، والزيارات المجدولة
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSprint(true)}
            className="touch-target px-3.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-medium text-sm flex items-center gap-1.5 shadow-sm"
          >
            <PhoneCall className="w-4 h-4" />
            <span>جلسة اتصالات</span>
          </button>
          <button
            type="button"
            onClick={load}
            aria-label="تحديث"
            className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 text-stone-700 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800 flex items-center gap-1.5 text-sm"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">تحديث</span>
          </button>
          <button
            type="button"
            onClick={() => onGoCompanies({ openAdd: true, addMode: 'scan' })}
            aria-label="مسح كرت أو لوحة باب"
            title="مسح كرت عمل / لوحة باب"
            className="touch-target px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-sm flex items-center gap-1.5 shadow-sm"
          >
            <Camera className="w-4 h-4" />
            <span className="hidden sm:inline">مسح كرت</span>
          </button>
          <button
            type="button"
            onClick={() => onGoCompanies({ openAdd: true })}
            className="touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm flex items-center gap-1.5 shadow-sm"
          >
            <Plus className="w-4 h-4" />
            <span>إضافة شركة</span>
          </button>
        </div>
      </div>

      {/* Saudi Workweek / Prayer / Quiet-Hour Field Rhythm Hint */}
      {rhythmHint && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border text-xs font-medium ${
            rhythmHint.level === 'good'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
              : rhythmHint.level === 'pause'
              ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300'
              : 'bg-stone-100 dark:bg-stone-900 border-stone-200 dark:border-stone-700 text-stone-600 dark:text-stone-300'
          }`}
        >
          {rhythmHint.message}
        </div>
      )}

      {error && (
        <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-sm">
          {error}
        </div>
      )}

      {/* 🔥 HOT CV-View Alerts (Recruiters who opened your CV and haven't been followed up!) */}
      {!loading && (data?.hotCvViews?.length ?? 0) > 0 && (
        <section className="rounded-2xl bg-gradient-to-l from-amber-50 to-orange-50 dark:from-amber-950/40 dark:to-orange-950/30 border-2 border-amber-400/80 dark:border-amber-700 p-4 space-y-2.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-bold text-sm text-amber-900 dark:text-amber-200">
              🔥 فرص ساخنة — فتحوا رابط سيرتك الذاتية!
            </h3>
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-200 dark:bg-amber-900 text-amber-900 dark:text-amber-200">
              {data?.hotCvViews?.length}
            </span>
          </div>
          <p className="text-[11px] text-amber-800/80 dark:text-amber-300/80">
            هذه الشركات فتحت سيرتك الذاتية خلال آخر 14 يوماً ولم تتواصل معها بعد الفتح — أفضل وقت للمتابعة الآن!
          </p>
          <div className="space-y-2">
            {data?.hotCvViews?.map((hv) => (
              <div
                key={hv.id}
                className="p-3 rounded-xl bg-white dark:bg-stone-900 border border-amber-200 dark:border-amber-900/60 flex flex-wrap items-center justify-between gap-2"
              >
                <button type="button" onClick={() => onOpenCompany(hv.id)} className="text-right min-w-0 flex-1">
                  <div className="font-bold text-sm truncate">{hv.name_display}</div>
                  <div className="text-[11px] text-stone-500 dark:text-stone-400">
                    {hv.view_count > 1 ? `${hv.view_count} فتحات بشرية` : 'فتحة بشرية واحدة'} · آخر فتح: {formatRiyadhDateTime(hv.last_viewed_at)}
                    {hv.district ? ` · حي ${hv.district}` : ''}
                  </div>
                </button>
                <div className="flex items-center gap-1.5">
                  {hv.primary_phone && (
                    <a
                      href={`tel:${hv.primary_phone}`}
                      className="touch-target px-3 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold inline-flex items-center gap-1"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span>اتصال</span>
                    </a>
                  )}
                  {hv.primary_phone && (normalizeSaudiPhone(hv.primary_phone) ?? hv.primary_phone).startsWith('+9665') && (
                    <a
                      href={`https://wa.me/${(normalizeSaudiPhone(hv.primary_phone) ?? hv.primary_phone).replace(/\D/g, '')}?text=${encodeURIComponent(`السلام عليكم، أتواصل معكم بخصوص سيرتي الذاتية المرسلة لفريق ${hv.name_display} لوظيفة مهندس برمجيات. يسعدني تنسيق مكالمة أو مقابلة قصيرة هذا الأسبوع.`)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="touch-target px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      <span>واتساب</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenCompany(hv.id, 'outreach')}
                    className="touch-target px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
                  >
                    متابعة الآن
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Launch Readiness Checklist (auto-hides once all items are done) */}
      {!loading && readiness && (() => {
        const companiesReady = (st.active_total ?? 0) > 0;
        const checklist = [
          { id: 'profile', label: 'إكمال اسمك ورقم جوالك في الإعدادات', done: readiness.profileReady, tab: 'settings' as const },
          { id: 'cv', label: 'رفع نسخة سيرة ذاتية (PDF) جاهزة للإرسال', done: readiness.cvReady, tab: 'cv' as const },
          { id: 'templates', label: 'وجود قالب رسالة واحد على الأقل', done: readiness.templatesReady, tab: 'templates' as const },
          { id: 'companies', label: 'إضافة أو استيراد شركات جدة (CSV)', done: companiesReady, tab: 'companies' as const },
        ];
        const doneCount = checklist.filter((i) => i.done).length;
        if (doneCount === checklist.length) return null;
        return (
          <section className="rounded-2xl bg-teal-50/70 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-900 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-sm text-teal-900 dark:text-teal-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                <span>جاهزية الإطلاق</span>
              </h3>
              <span className="text-xs font-bold text-teal-800 dark:text-teal-300" dir="ltr">
                {doneCount}/{checklist.length}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {checklist.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={item.done}
                  onClick={() => onNavigateTab?.(item.tab)}
                  className={`p-2.5 rounded-xl border text-right text-xs flex items-center gap-2 transition-colors ${
                    item.done
                      ? 'bg-white/60 dark:bg-stone-900/40 border-teal-200/60 dark:border-teal-900/50 text-stone-400 line-through cursor-default'
                      : 'bg-white dark:bg-stone-900 border-teal-200 dark:border-teal-800 text-stone-800 dark:text-stone-100 hover:border-teal-500'
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded-full shrink-0 flex items-center justify-center border ${
                      item.done
                        ? 'bg-teal-600 border-teal-600 text-white'
                        : 'border-stone-300 dark:border-stone-600'
                    }`}
                  >
                    {item.done && <Check className="w-2.5 h-2.5" />}
                  </span>
                  <span className="flex-1">{item.label}</span>
                </button>
              ))}
            </div>
          </section>
        );
      })()}

      {/* Daily Targets Progress Strip */}
      <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-sm flex items-center gap-2">
            <Target className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <span>إنجاز اليوم</span>
          </h3>
          {(data?.missingNextAction ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => onGoCompanies({ missingFollowUp: true })}
              className="text-xs px-2.5 py-1 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 inline-flex items-center gap-1 hover:opacity-90"
            >
              <AlertCircle className="w-3.5 h-3.5" />
              <span>{data?.missingNextAction} شركة نشطة بدون تاريخ متابعة</span>
            </button>
          )}
        </div>
        <div className="grid grid-cols-3 gap-3">
          {[
            { label: 'مكالمات', cur: prog.calls_today, target: targets.calls, bar: 'bg-sky-600' },
            { label: 'زيارات', cur: prog.visits_today, target: targets.visits, bar: 'bg-teal-600' },
            { label: 'رسائل متابعة', cur: prog.messages_today, target: targets.followups, bar: 'bg-emerald-600' },
          ].map((item) => {
            const pct = Math.min(100, Math.round((item.cur / Math.max(1, item.target)) * 100));
            return (
              <div key={item.label} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-stone-600 dark:text-stone-300 font-medium">{item.label}</span>
                  <span className="font-bold" dir="ltr">
                    {loading ? '—' : `${item.cur}/${item.target}`}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-stone-100 dark:bg-stone-800 overflow-hidden">
                  <div className={`h-full rounded-full transition-all ${item.bar}`} style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>

        {/* Calm Sun-Thu consistency indicator (Fri-Sat automatically exempt) */}
        {!loading && (() => {
          const activeSet = new Set(data?.activeDaysThisWeek ?? []);
          const dayLabels = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس'];
          const riyadhNow = new Date(Date.now() + 3 * 3600 * 1000);
          const curDow = riyadhNow.getUTCDay();
          const daysSinceSun = curDow === 6 ? 6 : curDow;
          const sunMs = Date.UTC(riyadhNow.getUTCFullYear(), riyadhNow.getUTCMonth(), riyadhNow.getUTCDate()) - daysSinceSun * 86400 * 1000;
          const weekDates = [0, 1, 2, 3, 4].map((offset) => new Date(sunMs + offset * 86400 * 1000).toISOString().slice(0, 10));
          const hitCount = weekDates.filter((d) => activeSet.has(d)).length;
          return (
            <div className="pt-2 border-t border-stone-100 dark:border-stone-800 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="text-stone-500">استمرارية الأسبوع (الجمعة والسبت راحة تلقائية):</span>
              <div className="flex items-center gap-1.5">
                {weekDates.map((d, i) => (
                  <span
                    key={d}
                    className={`px-2 py-0.5 rounded-full font-medium ${
                      activeSet.has(d)
                        ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300'
                        : 'bg-stone-100 dark:bg-stone-800 text-stone-400'
                    }`}
                  >
                    {dayLabels[i]}
                  </span>
                ))}
                <span className="font-bold text-stone-700 dark:text-stone-200 mr-1" dir="ltr">
                  {hitCount}/5
                </span>
              </div>
            </div>
          );
        })()}
      </section>

      {/* Pipeline Summary Strip (clickable filters!) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        {[
          { label: 'جديد', val: st.st_new ?? 0, tone: 'text-stone-700 dark:text-stone-200', filter: { status: 'new' } },
          { label: 'تم الاتصال', val: st.st_called ?? 0, tone: 'text-sky-700 dark:text-sky-400', filter: { status: 'called' } },
          { label: 'موعد زيارة', val: st.st_scheduled ?? 0, tone: 'text-amber-700 dark:text-amber-400', filter: { status: 'visit_scheduled' } },
          { label: 'تمت الزيارة', val: st.st_visited ?? 0, tone: 'text-teal-700 dark:text-teal-400', filter: { status: 'visited' } },
          { label: 'متابعة', val: st.st_followup ?? 0, tone: 'text-emerald-700 dark:text-emerald-400', filter: { status: 'follow_up' } },
          { label: 'مقابلات وعروض', val: st.st_interviewing ?? 0, tone: 'text-purple-700 dark:text-purple-400', filter: { hiringStage: 'active_hiring' } },
        ].map((card) => (
          <button
            key={card.label}
            type="button"
            onClick={() => onGoCompanies(card.filter)}
            className="p-3.5 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-right hover:border-teal-500/50 transition-colors"
          >
            <div className="text-xs text-stone-500 dark:text-stone-400">{card.label}</div>
            <div className={`text-2xl font-bold mt-1 ${card.tone}`}>{loading ? '—' : card.val}</div>
          </button>
        ))}
      </div>

      {/* Upcoming Interviews */}
      {!loading && (data?.upcomingInterviews?.length ?? 0) > 0 && (
        <section className="rounded-2xl bg-purple-50/70 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-900 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-sm flex items-center gap-2 text-purple-900 dark:text-purple-200">
              <Briefcase className="w-4 h-4 text-purple-700 dark:text-purple-400" />
              <span>مقابلات قادمة</span>
            </h3>
            <span className="text-xs px-2 py-0.5 rounded-full bg-purple-200/70 dark:bg-purple-900 text-purple-900 dark:text-purple-200 font-medium">
              {data?.upcomingInterviews?.length}
            </span>
          </div>
          <div className="space-y-2">
            {data?.upcomingInterviews?.map((iv) => (
              <div
                key={iv.id}
                className="p-3 rounded-xl bg-white dark:bg-stone-900 border border-purple-200/70 dark:border-purple-900/60 flex flex-wrap items-center justify-between gap-2"
              >
                <button type="button" onClick={() => onOpenCompany(iv.company_id)} className="text-right min-w-0 flex-1">
                  <div className="font-bold text-sm truncate">
                    {iv.company_name} — {INTERVIEW_STAGE_LABELS[iv.stage] ?? iv.stage}
                  </div>
                  <div className="text-xs text-stone-500 dark:text-stone-400">
                    {iv.scheduled_at ? formatRiyadhDateTime(iv.scheduled_at) : 'موعد غير محدد'}
                    {iv.interviewers ? ` · ${iv.interviewers}` : ''}
                  </div>
                </button>
                <div className="flex items-center gap-1.5">
                  {iv.meeting_url && (
                    <a
                      href={iv.meeting_url}
                      target="_blank"
                      rel="noreferrer"
                      className="touch-target px-3 rounded-xl bg-purple-700 text-white text-xs font-medium inline-flex items-center gap-1"
                    >
                      <Video className="w-3.5 h-3.5" />
                      <span>دخول الاجتماع</span>
                    </a>
                  )}
                  {iv.scheduled_at && (
                    <button
                      type="button"
                      onClick={() =>
                        downloadIcsEvent({
                          title: `مقابلة ${INTERVIEW_STAGE_LABELS[iv.stage] ?? ''} — ${iv.company_name ?? ''}`,
                          description: [iv.interviewers, iv.meeting_url, iv.notes].filter(Boolean).join('\n'),
                          location: iv.location || iv.meeting_url || 'جدة',
                          startIso: iv.scheduled_at!,
                          durationMinutes: 60,
                        })
                      }
                      className="touch-target px-2.5 rounded-xl border border-stone-200 dark:border-stone-700 text-xs inline-flex items-center gap-1"
                      title="إضافة لتقويم الجوال (.ics)"
                    >
                      <Calendar className="w-3.5 h-3.5" />
                      <span>تقويم</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Empty database onboarding */}
      {!loading && (st.active_total ?? 0) === 0 && (
        <div className="p-6 rounded-2xl bg-white dark:bg-stone-900 border border-dashed border-teal-400 dark:border-teal-800 text-center space-y-3">
          <Building2 className="w-10 h-10 mx-auto text-teal-700 dark:text-teal-400" />
          <h3 className="font-bold text-base">قاعدة البيانات فارغة حالياً</h3>
          <p className="text-sm text-stone-500 dark:text-stone-400 max-w-md mx-auto">
            ابدأ باستيراد ملف <code className="px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800">companies.csv</code> من صفحة الشركات، أو أضف أول شركة يدوياً في أقل من دقيقة.
          </p>
          <button
            type="button"
            onClick={() => onGoCompanies({ openAdd: false })}
            className="touch-target px-5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium inline-flex items-center gap-2"
          >
            الانتقال إلى الشركات
          </button>
        </div>
      )}

      {/* Due Follow-ups & Scheduled Visits */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-amber-600" />
              <span>متابعات مستحقة اليوم</span>
              <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 font-medium">
                {data?.dueFollowUps.length ?? 0}
              </span>
            </h3>
            {(data?.dueFollowUps.length ?? 0) >= 5 && (
              <button
                type="button"
                disabled={triaging}
                onClick={handleTriageBacklog}
                className="px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-[11px] font-bold hover:bg-amber-100"
              >
                {triaging ? 'جارٍ التنظيم...' : 'توزيع المتأخرات'}
              </button>
            )}
          </div>
          {loading ? (
            <div className="h-24 rounded-xl bg-stone-100 dark:bg-stone-800 animate-pulse" />
          ) : data?.dueFollowUps.length ? (
            <div className="divide-y divide-stone-100 dark:divide-stone-800">
              {data.dueFollowUps.map((item) => {
                const waDigits = (normalizeSaudiPhone(item.primary_phone ?? '') ?? item.primary_phone ?? '').replace(/\D/g, '');
                return (
                  <div key={item.id} className="py-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenCompany(item.id)}
                        className="min-w-0 flex-1 text-right hover:text-teal-700 dark:hover:text-teal-400"
                      >
                        <div className="font-semibold text-sm truncate">{item.name_display}</div>
                        <div className="text-xs text-stone-500 dark:text-stone-400">
                          {item.district || 'جدة'} · {PIPELINE_LABELS[item.pipeline_status] ?? item.pipeline_status}
                        </div>
                      </button>
                      <span className="text-[11px] text-amber-700 dark:text-amber-400 shrink-0">
                        {formatRiyadhDateTime(item.next_follow_up_at)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {item.primary_phone && (
                        <a
                          href={`tel:${item.primary_phone}`}
                          className="px-2.5 py-1.5 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 text-xs font-medium inline-flex items-center gap-1"
                        >
                          <Phone className="w-3.5 h-3.5" />
                          <span>اتصال</span>
                        </a>
                      )}
                      {waDigits && item.primary_phone_type === 'mobile' && (
                        <a
                          href={`https://wa.me/${waDigits}`}
                          target="_blank"
                          rel="noreferrer"
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-medium inline-flex items-center gap-1"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>واتساب</span>
                        </a>
                      )}
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => handleSnooze(item.id, { until: addSaudiBusinessDaysIso(1) })}
                        className="touch-target px-2.5 py-1.5 rounded-lg bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 text-xs inline-flex items-center gap-1 hover:bg-stone-200 dark:hover:bg-stone-700"
                      >
                        <Clock className="w-3 h-3" />
                        <span>+1 يوم عمل</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => handleSnooze(item.id, { until: addSaudiBusinessDaysIso(3) })}
                        className="touch-target px-2.5 py-1.5 rounded-lg bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 text-xs hover:bg-stone-200 dark:hover:bg-stone-700"
                      >
                        +3 أيام عمل
                      </button>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => handleSnooze(item.id, { clear: true })}
                        className="px-2 py-1.5 rounded-lg bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 text-xs inline-flex items-center gap-1 hover:bg-teal-100"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>تم</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-stone-500 dark:text-stone-400 py-4 text-center">
              لا توجد متابعات متأخرة أو مستحقة اليوم.
            </p>
          )}
        </section>

        <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <MapPin className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              <span>زيارات مجدولة</span>
              <span className="text-xs px-2 py-0.5 rounded-full bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300 font-medium">
                {data?.scheduledVisits.length ?? 0}
              </span>
            </h3>
            {onStartTour && (data?.scheduledVisits.length ?? 0) > 0 && (
              <button
                type="button"
                onClick={onStartTour}
                className="px-3 py-1.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1"
              >
                <Route className="w-3.5 h-3.5" />
                <span>ابدأ جولة اليوم</span>
              </button>
            )}
          </div>
          {loading ? (
            <div className="h-24 rounded-xl bg-stone-100 dark:bg-stone-800 animate-pulse" />
          ) : data?.scheduledVisits.length ? (
            <div className="divide-y divide-stone-100 dark:divide-stone-800">
              {data.scheduledVisits.map((item) => (
                <div key={item.id} className="py-2.5 flex items-center justify-between gap-2 px-1">
                  <button
                    type="button"
                    onClick={() => onOpenCompany(item.id, 'visit')}
                    className="min-w-0 flex-1 text-right"
                  >
                    <div className="font-medium text-sm truncate">{item.name_display}</div>
                    <div className="text-xs text-stone-500 dark:text-stone-400 truncate">
                      {item.district || item.address || 'جدة'}
                      {item.hub_building ? ` · ${item.hub_building.split('(')[0].trim()}` : ''}
                      {item.work_hours ? ` · ${item.work_hours}` : ''}
                      {item.access_type && item.access_type !== 'unknown'
                        ? ` · ${ACCESS_TYPE_LABELS[item.access_type]}`
                        : ''}
                    </div>
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.primary_phone && (
                      <a
                        href={`tel:${item.primary_phone}`}
                        className="touch-target px-2.5 rounded-xl bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 text-xs inline-flex items-center gap-1"
                        aria-label="اتصال"
                      >
                        <Phone className="w-3.5 h-3.5" />
                      </a>
                    )}
                    {item.next_follow_up_at && (
                      <button
                        type="button"
                        onClick={() =>
                          downloadIcsEvent({
                            title: `زيارة: ${item.name_display}`,
                            location: item.address || item.district || 'جدة',
                            startIso: item.next_follow_up_at!,
                            durationMinutes: 45,
                          })
                        }
                        className="touch-target px-2.5 rounded-xl border border-stone-200 dark:border-stone-700 text-xs inline-flex items-center gap-1"
                        title="إضافة للتقويم"
                      >
                        <Calendar className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {item.lat !== null && item.lng !== null && (
                      <a
                        href={`https://www.google.com/maps/dir/?api=1&destination=${item.lat},${item.lng}`}
                        target="_blank"
                        rel="noreferrer"
                        className="touch-target px-3 rounded-xl bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 text-xs font-medium inline-flex items-center gap-1"
                      >
                        <Navigation className="w-3.5 h-3.5" />
                        <span>اتجاهات</span>
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-stone-500 dark:text-stone-400 py-4 text-center">
              لا توجد زيارات مجدولة حالياً.
            </p>
          )}
        </section>
      </div>

      {/* Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 space-y-2.5">
          <h3 className="font-bold text-sm flex items-center gap-2">
            <PhoneCall className="w-4 h-4 text-sky-600" />
            <span>آخر المكالمات</span>
          </h3>
          {data?.recentCalls.length ? (
            <div className="divide-y divide-stone-100 dark:divide-stone-800">
              {data.recentCalls.map((cl) => (
                <button
                  key={cl.id}
                  type="button"
                  onClick={() => onOpenCompany(cl.company_id)}
                  className="w-full py-2 flex items-center justify-between gap-2 text-right hover:bg-stone-50 dark:hover:bg-stone-800/50 rounded-lg px-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">{cl.company_name}</div>
                    <div className="text-xs text-stone-500 dark:text-stone-400">
                      {CALL_OUTCOME_LABELS[cl.outcome] ?? cl.outcome}
                      {cl.contact_person ? ` · ${cl.contact_person}` : ''}
                    </div>
                  </div>
                  <span className="text-[11px] text-stone-400 shrink-0">{formatRiyadhDateTime(cl.called_at)}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-xs text-stone-500 py-3 text-center">لم تُسجّل مكالمات بعد.</p>
          )}
        </section>

        <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 space-y-2.5">
          <h3 className="font-bold text-sm flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>آخر الزيارات</span>
          </h3>
          {data?.recentVisits.length ? (
            <div className="divide-y divide-stone-100 dark:divide-stone-800">
              {data.recentVisits.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => onOpenCompany(v.company_id)}
                  className="w-full py-2 flex items-center justify-between gap-2 text-right hover:bg-stone-50 dark:hover:bg-stone-800/50 rounded-lg px-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate">{v.company_name}</div>
                    <div className="text-xs text-stone-500 dark:text-stone-400">
                      {VISIT_OUTCOME_LABELS[v.outcome] ?? v.outcome}
                      {v.cv_handed ? ' · تم تسليم السيرة' : ''}
                    </div>
                  </div>
                  <span className="text-[11px] text-stone-400 shrink-0">{formatRiyadhDateTime(v.visited_at)}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-xs text-stone-500 py-3 text-center">لم تُسجّل زيارات بعد.</p>
          )}
        </section>
      </div>

      {showSprint && (
        <CallSprintModal
          companies={[]}
          preferPriority
          onClose={() => setShowSprint(false)}
          onLogged={load}
          onOpenCompany={onOpenCompany}
        />
      )}
    </div>
  );
}
