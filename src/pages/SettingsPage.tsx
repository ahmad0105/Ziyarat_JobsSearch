import { useEffect, useState } from 'react';
import { Download, Save, Upload } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { apiFetchWithOfflineQueue, isQueuedResult } from '../lib/offlineQueue';
import type { FilterKeywordsConfig, UserProfile } from '../../shared/types';

interface SettingsResponse {
  profile: UserProfile;
  filter_keywords: FilterKeywordsConfig;
  api_usage: { day: string; sku: string; count: number }[];
}

export function SettingsPage() {
  const [profile, setProfile] = useState<UserProfile>({
    name: '',
    phone: '',
    email: '',
    github: '',
    linkedin: '',
    call_script: '',
  });
  const [keywordsText, setKeywordsText] = useState({ strong: '', weak: '', exclude: '' });
  const [usage, setUsage] = useState<{ day: string; sku: string; count: number }[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await apiFetch<SettingsResponse>('/api/settings');
        setProfile(res.profile);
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
          filter_keywords: {
            strong: splitList(keywordsText.strong),
            weak: splitList(keywordsText.weak),
            exclude: splitList(keywordsText.exclude),
          },
        }),
      });
      if (isQueuedResult(res)) {
        setMsg('تم حفظ العملية في طابور المزامنة — ستُرفع تلقائياً عند عودة الاتصال');
        setTimeout(() => setMsg(null), 4000);
      } else {
        setMsg('تم حفظ الإعدادات بنجاح ✓');
        setTimeout(() => setMsg(null), 2500);
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'فشل الحفظ');
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    const data = await apiFetch('/api/backup/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ziyarat-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportBackup = async (file: File) => {
    if (!confirm('استعادة النسخة الاحتياطية؟ سيتم دمج/تحديث السجلات من الملف.')) return;
    try {
      const json = JSON.parse(await file.text());
      const res = await apiFetch<{ restored: Record<string, number> }>('/api/backup/import', {
        method: 'POST',
        body: JSON.stringify(json),
      });
      setMsg(`تمت الاستعادة بنجاح: ${res.restored.companies} شركة، ${res.restored.contacts} جهة اتصال.`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'فشل استيراد النسخة الاحتياطية');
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
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300 text-sm">
          {msg}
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

      {/* Backup Export / Import */}
      <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-3">
        <h3 className="font-bold text-sm">النسخ الاحتياطي الكامل (Export / Import)</h3>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleExport}
            className="touch-target px-4 rounded-xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-sm font-medium inline-flex items-center gap-2"
          >
            <Download className="w-4 h-4" />
            <span>تصدير كامل البيانات (JSON)</span>
          </button>
          <label className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-800 text-sm font-medium inline-flex items-center gap-2 cursor-pointer">
            <Upload className="w-4 h-4" />
            <span>استيراد نسخة احتياطية</span>
            <input
              type="file"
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

      {/* API Quota Usage (Phase 3 ready) */}
      <section className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-2">
        <h3 className="font-bold text-sm">استهلاك حصص Google Places API (توقيت US Pacific)</h3>
        <p className="text-xs text-stone-500">
          الحدود المحمية: Text Search 30/يوم · Place Details 30/يوم و900/شهر.
        </p>
        {usage.length === 0 ? (
          <p className="text-xs text-stone-400 py-2">لا يوجد استهلاك مسجل بعد (0 مكالمة API).</p>
        ) : (
          <div className="divide-y divide-stone-100 dark:divide-stone-800 text-xs">
            {usage.map((u) => (
              <div key={`${u.day}-${u.sku}`} className="py-1.5 flex justify-between">
                <span>{u.day} · {u.sku}</span>
                <span className="font-bold">{u.count}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
