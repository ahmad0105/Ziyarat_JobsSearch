import { useEffect, useState } from 'react';
import { CheckCircle2, GitMerge, Loader2, RefreshCw, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useToast } from './ToastConfirm';

interface DedupModalProps {
  onClose: () => void;
  onMerged: () => void;
}

interface DedupCompanySummary {
  id: string;
  name_display: string;
  company_class?: string;
  district?: string | null;
  cr_number?: string | null;
  domain?: string | null;
  website?: string | null;
  careers_url?: string | null;
  detected_tech_stack?: string | null;
  primary_phone?: string | null;
  pipeline_status?: string;
  contacts_count?: number;
  calls_count?: number;
  visits_count?: number;
  interviews_count?: number;
  richness_score?: number;
}

interface RawDedupCandidate {
  id?: string;
  reason?: string;
  reason_label?: string;
  match_reason?: string;
  match_value?: string;
  distance_m?: number;
  recommended_keep_id?: string;
  company_a?: DedupCompanySummary;
  company_b?: DedupCompanySummary;
  a?: DedupCompanySummary;
  b?: DedupCompanySummary;
}

interface NormalizedPair {
  key: string;
  reasonLabel: string;
  matchDetail?: string;
  recommendedKeepId?: string;
  a: DedupCompanySummary;
  b: DedupCompanySummary;
}

function mapReasonLabel(reason: string | undefined): string {
  switch ((reason ?? '').toLowerCase()) {
    case 'cr_number':
    case 'cr':
      return 'سجل تجاري';
    case 'domain':
      return 'دومين';
    case 'phone':
    case 'normalized_phone':
      return 'رقم هاتف';
    case 'name_proximity':
    case 'proximity':
    case 'name':
      return 'اسم وقرب جغرافي';
    case 'fuzzy_name':
      return 'تشابه الاسم (بعد إزالة الصفة القانونية)';
    default:
      return reason || 'تشابه بيانات';
  }
}

