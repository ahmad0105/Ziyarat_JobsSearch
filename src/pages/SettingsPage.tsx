import { useEffect, useState } from 'react';
import { Copy, Download, Save, Target, Upload } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useToast } from '../components/ToastConfirm';
import { apiFetchWithOfflineQueue, isQueuedResult } from '../lib/offlineQueue';
import type { DailyTargets, FilterKeywordsConfig, UserProfile } from '../../shared/types';
import { getRiyadhTodayDateStr } from '../../shared/utils';

interface SettingsResponse {
  profile: UserProfile;
  filter_keywords: FilterKeywordsConfig;
  daily_targets?: DailyTargets;
  api_usage: { day: string; sku: string; count: number }[];
}

const LAST_BACKUP_KEY = 'ziyarat_last_backup_at';

export function SettingsPage() {
  const { confirm, toastSuccess, toastError } = useToast();
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(() => {
    try {
      return localStorage.getItem(LAST_BACKUP_KEY);
    } catch {
      return null;
    }
  });
  const [profile, setProfile] = useState<UserProfile>({
    name: '',
    phone: '',
    email: '',
    github: '',
    linkedin: '',
    call_script: '',
  });
  const [dailyTargets, setDailyTargets] = useState<DailyTargets>({ calls: 10, visits: 3, followups: 5 });
  const [keywordsText, setKeywordsText] = useState({ strong: '', weak: '', exclude: '' });
  const [usage, setUsage] = useState<{ day: string; sku: string; count: number }[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [msg, setMsg] = useState<{ text: string; kind: 'success' | 'error' } | null>(null);

  useEffect(() => {
    if (!restoring) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [restoring]);

  useEffect(() => {
    (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await apiFetch<SettingsResponse>('/api/settings');
        setProfile(res.profile);
        if (res.daily_targets) setDailyTargets(res.daily_targets);
        setKeywordsText({
          strong: res.filter_keywords.strong.join(', '),
          weak: res.filter_keywords.weak.join(', '),
          exclude: res.filter_keywords.exclude.join(', '),
        });
        setUsage(res.api_usage);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'تعذر تحميل الإعدادات');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const splitList = (s: string) => s.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean);
      const res = await apiFetchWithOfflineQueue('/api/settings', {
        method: 'PUT',
        offlineLabel: 'حفظ الإعدادات',
        body: JSON.stringify({
          profile,
          daily_targets: dailyTargets,
          filter_keywords: {
            strong: splitList(keywordsText.strong),
            weak: splitList(keywordsText.weak),
            exclude: splitList(keywordsText.exclude),
          },
        }),
      });
      if (isQueuedResult(res)) {
        setMsg({ text: 'تم حفظ العملية في طابور المزامنة — ستُرفع تلقائياً عند عودة الاتصال', kind: 'success' });
        setTimeout(() => setMsg(null), 4000);
      } else {
        setMsg({ text: 'تم حفظ الإعدادات بنجاح ✓', kind: 'success' });
        setTimeout(() => setMsg(null), 2500);
      }
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : 'فشل الحفظ', kind: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async (includePhotos = true) => {
    try {
      const data = await apiFetch(`/api/backup/export${includePhotos ? '' : '?include_photos=0'}`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ziyarat-backup${includePhotos ? '' : '-lite'}-${getRiyadhTodayDateStr()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      const nowIso = new Date().toISOString();
      try {
        localStorage.setItem(LAST_BACKUP_KEY, nowIso);
      } catch {
        // ignore storage errors
      }
      setLastBackupAt(nowIso);
      toastSuccess(includePhotos ? 'تم تنزيل النسخة الاحتياطية الكاملة ✓' : 'تم تنزيل النسخة الاحتياطية الخفيفة ✓');
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'فشل تصدير النسخة الاحتياطية');
    }
  };

  const backupDaysAgo = lastBackupAt
    ? Math.floor((Date.now() - new Date(lastBackupAt).getTime()) / (1000 * 60 * 60 * 24))
    : null;
  const backupNeedsReminder = backupDaysAgo === null || backupDaysAgo >= 7;

  const bookmarkletCode = `javascript:(()=>{const t=[document.title,window.getSelection().toString(),location.href].filter(Boolean).join('\\n');window.open('${window.location.origin}/?quickAdd='+encodeURIComponent(t),'_blank');})();`;

  const handleImportBackup = async (file: File) => {
    if (
      !(await confirm({
        title: 'استعادة نسخة احتياطية',
        message: 'استعادة النسخة الاحتياطية؟ سيتم دمج/تحديث السجلات من الملف.',
        confirmText: 'استعادة',
      }))
    ) {
      return;
    }
    setRestoring(true);
    try {
      const json = JSON.parse(await file.text()) as { data?: Record<string, Record<string, unknown>[]> };
      const data = json?.data;
      if (!data) throw new Error('ملف النسخة الاحتياطية غير صالح');

      // Chunk restore in FK-safe order (<=25 rows/request so Workers never hits the 50-subrequest limit)
      const order = [
        'companies',
        'company_contacts',
        'calls',
        'visits',
        'interviews',
        'templates',
        'messages',
        'cv_views',
        'settings',
        'api_usage',
      ] as const;
      const totals: Record<string, number> = {};
      const CHUNK = 25;
      for (const table of order) {
        const rows = Array.isArray(data[table]) ? data[table] : [];
        if (rows.length === 0) continue;
        for (let i = 0; i < rows.length; i += CHUNK) {
          const slice = rows.slice(i, i + CHUNK);
          setMsg({
            text: `جارٍ استعادة ${table}: ${Math.min(i + slice.length, rows.length)} / ${rows.length}...`,
            kind: 'success',
          });
          await apiFetch('/api/backup/import', {
            method: 'POST',
            body: JSON.stringify({ data: { [table]: slice } }),
          });
        }
        totals[table] = rows.length;
      }
      const doneMsg = `تمت الاستعادة بنجاح: ${totals.companies ?? 0} شركة، ${totals.company_contacts ?? 0} جهة اتصال، ${totals.visits ?? 0} زيارة، ${totals.interviews ?? 0} مقابلة.`;
      setMsg({ text: doneMsg, kind: 'success' });
      toastSuccess(`تمت الاستعادة: ${totals.companies ?? 0} شركة`);
    } catch (err) {
      const errText = err instanceof Error ? err.message : 'فشل استيراد النسخة الاحتياطية';
      setMsg({ text: errText, kind: 'error' });
      toastError(errText);
    } finally {
      setRestoring(false);
    }
  };

  if (loading) return <div className="h-48 rounded-2xl bg-white dark:bg-stone-900 animate-pulse" />;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold">الإعدادات</h2>
          <p className="text-xs sm:text-sm text-stone-500">بياناتك الشخصية، نص المكالمة، كلمات التصنيف، والنسخ الاحتياطي</p>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium inline-flex items-center gap-1.5"
        >
          <Save className="w-4 h-4" />
          <span>{saving ? 'جارٍ الحفظ...' : 'حفظ'}</span>
        </button>
      </div>

      {loadError && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-sm">
          {loadError}
        </div>
      )}

      {msg && (
        <div
          className={`p-3 rounded-xl border text-sm ${
            msg.kind === 'error'
              ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
              : 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* Personal Info */}
      <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
        <h3 className="font-bold text-sm">معلوماتي (تُستخدم تلقائياً في القوالب والمكالمات)</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-stone-500 mb-1">الاسم ({'{my_name}'})</label>
            <input
              value={profile.name}
              onChange={(e) => setProfile({ ...profile, name: e.target.value })}
              placeholder="مثال: أحمد الهاشمي"
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">رقم الجوال</label>
            <input
              dir="ltr"
              value={profile.phone}
              onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
              placeholder="+9665XXXXXXXX"
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">البريد الإلكتروني</label>
            <input
              dir="ltr"
              type="email"
              value={profile.email}
              onChange={(e) => setProfile({ ...profile, email: e.target.value })}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">GitHub</label>
            <input
              dir="ltr"
              value={profile.github}
              onChange={(e) => setProfile({ ...profile, github: e.target.value })}
              placeholder="https://github.com/..."
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs text-stone-500 mb-1">LinkedIn</label>
            <input
              dir="ltr"
              value={profile.linkedin}
              onChange={(e) => setProfile({ ...profile, linkedin: e.target.value })}
              placeholder="https://linkedin.com/in/..."
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
          </div>
        </div>
        <div>
          <label className="block text-xs text-stone-500 mb-1">نص المكالمة الافتراضي (يظهر أثناء المكالمة)</label>
          <textarea
            rows={4}
            value={profile.call_script}
            onChange={(e) => setProfile({ ...profile, call_script: e.target.value })}
            className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm leading-relaxed"
          />
        </div>
      </section>

      {/* Editable Filter Keywords */}
      <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
        <h3 className="font-bold text-sm">كلمات التصنيف (قابلة للتعديل، مفصولة بفاصلة)</h3>
        <div>
          <label className="block text-xs text-emerald-700 dark:text-emerald-400 mb-1">كلمات الفئة A (تطوير برمجيات)</label>
          <textarea
            rows={2}
            value={keywordsText.strong}
            onChange={(e) => setKeywordsText({ ...keywordsText, strong: e.target.value })}
            className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs"
          />
        </div>
        <div>
          <label className="block text-xs text-amber-700 dark:text-amber-400 mb-1">كلمات الفئة B (تحتاج تأكيد)</label>
          <textarea
            rows={2}
            value={keywordsText.weak}
            onChange={(e) => setKeywordsText({ ...keywordsText, weak: e.target.value })}
            className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs"
          />
        </div>
        <div>
          <label className="block text-xs text-red-700 dark:text-red-400 mb-1">كلمات الاستبعاد</label>
          <textarea
            rows={2}
            value={keywordsText.exclude}
            onChange={(e) => setKeywordsText({ ...keywordsText, exclude: e.target.value })}
            className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs"
          />
        </div>
      </section>

      {/* Daily Targets */}
      <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
        <h3 className="font-bold text-sm flex items-center gap-2">
          <Target className="w-4 h-4 text-teal-700 dark:text-teal-400" />
          <span>الأهداف اليومية (تظهر في شاشة «اليوم»)</span>
        </h3>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="block text-xs text-stone-500 mb-1">مكالمات / يوم</label>
            <input
              type="number"
              min={1}
              max={100}
              value={dailyTargets.calls}
              onChange={(e) => setDailyTargets({ ...dailyTargets, calls: Math.max(1, Number(e.target.value) || 1) })}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">زيارات / يوم</label>
            <input
              type="number"
              min={1}
              max={50}
              value={dailyTargets.visits}
              onChange={(e) => setDailyTargets({ ...dailyTargets, visits: Math.max(1, Number(e.target.value) || 1) })}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">رسائل متابعة / يوم</label>
            <input
              type="number"
              min={1}
              max={100}
              value={dailyTargets.followups}
              onChange={(e) => setDailyTargets({ ...dailyTargets, followups: Math.max(1, Number(e.target.value) || 1) })}
              className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
          </div>
        </div>
      </section>

      {/* Quick Capture: Desktop Bookmarklet & Mobile Share */}
      <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-2.5">
        <h3 className="font-bold text-sm">الالتقاط السريع أثناء التصفح (بدون Scraping)</h3>
        <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
          • <strong>Android (PWA):</strong> بعد تثبيت «زيارات» سيظهر مباشرة في قائمة «مشاركة» لأي رابط أو موقع من خرائط Google أو LinkedIn.
          <br />
          • <strong>iPhone (Apple Shortcut):</strong> أنشئ اختصاراً يقبل Share Sheet ثم «Open URL»: <code dir="ltr" className="px-1 rounded bg-stone-100 dark:bg-stone-800">{window.location.origin}/?quickAdd=[Shortcut Input]</code>
          <br />
          • <strong>الكمبيوتر (Bookmarklet):</strong> انسخ الكود أدناه وأضفه كـ Bookmark جديد في المتصفح لإرسال أي صفحة شركة بضغطة واحدة:
        </p>
        <div className="flex items-center gap-2">
          <input
            readOnly
            dir="ltr"
            value={bookmarkletCode}
            className="flex-1 h-10 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-[11px] font-mono"
          />
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(bookmarkletCode);
                setMsg({ text: 'تم نسخ كود الـ Bookmarklet ✓', kind: 'success' });
                setTimeout(() => setMsg(null), 2500);
              } catch {
                toastError('تعذر النسخ التلقائي — انسخ الكود يدوياً من المربع.');
              }
            }}
            className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium inline-flex items-center gap-1"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>نسخ</span>
          </button>
        </div>
      </section>

      {/* Backup Export / Import */}
      <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-sm">النسخ الاحتياطي الكامل (Export / Import)</h3>
          <span
            className={`text-[11px] px-2.5 py-0.5 rounded-full font-medium ${
              backupNeedsReminder
                ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300'
                : 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
            }`}
          >
            {backupDaysAgo === null
              ? 'لم يتم تنزيل نسخة احتياطية بعد'
              : backupDaysAgo === 0
              ? 'آخر نسخة: اليوم ✓'
              : backupDaysAgo === 1
              ? 'آخر نسخة: أمس'
              : `آخر نسخة: منذ ${backupDaysAgo} أيام`}
          </span>
        </div>
        {backupNeedsReminder && (
          <p className="text-xs px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-amber-800 dark:text-amber-300">
            تذكير أسبوعي: يُنصح بتنزيل نسخة احتياطية خفيفة (JSON) مرة كل أسبوع لحماية سجل الزيارات والمقابلات.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={restoring}
            onClick={() => handleExport(true)}
            className="touch-target px-4 rounded-xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>تصدير كامل (مع الصور)</span>
          </button>
          <button
            type="button"
            disabled={restoring}
            onClick={() => handleExport(false)}
            className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-700 text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>تصدير خفيف (بدون صور)</span>
          </button>
          <label className={`touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-800 text-sm font-medium inline-flex items-center gap-2 ${restoring ? 'opacity-50 pointer-events-none' : 'cursor-pointer'}`}>
            <Upload className="w-4 h-4" />
            <span>{restoring ? 'جارٍ الاستعادة...' : 'استيراد نسخة احتياطية'}</span>
            <input
              type="file"
              disabled={restoring}
              accept="application/json,.json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleImportBackup(f);
                e.target.value = '';
              }}
              className="hidden"
            />
          </label>
        </div>
      </section>

      {/* API Quota Usage */}
      <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-2">
        <h3 className="font-bold text-sm">استهلاك حصص الـ API اليومية (توقيت US Pacific)</h3>
        <p className="text-xs text-stone-500">
          الحدود المحمية: Gemini قراءة الكروت 25/يوم · Text Search 30/يوم · Place Details 30/يوم و900/شهر.
        </p>
        {usage.length === 0 ? (
          <p className="text-xs text-stone-400 py-2">لا يوجد استهلاك مسجل بعد (0 مكالمة API).</p>
        ) : (
          <div className="divide-y divide-stone-100 dark:divide-stone-800 text-xs">
            {usage.map((u) => {
              const skuMeta: Record<string, { label: string; limit: number }> = {
                gemini_card_scan: { label: 'Gemini قراءة الكروت', limit: 25 },
                places_text_search: { label: 'Google Text Search', limit: 30 },
                places_details: { label: 'Google Place Details', limit: 30 },
              };
              const meta = skuMeta[u.sku];
              return (
                <div key={`${u.day}-${u.sku}`} className="py-1.5 flex justify-between items-center gap-2">
                  <span>{u.day} · {meta ? meta.label : u.sku}</span>
                  <span className="font-bold" dir="ltr">
                    {meta ? `${u.count} / ${meta.limit}` : u.count}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
