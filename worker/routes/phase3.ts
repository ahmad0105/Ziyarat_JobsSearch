import { Hono } from 'hono';
import type { WorkerEnv } from '../auth';
import {
  classifySaudiPhone,
  getSaudiPhoneValidation,
  haversineKm,
  normalizeSaudiPhone,
  normalizeText,
} from '../../shared/utils';
import type { Company, CompanyContact, PhoneType } from '../../shared/types';

export const phase3Router = new Hono<{ Bindings: WorkerEnv }>();

const QUOTA_LIMITS = {
  places_text_search: { daily: 30, monthly: 800 },
  places_text_search_pro: { daily: 250, monthly: 4000 }, // Google Pro free tier: 5,000/mo
  places_details_essentials: { daily: 250, monthly: 8000 }, // Google Essentials free tier: 10,000/mo
  places_details: { daily: 30, monthly: 800 }, // Google Enterprise free tier: 1,000/mo
  gemini_card_scan: { daily: 25, monthly: 500 },
} as const;

const JEDDAH_BBOX = {
  minLat: 21.2,
  maxLat: 21.92,
  minLng: 38.95,
  maxLng: 39.48,
};

const MATCH_STOP_WORDS = new Set([
  'شركة', 'شركه', 'مؤسسة', 'مؤسسه', 'مجموعة', 'مجموعه', 'المحدودة', 'المحدوده',
  'للتقنية', 'للتقنيه', 'للبرمجيات', 'لتقنية', 'وتقنية', 'المعلومات', 'التقنية',
  'الرقمية', 'الحديثة', 'العالمية', 'السعودية', 'جدة', 'جده', 'للاتصالات', 'فرع',
  'المكتب', 'الرئيسي', 'للحلول', 'للخدمات', 'تطوير', 'تصميم', 'برمجة', 'برمجيات',
  'وكالة', 'وكاله', 'متجر', 'شخص', 'واحد', 'الشرق', 'الاوسط', 'الأوسط',
  'co', 'company', 'ltd', 'llc', 'inc', 'corp', 'group', 'holding', 'tech',
  'technology', 'technologies', 'solutions', 'systems', 'software', 'digital',
  'services', 'information', 'it', 'saudi', 'arabia', 'jeddah', 'est', 'ksa',
  'agency', 'media', 'studio', 'studios', 'global', 'international', 'office',
  'branch', 'head', 'for', 'and', 'the', 'of', 'in', 'middle', 'east',
]);

function isInsideJeddah(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= JEDDAH_BBOX.minLat &&
    lat <= JEDDAH_BBOX.maxLat &&
    lng >= JEDDAH_BBOX.minLng &&
    lng <= JEDDAH_BBOX.maxLng
  );
}

function extractCoreMatchTokens(raw: string): string[] {
  const norm = normalizeText(raw);
  if (!norm) return [];
  return norm
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !MATCH_STOP_WORDS.has(t));
}

function computePlaceBrandScore(companyName: string, placeName: string): number {
  const cNorm = normalizeText(companyName.replace(/\([^)]*\)/g, ' '));
  const pNorm = normalizeText(placeName);
  if (!cNorm || !pNorm) return 0;
  if (cNorm === pNorm) return 100;
  if (cNorm.length >= 4 && pNorm.includes(cNorm)) return 90;
  if (pNorm.length >= 4 && cNorm.includes(pNorm)) return 85;

  // Also test parenthetical English/Arabic alias separately (e.g. "زووم تك (ZoomTech)")
  const aliases = Array.from(companyName.matchAll(/\(([^)]+)\)/g)).map((m) => normalizeText(m[1]));
  for (const al of aliases) {
    if (al.length >= 3 && (pNorm === al || pNorm.includes(al) || al.includes(pNorm))) {
      return 88;
    }
  }

  const cTokens = extractCoreMatchTokens(companyName);
  const pTokens = new Set(extractCoreMatchTokens(placeName));
  if (cTokens.length === 0 || pTokens.size === 0) return 0;

  let hits = 0;
  for (const tok of cTokens) {
    if (pTokens.has(tok) || (tok.length >= 4 && pNorm.includes(tok))) {
      hits++;
    }
  }
  if (hits === 0) return 0;
  const ratio = hits / Math.min(cTokens.length, 3);
  if (hits >= 2 || (hits === 1 && cTokens.length === 1 && cTokens[0].length >= 4)) {
    return Math.round(50 + ratio * 30);
  }
  if (hits === 1 && cTokens[0].length >= 5) {
    return 45;
  }
  return 0;
}

interface RawGooglePlace {
  id?: string;
  displayName?: { text?: string; languageCode?: string };
  formattedAddress?: string;
  nationalPhoneNumber?: string;
  internationalPhoneNumber?: string;
  websiteUri?: string;
  businessStatus?: string;
  location?: { latitude?: number; longitude?: number };
  rating?: number;
  userRatingCount?: number;
  regularOpeningHours?: {
    openNow?: boolean;
    weekdayDescriptions?: string[];
  };
}

function normalizeCandidate(p: RawGooglePlace) {
  return {
    place_id: typeof p.id === 'string' ? p.id.trim() : '',
    displayName: p.displayName?.text ?? null,
    address: p.formattedAddress ?? null,
    businessStatus: p.businessStatus ?? null,
    lat: typeof p.location?.latitude === 'number' ? p.location.latitude : null,
    lng: typeof p.location?.longitude === 'number' ? p.location.longitude : null,
  };
}

type QuotaSku = keyof typeof QUOTA_LIMITS;

function nowIso(): string {
  return new Date().toISOString();
}

function getPacificDateStr(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Atomically checks and increments Google Places API quota in US Pacific time
 * BEFORE any outbound Google API call. Never retries.
 */
async function consumeQuota(db: D1Database, sku: QuotaSku): Promise<boolean> {
  const day = getPacificDateStr();
  const limits: { daily: number; monthly: number | null } = QUOTA_LIMITS[sku];

  const ensureStmt = db
    .prepare(`INSERT OR IGNORE INTO api_usage (day, sku, count) VALUES (?, ?, 0)`)
    .bind(day, sku);

  let updateStmt: D1PreparedStatement;
  if (limits.monthly !== null) {
    const monthPrefix = `${day.slice(0, 7)}-%`;
    updateStmt = db
      .prepare(
        `UPDATE api_usage
         SET count = count + 1
         WHERE day = ? AND sku = ?
           AND count < ?
           AND (SELECT COALESCE(SUM(count), 0) FROM api_usage WHERE sku = ? AND day LIKE ?) < ?`
      )
      .bind(day, sku, limits.daily, sku, monthPrefix, limits.monthly);
  } else {
    updateStmt = db
      .prepare(
        `UPDATE api_usage
         SET count = count + 1
         WHERE day = ? AND sku = ? AND count < ?`
      )
      .bind(day, sku, limits.daily);
  }

  const results = await db.batch([ensureStmt, updateStmt]);
  const changes = results[1]?.meta?.changes ?? 0;
  return changes > 0;
}

// ============================================================================
// Google Places (New) — Match, Confirm, Live Verify, Save Coords (<=30d)
// ============================================================================

phase3Router.post('/companies/:id/places/match', async (c) => {
  const apiKey = c.env.GOOGLE_PLACES_API_KEY?.trim();
  if (!apiKey) {
    return c.json({ error: 'مفتاح Google Places API غير مضبوط في الخادم' }, 503);
  }

  const id = c.req.param('id');
  const db = c.env.DB;
  const company = await db
    .prepare(`SELECT * FROM companies WHERE id = ?`)
    .bind(id)
    .first<Company>();
  if (!company) {
    return c.json({ error: 'الشركة غير موجودة' }, 404);
  }

  const body = await c.req.json<{ query?: string }>().catch(() => ({ query: undefined }));
  const customQuery = typeof body?.query === 'string' ? body.query.trim() : '';
  const textQuery =
    customQuery ||
    [company.name_display, company.district, 'جدة السعودية'].filter(Boolean).join(' ');

  const allowed = await consumeQuota(db, 'places_text_search_pro');
  if (!allowed) {
    return c.json(
      { error: 'تم الوصول للحد المسموح (quota reached)', quota_reached: true },
      429
    );
  }

  const lat = company.lat ?? 21.5433;
  const lng = company.lng ?? 39.1728;

  let res: Response;
  try {
    res = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask':
          'places.id,places.displayName,places.formattedAddress,places.businessStatus,places.location',
      },
      body: JSON.stringify({
        textQuery,
        languageCode: 'ar',
        regionCode: 'SA',
        maxResultCount: 5,
        locationBias: {
          circle: {
            center: { latitude: lat, longitude: lng },
            radius: 30000.0,
          },
        },
      }),
    });
  } catch {
    return c.json({ error: 'تعذر الاتصال بخدمة Google Places' }, 502);
  }

  if (!res.ok) {
    return c.json({ error: `فشل طلب Google Places (${res.status})` }, 502);
  }

  const data = (await res.json()) as { places?: RawGooglePlace[] };
  const seen = new Set<string>();
  const candidates = (data.places ?? [])
    .map(normalizeCandidate)
    .filter((cand) => {
      if (!cand.place_id || seen.has(cand.place_id)) return false;
      seen.add(cand.place_id);
      return true;
    });

  if (candidates.length === 0) {
    return c.json({
      matched: false,
      ambiguous: false,
      place_id: null,
      candidates: [],
    });
  }

  if (candidates.length === 1) {
    const picked = candidates[0];
    await db
      .prepare(`UPDATE companies SET place_id = ?, updated_at = ? WHERE id = ?`)
      .bind(picked.place_id, nowIso(), id)
      .run();

    return c.json({
      matched: true,
      ambiguous: false,
      place_id: picked.place_id,
      candidates,
    });
  }

  return c.json({
    matched: false,
    ambiguous: true,
    place_id: null,
    candidates,
  });
});

phase3Router.post('/companies/:id/places/confirm', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{ place_id?: string }>().catch(() => ({ place_id: undefined }));
  const placeId = typeof body?.place_id === 'string' ? body.place_id.trim() : '';

  if (!placeId) {
    return c.json({ error: 'معرّف place_id مطلوب' }, 400);
  }

  const db = c.env.DB;
  const company = await db
    .prepare(`SELECT id FROM companies WHERE id = ?`)
    .bind(id)
    .first<{ id: string }>();
  if (!company) {
    return c.json({ error: 'الشركة غير موجودة' }, 404);
  }

  await db
    .prepare(`UPDATE companies SET place_id = ?, updated_at = ? WHERE id = ?`)
    .bind(placeId, nowIso(), id)
    .run();

  return c.json({ ok: true, place_id: placeId });
});

