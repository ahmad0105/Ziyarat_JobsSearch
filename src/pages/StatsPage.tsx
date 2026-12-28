import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Building2,
  CheckCircle2,
  ChevronLeft,
  Flame,
  MapPin,
  MessageSquare,
  Phone,
  PhoneCall,
  RefreshCw,
  Sparkles,
  Users,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { WeeklyReviewDrawer, type WeeklyReviewData } from '../components/WeeklyReviewDrawer';
import {
  CALL_OUTCOME_LABELS,
  PHONE_TYPE_LABELS,
  PIPELINE_LABELS,
  VISIT_OUTCOME_LABELS,
} from '../../shared/utils';

interface StatsPageProps {
  onOpenCompany: (id: string) => void;
}

interface CountItem {
  key: string;
  label: string;
  count: number;
  barClass: string;
}

interface DistrictItem {
  district: string;
  count: number;
  contacted?: number;
  visited?: number;
  coverage_pct?: number;
}

interface NormalizedStats {
  pipeline: Record<string, number>;
  hiringStages: Record<string, number>;
  funnel: {
    active: number;
    contacted: number;
    visited: number;
    interested: number;
    interviewing: number;
    offers: number;
  };
  cvHanded: number;
  classes: { A: number; B: number; excluded: number };
  phoneTypes: Record<string, number>;
  callOutcomes: Record<string, number>;
  visitOutcomes: Record<string, number>;
  messagesByChannel: Record<string, number>;
  topDistricts: DistrictItem[];
}

interface PriorityItem {
  id: string;
  name_display: string;
  company_class: string;
  district: string | null;
  pipeline_status: string;
  score: number;
  reasons: string[];
}

function toCountRecord(input: unknown, keyField: string): Record<string, number> {
  const out: Record<string, number> = {};
  if (!input) return out;
  if (Array.isArray(input)) {
    for (const row of input) {
      if (row && typeof row === 'object') {
        const rec = row as Record<string, unknown>;
        const k = String(rec[keyField] ?? rec.key ?? rec.status ?? rec.outcome ?? rec.type ?? rec.channel ?? '');
        const c = Number(rec.count ?? rec.total ?? rec.value ?? 0);
        if (k) out[k] = Number.isFinite(c) ? c : 0;
      }
    }
    return out;
  }
  if (typeof input === 'object') {
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      const n = Number(v ?? 0);
      out[k] = Number.isFinite(n) ? n : 0;
    }
  }
  return out;
}

function normalizeStatsResponse(raw: Record<string, unknown> | null): NormalizedStats {
  const r = raw ?? {};
  const pipeline = toCountRecord(r.pipeline ?? r.pipeline_counts ?? r.pipelineCounts, 'pipeline_status');
  const classRec = toCountRecord(r.classes ?? r.class_counts ?? r.classCounts ?? r.company_classes, 'company_class');
  const phoneTypes = toCountRecord(r.phone_types ?? r.phoneTypes ?? r.phones, 'phone_type');
  const callOutcomes = toCountRecord(r.call_outcomes ?? r.callOutcomes ?? r.calls, 'outcome');
  const visitOutcomes = toCountRecord(r.visit_outcomes ?? r.visitOutcomes ?? r.visits, 'outcome');
  const messagesByChannel = toCountRecord(r.messages ?? r.messages_by_channel ?? r.messagesByChannel, 'channel');

  const rawDistricts = r.top_districts ?? r.topDistricts ?? r.districts;
  const topDistricts: DistrictItem[] = [];
  if (Array.isArray(rawDistricts)) {
    for (const row of rawDistricts) {
      if (row && typeof row === 'object') {
        const rec = row as Record<string, unknown>;
        const name = String(rec.district ?? rec.name ?? '').trim();
        const count = Number(rec.count ?? rec.total ?? 0);
        if (name && count > 0) {
          topDistricts.push({
            district: name,
            count,
            contacted: Number(rec.contacted ?? 0),
            visited: Number(rec.visited ?? 0),
            coverage_pct: Number(rec.coverage_pct ?? 0),
          });
        }
      }
    }
  } else if (rawDistricts && typeof rawDistricts === 'object') {
    for (const [district, count] of Object.entries(rawDistricts as Record<string, unknown>)) {
      const n = Number(count ?? 0);
      if (district && n > 0) topDistricts.push({ district, count: n });
    }
  }

  const totalsRec = (r.totals && typeof r.totals === 'object' ? r.totals : {}) as Record<string, unknown>;
  const funnelRec = (r.funnel && typeof r.funnel === 'object' ? r.funnel : {}) as Record<string, unknown>;
  const hiringStages = toCountRecord(r.hiring_stages, 'hiring_stage');

  return {
    pipeline,
    hiringStages,
    funnel: {
      active: Number(funnelRec.active ?? 0),
      contacted: Number(funnelRec.contacted ?? 0),
      visited: Number(funnelRec.visited ?? 0),
      interested: Number(funnelRec.interested ?? 0),
      interviewing: Number(funnelRec.interviewing ?? 0),
      offers: Number(funnelRec.offers ?? 0),
    },
    cvHanded: Number(totalsRec.cv_handed ?? 0),
    classes: {
      A: classRec.A ?? classRec.class_a ?? 0,
      B: classRec.B ?? classRec.class_b ?? 0,
      excluded: classRec.excluded ?? 0,
    },
    phoneTypes,
    callOutcomes,
    visitOutcomes,
    messagesByChannel,
    topDistricts,
  };
}

