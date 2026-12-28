import type { PhoneType } from './types';

// --- Arabic & English search normalization (ignores hamza, taa marbuta, alif maqsura, diacritics) ---
export function normalizeText(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[إأآا]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// --- Saudi Phone Normalization (+966) & Type Classification ---
export function normalizeSaudiPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D+/g, '');
  if (!digits) return null;

  if (digits.startsWith('00966')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('00')) {
    return '+' + digits.slice(2);
  }

  if (digits.startsWith('9660')) {
    digits = '966' + digits.slice(4);
  } else if (digits.startsWith('0') && (digits.length === 9 || digits.length === 10)) {
    digits = '966' + digits.slice(1);
  } else if (digits.startsWith('5') && digits.length === 9) {
    digits = '966' + digits;
  } else if (digits.startsWith('9200') && digits.length === 9) {
    digits = '966' + digits;
  } else if (digits.startsWith('800') && digits.length === 10) {
    digits = '966' + digits;
  }

  if (digits.startsWith('966')) {
    const local = digits.slice(3);
    if (local.length < 8 || local.length > 10) return null;
    return '+966' + local;
  }
  if (digits.length >= 8 && digits.length <= 15) {
    return '+' + digits;
  }
  return null;
}

export function classifySaudiPhone(phone: string | null | undefined): PhoneType {
  if (!phone) return 'other';
  const normalized = normalizeSaudiPhone(phone) ?? phone;
  const p = normalized.replace(/^\+/, '');
  if (!p.startsWith('966')) return 'other';
  const local = p.slice(3);
  if (/^5\d{8}$/.test(local)) return 'mobile';
  if (/^(11|12|13|14|16|17)\d{7}$/.test(local)) return 'landline';
  if (/^9200\d{5}$/.test(local)) return 'unified';
  if (/^800\d{7}$/.test(local)) return 'toll_free';
  return 'other';
}

