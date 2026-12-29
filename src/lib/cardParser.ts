import type { PhoneType } from '../../shared/types';
import { classifySaudiPhone, getSaudiPhoneValidation, normalizeSaudiPhone } from '../../shared/utils';

export interface ScannedPhone {
  raw: string;
  normalized: string;
  phone_type: PhoneType;
  valid: boolean;
  warning?: string;
}

export interface CardScanResult {
  card_type: 'business_card' | 'doorplate' | 'other';
  confidence: 'high' | 'medium' | 'low';
  person_name: string | null;
  person_role: string | null;
  company_name: string | null;
  phones: ScannedPhone[];
  emails: string[];
  website: string | null;
  linkedin_url: string | null;
  floor_suite: string | null;
  work_hours: string | null;
  extra_notes: string | null;
}

export interface CardApplyPayload {
  met_person?: string;
  met_role?: string;
  extra_notes?: string;
  floor_suite?: string;
  work_hours?: string;
  website?: string;
  linkedin_url?: string;
  contactsToAdd: Array<{
    contact_type: 'phone' | 'email';
    value: string;
    owner_name?: string;
    owner_role?: string;
    linkedin_url?: string;
  }>;
}

function toWesternDigits(input: string): string {
  return input
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

const ROLE_KEYWORDS_RE =
  /\b(ceo|cto|coo|cfo|cio|vp|director|head of|lead|manager|engineer|developer|architect|recruiter|hr|human resources|talent|founder|co-founder|specialist|coordinator|executive|supervisor|consultant|analyst|officer)\b|مدير|مهندس|رئيس|تنفيذي|موارد بشرية|استقطاب|توظيف|أخصائي|مسؤول|مشرف|مستشار|مؤسس|شريك|مطور|برمجة|تقنية المعلومات/i;

const FLOOR_SUITE_RE =
  /(?:الدور|الطابق|دور|طابق|مكتب|جناح|بوابة|برج|floor|fl\.?|suite|ste\.?|office|unit|room|bldg|building)\s*[:#\-]?\s*[\w\u0600-\u06FF\-\/]+(?:\s*[,،\-]\s*(?:مكتب|جناح|الدور|الطابق|office|suite|floor|room)\s*[:#\-]?\s*[\w\u0600-\u06FF\-\/]+)*/i;

const WORK_HOURS_RE =
  /(?:ساعات العمل|أوقات العمل|الدوام|مواعيد العمل|working hours|office hours|open|sun\s*[-–]\s*thu|أحد\s*[-–إلى]\s*خميس|الأحد\s*[-–إلى]\s*الخميس)[^\n]{0,80}|\b\d{1,2}(?::\d{2})?\s*(?:am|pm|ص|صباحاً|م|مساءً)\s*[-–إلىto]+\s*\d{1,2}(?::\d{2})?\s*(?:am|pm|ص|صباحاً|م|مساءً)\b/i;

const COMPANY_HINT_RE =
  /\b(ltd|llc|inc|corp|co\.|company|solutions|tech|technologies|systems|digital|software|studio|agency|group|holding|est\.?)\b|شركة|مؤسسة|مجموعة|للبرمجيات|للتقنية|لتقنية|للحلول|الرقمية|القابضة|المحدودة/i;

/**
 * Offline / Live Text / Google Lens parser for Arabic & English business cards and office doorplates.
 * Produces the exact same CardScanResult structure as the Gemini Flash AI endpoint.
 */
export function parseCardTextOffline(rawInput: string): CardScanResult {
  const normalizedInput = toWesternDigits(rawInput).replace(/\r\n/g, '\n').trim();
  const lines = normalizedInput
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  // 1. Emails
  const seenEmails = new Set<string>();
  const emails: string[] = [];
  for (const m of normalizedInput.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) {
    const em = m[0].toLowerCase();
    if (!seenEmails.has(em)) {
      seenEmails.add(em);
      emails.push(em);
    }
  }

  // 2. LinkedIn & Website
  const linkedinMatch = normalizedInput.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/(?:in|company)\/[^\s,،;)]+/i);
  const linkedinUrl = linkedinMatch
    ? linkedinMatch[0].startsWith('http')
      ? linkedinMatch[0]
      : `https://${linkedinMatch[0]}`
    : null;

  let website: string | null = null;
  for (const m of normalizedInput.matchAll(/(?:https?:\/\/|www\.)[^\s,،;)]+/gi)) {
    const u = m[0].replace(/[.,;]+$/, '');
    if (/linkedin\.com|twitter\.com|x\.com|instagram\.com|facebook\.com|wa\.me/i.test(u)) continue;
    website = /^https?:\/\//i.test(u) ? u : `https://${u}`;
    break;
  }

  // 3. Phones (handles spaced/dashed Saudi + international numbers)
  const seenPhones = new Set<string>();
  const phones: ScannedPhone[] = [];
  const phoneRegex = /(?:\+966|00966|966)[ \t\-().]*[15]\d(?:[ \t\-().]*\d){7}|(?<!\d)0[15]\d(?:[ \t\-().]*\d){7}(?!\d)|(?<!\d)(?:9200|800)(?:[ \t\-().]*\d){5,7}(?!\d)|\+\d{1,3}[ \t\-().]*(?:\d[ \t\-().]*){7,12}/g;

  for (const m of normalizedInput.matchAll(phoneRegex)) {
    const raw = m[0].trim();
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) continue;
    const normalized = normalizeSaudiPhone(raw) ?? raw;
    const validation = getSaudiPhoneValidation(normalized);
    const key = normalized.replace(/\D/g, '');
    if (seenPhones.has(key)) continue;
    seenPhones.add(key);
    phones.push({
      raw,
      normalized,
      phone_type: classifySaudiPhone(normalized),
      valid: validation.valid,
      warning: validation.valid ? undefined : 'تحقق من الرقم — قد يكون غير مكتمل أو دولي',
    });
  }

  // 4. Floor / Suite & Work Hours (doorplate fields)
  const floorMatch = normalizedInput.match(FLOOR_SUITE_RE);
  const floorSuite = floorMatch ? floorMatch[0].trim() : null;

  const hoursMatch = normalizedInput.match(WORK_HOURS_RE);
  const workHours = hoursMatch ? hoursMatch[0].trim() : null;

  // 5. Person Name, Role & Company Name from non-contact lines
  let personName: string | null = null;
  let personRole: string | null = null;
  let companyName: string | null = null;
  const leftoverNotes: string[] = [];

  for (const line of lines) {
    // Skip lines that are purely phone/email/url
    if (/@/.test(line) || /^https?:\/\//i.test(line) || /^www\./i.test(line)) continue;
    if (/^[\+\d\s\-().\/]+$/.test(line)) continue;
    if (floorSuite && line.includes(floorSuite)) continue;
    if (workHours && line.includes(workHours)) continue;

    if (!personRole && ROLE_KEYWORDS_RE.test(line) && line.length <= 80) {
      personRole = line;
      continue;
    }
    if (!companyName && COMPANY_HINT_RE.test(line) && line.length <= 100) {
      companyName = line;
      continue;
    }
    if (!personName && line.length >= 3 && line.length <= 55 && !/\d{4,}/.test(line)) {
      personName = line;
      continue;
    }
    if (line.length <= 120) {
      leftoverNotes.push(line);
    }
  }

  const isDoorplate = Boolean((floorSuite || workHours) && !personRole);
  const hasAny = Boolean(
    personName || personRole || phones.length || emails.length || floorSuite || workHours || website
  );

  return {
    card_type: isDoorplate ? 'doorplate' : personName || personRole || phones.length ? 'business_card' : 'other',
    confidence: hasAny ? 'medium' : 'low',
    person_name: personName,
    person_role: personRole,
    company_name: companyName,
    phones,
    emails,
    website,
    linkedin_url: linkedinUrl,
    floor_suite: floorSuite,
    work_hours: workHours,
    extra_notes: leftoverNotes.slice(0, 3).join(' · ') || null,
  };
}