phase3Router.post('/companies/:id/places/verify', async (c) => {
  const apiKey = c.env.GOOGLE_PLACES_API_KEY?.trim();
  if (!apiKey) {
    return c.json({ error: 'مفتاح Google Places API غير مضبوط في الخادم' }, 503);
  }

  const id = c.req.param('id');
  const db = c.env.DB;
  const [compRes, contactsRes] = await db.batch([
    db.prepare(`SELECT * FROM companies WHERE id = ?`).bind(id),
    db
      .prepare(
        `SELECT * FROM company_contacts WHERE company_id = ? ORDER BY is_primary DESC, created_at ASC`
      )
      .bind(id),
  ]);

  const company = compRes.results[0] as Company | undefined;
  if (!company) {
    return c.json({ error: 'الشركة غير موجودة' }, 404);
  }

  const body = await c.req.json<{ place_id?: string }>().catch(() => ({ place_id: undefined }));
  const placeId =
    (typeof body?.place_id === 'string' && body.place_id.trim()) ||
    company.place_id?.trim() ||
    '';

  if (!placeId) {
    return c.json({ error: 'لا يوجد Place ID لهذه الشركة — قم بالمطابقة أولاً' }, 400);
  }

  const allowed = await consumeQuota(db, 'places_details');
  if (!allowed) {
    return c.json(
      { error: 'تم الوصول للحد المسموح (quota reached)', quota_reached: true },
      429
    );
  }

  let res: Response;
  try {
    res = await fetch(
      `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?languageCode=ar`,
      {
        method: 'GET',
        headers: {
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask':
            'id,displayName,formattedAddress,nationalPhoneNumber,internationalPhoneNumber,websiteUri,businessStatus,location,regularOpeningHours,rating,userRatingCount',
        },
      }
    );
  } catch {
    return c.json({ error: 'تعذر الاتصال بخدمة Google Places' }, 502);
  }

  if (!res.ok) {
    return c.json({ error: `فشل طلب تفاصيل المكان (${res.status})` }, 502);
  }

  const raw = (await res.json()) as RawGooglePlace;

  // NEVER copy Google name/phone/website/status/hours/rating into D1. Return live details side-by-side only.
  const contacts = contactsRes.results as CompanyContact[];
  const live = {
    id: raw.id ?? placeId,
    displayName: raw.displayName?.text ?? null,
    formattedAddress: raw.formattedAddress ?? null,
    nationalPhoneNumber: raw.nationalPhoneNumber ?? null,
    internationalPhoneNumber: raw.internationalPhoneNumber ?? null,
    websiteUri: raw.websiteUri ?? null,
    businessStatus: raw.businessStatus ?? null,
    rating: typeof raw.rating === 'number' ? raw.rating : null,
    userRatingCount: typeof raw.userRatingCount === 'number' ? raw.userRatingCount : null,
    openingHours: raw.regularOpeningHours
      ? {
          openNow:
            typeof raw.regularOpeningHours.openNow === 'boolean'
              ? raw.regularOpeningHours.openNow
              : null,
          weekdayDescriptions: Array.isArray(raw.regularOpeningHours.weekdayDescriptions)
            ? raw.regularOpeningHours.weekdayDescriptions
            : [],
        }
      : null,
    location:
      typeof raw.location?.latitude === 'number' &&
      typeof raw.location?.longitude === 'number'
        ? { lat: raw.location.latitude, lng: raw.location.longitude }
        : null,
  };

  return c.json({
    place_id: placeId,
    live,
    saved: {
      id: company.id,
      name_display: company.name_display,
      website: company.website,
      lat: company.lat,
      lng: company.lng,
      coords_source: company.coords_source,
      coords_expires_at: company.coords_expires_at,
      phones: contacts.filter((ct) => ct.contact_type === 'phone').map((ct) => ct.value),
      emails: contacts.filter((ct) => ct.contact_type === 'email').map((ct) => ct.value),
    },
  });
});

