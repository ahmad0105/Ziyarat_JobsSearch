import { useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Check,
  ClipboardPaste,
  Sparkles,
  UserCheck,
  WifiOff,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { parseCardTextOffline, type CardApplyPayload, type CardScanResult } from '../../lib/cardParser';
import { useToast } from '../ToastConfirm';
import type { CompanyContact } from '../../../shared/types';
import { PHONE_TYPE_LABELS } from '../../../shared/utils';

interface CardScannerPanelProps {
  photoData: string;
  existingContacts: CompanyContact[];
  onApply: (payload: CardApplyPayload) => Promise<void>;
}

const CARD_TYPE_LABELS: Record<CardScanResult['card_type'], string> = {
  business_card: 'كرت عمل',
  doorplate: 'لوحة باب / مكتب',
  other: 'صورة معلومات',
};

export function CardScannerPanel({ photoData, existingContacts, onApply }: CardScannerPanelProps) {
  const { toastError, toastSuccess } = useToast();
  const [scanning, setScanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [scanSource, setScanSource] = useState<'gemini' | 'offline' | null>(null);
  const [result, setResult] = useState<CardScanResult | null>(null);

  // Editable review state
  const [usePerson, setUsePerson] = useState(true);
  const [personName, setPersonName] = useState('');
  const [personRole, setPersonRole] = useState('');

  const [useOfficeInfo, setUseOfficeInfo] = useState(true);
  const [floorSuite, setFloorSuite] = useState('');
  const [workHours, setWorkHours] = useState('');
  const [website, setWebsite] = useState('');
  const [linkedinUrl, setLinkedinUrl] = useState('');

  const [useExtraNotes, setUseExtraNotes] = useState(true);
  const [extraNotes, setExtraNotes] = useState('');

  const [phoneItems, setPhoneItems] = useState<
    Array<{ value: string; phone_type: string; valid: boolean; warning?: string; exists: boolean; checked: boolean }>
  >([]);
  const [emailItems, setEmailItems] = useState<
    Array<{ value: string; exists: boolean; checked: boolean }>
  >([]);

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;

  const populateReview = (res: CardScanResult, source: 'gemini' | 'offline') => {
    const existingPhoneDigits = new Set(
      existingContacts
        .filter((c) => c.contact_type === 'phone')
        .map((c) => c.value.replace(/\D/g, ''))
    );
    const existingEmailSet = new Set(
      existingContacts
        .filter((c) => c.contact_type === 'email')
        .map((c) => c.value.trim().toLowerCase())
    );

    setResult(res);
    setScanSource(source);
    setPersonName(res.person_name ?? '');
    setPersonRole(res.person_role ?? '');
    setUsePerson(Boolean(res.person_name || res.person_role));

    setFloorSuite(res.floor_suite ?? '');
    setWorkHours(res.work_hours ?? '');
    setWebsite(res.website ?? '');
    setLinkedinUrl(res.linkedin_url ?? '');
    setUseOfficeInfo(Boolean(res.floor_suite || res.work_hours || res.website || res.linkedin_url));

    setExtraNotes(res.extra_notes ?? '');
    setUseExtraNotes(Boolean(res.extra_notes));

    setPhoneItems(
      res.phones.map((p) => {
        const exists = existingPhoneDigits.has(p.normalized.replace(/\D/g, ''));
        return {
          value: p.normalized,
          phone_type: p.phone_type,
          valid: p.valid,
          warning: p.warning,
          exists,
          checked: !exists && p.valid,
        };
      })
    );

    setEmailItems(
      res.emails.map((em) => {
        const exists = existingEmailSet.has(em.toLowerCase());
        return {
          value: em,
          exists,
          checked: !exists,
        };
      })
    );
  };

  const handleGeminiScan = async () => {
    if (!photoData) return;
    if (!navigator.onLine) {
      setShowPasteBox(true);
      toastError('أنت أوفلاين حالياً — استخدم «لصق نص (Live Text / Google Lens)» أدناه');
      return;
    }
    setScanning(true);
    try {
      const res = await apiFetch<{ ok: boolean; result: CardScanResult }>('/api/ai/read-card', {
        method: 'POST',
        body: JSON.stringify({ photo_data: photoData }),
      });
      populateReview(res.result, 'gemini');
      setShowPasteBox(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذرت قراءة الصورة بالذكاء الاصطناعي';
      toastError(msg);
      // Automatically open offline Live Text paste fallback so the user is never blocked
      setShowPasteBox(true);
    } finally {
      setScanning(false);
    }
  };

  const handleOfflineParse = (textToParse?: string) => {
    const src = (textToParse ?? pasteText).trim();
    if (!src) {
      toastError('الصق النص المنسوخ من الصورة أولاً');
      return;
    }
    const parsed = parseCardTextOffline(src);
    populateReview(parsed, 'offline');
  };

  const handleClipboardPasteAndParse = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip?.trim()) {
        toastError('الحافظة فارغة — انسخ النص من الصورة عبر Live Text أو Google Lens أولاً');
        return;
      }
      setPasteText(clip);
      handleOfflineParse(clip);
    } catch {
      toastError('اسمح باللصق أو الصق النص يدوياً في المربع أدناه');
    }
  };

  const handleApplySelected = async () => {
    setApplying(true);
    try {
      const contactsToAdd: CardApplyPayload['contactsToAdd'] = [];
      for (const p of phoneItems) {
        if (p.checked && p.value.trim()) {
          contactsToAdd.push({
            contact_type: 'phone',
            value: p.value.trim(),
            owner_name: personName.trim() || undefined,
            owner_role: personRole.trim() || undefined,
            linkedin_url: linkedinUrl.trim() || undefined,
          });
        }
      }
      for (const em of emailItems) {
        if (em.checked && em.value.trim()) {
          contactsToAdd.push({
            contact_type: 'email',
            value: em.value.trim(),
            owner_name: personName.trim() || undefined,
            owner_role: personRole.trim() || undefined,
            linkedin_url: linkedinUrl.trim() || undefined,
          });
        }
      }

      await onApply({
        met_person: usePerson && personName.trim() ? personName.trim() : undefined,
        met_role: usePerson && personRole.trim() ? personRole.trim() : undefined,
        extra_notes: useExtraNotes && extraNotes.trim() ? extraNotes.trim() : undefined,
        floor_suite: useOfficeInfo && floorSuite.trim() ? floorSuite.trim() : undefined,
        work_hours: useOfficeInfo && workHours.trim() ? workHours.trim() : undefined,
        website: useOfficeInfo && website.trim() ? website.trim() : undefined,
        linkedin_url: useOfficeInfo && linkedinUrl.trim() ? linkedinUrl.trim() : undefined,
        contactsToAdd,
      });

      toastSuccess('تم تطبيق البيانات المحددة وحفظ جهات الاتصال ✓');
      setResult(null);
      setShowPasteBox(false);
      setPasteText('');
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'تعذر تطبيق بعض البيانات');
    } finally {
      setApplying(false);
    }
  };

  const hasOfficeFields = Boolean(floorSuite || workHours || website || linkedinUrl);

  return (
    <div className="space-y-2.5">
      {/* Action buttons row */}
      <div className="flex flex-wrap items-center gap-2">
        {photoData && (
          <button
            type="button"
            disabled={scanning}
            onClick={handleGeminiScan}
            className="touch-target px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-xs"
          >
            {isOnline ? <Sparkles className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
            <span>
              {scanning
                ? 'جارٍ قراءة الكرت بـ Gemini...'
                : isOnline
                  ? 'قراءة بالذكاء الاصطناعي (Gemini)'
                  : 'أوفلاين — استخدم Live Text'}
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={() => setShowPasteBox((v) => !v)}
          className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium inline-flex items-center gap-1.5 text-stone-700 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800"
        >
          <ClipboardPaste className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
          <span>لصق نص (Live Text / أوفلاين)</span>
        </button>
      </div>

      {/* Offline Live Text / Google Lens Paste Box */}
      {showPasteBox && (
        <div className="p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-stone-600 dark:text-stone-300">
              انسخ النص من الصورة (Live Text في iPhone أو Google Lens) والصقه هنا:
            </span>
            <button
              type="button"
              onClick={handleClipboardPasteAndParse}
              className="px-2.5 py-1 rounded-lg bg-teal-700 text-white text-[11px] font-bold shrink-0"
            >
              لصق وتحليل فوري
            </button>
          </div>
          <textarea
            rows={3}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="مثال: م. خالد العتيبي&#10;مدير التطوير&#10;050 123 4567&#10;khaled@company.sa&#10;الدور 4 - مكتب 402"
            className="w-full p-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowPasteBox(false)}
              className="px-3 py-1.5 rounded-lg text-xs text-stone-500"
            >
              إغلاق
            </button>
            <button
              type="button"
              onClick={() => handleOfflineParse()}
              className="px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-medium"
            >
              استخراج البيانات
            </button>
          </div>
        </div>
      )}

      {/* World-class Interactive Review & Apply Card */}
      {result && (
        <div className="p-4 rounded-2xl bg-indigo-50/60 dark:bg-indigo-950/30 border-2 border-indigo-200 dark:border-indigo-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-bold text-indigo-900 dark:text-indigo-200">
                مراجعة البيانات المستخرجة قبل الحفظ
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900 text-indigo-800 dark:text-indigo-200 font-bold">
                {scanSource === 'gemini' ? 'Gemini AI' : 'تحليل محلي'}
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-white dark:bg-stone-900 text-stone-600 dark:text-stone-300 border border-stone-200 dark:border-stone-700">
                {CARD_TYPE_LABELS[result.card_type]}
              </span>
              {result.confidence === 'low' && (
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 font-medium">
                  دقة منخفضة — راجع الحقول
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setResult(null)}
              aria-label="إغلاق المراجعة"
              className="p-1 rounded-lg text-stone-500 hover:bg-white/70 dark:hover:bg-stone-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Person & Role */}
          {(personName || personRole) && (
            <div className="p-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-2">
              <label className="flex items-center gap-2 text-xs font-bold text-stone-700 dark:text-stone-200">
                <input
                  type="checkbox"
                  checked={usePerson}
                  onChange={(e) => setUsePerson(e.target.checked)}
                  className="w-4 h-4 rounded"
                />
                <UserCheck className="w-3.5 h-3.5 text-teal-700" />
                <span>تعبئة اسم ومنصب الشخص في نموذج الزيارة</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  value={personName}
                  onChange={(e) => setPersonName(e.target.value)}
                  placeholder="الاسم"
                  className="h-9 px-2.5 rounded-lg bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs"
                />
                <input
                  value={personRole}
                  onChange={(e) => setPersonRole(e.target.value)}
                  placeholder="المنصب"
                  className="h-9 px-2.5 rounded-lg bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs"
                />
              </div>
            </div>
          )}

          {/* Phones & Emails */}
          {(phoneItems.length > 0 || emailItems.length > 0) && (
            <div className="p-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-2">
              <div className="text-xs font-bold text-stone-700 dark:text-stone-200">
                جهات الاتصال المكتشفة (تُحفظ للشركة عند التطبيق):
              </div>
              <div className="space-y-1.5">
                {phoneItems.map((p, idx) => (
                  <div key={`p-${idx}`} className="flex flex-wrap items-center gap-2">
                    <input
                      type="checkbox"
                      checked={p.checked}
                      onChange={(e) =>
                        setPhoneItems((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, checked: e.target.checked } : item))
                        )
                      }
                      className="w-4 h-4 rounded shrink-0"
                    />
                    <input
                      dir="ltr"
                      value={p.value}
                      onChange={(e) =>
                        setPhoneItems((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item))
                        )
                      }
                      className="flex-1 min-w-[140px] h-9 px-2.5 rounded-lg bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs font-mono"
                    />
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950 text-sky-700 dark:text-sky-300">
                      {PHONE_TYPE_LABELS[p.phone_type as keyof typeof PHONE_TYPE_LABELS]?.ar ?? 'هاتف'}
                    </span>
                    {p.exists && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800 text-stone-500">
                        موجود مسبقاً
                      </span>
                    )}
                    {!p.valid && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 inline-flex items-center gap-0.5">
                        <AlertTriangle className="w-3 h-3" />
                        <span>راجع الرقم</span>
                      </span>
                    )}
                  </div>
                ))}
                {emailItems.map((em, idx) => (
                  <div key={`e-${idx}`} className="flex flex-wrap items-center gap-2">
                    <input
                      type="checkbox"
                      checked={em.checked}
                      onChange={(e) =>
                        setEmailItems((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, checked: e.target.checked } : item))
                        )
                      }
                      className="w-4 h-4 rounded shrink-0"
                    />
                    <input
                      dir="ltr"
                      value={em.value}
                      onChange={(e) =>
                        setEmailItems((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item))
                        )
                      }
                      className="flex-1 min-w-[160px] h-9 px-2.5 rounded-lg bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs font-mono"
                    />
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300">
                      إيميل
                    </span>
                    {em.exists && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800 text-stone-500">
                        موجود مسبقاً
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Office / Doorplate fields */}
          {hasOfficeFields && (
            <div className="p-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 space-y-2">
              <label className="flex items-center gap-2 text-xs font-bold text-stone-700 dark:text-stone-200">
                <input
                  type="checkbox"
                  checked={useOfficeInfo}
                  onChange={(e) => setUseOfficeInfo(e.target.checked)}
                  className="w-4 h-4 rounded"
                />
                <Building2 className="w-3.5 h-3.5 text-teal-700" />
                <span>تحديث بيانات المكتب / اللوحة في ملف الشركة</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {floorSuite && (
                  <input
                    value={floorSuite}
                    onChange={(e) => setFloorSuite(e.target.value)}
                    placeholder="الطابق / المكتب"
                    className="h-9 px-2.5 rounded-lg bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs"
                  />
                )}
                {workHours && (
                  <input
                    value={workHours}
                    onChange={(e) => setWorkHours(e.target.value)}
                    placeholder="ساعات الدوام"
                    className="h-9 px-2.5 rounded-lg bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs"
                  />
                )}
                {website && (
                  <input
                    dir="ltr"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    placeholder="الموقع الإلكتروني"
                    className="h-9 px-2.5 rounded-lg bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs"
                  />
                )}
                {linkedinUrl && (
                  <input
                    dir="ltr"
                    value={linkedinUrl}
                    onChange={(e) => setLinkedinUrl(e.target.value)}
                    placeholder="LinkedIn"
                    className="h-9 px-2.5 rounded-lg bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs"
                  />
                )}
              </div>
            </div>
          )}

          {/* Extra notes */}
          {extraNotes && (
            <label className="flex items-start gap-2 p-2.5 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 text-xs">
              <input
                type="checkbox"
                checked={useExtraNotes}
                onChange={(e) => setUseExtraNotes(e.target.checked)}
                className="w-4 h-4 rounded mt-0.5 shrink-0"
              />
              <div className="flex-1 space-y-1">
                <span className="font-bold text-stone-700 dark:text-stone-200">إضافة لملاحظات الزيارة:</span>
                <input
                  value={extraNotes}
                  onChange={(e) => setExtraNotes(e.target.value)}
                  className="w-full h-8 px-2 rounded-lg bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 text-xs"
                />
              </div>
            </label>
          )}

          {/* Empty state if nothing detected */}
          {!personName && !personRole && phoneItems.length === 0 && emailItems.length === 0 && !hasOfficeFields && !extraNotes && (
            <p className="text-xs text-stone-500 text-center py-2">
              لم يتم استخراج بيانات واضحة — جرّب التقاط صورة أقرب وأوضح أو الصق النص عبر Live Text.
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setResult(null)}
              className="touch-target px-3 rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium"
            >
              تجاهل
            </button>
            <button
              type="button"
              disabled={applying}
              onClick={handleApplySelected}
              className="touch-target px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              <span>{applying ? 'جارٍ التطبيق...' : 'تطبيق المحدد وحفظ جهات الاتصال'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
