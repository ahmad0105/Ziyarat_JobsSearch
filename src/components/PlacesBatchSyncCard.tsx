import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  MapPin,
  RefreshCw,
  Square,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

interface LocateStats {
  configured: boolean;
  missing_total: number;
  missing_a: number;
  missing_b: number;
  expiring_soon: number;
  with_place_id: number;
  unmatched_cached: number;
  monthly_usage: {
    places_text_search_pro: { used: number; limit: number };
    places_details_essentials: { used: number; limit: number };
    places_details: { used: number; limit: number };
  };
}

interface BatchLocateResultItem {
  id: string;
  name_display: string;
  status: 'located' | 'refreshed' | 'unmatched' | 'closed' | 'error';
  reason?: string;
}

interface BatchLocateResponse {
  processed: number;
  located: number;
  unmatched: number;
  closed: number;
  quota_stopped: boolean;
  results: BatchLocateResultItem[];
}

interface PlacesBatchSyncCardProps {
  onSynced?: () => void;
  compact?: boolean;
}

export function PlacesBatchSyncCard({ onSynced, compact = false }: PlacesBatchSyncCardProps) {
  const [stats, setStats] = useState<LocateStats | null>(null);
  const [loadingStats, setLoadingStats] = useState(true);
  const [running, setRunning] = useState(false);
  const [onlyClassA, setOnlyClassA] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<{ processed: number; located: number; unmatched: number; closed: number } | null>(null);
  const [recentItems, setRecentItems] = useState<BatchLocateResultItem[]>([]);
  const stopRef = useRef(false);

  const loadStats = useCallback(async () => {
    setLoadingStats(true);
    try {
      const data = await apiFetch<LocateStats>('/api/places/locate-stats');
      setStats(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل حالة Google Places');
    } finally {
      setLoadingStats(false);
    }
  }, []);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  const runBatches = async (autoLoop: boolean) => {
    if (running) return;
    setRunning(true);
    setError(null);
    stopRef.current = false;
    let totalProcessed = 0;
    let totalLocated = 0;
    let totalUnmatched = 0;
    let totalClosed = 0;
    const collected: BatchLocateResultItem[] = [];

    try {
      const maxLoops = autoLoop ? 15 : 1;
      for (let i = 0; i < maxLoops; i++) {
        if (stopRef.current) break;
        const res = await apiFetch<BatchLocateResponse>('/api/places/batch-locate', {
          method: 'POST',
          body: JSON.stringify({
            limit: 10,
            only_class_a: onlyClassA,
          }),
        });
        totalProcessed += res.processed;
        totalLocated += res.located;
        totalUnmatched += res.unmatched;
        totalClosed += res.closed;
        collected.unshift(...res.results);
        setSummary({
          processed: totalProcessed,
          located: totalLocated,
          unmatched: totalUnmatched,
          closed: totalClosed,
        });
        setRecentItems(collected.slice(0, 20));
        if (res.quota_stopped) {
          setError('توقفت المزامنة تلقائياً عند حد الأمان المجاني.');
          break;
        }
        if (res.processed < 10) break;
      }
      await loadStats();
      if (totalLocated > 0) onSynced?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشلت مزامنة المواقع');
    } finally {
      setRunning(false);
      stopRef.current = false;
    }
  };

  const resetUnmatchedAndRefresh = async () => {
    if (running) return;
    setRunning(true);
    setError(null);
    try {
      await apiFetch('/api/places/batch-locate', {
        method: 'POST',
        body: JSON.stringify({ limit: 1, only_class_a: false, reset_unmatched: true }),
      });
      await loadStats();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إعادة الضبط');
    } finally {
      setRunning(false);
    }
  };

  const proUsed = stats?.monthly_usage.places_text_search_pro.used ?? 0;
  const proLimit = stats?.monthly_usage.places_text_search_pro.limit ?? 4000;
  const entUsed = stats?.monthly_usage.places_details.used ?? 0;
  const entLimit = stats?.monthly_usage.places_details.limit ?? 800;

  return (
    <section
      className={`${
        compact ? 'p-3.5' : 'p-4'
      } rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <MapPin className="w-4 h-4 text-teal-700 dark:text-teal-400" />
          <h3 className="font-bold text-sm">مزامنة المواقع الناقصة (Google Places API)</h3>
        </div>
        <button
          type="button"
          onClick={loadStats}
          disabled={loadingStats || running}
          className="text-xs px-2.5 py-1 rounded-lg border border-stone-200 dark:border-stone-700 inline-flex items-center gap-1 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingStats ? 'animate-spin' : ''}`} />
          <span>تحديث</span>
        </button>
      </div>

      <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
        يُحفظ <code dir="ltr">place_id</code> بشكل دائم وتُحفظ الإحداثيات مؤقتاً لمدة 30 يوماً فقط عبر الفئة المجانية (Pro / Essentials).
        لا يتم نسخ أسماء أو أرقام Google إلى قاعدة البيانات.
      </p>

      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div className="p-2.5 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800">
            <div className="text-stone-500 text-[11px]">ناقصة الإحداثيات</div>
            <div className="font-bold text-base mt-0.5">{stats.missing_total}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900">
            <div className="text-emerald-700 dark:text-emerald-400 text-[11px]">فئة A / B</div>
            <div className="font-bold text-base mt-0.5" dir="ltr">
              {stats.missing_a} / {stats.missing_b}
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-sky-50/60 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900">
            <div className="text-sky-700 dark:text-sky-400 text-[11px]">استهلاك Pro الشهري</div>
            <div className="font-bold text-sm mt-1" dir="ltr">
              {proUsed} / {proLimit}
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-amber-50/60 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900">
            <div className="text-amber-700 dark:text-amber-400 text-[11px]">تحقق حي (Enterprise)</div>
            <div className="font-bold text-sm mt-1" dir="ltr">
              {entUsed} / {entLimit}
            </div>
          </div>
        </div>
      )}

      {stats && !stats.configured && (
        <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>مفتاح GOOGLE_PLACES_API_KEY غير مضبوط في أسرار الخادم.</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5 text-xs text-stone-700 dark:text-stone-300 ml-1">
          <input
            type="checkbox"
            checked={onlyClassA}
            onChange={(e) => setOnlyClassA(e.target.checked)}
            disabled={running}
            className="w-4 h-4 rounded"
          />
          <span>فئة A أولاً فقط</span>
        </label>

        {!running ? (
          <>
            <button
              type="button"
              disabled={!stats?.configured || loadingStats}
              onClick={() => runBatches(false)}
              className="touch-target px-3.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <MapPin className="w-3.5 h-3.5" />
              <span>مزامنة دفعة (10)</span>
            </button>
            <button
              type="button"
              disabled={!stats?.configured || loadingStats}
              onClick={() => runBatches(true)}
              className="touch-target px-3.5 rounded-xl border border-teal-700 text-teal-800 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/40 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <span>تثبيت جميع المواقع المتاحة</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => {
              stopRef.current = true;
            }}
            className="touch-target px-3.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            <span>إيقاف بعد الدفعة الحالية</span>
          </button>
        )}

        {stats && stats.unmatched_cached > 0 && !running && (
          <button
            type="button"
            onClick={resetUnmatchedAndRefresh}
            className="text-[11px] text-stone-500 hover:text-stone-700 dark:hover:text-stone-300 underline"
          >
            إعادة فحص غير المطابقة ({stats.unmatched_cached})
          </button>
        )}
      </div>

      {running && (
        <div className="flex items-center gap-2 text-xs text-teal-700 dark:text-teal-300">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>جارٍ البحث وتثبيت الإحداثيات داخل جدة ضمن الحد المجاني...</span>
        </div>
      )}

      {error && (
        <div className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {summary && (
        <div className="p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>
            تمت معالجة <strong>{summary.processed}</strong> شركة: ثُبّتت <strong>{summary.located}</strong> على الخريطة · غير مطابقة: {summary.unmatched} · مغلقة نهائياً: {summary.closed}
          </span>
        </div>
      )}

      {recentItems.length > 0 && (
        <div className="max-h-48 overflow-y-auto divide-y divide-stone-100 dark:divide-stone-800 text-xs border border-stone-100 dark:border-stone-800 rounded-xl">
          {recentItems.map((item) => (
            <div key={item.id} className="px-3 py-2 flex items-center justify-between gap-2">
              <span className="truncate font-medium">{item.name_display}</span>
              <span
                className={`shrink-0 text-[10px] px-2 py-0.5 rounded-full font-medium ${
                  item.status === 'located' || item.status === 'refreshed'
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                    : item.status === 'closed'
                    ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                    : 'bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-400'
                }`}
              >
                {item.status === 'located'
                  ? 'تم التثبيت ✓'
                  : item.status === 'refreshed'
                  ? 'تم التحديث ✓'
                  : item.status === 'closed'
                  ? 'مغلق نهائياً'
                  : item.reason || 'غير مطابق'}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
