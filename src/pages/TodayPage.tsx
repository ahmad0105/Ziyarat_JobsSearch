import { useEffect, useState } from 'react';
import {
  Building2,
  CalendarClock,
  CheckCircle2,
  MapPin,
  Navigation,
  PhoneCall,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  CALL_OUTCOME_LABELS,
  PIPELINE_LABELS,
  VISIT_OUTCOME_LABELS,
  formatRiyadhDateTime,
} from '../../shared/utils';

interface TodayData {
  dueFollowUps: {
    id: string;
    name_display: string;
    company_class: string;
    district: string | null;
    pipeline_status: string;
    next_follow_up_at: string;
  }[];
  scheduledVisits: {
    id: string;
    name_display: string;
    company_class: string;
    district: string | null;
    address: string | null;
    lat: number | null;
    lng: number | null;
    next_follow_up_at: string | null;
  }[];
  stats: {
    active_total?: number;
    class_a?: number;
    class_b?: number;
    st_new?: number;
    st_called?: number;
    st_scheduled?: number;
    st_visited?: number;
    st_followup?: number;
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
  onOpenCompany: (id: string) => void;
  onGoCompanies: (openAdd?: boolean) => void;
}

export function TodayPage({ onOpenCompany, onGoCompanies }: TodayPageProps) {
  const [data, setData] = useState<TodayData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
  }, []);

  const st = data?.stats ?? {};

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight">اليوم</h2>
          <p className="text-sm text-stone-500 dark:text-stone-400">
            متابعات اليوم، الزيارات المجدولة، ومسار الشركات
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={load}
            className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 text-stone-700 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800 flex items-center gap-1.5 text-sm"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">تحديث</span>
          </button>
          <button
            type="button"
            onClick={() => onGoCompanies(true)}
            className="touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm flex items-center gap-1.5 shadow-sm"
          >
            <Plus className="w-4 h-4" />
            <span>إضافة شركة</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-sm">
          {error}
        </div>
      )}

      {/* Pipeline Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
        {[
          { label: 'جديد', val: st.st_new ?? 0, tone: 'text-stone-700 dark:text-stone-200' },
          { label: 'تم الاتصال', val: st.st_called ?? 0, tone: 'text-sky-700 dark:text-sky-400' },
          { label: 'موعد زيارة', val: st.st_scheduled ?? 0, tone: 'text-amber-700 dark:text-amber-400' },
          { label: 'تمت الزيارة', val: st.st_visited ?? 0, tone: 'text-teal-700 dark:text-teal-400' },
          { label: 'متابعة', val: st.st_followup ?? 0, tone: 'text-emerald-700 dark:text-emerald-400' },
        ].map((card) => (
          <button
            key={card.label}
            type="button"
            onClick={() => onGoCompanies(false)}
            className="p-3.5 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-right hover:border-teal-500/50 transition-colors"
          >
            <div className="text-xs text-stone-500 dark:text-stone-400">{card.label}</div>
            <div className={`text-2xl font-bold mt-1 ${card.tone}`}>{loading ? '—' : card.val}</div>
          </button>
        ))}
      </div>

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
            onClick={() => onGoCompanies(false)}
            className="touch-target px-5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium inline-flex items-center gap-2"
          >
            الانتقال إلى الشركات
          </button>
        </div>
      )}

      {/* Due Follow-ups & Scheduled Visits */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-amber-600" />
              <span>متابعات مستحقة اليوم</span>
            </h3>
            <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 font-medium">
              {data?.dueFollowUps.length ?? 0}
            </span>
          </div>
          {loading ? (
            <div className="h-24 rounded-xl bg-stone-100 dark:bg-stone-800 animate-pulse" />
          ) : data?.dueFollowUps.length ? (
            <div className="divide-y divide-stone-100 dark:divide-stone-800">
              {data.dueFollowUps.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onOpenCompany(item.id)}
                  className="w-full py-2.5 flex items-center justify-between gap-2 text-right hover:bg-stone-50 dark:hover:bg-stone-800/50 rounded-lg px-2 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-sm truncate">{item.name_display}</div>
                    <div className="text-xs text-stone-500 dark:text-stone-400">
                      {item.district || 'جدة'} · {PIPELINE_LABELS[item.pipeline_status] ?? item.pipeline_status}
                    </div>
                  </div>
                  <span className="text-xs text-amber-700 dark:text-amber-400 shrink-0">
                    {formatRiyadhDateTime(item.next_follow_up_at)}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-sm text-stone-500 dark:text-stone-400 py-4 text-center">
              لا توجد متابعات متأخرة أو مستحقة اليوم.
            </p>
          )}
        </section>

        <section className="rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <MapPin className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              <span>زيارات مجدولة</span>
            </h3>
            <span className="text-xs px-2 py-0.5 rounded-full bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300 font-medium">
              {data?.scheduledVisits.length ?? 0}
            </span>
          </div>
          {loading ? (
            <div className="h-24 rounded-xl bg-stone-100 dark:bg-stone-800 animate-pulse" />
          ) : data?.scheduledVisits.length ? (
            <div className="divide-y divide-stone-100 dark:divide-stone-800">
              {data.scheduledVisits.map((item) => (
                <div key={item.id} className="py-2.5 flex items-center justify-between gap-2 px-1">
                  <button
                    type="button"
                    onClick={() => onOpenCompany(item.id)}
                    className="min-w-0 flex-1 text-right"
                  >
                    <div className="font-medium text-sm truncate">{item.name_display}</div>
                    <div className="text-xs text-stone-500 dark:text-stone-400 truncate">
                      {item.district || item.address || 'جدة'}
                    </div>
                  </button>
                  {item.lat !== null && item.lng !== null && (
                    <a
                      href={`https://www.google.com/maps/dir/?api=1&destination=${item.lat},${item.lng}`}
                      target="_blank"
                      rel="noreferrer"
                      className="touch-target px-3 rounded-xl bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 text-xs font-medium inline-flex items-center gap-1 shrink-0"
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      <span>اتجاهات</span>
                    </a>
                  )}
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
    </div>
  );
}