phase3Router.post('/companies/:id/places/save-coords', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<{ lat?: number; lng?: number }>().catch(() => ({
    lat: undefined,
    lng: undefined,
  }));

  const lat = typeof body?.lat === 'number' ? body.lat : Number.NaN;
  const lng = typeof body?.lng === 'number' ? body.lng : Number.NaN;

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return c.json({ error: 'إحداثيات غير صالحة' }, 400);
  }

  const db = c.env.DB;
  const company = await db
    .prepare(`SELECT id FROM companies WHERE id = ?`)
    .bind(id)
    .first<{ id: string }>();
  if (!company) {
    return c.json({ error: 'الشركة غير موجودة' }, 404);
  }

  const now = nowIso();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

  await db
    .prepare(
      `UPDATE companies
       SET lat = ?, lng = ?, coords_source = 'google_places', coords_expires_at = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(lat, lng, expiresAt, now, id)
    .run();

  return c.json({
    ok: true,
    lat,
    lng,
    coords_source: 'google_places',
    coords_expires_at: expiresAt,
  });
});

// --- Batch Locate Missing Coordinates via Google Places (Pro / Essentials free tiers only) ---
async function readUnmatchedPlaceIds(db: D1Database): Promise<Set<string>> {
  const row = await db
    .prepare(`SELECT value FROM settings WHERE key = 'places_unmatched_ids'`)
    .first<{ value: string }>();
  if (!row?.value) return new Set();
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

async function saveUnmatchedPlaceIds(db: D1Database, ids: Set<string>): Promise<void> {
  const arr = Array.from(ids).slice(-1000);
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('places_unmatched_ids', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(JSON.stringify(arr), nowIso())
    .run();
}

phase3Router.get('/places/locate-stats', async (c) => {
  const db = c.env.DB;
  const now = nowIso();
  const soon = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const monthPrefix = `${getPacificDateStr().slice(0, 7)}-%`;
  const unmatched = await readUnmatchedPlaceIds(db);

  const [countsRes, usageRes] = await db.batch([
    db.prepare(
      `SELECT
         SUM(CASE WHEN company_class != 'excluded' AND COALESCE(access_type, 'unknown') != 'remote_only' AND (lat IS NULL OR lng IS NULL OR (coords_source = 'google_places' AND coords_expires_at <= ?)) THEN 1 ELSE 0 END) AS missing_total,
         SUM(CASE WHEN company_class = 'A' AND COALESCE(access_type, 'unknown') != 'remote_only' AND (lat IS NULL OR lng IS NULL OR (coords_source = 'google_places' AND coords_expires_at <= ?)) THEN 1 ELSE 0 END) AS missing_a,
         SUM(CASE WHEN company_class = 'B' AND COALESCE(access_type, 'unknown') != 'remote_only' AND (lat IS NULL OR lng IS NULL OR (coords_source = 'google_places' AND coords_expires_at <= ?)) THEN 1 ELSE 0 END) AS missing_b,
         SUM(CASE WHEN company_class != 'excluded' AND coords_source = 'google_places' AND coords_expires_at > ? AND coords_expires_at <= ? THEN 1 ELSE 0 END) AS expiring_soon,
         SUM(CASE WHEN company_class != 'excluded' AND place_id IS NOT NULL AND place_id != '' THEN 1 ELSE 0 END) AS with_place_id
       FROM companies`
    ).bind(now, now, now, now, soon),
    db.prepare(
      `SELECT sku, COALESCE(SUM(count), 0) AS total
       FROM api_usage
       WHERE day LIKE ?
       GROUP BY sku`
    ).bind(monthPrefix),
  ]);

  const counts = (countsRes.results[0] ?? {}) as Record<string, number>;
  const usageMap: Record<string, number> = {};
  for (const row of usageRes.results as Array<{ sku: string; total: number }>) {
    usageMap[row.sku] = Number(row.total ?? 0);
  }

  return c.json({
    configured: Boolean(c.env.GOOGLE_PLACES_API_KEY?.trim()),
    missing_total: Number(counts.missing_total ?? 0),
    missing_a: Number(counts.missing_a ?? 0),
    missing_b: Number(counts.missing_b ?? 0),
    expiring_soon: Number(counts.expiring_soon ?? 0),
    with_place_id: Number(counts.with_place_id ?? 0),
    unmatched_cached: unmatched.size,
    monthly_usage: {
      places_text_search_pro: { used: usageMap.places_text_search_pro ?? 0, limit: QUOTA_LIMITS.places_text_search_pro.monthly },
      places_details_essentials: { used: usageMap.places_details_essentials ?? 0, limit: QUOTA_LIMITS.places_details_essentials.monthly },
      places_details: { used: usageMap.places_details ?? 0, limit: QUOTA_LIMITS.places_details.monthly },
    },
  });
});

phase3Router.post('/places/batch-locate', async (c) => {
  const apiKey = c.env.GOOGLE_PLACES_API_KEY?.trim();
  if (!apiKey) {
    return c.json({ error: 'مفتاح Google Places API غير مضبوط في الخادم' }, 503);
  }

  const body = await c
    .req.json<{ limit?: number; only_class_a?: boolean; reset_unmatched?: boolean; refresh_expiring?: boolean }>()
    .catch(() => ({} as { limit?: number; only_class_a?: boolean; reset_unmatched?: boolean; refresh_expiring?: boolean }));

  const limit = Math.max(1, Math.min(15, Number(body.limit ?? 10) || 10));
  const onlyClassA = Boolean(body.only_class_a);
  const refreshExpiring = Boolean(body.refresh_expiring);
  const db = c.env.DB;
  const now = nowIso();
  const soon = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  const unmatched = body.reset_unmatched ? new Set<string>() : await readUnmatchedPlaceIds(db);
  if (body.reset_unmatched) {
    await saveUnmatchedPlaceIds(db, unmatched);
  }

  // Pull a pool larger than limit so we can filter out previously unmatched IDs cleanly (skip remote_only!)
  const classFilter = onlyClassA
    ? `AND company_class = 'A' AND COALESCE(access_type, 'unknown') != 'remote_only'`
    : `AND company_class != 'excluded' AND COALESCE(access_type, 'unknown') != 'remote_only'`;
  const coordCond = refreshExpiring
    ? `(lat IS NULL OR lng IS NULL OR (coords_source = 'google_places' AND coords_expires_at <= ?))`
    : `(lat IS NULL OR lng IS NULL OR (coords_source = 'google_places' AND coords_expires_at <= ?))`;
  const targetRes = await db
    .prepare(
      `SELECT id, name_display, name_en, domain, company_class, district, address, place_id, fit_score
       FROM companies
       WHERE ${coordCond} ${classFilter}
       ORDER BY
         CASE WHEN company_class = 'A' THEN 0 ELSE 1 END,
         CASE WHEN place_id IS NOT NULL AND place_id != '' THEN 0 ELSE 1 END,
         COALESCE(fit_score, 0) DESC
       LIMIT 200`
    )
    .bind(refreshExpiring ? soon : now)
    .all<{
      id: string;
      name_display: string;
      name_en: string | null;
      domain: string | null;
      company_class: string;
      district: string | null;
      address: string | null;
      place_id: string | null;
      fit_score: number | null;
    }>();

  const targets = targetRes.results
    .filter((r) => Boolean(r.place_id) || !unmatched.has(r.id))
    .slice(0, limit);

  if (targets.length === 0) {
    return c.json({
      processed: 0,
      located: 0,
      unmatched: 0,
      closed: 0,
      quota_stopped: false,
      results: [],
    });
  }

  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const dbWrites: D1PreparedStatement[] = [];
  const results: Array<{
    id: string;
    name_display: string;
    status: 'located' | 'refreshed' | 'unmatched' | 'closed' | 'error';
    lat?: number;
    lng?: number;
    reason?: string;
  }> = [];

  let located = 0;
  let unmatchedCount = 0;
  let closedCount = 0;
  let quotaStopped = false;

  for (const co of targets) {
    try {
      // Fast/cheapest path: company already has a permanent place_id -> Essentials (10,000 free/mo)
      if (co.place_id?.trim()) {
        const okQuota = await consumeQuota(db, 'places_details_essentials');
        if (!okQuota) {
          quotaStopped = true;
          break;
        }
        const res = await fetch(
          `https://places.googleapis.com/v1/places/${encodeURIComponent(co.place_id.trim())}`,
          {
            method: 'GET',
            headers: {
              'X-Goog-Api-Key': apiKey,
              'X-Goog-FieldMask': 'id,location',
            },
          }
        );
        if (!res.ok) {
          results.push({ id: co.id, name_display: co.name_display, status: 'error', reason: `HTTP ${res.status}` });
          continue;
        }
        const raw = (await res.json()) as RawGooglePlace;
        const rLat = raw.location?.latitude;
        const rLng = raw.location?.longitude;
        if (typeof rLat === 'number' && typeof rLng === 'number' && isInsideJeddah(rLat, rLng)) {
          dbWrites.push(
            db
              .prepare(
                `UPDATE companies SET lat = ?, lng = ?, coords_source = 'google_places', coords_expires_at = ?, updated_at = ? WHERE id = ?`
              )
              .bind(rLat, rLng, expiresAt, now, co.id)
          );
          located++;
          results.push({ id: co.id, name_display: co.name_display, status: 'refreshed', lat: rLat, lng: rLng });
        } else {
          results.push({ id: co.id, name_display: co.name_display, status: 'unmatched', reason: 'إحداثيات خارج جدة' });
          unmatchedCount++;
        }
        continue;
      }

      // Text Search Pro (5,000 free/mo): prefer clean English/parenthetical alias when available for better Google Maps recall
      const okQuota = await consumeQuota(db, 'places_text_search_pro');
      if (!okQuota) {
        quotaStopped = true;
        break;
      }
      const parenAlias = co.name_display.match(/\(([^)]+)\)/)?.[1]?.trim() ?? '';
      const cleanMain = co.name_display.replace(/\|\|/g, ' ').replace(/\([^)]*\)/g, ' ').trim();
      const queryName =
        parenAlias && /^[A-Za-z0-9\s.&-]+$/.test(parenAlias) && parenAlias.length >= 3
          ? parenAlias
          : co.name_en && /^[A-Za-z0-9\s.&-]+$/.test(co.name_en.trim())
            ? co.name_en.trim()
            : cleanMain || co.name_display;
      const textQuery = [queryName, co.district, 'جدة'].filter(Boolean).join(' ');
      const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask':
            'places.id,places.displayName,places.formattedAddress,places.businessStatus,places.location',
        },
        body: JSON.stringify({
          textQuery,
          languageCode: 'ar',
          regionCode: 'SA',
          maxResultCount: 3,
          locationBias: {
            circle: {
              center: { latitude: 21.5433, longitude: 39.1728 },
              radius: 30000.0,
            },
          },
        }),
      });
      if (!res.ok) {
        results.push({ id: co.id, name_display: co.name_display, status: 'error', reason: `HTTP ${res.status}` });
        continue;
      }
      const data = (await res.json()) as { places?: RawGooglePlace[] };
      const places = data.places ?? [];

      let best: { place: RawGooglePlace; score: number } | null = null;
      for (const p of places) {
        const pLat = p.location?.latitude;
        const pLng = p.location?.longitude;
        if (typeof pLat !== 'number' || typeof pLng !== 'number' || !isInsideJeddah(pLat, pLng)) continue;
        const sc = computePlaceBrandScore(co.name_display, p.displayName?.text ?? '');
        if (!best || sc > best.score) best = { place: p, score: sc };
      }

      if (!best || best.score < 45 || !best.place.id) {
        unmatched.add(co.id);
        unmatchedCount++;
        results.push({
          id: co.id,
          name_display: co.name_display,
          status: 'unmatched',
          reason: places.length === 0 ? 'لا توجد نتيجة في جدة' : 'عدم تطابق الاسم بدقة',
        });
        continue;
      }

      if (best.place.businessStatus === 'CLOSED_PERMANENTLY') {
        closedCount++;
        dbWrites.push(
          db
            .prepare(`UPDATE companies SET place_id = ?, updated_at = ? WHERE id = ?`)
            .bind(best.place.id.trim(), now, co.id)
        );
        results.push({
          id: co.id,
          name_display: co.name_display,
          status: 'closed',
          reason: 'مغلق نهائياً في Google Maps (تم حفظ place_id فقط)',
        });
        continue;
      }

      const bLat = best.place.location!.latitude!;
      const bLng = best.place.location!.longitude!;
      // Store ONLY permanent place_id + temporary (30d) lat/lng. NEVER persist Google text fields.
      dbWrites.push(
        db
          .prepare(
            `UPDATE companies
             SET place_id = ?, lat = ?, lng = ?, coords_source = 'google_places', coords_expires_at = ?, updated_at = ?
             WHERE id = ?`
          )
          .bind(best.place.id.trim(), bLat, bLng, expiresAt, now, co.id)
      );
      located++;
      results.push({
        id: co.id,
        name_display: co.name_display,
        status: 'located',
        lat: bLat,
        lng: bLng,
      });
    } catch {
      results.push({ id: co.id, name_display: co.name_display, status: 'error', reason: 'تعذر الاتصال' });
    }
  }

  if (dbWrites.length > 0) {
    for (let i = 0; i < dbWrites.length; i += 35) {
      await db.batch(dbWrites.slice(i, i + 35));
    }
  }
  await saveUnmatchedPlaceIds(db, unmatched);

  return c.json({
    processed: results.length,
    located,
    unmatched: unmatchedCount,
    closed: closedCount,
    quota_stopped: quotaStopped,
    results,
  });
});

// ============================================================================
// Website Fetch (SSRF-safe, robots.txt-compliant, home + 1 contact page only)
// ============================================================================

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'instance-data',
]);

function isPrivateIpv4(host: string): boolean {
  // Reject integer / hex / octal shorthand IP literals
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return true;

  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) {
    return false;
  }
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => n < 0 || n > 255)) return true;

  const [a, b] = nums;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && (nums[2] === 0 || nums[2] === 2)) return true;
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (!bare.includes(':')) return false;
  if (bare === '::' || bare === '::1') return true;
  if (bare.startsWith('::ffff:')) {
    const mapped = bare.slice('::ffff:'.length);
    return isPrivateIpv4(mapped) || mapped.includes(':');
  }
  if (/^(fc|fd)[0-9a-f]{2}:/.test(bare) || bare.startsWith('fc00:') || bare.startsWith('fd')) {
    return true; // ULA fc00::/7
  }
  if (/^fe[89ab][0-9a-f]:/.test(bare)) return true; // Link-local fe80::/10
  if (bare.startsWith('ff')) return true; // Multicast
  return false;
}

function validatePublicHttpUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return null;
  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return null;
  }

  if (isPrivateIpv4(host) || isPrivateIpv6(host)) {
    return null;
  }

  return parsed;
}

async function safeFetchText(
  url: URL,
  maxBytes = 400_000,
  timeoutMs = 8000
): Promise<{ ok: boolean; status: number; finalUrl: URL; text: string }> {
  let current = url;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const res = await fetch(current.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'ZiyaratBot/1.0 (+public-contact-verification)',
        Accept: 'text/html,text/plain;q=0.9,*/*;q=0.5',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) {
        return { ok: false, status: res.status, finalUrl: current, text: '' };
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(loc, current);
      } catch {
        return { ok: false, status: 400, finalUrl: current, text: '' };
      }
      const validated = validatePublicHttpUrl(nextUrl.toString());
      if (!validated) {
        throw new Error('SSRF_BLOCKED_REDIRECT');
      }
      current = validated;
      continue;
    }

    if (!res.ok) {
      return { ok: false, status: res.status, finalUrl: current, text: '' };
    }

    const buf = await res.arrayBuffer();
    const slice = buf.byteLength > maxBytes ? buf.slice(0, maxBytes) : buf;
    const text = new TextDecoder('utf-8', { fatal: false }).decode(slice);
    return { ok: true, status: res.status, finalUrl: current, text };
  }

  return { ok: false, status: 310, finalUrl: current, text: '' };
}

interface RobotsRules {
  disallow: string[];
  allow: string[];
}

function parseRobotsTxt(robotsText: string): RobotsRules {
  const disallow: string[] = [];
  const allow: string[] = [];
  let inApplicableGroup = false;
  let sawRuleInGroup = false;

  for (const rawLine of robotsText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) {
      if (sawRuleInGroup) {
        inApplicableGroup = false;
        sawRuleInGroup = false;
      }
      continue;
    }

    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const directive = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (directive === 'user-agent') {
      if (sawRuleInGroup) {
        inApplicableGroup = false;
        sawRuleInGroup = false;
      }
      const ua = value.toLowerCase();
      if (ua === '*' || ua === 'ziyaratbot') {
        inApplicableGroup = true;
      }
    } else if (inApplicableGroup) {
      sawRuleInGroup = true;
      if (directive === 'disallow' && value) {
        disallow.push(value);
      } else if (directive === 'allow' && value) {
        allow.push(value);
      }
    }
  }

  return { disallow, allow };
}

