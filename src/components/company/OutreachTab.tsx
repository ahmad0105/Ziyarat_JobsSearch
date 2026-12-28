import { AlertTriangle, Mail, MessageCircle, Share2 } from 'lucide-react';
import { apiFetchWithOfflineQueue } from '../../lib/offlineQueue';
import { useToast } from '../ToastConfirm';
import { addSaudiBusinessDaysIso } from '../../../shared/saudiCalendar';
import type { Company, CompanyContact, CvVersion, MessageTemplate } from '../../../shared/types';
import { PHONE_TYPE_LABELS } from '../../../shared/utils';

const VAR_LABELS: Record<string, string> = {
  contact_name: 'اسم المستلم',
  company_name: 'اسم الشركة',
  activity: 'نشاط الشركة',
  my_name: 'اسمك (من الإعدادات)',
  cv_link: 'رابط السيرة الذاتية (من تبويب السيرة)',
  github: 'رابط GitHub',
  linkedin: 'رابط LinkedIn',
  phone: 'رقم جوالك',
  tech_stack: 'التقنيات',
  district: 'الحي',
  hub_building: 'البرج/المبنى',
  referred_by: 'المرشّح/الواسطة',
};

interface OutreachTabProps {
  companyId: string;
  company: Company;
  phones: CompanyContact[];
  emails: CompanyContact[];
  templates: MessageTemplate[];
  cvs: CvVersion[];
  outChannel: 'whatsapp' | 'email';
  setOutChannel: React.Dispatch<React.SetStateAction<'whatsapp' | 'email'>>;
  outContactId: string;
  setOutContactId: React.Dispatch<React.SetStateAction<string>>;
  outTemplateId: string;
  setOutTemplateId: React.Dispatch<React.SetStateAction<string>>;
  outCvId: string;
  setOutCvId: React.Dispatch<React.SetStateAction<string>>;
  outContactName: string;
  setOutContactName: React.Dispatch<React.SetStateAction<string>>;
  outActivity: string;
  setOutActivity: React.Dispatch<React.SetStateAction<string>>;
  outSubject: string;
  setOutSubject: React.Dispatch<React.SetStateAction<string>>;
  outBody: string;
  setOutBody: React.Dispatch<React.SetStateAction<string>>;
  outMissing: string[];
  selectedOutContact?: CompanyContact;
  actionBusy: boolean;
  onSend: () => void;
  onCopyAndLog: () => void;
  onShareCvFile: () => void;
  onToggleConsent: (contactId: string, nextValue: boolean) => void;
  showToast: (msg: string) => void;
  onReload: () => Promise<void>;
}

