import { getSaudiPhoneValidation, normalizeSaudiPhone } from '../../shared/utils';

export class ApiError extends Error {
  status: number;
  data: unknown;
  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }

  if (!res.ok) {
    const errMsg: string =
      data && typeof data === 'object' && 'error' in data
        ? String((data as { error: unknown }).error)
        : `خطأ في الاتصال (${res.status})`;
    throw new ApiError(errMsg, res.status, data);
  }
  return data as T;
}

// --- Offline-safe localStorage draft helpers (no input lost when offline) ---
export function loadDraft<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`ziyarat_draft:${key}`);
    if (!raw) return fallback;
    return { ...fallback, ...JSON.parse(raw) };
  } catch {
    return fallback;
  }
}

export function saveDraft(key: string, value: unknown): void {
  try {
    localStorage.setItem(`ziyarat_draft:${key}`, JSON.stringify(value));
  } catch {
    // storage full
  }
}

export function clearDraft(key: string): void {
  try {
    localStorage.removeItem(`ziyarat_draft:${key}`);
  } catch {
    // ignore
  }
}

// --- Client-side photo compression under 200KB for visit photos (sharp text for business cards & doorplates) ---
async function decodeImageFile(file: File): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  close: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        close: () => bitmap.close(),
      };
    } catch {
      // Fallback for Safari/older browsers or formats where createImageBitmap fails
    }
  }

  const objUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر قراءة ملف الصورة — تأكد أنها صورة صالحة'));
      el.src = objUrl;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      close: () => URL.revokeObjectURL(objUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objUrl);
    throw err;
  }
}

export async function compressPhotoUnder200KB(file: File): Promise<string> {
  const decoded = await decodeImageFile(file);
  try {
    // 1400px keeps small Arabic/English text on business cards & doorplates crisp
    const maxDim = 1400;
    let baseW = decoded.width;
    let baseH = decoded.height;
    if (baseW > maxDim || baseH > maxDim) {
      const scale = maxDim / Math.max(baseW, baseH);
      baseW = Math.max(1, Math.round(baseW * scale));
      baseH = Math.max(1, Math.round(baseH * scale));
    }

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('تعذر تهيئة معالج الصور في المتصفح');

    // Prefer WebP when supported (~35% sharper text at the same byte budget than JPEG)
    canvas.width = 2;
    canvas.height = 2;
    const mime = canvas.toDataURL('image/webp', 0.8).startsWith('data:image/webp')
      ? 'image/webp'
      : 'image/jpeg';

    const MAX_CHARS = 260_000; // safely below Worker MAX_PHOTO_CHARS (285_000)
    const scales = [1, 0.8, 0.65, 0.5];
    const qualities = [0.82, 0.72, 0.6, 0.48, 0.36];

    let lastUrl = '';
    for (const sc of scales) {
      const w = Math.max(1, Math.round(baseW * sc));
      const h = Math.max(1, Math.round(baseH * sc));
      canvas.width = w;
      canvas.height = h;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      decoded.draw(ctx, w, h);

      for (const q of qualities) {
        lastUrl = canvas.toDataURL(mime, q);
        if (lastUrl.length <= MAX_CHARS) {
          return lastUrl;
        }
      }
    }

    if (lastUrl.length > 280_000) {
      throw new Error('الصورة كبيرة جداً حتى بعد الضغط — حاول تقريب الكاميرا أو اقتصاصها');
    }
    return lastUrl;
  } finally {
    decoded.close();
  }
}

// --- RFC-4180 compliant CSV parser (handles quoted commas & newlines) ---
export function parseCsv(text: string): Record<string, string>[] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
  }
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((cols) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = (cols[idx] ?? '').trim();
    });
    return obj;
  });
}