function isPathAllowedByRobots(pathname: string, rules: RobotsRules): boolean {
  let longestDisallow = -1;
  let longestAllow = -1;

  for (const rule of rules.disallow) {
    if (pathname.startsWith(rule) && rule.length > longestDisallow) {
      longestDisallow = rule.length;
    }
  }
  for (const rule of rules.allow) {
    if (pathname.startsWith(rule) && rule.length > longestAllow) {
      longestAllow = rule.length;
    }
  }

  if (longestDisallow === -1) return true;
  return longestAllow >= longestDisallow;
}

function findContactLinkFromHome(html: string, baseUrl: URL): URL | null {
  const anchorRegex = /<a\s+[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    const href = match[1].trim();
    const innerText = match[2].replace(/<[^>]+>/g, ' ').trim();
    if (!href || /^(mailto:|tel:|javascript:)/i.test(href)) continue;

    const looksLikeContact =
      /\/(contact|contact-us|contactus|reach-us|get-in-touch)\b/i.test(href) ||
      /(contact\s*us|اتصل\s*بنا|تواصل\s*معنا|التواصل)/i.test(innerText);

    if (!looksLikeContact) continue;

    try {
      const resolved = new URL(href, baseUrl);
      if (resolved.origin === baseUrl.origin && resolved.pathname !== baseUrl.pathname) {
        const safe = validatePublicHttpUrl(resolved.toString());
        if (safe) return safe;
      }
    } catch {
      // ignore invalid href
    }
  }
  return null;
}

function extractTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return null;
  const cleaned = m[1].replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 200) : null;
}

const IGNORED_EMAIL_SUFFIXES = [
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.css', '.js', '.ico', '.woff', '.woff2',
];
const IGNORED_EMAIL_DOMAINS = new Set([
  'example.com', 'example.org', 'sentry.io', 'wixpress.com', 'w3.org',
]);

function extractContactsFromHtml(html: string): {
  phones: Array<{ value: string; phone_type: PhoneType }>;
  emails: string[];
} {
  const phoneMap = new Map<string, PhoneType>();
  const emailSet = new Set<string>();

  // 1. tel: and mailto: links
  for (const m of html.matchAll(/href=["']tel:([^"']+)["']/gi)) {
    const norm = normalizeSaudiPhone(decodeURIComponent(m[1]));
    if (norm && norm.startsWith('+966') && getSaudiPhoneValidation(norm).valid) {
      phoneMap.set(norm, classifySaudiPhone(norm));
    }
  }
  for (const m of html.matchAll(/href=["']mailto:([^"'?]+)/gi)) {
    const em = decodeURIComponent(m[1]).trim().toLowerCase();
    if (isValidCandidateEmail(em)) emailSet.add(em);
  }

  // 2. Visible text (strip scripts/styles/noscript/svg/tags)
  const stripped = html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');

  const phoneRegex =
    /(?<![\d.])(?:\+?966|00966|0)[\s\-()]*(?:5[03456789][\s\-()]*\d{1}[\s\-()]*\d{3}[\s\-()]*\d{4}|1[1-467][\s\-()]*\d{3}[\s\-()]*\d{4}|9200[\s\-()]*\d{5}|800[\s\-()]*\d{7})(?!\d)/g;
  for (const m of stripped.matchAll(phoneRegex)) {
    const norm = normalizeSaudiPhone(m[0]);
    if (norm && norm.startsWith('+966') && getSaudiPhoneValidation(norm).valid) {
      phoneMap.set(norm, classifySaudiPhone(norm));
    }
  }

  const emailRegex = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,12}/g;
  for (const m of stripped.matchAll(emailRegex)) {
    const em = m[0].toLowerCase();
    if (isValidCandidateEmail(em)) emailSet.add(em);
  }

  const phones = Array.from(phoneMap.entries()).map(([value, phone_type]) => ({
    value,
    phone_type,
  }));
  return { phones, emails: Array.from(emailSet) };
}

function isValidCandidateEmail(em: string): boolean {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return false;
  if (IGNORED_EMAIL_SUFFIXES.some((s) => em.endsWith(s))) return false;
  const domain = em.split('@')[1] ?? '';
  if (IGNORED_EMAIL_DOMAINS.has(domain)) return false;
  return true;
}

phase3Router.post('/companies/:id/fetch-website', async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  const company = await db
    .prepare(`SELECT id, website FROM companies WHERE id = ?`)
    .bind(id)
    .first<{ id: string; website: string | null }>();
  if (!company) {
    return c.json({ error: 'الشركة غير موجودة' }, 404);
  }

  const body = await c.req.json<{ url?: string }>().catch(() => ({ url: undefined }));
  const rawUrl =
    (typeof body?.url === 'string' && body.url.trim()) ||
    company.website?.trim() ||
    '';

  if (!rawUrl) {
    return c.json({ error: 'لا يوجد موقع إلكتروني مسجل لهذه الشركة' }, 400);
  }

  const homeUrl = validatePublicHttpUrl(rawUrl);
  if (!homeUrl) {
    return c.json(
      { error: 'الرابط غير صالح أو محظور لأسباب أمنية (SSRF protection)' },
      400
    );
  }

  // Respect robots.txt
  let robotsRules: RobotsRules = { disallow: [], allow: [] };
  try {
    const robotsUrl = new URL('/robots.txt', homeUrl.origin);
    const robotsRes = await safeFetchText(robotsUrl, 64_000, 4000);
    if (robotsRes.ok && robotsRes.text) {
      robotsRules = parseRobotsTxt(robotsRes.text);
    }
  } catch {
    // Missing/unreachable robots.txt -> proceed cautiously
  }

  if (!isPathAllowedByRobots(homeUrl.pathname || '/', robotsRules)) {
    return c.json(
      {
        error: 'الموقع يمنع الجلب الآلي عبر ملف robots.txt',
        blocked_by_robots: true,
      },
      403
    );
  }

  const fetchedUrls: string[] = [];
  let title: string | null = null;
  const phoneMap = new Map<string, PhoneType>();
  const emailSet = new Set<string>();

  // 1. Fetch Home Page
  let homeHtml = '';
  let effectiveHomeUrl = homeUrl;
  try {
    const homeRes = await safeFetchText(homeUrl, 400_000, 8000);
    if (!homeRes.ok) {
      return c.json({ error: `تعذر فتح الموقع (${homeRes.status})` }, 502);
    }
    homeHtml = homeRes.text;
    effectiveHomeUrl = homeRes.finalUrl;
    fetchedUrls.push(effectiveHomeUrl.toString());
    title = extractTitle(homeHtml);
    const homeExtracted = extractContactsFromHtml(homeHtml);
    for (const p of homeExtracted.phones) phoneMap.set(p.value, p.phone_type);
    for (const e of homeExtracted.emails) emailSet.add(e);
  } catch (err) {
    if (err instanceof Error && err.message === 'SSRF_BLOCKED_REDIRECT') {
      return c.json({ error: 'تم حظر إعادة التوجيه لعنوان غير مسموح (SSRF)' }, 400);
    }
    return c.json({ error: 'تعذر الوصول إلى الموقع الإلكتروني' }, 502);
  }

  // 2. Fetch at most ONE contact page (/contact, /contact-us, or contact link from home)
  const linkedContact = findContactLinkFromHome(homeHtml, effectiveHomeUrl);
  const contactCandidates: URL[] = linkedContact
    ? [linkedContact]
    : [
        new URL('/contact', effectiveHomeUrl.origin),
        new URL('/contact-us', effectiveHomeUrl.origin),
      ];

  for (const contactUrl of contactCandidates) {
    if (!isPathAllowedByRobots(contactUrl.pathname, robotsRules)) {
      continue;
    }
    try {
      const contactRes = await safeFetchText(contactUrl, 400_000, 6000);
      if (contactRes.ok && contactRes.text) {
        fetchedUrls.push(contactRes.finalUrl.toString());
        const extracted = extractContactsFromHtml(contactRes.text);
        for (const p of extracted.phones) phoneMap.set(p.value, p.phone_type);
        for (const e of extracted.emails) emailSet.add(e);
        break; // Strictly ONE contact page max
      }
    } catch {
      // ignore failed contact page fetch
    }
  }

  // Return candidates for user review BEFORE saving (do NOT auto-save to D1)
  return c.json({
    url: effectiveHomeUrl.toString(),
    title,
    fetched_urls: fetchedUrls,
    phones: Array.from(phoneMap.entries()).map(([value, phone_type]) => ({
      value,
      phone_type,
    })),
    emails: Array.from(emailSet),
    robots_checked: true,
  });
});

// ============================================================================
// Deduplication — Candidates, Dismiss, Fake-Phone Cleanup & Atomic Merge
// ============================================================================

type DedupReason =
  | 'cr_number'
  | 'domain'
  | 'brand_domain'
  | 'name_proximity'
  | 'phone'
  | 'fuzzy_name';

const REASON_LABELS: Record<DedupReason, string> = {
  cr_number: 'سجل تجاري متطابق',
  domain: 'دومين متطابق',
  brand_domain: 'نطاق العلامة التجارية متطابق',
  name_proximity: 'اسم وقرب جغرافي (<150م)',
  phone: 'رقم هاتف متطابق',
  fuzzy_name: 'تشابه اسم الشركة (بعد إزالة الصفات القانونية)',
};

const REASON_PRIORITY: Record<DedupReason, number> = {
  cr_number: 1,
  domain: 2,
  brand_domain: 3,
  name_proximity: 4,
  phone: 5,
  fuzzy_name: 6,
};

const LEGAL_SUFFIX_RE = /\b(شركه|شركة|مؤسسه|مؤسسة|مجموعة|مجموعه|ذ\s*م\s*م|ذ\.م\.م|المحدودة|المحدوده|القابضة|القابضه|التقنية|لتقنية|للمعلومات|المعلومات|التجارية|llc|ltd|limited|co|company|inc|corp|corporation|est|group|holdings?)\b/gi;

