import { useEffect, useState } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useToast } from '../components/ToastConfirm';
import { apiFetchWithOfflineQueue, isQueuedResult } from '../lib/offlineQueue';
import { renderTemplate } from '../../shared/utils';
import type { MessageTemplate, TemplateStage } from '../../shared/types';

const TEMPLATE_VARS = [
  { key: '{contact_name}', label: 'اسم الشخص' },
  { key: '{company_name}', label: 'اسم الشركة' },
  { key: '{activity}', label: 'النشاط' },
  { key: '{my_name}', label: 'اسمي' },
  { key: '{cv_link}', label: 'رابط السيرة' },
  { key: '{github}', label: 'GitHub' },
  { key: '{linkedin}', label: 'LinkedIn' },
  { key: '{phone}', label: 'جوالي' },
  { key: '{tech_stack}', label: 'التقنيات' },
  { key: '{district}', label: 'الحي' },
  { key: '{hub_building}', label: 'البرج' },
  { key: '{referred_by}', label: 'الترشيح' },
];

const STAGE_LABELS: Record<TemplateStage, string> = {
  first_contact: 'تواصل أولي',
  after_call: 'بعد المكالمة',
  after_visit: 'بعد الزيارة',
  follow_up: 'متابعة',
  interview_confirm: 'تأكيد مقابلة',
  after_interview: 'شكر بعد المقابلة',
  tech_test_submit: 'تسليم اختبار تقني',
};

