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

// --- Client-side photo compression under 200KB for visit photos ---
export async function compressPhotoUnder200KB(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const maxDim = 1024;
    let w = bitmap.width;
    let h = bitmap.height;
    if (w > maxDim || h > maxDim) {
      const scale = maxDim / Math.max(w, h);
      w = Math.round(w * scale);
      h = Math.round(h * scale);
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0, w, h);

    for (const quality of [0.75, 0.6, 0.45, 0.3]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= 260_000) {
        return dataUrl;
      }
    }
    // Fallback smaller resize (redraw bitmap after resizing canvas)
    canvas.width = Math.round(w * 0.6);
    canvas.height = Math.round(h * 0.6);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.45);
  } finally {
    bitmap.close();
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
  const phones = Array.from(
    new Set(
      (text.match(/(?:\+?966|00966|0)?(?:5\d{8}|1[1-7]\d{7}|9200\d{5}|800\d{7})/g) ?? [])
        .map((p) => p.replace(/\s+/g, ''))
    )
  );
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
    emails,
    website: nonMapsWebsite,
    crNumber: crMatch?.[0] ?? '',
    district,
    lat,
    lng,
    notes: text.trim(),
  };
}