function stripLegalName(norm: string): string {
  const tokens = norm
    .replace(LEGAL_SUFFIX_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  // Deduplicate repeated halves caused by name_ar + name_en having identical text
  const half = Math.floor(tokens.length / 2);
  if (tokens.length >= 2 && tokens.length % 2 === 0 && tokens.slice(0, half).join(' ') === tokens.slice(half).join(' ')) {
    return tokens.slice(0, half).join(' ');
  }
  return tokens.join(' ');
}

const SUBDOMAIN_NOISE = new Set(['www', 'en', 'ar', 'app', 'portal', 'jobs', 'careers', 'blog', 'mail', 'info', 'm']);
const SECOND_LEVEL_TLDS = new Set(['com', 'net', 'org', 'co', 'edu', 'gov', 'sa']);

function extractBrandDomain(rawDomain: string | null | undefined): string | null {
  if (!rawDomain) return null;
  const clean = rawDomain.trim().toLowerCase().replace(/^www\./, '');
  const parts = clean.split('.').filter(Boolean);
  if (parts.length < 2) return null;
  // Drop known subdomain prefixes (en.coreconcept.sa -> coreconcept.sa)
  while (parts.length > 2 && SUBDOMAIN_NOISE.has(parts[0])) {
    parts.shift();
  }
  // Drop trailing TLD segments (kgulfhosting.com.sa -> kgulfhosting, bilytica.sa -> bilytica)
  let rootParts = [...parts];
  if (rootParts.length >= 3 && SECOND_LEVEL_TLDS.has(rootParts[rootParts.length - 2])) {
    rootParts = rootParts.slice(0, -2);
  } else {
    rootParts = rootParts.slice(0, -1);
  }
  const brand = rootParts[rootParts.length - 1] ?? '';
  if (brand.length < 5) return null;
  return brand;
}

const DISMISSED_PAIRS_KEY = 'dedup_dismissed_pairs';

async function loadDismissedPairs(db: D1Database): Promise<Set<string>> {
  const row = await db
    .prepare(`SELECT value FROM settings WHERE key = ?`)
    .bind(DISMISSED_PAIRS_KEY)
    .first<{ value: string }>();
  if (!row?.value) return new Set();
  try {
    const arr = JSON.parse(row.value);
    if (Array.isArray(arr)) {
      return new Set(arr.filter((v): v is string => typeof v === 'string'));
    }
  } catch {
    // ignore malformed setting
  }
  return new Set();
}

function makePairKey(idA: string, idB: string): string {
  return idA < idB ? `${idA}|${idB}` : `${idB}|${idA}`;
}

const PIPELINE_RANK: Record<string, number> = {
  new: 0,
  called: 1,
  visit_scheduled: 2,
  visited: 3,
  follow_up: 4,
};

const HIRING_RANK: Record<string, number> = {
  none: 0,
  dormant: 1,
  rejected: 2,
  interview: 3,
  tech_test: 4,
  offer: 5,
  hired: 6,
};

function mergeCommaUnique(a: string | null | undefined, b: string | null | undefined): string | null {
  const seen = new Map<string, string>();
  for (const src of [a, b]) {
    if (!src) continue;
    for (const part of src.split(',')) {
      const t = part.trim();
      if (!t) continue;
      const k = t.toLowerCase();
      if (!seen.has(k)) seen.set(k, t);
    }
  }
  return seen.size > 0 ? Array.from(seen.values()).join(', ') : null;
}

interface DedupPhoneInfo {
  value: string;
  phone_type: string;
  valid: boolean;
  invalid_reason: string | null;
}

interface DedupCompanyRow {
  id: string;
  name_display: string;
  name_normalized: string;
  company_class: string;
  category?: string | null;
  specialty?: string | null;
  district: string | null;
  address: string | null;
  cr_number: string | null;
  domain: string | null;
  website: string | null;
  careers_url?: string | null;
  detected_tech_stack?: string | null;
  has_developers?: string | null;
  hiring_signal?: string | null;
  hiring_stage?: string | null;
  fit_score?: number | null;
  source_type?: string | null;
  source_url?: string | null;
  notes_preview?: string | null;
  lat: number | null;
  lng: number | null;
  pipeline_status: string;
  updated_at: string;
  primary_phone?: string | null;
  phones?: DedupPhoneInfo[];
  emails?: string[];
  contacts_count?: number;
  calls_count?: number;
  visits_count?: number;
  messages_count?: number;
  interviews_count?: number;
  richness_score?: number;
}

phase3Router.get('/dedup/candidates', async (c) => {
  const db = c.env.DB;

  const [companiesRes, contactsRes, statsRes, dismissedRes] = await db.batch([
    db.prepare(
      `SELECT id, name_display, name_normalized, company_class, category, specialty,
              district, address, cr_number, domain, website, careers_url,
              detected_tech_stack, has_developers, hiring_signal, hiring_stage,
              fit_score, source_type, source_url,
              SUBSTR(COALESCE(notes, ''), 1, 140) AS notes_preview,
              lat, lng, pipeline_status, updated_at
       FROM companies
       ORDER BY updated_at DESC
       LIMIT 2000`
    ),
    db.prepare(
      `SELECT company_id, contact_type, value, phone_type FROM company_contacts
       ORDER BY is_primary DESC, created_at ASC`
    ),
    db.prepare(
      `SELECT id,
        (SELECT COUNT(*) FROM company_contacts cc WHERE cc.company_id = companies.id) as contacts_count,
        (SELECT COUNT(*) FROM calls cl WHERE cl.company_id = companies.id) as calls_count,
        (SELECT COUNT(*) FROM visits v WHERE v.company_id = companies.id) as visits_count,
        (SELECT COUNT(*) FROM messages m WHERE m.company_id = companies.id) as messages_count,
        (SELECT COUNT(*) FROM interviews iv WHERE iv.company_id = companies.id) as interviews_count
       FROM companies
       LIMIT 2000`
    ),
    db.prepare(`SELECT value FROM settings WHERE key = ?`).bind(DISMISSED_PAIRS_KEY),
  ]);

  const dismissedSet = new Set<string>();
  const rawDismissed = (dismissedRes.results[0] as { value?: string } | undefined)?.value;
  if (rawDismissed) {
    try {
      const parsed = JSON.parse(rawDismissed);
      if (Array.isArray(parsed)) {
        for (const k of parsed) {
          if (typeof k === 'string') dismissedSet.add(k);
        }
      }
    } catch {
      // ignore malformed setting
    }
  }

  const countMap = new Map<
    string,
    { contacts: number; calls: number; visits: number; messages: number; interviews: number }
  >();
  for (const s of statsRes.results as Array<{
    id: string;
    contacts_count: number;
    calls_count: number;
    visits_count: number;
    messages_count: number;
    interviews_count: number;
  }>) {
    countMap.set(s.id, {
      contacts: Number(s.contacts_count ?? 0),
      calls: Number(s.calls_count ?? 0),
      visits: Number(s.visits_count ?? 0),
      messages: Number(s.messages_count ?? 0),
      interviews: Number(s.interviews_count ?? 0),
    });
  }

  const allContacts = contactsRes.results as Array<{
    company_id: string;
    contact_type: string;
    value: string;
    phone_type: string | null;
  }>;
  const phonesByCompany = new Map<string, DedupPhoneInfo[]>();
  const emailsByCompany = new Map<string, string[]>();
  const fakePhoneCounts = new Map<string, { value: string; reason: string; count: number; company_ids: Set<string> }>();

  for (const row of allContacts) {
    if (row.contact_type === 'phone') {
      const norm = normalizeSaudiPhone(row.value) ?? row.value.trim();
      const validation = getSaudiPhoneValidation(norm);
      const pType = validation.valid ? classifySaudiPhone(norm) : 'other';
      const list = phonesByCompany.get(row.company_id) ?? [];
      list.push({
        value: row.value,
        phone_type: pType,
        valid: validation.valid,
        invalid_reason: validation.reason,
      });
      phonesByCompany.set(row.company_id, list);

      if (!validation.valid) {
        const entry = fakePhoneCounts.get(norm) ?? {
          value: norm,
          reason: validation.reason ?? 'رقم غير صالح',
          count: 0,
          company_ids: new Set<string>(),
        };
        if (!entry.company_ids.has(row.company_id)) {
          entry.company_ids.add(row.company_id);
          entry.count++;
        }
        fakePhoneCounts.set(norm, entry);
      }
    } else if (row.contact_type === 'email') {
      const list = emailsByCompany.get(row.company_id) ?? [];
      if (list.length < 2) list.push(row.value);
      emailsByCompany.set(row.company_id, list);
    }
  }

  const companies = (companiesRes.results as DedupCompanyRow[]).map((co) => {
    const phs = phonesByCompany.get(co.id) ?? [];
    const validPhs = phs.filter((p) => p.valid);
    const mobileFirst = validPhs.find((p) => p.phone_type === 'mobile') ?? validPhs[0] ?? null;
    const cnt = countMap.get(co.id) ?? {
      contacts: 0,
      calls: 0,
      visits: 0,
      messages: 0,
      interviews: 0,
    };
    const richness =
      (co.company_class === 'A' ? 3 : 0) +
      (co.cr_number ? 3 : 0) +
      (co.domain ? 2 : 0) +
      (co.district ? 1 : 0) +
      (co.careers_url ? 2 : 0) +
      (co.lat !== null && co.lng !== null ? 2 : 0) +
      validPhs.length +
      (emailsByCompany.get(co.id)?.length ?? 0) +
      cnt.calls * 3 +
      cnt.visits * 4 +
      cnt.interviews * 5;
    return {
      ...co,
      primary_phone: mobileFirst?.value ?? null,
      phones: phs.slice(0, 4),
      emails: emailsByCompany.get(co.id) ?? [],
      contacts_count: cnt.contacts,
      calls_count: cnt.calls,
      visits_count: cnt.visits,
      messages_count: cnt.messages,
      interviews_count: cnt.interviews,
      richness_score: richness,
    };
  });
  const byId = new Map<string, DedupCompanyRow>();
  for (const co of companies) byId.set(co.id, co);

  const seenPairs = new Set<string>();
  const allCandidates: Array<{
    reason: DedupReason;
    reason_label: string;
    match_value: string;
    phone_type?: string | null;
    distance_m: number | null;
    recommended_keep_id: string;
    company_a: DedupCompanyRow;
    company_b: DedupCompanyRow;
  }> = [];

  const addPair = (
    a: DedupCompanyRow,
    b: DedupCompanyRow,
    reason: DedupReason,
    matchValue: string,
    distanceM: number | null = null,
    phoneType: string | null = null
  ) => {
    if (a.id === b.id) return;
    const key = makePairKey(a.id, b.id);
    if (seenPairs.has(key) || dismissedSet.has(key)) return;
    seenPairs.add(key);
    const keepId = (b.richness_score ?? 0) > (a.richness_score ?? 0) ? b.id : a.id;
    allCandidates.push({
      reason,
      reason_label: REASON_LABELS[reason],
      match_value: matchValue,
      phone_type: phoneType,
      distance_m: distanceM,
      recommended_keep_id: keepId,
      company_a: a,
      company_b: b,
    });
  };

  // 1. Exact CR number
  const byCr = new Map<string, DedupCompanyRow[]>();
  for (const co of companies) {
    const cr = co.cr_number?.trim();
    if (!cr || cr.length < 6) continue;
    const list = byCr.get(cr) ?? [];
    list.push(co);
    byCr.set(cr, list);
  }
  for (const [cr, group] of byCr.entries()) {
    if (group.length >= 5) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        addPair(group[i], group[j], 'cr_number', cr);
      }
    }
  }

  const SHARED_HOSTS = new Set([
    'linkedin.com', 'facebook.com', 'instagram.com', 'twitter.com', 'x.com',
    'youtube.com', 'tiktok.com', 'google.com', 'maps.google.com', 'goo.gl',
    'github.com', 'gitlab.com', 'linktr.ee', 'wa.me', 'api.whatsapp.com',
    'notion.so', 'notion.site', 'medium.com', 'behance.net', 'dribbble.com',
    'apple.com', 'apps.apple.com', 'play.google.com', 't.me', 'bit.ly',
  ]);
  const isSharedHost = (dom: string) => {
    const clean = dom.replace(/^www\./, '').toLowerCase();
    return SHARED_HOSTS.has(clean) || Array.from(SHARED_HOSTS).some((h) => clean.endsWith(`.${h}`));
  };

  // 2. Exact domain (skip shared social/link-tree hosts)
  const byDomain = new Map<string, DedupCompanyRow[]>();
  for (const co of companies) {
    const dom = co.domain?.trim().toLowerCase();
    if (!dom || isSharedHost(dom)) continue;
    const list = byDomain.get(dom) ?? [];
    list.push(co);
    byDomain.set(dom, list);
  }
  for (const [dom, group] of byDomain.entries()) {
    if (group.length >= 5) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        addPair(group[i], group[j], 'domain', dom);
      }
    }
  }

  // 3. Brand root domain (e.g. kgulfhosting.com / kgulfhosting.sa, en.coreconcept.sa / coreconcept.sa)
  const byBrand = new Map<string, DedupCompanyRow[]>();
  for (const co of companies) {
    const dom = co.domain?.trim().toLowerCase();
    if (!dom || isSharedHost(dom)) continue;
    const brand = extractBrandDomain(dom);
    if (!brand) continue;
    const list = byBrand.get(brand) ?? [];
    list.push(co);
    byBrand.set(brand, list);
  }
  for (const [brand, group] of byBrand.entries()) {
    if (group.length < 2 || group.length >= 5) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        addPair(group[i], group[j], 'brand_domain', `${group[i].domain} ↔ ${group[j].domain}`);
      }
    }
    void brand;
  }

  // 4. name_normalized + proximity (< 150m)
  const byName = new Map<string, DedupCompanyRow[]>();
  for (const co of companies) {
    const nm = stripLegalName(co.name_normalized?.trim() ?? '');
    if (!nm || nm.length < 4) continue;
    const list = byName.get(nm) ?? [];
    list.push(co);
    byName.set(nm, list);
  }
  for (const [nm, group] of byName.entries()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];
        if (
          a.lat !== null &&
          a.lng !== null &&
          b.lat !== null &&
          b.lng !== null
        ) {
          const distKm = haversineKm(a.lat, a.lng, b.lat, b.lng);
          if (distKm < 0.15) {
            addPair(a, b, 'name_proximity', nm, Math.round(distKm * 1000));
          }
        }
      }
    }
  }

  // 5. VALID real Saudi phone only (skip fake/placeholder/051/052/shared>=4 numbers)
  const byPhone = new Map<string, DedupCompanyRow[]>();
  for (const row of allContacts) {
    if (row.contact_type !== 'phone') continue;
    const co = byId.get(row.company_id);
    if (!co) continue;
    const norm = normalizeSaudiPhone(row.value) ?? row.value.trim();
    if (!norm || !getSaudiPhoneValidation(norm).valid) continue;
    const list = byPhone.get(norm) ?? [];
    if (!list.some((x) => x.id === co.id)) list.push(co);
    byPhone.set(norm, list);
  }
  for (const [phone, group] of byPhone.entries()) {
    if (group.length < 2 || group.length >= 4) continue;
    const pType = classifySaudiPhone(phone);
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        addPair(group[i], group[j], 'phone', phone, null, pType);
      }
    }
  }

  // 6. Core name after stripping legal suffixes (when same district or no coords on one side)
  for (const [core, group] of byName.entries()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];
        const sameDistrict = Boolean(a.district && b.district && a.district === b.district);
        const missingCoords = a.lat === null || b.lat === null;
        if (sameDistrict || missingCoords) {
          addPair(a, b, 'fuzzy_name', core);
        }
      }
    }
  }

  allCandidates.sort((x, y) => REASON_PRIORITY[x.reason] - REASON_PRIORITY[y.reason]);
  const truncated = allCandidates.length > 60;
  const candidates = allCandidates.slice(0, 60);

  const ignoredFakePhones = Array.from(fakePhoneCounts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 40)
    .map((x) => ({ value: x.value, reason: x.reason, companies_count: x.count }));

  return c.json({
    candidates,
    total: candidates.length,
    total_raw: allCandidates.length,
    truncated,
    dismissed_count: dismissedSet.size,
    ignored_fake_phones: ignoredFakePhones,
    fake_phones_total_companies: Array.from(fakePhoneCounts.values()).reduce((s, x) => s + x.count, 0),
  });
});