export const PHONE_TYPE_LABELS: Record<PhoneType, { ar: string; badge: string; supportsWa: boolean }> = {
  mobile: { ar: 'جوال', badge: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300', supportsWa: true },
  landline: { ar: 'ثابت', badge: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300', supportsWa: false },
  unified: { ar: 'موحد 9200', badge: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300', supportsWa: false },
  toll_free: { ar: 'مجاني 800', badge: 'bg-stone-200 text-stone-700 dark:bg-stone-800 dark:text-stone-300', supportsWa: false },
  other: { ar: 'أخرى', badge: 'bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-400', supportsWa: false },
};

export function extractDomain(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const host = new URL(withProto).hostname.toLowerCase().replace(/^www\./, '');
    return host || null;
  } catch {
    return null;
  }
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatRiyadhDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('ar-SA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function formatRiyadhDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('ar-SA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(d);
}

export function getRiyadhTodayDateStr(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return parts; // YYYY-MM-DD
}

// --- Template rendering & strict empty-variable blocking ---
export interface TemplateVars {
  contact_name: string;
  company_name: string;
  activity: string;
  my_name: string;
  cv_link: string;
  github?: string;
  linkedin?: string;
  phone?: string;
  tech_stack?: string;
  district?: string;
  hub_building?: string;
  referred_by?: string;
}

const TEMPLATE_VAR_RE =
  /\{(contact_name|company_name|activity|my_name|cv_link|github|linkedin|phone|tech_stack|district|hub_building|referred_by)\}/g;

export function renderTemplate(
  template: string,
  vars: TemplateVars
): { text: string; missingVars: string[] } {
  const usedKeys = new Set<string>();
  const matches = template.matchAll(TEMPLATE_VAR_RE);
  for (const m of matches) {
    usedKeys.add(m[1]);
  }
  const missingVars: string[] = [];
  for (const key of usedKeys) {
    const val = (vars[key as keyof TemplateVars] ?? '').trim();
    if (!val) missingVars.push(key);
  }
  const text = template.replace(
    TEMPLATE_VAR_RE,
    (_, key: keyof TemplateVars) => (vars[key] ?? '').trim() || `{${key}}`
  );
  return { text, missingVars };
}

export const JEDDAH_DISTRICTS = [
  'الروضة',
  'الحمراء',
  'الشاطئ',
  'السلامة',
  'الزهراء',
  'الخالدية',
  'الأندلس',
  'العزيزية',
  'البغدادية',
  'الرحاب',
  'الصفا',
  'الفيصلية',
  'النهضة',
  'النعيم',
  'المحمدية',
  'المرجان',
  'أبحر الشمالية',
  'أبحر الجنوبية',
  'البساتين',
  'الرويس',
  'مشرفة',
  'السليمانية',
  'النسيم',
  'البلد',
  'المروة',
  'الحمدانية',
  'الربوة',
  'الشرفية',
  'بني مالك',
  'الورود',
  'النزهة',
  'السامر',
  'الجامعة',
  'الكندرة',
  'ثول / كاوست',
];

export const JEDDAH_HUB_BUILDINGS = [
  'Headquarters Business Park (HQ Tower)',
  'King Road Tower (برج طريق الملك)',
  'Emaar Square (إعمار سكوير)',
  'Jameel Square (جميل سكوير)',
  'Zahran Business Center (مركز زهران للأعمال)',
  'Al Murjanah Tower (برج المرجانة)',
  'The Space (النهضة)',
  'Vibes Offices',
  'White Spaces',
  'Wadi Jeddah Innovation Hub (وادي جدة)',
  'Blossom Accelerator (بلوسوم - الروضة)',
];

export const COMMON_TECH_STACKS = [
  'React', 'Next.js', 'TypeScript', 'Node.js', 'Python', 'Django',
  'Laravel', 'PHP', '.NET / C#', 'Java / Spring', 'Flutter',
  'React Native', 'Swift / iOS', 'Kotlin / Android', 'Odoo', 'SAP',
  'AWS', 'Cloudflare', 'PostgreSQL', 'AI / ML',
];

export const PIPELINE_LABELS: Record<string, string> = {
  new: 'جديد',
  called: 'تم الاتصال',
  visit_scheduled: 'موعد زيارة',
  visited: 'تمت الزيارة',
  follow_up: 'متابعة',
};

export const HIRING_STAGE_LABELS: Record<string, string> = {
  none: '—',
  interview: 'مقابلة',
  tech_test: 'اختبار تقني',
  offer: 'عرض وظيفي',
  hired: 'تم التعيين',
  rejected: 'مرفوض',
  dormant: 'مجمّد',
};

export const ACCESS_TYPE_LABELS: Record<string, string> = {
  unknown: 'غير محدد',
  open: 'دخول مفتوح',
  appointment_only: 'تصريح / موعد مسبق',
  remote_only: 'عن بُعد / عنوان افتراضي',
};

export const HIRING_SIGNAL_LABELS: Record<string, string> = {
  unknown: 'غير معروف',
  active: 'يوظّف حالياً',
  none: 'لا توجد شواغر معلنة',
};

export const INTERVIEW_STAGE_LABELS: Record<string, string> = {
  hr: 'مقابلة HR',
  technical: 'مقابلة تقنية',
  system_design: 'تصميم أنظمة',
  live_coding: 'برمجة مباشرة',
  final: 'مقابلة نهائية',
  offer: 'عرض وتفاوض',
};

export const INTERVIEW_OUTCOME_LABELS: Record<string, string> = {
  scheduled: 'مجدولة',
  passed: 'اجتزتها',
  rejected: 'لم أُقبل',
  offer: 'عرض وظيفي',
  cancelled: 'ملغاة',
};

export const CALL_OUTCOME_LABELS: Record<string, string> = {
  no_answer: 'لم يرد',
  wrong_number: 'رقم خاطئ',
  visit_welcomed: 'رحّب بالزيارة',
  send_email: 'طلب إرسال إيميل',
  call_later: 'اتصل لاحقاً',
  no_openings: 'لا توجد شواغر',
};

export const VISIT_OUTCOME_LABELS: Record<string, string> = {
  interested: 'مهتم',
  no_openings: 'لا توجد شواغر',
  hopeless: 'غير مناسب',
  visit_later: 'زيارة لاحقاً',
  worth_researching: 'يستحق البحث',
};
