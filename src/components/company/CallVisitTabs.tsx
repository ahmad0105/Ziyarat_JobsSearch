import { Calendar, Camera, Phone } from 'lucide-react';
import { downloadIcsEvent } from '../../lib/ics';
import { addSaudiBusinessDaysIso } from '../../../shared/saudiCalendar';
import type { CallOutcome, Company, CompanyContact, VisitOutcome } from '../../../shared/types';
import { CALL_OUTCOME_LABELS, COMMON_TECH_STACKS, VISIT_OUTCOME_LABELS, getRiyadhTodayDateStr } from '../../../shared/utils';
import type { CallFormState, VisitFormState } from './types';
import { CardScannerPanel } from './CardScannerPanel';
import type { CardApplyPayload } from '../../lib/cardParser';

interface CallTabProps {
  company: Company;
  phones: CompanyContact[];
  callScriptText: string;
  callForm: CallFormState;
  setCallForm: React.Dispatch<React.SetStateAction<CallFormState>>;
  actionBusy: boolean;
  onLogCall: () => void;
}

export function CallTab({
  company,
  phones,
  callScriptText,
  callForm,
  setCallForm,
  actionBusy,
  onLogCall,
}: CallTabProps) {
  return (
    <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-4">
      <div className="p-3.5 rounded-xl bg-teal-50/70 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-900 space-y-1.5">
        <div className="text-xs font-bold text-teal-800 dark:text-teal-300">نص المكالمة (Call Script)</div>
        <p className="text-sm whitespace-pre-wrap leading-relaxed">{callScriptText}</p>
      </div>

      {phones.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {phones.map((p) => (
            <a
              key={p.id}
              href={`tel:${p.value}`}
              onClick={() => setCallForm((f) => ({ ...f, contact_id: p.id }))}
              className="touch-target px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-medium inline-flex items-center gap-2"
            >
              <Phone className="w-4 h-4" />
              <span dir="ltr">{p.value}</span>
            </a>
          ))}
        </div>
      )}

      <div className="space-y-3">
        <div>
          <label className="block text-xs text-stone-500 mb-1.5">نتيجة المكالمة *</label>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {(Object.entries(CALL_OUTCOME_LABELS) as [CallOutcome, string][]).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setCallForm({ ...callForm, outcome: k })}
                className={`touch-target px-3 rounded-xl text-xs font-medium border transition-colors ${
                  callForm.outcome === k
                    ? 'bg-teal-700 text-white border-teal-700'
                    : 'bg-stone-50 dark:bg-stone-950 border-stone-200 dark:border-stone-800'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input
            placeholder="اسم الشخص الذي تحدثت معه"
            value={callForm.contact_person}
            onChange={(e) => setCallForm({ ...callForm, contact_person: e.target.value })}
            className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
          />
          <input
            placeholder="منصبه (مثلاً: موارد بشرية / مدير تقني)"
            value={callForm.contact_role}
            onChange={(e) => setCallForm({ ...callForm, contact_role: e.target.value })}
            className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
          />
        </div>

        <div>
          <label className="block text-xs text-stone-500 mb-1">موعد زيارة أو متابعة (اختياري)</label>
          <div className="flex gap-2">
            <input
              type="datetime-local"
              value={callForm.appointment_at}
              onChange={(e) => setCallForm({ ...callForm, appointment_at: e.target.value })}
              className="flex-1 h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
            />
            {callForm.appointment_at && (
              <button
                type="button"
                onClick={() =>
                  downloadIcsEvent({
                    title: `موعد: ${company.name_display}`,
                    location: company.address || company.district || 'جدة',
                    description: callForm.notes,
                    startIso: new Date(`${callForm.appointment_at}:00+03:00`).toISOString(),
                    durationMinutes: 45,
                  })
                }
                className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-700 text-xs inline-flex items-center gap-1"
              >
                <Calendar className="w-4 h-4 text-teal-700" />
                <span>تقويم</span>
              </button>
            )}
          </div>
        </div>

        <label className="flex items-center gap-2.5 text-sm py-1">
          <input
            type="checkbox"
            checked={callForm.whatsapp_consent}
            onChange={(e) => setCallForm({ ...callForm, whatsapp_consent: e.target.checked })}
            className="w-5 h-5 rounded"
          />
          <span>وافق على استلام السيرة الذاتية عبر واتساب (يُسجّل مع التاريخ)</span>
        </label>

        <textarea
          rows={3}
          placeholder="ملاحظات المكالمة..."
          value={callForm.notes}
          onChange={(e) => setCallForm({ ...callForm, notes: e.target.value })}
          className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
        />

        <button
          type="button"
          disabled={actionBusy}
          onClick={onLogCall}
          className="w-full touch-target rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-medium text-sm"
        >
          {actionBusy ? 'جارٍ الحفظ...' : 'حفظ المكالمة'}
        </button>
      </div>
    </div>
  );
}

interface VisitTabProps {
  visitForm: VisitFormState;
  setVisitForm: React.Dispatch<React.SetStateAction<VisitFormState>>;
  existingContacts: CompanyContact[];
  actionBusy: boolean;
  photoBusy?: boolean;
  onPhotoUpload: (file: File) => void;
  onPreviewPhoto?: (src: string) => void;
  onApplyCardScan: (payload: CardApplyPayload) => Promise<void>;
  onLogVisit: () => void;
}

export function VisitTab({
  visitForm,
  setVisitForm,
  existingContacts,
  actionBusy,
  photoBusy = false,
  onPhotoUpload,
  onPreviewPhoto,
  onApplyCardScan,
  onLogVisit,
}: VisitTabProps) {
  return (
    <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-4">
      <div>
        <label className="block text-xs text-stone-500 mb-1.5">نتيجة الزيارة *</label>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {(Object.entries(VISIT_OUTCOME_LABELS) as [VisitOutcome, string][]).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setVisitForm({ ...visitForm, outcome: k })}
              className={`touch-target px-3 rounded-xl text-xs font-medium border transition-colors ${
                visitForm.outcome === k
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-stone-50 dark:bg-stone-950 border-stone-200 dark:border-stone-800'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <input
          placeholder="من قابلت؟"
          value={visitForm.met_person}
          onChange={(e) => setVisitForm({ ...visitForm, met_person: e.target.value })}
          className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
        />
        <input
          placeholder="منصبه (HR / CTO / استقبال)"
          value={visitForm.met_role}
          onChange={(e) => setVisitForm({ ...visitForm, met_role: e.target.value })}
          className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
        />
        <input
          placeholder="التقنيات المستخدمة (Tech Stack)"
          value={visitForm.tech_stack}
          onChange={(e) => setVisitForm({ ...visitForm, tech_stack: e.target.value })}
          className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
        />
      </div>

      <div className="flex flex-wrap gap-1.5">
        {COMMON_TECH_STACKS.slice(0, 12).map((tech) => {
          const active = visitForm.tech_stack.toLowerCase().includes(tech.toLowerCase());
          return (
            <button
              key={tech}
              type="button"
              onClick={() => {
                const list = visitForm.tech_stack
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean);
                const next = active
                  ? list.filter((s) => s.toLowerCase() !== tech.toLowerCase())
                  : [...list, tech];
                setVisitForm({ ...visitForm, tech_stack: next.join(', ') });
              }}
              className={`px-2.5 py-1 rounded-lg text-[11px] border ${
                active
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-stone-50 dark:bg-stone-950 border-stone-200 dark:border-stone-800 text-stone-600 dark:text-stone-300'
              }`}
            >
              + {tech}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
        <label className="flex items-center gap-2.5 text-sm py-2">
          <input
            type="checkbox"
            checked={visitForm.cv_handed}
            onChange={(e) => setVisitForm({ ...visitForm, cv_handed: e.target.checked })}
            className="w-5 h-5 rounded"
          />
          <span>تم تسليم السيرة الذاتية ورقياً</span>
        </label>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs text-stone-500">تاريخ المتابعة القادمة</label>
            <div className="flex gap-1">
              {[
                { label: '+1 يوم عمل', days: 1 },
                { label: '+3 أيام عمل', days: 3 },
                { label: '+أسبوع', days: 5 },
                { label: '+أسبوعين', days: 10 },
              ].map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => {
                    const iso = addSaudiBusinessDaysIso(chip.days);
                    setVisitForm({ ...visitForm, follow_up_date: getRiyadhTodayDateStr(new Date(iso)) });
                  }}
                  className="px-2 py-1 rounded bg-stone-100 dark:bg-stone-800 text-[11px] hover:bg-teal-100 dark:hover:bg-teal-900"
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>
          <input
            type="date"
            value={visitForm.follow_up_date}
            onChange={(e) => setVisitForm({ ...visitForm, follow_up_date: e.target.value })}
            className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
          />
        </div>
      </div>

      <textarea
        rows={3}
        placeholder="ملاحظات الزيارة..."
        value={visitForm.notes}
        onChange={(e) => setVisitForm({ ...visitForm, notes: e.target.value })}
        className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
      />

      <div className="flex flex-wrap items-center gap-2">
        <label className="touch-target px-3.5 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-200 text-xs font-medium inline-flex items-center gap-2 cursor-pointer">
          <Camera className="w-4 h-4 text-teal-700 dark:text-teal-400" />
          <span>تصوير (كرت عمل / لوحة الباب)</span>
          <input
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onPhotoUpload(f);
              e.target.value = '';
            }}
            className="hidden"
          />
        </label>
        <label className="touch-target px-3.5 rounded-xl border border-stone-200 dark:border-stone-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer text-stone-600 dark:text-stone-300">
          <span>من المعرض (&lt; 200KB)</span>
          <input
            type="file"
            accept="image/*"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onPhotoUpload(f);
              e.target.value = '';
            }}
            className="hidden"
          />
        </label>
        {photoBusy && (
          <span className="text-xs text-teal-700 dark:text-teal-300 font-medium animate-pulse">
            جارٍ معالجة وضغط الصورة...
          </span>
        )}
        {visitForm.photo_data && !photoBusy && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onPreviewPhoto?.(visitForm.photo_data)}
              title="اضغط للتكبير"
              className="relative group"
            >
              <img
                src={visitForm.photo_data}
                alt="معاينة"
                className="h-14 w-14 rounded-lg object-cover border border-stone-200 dark:border-stone-700 cursor-zoom-in"
              />
            </button>
            <div className="flex flex-col items-start gap-0.5">
              <span className="text-[10px] text-stone-500">
                ~{Math.max(1, Math.round((visitForm.photo_data.length * 3) / 4 / 1024))} KB
              </span>
              <button
                type="button"
                onClick={() => setVisitForm({ ...visitForm, photo_data: '' })}
                className="text-xs text-red-600 font-medium"
              >
                إزالة
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Hybrid AI (Gemini Flash) + Offline Live Text / Google Lens Card & Doorplate Scanner */}
      <CardScannerPanel
        photoData={visitForm.photo_data}
        existingContacts={existingContacts}
        onApply={onApplyCardScan}
      />

      <button
        type="button"
        disabled={actionBusy}
        onClick={onLogVisit}
        className="w-full touch-target rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-medium text-sm"
      >
        {actionBusy ? 'جارٍ الحفظ...' : 'حفظ الزيارة'}
      </button>
    </div>
  );
}