export function TemplatesPage() {
  const { confirm, toastSuccess, toastError } = useToast();
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Partial<MessageTemplate> | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ templates: MessageTemplate[] }>('/api/templates');
      setTemplates(res.templates);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل القوالب');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleSave = async () => {
    if (!editing?.title?.trim() || !editing?.body?.trim()) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = editing.id
        ? await apiFetchWithOfflineQueue(`/api/templates/${editing.id}`, {
            method: 'PUT',
            offlineLabel: 'تحديث قالب رسالة',
            body: JSON.stringify(editing),
          })
        : await apiFetchWithOfflineQueue('/api/templates', {
            method: 'POST',
            offlineLabel: 'إنشاء قالب رسالة',
            body: JSON.stringify(editing),
          });
      setEditing(null);
      if (isQueuedResult(res)) {
        setNotice('تم حفظ العملية في طابور المزامنة — ستُرفع تلقائياً عند عودة الاتصال');
        setTimeout(() => setNotice(null), 4000);
      } else {
        await load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ القالب');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!(await confirm({ title: 'حذف القالب', message: 'هل تريد حذف هذا القالب؟', confirmText: 'حذف', danger: true }))) return;
    try {
      await apiFetch(`/api/templates/${id}`, { method: 'DELETE' });
      toastSuccess('تم حذف القالب');
      await load();
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذر حذف القالب');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold">قوالب الرسائل</h2>
          <p className="text-xs sm:text-sm text-stone-500 dark:text-stone-400">
            المتغيرات المتاحة:{' '}
            <code dir="ltr" className="text-[11px] bg-stone-100 dark:bg-stone-800 px-1.5 py-0.5 rounded">
              {'{contact_name} {company_name} {activity} {my_name} {cv_link} {github} {linkedin} {phone}'}
            </code>
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            setEditing({ stage: 'first_contact', lang: 'ar', activity: 'general', title: '', subject: '', body: '' })
          }
          className="touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium inline-flex items-center gap-1.5"
        >
          <Plus className="w-4 h-4" />
          <span>قالب جديد</span>
        </button>
      </div>

      {notice && (
        <div className="p-3 rounded-xl bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-900 text-teal-800 dark:text-teal-300 text-sm">
          {notice}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-sm">
          {error}
        </div>
      )}

      {editing && (
        <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border-2 border-teal-600 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              placeholder="عنوان القالب"
              value={editing.title ?? ''}
              onChange={(e) => setEditing({ ...editing, title: e.target.value })}
              className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
            <select
              value={editing.stage ?? 'first_contact'}
              onChange={(e) => setEditing({ ...editing, stage: e.target.value as TemplateStage })}
              className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              {Object.entries(STAGE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
            <select
              value={editing.lang ?? 'ar'}
              onChange={(e) => setEditing({ ...editing, lang: e.target.value as 'ar' | 'en' })}
              className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            >
              <option value="ar">عربي</option>
              <option value="en">English</option>
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              placeholder="النشاط (مثلاً: general أو SaaS أو ERP)"
              value={editing.activity ?? 'general'}
              onChange={(e) => setEditing({ ...editing, activity: e.target.value })}
              className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
            <input
              placeholder="موضوع الإيميل (اختياري)"
              value={editing.subject ?? ''}
              onChange={(e) => setEditing({ ...editing, subject: e.target.value })}
              className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] text-stone-500">اضغط لإدراج متغير مباشرة داخل الرسالة:</div>
            <div className="flex flex-wrap gap-1.5">
              {TEMPLATE_VARS.map((v) => (
                <button
                  key={v.key}
                  type="button"
                  onClick={() => setEditing({ ...editing, body: `${editing.body ?? ''}${editing.body && !editing.body.endsWith(' ') ? ' ' : ''}${v.key}` })}
                  className="px-2.5 py-1 rounded-lg bg-teal-50 dark:bg-teal-950/70 text-teal-800 dark:text-teal-300 border border-teal-200/70 dark:border-teal-800 text-[11px] font-medium hover:bg-teal-100"
                >
                  + {v.label} <code dir="ltr" className="opacity-70">{v.key}</code>
                </button>
              ))}
            </div>
          </div>
          <textarea
            rows={5}
            dir={editing.lang === 'en' ? 'ltr' : 'rtl'}
            placeholder="نص الرسالة..."
            value={editing.body ?? ''}
            onChange={(e) => setEditing({ ...editing, body: e.target.value })}
            className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
          />
          {editing.body?.trim() && (
            <div className="p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-dashed border-stone-300 dark:border-stone-700 space-y-1">
              <div className="text-[11px] font-bold text-stone-500">معاينة حيّة (بيانات تجريبية):</div>
              <pre
                dir={editing.lang === 'en' ? 'ltr' : 'rtl'}
                className="whitespace-pre-wrap font-sans text-xs text-stone-700 dark:text-stone-200"
              >
                {renderTemplate(editing.body, {
                  contact_name: editing.lang === 'en' ? 'Ahmed' : 'فريق التوظيف',
                  company_name: editing.lang === 'en' ? 'Tech Co' : 'شركة تقنية',
                  activity: editing.lang === 'en' ? 'Software Development' : 'تطوير البرمجيات',
                  my_name: editing.lang === 'en' ? 'Ahmad Alhashmi' : 'أحمد الهاشمي',
                  cv_link: `${window.location.origin}/cv/demo`,
                  github: 'https://github.com/username',
                  linkedin: 'https://linkedin.com/in/username',
                  phone: '+966500000000',
                  tech_stack: 'React, TypeScript, Node.js',
                  district: editing.lang === 'en' ? 'Al-Rawdah' : 'الروضة',
                  hub_building: editing.lang === 'en' ? 'Headquarters Business Park' : 'برج الهيدكوارترز',
                  referred_by: editing.lang === 'en' ? 'Eng. Khaled' : 'م. خالد',
                }).text}
              </pre>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-800 text-sm"
            >
              إلغاء
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium inline-flex items-center gap-1.5"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'جارٍ الحفظ...' : 'حفظ القالب'}</span>
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="h-32 rounded-2xl bg-white dark:bg-stone-900 animate-pulse" />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {templates.map((t) => (
            <div
              key={t.id}
              className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 flex flex-col justify-between gap-3"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-sm">{t.title}</span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] px-2 py-0.5 rounded bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300">
                      {STAGE_LABELS[t.stage]}
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded bg-stone-100 dark:bg-stone-800">
                      {t.lang === 'ar' ? 'عربي' : 'EN'}
                    </span>
                  </div>
                </div>
                <pre
                  dir={t.lang === 'en' ? 'ltr' : 'rtl'}
                  className="whitespace-pre-wrap font-sans text-xs text-stone-600 dark:text-stone-300 bg-stone-50 dark:bg-stone-950 p-3 rounded-xl"
                >
                  {t.body}
                </pre>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditing(t);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="touch-target px-3 py-2 rounded-xl border border-stone-200 dark:border-stone-800 text-xs font-medium"
                >
                  تعديل
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(t.id)}
                  className="p-2 rounded-xl text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                  aria-label="حذف"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
