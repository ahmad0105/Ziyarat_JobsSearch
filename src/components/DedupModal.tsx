import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  EyeOff,
  GitMerge,
  Globe,
  Loader2,
  Mail,
  PhoneOff,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { PHONE_TYPE_LABELS } from '../../shared/utils';
import type { PhoneType } from '../../shared/types';
import { useToast } from './ToastConfirm';

interface DedupModalProps {
  onClose: () => void;
  onMerged: () => void;
  onOpenCompany?: (id: string) => void;
}

interface DedupPhoneInfo {
  value: string;
  phone_type: string;
  valid: boolean;
  invalid_reason: string | null;
}

interface DedupCompanySummary {
  id: string;
  name_display: string;
  company_class?: string;
  category?: string | null;
  specialty?: string | null;
  district?: string | null;
  address?: string | null;
  cr_number?: string | null;
  domain?: string | null;
  website?: string | null;
  careers_url?: string | null;
  detected_tech_stack?: string | null;
  has_developers?: string | null;
  hiring_signal?: string | null;
  hiring_stage?: string | null;
  fit_score?: number | null;
  source_type?: string | null;
  source_url?: string | null;
  notes_preview?: string | null;
  primary_phone?: string | null;
  phones?: DedupPhoneInfo[];
  emails?: string[];
  pipeline_status?: string;
  contacts_count?: number;
  calls_count?: number;
  visits_count?: number;
  messages_count?: number;
  interviews_count?: number;
  richness_score?: number;
}

interface IgnoredFakePhone {
  value: string;
  reason: string;
  companies_count: number;
}

interface RawDedupCandidate {
  id?: string;
  reason?: string;
  reason_label?: string;
  match_reason?: string;
  match_value?: string;
  phone_type?: string | null;
  distance_m?: number | null;
  recommended_keep_id?: string;
  company_a?: DedupCompanySummary;
  company_b?: DedupCompanySummary;
  a?: DedupCompanySummary;
  b?: DedupCompanySummary;
}

interface NormalizedPair {
  key: string;
  reason: string;
  reasonLabel: string;
  matchDetail?: string;
  phoneType?: string | null;
  recommendedKeepId?: string;
  a: DedupCompanySummary;
  b: DedupCompanySummary;
}