function normalizePriorityResponse(raw: unknown): PriorityItem[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? ((raw as Record<string, unknown>).items ??
          (raw as Record<string, unknown>).companies ??
          (raw as Record<string, unknown>).priority ??
          [])
      : [];

  if (!Array.isArray(list)) return [];

  return list
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((item) => ({
      id: String(item.id ?? ''),
      name_display: String(item.name_display ?? item.name ?? 'شركة'),
      company_class: String(item.company_class ?? 'B'),
      district: item.district ? String(item.district) : null,
      pipeline_status: String(item.pipeline_status ?? 'new'),
      score: Number(item.score ?? item.priority_score ?? 0),
      reasons: Array.isArray(item.reasons)
        ? item.reasons.map((r) => String(r))
        : Array.isArray(item.score_reasons)
          ? (item.score_reasons as unknown[]).map((r) => String(r))
          : [],
    }))
    .filter((item) => Boolean(item.id));
}

function HorizontalBarList({
  items,
  total,
  emptyText,
}: {
  items: CountItem[];
  total?: number;
  emptyText: string;
}) {
  const sum = total ?? items.reduce((acc, i) => acc + i.count, 0);
  const max = Math.max(1, ...items.map((i) => i.count));

  if (items.length === 0 || items.every((i) => i.count === 0)) {
    return <p className="text-sm text-stone-500 dark:text-stone-400 py-4 text-center">{emptyText}</p>;
  }

  return (
    <div className="space-y-3">
      {items.map((item) => {
        const pct = sum > 0 ? Math.round((item.count / sum) * 100) : 0;
        const widthPct = item.count > 0 ? Math.max(6, Math.round((item.count / max) * 100)) : 0;
        return (
          <div key={item.key} className="space-y-1">
            <div className="flex items-center justify-between text-xs sm:text-sm gap-2">
              <span className="font-medium text-stone-700 dark:text-stone-200 truncate">
                {item.label}
              </span>
              <span className="text-stone-500 dark:text-stone-400 shrink-0 tabular-nums">
                <strong className="text-stone-900 dark:text-stone-100">{item.count}</strong>
                {sum > 0 ? ` (${pct}%)` : ''}
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-stone-100 dark:bg-stone-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${item.barClass}`}
                style={{ width: `${widthPct}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface ChampionItem {
  id: string;
  company_id: string;
  company_name: string;
  district: string | null;
  contact_type: 'phone' | 'email';
  value: string;
  owner_name: string | null;
  owner_role: string | null;
  linkedin_url: string | null;
  warmth_tag: string | null;
  whatsapp_consent: number;
}

export function StatsPage({ onOpenCompany }: StatsPageProps) {
  const [stats, setStats] = useState<NormalizedStats | null>(null);
  const [priority, setPriority] = useState<PriorityItem[]>([]);
  const [reviewData, setReviewData] = useState<WeeklyReviewData | null>(null);
  const [showReview, setShowReview] = useState(false);
  const [champions, setChampions] = useState<ChampionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [statsRaw, priorityRaw, champRaw] = await Promise.all([
        apiFetch<Record<string, unknown>>('/api/stats'),
        apiFetch<unknown>('/api/priority'),
        apiFetch<{ champions?: ChampionItem[] }>('/api/companies/champions').catch(() => ({ champions: [] })),
      ]);
      setStats(normalizeStatsResponse(statsRaw));
      setPriority(normalizePriorityResponse(priorityRaw));
      setChampions(champRaw.champions ?? []);
      setReviewData({
        weeklySummary: (statsRaw.weekly_summary as WeeklyReviewData['weeklySummary']) ?? {
          calls_7d: 0, calls_prev7d: 0,
          visits_7d: 0, visits_prev7d: 0,
          messages_7d: 0, messages_prev7d: 0,
          cv_views_7d: 0, cv_views_prev7d: 0,
        },
        bestCallHours: (statsRaw.best_call_hours as WeeklyReviewData['bestCallHours']) ?? [],
        fitBandRoi: (statsRaw.fit_band_roi as WeeklyReviewData['fitBandRoi']) ?? [],
        staleWarm: (statsRaw.stale_warm as WeeklyReviewData['staleWarm']) ?? [],
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل الإحصائيات وقائمة الأولوية');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const activeTotal = (stats?.classes.A ?? 0) + (stats?.classes.B ?? 0);
  const allTotal = activeTotal + (stats?.classes.excluded ?? 0);

  const pipelineItems: CountItem[] = [
    { key: 'new', label: PIPELINE_LABELS.new, count: stats?.pipeline.new ?? 0, barClass: 'bg-stone-500 dark:bg-stone-400' },
    { key: 'called', label: PIPELINE_LABELS.called, count: stats?.pipeline.called ?? 0, barClass: 'bg-sky-500' },
    { key: 'visit_scheduled', label: PIPELINE_LABELS.visit_scheduled, count: stats?.pipeline.visit_scheduled ?? 0, barClass: 'bg-amber-500' },
    { key: 'visited', label: PIPELINE_LABELS.visited, count: stats?.pipeline.visited ?? 0, barClass: 'bg-teal-600 dark:bg-teal-500' },
    { key: 'follow_up', label: PIPELINE_LABELS.follow_up, count: stats?.pipeline.follow_up ?? 0, barClass: 'bg-emerald-600 dark:bg-emerald-500' },
  ];

  const classItems: CountItem[] = [
    { key: 'A', label: 'الفئة A (تقنية أساسية)', count: stats?.classes.A ?? 0, barClass: 'bg-teal-600 dark:bg-teal-500' },
    { key: 'B', label: 'الفئة B (محتملة)', count: stats?.classes.B ?? 0, barClass: 'bg-sky-500' },
    { key: 'excluded', label: 'مستبعدة', count: stats?.classes.excluded ?? 0, barClass: 'bg-stone-400 dark:bg-stone-600' },
  ];

  const phoneItems: CountItem[] = [
    { key: 'mobile', label: PHONE_TYPE_LABELS.mobile.ar, count: stats?.phoneTypes.mobile ?? 0, barClass: 'bg-emerald-600 dark:bg-emerald-500' },
    { key: 'landline', label: PHONE_TYPE_LABELS.landline.ar, count: stats?.phoneTypes.landline ?? 0, barClass: 'bg-sky-500' },
    { key: 'unified', label: PHONE_TYPE_LABELS.unified.ar, count: stats?.phoneTypes.unified ?? 0, barClass: 'bg-amber-500' },
    { key: 'toll_free', label: PHONE_TYPE_LABELS.toll_free.ar, count: stats?.phoneTypes.toll_free ?? 0, barClass: 'bg-stone-500' },
    ...((stats?.phoneTypes.other ?? 0) > 0
      ? [{ key: 'other', label: PHONE_TYPE_LABELS.other.ar, count: stats?.phoneTypes.other ?? 0, barClass: 'bg-stone-400' }]
      : []),
  ];

  const callOutcomeItems: CountItem[] = Object.entries(CALL_OUTCOME_LABELS).map(([key, label]) => ({
    key,
    label,
    count: stats?.callOutcomes[key] ?? 0,
    barClass:
      key === 'visit_welcomed'
        ? 'bg-emerald-600 dark:bg-emerald-500'
        : key === 'send_email' || key === 'call_later'
          ? 'bg-sky-500'
          : key === 'wrong_number'
            ? 'bg-red-500'
            : 'bg-stone-400 dark:bg-stone-500',
  }));

  const visitOutcomeItems: CountItem[] = Object.entries(VISIT_OUTCOME_LABELS).map(([key, label]) => ({
    key,
    label,
    count: stats?.visitOutcomes[key] ?? 0,
    barClass:
      key === 'interested'
        ? 'bg-emerald-600 dark:bg-emerald-500'
        : key === 'worth_researching' || key === 'visit_later'
          ? 'bg-teal-600 dark:bg-teal-500'
          : key === 'hopeless'
            ? 'bg-red-500'
            : 'bg-amber-500',
  }));

  const whatsappCount = stats?.messagesByChannel.whatsapp ?? 0;
  const emailCount = stats?.messagesByChannel.email ?? 0;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight">الإحصائيات والأولوية</h2>
          <p className="text-sm text-stone-500 dark:text-stone-400">
            قمع المسار، توزيع الفئات والأحياء، وقائمة الأولوية الذكية
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!reviewData}
            onClick={() => setShowReview(true)}
            className="touch-target px-3.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white flex items-center gap-1.5 text-sm font-medium disabled:opacity-50"
          >
            <Sparkles className="w-4 h-4" />
            <span>مراجعة الأسبوع</span>
          </button>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="touch-target px-3.5 rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 text-stone-700 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800 flex items-center gap-1.5 text-sm font-medium transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-sm">
          {error}
        </div>
      )}

      {/* Top KPI Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
        <div className="p-3.5 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800">
          <div className="text-xs text-stone-500 dark:text-stone-400 flex items-center gap-1.5">
            <Building2 className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
            <span>الشركات النشطة</span>
          </div>
          <div className="text-2xl font-bold mt-1 text-stone-900 dark:text-stone-100 tabular-nums">
            {loading ? '—' : activeTotal}
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800">
          <div className="text-xs text-stone-500 dark:text-stone-400">الفئة A</div>
          <div className="text-2xl font-bold mt-1 text-teal-700 dark:text-teal-400 tabular-nums">
            {loading ? '—' : stats?.classes.A ?? 0}
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800">
          <div className="text-xs text-stone-500 dark:text-stone-400">سير ذاتية مُسلّمة</div>
          <div className="text-2xl font-bold mt-1 text-emerald-700 dark:text-emerald-400 tabular-nums">
            {loading ? '—' : stats?.cvHanded ?? 0}
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800">
          <div className="text-xs text-stone-500 dark:text-stone-400">مقابلات / اختبارات</div>
          <div className="text-2xl font-bold mt-1 text-purple-700 dark:text-purple-400 tabular-nums">
            {loading ? '—' : stats?.funnel.interviewing ?? 0}
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800">
          <div className="text-xs text-stone-500 dark:text-stone-400">عروض وظيفية</div>
          <div className="text-2xl font-bold mt-1 text-amber-700 dark:text-amber-400 tabular-nums">
            {loading ? '—' : stats?.funnel.offers ?? 0}
          </div>
        </div>
      </div>

      {/* Conversion Funnel */}
      {!loading && stats && (
        <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
          <h3 className="font-bold text-sm">قمع التحويل للوظيفة (Conversion Funnel)</h3>
          <HorizontalBarList
            total={Math.max(1, stats.funnel.active)}
            emptyText="لا توجد بيانات بعد"
            items={[
              { key: 'active', label: 'شركات نشطة (A+B)', count: stats.funnel.active, barClass: 'bg-stone-500' },
              { key: 'contacted', label: 'تم التواصل معها', count: stats.funnel.contacted, barClass: 'bg-sky-600' },
              { key: 'visited', label: 'تمت زيارتها', count: stats.funnel.visited, barClass: 'bg-teal-600' },
              { key: 'interested', label: 'أبدت اهتماماً', count: stats.funnel.interested, barClass: 'bg-emerald-600' },
              { key: 'interviewing', label: 'مقابلة / اختبار تقني', count: stats.funnel.interviewing, barClass: 'bg-purple-600' },
              { key: 'offers', label: 'عرض وظيفي / تعيين', count: stats.funnel.offers, barClass: 'bg-amber-500' },
            ]}
          />
        </section>
      )}

      {/* Priority Queue */}
      <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-base flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-amber-500" />
            <span>قائمة الأولوية الذكية (Priority Queue)</span>
          </h3>
          <span className="text-xs px-2.5 py-1 rounded-full bg-teal-50 dark:bg-teal-950 text-teal-800 dark:text-teal-300 font-medium">
            أعلى {priority.length} شركة
          </span>
        </div>

        {loading ? (
          <div className="space-y-2.5">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-16 rounded-xl bg-stone-100 dark:bg-stone-800 animate-pulse" />
            ))}
          </div>
        ) : priority.length === 0 ? (
          <p className="text-sm text-stone-500 dark:text-stone-400 py-6 text-center">
            لا توجد شركات نشطة في قائمة الأولوية حالياً.
          </p>
        ) : (
          <div className="divide-y divide-stone-100 dark:divide-stone-800">
            {priority.map((item, idx) => {
              const scoreTone =
                item.score >= 70
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                  : item.score >= 45
                    ? 'bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300'
                    : 'bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300';

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onOpenCompany(item.id)}
                  className="w-full touch-target py-3 px-2 flex items-center justify-between gap-3 text-right hover:bg-stone-50 dark:hover:bg-stone-800/50 rounded-xl transition-colors"
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <span className="w-7 h-7 rounded-lg bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-sm text-stone-900 dark:text-stone-100 truncate">
                          {item.name_display}
                        </span>
                        <span
                          className={`text-[11px] px-1.5 py-0.5 rounded-md font-bold ${
                            item.company_class === 'A'
                              ? 'bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300'
                              : 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300'
                          }`}
                        >
                          {item.company_class}
                        </span>
                        <span className="text-[11px] text-stone-500 dark:text-stone-400">
                          {item.district || 'جدة'} · {PIPELINE_LABELS[item.pipeline_status] ?? item.pipeline_status}
                        </span>
                      </div>
                      {item.reasons.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {item.reasons.map((reason, rIdx) => (
                            <span
                              key={rIdx}
                              className="text-[11px] px-2 py-0.5 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300"
                            >
                              {reason}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className={`px-2.5 py-1 rounded-xl text-xs font-bold inline-flex items-center gap-1 tabular-nums ${scoreTone}`}>
                      <Flame className="w-3.5 h-3.5" />
                      <span>{item.score}</span>
                    </span>
                    <ChevronLeft className="w-4 h-4 text-stone-400" />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Pipeline Funnel + Class & Phone Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 sm:p-5 space-y-4">
          <h3 className="font-bold text-sm flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <span>مسار الشركات (Pipeline Funnel)</span>
          </h3>
          {loading ? (
            <div className="h-40 rounded-xl bg-stone-100 dark:bg-stone-800 animate-pulse" />
          ) : (
            <HorizontalBarList
              items={pipelineItems}
              total={activeTotal}
              emptyText="لا توجد بيانات لمسار الشركات بعد."
            />
          )}
        </section>

        <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 sm:p-5 space-y-5">
          <div className="space-y-3">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <Building2 className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              <span>توزيع الفئات</span>
            </h3>
            {loading ? (
              <div className="h-24 rounded-xl bg-stone-100 dark:bg-stone-800 animate-pulse" />
            ) : (
              <HorizontalBarList
                items={classItems}
                total={allTotal}
                emptyText="لا توجد شركات مسجلة بعد."
              />
            )}
          </div>

          <div className="pt-4 border-t border-stone-100 dark:border-stone-800 space-y-3">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <Phone className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>أنواع الأرقام</span>
            </h3>
            {loading ? (
              <div className="h-24 rounded-xl bg-stone-100 dark:bg-stone-800 animate-pulse" />
            ) : (
              <HorizontalBarList
                items={phoneItems}
                emptyText="لا توجد أرقام هواتف مسجلة بعد."
              />
            )}
          </div>
        </section>
      </div>

      {/* Call & Visit Outcomes */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 sm:p-5 space-y-4">
          <h3 className="font-bold text-sm flex items-center gap-2">
            <PhoneCall className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            <span>نتائج المكالمات</span>
          </h3>
          {loading ? (
            <div className="h-36 rounded-xl bg-stone-100 dark:bg-stone-800 animate-pulse" />
          ) : (
            <HorizontalBarList
              items={callOutcomeItems}
              emptyText="لم تُسجّل مكالمات بعد."
            />
          )}
        </section>

        <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>نتائج الزيارات</span>
            </h3>
            {(whatsappCount > 0 || emailCount > 0) && (
              <div className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
                <MessageSquare className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                <span>واتساب: {whatsappCount} · بريد: {emailCount}</span>
              </div>
            )}
          </div>
          {loading ? (
            <div className="h-36 rounded-xl bg-stone-100 dark:bg-stone-800 animate-pulse" />
          ) : (
            <HorizontalBarList
              items={visitOutcomeItems}
              emptyText="لم تُسجّل زيارات بعد."
            />
          )}
        </section>
      </div>

      {/* District Coverage Matrix */}
      <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-sm flex items-center gap-2">
            <MapPin className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <span>مصفوفة تغطية أحياء جدة</span>
          </h3>
          <span className="text-[11px] text-stone-500">نسبة التواصل من إجمالي شركات الحي</span>
        </div>
        {loading ? (
          <div className="h-36 rounded-xl bg-stone-100 dark:bg-stone-800 animate-pulse" />
        ) : (stats?.topDistricts.length ?? 0) === 0 ? (
          <p className="text-sm text-stone-500 dark:text-stone-400 py-4 text-center">
            لا توجد أحياء محددة للشركات بعد.
          </p>
        ) : (
          <div className="space-y-3">
            {(stats?.topDistricts ?? []).map((d) => {
              const pct = d.coverage_pct ?? 0;
              return (
                <div key={d.district} className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
                    <span className="font-semibold text-stone-800 dark:text-stone-100">{d.district}</span>
                    <span className="text-xs text-stone-500 dark:text-stone-400 tabular-nums">
                      <strong className="text-teal-700 dark:text-teal-400">{pct}%</strong>
                      {' · '}تواصل: {d.contacted ?? 0}/{d.count}
                      {' · '}زيارة: {d.visited ?? 0}
                    </span>
                  </div>
                  <div className="h-2.5 w-full rounded-full bg-stone-100 dark:bg-stone-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-teal-600 dark:bg-teal-500 transition-all duration-300"
                      style={{ width: `${Math.max(pct > 0 ? 4 : 0, Math.min(100, pct))}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Jeddah Champions / Warm People Radar */}
      {!loading && champions.length > 0 && (
        <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <Users className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              <span>رادار المعارف والداعمين ({champions.length})</span>
            </h3>
            <span className="text-[11px] text-stone-500">الأشخاص ذوو الصلة عبر كل الشركات</span>
          </div>
          <div className="divide-y divide-stone-100 dark:divide-stone-800 max-h-72 overflow-y-auto">
            {champions.slice(0, 15).map((ch) => (
              <div key={ch.id} className="py-2.5 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onOpenCompany(ch.company_id)}
                  className="text-right min-w-0 flex-1"
                >
                  <div className="text-xs sm:text-sm font-bold truncate">
                    {ch.owner_name || ch.value}
                    {ch.owner_role ? <span className="font-normal text-stone-500"> · {ch.owner_role}</span> : null}
                  </div>
                  <div className="text-[11px] text-stone-500 truncate">
                    {ch.company_name}
                    {ch.district ? ` · حي ${ch.district}` : ''}
                    {ch.whatsapp_consent === 1 ? ' · موافقة واتساب ✓' : ''}
                  </div>
                </button>
                <div className="flex items-center gap-1.5 shrink-0">
                  {ch.linkedin_url && (
                    <a
                      href={ch.linkedin_url.startsWith('http') ? ch.linkedin_url : `https://${ch.linkedin_url}`}
                      target="_blank"
                      rel="noreferrer"
                      className="px-2.5 py-1.5 rounded-lg bg-sky-50 dark:bg-sky-950 text-sky-700 dark:text-sky-300 text-[11px] font-bold"
                    >
                      in
                    </a>
                  )}
                  {ch.contact_type === 'phone' && (
                    <a
                      href={`tel:${ch.value}`}
                      className="px-2.5 py-1.5 rounded-lg bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 text-[11px] font-bold"
                    >
                      اتصال
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {showReview && reviewData && (
        <WeeklyReviewDrawer
          data={reviewData}
          onClose={() => setShowReview(false)}
          onOpenCompany={onOpenCompany}
          onRescued={() => void load()}
        />
      )}
    </div>
  );
}