// --- Manual Paste & Share parser (Google Maps, Saudi CR, Muqawil, LinkedIn, free notes) ---
const JEDDAH_DISTRICT_PATTERNS: [string, RegExp][] = [
  ['الروضة', /الروضة|الروضه|al[\s-]?rawdah/i],
  ['الحمراء', /الحمراء|الحمرا|al[\s-]?hamra/i],
  ['الشاطئ', /الشاطئ|الشاطي|al[\s-]?shati|ash[\s-]?shati/i],
  ['السلامة', /السلامة|السلامه|al[\s-]?salamah/i],
  ['الزهراء', /الزهراء|الزهرا|al[\s-]?zahra/i],
  ['الخالدية', /الخالدية|الخالدي[ةه]|al[\s-]?khalidiyyah|khalidiya/i],
  ['الأندلس', /الاندلس|الأندلس|al[\s-]?andalus/i],
  ['العزيزية', /العزيزية|العزيزيه|al[\s-]?aziziyah/i],
  ['الرحاب', /الرحاب|al[\s-]?rehab/i],
  ['الصفا', /الصفا|al[\s-]?safa/i],
  ['الفيصلية', /الفيصلية|الفيصليه|al[\s-]?faisaliyah/i],
  ['النهضة', /النهضة|النهضه|al[\s-]?nahdah/i],
  ['النعيم', /النعيم|al[\s-]?naeem/i],
  ['المحمدية', /المحمدية|المحمديه|al[\s-]?mohammadiyyah/i],
  ['المرجان', /المرجان|al[\s-]?murjan/i],
  ['أبحر الشمالية', /ابحر الشمال|أبحر الشمال|obhur al[\s-]?shamaliyah|north obhur/i],
  ['أبحر الجنوبية', /ابحر الجنوب|أبحر الجنوب|obhur al[\s-]?janubiyah|south obhur/i],
  ['البساتين', /البساتين|al[\s-]?basateen/i],
  ['مشرفة', /مشرفة|مشرفه|mishrifah/i],
  ['السليمانية', /السليمانية|السليمانيه|al[\s-]?sulaymaniyah/i],
  ['النسيم', /النسيم|al[\s-]?naseem/i],
  ['البلد', /البلد|al[\s-]?balad/i],
  ['المروة', /المروة|المروه|al[\s-]?marwah/i],
  ['الحمدانية', /الحمدانية|الحمدانيه|al[\s-]?hamdaniyah/i],
  ['الربوة', /الربوة|الربوه|al[\s-]?rabwah/i],
  ['الشرفية', /الشرفية|الشرفيه|al[\s-]?sharafiyah/i],
  ['بني مالك', /بني مالك|bani malik/i],
  ['الورود', /الورود|al[\s-]?wurud/i],
  ['النزهة', /النزهة|النزهه|al[\s-]?nuzhah/i],
  ['الرويس', /الرويس|al[\s-]?ruwais/i],
];

export function parsePastedText(text: string) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const rawPhones = text.match(
    /(?:\+966|00966|966)[ \t\-().]*[15]\d(?:[ \t\-().]*\d){7}|(?<!\d)0[15]\d(?:[ \t\-().]*\d){7}(?!\d)|(?<!\d)(?:9200|800)(?:[ \t\-().]*\d){5,7}(?!\d)|\+\d{1,3}[ \t\-().]*(?:\d[ \t\-().]*){7,12}/g
  ) ?? [];
  const seenPhones = new Set<string>();
  const phones: string[] = [];
  const invalidPhones: { value: string; reason: string }[] = [];
  for (const raw of rawPhones) {
    const norm = normalizeSaudiPhone(raw);
    if (!norm || seenPhones.has(norm)) continue;
    seenPhones.add(norm);
    const v = getSaudiPhoneValidation(norm);
    if (v.valid) {
      phones.push(norm);
    } else {
      invalidPhones.push({ value: norm, reason: v.reason ?? 'رقم غير صالح' });
    }
  }
  const emails = Array.from(
    new Set((text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []).map((e) => e.toLowerCase()))
  );
  const websites = Array.from(
    new Set(text.match(/https?:\/\/[^\s)<>]+/gi) ?? [])
  );
  const nonMapsWebsite = websites.find((u) => !/google\.com\/maps|maps\.app\.goo\.gl|goo\.gl\/maps/i.test(u)) ?? websites[0] ?? '';
  const crMatch = text.match(/\b(?:4030|1010|2050|700)\d{6,7}\b/);

  // Extract coordinates from Google Maps URLs (@lat,lng or q=lat,lng)
  let lat: number | null = null;
  let lng: number | null = null;
  const coordMatch = text.match(/@(2[0-3]\.\d{3,}),(3[89]\.\d{3,})/) ?? text.match(/[?&]q=(2[0-3]\.\d{3,}),(3[89]\.\d{3,})/);
  if (coordMatch) {
    lat = Number.parseFloat(coordMatch[1]);
    lng = Number.parseFloat(coordMatch[2]);
  }

  // Detect Jeddah district
  let district = '';
  for (const [label, regex] of JEDDAH_DISTRICT_PATTERNS) {
    if (regex.test(text)) {
      district = label;
      break;
    }
  }

  // Extract place name from Google Maps /maps/place/<name>/ if line 0 is a URL
  let suggestedName = lines[0]?.slice(0, 120) ?? '';
  if (/^https?:\/\//i.test(suggestedName)) {
    const placeMatch = text.match(/\/maps\/place\/([^/@?]+)/i);
    if (placeMatch) {
      try {
        suggestedName = decodeURIComponent(placeMatch[1].replace(/\+/g, ' ')).slice(0, 120);
      } catch {
        suggestedName = placeMatch[1].replace(/\+/g, ' ').slice(0, 120);
      }
    } else if (lines[1] && !/^https?:\/\//i.test(lines[1])) {
      suggestedName = lines[1].slice(0, 120);
    }
  }

  return {
    suggestedName,
    phones,
    invalidPhones,
    emails,
    website: nonMapsWebsite,
    crNumber: crMatch?.[0] ?? '',
    district,
    lat,
    lng,
    notes: text.trim(),
  };
}
