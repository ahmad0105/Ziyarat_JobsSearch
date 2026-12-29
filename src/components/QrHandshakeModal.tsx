import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { Check, Copy, Download, MessageCircle, QrCode, X } from 'lucide-react';
import type { CvVersion, UserProfile } from '../../shared/types';
import { normalizeSaudiPhone } from '../../shared/utils';
import { useBodyScrollLock } from '../lib/scrollLock';

interface QrHandshakeModalProps {
  onClose: () => void;
  profile: UserProfile | null;
  cv: CvVersion | null;
  companyId?: string;
  companyName?: string;
}

function makeQrSvg(text: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
}

function buildVCard(profile: UserProfile | null, cvUrl: string): string {
  const name = profile?.name?.trim() || 'Software Engineer';
  const phone = profile?.phone?.trim() || '';
  const email = profile?.email?.trim() || '';
  const url = profile?.linkedin?.trim() || profile?.github?.trim() || cvUrl;
  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${name}`,
    'TITLE:Software Engineer',
    phone ? `TEL;TYPE=CELL:${phone}` : '',
    email ? `EMAIL:${email}` : '',
    url ? `URL:${url}` : '',
    cvUrl ? `NOTE:CV: ${cvUrl}` : '',
    'END:VCARD',
  ]
    .filter(Boolean)
    .join('\r\n');
}

export function QrHandshakeModal({
  onClose,
  profile,
  cv,
  companyId,
  companyName,
}: QrHandshakeModalProps) {
  const [tab, setTab] = useState<'cv' | 'whatsapp'>(cv && !cv.is_revoked ? 'cv' : 'whatsapp');
  const [copied, setCopied] = useState(false);
  useBodyScrollLock(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const cvUrl = useMemo(() => {
    if (!cv || cv.is_revoked) return '';
    const base = `${window.location.origin}/cv/${cv.share_token}`;
    return companyId ? `${base}?c=${encodeURIComponent(companyId)}` : base;
  }, [cv, companyId]);

  const waUrl = useMemo(() => {
    const normalized = normalizeSaudiPhone(profile?.phone ?? '') ?? profile?.phone ?? '';
    const digits = normalized.replace(/\D+/g, '');
    if (!digits) return '';
    const myName = profile?.name?.trim() || 'أحمد';
    const coPart = companyName ? ` لشركة ${companyName}` : '';
    const text = `السلام عليكم م. ${myName}، تشرفت بلقائك اليوم${coPart}. هذا رقمي للتواصل بخصوص فرص هندسة البرمجيات.`;
    return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
  }, [profile, companyName]);

  const activeUrl = tab === 'cv' ? cvUrl : waUrl;

  const qrSvg = useMemo(() => {
    if (!activeUrl) return '';
    try {
      return makeQrSvg(activeUrl);
    } catch {
      return '';
    }
  }, [activeUrl]);

  const handleCopy = async () => {
    if (!activeUrl) return;
    try {
      await navigator.clipboard.writeText(activeUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownloadVCard = () => {
    const blob = new Blob([buildVCard(profile, cvUrl)], { type: 'text/vcard;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(profile?.name?.trim() || 'contact').replace(/\s+/g, '_')}.vcf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div
      className="fixed inset-0 z-[110] bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-sm bg-white dark:bg-stone-900 rounded-t-3xl sm:rounded-2xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-4 shadow-2xl border-t sm:border border-stone-200 dark:border-stone-800"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-teal-100 dark:bg-teal-950 text-teal-700 dark:text-teal-300 flex items-center justify-center">
              <QrCode className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base">بطاقتي الفورية (QR)</h3>
              <p className="text-[11px] text-stone-500">
                {companyName ? `مخصّصة لـ ${companyName}` : 'جاهزة للمسح بدون إنترنت'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="touch-target w-11 h-11 rounded-xl flex items-center justify-center hover:bg-stone-100 dark:hover:bg-stone-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 2 Tabs: Tracked CV QR & Reverse WhatsApp Handshake QR */}
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-stone-100 dark:bg-stone-800">
          <button
            type="button"
            onClick={() => setTab('cv')}
            className={`touch-target rounded-lg text-xs font-bold transition-colors ${
              tab === 'cv'
                ? 'bg-white dark:bg-stone-900 text-teal-700 dark:text-teal-300 shadow-xs'
                : 'text-stone-600 dark:text-stone-400'
            }`}
          >
            السيرة الذاتية
          </button>
          <button
            type="button"
            onClick={() => setTab('whatsapp')}
            className={`touch-target rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1 transition-colors ${
              tab === 'whatsapp'
                ? 'bg-white dark:bg-stone-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                : 'text-stone-600 dark:text-stone-400'
            }`}
          >
            <MessageCircle className="w-3.5 h-3.5" />
            <span>واتساب العكسي</span>
          </button>
        </div>

        {/* QR Display */}
        {qrSvg ? (
          <div className="space-y-2.5 text-center">
            <div
              className="mx-auto w-60 h-60 p-3 rounded-2xl bg-white border border-stone-200 shadow-inner flex items-center justify-center [&>svg]:w-full [&>svg]:h-full"
              dangerouslySetInnerHTML={{ __html: qrSvg }}
            />
            <p className="text-xs text-stone-600 dark:text-stone-300 leading-relaxed px-2">
              {tab === 'cv'
                ? companyId
                  ? 'يمسحون الكود لفتح سيرتك الذاتية — وسيصلك تنبيه تلقائي فور فتحها!'
                  : 'يمسحون الكود لفتح نسختك الافتراضية من السيرة الذاتية مباشرة.'
                : 'اطلب منهم مسح الكود وإرسال الرسالة الجاهزة — يصلك رقمهم الموثّق مع موافقة تواصل فورية بدون أي خطأ كتابي!'}
            </p>
          </div>
        ) : (
          <div className="p-6 rounded-2xl bg-stone-50 dark:bg-stone-950 border border-dashed border-stone-300 dark:border-stone-700 text-center text-xs text-stone-500">
            {tab === 'cv'
              ? 'ارفع نسخة سيرة ذاتية (PDF) فعّالة من تبويب «السيرة» أولاً.'
              : 'أضف رقم جوالك في تبويب «الإعدادات» أولاً لتفعيل QR واتساب العكسي.'}
          </div>
        )}

        {/* Actions */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!activeUrl}
            onClick={handleCopy}
            className="touch-target rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-40"
          >
            {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
            <span>{copied ? 'تم النسخ ✓' : 'نسخ الرابط'}</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadVCard}
            className="touch-target rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            <span>حفظ كجهة اتصال .vcf</span>
          </button>
        </div>
      </div>
    </div>
  );
}