export function DedupModal({ onClose, onMerged }: DedupModalProps) {
  const { confirm } = useToast();
  const [pairs, setPairs] = useState<NormalizedPair[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [keepChoice, setKeepChoice] = useState<Record<string, string>>({});
  const [mergingKey, setMergingKey] = useState<string | null>(null);
  const [mergedCount, setMergedCount] = useState(0);

  const loadCandidates = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ candidates?: RawDedupCandidate[]; pairs?: RawDedupCandidate[] }>(
        '/api/dedup/candidates'
      );
      const rawList = res.candidates ?? res.pairs ?? [];
      const normalized: NormalizedPair[] = [];
      const defaults: Record<string, string> = {};

      for (const item of rawList) {
        const a = item.company_a ?? item.a;
        const b = item.company_b ?? item.b;
        if (!a || !b) continue;
        const key = `${a.id}:${b.id}`;
        const detail = item.match_value
          ? item.match_value
          : typeof item.distance_m === 'number'
          ? `${Math.round(item.distance_m)} متر`
          : undefined;
        normalized.push({
          key,
          reasonLabel: item.reason_label || mapReasonLabel(item.reason ?? item.match_reason),
          matchDetail: detail,
          recommendedKeepId: item.recommended_keep_id,
          a,
          b,
        });
        defaults[key] = item.recommended_keep_id || a.id;
      }

      setPairs(normalized);
      setKeepChoice(defaults);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل قائمة المكررات');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCandidates();
  }, []);

  const handleMerge = async (pair: NormalizedPair) => {
    const keepId = keepChoice[pair.key] || pair.a.id;
    const mergeId = keepId === pair.a.id ? pair.b.id : pair.a.id;
    const keepCompany = keepId === pair.a.id ? pair.a : pair.b;
    const mergeCompany = keepId === pair.a.id ? pair.b : pair.a;

    if (
      !(await confirm({
        title: 'تأكيد دمج شركتين',
        message: `دمج «${mergeCompany.name_display}» داخل «${keepCompany.name_display}»؟ سيتم نقل جهات الاتصال والسجل ولا يمكن التراجع.`,
        confirmText: 'دمج الآن',
        danger: true,
      }))
    ) {
      return;
    }

    setMergingKey(pair.key);
    setError(null);
    try {
      await apiFetch('/api/dedup/merge', {
        method: 'POST',
        body: JSON.stringify({ keep_id: keepId, merge_id: mergeId }),
      });
      setMergedCount((c) => c + 1);
      onMerged();
      await loadCandidates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل دمج الشركتين');
    } finally {
      setMergingKey(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white dark:bg-stone-900 w-full sm:max-w-2xl rounded-t-3xl sm:rounded-2xl max-h-[92vh] overflow-y-auto p-5 space-y-4 shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 flex items-center justify-center">
              <GitMerge className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-lg">كشف ودمج المكررات</h3>
              <p className="text-xs text-stone-500 dark:text-stone-400">
                اختر الشركة التي تريد الإبقاء عليها؛ سيتم نقل كل جهات الاتصال والسجل إليها تلقائياً.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={loadCandidates}
              disabled={loading}
              aria-label="تحديث"
              className="touch-target flex items-center justify-center rounded-xl hover:bg-stone-100 dark:hover:bg-stone-800"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق"
              className="touch-target flex items-center justify-center rounded-xl hover:bg-stone-100 dark:hover:bg-stone-800"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {mergedCount > 0 && (
          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300 text-xs flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>تم دمج {mergedCount} زوج بنجاح ✓</span>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-xs">
            {error}
          </div>
        )}

        {loading ? (
          <div className="py-10 flex flex-col items-center justify-center gap-2 text-stone-500 text-sm">
            <Loader2 className="w-6 h-6 animate-spin text-teal-700" />
            <span>جارٍ فحص الشركات المكررة...</span>
          </div>
        ) : pairs.length === 0 ? (
          <div className="py-10 text-center space-y-2">
            <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
            <p className="font-bold text-sm">لا توجد شركات مكررة حالياً ✓</p>
            <p className="text-xs text-stone-500">
              تم الفحص حسب السجل التجاري، الدومين، رقم الهاتف، الاسم والقرب الجغرافي، وتشابه الاسم بعد إزالة الصفات القانونية.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="text-xs text-stone-500">تم العثور على {pairs.length} حالة تكرار محتملة</div>
            {pairs.map((pair) => {
              const selectedKeep = keepChoice[pair.key] || pair.a.id;
              const isMerging = mergingKey === pair.key;
              return (
                <div
                  key={pair.key}
                  className="p-4 rounded-2xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300">
                      سبب التطابق: {pair.reasonLabel}
                      {pair.matchDetail ? ` (${pair.matchDetail})` : ''}
                    </span>
                    <button
                      type="button"
                      disabled={isMerging || mergingKey !== null}
                      onClick={() => handleMerge(pair)}
                      className="touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {isMerging ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GitMerge className="w-3.5 h-3.5" />}
                      <span>{isMerging ? 'جارٍ الدمج...' : 'دمج'}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[pair.a, pair.b].map((comp) => {
                      const isKeep = selectedKeep === comp.id;
                      return (
                        <button
                          key={comp.id}
                          type="button"
                          onClick={() => setKeepChoice((prev) => ({ ...prev, [pair.key]: comp.id }))}
                          className={`text-right p-3 rounded-xl border transition-colors space-y-1 ${
                            isKeep
                              ? 'bg-white dark:bg-stone-900 border-teal-600 ring-1 ring-teal-600'
                              : 'bg-white/60 dark:bg-stone-900/50 border-stone-200 dark:border-stone-800 opacity-80 hover:opacity-100'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                                isKeep
                                  ? 'bg-teal-700 text-white'
                                  : 'bg-stone-200 dark:bg-stone-800 text-stone-600 dark:text-stone-400'
                              }`}
                            >
                              {isKeep ? 'الإبقاء على هذه ✓' : 'تُدمج وتُنقل كل بياناتها'}
                            </span>
                            <div className="flex items-center gap-1">
                              {pair.recommendedKeepId === comp.id && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-medium">
                                  الأغنى
                                </span>
                              )}
                              {comp.company_class && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800">
                                  فئة {comp.company_class}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="font-bold text-sm leading-snug">{comp.name_display}</div>
                          <div className="text-[11px] text-stone-500 space-y-0.5">
                            {comp.district && <div>الحي: {comp.district}</div>}
                            {comp.cr_number && <div dir="ltr" className="text-right">س.ت: {comp.cr_number}</div>}
                            {comp.domain && <div dir="ltr" className="text-right">{comp.domain}</div>}
                            {comp.primary_phone && <div dir="ltr" className="text-right">{comp.primary_phone}</div>}
                            {comp.careers_url && <div className="text-emerald-700 dark:text-emerald-400">رابط وظائف متاح ✓</div>}
                            <div className="pt-1 flex flex-wrap gap-1.5 text-[10px]">
                              <span className="px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800">
                                جهات: {comp.contacts_count ?? 0}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800">
                                مكالمات: {comp.calls_count ?? 0}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800">
                                زيارات: {comp.visits_count ?? 0}
                              </span>
                              {(comp.interviews_count ?? 0) > 0 && (
                                <span className="px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-950 text-purple-700 dark:text-purple-300">
                                  مقابلات: {comp.interviews_count}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
