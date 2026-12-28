import { useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  ExternalLink,
  Image as ImageIcon,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import { apiFetch, compressPhotoUnder200KB } from '../lib/api';
import { parseCardTextOffline, type CardScanResult } from '../lib/cardParser';
import { useToast } from './ToastConfirm';
import { PHONE_TYPE_LABELS, PIPELINE_LABELS } from '../../shared/utils';
import type { PipelineStatus } from '../../shared/types';

export interface CompanyMatchHit {
  id: string;
  name_display: string;
  company_class: string;
  district: string | null;
  pipeline_status: PipelineStatus;
  domain: string | null;
  score: number;
  reasons: string[];
}

interface GlobalCardScanTabProps {
  onOpenMatch: (companyId: string) => void;
  onFillNewCompany: (result: CardScanResult) => void;
}

const CARD_TYPE_LABELS: Record<CardScanResult['card_type'], string> = {
  business_card: 'كرت عمل',
  doorplate: 'لوحة باب / مكتب',
  other: 'صورة معلومات',
};

export function GlobalCardScanTab({ onOpenMatch, onFillNewCompany }: GlobalCardScanTabProps) {
  const { toastError } = useToast();
  const [photoBusy, setPhotoBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [matching, setMatching] = useState(false);
  const [photoData, setPhotoData] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const [scanSource, setScanSource] = useState<'gemini' | 'offline' | null>(null);
  const [result, setResult] = useState<CardScanResult | null>(null);
  const [matches, setMatches] = useState<CompanyMatchHit[]>([]);

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;

  const checkDatabaseMatches = async (res: CardScanResult) => {
    if (!navigator.onLine) {
      setMatches([]);
      return;
    }
    setMatching(true);
    try {
      const resp = await apiFetch<{ matches: CompanyMatchHit[] }>('/api/companies/find-matches', {
        method: 'POST',
        body: JSON.stringify({
          company_name: res.company_name,
          phones: res.phones.map((p) => p.normalized),
          emails: res.emails,
          website: res.website,
        }),
      });
      setMatches(resp.matches ?? []);
    } catch {
      setMatches([]);
    } finally {
      setMatching(false);
    }
  };

  const runGeminiScan = async (dataUrl: string) => {
    if (!navigator.onLine) {
      setShowPaste(true);
      toastError('أنت أوفلاين حالياً — انسخ النص عبر Live Text والصقه أدناه');
      return;
    }
    setScanning(true);
    setResult(null);
    setMatches([]);
    try {
      const resp = await apiFetch<{ ok: boolean; result: CardScanResult }>('/api/ai/read-card', {
        method: 'POST',
        body: JSON.stringify({ photo_data: dataUrl }),
      });
      setResult(resp.result);
      setScanSource('gemini');
      setShowPaste(false);
      await checkDatabaseMatches(resp.result);
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذرت القراءة بـ Gemini — استخدم Live Text أدناه');
      setShowPaste(true);
    } finally {
      setScanning(false);
    }
  };

  const handlePhotoFile = async (file: File) => {
    setPhotoBusy(true);
    try {
      const compressed = await compressPhotoUnder200KB(file);
      setPhotoData(compressed);
      await runGeminiScan(compressed);
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذرت معالجة الصورة');
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleOfflineParse = async (raw?: string) => {
    const src = (raw ?? pasteText).trim();
    if (!src) {
      toastError('الصق النص المنسوخ من الصورة أولاً');
      return;
    }
    const parsed = parseCardTextOffline(src);
    setResult(parsed);
    setScanSource('offline');
    await checkDatabaseMatches(parsed);
  };

  const handleClipboardPaste = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip?.trim()) {
        toastError('الحافظة فارغة — انسخ النص من الصورة عبر Live Text أو Google Lens أولاً');
        return;
      }
      setPasteText(clip);
      await handleOfflineParse(clip);
    } catch {
      toastError('اسمح باللصق أو الصق النص يدوياً في المربع أدناه');
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-stone-500 dark:text-stone-400">
        صوّر كرت عمل أو لوحة باب أي شركة — سيقرأها <strong>Gemini AI</strong> تلقائياً ويفحص فوراً إن كانت الشركة موجودة مسبقاً في بياناتك.
      </p>

      {/* Capture / Upload / Offline buttons */}
      <div className="grid grid-cols-2 gap-2">
        <label className="touch-target px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-xs">
          <Camera className="w-4 h-4 shrink-0" />
          <span>تصوير (كرت / لوحة)</span>
          <input
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handlePhotoFile(f);
              e.target.value = '';
            }}
          />
        </label>
        <label className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-700 text-stone-700 dark:text-stone-200 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer hover:bg-stone-50 dark:hover:bg-stone-800">
          <ImageIcon className="w-4 h-4 shrink-0 text-teal-700 dark:text-teal-400" />
          <span>من المعرض</span>
          <input
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handlePhotoFile(f);
              e.target.value = '';
            }}
          />
        </label>
      </div>

      <button
        type="button"
        onClick={() => setShowPaste((v) => !v)}
        className="w-full h-10 px-3 rounded-xl border border-dashed border-stone-300 dark:border-stone-700 text-xs text-stone-600 dark:text-stone-300 inline-flex items-center justify-center gap-1.5 hover:bg-stone-50 dark:hover:bg-stone-800"
      >
        <ClipboardPaste className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
        <span>أو لصق نص (Live Text / Google Lens — أوفلاين)</span>
      </button>

      {/* Thumbnail + re-scan button */}
      {photoData && (
        <div className="flex items-center gap-3 p-2.5 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800">
          <img
            src={photoData}
            alt="معاينة الكرت"
            className="h-14 w-20 rounded-lg object-cover border border-stone-200 dark:border-stone-700 shrink-0"
          />
          <div className="flex-1 min-w-0 space-y-1">
            <div className="text-[11px] text-stone-500">
              {photoBusy
                ? 'جارٍ ضغط الصورة...'
                : scanning
                  ? 'جارٍ قراءة الكرت بـ Gemini...'
                  : matching
                    ? 'جارٍ البحث عن تطابق في بياناتك...'
                    : `الحجم ~${Math.max(1, Math.round((photoData.length * 3) / 4 / 1024))} KB`}
            </div>
            {!photoBusy && !scanning && (
              <button
                type="button"
                onClick={() => void runGeminiScan(photoData)}
                className="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold inline-flex items-center gap-1"
              >
                {isOnline ? <Sparkles className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                <span>إعادة القراءة</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Offline Live Text paste fallback */}
      {showPaste && (
        <div className="p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-stone-600 dark:text-stone-300">
              الصق النص المنسوخ من الصورة:
            </span>
            <button
              type="button"
              onClick={() => void handleClipboardPaste()}
              className="px-2.5 py-1 rounded-lg bg-teal-700 text-white text-[11px] font-bold"
            >
              لصق وتحليل فوري
            </button>
          </div>
          <textarea
            rows={3}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="مثال: شركة جدة السحابية — م. طارق الحربي — 0554829103 — tariq@jeddahcloud.sa"
            className="w-full p-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs"
          />
          <button
            type="button"
            onClick={() => void handleOfflineParse()}
            className="w-full h-9 rounded-lg bg-teal-700 text-white text-xs font-medium"
          >
            استخراج وفحص التطابق
          </button>
        </div>
      )}

      {/* Existing DB Match Results */}
      {result && !scanning && !matching && matches.length > 0 && (
        <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border-2 border-amber-400/80 dark:border-amber-700 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-bold text-amber-900 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>تطابق! هذه الشركة موجودة مسبقاً في بياناتك ({matches.length})</span>
          </div>
          <div className="space-y-2">
            {matches.map((m) => (
              <div
                key={m.id}
                className="p-2.5 rounded-xl bg-white dark:bg-stone-900 border border-amber-200 dark:border-amber-900/60 flex items-center justify-between gap-2"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="font-bold text-xs truncate">{m.name_display}</div>
                  <div className="flex flex-wrap items-center gap-1 text-[10px] text-stone-500">
                    <span>فئة {m.company_class}</span>
                    <span>· {PIPELINE_LABELS[m.pipeline_status] ?? m.pipeline_status}</span>
                    {m.district && <span>· حي {m.district}</span>}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {m.reasons.map((r, i) => (
                      <span
                        key={i}
                        className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 font-medium"
                      >
                        {r}
                      </span>
                    ))}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenMatch(m.id)}
                  className="touch-target px-3 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-bold shrink-0 inline-flex items-center gap-1"
                >
                  <span>فتح الشركة</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* No Match Confirmed (only when searchable company info was actually extracted) */}
      {result &&
        !scanning &&
        !matching &&
        matches.length === 0 &&
        isOnline &&
        Boolean(result.company_name || result.phones.length > 0 || result.emails.length > 0 || result.website) && (
          <div className="px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300 text-xs font-medium flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>شركة جديدة! لا يوجد تطابق لها في قاعدة بياناتك الحالية.</span>
          </div>
        )}

      {/* Extracted Summary Preview */}
      {result && !scanning && (
        <div className="p-3 rounded-2xl bg-indigo-50/50 dark:bg-indigo-950/25 border border-indigo-200 dark:border-indigo-800 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-bold text-indigo-900 dark:text-indigo-200 inline-flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5" />
              <span>البيانات المستخرجة</span>
            </span>
            <div className="flex items-center gap-1">
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900 text-indigo-800 dark:text-indigo-200 font-bold">
                {scanSource === 'gemini' ? 'Gemini AI' : 'تحليل محلي'}
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 text-stone-600 dark:text-stone-300">
                {CARD_TYPE_LABELS[result.card_type]}
              </span>
            </div>
          </div>

          <div className="text-xs space-y-1 text-stone-700 dark:text-stone-200">
            {result.company_name && (
              <div><span className="text-stone-500">الشركة: </span><strong dir="auto">{result.company_name}</strong></div>
            )}
            {(result.person_name || result.person_role) && (
              <div>
                <span className="text-stone-500">الشخص: </span>
                <span>{[result.person_name, result.person_role].filter(Boolean).join(' — ')}</span>
              </div>
            )}
            {result.phones.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {result.phones.map((p, i) => (
                  <span key={i} className="text-[11px] px-2 py-0.5 rounded-lg bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 inline-flex items-center gap-1">
                    <bdi dir="ltr" className="font-mono">{p.normalized}</bdi>
                    <span className="text-[10px] text-sky-700 dark:text-sky-300">
                      ({PHONE_TYPE_LABELS[p.phone_type]?.ar ?? 'هاتف'})
                    </span>
                  </span>
                ))}
              </div>
            )}
            {result.emails.length > 0 && (
              <div dir="ltr" className="text-[11px] text-teal-700 dark:text-teal-300 font-mono truncate">
                {result.emails.join(' · ')}
              </div>
            )}
            {result.website && (
              <div dir="ltr" className="text-[11px] text-stone-500 truncate">{result.website}</div>
            )}
            {(result.floor_suite || result.work_hours) && (
              <div className="text-[11px] text-stone-500">
                {[result.floor_suite, result.work_hours].filter(Boolean).join(' · ')}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => onFillNewCompany(result)}
            className="w-full touch-target rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold"
          >
            {matches.length > 0 ? 'تجاهل التطابق وتعبئة كشركة جديدة' : 'تعبئة الحقول وإضافة كشركة جديدة'}
          </button>
        </div>
      )}
    </div>
  );
}