function mapReasonLabel(reason: string | undefined): string {
  switch ((reason ?? '').toLowerCase()) {
    case 'cr_number':
    case 'cr':
      return 'سجل تجاري متطابق';
    case 'domain':
      return 'دومين متطابق';
    case 'brand_domain':
      return 'نطاق العلامة التجارية متطابق';
    case 'phone':
    case 'normalized_phone':
      return 'رقم هاتف متطابق';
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

function formatSourceLabel(src: string | null | undefined): string {
  if (!src) return 'غير محدد';
  const low = src.toLowerCase();
  if (low.includes('overture')) return 'Overture Maps';
  if (low.includes('tavily')) return 'بحث ويب (Tavily)';
  if (low.includes('serper')) return 'بحث ويب (Serper)';
  if (low.includes('wikidata')) return 'Wikidata';
  if (low.includes('github')) return 'GitHub';
  if (low.includes('openstreetmap') || low.includes('osm')) return 'OpenStreetMap';
  if (low.includes('seed')) return 'قائمة جدة الأساسية';
  if (low.includes('manual')) return 'إدخال يدوي';
  return src;
}

function phoneBadgeMeta(typeStr: string | null | undefined): { ar: string; badge: string } {
  const key = (typeStr ?? 'other') as PhoneType;
  return PHONE_TYPE_LABELS[key] ?? PHONE_TYPE_LABELS.other;
}

function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function DedupModal({ onClose, onMerged, onOpenCompany }: DedupModalProps) {
  const { confirm, showToast } = useToast();
  const [pairs, setPairs] = useState<NormalizedPair[]>([]);
  const [fakePhones, setFakePhones] = useState<IgnoredFakePhone[]>([]);
  const [dismissedCount, setDismissedCount] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [totalRaw, setTotalRaw] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [keepChoice, setKeepChoice] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [mergedCount, setMergedCount] = useState(0);

  const loadCandidates = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        candidates?: RawDedupCandidate[];
        pairs?: RawDedupCandidate[];
        ignored_fake_phones?: IgnoredFakePhone[];
        dismissed_count?: number;
        truncated?: boolean;
        total_raw?: number;
      }>('/api/dedup/candidates');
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
          reason: (item.reason ?? item.match_reason ?? '').toLowerCase(),
          reasonLabel: item.reason_label || mapReasonLabel(item.reason ?? item.match_reason),
          matchDetail: detail,
          phoneType: item.phone_type ?? null,
          recommendedKeepId: item.recommended_keep_id,
          a,
          b,
        });
        defaults[key] = item.recommended_keep_id || a.id;
      }

      setPairs(normalized);
      setKeepChoice(defaults);
      setFakePhones(res.ignored_fake_phones ?? []);
      setDismissedCount(res.dismissed_count ?? 0);
      setTruncated(Boolean(res.truncated));
      setTotalRaw(res.total_raw ?? normalized.length);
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

    setBusyKey(pair.key);
    setError(null);
    try {
      await apiFetch('/api/dedup/merge', {
        method: 'POST',
        body: JSON.stringify({ keep_id: keepId, merge_id: mergeId }),
      });
      setMergedCount((c) => c + 1);
      showToast('تم دمج الشركتين ونقل كل البيانات ✓');
      onMerged();
      await loadCandidates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل دمج الشركتين');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismiss = async (pair: NormalizedPair) => {
    setBusyKey(pair.key);
    setError(null);
    try {
      await apiFetch('/api/dedup/dismiss', {
        method: 'POST',
        body: JSON.stringify({ id_a: pair.a.id, id_b: pair.b.id }),
      });
      setPairs((prev) => prev.filter((p) => p.key !== pair.key));
      setDismissedCount((d) => d + 1);
      showToast('تم تجاهل الزوج — لن يظهر مجدداً ✓');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تجاهل الزوج');
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemoveSharedPhone = async (pair: NormalizedPair) => {
    if (!pair.matchDetail) return;
    if (
      !(await confirm({
        title: 'حذف الرقم المشترك من الشركتين',
        message: `سيتم حذف الرقم ${pair.matchDetail} من «${pair.a.name_display}» و«${pair.b.name_display}» فقط. هل الرقم خاطئ أو غير حقيقي؟`,
        confirmText: 'حذف الرقم',
        danger: true,
      }))
    ) {
      return;
    }
    setBusyKey(pair.key);
    setError(null);
    try {
      const res = await apiFetch<{ deleted: number }>('/api/dedup/delete-phone', {
        method: 'POST',
        body: JSON.stringify({
          value: pair.matchDetail,
          company_ids: [pair.a.id, pair.b.id],
        }),
      });
      showToast(`تم حذف ${res.deleted} سجل هاتف مشترك ✓`);
      onMerged();
      await loadCandidates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف الرقم');
    } finally {
      setBusyKey(null);
    }
  };

  const handlePurgeInvalidPhones = async () => {
    if (
      !(await confirm({
        title: 'تنظيف الأرقام الوهمية وغير الصالحة',
        message:
          'سيتم حذف جميع الأرقام الوهمية والتجريبية وبادئات الجوال غير المعتمدة (051/052) من قاعدة البيانات، بدون حذف أي شركة.',
        confirmText: 'تنظيف الآن',
        danger: true,
      }))
    ) {
      return;
    }
    setBusyKey('purge-invalid');
    setError(null);
    try {
      const res = await apiFetch<{ deleted: number }>('/api/dedup/delete-phone', {
        method: 'POST',
        body: JSON.stringify({ purge_all_invalid: true }),
      });
      showToast(`تم تنظيف ${res.deleted} رقم غير صالح ✓`);
      onMerged();
      await loadCandidates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تنظيف الأرقام');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteJunkCompany = async (comp: DedupCompanySummary) => {
    if (
      !(await confirm({
        title: 'حذف سجل غير شركة',
        message: `حذف «${comp.name_display}» نهائياً؟ (مسموح فقط للسجلات التي لا تحتوي أي مكالمات أو زيارات أو مقابلات أو رسائل).`,
        confirmText: 'حذف السجل',
        danger: true,
      }))
    ) {
      return;
    }
    setBusyKey(`del:${comp.id}`);
    setError(null);
    try {
      await apiFetch(`/api/dedup/company/${encodeURIComponent(comp.id)}`, {
        method: 'DELETE',
      });
      showToast('تم حذف السجل غير الصالح ✓');
      onMerged();
      await loadCandidates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف السجل');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white dark:bg-stone-900 w-full sm:max-w-3xl rounded-t-3xl sm:rounded-2xl max-h-[92vh] overflow-y-auto p-5 space-y-4 shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 flex items-center justify-center">
              <GitMerge className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-lg">كشف ودمج المكررات</h3>
              <p className="text-xs text-stone-500 dark:text-stone-400">
                مقارنة حقيقية بالاسم، النطاق، المصدر، الإيميل، والأرقام السعودية المعتمدة فقط (بدون الأرقام الوهمية).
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

        {fakePhones.length > 0 && (
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300 text-xs font-bold">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  تم استبعاد {fakePhones.length} رقم وهمي/غير صالح من المطابقة حتى لا تظهر تكرارات كاذبة
                </span>
              </div>
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={handlePurgeInvalidPhones}
                className="touch-target px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium inline-flex items-center gap-1 disabled:opacity-50"
              >
                {busyKey === 'purge-invalid' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>حذف الأرقام غير الصالحة</span>
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {fakePhones.slice(0, 8).map((fp) => (
                <span
                  key={fp.value}
                  dir="ltr"
                  title={fp.reason}
                  className="text-[10px] px-2 py-0.5 rounded bg-white/80 dark:bg-stone-900/70 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200"
                >
                  {fp.value} ({fp.companies_count})
                </span>
              ))}
              {fakePhones.length > 8 && (
                <span className="text-[10px] text-amber-700 dark:text-amber-300 px-1">
                  +{fakePhones.length - 8} أخرى
                </span>
              )}
            </div>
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
              تم الفحص حسب السجل التجاري، الدومين، نطاق العلامة التجارية، الاسم والقرب الجغرافي، والهواتف السعودية المعتمدة فقط.
              {dismissedCount > 0 ? ` (تم تجاهل ${dismissedCount} زوج سابقاً)` : ''}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-500">
              <span>
                تم العثور على <strong>{pairs.length}</strong> حالة تكرار محتملة
                {truncated ? ` (عرض أول 60 من ${totalRaw})` : ''}
              </span>
              {dismissedCount > 0 && <span>أزواج متجاهَلة سابقاً: {dismissedCount}</span>}
            </div>

            {pairs.map((pair) => {
              const selectedKeep = keepChoice[pair.key] || pair.a.id;
              const isBusy = busyKey === pair.key;
              const pMeta = pair.reason === 'phone' ? phoneBadgeMeta(pair.phoneType) : null;

              return (
                <div
                  key={pair.key}
                  className="p-4 rounded-2xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-3"
                >
                  {/* Reason & Pair Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300">
                        {pair.reasonLabel}
                      </span>
                      {pair.matchDetail && (
                        <span
                          dir="ltr"
                          className="text-[11px] font-mono px-2 py-1 rounded-lg bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 text-stone-700 dark:text-stone-200"
                        >
                          {pair.matchDetail}
                        </span>
                      )}
                      {pMeta && (
                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${pMeta.badge}`}>
                          {pMeta.ar}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {pair.reason === 'phone' && pair.matchDetail && (
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => handleRemoveSharedPhone(pair)}
                          title="حذف هذا الرقم المشترك من الشركتين إذا كان خاطئاً"
                          className="touch-target px-2.5 rounded-xl bg-white dark:bg-stone-900 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <PhoneOff className="w-3.5 h-3.5" />
                          <span>حذف الرقم</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => handleDismiss(pair)}
                        className="touch-target px-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 text-stone-700 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <EyeOff className="w-3.5 h-3.5" />
                        <span>ليستا نفس الشركة</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => handleMerge(pair)}
                        className="touch-target px-3.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <GitMerge className="w-3.5 h-3.5" />
                        )}
                        <span>{isBusy ? 'جارٍ التنفيذ...' : 'دمج'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Side-by-side rich company comparison */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[pair.a, pair.b].map((comp) => {
                      const isKeep = selectedKeep === comp.id;
                      const websiteHref = safeHref(comp.website);
                      const hasActivity =
                        (comp.calls_count ?? 0) +
                          (comp.visits_count ?? 0) +
                          (comp.messages_count ?? 0) +
                          (comp.interviews_count ?? 0) >
                        0;

                      return (
                        <div
                          key={comp.id}
                          onClick={() => setKeepChoice((prev) => ({ ...prev, [pair.key]: comp.id }))}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setKeepChoice((prev) => ({ ...prev, [pair.key]: comp.id }));
                            }
                          }}
                          className={`text-right p-3 rounded-xl border transition-colors space-y-1.5 cursor-pointer ${
                            isKeep
                              ? 'bg-white dark:bg-stone-900 border-teal-600 ring-1 ring-teal-600'
                              : 'bg-white/60 dark:bg-stone-900/50 border-stone-200 dark:border-stone-800 opacity-90 hover:opacity-100'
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
                              {isKeep ? 'الإبقاء على هذه ✓' : 'تُدمج وتُنقل بياناتها'}
                            </span>
                            <div className="flex items-center gap-1 flex-wrap justify-end">
                              {pair.recommendedKeepId === comp.id && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-medium">
                                  الأغنى
                                </span>
                              )}
                              {typeof comp.fit_score === 'number' && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 font-medium">
                                  ملاءمة {comp.fit_score}
                                </span>
                              )}
                              {comp.company_class && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800">
                                  فئة {comp.company_class}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="font-bold text-sm leading-snug break-words">{comp.name_display}</div>

                          <div className="text-[11px] text-stone-600 dark:text-stone-300 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-stone-500 dark:text-stone-400">
                              <span className="px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800">
                                المصدر: {formatSourceLabel(comp.source_type)}
                              </span>
                              {comp.district && (
                                <span className="px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800">
                                  {comp.district}
                                </span>
                              )}
                              {comp.hiring_signal === 'active' && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                                  يوظّف
                                </span>
                              )}
                            </div>

                            {comp.address && (
                              <div className="text-[10px] text-stone-500 dark:text-stone-400 line-clamp-1">
                                {comp.address}
                              </div>
                            )}

                            {comp.cr_number && (
                              <div dir="ltr" className="text-right text-[11px]">
                                CR: {comp.cr_number}
                              </div>
                            )}

                            {websiteHref && (
                              <a
                                href={websiteHref}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                dir="ltr"
                                className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline break-all"
                              >
                                <Globe className="w-3 h-3 shrink-0" />
                                <span>{comp.domain || websiteHref}</span>
                                <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                              </a>
                            )}

                            {comp.emails && comp.emails.length > 0 && (
                              <div className="flex items-center gap-1 text-[10px] text-stone-500 dark:text-stone-400 truncate" dir="ltr">
                                <Mail className="w-3 h-3 shrink-0" />
                                <span className="truncate">{comp.emails[0]}</span>
                              </div>
                            )}

                            {comp.phones && comp.phones.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {comp.phones.map((ph) => {
                                  const pm = phoneBadgeMeta(ph.phone_type);
                                  return (
                                    <span
                                      key={ph.value}
                                      dir="ltr"
                                      title={ph.valid ? pm.ar : ph.invalid_reason || 'رقم غير صالح'}
                                      className={`text-[10px] px-1.5 py-0.5 rounded inline-flex items-center gap-1 ${
                                        ph.valid
                                          ? pm.badge
                                          : 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 line-through'
                                      }`}
                                    >
                                      <span>{ph.value}</span>
                                      {!ph.valid && <AlertTriangle className="w-2.5 h-2.5" />}
                                    </span>
                                  );
                                })}
                              </div>
                            )}

                            {comp.careers_url && (
                              <div className="text-[10px] text-emerald-700 dark:text-emerald-400">
                                رابط وظائف متاح ✓
                              </div>
                            )}

                            {comp.notes_preview && comp.notes_preview.trim().length > 0 && (
                              <div className="text-[10px] text-stone-500 italic line-clamp-2 border-r-2 border-stone-300 dark:border-stone-700 pr-2">
                                {comp.notes_preview}
                              </div>
                            )}

                            <div className="pt-1 flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
                              <div className="flex flex-wrap gap-1">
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

                              <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                {onOpenCompany && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onClose();
                                      onOpenCompany(comp.id);
                                    }}
                                    className="px-2 py-1 rounded-lg bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-stone-700 dark:text-stone-200 font-medium inline-flex items-center gap-1"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                    <span>فتح</span>
                                  </button>
                                )}
                                {!hasActivity && (
                                  <button
                                    type="button"
                                    disabled={busyKey !== null}
                                    onClick={() => handleDeleteJunkCompany(comp)}
                                    title="حذف سجل غير شركة"
                                    className="px-2 py-1 rounded-lg bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-950 text-red-700 dark:text-red-300 font-medium inline-flex items-center gap-1 disabled:opacity-50"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    <span>حذف</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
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