phase3Router.post('/dedup/dismiss', async (c) => {
  const body = await c.req
    .json<{ id_a?: string; id_b?: string }>()
    .catch(() => ({ id_a: undefined, id_b: undefined }));
  const idA = typeof body?.id_a === 'string' ? body.id_a.trim() : '';
  const idB = typeof body?.id_b === 'string' ? body.id_b.trim() : '';
  if (!idA || !idB || idA === idB) {
    return c.json({ error: 'معرّفا الشركتين مطلوبان' }, 400);
  }
  const db = c.env.DB;
  const dismissed = await loadDismissedPairs(db);
  dismissed.add(makePairKey(idA, idB));
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(DISMISSED_PAIRS_KEY, JSON.stringify(Array.from(dismissed)), nowIso())
    .run();
  return c.json({ ok: true, dismissed_count: dismissed.size });
});

phase3Router.post('/dedup/delete-phone', async (c) => {
  const body = await c.req
    .json<{ value?: string; company_ids?: string[]; purge_all_invalid?: boolean }>()
    .catch(() => ({ value: undefined, company_ids: undefined, purge_all_invalid: false }));
  const db = c.env.DB;

  if (body?.purge_all_invalid) {
    const phonesRes = await db
      .prepare(`SELECT id, value FROM company_contacts WHERE contact_type = 'phone'`)
      .all<{ id: string; value: string }>();
    const badIds = phonesRes.results
      .filter((r) => !getSaudiPhoneValidation(r.value).valid)
      .map((r) => r.id);
    if (badIds.length === 0) {
      return c.json({ ok: true, deleted: 0 });
    }
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < badIds.length; i += 80) {
      const chunk = badIds.slice(i, i + 80);
      const ph = chunk.map(() => '?').join(',');
      stmts.push(
        db
          .prepare(`DELETE FROM company_contacts WHERE id IN (${ph})`)
          .bind(...chunk)
      );
    }
    for (let i = 0; i < stmts.length; i += 20) {
      await db.batch(stmts.slice(i, i + 20));
    }
    return c.json({ ok: true, deleted: badIds.length });
  }

  const rawValue = typeof body?.value === 'string' ? body.value.trim() : '';
  if (!rawValue) return c.json({ error: 'رقم الهاتف مطلوب' }, 400);
  const normValue = normalizeSaudiPhone(rawValue) ?? rawValue;
  const companyIds = Array.isArray(body?.company_ids)
    ? body.company_ids.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 50)
    : [];

  let result: D1Result;
  if (companyIds.length > 0) {
    const ph = companyIds.map(() => '?').join(',');
    result = await db
      .prepare(
        `DELETE FROM company_contacts
         WHERE contact_type = 'phone' AND value IN (?, ?) AND company_id IN (${ph})`
      )
      .bind(rawValue, normValue, ...companyIds)
      .run();
  } else {
    result = await db
      .prepare(
        `DELETE FROM company_contacts WHERE contact_type = 'phone' AND value IN (?, ?)`
      )
      .bind(rawValue, normValue)
      .run();
  }
  return c.json({ ok: true, deleted: result.meta?.changes ?? 0 });
});

