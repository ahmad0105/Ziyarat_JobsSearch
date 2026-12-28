import { useEffect, useState } from 'react';
import { Bot, Copy, ExternalLink, Eye, FileText, QrCode, RefreshCw, Share2, ShieldOff, Star, Trash2, Upload } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useToast } from '../components/ToastConfirm';
import { QrHandshakeModal } from '../components/QrHandshakeModal';
import type { CvVersion, CvViewRecord, UserProfile } from '../../shared/types';
import { formatRiyadhDateTime } from '../../shared/utils';

export function CvPage({ onOpenCompany }: { onOpenCompany?: (id: string) => void } = {}) {
  const { confirm, toastSuccess, toastError } = useToast();
  const [cvs, setCvs] = useState<CvVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [label, setLabel] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [openViewsId, setOpenViewsId] = useState<string | null>(null);
  const [viewsByCv, setViewsByCv] = useState<Record<string, CvViewRecord[]>>({});
  const [viewsLoadingId, setViewsLoadingId] = useState<string | null>(null);
  const [qrCv, setQrCv] = useState<CvVersion | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);

  const load = async () => {
    setLoading(true);
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ cvs: CvVersion[] }>('/api/cvs');
      setCvs(res.cvs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل السير الذاتية');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    apiFetch<{ profile: UserProfile }>('/api/settings')
      .then((res) => setProfile(res.profile))
      .catch(() => {});
  }, []);

  const handleUpload = async (file: File) => {
    if (file.size > 1_572_864) {
      setError('الحد الأقصى لحجم ملف PDF هو 1.5 ميجابايت');
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (label.trim()) fd.append('label', label.trim());
      fd.append('is_default', cvs.length === 0 ? '1' : '0');
      await apiFetch('/api/cvs', { method: 'POST', body: fd });
      setLabel('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل رفع السيرة الذاتية');
    } finally {
      setUploading(false);
    }
  };

  const getPublicUrl = (token: string) => `${window.location.origin}/cv/${token}`;
  const getSelfPreviewUrl = (token: string) => `${window.location.origin}/cv/${token}?self=1`;

  const handleCopy = async (cv: CvVersion) => {
    try {
      await navigator.clipboard.writeText(getPublicUrl(cv.share_token));
      setCopiedId(cv.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      toastError('تعذر نسخ الرابط تلقائياً — انسخه من زر المعاينة.');
    }
  };

  const handleShareFile = async (cv: CvVersion) => {
    const publicUrl = getPublicUrl(cv.share_token);
    try {
      // Fetch with ?self=1 so sharing your own file never inflates recruiter view stats
      const res = await fetch(getSelfPreviewUrl(cv.share_token));
      if (!res.ok) {
        throw new Error('تعذر تحميل ملف السيرة الذاتية للمشاركة');
      }
      const blob = await res.blob();
      const file = new File([blob], cv.filename, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: cv.label, files: [file] });
        return;
      }
      if (navigator.share) {
        await navigator.share({ title: cv.label, url: publicUrl });
        return;
      }
      await handleCopy(cv);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      toastError(err instanceof Error ? err.message : 'تعذرت مشاركة ملف السيرة الذاتية');
    }
  };

  const patchCv = async (id: string, body: Record<string, unknown>) => {
    try {
      await apiFetch(`/api/cvs/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
      await load();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذر تحديث السيرة الذاتية');
    }
  };

  const deleteCv = async (id: string) => {
    if (!(await confirm({ title: 'حذف السيرة الذاتية', message: 'حذف هذه النسخة من السيرة الذاتية؟ سيتم تعطيل رابطها نهائياً.', confirmText: 'حذف', danger: true }))) return;
    try {
      await apiFetch(`/api/cvs/${id}`, { method: 'DELETE' });
      toastSuccess('تم حذف النسخة');
      await load();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذر حذف السيرة الذاتية');
    }
  };

  const toggleViews = async (id: string) => {
    if (openViewsId === id) {
      setOpenViewsId(null);
      return;
    }
    setOpenViewsId(id);
    setViewsLoadingId(id);
    try {
      const res = await apiFetch<{ views: CvViewRecord[] }>(`/api/cvs/${id}/views`);
      setViewsByCv((prev) => ({ ...prev, [id]: res.views }));
    } catch {
      setViewsByCv((prev) => ({ ...prev, [id]: [] }));
    } finally {
      setViewsLoadingId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-xl sm:text-2xl font-bold">السيرة الذاتية (CV)</h2>
        <p className="text-xs sm:text-sm text-stone-500 dark:text-stone-400">
          ارفع ملف PDF (حتى 1.5MB) واحصل على رابط عشوائي قابل للإلغاء يُدرج تلقائياً في رسائلك.
        </p>
      </div>

      {/* Upload Box */}
      <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input
            placeholder="اسم النسخة (مثلاً: Full-Stack 2026)"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
          />
          <label className="touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium inline-flex items-center justify-center gap-2 cursor-pointer">
            <Upload className="w-4 h-4" />
            <span>{uploading ? 'جارٍ الرفع...' : 'اختيار ورفع ملف PDF'}</span>
            <input
              type="file"
              accept="application/pdf,.pdf"
              disabled={uploading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleUpload(f);
                e.target.value = '';
              }}
              className="hidden"
            />
          </label>
        </div>
        {error && <div className="text-xs text-red-600 dark:text-red-400">{error}</div>}
      </div>

      {/* CV List */}
      {loading ? (
        <div className="h-28 rounded-2xl bg-white dark:bg-stone-900 animate-pulse" />
      ) : cvs.length === 0 ? (
        <div className="p-8 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-center text-sm text-stone-500">
          لم ترفع أي سيرة ذاتية بعد.
        </div>
      ) : (
        <div className="space-y-3">
          {cvs.map((cv) => (
            <div
              key={cv.id}
              className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm">{cv.label}</span>
                      {cv.is_default === 1 && (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 font-medium">
                          الافتراضية
                        </span>
                      )}
                      {cv.is_revoked === 1 && (
                        <span className="text-[11px] px-2 py-0.5 rounded bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300">
                          الرابط ملغى
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-stone-500 mt-0.5">
                      {cv.filename} · {(cv.size_bytes / 1024).toFixed(0)} KB · {formatRiyadhDateTime(cv.created_at)}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-1.5 text-[11px]">
                      <span className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-medium inline-flex items-center gap-1">
                        <Eye className="w-3 h-3" />
                        <span>مشاهدات بشرية: {cv.human_views ?? 0}</span>
                      </span>
                      {(cv.bot_views ?? 0) > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-stone-100 dark:bg-stone-800 text-stone-500 dark:text-stone-400 inline-flex items-center gap-1">
                          <Bot className="w-3 h-3" />
                          <span>معاينات/بوتات: {cv.bot_views}</span>
                        </span>
                      )}
                      {cv.last_viewed_at && (
                        <span className="text-stone-500 dark:text-stone-400">
                          آخر فتح: {formatRiyadhDateTime(cv.last_viewed_at)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => deleteCv(cv.id)}
                  className="p-2 rounded-xl text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                  aria-label="حذف"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                {cv.is_default !== 1 && (
                  <button
                    type="button"
                    onClick={() => patchCv(cv.id, { is_default: true })}
                    className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <Star className="w-3.5 h-3.5" />
                    <span>تعيين كافتراضية</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={cv.is_revoked === 1}
                  onClick={() => handleCopy(cv)}
                  className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedId === cv.id ? 'تم النسخ ✓' : 'نسخ الرابط'}</span>
                </button>
                <button
                  type="button"
                  disabled={cv.is_revoked === 1}
                  onClick={() => handleShareFile(cv)}
                  className="touch-target px-3 rounded-xl bg-teal-50 dark:bg-teal-950 text-teal-800 dark:text-teal-300 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>مشاركة الملف</span>
                </button>
                {cv.is_revoked === 0 && (
                  <a
                    href={getSelfPreviewUrl(cv.share_token)}
                    target="_blank"
                    rel="noreferrer"
                    className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>معاينة</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setQrCv(cv)}
                  className="touch-target px-3 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300 text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>QR فوري</span>
                </button>
                <button
                  type="button"
                  onClick={() => toggleViews(cv.id)}
                  className={`touch-target px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 ${
                    openViewsId === cv.id
                      ? 'bg-emerald-700 text-white border-emerald-700'
                      : 'border-stone-200 dark:border-stone-800'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>مين فتح الرابط؟ ({cv.human_views ?? 0})</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (
                      !cv.is_revoked &&
                      !(await confirm({
                        title: 'إلغاء رابط السيرة الذاتية',
                        message: 'هل تريد تعطيل الرابط الحالي؟ لن يتمكن أي شخص أرسلته له من فتحه بعد الآن.',
                        confirmText: 'إلغاء الرابط',
                        danger: true,
                      }))
                    ) {
                      return;
                    }
                    await patchCv(cv.id, cv.is_revoked ? { regenerate_token: true } : { is_revoked: true });
                  }}
                  className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-800 text-xs font-medium inline-flex items-center gap-1.5"
                >
                  {cv.is_revoked ? <RefreshCw className="w-3.5 h-3.5" /> : <ShieldOff className="w-3.5 h-3.5" />}
                  <span>{cv.is_revoked ? 'توليد رابط جديد' : 'إلغاء الرابط'}</span>
                </button>
              </div>

              {openViewsId === cv.id && (
                <div className="mt-2 pt-3 border-t border-stone-100 dark:border-stone-800 space-y-2">
                  <div className="flex items-center justify-between text-xs text-stone-500">
                    <span className="font-semibold text-stone-700 dark:text-stone-200">سجل فتح الرابط (الأحدث أولاً)</span>
                    <span>الروابط المرسلة من صفحة الشركة تظهر باسم الشركة تلقائياً</span>
                  </div>
                  {viewsLoadingId === cv.id ? (
                    <p className="text-xs text-stone-400 py-2">جارٍ التحميل...</p>
                  ) : (viewsByCv[cv.id]?.length ?? 0) === 0 ? (
                    <p className="text-xs text-stone-400 py-2">لا توجد مشاهدات مسجلة بعد لهذا الرابط.</p>
                  ) : (
                    <div className="divide-y divide-stone-100 dark:divide-stone-800 max-h-60 overflow-y-auto">
                      {viewsByCv[cv.id]?.map((v) => (
                        <div key={v.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {v.company_id && onOpenCompany ? (
                              <button
                                type="button"
                                onClick={() => onOpenCompany(v.company_id!)}
                                className="font-medium truncate text-teal-700 dark:text-teal-400 hover:underline text-right"
                              >
                                {v.company_name || 'شركة'}
                              </button>
                            ) : (
                              <span className="font-medium truncate">
                                {v.company_name || 'رابط عام (غير مرتبط بشركة)'}
                              </span>
                            )}
                            {v.is_bot === 1 ? (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800 text-stone-500">
                                بوت / معاينة
                              </span>
                            ) : (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                                فتح بشري ✓
                              </span>
                            )}
                          </div>
                          <span className="text-stone-500 shrink-0">{formatRiyadhDateTime(v.viewed_at)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {qrCv && (
        <QrHandshakeModal
          onClose={() => setQrCv(null)}
          profile={profile}
          cv={qrCv}
        />
      )}
    </div>
  );
}