export function OutreachTab({
  companyId,
  company,
  phones,
  emails,
  templates,
  cvs,
  outChannel,
  setOutChannel,
  outContactId,
  setOutContactId,
  outTemplateId,
  setOutTemplateId,
  outCvId,
  setOutCvId,
  outContactName,
  setOutContactName,
  outActivity,
  setOutActivity,
  outSubject,
  setOutSubject,
  outBody,
  setOutBody,
  outMissing,
  selectedOutContact,
  actionBusy,
  onSend,
  onCopyAndLog,
  onShareCvFile,
  onToggleConsent,
  showToast,
  onReload,
}: OutreachTabProps) {
  const { toastError } = useToast();

  return (
    <div className="p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-4">
      {company.do_not_contact === 1 && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>تنبيه: هذه الشركة مُعلّمة بـ «عدم التواصل».</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => {
            setOutChannel('whatsapp');
            if (phones[0]) setOutContactId(phones[0].id);
          }}
          className={`touch-target rounded-xl text-sm font-medium inline-flex items-center justify-center gap-2 border ${
            outChannel === 'whatsapp'
              ? 'bg-emerald-700 text-white border-emerald-700'
              : 'border-stone-200 dark:border-stone-800'
          }`}
        >
          <MessageCircle className="w-4 h-4" />
          <span>واتساب (wa.me)</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setOutChannel('email');
            if (emails[0]) setOutContactId(emails[0].id);
          }}
          className={`touch-target rounded-xl text-sm font-medium inline-flex items-center justify-center gap-2 border ${
            outChannel === 'email'
              ? 'bg-teal-700 text-white border-teal-700'
              : 'border-stone-200 dark:border-stone-800'
          }`}
        >
          <Mail className="w-4 h-4" />
          <span>بريد إلكتروني (mailto)</span>
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className="block text-xs text-stone-500 mb-1">المستلم</label>
          <select
            value={outContactId}
            onChange={(e) => setOutContactId(e.target.value)}
            className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
          >
            <option value="">اختر جهة اتصال</option>
            {(outChannel === 'whatsapp' ? phones : emails).map((ct) => (
              <option key={ct.id} value={ct.id}>
                {ct.value} {ct.phone_type ? `(${PHONE_TYPE_LABELS[ct.phone_type].ar})` : ''}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs text-stone-500 mb-1">القالب</label>
          <select
            value={outTemplateId}
            onChange={(e) => setOutTemplateId(e.target.value)}
            className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
          >
            {templates.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-xs text-stone-500 mb-1">نسخة السيرة الذاتية</label>
          <select
            value={outCvId}
            onChange={(e) => setOutCvId(e.target.value)}
            className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
          >
            <option value="">بدون سيرة</option>
            {cvs.filter((x) => x.is_revoked === 0).map((cv) => (
              <option key={cv.id} value={cv.id}>{cv.label}{cv.is_default ? ' (افتراضية)' : ''}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <input
            placeholder="اسم المستلم {contact_name} (مثلاً: فريق التوظيف)"
            value={outContactName}
            onChange={(e) => setOutContactName(e.target.value)}
            className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
          />
          <div className="flex gap-1.5">
            {['فريق التوظيف', 'Hiring Team'].map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => setOutContactName(chip)}
                className="px-2 py-0.5 rounded-lg bg-stone-100 dark:bg-stone-800 text-[11px] hover:bg-teal-100 dark:hover:bg-teal-900"
              >
                {chip}
              </button>
            ))}
          </div>
        </div>
        <input
          placeholder="النشاط {activity}"
          value={outActivity}
          onChange={(e) => setOutActivity(e.target.value)}
          className="h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
        />
      </div>

      {outChannel === 'whatsapp' && selectedOutContact && selectedOutContact.whatsapp_consent !== 1 && (
        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300 text-xs flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>تنبيه: لم تُسجّل موافقة واتساب لهذا الرقم بعد. يفضّل الاتصال أولاً أو توثيق الموافقة.</span>
          </div>
          <button
            type="button"
            onClick={() => onToggleConsent(selectedOutContact.id, true)}
            className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-bold text-[11px] shrink-0"
          >
            توثيق الموافقة الآن ✓
          </button>
        </div>
      )}

      {outMissing.length > 0 && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-xs">
          الإرسال محظور حتى تُملأ الحقول الناقصة:{' '}
          <span className="font-bold">{outMissing.map((k) => VAR_LABELS[k] ?? k).join('، ')}</span>
        </div>
      )}

      {outChannel === 'email' && (
        <input
          placeholder="موضوع الرسالة"
          value={outSubject}
          onChange={(e) => setOutSubject(e.target.value)}
          className="w-full h-11 px-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm"
        />
      )}

      <textarea
        rows={6}
        value={outBody}
        onChange={(e) => setOutBody(e.target.value)}
        className="w-full p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-sm leading-relaxed"
      />

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={company.do_not_contact === 1 || outMissing.length > 0 || !outContactId}
          onClick={onSend}
          className="flex-1 touch-target px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-medium text-sm disabled:opacity-40"
        >
          {company.do_not_contact === 1
            ? 'الإرسال محظور (عدم التواصل)'
            : outChannel === 'whatsapp'
              ? 'فتح واتساب وتسجيل الرسالة'
              : 'فتح الإيميل وتسجيل الرسالة'}
        </button>
        <button
          type="button"
          disabled={actionBusy || !outBody.trim() || company.do_not_contact === 1 || /\{[a-z_]+\}/i.test(outBody)}
          onClick={onCopyAndLog}
          className="touch-target px-3.5 rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
        >
          نسخ وتسجيل
        </button>
        {outCvId && (
          <button
            type="button"
            onClick={onShareCvFile}
            className="touch-target px-4 rounded-xl border border-stone-200 dark:border-stone-800 text-sm font-medium inline-flex items-center gap-1.5"
          >
            <Share2 className="w-4 h-4" />
            <span>مشاركة ملف السيرة</span>
          </button>
        )}
      </div>

      {/* 3-7-14 Follow-up Cadence Quick Chips (Saudi Business Days) */}
      <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-stone-500">
        <span>جدولة متابعة بعد الإرسال:</span>
        {[
          { label: '+3 أيام عمل', days: 3 },
          { label: '+5 أيام عمل', days: 5 },
          { label: '+10 أيام عمل', days: 10 },
        ].map((cad) => (
          <button
            key={cad.days}
            type="button"
            onClick={async () => {
              try {
                await apiFetchWithOfflineQueue(`/api/companies/${companyId}/snooze`, {
                  method: 'POST',
                  offlineLabel: `جدولة متابعة +${cad.days} أيام عمل`,
                  body: JSON.stringify({ until: addSaudiBusinessDaysIso(cad.days) }),
                });
                showToast(`تمت جدولة المتابعة بعد ${cad.days} أيام عمل (الأحد–الخميس) ✓`);
                await onReload();
              } catch (err) {
                toastError(err instanceof Error ? err.message : 'تعذرت الجدولة');
              }
            }}
            className="touch-target px-2.5 py-1.5 rounded-lg bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-200 hover:bg-teal-100 dark:hover:bg-teal-900 font-medium"
          >
            {cad.label}
          </button>
        ))}
      </div>
    </div>
  );
}