phase3Router.delete('/dedup/company/:id', async (c) => {
  const id = c.req.param('id').trim();
  if (!id) return c.json({ error: 'معرّف الشركة مطلوب' }, 400);
  const db = c.env.DB;
  const counts = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM calls WHERE company_id = ?) AS calls,
         (SELECT COUNT(*) FROM visits WHERE company_id = ?) AS visits,
         (SELECT COUNT(*) FROM interviews WHERE company_id = ?) AS interviews,
         (SELECT COUNT(*) FROM messages WHERE company_id = ?) AS messages`
    )
    .bind(id, id, id, id)
    .first<{ calls: number; visits: number; interviews: number; messages: number }>();

  const totalActivity =
    Number(counts?.calls ?? 0) +
    Number(counts?.visits ?? 0) +
    Number(counts?.interviews ?? 0) +
    Number(counts?.messages ?? 0);

  if (totalActivity > 0) {
    return c.json(
      { error: 'لا يمكن حذف شركة لها مكالمات أو زيارات أو مقابلات أو رسائل مسجلة' },
      409
    );
  }
  const del = await db.prepare(`DELETE FROM companies WHERE id = ?`).bind(id).run();
  if ((del.meta?.changes ?? 0) === 0) {
    return c.json({ error: 'الشركة غير موجودة' }, 404);
  }
  return c.json({ ok: true, deleted_id: id });
});

phase3Router.post('/dedup/merge', async (c) => {
  const body = await c.req
    .json<{ keep_id?: string; merge_id?: string }>()
    .catch(() => ({ keep_id: undefined, merge_id: undefined }));

  const keepId = typeof body?.keep_id === 'string' ? body.keep_id.trim() : '';
  const mergeId = typeof body?.merge_id === 'string' ? body.merge_id.trim() : '';

  if (!keepId || !mergeId || keepId === mergeId) {
    return c.json({ error: 'معرّفا الشركتين مطلوبان ويجب أن يكونا مختلفين' }, 400);
  }

  const db = c.env.DB;
  const [keepRes, mergeRes, keepContactsRes, mergeContactsRes] = await db.batch([
    db.prepare(`SELECT * FROM companies WHERE id = ?`).bind(keepId),
    db.prepare(`SELECT * FROM companies WHERE id = ?`).bind(mergeId),
    db.prepare(`SELECT * FROM company_contacts WHERE company_id = ?`).bind(keepId),
    db.prepare(`SELECT * FROM company_contacts WHERE company_id = ?`).bind(mergeId),
  ]);

  const keep = keepRes.results[0] as Company | undefined;
  const merge = mergeRes.results[0] as Company | undefined;
  if (!keep || !merge) {
    return c.json({ error: 'إحدى الشركتين غير موجودة' }, 404);
  }

  const now = nowIso();
  const stmts: D1PreparedStatement[] = [];
  let contactsCopied = 0;
  let contactsEnriched = 0;

  // 1. Smart contact merge (no lost owner_name, owner_role, whatsapp_consent, linkedin_url!)
  const keepContactsByKey = new Map<string, CompanyContact>();
  for (const kc of keepContactsRes.results as CompanyContact[]) {
    keepContactsByKey.set(`${kc.contact_type}:${kc.value.toLowerCase()}`, kc);
  }

  const contactIdRemap = new Map<string, string>();
  for (const mc of mergeContactsRes.results as CompanyContact[]) {
    const key = `${mc.contact_type}:${mc.value.toLowerCase()}`;
    const existing = keepContactsByKey.get(key);
    if (existing) {
      contactIdRemap.set(mc.id, existing.id);
      const needsEnrich =
        (!existing.owner_name && mc.owner_name) ||
        (!existing.owner_role && mc.owner_role) ||
        (!existing.linkedin_url && mc.linkedin_url) ||
        (existing.whatsapp_consent !== 1 && mc.whatsapp_consent === 1);
      if (needsEnrich) {
        contactsEnriched++;
        stmts.push(
          db
            .prepare(
              `UPDATE company_contacts SET
                owner_name = COALESCE(NULLIF(owner_name, ''), ?),
                owner_role = COALESCE(NULLIF(owner_role, ''), ?),
                linkedin_url = COALESCE(NULLIF(linkedin_url, ''), ?),
                whatsapp_consent = CASE WHEN whatsapp_consent = 1 OR ? = 1 THEN 1 ELSE 0 END,
                whatsapp_consent_at = COALESCE(whatsapp_consent_at, ?),
                last_verified = COALESCE(last_verified, ?),
                updated_at = ?
               WHERE id = ?`
            )
            .bind(
              mc.owner_name,
              mc.owner_role,
              mc.linkedin_url ?? null,
              mc.whatsapp_consent,
              mc.whatsapp_consent_at,
              mc.last_verified,
              now,
              existing.id
            )
        );
      }
    } else {
      const newContactId = crypto.randomUUID();
      contactIdRemap.set(mc.id, newContactId);
      contactsCopied++;
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO company_contacts (
              id, company_id, contact_type, value, phone_type, owner_name, owner_role,
              linkedin_url, is_primary, whatsapp_consent, whatsapp_consent_at,
              source_type, source_url, fetched_at, last_verified, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            newContactId,
            keepId,
            mc.contact_type,
            mc.value,
            mc.phone_type,
            mc.owner_name,
            mc.owner_role,
            mc.linkedin_url ?? null,
            mc.whatsapp_consent,
            mc.whatsapp_consent_at,
            mc.source_type,
            mc.source_url,
            mc.fetched_at,
            mc.last_verified,
            mc.created_at,
            now
          )
      );
    }
  }

  // 2. Remap contact_id references before deleting merge company so nothing becomes NULL
  for (const [oldCid, newCid] of contactIdRemap.entries()) {
    stmts.push(
      db.prepare(`UPDATE calls SET contact_id = ? WHERE contact_id = ?`).bind(newCid, oldCid),
      db.prepare(`UPDATE visits SET contact_id = ? WHERE contact_id = ?`).bind(newCid, oldCid),
      db.prepare(`UPDATE messages SET contact_id = ? WHERE contact_id = ?`).bind(newCid, oldCid)
    );
  }

  // 3. Reassign ALL activity tables (including interviews & cv_views!) to keep_id
  stmts.push(
    db.prepare(`UPDATE calls SET company_id = ? WHERE company_id = ?`).bind(keepId, mergeId),
    db.prepare(`UPDATE visits SET company_id = ? WHERE company_id = ?`).bind(keepId, mergeId),
    db.prepare(`UPDATE messages SET company_id = ? WHERE company_id = ?`).bind(keepId, mergeId),
    db.prepare(`UPDATE interviews SET company_id = ? WHERE company_id = ?`).bind(keepId, mergeId),
    db.prepare(`UPDATE cv_views SET company_id = ? WHERE company_id = ?`).bind(keepId, mergeId)
  );

  // 4. Smart field merge — keep the richest/highest-rank value for every column
  const mergedNotes =
    keep.notes && merge.notes && keep.notes.trim() !== merge.notes.trim()
      ? `${keep.notes}\n---\n${merge.notes}`
      : keep.notes || merge.notes || null;

  const nextClass =
    keep.company_class === 'A' || merge.company_class === 'A'
      ? 'A'
      : keep.company_class === 'B' || merge.company_class === 'B'
        ? 'B'
        : keep.company_class;

  const nextPipeline =
    (PIPELINE_RANK[merge.pipeline_status] ?? 0) > (PIPELINE_RANK[keep.pipeline_status] ?? 0)
      ? merge.pipeline_status
      : keep.pipeline_status;

  const keepHiring = keep.hiring_stage ?? 'none';
  const mergeHiring = merge.hiring_stage ?? 'none';
  const nextHiring =
    (HIRING_RANK[mergeHiring] ?? 0) > (HIRING_RANK[keepHiring] ?? 0) ? mergeHiring : keepHiring;

  const nextHasDev =
    keep.has_developers === 'yes' || merge.has_developers === 'yes'
      ? 'yes'
      : keep.has_developers === 'unknown'
        ? merge.has_developers
        : keep.has_developers;

  const nextHiringSignal =
    keep.hiring_signal === 'active' || merge.hiring_signal === 'active'
      ? 'active'
      : keep.hiring_signal && keep.hiring_signal !== 'unknown'
        ? keep.hiring_signal
        : merge.hiring_signal ?? 'unknown';

  const nextAccessType =
    keep.access_type && keep.access_type !== 'unknown'
      ? keep.access_type
      : merge.access_type ?? 'unknown';

  const nextTechStack = mergeCommaUnique(keep.detected_tech_stack, merge.detected_tech_stack);
  const nextReferredBy = mergeCommaUnique(keep.referred_by, merge.referred_by);
  const nextFitScore =
    keep.fit_score !== null && keep.fit_score !== undefined && merge.fit_score !== null && merge.fit_score !== undefined
      ? Math.max(keep.fit_score, merge.fit_score)
      : (keep.fit_score ?? merge.fit_score ?? null);
  const nextHasMobileApp = keep.has_mobile_app || merge.has_mobile_app ? 1 : 0;

  const nextLat = keep.lat ?? merge.lat;
  const nextLng = keep.lng ?? merge.lng;
  const nextCoordsSource = keep.lat !== null ? keep.coords_source : merge.coords_source;
  const nextCoordsExpires = keep.lat !== null ? keep.coords_expires_at : merge.coords_expires_at;

  const nextLastContact =
    keep.last_contact_at && merge.last_contact_at
      ? keep.last_contact_at > merge.last_contact_at
        ? keep.last_contact_at
        : merge.last_contact_at
      : keep.last_contact_at || merge.last_contact_at || null;

  const nextFollowUp =
    keep.next_follow_up_at && merge.next_follow_up_at
      ? keep.next_follow_up_at < merge.next_follow_up_at
        ? keep.next_follow_up_at
        : merge.next_follow_up_at
      : keep.next_follow_up_at || merge.next_follow_up_at || null;

  stmts.push(
    db
      .prepare(
        `UPDATE companies SET
          name_ar = COALESCE(NULLIF(name_ar, ''), ?),
          name_en = COALESCE(NULLIF(name_en, ''), ?),
          company_class = ?,
          pipeline_status = ?,
          hiring_stage = ?,
          access_type = ?,
          work_hours = COALESCE(NULLIF(work_hours, ''), ?),
          careers_url = COALESCE(NULLIF(careers_url, ''), ?),
          application_url = COALESCE(NULLIF(application_url, ''), ?),
          referred_by = ?,
          detected_tech_stack = ?,
          hiring_signal = ?,
          hub_building = COALESCE(NULLIF(hub_building, ''), ?),
          fit_score = ?,
          score_reason = COALESCE(NULLIF(score_reason, ''), ?),
          ats_platform = COALESCE(NULLIF(ats_platform, ''), ?),
          linkedin_url = COALESCE(NULLIF(linkedin_url, ''), ?),
          whatsapp_url = COALESCE(NULLIF(whatsapp_url, ''), ?),
          has_mobile_app = ?,
          engineering_proof = COALESCE(NULLIF(engineering_proof, ''), ?),
          category = COALESCE(NULLIF(category, ''), ?),
          specialty = COALESCE(NULLIF(specialty, ''), ?),
          cr_number = COALESCE(NULLIF(cr_number, ''), ?),
          district = COALESCE(NULLIF(district, ''), ?),
          address = COALESCE(NULLIF(address, ''), ?),
          lat = ?,
          lng = ?,
          coords_source = ?,
          coords_expires_at = ?,
          website = COALESCE(NULLIF(website, ''), ?),
          domain = COALESCE(NULLIF(domain, ''), ?),
          place_id = COALESCE(NULLIF(place_id, ''), ?),
          has_developers = ?,
          do_not_contact = CASE WHEN do_not_contact = 1 OR ? = 1 THEN 1 ELSE 0 END,
          notes = ?,
          last_contact_at = ?,
          next_follow_up_at = ?,
          updated_at = ?
         WHERE id = ?`
      )
      .bind(
        merge.name_ar,
        merge.name_en,
        nextClass,
        nextPipeline,
        nextHiring,
        nextAccessType,
        merge.work_hours ?? null,
        merge.careers_url ?? null,
        merge.application_url ?? null,
        nextReferredBy,
        nextTechStack,
        nextHiringSignal,
        merge.hub_building ?? null,
        nextFitScore,
        merge.score_reason ?? null,
        merge.ats_platform ?? null,
        merge.linkedin_url ?? null,
        merge.whatsapp_url ?? null,
        nextHasMobileApp,
        merge.engineering_proof ?? null,
        merge.category,
        merge.specialty,
        merge.cr_number,
        merge.district,
        merge.address,
        nextLat,
        nextLng,
        nextCoordsSource,
        nextCoordsExpires,
        merge.website,
        merge.domain,
        merge.place_id,
        nextHasDev,
        merge.do_not_contact ? 1 : 0,
        mergedNotes,
        nextLastContact,
        nextFollowUp,
        now,
        keepId
      )
  );

  // 5. Delete merge_id (cascades only leftover empty duplicate contacts)
  stmts.push(db.prepare(`DELETE FROM companies WHERE id = ?`).bind(mergeId));

  for (let i = 0; i < stmts.length; i += 40) {
    await db.batch(stmts.slice(i, i + 40));
  }

  const updatedKeep = await db
    .prepare(`SELECT * FROM companies WHERE id = ?`)
    .bind(keepId)
    .first<Company>();

  return c.json({
    ok: true,
    keep_id: keepId,
    merged_id: mergeId,
    contacts_copied: contactsCopied,
    contacts_enriched: contactsEnriched,
    company: updatedKeep,
  });
});

// ============================================================================
// Gemini Flash AI — Business Card & Office Doorplate Reader (Zero-Hallucination)
// ============================================================================

function toWesternDigits(input: string): string {
  return input
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function cleanStr(val: unknown, maxLen = 180): string | null {
  if (typeof val !== 'string') return null;
  const s = val.trim().replace(/\s+/g, ' ');
  if (!s || s.toLowerCase() === 'null' || s.toLowerCase() === 'none' || s === '-') return null;
  return s.slice(0, maxLen);
}

interface RawGeminiCardJson {
  card_type?: string;
  confidence?: string;
  person_name?: string | null;
  person_role?: string | null;
  company_name?: string | null;
  phones?: string[] | null;
  emails?: string[] | null;
  website?: string | null;
  linkedin_url?: string | null;
  floor_suite?: string | null;
  work_hours?: string | null;
  extra_notes?: string | null;
}

const GEMINI_CARD_PROMPT = `You are a precision OCR & structured data extractor for Saudi Arabian (Jeddah) business cards and company office doorplates/plaques.
Read the attached image carefully (Arabic and/or English).
STRICT RULES:
1. Extract ONLY text that is literally visible and legible in the image. NEVER guess, invent, or autocomplete missing characters or numbers.
2. If a field is not present or illegible, return null (or empty array [] for phones/emails).
3. Convert Arabic-Indic numerals (٠١٢٣٤٥٦٧٨٩) in phone numbers to standard ASCII digits (0-9). Preserve country code or leading 0 exactly as printed.
4. Distinguish between:
   - "business_card": a personal contact card with a person's name/title/phone/email.
   - "doorplate": an office door sign, tower directory plaque, reception sign, or working-hours plaque (extract company_name, floor_suite like "الدور 4 - مكتب 402" or "Floor 4, Suite 402", and work_hours).
   - "other": anything else.
5. Keep person_name and person_role in their original language as printed.
6. Put any other useful printed info (extension number, branch name, department, P.O. Box, CR number) into extra_notes.`;

const GEMINI_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    card_type: { type: 'STRING', enum: ['business_card', 'doorplate', 'other'] },
    confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
    person_name: { type: 'STRING', nullable: true },
    person_role: { type: 'STRING', nullable: true },
    company_name: { type: 'STRING', nullable: true },
    phones: { type: 'ARRAY', items: { type: 'STRING' } },
    emails: { type: 'ARRAY', items: { type: 'STRING' } },
    website: { type: 'STRING', nullable: true },
    linkedin_url: { type: 'STRING', nullable: true },
    floor_suite: { type: 'STRING', nullable: true },
    work_hours: { type: 'STRING', nullable: true },
    extra_notes: { type: 'STRING', nullable: true },
  },
  required: ['card_type', 'confidence', 'phones', 'emails'],
};

phase3Router.post('/ai/read-card', async (c) => {
  const apiKey = c.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return c.json(
      {
        error: 'مفتاح GEMINI_API_KEY غير مضبوط بعد — يمكنك استخدام «لصق نص (Live Text)» مجاناً الآن',
        code: 'NO_GEMINI_KEY',
      },
      503
    );
  }

  const body = await c.req.json<{ photo_data?: string }>();
  const dataUrl = typeof body?.photo_data === 'string' ? body.photo_data.trim() : '';
  const match = dataUrl.match(/^data:(image\/(?:webp|jpeg|jpg|png));base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match || dataUrl.length > 310_000) {
    return c.json({ error: 'صيغة الصورة غير صالحة أو حجمها يتجاوز الحد المسموح' }, 400);
  }

  const mimeType = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
  const base64Data = match[2].replace(/\s+/g, '');

  const allowed = await consumeQuota(c.env.DB, 'gemini_card_scan');
  if (!allowed) {
    return c.json(
      {
        error: 'تم بلوغ الحد اليومي لقراءة الكروت بالذكاء الاصطناعي (25 صورة/يوم) — يمكنك استخدام «لصق نص (Live Text)»',
        code: 'QUOTA_REACHED',
      },
      429
    );
  }

  interface GeminiApiResponse {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  }
  interface GeminiModelsList {
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
  }

  const callGemini = async (model: string): Promise<{ ok: boolean; status: number; data?: GeminiApiResponse; errText?: string }> => {
    const cleanModel = model.replace(/^models\//, '');
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: GEMINI_CARD_PROMPT },
              { inline_data: { mime_type: mimeType, data: base64Data } },
            ],
          },
        ],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseSchema: GEMINI_RESPONSE_SCHEMA,
        },
      }),
    });
    if (res.ok) {
      return { ok: true, status: res.status, data: (await res.json()) as GeminiApiResponse };
    }
    return { ok: false, status: res.status, errText: await res.text().catch(() => '') };
  };

  const models = [
    'gemini-flash-lite-latest',
    'gemini-flash-latest',
    'gemini-2.5-flash-lite',
    'gemini-2.5-flash',
  ];
  let geminiData: GeminiApiResponse | null = null;
  let modelUsed = '';
  let lastErrMsg = 'تعذر الاتصال بخدمة Gemini';
  const attemptsLog: string[] = [];

  for (const model of models) {
    const attempt = await callGemini(model);
    attemptsLog.push(`${model}:${attempt.status}`);
    if (attempt.ok && attempt.data) {
      geminiData = attempt.data;
      modelUsed = model;
      break;
    }
    lastErrMsg = `خطأ Gemini (${attempt.status})`;
    if (attempt.status === 429 || attempt.status === 404 || attempt.status === 400 || attempt.status === 500 || attempt.status === 503 || attempt.status === 504) {
      console.warn('Gemini fallback:', model, attempt.status, (attempt.errText ?? '').slice(0, 180));
      continue;
    }
    break;
  }

  // Dynamic model discovery whenever hardcoded names didn't succeed
  if (!geminiData) {
    try {
      const listRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
      );
      if (listRes.ok) {
        const listData = (await listRes.json()) as GeminiModelsList;
        const candidates = (listData.models ?? [])
          .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
          .map((m) => (m.name ?? '').replace(/^models\//, ''))
          .filter((n) => /flash/i.test(n) && !/(tts|image|embedding|audio|live|thinking|lite-preview)/i.test(n))
          .filter((n) => !models.includes(n))
          .sort((a, b) => b.localeCompare(a));

        for (const picked of candidates.slice(0, 5)) {
          const attempt = await callGemini(picked);
          attemptsLog.push(`${picked}:${attempt.status}`);
          if (attempt.ok && attempt.data) {
            geminiData = attempt.data;
            modelUsed = picked;
            break;
          }
          lastErrMsg = `خطأ Gemini (${attempt.status})`;
        }
      } else {
        attemptsLog.push(`listModels:${listRes.status}`);
      }
    } catch {
      attemptsLog.push('listModels:exception');
    }
  }

  const rawText = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  if (!rawText) {
    return c.json(
      { error: `${lastErrMsg} — يمكنك استخدام «لصق نص (Live Text)»`, attempts: attemptsLog },
      502
    );
  }

  let parsed: RawGeminiCardJson;
  try {
    parsed = JSON.parse(rawText) as RawGeminiCardJson;
  } catch {
    const jsonSlice = rawText.match(/\{[\s\S]*\}/)?.[0];
    if (!jsonSlice) return c.json({ error: 'تعذر تفسير نتيجة القراءة — جرّب صورة أوضح' }, 502);
    parsed = JSON.parse(jsonSlice) as RawGeminiCardJson;
  }

  // Post-process & strictly validate every phone & email
  const seenPhones = new Set<string>();
  const phones: Array<{
    raw: string;
    normalized: string;
    phone_type: PhoneType;
    valid: boolean;
    warning?: string;
  }> = [];

  for (const rawItem of Array.isArray(parsed.phones) ? parsed.phones : []) {
    if (typeof rawItem !== 'string') continue;
    const raw = toWesternDigits(rawItem).trim();
    if (!raw || raw.replace(/\D/g, '').length < 7) continue;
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

  const seenEmails = new Set<string>();
  const emails: string[] = [];
  for (const rawEmail of Array.isArray(parsed.emails) ? parsed.emails : []) {
    if (typeof rawEmail !== 'string') continue;
    const em = rawEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(em)) continue;
    if (seenEmails.has(em)) continue;
    seenEmails.add(em);
    emails.push(em);
  }

  let website = cleanStr(parsed.website, 200);
  if (website && !/^https?:\/\//i.test(website)) website = `https://${website}`;

  let linkedinUrl = cleanStr(parsed.linkedin_url, 220);
  if (linkedinUrl && !/^https?:\/\//i.test(linkedinUrl)) {
    linkedinUrl = linkedinUrl.includes('linkedin.com')
      ? `https://${linkedinUrl}`
      : `https://linkedin.com/in/${linkedinUrl.replace(/^@/, '')}`;
  }

  const cardType =
    parsed.card_type === 'business_card' || parsed.card_type === 'doorplate' ? parsed.card_type : 'other';
  const confidence =
    parsed.confidence === 'high' || parsed.confidence === 'medium' ? parsed.confidence : 'low';

  return c.json({
    ok: true,
    source: 'gemini',
    model_used: modelUsed,
    result: {
      card_type: cardType,
      confidence,
      person_name: cleanStr(parsed.person_name, 100),
      person_role: cleanStr(parsed.person_role, 120),
      company_name: cleanStr(parsed.company_name, 140),
      phones,
      emails,
      website,
      linkedin_url: linkedinUrl,
      floor_suite: cleanStr(parsed.floor_suite, 120),
      work_hours: cleanStr(parsed.work_hours, 120),
      extra_notes: cleanStr(parsed.extra_notes, 300),
    },
  });
});
