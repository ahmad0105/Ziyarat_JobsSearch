import { useState } from 'react';
import { Trash2, X } from 'lucide-react';
import { useBodyScrollLock } from '../../lib/scrollLock';
import type { CallOutcome, CallRecord, Company, VisitOutcome, VisitRecord } from '../../../shared/types';
import { CALL_OUTCOME_LABELS, JEDDAH_DISTRICTS, VISIT_OUTCOME_LABELS } from '../../../shared/utils';

interface EditCompanyModalProps {
  company: Company;
  onClose: () => void;
  onSave: (patch: Partial<Company>) => Promise<boolean>;
  onDelete: () => Promise<void>;
}

export function EditCompanyModal({ company, onClose, onSave, onDelete }: EditCompanyModalProps) {
  useBodyScrollLock(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [form, setForm] = useState({
    name_ar: company.name_ar ?? '',
    name_en: company.name_en ?? '',
    category: company.category ?? '',
    specialty: company.specialty ?? '',
    cr_number: company.cr_number ?? '',
    district: company.district ?? '',
    website: company.website ?? '',
    floor_suite: company.floor_suite ?? '',
    work_hours: company.work_hours ?? '',
    linkedin_url: company.linkedin_url ?? '',
    whatsapp_url: company.whatsapp_url ?? '',
    careers_url: company.careers_url ?? '',
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name_ar.trim() && !form.name_en.trim()) return;
    setSaving(true);
    try {
      const nextDisplay = form.name_ar.trim() || form.name_en.trim();
      const ok = await onSave({
        name_ar: form.name_ar.trim() || null,
        name_en: form.name_en.trim() || null,
        name_display: nextDisplay,
        category: form.category.trim() || null,
        specialty: form.specialty.trim() || null,
        cr_number: form.cr_number.trim() || null,
        district: form.district.trim() || null,
        website: form.website.trim() || null,
        floor_suite: form.floor_suite.trim() || null,
        work_hours: form.work_hours.trim() || null,
        linkedin_url: form.linkedin_url.trim() || null,
        whatsapp_url: form.whatsapp_url.trim() || null,
        careers_url: form.careers_url.trim() || null,
      });
      if (ok) onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[115] bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <form
        role="dialog"
        aria-modal="true"
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto bg-white dark:bg-stone-900 rounded-t-3xl sm:rounded-2xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-4 shadow-2xl border-t sm:border border-stone-200 dark:border-stone-800"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-bold text-base">تعديل بيانات الشركة الأساسية</h3>
          <button type="button" onClick={onClose} aria-label="إغلاق" className="touch-target flex items-center justify-center rounded-xl hover:bg-stone-100 dark:hover:bg-stone-800">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-stone-500 mb-1">الاسم بالعربي</label>
            <input value={form.name_ar} onChange={(e) => setForm({ ...form, name_ar: e.target.value })} className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">الاسم بالإنجليزي</label>
            <input dir="ltr" value={form.name_en} onChange={(e) => setForm({ ...form, name_en: e.target.value })} className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">الفئة (Category)</label>
            <input dir="ltr" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">التخصص</label>
            <input value={form.specialty} onChange={(e) => setForm({ ...form, specialty: e.target.value })} className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">رقم السجل التجاري</label>
            <input dir="ltr" value={form.cr_number} onChange={(e) => setForm({ ...form, cr_number: e.target.value })} className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">الحي</label>
            <select value={form.district} onChange={(e) => setForm({ ...form, district: e.target.value })} className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm">
              <option value="">غير محدد</option>
              {JEDDAH_DISTRICTS.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">الطابق / رقم المكتب</label>
            <input value={form.floor_suite} onChange={(e) => setForm({ ...form, floor_suite: e.target.value })} placeholder="مثال: الدور 4 - مكتب 402" className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">ساعات الدوام</label>
            <input value={form.work_hours} onChange={(e) => setForm({ ...form, work_hours: e.target.value })} placeholder="مثال: أحد-خميس 9-5" className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs text-stone-500 mb-1">الموقع الإلكتروني</label>
            <input dir="ltr" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} placeholder="https://..." className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">صفحة LinkedIn</label>
            <input dir="ltr" value={form.linkedin_url} onChange={(e) => setForm({ ...form, linkedin_url: e.target.value })} placeholder="https://linkedin.com/company/..." className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-stone-500 mb-1">رابط واتساب الموقع</label>
              <input dir="ltr" value={form.whatsapp_url} onChange={(e) => setForm({ ...form, whatsapp_url: e.target.value })} placeholder="https://wa.me/..." className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
            </div>
            <div>
              <label className="block text-xs text-stone-500 mb-1">رابط صفحة الوظائف</label>
              <input dir="ltr" value={form.careers_url} onChange={(e) => setForm({ ...form, careers_url: e.target.value })} placeholder="https://.../careers" className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-700 text-sm">إلغاء</button>
          <button type="submit" disabled={saving || (!form.name_ar.trim() && !form.name_en.trim())} className="touch-target px-5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-sm font-bold disabled:opacity-50">
            {saving ? 'جارٍ الحفظ...' : 'حفظ التغييرات'}
          </button>
        </div>

        <div className="pt-3 border-t border-red-200/70 dark:border-red-900/50 flex items-center justify-between gap-2">
          <span className="text-[11px] text-stone-500">حذف الشركة وكل سجلاتها نهائياً</span>
          <button
            type="button"
            disabled={deleting}
            onClick={async () => {
              setDeleting(true);
              try {
                await onDelete();
              } finally {
                setDeleting(false);
              }
            }}
            className="touch-target px-3.5 rounded-xl bg-red-50 dark:bg-red-950/60 hover:bg-red-100 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900 text-xs font-bold inline-flex items-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{deleting ? 'جارٍ الحذف...' : 'حذف الشركة'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}

interface EditCallModalProps {
  call: CallRecord;
  onClose: () => void;
  onSave: (patch: { outcome: CallOutcome; contact_person: string; contact_role: string; whatsapp_consent: boolean; notes: string }) => Promise<void>;
}

export function EditCallModal({ call, onClose, onSave }: EditCallModalProps) {
  useBodyScrollLock(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    outcome: call.outcome as CallOutcome,
    contact_person: call.contact_person ?? '',
    contact_role: call.contact_role ?? '',
    whatsapp_consent: call.whatsapp_consent === 1,
    notes: call.notes ?? '',
  });

  return (
    <div className="fixed inset-0 z-[115] bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md bg-white dark:bg-stone-900 rounded-t-3xl sm:rounded-2xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-3 shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-base">تعديل المكالمة</h3>
          <button type="button" onClick={onClose} aria-label="إغلاق" className="touch-target flex items-center justify-center rounded-xl"><X className="w-5 h-5" /></button>
        </div>
        <select value={form.outcome} onChange={(e) => setForm({ ...form, outcome: e.target.value as CallOutcome })} className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm">
          {Object.entries(CALL_OUTCOME_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <div className="grid grid-cols-2 gap-2">
          <input value={form.contact_person} onChange={(e) => setForm({ ...form, contact_person: e.target.value })} placeholder="المتحدث" className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
          <input value={form.contact_role} onChange={(e) => setForm({ ...form, contact_role: e.target.value })} placeholder="المنصب" className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
        </div>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={form.whatsapp_consent} onChange={(e) => setForm({ ...form, whatsapp_consent: e.target.checked })} className="w-4 h-4 rounded" />
          <span>موافقة واتساب</span>
        </label>
        <textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="ملاحظات المكالمة" className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-700 text-sm">إلغاء</button>
          <button type="button" disabled={saving} onClick={async () => { setSaving(true); try { await onSave(form); onClose(); } finally { setSaving(false); } }} className="touch-target px-5 rounded-xl bg-teal-700 text-white text-sm font-bold disabled:opacity-50">
            {saving ? 'جارٍ الحفظ...' : 'حفظ'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface EditVisitModalProps {
  visit: VisitRecord;
  onClose: () => void;
  onSave: (patch: { outcome: VisitOutcome; met_person: string; met_role: string; tech_stack: string; cv_handed: boolean; follow_up_date: string; notes: string }) => Promise<void>;
}

export function EditVisitModal({ visit, onClose, onSave }: EditVisitModalProps) {
  useBodyScrollLock(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    outcome: visit.outcome as VisitOutcome,
    met_person: visit.met_person ?? '',
    met_role: visit.met_role ?? '',
    tech_stack: visit.tech_stack ?? '',
    cv_handed: visit.cv_handed === 1,
    follow_up_date: visit.follow_up_date ?? '',
    notes: visit.notes ?? '',
  });

  return (
    <div className="fixed inset-0 z-[115] bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md max-h-[92vh] overflow-y-auto bg-white dark:bg-stone-900 rounded-t-3xl sm:rounded-2xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-3 shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-base">تعديل الزيارة</h3>
          <button type="button" onClick={onClose} aria-label="إغلاق" className="touch-target flex items-center justify-center rounded-xl"><X className="w-5 h-5" /></button>
        </div>
        <select value={form.outcome} onChange={(e) => setForm({ ...form, outcome: e.target.value as VisitOutcome })} className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm">
          {Object.entries(VISIT_OUTCOME_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <div className="grid grid-cols-2 gap-2">
          <input value={form.met_person} onChange={(e) => setForm({ ...form, met_person: e.target.value })} placeholder="قابلت" className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
          <input value={form.met_role} onChange={(e) => setForm({ ...form, met_role: e.target.value })} placeholder="المنصب" className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
        </div>
        <input value={form.tech_stack} onChange={(e) => setForm({ ...form, tech_stack: e.target.value })} placeholder="التقنيات" className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
        <div className="grid grid-cols-2 gap-2 items-center">
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={form.cv_handed} onChange={(e) => setForm({ ...form, cv_handed: e.target.checked })} className="w-4 h-4 rounded" />
            <span>تسليم السيرة</span>
          </label>
          <input type="date" value={form.follow_up_date} onChange={(e) => setForm({ ...form, follow_up_date: e.target.value })} className="h-10 px-2.5 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs" />
        </div>
        <textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="ملاحظات الزيارة" className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm" />
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-700 text-sm">إلغاء</button>
          <button type="button" disabled={saving} onClick={async () => { setSaving(true); try { await onSave(form); onClose(); } finally { setSaving(false); } }} className="touch-target px-5 rounded-xl bg-teal-700 text-white text-sm font-bold disabled:opacity-50">
            {saving ? 'جارٍ الحفظ...' : 'حفظ'}
          </button>
        </div>
      </div>
    </div>
  );
}
