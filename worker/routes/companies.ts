import { Hono } from 'hono';
import type { WorkerEnv } from '../auth';
import {
  classifySaudiPhone,
  extractDomain,
  getSaudiPhoneValidation,
  haversineKm,
  normalizeSaudiPhone,
  normalizeText,
} from '../../shared/utils';
import type { Company, CompanyContact, PhoneType } from '../../shared/types';

export const companiesRouter = new Hono<{ Bindings: WorkerEnv }>();

function escapeSqlLike(input: string): string {
  return input.replace(/[%_\\]/g, '\\$&');
}

function sqlArabicNorm(col: string): string {
  return `LOWER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(${col}, ''), 'أ', 'ا'), 'إ', 'ا'), 'آ', 'ا'), 'ة', 'ه'), 'ى', 'ي'))`;
}

function buildDedupNormalizedName(...parts: (string | null | undefined)[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const norm = normalizeText(part);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out.join(' ');
}

function extractPhoneDigitsQuery(token: string): string | null {
  const stripped = token.replace(/[\s\-().+]/g, '');
  if (!/^\d{4,15}$/.test(stripped)) return null;
  if (stripped.startsWith('00966')) return stripped.slice(5);
  if (stripped.startsWith('966') && stripped.length >= 6) return stripped.slice(3);
  if (stripped.startsWith('0') && stripped.length >= 5) return stripped.slice(1);
  return stripped;
}

function nowIso(): string {
  return new Date().toISOString();
}

function stripExpiredGoogleCoords(company: Company): Company {
  if (
    company.coords_source === 'google_places' &&
    company.coords_expires_at &&
    company.coords_expires_at <= nowIso()
  ) {
    return { ...company, lat: null, lng: null, coords_source: null, coords_expires_at: null };
  }
  return company;
}

function splitMulti(val: unknown): string[] {
  if (!val || typeof val !== 'string') return [];
  return val
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
}

const VALID_CLASSES = new Set(['A', 'B', 'excluded']);
const VALID_STATUSES = new Set(['new', 'called', 'visit_scheduled', 'visited', 'follow_up']);
const VALID_HIRING_STAGES = new Set(['none', 'interview', 'tech_test', 'offer', 'hired', 'rejected', 'dormant']);
const VALID_ACCESS_TYPES = new Set(['open', 'appointment_only', 'remote_only', 'unknown']);
const VALID_HIRING_SIGNALS = new Set(['active', 'none', 'unknown']);
const VALID_HAS_DEV = new Set(['yes', 'no', 'unknown']);
const VALID_PHONE_TYPES = new Set(['mobile', 'landline', 'unified', 'toll_free', 'other']);

const PHONE_PRIORITY_ORDER = `CASE cc.phone_type WHEN 'mobile' THEN 0 WHEN 'landline' THEN 1 WHEN 'unified' THEN 2 WHEN 'toll_free' THEN 3 ELSE 4 END`;
const EMAIL_PRIORITY_ORDER = `CASE WHEN (LOWER(cc.value) LIKE 'hr@%' OR LOWER(cc.value) LIKE 'career%@%' OR LOWER(cc.value) LIKE 'job%@%' OR LOWER(cc.value) LIKE 'talent%@%' OR LOWER(cc.value) LIKE 'recruit%@%' OR LOWER(cc.value) LIKE 'hiring%@%') AND LOWER(cc.value) NOT LIKE '%@gmail.com' AND LOWER(cc.value) NOT LIKE '%@hotmail.com' AND LOWER(cc.value) NOT LIKE '%@yahoo.com' AND LOWER(cc.value) NOT LIKE '%@outlook.com' THEN 0 WHEN LOWER(cc.value) LIKE '%@gmail.com' OR LOWER(cc.value) LIKE '%@hotmail.com' OR LOWER(cc.value) LIKE '%@yahoo.com' OR LOWER(cc.value) LIKE '%@outlook.com' OR LOWER(cc.value) LIKE '%@live.com' OR LOWER(cc.value) LIKE '%@icloud.com' THEN 2 ELSE 1 END`;

// --- Lightweight Map Pins (replaces 6x50 paginated fetches on MapPage) ---
companiesRouter.get('/map-pins', async (c) => {
  const db = c.env.DB;
  const now = nowIso();
  const res = await db
    .prepare(
      `SELECT
        c.id, c.name_display, c.company_class, c.pipeline_status,
        COALESCE(c.hiring_stage, 'none') as hiring_stage,
        COALESCE(c.access_type, 'unknown') as access_type,
        c.district, c.address, c.hub_building, c.floor_suite, c.category, c.specialty,
        c.detected_tech_stack,
        c.has_developers, COALESCE(c.hiring_signal, 'unknown') as hiring_signal,
        c.fit_score,
        c.lat, c.lng, c.next_follow_up_at, c.last_contact_at,
        (SELECT cc.value FROM company_contacts cc WHERE cc.company_id = c.id AND cc.contact_type = 'phone'
         ORDER BY ${PHONE_PRIORITY_ORDER}, cc.is_primary DESC LIMIT 1) as primary_phone,
        (SELECT cc.phone_type FROM company_contacts cc WHERE cc.company_id = c.id AND cc.contact_type = 'phone'
         ORDER BY ${PHONE_PRIORITY_ORDER}, cc.is_primary DESC LIMIT 1) as primary_phone_type,
        (SELECT cc.value FROM company_contacts cc WHERE cc.company_id = c.id AND cc.contact_type = 'email'
         ORDER BY ${EMAIL_PRIORITY_ORDER}, cc.is_primary DESC LIMIT 1) as primary_email
       FROM companies c
       WHERE c.company_class IN ('A', 'B')
         AND COALESCE(c.access_type, 'unknown') != 'remote_only'
         AND c.lat IS NOT NULL AND c.lng IS NOT NULL
         AND (COALESCE(c.coords_source, '') != 'google_places' OR c.coords_expires_at IS NULL OR c.coords_expires_at > ?)
       ORDER BY CASE c.company_class WHEN 'A' THEN 0 ELSE 1 END, c.updated_at DESC
       LIMIT 1000`
    )
    .bind(now)
    .all();

  return c.json({ pins: res.results, total: res.results.length });
});

// --- Jeddah Towers / Micro-Hubs Directory Summary ---
companiesRouter.get('/hubs', async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT
      c.hub_building AS name,
      COUNT(*) AS total,
      SUM(CASE WHEN c.pipeline_status = 'new' THEN 1 ELSE 0 END) AS unvisited,
      SUM(CASE WHEN COALESCE(c.fit_score, 0) >= 60 THEN 1 ELSE 0 END) AS hot_fit60,
      AVG(c.lat) AS lat,
      AVG(c.lng) AS lng
     FROM companies c
     WHERE c.company_class IN ('A', 'B')
       AND c.hub_building IS NOT NULL
       AND TRIM(c.hub_building) != ''
     GROUP BY c.hub_building
     ORDER BY unvisited DESC, total DESC
     LIMIT 30`
  ).all();
  return c.json({ hubs: res.results });
});

// --- Jeddah Champions / Warm People Radar ---
companiesRouter.get('/champions', async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT
      cc.id, cc.company_id, c.name_display AS company_name, c.district,
      cc.contact_type, cc.value, cc.phone_type, cc.owner_name, cc.owner_role,
      cc.linkedin_url, cc.warmth_tag, cc.whatsapp_consent, cc.last_verified,
      c.last_contact_at
     FROM company_contacts cc
     JOIN companies c ON c.id = cc.company_id
     WHERE c.company_class != 'excluded'
       AND (
         (cc.owner_name IS NOT NULL AND TRIM(cc.owner_name) != '')
         OR cc.warmth_tag IS NOT NULL
         OR (cc.linkedin_url IS NOT NULL AND TRIM(cc.linkedin_url) != '')
       )
     ORDER BY
       CASE cc.warmth_tag WHEN 'champion' THEN 0 WHEN 'decision_maker' THEN 1 WHEN 'gatekeeper' THEN 2 ELSE 3 END,
       COALESCE(cc.whatsapp_consent, 0) DESC,
       cc.updated_at DESC
     LIMIT 30`
  ).all();
  return c.json({ champions: res.results });
});

// --- Import Dry-Run Preview ---
companiesRouter.post('/import-preview', async (c) => {
  const body = await c.req.json<{ source_ids?: string[] }>();
  const sourceIds = Array.isArray(body.source_ids)
    ? Array.from(new Set(body.source_ids.map((s) => String(s || '').trim()).filter(Boolean)))
    : [];

  let existingCount = 0;
  for (let i = 0; i < sourceIds.length; i += 80) {
    const chunk = sourceIds.slice(i, i + 80);
    const placeholders = chunk.map(() => '?').join(',');
    const res = await c.env.DB.prepare(
      `SELECT COUNT(*) as cnt FROM companies WHERE source_id IN (${placeholders})`
    )
      .bind(...chunk)
      .first<{ cnt: number }>();
    existingCount += Number(res?.cnt ?? 0);
  }

  return c.json({
    total_with_source_id: sourceIds.length,
    will_update: existingCount,
    will_insert: Math.max(0, sourceIds.length - existingCount),
  });
});

// --- Undo Import Batch (safe: never deletes companies with logged activity!) ---
companiesRouter.delete('/import-batch/:batchId', async (c) => {
  const batchId = c.req.param('batchId');
  if (!batchId || batchId.length < 4) return c.json({ error: 'معرف الدفعة غير صالح' }, 400);
  const res = await c.env.DB.prepare(
    `DELETE FROM companies
     WHERE import_batch_id = ?
       AND edited_fields = '[]'
       AND NOT EXISTS (SELECT 1 FROM calls cl WHERE cl.company_id = companies.id)
       AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.company_id = companies.id)
       AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.company_id = companies.id)
       AND NOT EXISTS (SELECT 1 FROM interviews iv WHERE iv.company_id = companies.id)`
  )
    .bind(batchId)
    .run();
  return c.json({ deleted: res.meta?.changes ?? 0 });
});

// --- Meta (districts, specialties, counts) ---
companiesRouter.get('/meta', async (c) => {
  const db = c.env.DB;
  const [districtsRes, specialtiesRes, countsRes] = await db.batch([
    db.prepare(`SELECT DISTINCT district FROM companies WHERE district IS NOT NULL AND district != '' ORDER BY district LIMIT 100`),
    db.prepare(`SELECT DISTINCT specialty FROM companies WHERE specialty IS NOT NULL AND specialty != '' ORDER BY specialty LIMIT 100`),
    db.prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN company_class = 'A' THEN 1 ELSE 0 END) as class_a,
        SUM(CASE WHEN company_class = 'B' THEN 1 ELSE 0 END) as class_b,
        SUM(CASE WHEN company_class = 'excluded' THEN 1 ELSE 0 END) as class_excluded,
        SUM(CASE WHEN company_class = 'excluded' AND filter_reason LIKE 'pending_contact:%' THEN 1 ELSE 0 END) as pending_contact
      FROM companies
    `),
  ]);

  return c.json({
    districts: (districtsRes.results as { district: string }[]).map((r) => r.district),
    specialties: (specialtiesRes.results as { specialty: string }[]).map((r) => r.specialty),
    counts: (countsRes.results[0] as Record<string, number>) ?? { total: 0, class_a: 0, class_b: 0, class_excluded: 0, pending_contact: 0 },
  });
});

// --- List & Filter Companies (with Nearest-to-me & Phone Type filter) ---
companiesRouter.get('/', async (c) => {
  const db = c.env.DB;
  const q = c.req.query('q')?.trim() ?? '';
  const cls = c.req.query('class') ?? 'active'; // active = A + B (excluded hidden by default)
  const specialty = c.req.query('specialty')?.trim() ?? '';
  const district = c.req.query('district')?.trim() ?? '';
  const status = c.req.query('status')?.trim() ?? '';
  const hiringStage = c.req.query('hiring_stage')?.trim() ?? '';
  const accessType = c.req.query('access_type')?.trim() ?? '';
  const hiringSignal = c.req.query('hiring_signal')?.trim() ?? '';
  const hubBuilding = c.req.query('hub_building')?.trim() ?? '';
  const hasDev = c.req.query('has_developers')?.trim() ?? '';
  const hasPhone = c.req.query('has_phone') ?? '';
  const hasEmail = c.req.query('has_email') ?? '';
  const phoneType = c.req.query('phone_type')?.trim() ?? '';
  const lastContact = c.req.query('last_contact')?.trim() ?? '';
  const missingFollowUp = c.req.query('missing_followup') ?? '';
  const sort = c.req.query('sort')?.trim() ?? 'default';
  const latParam = c.req.query('lat');
  const lngParam = c.req.query('lng');
  const maxKmParam = c.req.query('max_km');
  const page = Math.max(1, Number.parseInt(c.req.query('page') ?? '1', 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(c.req.query('limit') ?? '25', 10) || 25));

  const where: string[] = [];
  const params: unknown[] = [];

  if (cls === 'active') {
    where.push(`c.company_class IN ('A', 'B')`);
  } else if (cls === 'pending_contact') {
    where.push(`c.company_class = 'excluded' AND c.filter_reason LIKE 'pending_contact:%'`);
  } else if (VALID_CLASSES.has(cls)) {
    where.push(`c.company_class = ?`);
    params.push(cls);
  }

  let searchScoreSql = '';
  const searchScoreParams: unknown[] = [];

  if (q) {
    const normFull = normalizeText(q);
    const tokens = q
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0)
      .slice(0, 5);

    const tokenClauses: string[] = [];
    for (const token of tokens) {
      const normTok = normalizeText(token);
      const tokEsc = `%${escapeSqlLike(normTok || token.toLowerCase())}%`;
      const rawEsc = `%${escapeSqlLike(token.toLowerCase())}%`;
      const phoneDigits = extractPhoneDigitsQuery(token);
      const phoneClause = phoneDigits
        ? ` OR REPLACE(REPLACE(cc.value, '+', ''), ' ', '') LIKE ?`
        : '';

      tokenClauses.push(
        `(${sqlArabicNorm('c.name_normalized')} LIKE ? ESCAPE '\\' ` +
        `OR ${sqlArabicNorm('c.name_display')} LIKE ? ESCAPE '\\' ` +
        `OR ${sqlArabicNorm('c.district')} LIKE ? ESCAPE '\\' ` +
        `OR ${sqlArabicNorm('c.category')} LIKE ? ESCAPE '\\' ` +
        `OR ${sqlArabicNorm('c.specialty')} LIKE ? ESCAPE '\\' ` +
        `OR ${sqlArabicNorm('c.address')} LIKE ? ESCAPE '\\' ` +
        `OR ${sqlArabicNorm('c.notes')} LIKE ? ESCAPE '\\' ` +
        `OR ${sqlArabicNorm('c.hub_building')} LIKE ? ESCAPE '\\' ` +
        `OR ${sqlArabicNorm('c.referred_by')} LIKE ? ESCAPE '\\' ` +
        `OR LOWER(COALESCE(c.cr_number, '')) LIKE ? ESCAPE '\\' ` +
        `OR LOWER(COALESCE(c.domain, '')) LIKE ? ESCAPE '\\' ` +
        `OR LOWER(COALESCE(c.website, '')) LIKE ? ESCAPE '\\' ` +
        `OR LOWER(COALESCE(c.detected_tech_stack, '')) LIKE ? ESCAPE '\\' ` +
        `OR LOWER(COALESCE(c.ats_platform, '')) LIKE ? ESCAPE '\\' ` +
        `OR LOWER(COALESCE(c.engineering_proof, '')) LIKE ? ESCAPE '\\' ` +
        `OR EXISTS (SELECT 1 FROM company_contacts cc WHERE cc.company_id = c.id ` +
        `AND (LOWER(cc.value) LIKE ? ESCAPE '\\' ` +
        `OR ${sqlArabicNorm('cc.owner_name')} LIKE ? ESCAPE '\\' ` +
        `OR ${sqlArabicNorm('cc.owner_role')} LIKE ? ESCAPE '\\'${phoneClause})))`
      );
      params.push(
        tokEsc, tokEsc, tokEsc, tokEsc, tokEsc, tokEsc, tokEsc, tokEsc, tokEsc,
        rawEsc, rawEsc, rawEsc, rawEsc, rawEsc, rawEsc,
        rawEsc, tokEsc, tokEsc
      );
      if (phoneDigits) params.push(`%${escapeSqlLike(phoneDigits)}%`);
    }

    if (tokenClauses.length > 0) {
      where.push(`(${tokenClauses.join(' AND ')})`);
    }

    // Relevance scoring for search results (exact name > contains name > tech/domain > district/notes)
    const fullEsc = `%${escapeSqlLike(normFull || q.toLowerCase())}%`;
    const prefixEsc = `${escapeSqlLike(normFull || q.toLowerCase())}%`;
    const rawFullEsc = `%${escapeSqlLike(q.toLowerCase())}%`;
    searchScoreSql =
      `(CASE WHEN ${sqlArabicNorm('c.name_display')} = ? THEN 100 ` +
      `WHEN ${sqlArabicNorm('c.name_display')} LIKE ? ESCAPE '\\' THEN 75 ` +
      `WHEN ${sqlArabicNorm('c.name_normalized')} LIKE ? ESCAPE '\\' THEN 55 ` +
      `WHEN LOWER(COALESCE(c.domain, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(c.detected_tech_stack, '')) LIKE ? ESCAPE '\\' THEN 35 ` +
      `WHEN ${sqlArabicNorm('c.category')} LIKE ? ESCAPE '\\' OR ${sqlArabicNorm('c.specialty')} LIKE ? ESCAPE '\\' THEN 25 ` +
      `WHEN ${sqlArabicNorm('c.district')} LIKE ? ESCAPE '\\' OR ${sqlArabicNorm('c.hub_building')} LIKE ? ESCAPE '\\' THEN 15 ` +
      `ELSE 5 END)`;
    searchScoreParams.push(
      normFull || q.toLowerCase(),
      prefixEsc,
      fullEsc,
      rawFullEsc,
      rawFullEsc,
      fullEsc,
      fullEsc,
      fullEsc,
      fullEsc
    );
  }

  if (specialty) {
    where.push(`(c.specialty = ? OR c.category = ?)`);
    params.push(specialty, specialty);
  }
  if (district) {
    where.push(`c.district = ?`);
    params.push(district);
  }
  if (status && VALID_STATUSES.has(status)) {
    where.push(`c.pipeline_status = ?`);
    params.push(status);
  }
  if (hiringStage === 'active_hiring') {
    where.push(`COALESCE(c.hiring_stage, 'none') IN ('interview', 'tech_test', 'offer')`);
  } else if (hiringStage && VALID_HIRING_STAGES.has(hiringStage)) {
    where.push(`COALESCE(c.hiring_stage, 'none') = ?`);
    params.push(hiringStage);
  }
  if (accessType && VALID_ACCESS_TYPES.has(accessType)) {
    where.push(`COALESCE(c.access_type, 'unknown') = ?`);
    params.push(accessType);
  }
  if (hiringSignal && VALID_HIRING_SIGNALS.has(hiringSignal)) {
    where.push(`COALESCE(c.hiring_signal, 'unknown') = ?`);
    params.push(hiringSignal);
  }
  if (hubBuilding) {
    where.push(`c.hub_building = ?`);
    params.push(hubBuilding);
  }
  if (hasDev && VALID_HAS_DEV.has(hasDev)) {
    where.push(`c.has_developers = ?`);
    params.push(hasDev);
  }
  if (hasPhone === '1') {
    where.push(`EXISTS (SELECT 1 FROM company_contacts cc WHERE cc.company_id = c.id AND cc.contact_type = 'phone')`);
  } else if (hasPhone === '0') {
    where.push(`NOT EXISTS (SELECT 1 FROM company_contacts cc WHERE cc.company_id = c.id AND cc.contact_type = 'phone')`);
  }
  if (hasEmail === '1') {
    where.push(`EXISTS (SELECT 1 FROM company_contacts cc WHERE cc.company_id = c.id AND cc.contact_type = 'email')`);
  } else if (hasEmail === '0') {
    where.push(`NOT EXISTS (SELECT 1 FROM company_contacts cc WHERE cc.company_id = c.id AND cc.contact_type = 'email')`);
  }
  if (phoneType && VALID_PHONE_TYPES.has(phoneType)) {
    where.push(`EXISTS (SELECT 1 FROM company_contacts cc WHERE cc.company_id = c.id AND cc.contact_type = 'phone' AND cc.phone_type = ?)`);
    params.push(phoneType);
  }
  if (lastContact === 'never') {
    where.push(`c.last_contact_at IS NULL`);
  } else if (lastContact === '7d' || lastContact === '14d' || lastContact === '30d') {
    const days = Number.parseInt(lastContact, 10);
    const cutoff = new Date(Date.now() - days * 86400 * 1000).toISOString();
    where.push(`(c.last_contact_at IS NULL OR c.last_contact_at < ?)`);
    params.push(cutoff);
  }
  if (missingFollowUp === '1') {
    where.push(
      `c.pipeline_status IN ('called', 'visited', 'follow_up') AND (c.next_follow_up_at IS NULL OR TRIM(c.next_follow_up_at) = '')`
    );
  }

  const userLat = latParam ? Number.parseFloat(latParam) : null;
  const userLng = lngParam ? Number.parseFloat(lngParam) : null;
  const maxKm = maxKmParam ? Math.min(100, Math.max(1, Number.parseFloat(maxKmParam) || 25)) : 25;
  const useGeo = userLat !== null && userLng !== null && !Number.isNaN(userLat) && !Number.isNaN(userLng);

  if (useGeo) {
    // Bounding box in D1 first (1 deg lat ~ 111 km; cos(21.5 deg) ~ 0.93)
    const dLat = maxKm / 111.0;
    const dLng = maxKm / (111.0 * Math.cos((userLat * Math.PI) / 180));
    where.push(
      `c.lat IS NOT NULL AND c.lng IS NOT NULL AND c.lat BETWEEN ? AND ? AND c.lng BETWEEN ? AND ?` +
      ` AND (COALESCE(c.coords_source, '') != 'google_places' OR c.coords_expires_at IS NULL OR c.coords_expires_at > ?)`
    );
    params.push(userLat - dLat, userLat + dLat, userLng - dLng, userLng + dLng, nowIso());
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  let items: Company[] = [];
  let total = 0;

  if (useGeo) {
    // Fetch bounded candidates (max 250) and exact-sort by Haversine
    const res = await db
      .prepare(`SELECT c.* FROM companies c ${whereSql} LIMIT 250`)
      .bind(...params)
      .all<Company>();
    const withDist = res.results
      .map((row) => ({
        ...row,
        distance_km:
          row.lat !== null && row.lng !== null
            ? Math.round(haversineKm(userLat, userLng, row.lat, row.lng) * 100) / 100
            : null,
      }))
      .filter((row) => row.distance_km !== null && row.distance_km <= maxKm)
      .sort((a, b) => (a.distance_km ?? 9999) - (b.distance_km ?? 9999));

    total = withDist.length;
    items = withDist.slice((page - 1) * limit, page * limit);
  } else {
    const countRow = await db
      .prepare(`SELECT COUNT(*) as cnt FROM companies c ${whereSql}`)
      .bind(...params)
      .first<{ cnt: number }>();
    total = countRow?.cnt ?? 0;

    const orderSql =
      q && sort === 'default' && searchScoreSql
        ? `${searchScoreSql} DESC, CASE c.company_class WHEN 'A' THEN 0 WHEN 'B' THEN 1 ELSE 2 END, COALESCE(c.fit_score, 0) DESC, c.updated_at DESC`
        : sort === 'fit_score'
          ? `CASE WHEN c.fit_score IS NOT NULL THEN 0 ELSE 1 END, c.fit_score DESC, CASE c.company_class WHEN 'A' THEN 0 WHEN 'B' THEN 1 ELSE 2 END, c.updated_at DESC`
          : sort === 'never_contacted'
            ? `CASE WHEN c.last_contact_at IS NULL THEN 0 ELSE 1 END, CASE c.company_class WHEN 'A' THEN 0 WHEN 'B' THEN 1 ELSE 2 END, c.updated_at DESC`
            : sort === 'has_careers'
              ? `CASE WHEN c.careers_url IS NOT NULL AND TRIM(c.careers_url) != '' THEN 0 ELSE 1 END, CASE WHEN c.has_developers = 'yes' THEN 0 ELSE 1 END, CASE c.company_class WHEN 'A' THEN 0 WHEN 'B' THEN 1 ELSE 2 END, c.updated_at DESC`
              : sort === 'recent_contact'
                ? `CASE WHEN c.last_contact_at IS NOT NULL THEN 0 ELSE 1 END, c.last_contact_at DESC, c.updated_at DESC`
                : `CASE c.company_class WHEN 'A' THEN 0 WHEN 'B' THEN 1 ELSE 2 END, CASE WHEN c.next_follow_up_at IS NOT NULL THEN 0 ELSE 1 END, c.updated_at DESC`;

    const offset = (page - 1) * limit;
    const orderParams = q && sort === 'default' && searchScoreSql ? searchScoreParams : [];
    const res = await db
      .prepare(
        `SELECT c.* FROM companies c ${whereSql}
         ORDER BY ${orderSql}
         LIMIT ? OFFSET ?`
      )
      .bind(...params, ...orderParams, limit, offset)
      .all<Company>();
    items = res.results;
  }

  // Hydrate primary contacts in one parameterized query (<= 50 params)
  if (items.length > 0) {
    const ids = items.map((i) => i.id);
    const placeholders = ids.map(() => '?').join(',');
    const contactsRes = await db
      .prepare(
        `SELECT * FROM company_contacts WHERE company_id IN (${placeholders})
         ORDER BY is_primary DESC, created_at ASC`
      )
      .bind(...ids)
      .all<CompanyContact>();

    const byCompany = new Map<string, CompanyContact[]>();
    for (const ct of contactsRes.results) {
      const list = byCompany.get(ct.company_id) ?? [];
      list.push(ct);
      byCompany.set(ct.company_id, list);
    }

    items = items.map((item) => {
      const cts = byCompany.get(item.id) ?? [];
      const phoneRank = (pt: PhoneType | null | undefined) =>
        pt === 'mobile' ? 0 : pt === 'landline' ? 1 : pt === 'unified' ? 2 : pt === 'toll_free' ? 3 : 4;
      const freeDoms = /@(?:gmail|hotmail|yahoo|outlook|live|icloud)\.com$/i;
      const hireRe = /^(?:hr|careers?|jobs?|talent|recruit|hiring)@/i;
      const emailRank = (val: string) => {
        const v = val.toLowerCase();
        if (hireRe.test(v) && !freeDoms.test(v)) return 0;
        if (!freeDoms.test(v)) return 1;
        return 2;
      };
      const phones = cts
        .filter((x) => x.contact_type === 'phone')
        .sort((a, b) => phoneRank(a.phone_type) - phoneRank(b.phone_type) || b.is_primary - a.is_primary);
      const emails = cts
        .filter((x) => x.contact_type === 'email')
        .sort((a, b) => emailRank(a.value) - emailRank(b.value) || b.is_primary - a.is_primary);
      const mobileFirst = phones[0];
      const phoneTypes = Array.from(
        new Set(phones.map((p) => p.phone_type).filter((t): t is PhoneType => Boolean(t)))
      );
      return {
        ...stripExpiredGoogleCoords(item),
        contacts: cts,
        primary_phone: mobileFirst?.value ?? null,
        primary_phone_type: mobileFirst?.phone_type ?? null,
        primary_email: emails[0]?.value ?? null,
        phone_types: phoneTypes,
      };
    });
  }

  return c.json({
    items,
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  });
});

// --- Smart Match Check (used by global business card / doorplate scanner) ---
const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'hotmail.com', 'outlook.com', 'live.com',
  'yahoo.com', 'icloud.com', 'me.com', 'proton.me', 'protonmail.com', 'aol.com',
]);

const GENERIC_NAME_WORDS = new Set([
  'شركة', 'شركه', 'مؤسسة', 'مؤسسه', 'مجموعة', 'مجموعه', 'القابضة', 'القابضه',
  'المحدودة', 'المحدوده', 'للتقنية', 'للتقنيه', 'للبرمجيات', 'للحلول', 'التقنية',
  'الرقمية', 'الحديثة', 'العالمية', 'السعودية', 'جدة', 'جده', 'تجارة', 'وتقنية',
  'سحابة', 'سحابية', 'سحابيه', 'كلاود', 'تطوير', 'برمجة', 'برمجيات', 'خدمات', 'حلول', 'انظمة', 'أنظمة', 'نظم', 'معلومات', 'شبكات', 'ذكية', 'ذكيه',
  'co', 'company', 'ltd', 'llc', 'inc', 'corp', 'corporation', 'group', 'holding',
  'tech', 'technology', 'technologies', 'solutions', 'systems', 'software', 'digital',
  'services', 'information', 'it', 'saudi', 'arabia', 'jeddah', 'est', 'trading',
  'cloud', 'data', 'ai', 'smart', 'web', 'app', 'apps', 'mobile', 'cyber', 'security',
  'network', 'networks', 'soft', 'info', 'media', 'studio', 'studios', 'agency',
  'global', 'international', 'middle', 'east', 'arab', 'kingdom', 'ksa', 'and', 'for', 'the',
  'labs', 'lab', 'hub', 'zone', 'plus', 'pro', 'net', 'com', 'online', 'design', 'creative',
]);

function escapeLike(input: string): string {
  return input.replace(/[%_\\]/g, '\\$&');
}

function extractCoreNameTokens(name: string): string[] {
  const norm = normalizeText(name);
  if (!norm) return [];
  return norm
    .split(/[^a-z0-9\u0600-\u06FF]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !GENERIC_NAME_WORDS.has(t));
}

companiesRouter.post('/find-matches', async (c) => {
  const body = await c.req.json<{
    company_name?: string | null;
    phones?: string[];
    emails?: string[];
    website?: string | null;
  }>();

  const db = c.env.DB;
  const companyName = typeof body.company_name === 'string' ? body.company_name.trim() : '';
  const normPhones = Array.from(
    new Set(
      (Array.isArray(body.phones) ? body.phones : [])
        .map((p) => (typeof p === 'string' ? normalizeSaudiPhone(p) : null))
        .filter((p): p is string => Boolean(p))
    )
  ).slice(0, 8);

  const normEmails = Array.from(
    new Set(
      (Array.isArray(body.emails) ? body.emails : [])
        .map((e) => (typeof e === 'string' && e.includes('@') ? e.trim().toLowerCase() : null))
        .filter((e): e is string => Boolean(e))
    )
  ).slice(0, 8);

  const domains = new Set<string>();
  const siteDomain = extractDomain(typeof body.website === 'string' ? body.website : null);
  if (siteDomain && !FREE_EMAIL_DOMAINS.has(siteDomain)) domains.add(siteDomain);
  for (const em of normEmails) {
    const d = extractDomain(`https://${em.split('@')[1]}`);
    if (d && !FREE_EMAIL_DOMAINS.has(d)) domains.add(d);
  }
  const domainList = Array.from(domains).slice(0, 5);

  interface MatchRow {
    id: string;
    name_display: string;
    company_class: string;
    district: string | null;
    pipeline_status: string;
    domain: string | null;
    name_normalized: string | null;
  }

  const hits = new Map<string, { row: MatchRow; score: number; reasons: Set<string> }>();
  const addHit = (row: MatchRow, score: number, reason: string) => {
    const existing = hits.get(row.id);
    if (existing) {
      existing.score += score;
      existing.reasons.add(reason);
    } else {
      hits.set(row.id, { row, score, reasons: new Set([reason]) });
    }
  };

  // 1. Exact phone or email match in company_contacts (case-insensitive for emails)
  const contactParams = [...normPhones, ...normEmails];
  if (contactParams.length > 0) {
    const conds: string[] = [];
    const bindArgs: string[] = [];
    if (normPhones.length > 0) {
      conds.push(`(cc.contact_type = 'phone' AND cc.value IN (${normPhones.map(() => '?').join(',')}))`);
      bindArgs.push(...normPhones);
    }
    if (normEmails.length > 0) {
      conds.push(`(cc.contact_type = 'email' AND LOWER(cc.value) IN (${normEmails.map(() => '?').join(',')}))`);
      bindArgs.push(...normEmails);
    }
    const res = await db
      .prepare(
        `SELECT DISTINCT c.id, c.name_display, c.company_class, c.district, c.pipeline_status, c.domain, c.name_normalized, cc.contact_type, cc.value
         FROM company_contacts cc
         JOIN companies c ON c.id = cc.company_id
         WHERE ${conds.join(' OR ')}
         LIMIT 15`
      )
      .bind(...bindArgs)
      .all<MatchRow & { contact_type: string; value: string }>();

    for (const r of res.results) {
      addHit(r, r.contact_type === 'phone' ? 95 : 90, r.contact_type === 'phone' ? `نفس الرقم (${r.value})` : `نفس الإيميل`);
    }
  }

  // 2. Domain match (website or corporate email domain)
  if (domainList.length > 0) {
    const ph = domainList.map(() => '?').join(',');
    const res = await db
      .prepare(
        `SELECT id, name_display, company_class, district, pipeline_status, domain, name_normalized
         FROM companies
         WHERE domain IN (${ph})
         LIMIT 10`
      )
      .bind(...domainList)
      .all<MatchRow>();
    for (const r of res.results) {
      addHit(r, 85, `نفس الدومين (${r.domain})`);
    }
  }

  // 3. Normalized company name match (strict enough to avoid generic-word false positives)
  if (companyName) {
    const exactNorm = normalizeText(companyName);
    const tokens = extractCoreNameTokens(companyName).slice(0, 4);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (exactNorm.length >= 4) {
      conds.push(`name_normalized LIKE ? ESCAPE '\\'`);
      params.push(`%${escapeLike(exactNorm)}%`);
    }
    for (const t of tokens) {
      conds.push(`name_normalized LIKE ? ESCAPE '\\'`);
      params.push(`%${escapeLike(t)}%`);
    }

    if (conds.length > 0) {
      const res = await db
        .prepare(
          `SELECT id, name_display, company_class, district, pipeline_status, domain, name_normalized
           FROM companies
           WHERE ${conds.join(' OR ')}
           LIMIT 25`
        )
        .bind(...params)
        .all<MatchRow>();

      for (const r of res.results) {
        const rn = r.name_normalized ?? '';
        if (exactNorm.length >= 4 && rn === exactNorm) {
          addHit(r, 90, 'تطابق كامل للاسم');
        } else if (exactNorm.length >= 5 && rn.includes(exactNorm)) {
          addHit(r, 65, 'اسم مشابه جداً');
        } else if (tokens.length > 0) {
          const matchedTokens = tokens.filter((t) => rn.includes(t));
          const needed = tokens.length === 1 ? 1 : 2;
          if (matchedTokens.length >= needed && (matchedTokens.length > 1 || matchedTokens[0].length >= 5)) {
            addHit(r, 40 + matchedTokens.length * 10, `اسم مشابه (${matchedTokens.join(' ')})`);
          }
        }
      }
    }
  }

  const matches = Array.from(hits.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ row, score, reasons }) => ({
      id: row.id,
      name_display: row.name_display,
      company_class: row.company_class,
      district: row.district,
      pipeline_status: row.pipeline_status,
      domain: row.domain,
      score,
      reasons: Array.from(reasons),
    }));

  return c.json({ matches });
});

// --- Create Company (Manual Add + Deduplication Check) ---
companiesRouter.post('/', async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const nameAr = typeof body.name_ar === 'string' ? body.name_ar.trim() : '';
  const nameEn = typeof body.name_en === 'string' ? body.name_en.trim() : '';
  const nameDisplay = (typeof body.name_display === 'string' && body.name_display.trim()) || nameAr || nameEn;

  if (!nameDisplay) {
    return c.json({ error: 'اسم الشركة مطلوب (بالعربي أو الإنجليزي)' }, 400);
  }

  const companyClass = VALID_CLASSES.has(String(body.company_class)) ? String(body.company_class) : 'A';
  const hasDev = VALID_HAS_DEV.has(String(body.has_developers)) ? String(body.has_developers) : 'unknown';
  const crNumber = typeof body.cr_number === 'string' ? body.cr_number.trim() || null : null;
  const website = typeof body.website === 'string' ? body.website.trim() || null : null;
  const domain = extractDomain(website);
  const district = typeof body.district === 'string' ? body.district.trim() || null : null;
  const address = typeof body.address === 'string' ? body.address.trim() || null : null;
  const category = typeof body.category === 'string' ? body.category.trim() || null : null;
  const specialty = typeof body.specialty === 'string' ? body.specialty.trim() || null : null;
  const notes = typeof body.notes === 'string' ? body.notes.trim() || null : null;
  const floorSuite = typeof body.floor_suite === 'string' ? body.floor_suite.trim() || null : null;
  const workHours = typeof body.work_hours === 'string' ? body.work_hours.trim() || null : null;
  const linkedinUrl = typeof body.linkedin_url === 'string' ? body.linkedin_url.trim() || null : null;
  const contactOwnerName = typeof body.contact_owner_name === 'string' ? body.contact_owner_name.trim() || null : null;
  const contactOwnerRole = typeof body.contact_owner_role === 'string' ? body.contact_owner_role.trim() || null : null;
  const sourceType = typeof body.source_type === 'string' ? body.source_type.trim() || 'manual' : 'manual';
  const sourceUrl = typeof body.source_url === 'string' ? body.source_url.trim() || null : null;
  const lat = typeof body.lat === 'number' && !Number.isNaN(body.lat) ? body.lat : null;
  const lng = typeof body.lng === 'number' && !Number.isNaN(body.lng) ? body.lng : null;
  const force = Boolean(body.force);

  const phonesRaw = Array.isArray(body.phones)
    ? body.phones
    : typeof body.phone === 'string' && body.phone
      ? [body.phone, ...(Array.isArray(body.extra_phones) ? body.extra_phones : [])]
      : Array.isArray(body.extra_phones)
        ? body.extra_phones
        : [];
  const emailsRaw = Array.isArray(body.emails)
    ? body.emails
    : typeof body.email === 'string' && body.email
      ? [body.email, ...(Array.isArray(body.extra_emails) ? body.extra_emails : [])]
      : Array.isArray(body.extra_emails)
        ? body.extra_emails
        : [];

  const normPhones = Array.from(
    new Set(
      phonesRaw
        .map((p) => (typeof p === 'string' ? normalizeSaudiPhone(p) : null))
        .filter((p): p is string => Boolean(p))
    )
  );
  for (const ph of normPhones) {
    const v = getSaudiPhoneValidation(ph);
    if (!v.valid) {
      return c.json({ error: `رقم الهاتف غير صالح (${ph}): ${v.reason ?? 'صيغة غير معتمدة'}` }, 400);
    }
  }
  const normEmails = Array.from(
    new Set(
      emailsRaw
        .map((e) => (typeof e === 'string' && e.includes('@') ? e.trim().toLowerCase() : null))
        .filter((e): e is string => Boolean(e))
    )
  );

  const nameNormalized = buildDedupNormalizedName(nameAr, nameEn, nameDisplay);
  const db = c.env.DB;

  // Deduplication check before saving (CR -> domain -> phone -> exact normalized name)
  if (!force) {
    const dupConds: string[] = [];
    const dupParams: unknown[] = [];
    if (crNumber) {
      dupConds.push(`cr_number = ?`);
      dupParams.push(crNumber);
    }
    if (domain) {
      dupConds.push(`domain = ?`);
      dupParams.push(domain);
    }
    if (nameNormalized) {
      dupConds.push(`name_normalized = ?`);
      dupParams.push(nameNormalized);
    }
    if (dupConds.length > 0) {
      const existing = await db
        .prepare(`SELECT id, name_display, district, cr_number, domain FROM companies WHERE ${dupConds.join(' OR ')} LIMIT 5`)
        .bind(...dupParams)
        .all();
      if (existing.results.length > 0) {
        return c.json({ error: 'توجد شركة مشابهة مسبقاً', duplicates: existing.results }, 409);
      }
    }
    if (normPhones.length > 0) {
      const ph = normPhones[0];
      const existingByPhone = await db
        .prepare(
          `SELECT c.id, c.name_display, c.district FROM companies c
           JOIN company_contacts cc ON cc.company_id = c.id
           WHERE cc.contact_type = 'phone' AND cc.value = ? LIMIT 3`
        )
        .bind(ph)
        .all();
      if (existingByPhone.results.length > 0) {
        return c.json({ error: 'رقم الهاتف مسجل لشركة أخرى', duplicates: existingByPhone.results }, 409);
      }
    }
  }

  const id = crypto.randomUUID();
  const now = nowIso();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO companies (
          id, name_ar, name_en, name_display, name_normalized, category, specialty,
          company_class, class_override, filter_reason, cr_number, district, address,
          floor_suite, work_hours, linkedin_url,
          lat, lng, coords_source, website, domain, has_developers, pipeline_status,
          notes, source_type, source_url, fetched_at, last_verified, edited_fields,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'manual_add', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, '[]', ?, ?)`
      )
      .bind(
        id, nameAr || null, nameEn || null, nameDisplay, nameNormalized, category, specialty,
        companyClass, crNumber, district, address,
        floorSuite, workHours, linkedinUrl,
        lat, lng, lat !== null ? sourceType : null,
        website, domain, hasDev, notes, sourceType, sourceUrl, now, now, now, now
      ),
  ];

  normPhones.forEach((ph, idx) => {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO company_contacts (
            id, company_id, contact_type, value, phone_type, owner_name, owner_role, is_primary,
            source_type, source_url, fetched_at, last_verified, created_at, updated_at
          ) VALUES (?, ?, 'phone', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(crypto.randomUUID(), id, ph, classifySaudiPhone(ph), contactOwnerName, contactOwnerRole, idx === 0 ? 1 : 0, sourceType, sourceUrl, now, now, now, now)
    );
  });

  normEmails.forEach((em, idx) => {
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO company_contacts (
            id, company_id, contact_type, value, phone_type, owner_name, owner_role, is_primary,
            source_type, source_url, fetched_at, last_verified, created_at, updated_at
          ) VALUES (?, ?, 'email', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(crypto.randomUUID(), id, em, contactOwnerName, contactOwnerRole, idx === 0 ? 1 : 0, sourceType, sourceUrl, now, now, now, now)
    );
  });

  await db.batch(stmts);
  return c.json({ id, name_display: nameDisplay }, 201);
});

// --- Chunked CSV Import (up to 25 rows/request, upserts by source_id, preserves edited_fields) ---
companiesRouter.post('/import-chunk', async (c) => {
  const body = await c.req.json<{ rows?: Record<string, string>[]; batch_id?: string }>();
  const rows = body.rows ?? [];
  const batchId = typeof body.batch_id === 'string' && body.batch_id.trim() ? body.batch_id.trim() : null;
  if (!Array.isArray(rows) || rows.length === 0) {
    return c.json({ error: 'لا توجد صفوف للاستيراد' }, 400);
  }
  if (rows.length > 25) {
    return c.json({ error: 'الحد الأقصى 25 صف في الدفعة الواحدة (التزاماً بحدود D1 المجانية)' }, 400);
  }

  const db = c.env.DB;
  const now = nowIso();

  // Lookup existing companies by source_id, then fallback to cr_number / non-shared domain (prevents manual dupes!)
  const SHARED_HOSTS = new Set([
    'linkedin.com', 'facebook.com', 'instagram.com', 'twitter.com', 'x.com',
    'youtube.com', 'tiktok.com', 'google.com', 'maps.google.com', 'goo.gl',
    'github.com', 'gitlab.com', 'linktr.ee', 'wa.me', 'api.whatsapp.com',
  ]);
  const isSharedDom = (d: string | null) => {
    if (!d) return true;
    const clean = d.replace(/^www\./, '').toLowerCase();
    return SHARED_HOSTS.has(clean) || Array.from(SHARED_HOSTS).some((h) => clean.endsWith(`.${h}`));
  };

  const sourceIds = rows.map((r) => (r.source_id || '').trim()).filter(Boolean);
  const crNums = rows.map((r) => (r.cr_number || '').trim()).filter(Boolean);
  const doms = rows
    .map((r) => extractDomain(splitMulti(r.websites)[0] ?? null))
    .filter((d): d is string => Boolean(d && !isSharedDom(d)));

  const existingMap = new Map<string, Company>();
  const existingByCr = new Map<string, Company>();
  const existingByDom = new Map<string, Company>();

  const lookupStmts: D1PreparedStatement[] = [];
  if (sourceIds.length > 0) {
    lookupStmts.push(
      db.prepare(`SELECT * FROM companies WHERE source_id IN (${sourceIds.map(() => '?').join(',')})`).bind(...sourceIds)
    );
  }
  if (crNums.length > 0) {
    lookupStmts.push(
      db.prepare(`SELECT * FROM companies WHERE cr_number IN (${crNums.map(() => '?').join(',')})`).bind(...crNums)
    );
  }
  if (doms.length > 0) {
    lookupStmts.push(
      db.prepare(`SELECT * FROM companies WHERE domain IN (${doms.map(() => '?').join(',')})`).bind(...doms)
    );
  }
  if (lookupStmts.length > 0) {
    const resList = await db.batch(lookupStmts);
    let idx = 0;
    if (sourceIds.length > 0) {
      for (const row of resList[idx++].results as unknown as Company[]) {
        if (row.source_id) existingMap.set(row.source_id, row);
      }
    }
    if (crNums.length > 0) {
      for (const row of resList[idx++].results as unknown as Company[]) {
        if (row.cr_number) existingByCr.set(row.cr_number, row);
      }
    }
    if (doms.length > 0) {
      for (const row of resList[idx++].results as unknown as Company[]) {
        if (row.domain && !isSharedDom(row.domain)) existingByDom.set(row.domain, row);
      }
    }
  }

  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  const stmts: D1PreparedStatement[] = [];

  for (const r of rows) {
    const name = (r.name || '').trim();
    if (!name) {
      skipped++;
      continue;
    }

    const cls = VALID_CLASSES.has((r.class || '').trim()) ? (r.class || '').trim() : 'B';
    const category = (r.category || '').trim() || null;
    const specialty = (r.specialty || '').trim() || null;
    const workHours = (r.work_hours || '').trim() || null;
    const district = (r.district || '').trim() || null;
    const crNumber = (r.cr_number || '').trim() || null;
    const address = (r.address || '').trim() || null;
    const careersUrl = (r.careers_url || '').trim() || null;
    const detectedStack = (r.detected_tech_stack || '').trim() || null;
    const hubBuilding = (r.hub_building || '').trim() || null;
    const floorSuite = (r.floor_suite || '').trim() || null;
    const fitScore =
      r.fit_score !== undefined && r.fit_score !== '' && !Number.isNaN(Number(r.fit_score))
        ? Math.round(Number(r.fit_score))
        : null;
    const scoreReason = (r.score_reason || '').trim() || null;
    const atsPlatform = (r.ats_platform || '').trim() || null;
    const linkedinUrl = (r.linkedin_url || '').trim() || null;
    const whatsappUrl = (r.whatsapp_url || '').trim() || null;
    const hasMobileApp = ['1', 'true', 'yes'].includes((r.has_mobile_app || '').trim().toLowerCase()) ? 1 : 0;
    const engineeringProof = (r.engineering_proof || '').trim() || null;
    const hasDevVal = VALID_HAS_DEV.has((r.has_developers || '').trim()) ? (r.has_developers || '').trim() : 'unknown';
    const hiringSigVal = VALID_HIRING_SIGNALS.has((r.hiring_signal || '').trim()) ? (r.hiring_signal || '').trim() : 'unknown';
    const lat = r.lat !== undefined && r.lat !== '' && !Number.isNaN(Number(r.lat)) ? Number(r.lat) : null;
    const lng = r.lng !== undefined && r.lng !== '' && !Number.isNaN(Number(r.lng)) ? Number(r.lng) : null;
    const confidence = r.confidence !== undefined && r.confidence !== '' && !Number.isNaN(Number(r.confidence)) ? Number(r.confidence) : null;
    const lowConf = r.low_confidence === '1' || (confidence !== null && confidence < 0.5) ? 1 : 0;
    const filterReason = (r.filter_reason || '').trim() || null;
    const sourceType = (r.source_type || '').trim() || 'csv';
    const sourceUrl = (r.source_url || '').trim() || null;
    const sourceId = (r.source_id || '').trim() || null;
    const fetchedAt = (r.fetched_at || '').trim() || now;

    const websites = splitMulti(r.websites);
    const primaryWebsite = websites[0] ?? null;
    const domain = extractDomain(primaryWebsite);
    const isArabicName = /[\u0600-\u06ff]/.test(name);
    const nameAr = isArabicName ? name : null;
    const nameEn = !isArabicName ? name : null;
    const nameNorm = buildDedupNormalizedName(nameAr, nameEn, name);

    const existing =
      (sourceId ? existingMap.get(sourceId) : undefined) ??
      (crNumber ? existingByCr.get(crNumber) : undefined) ??
      (domain && !isSharedDom(domain) ? existingByDom.get(domain) : undefined);
    let companyId: string;

    if (existing) {
      companyId = existing.id;
      let edited: string[] = [];
      try {
        edited = JSON.parse(existing.edited_fields || '[]');
      } catch {
        edited = [];
      }
      const editedSet = new Set(edited);

      // Never overwrite any field the user edited!
      const nextNameDisplay = editedSet.has('name_display') ? existing.name_display : name;
      const nextNameAr = editedSet.has('name_ar') ? existing.name_ar : (existing.name_ar || nameAr);
      const nextNameEn = editedSet.has('name_en') ? existing.name_en : (existing.name_en || nameEn);
      const nextCategory = editedSet.has('category') ? existing.category : (category || existing.category);
      const nextSpecialty = editedSet.has('specialty') ? existing.specialty : (specialty || existing.specialty);
      const nextWorkHours = editedSet.has('work_hours') ? existing.work_hours : (workHours || existing.work_hours);
      const nextClass = editedSet.has('company_class') || existing.class_override ? existing.company_class : cls;
      const nextAddress = editedSet.has('address') ? existing.address : (address || existing.address);
      const nextCr = editedSet.has('cr_number') ? existing.cr_number : (existing.cr_number || crNumber);
      const nextDistrict = editedSet.has('district') ? existing.district : (district || existing.district);
      const nextLat = editedSet.has('lat') || existing.coords_source === 'gps_visit' ? existing.lat : (lat ?? existing.lat);
      const nextLng = editedSet.has('lng') || existing.coords_source === 'gps_visit' ? existing.lng : (lng ?? existing.lng);
      const nextWebsite = editedSet.has('website') ? existing.website : (primaryWebsite || existing.website);
      const nextDomain = extractDomain(nextWebsite) || existing.domain;
      const nextHasDev = editedSet.has('has_developers') ? existing.has_developers : (hasDevVal !== 'unknown' ? hasDevVal : existing.has_developers);
      const nextCareers = editedSet.has('careers_url') ? existing.careers_url : (careersUrl || existing.careers_url || null);
      const nextStack = editedSet.has('detected_tech_stack') ? existing.detected_tech_stack : (detectedStack || existing.detected_tech_stack || null);
      const nextHiringSig = editedSet.has('hiring_signal') ? (existing.hiring_signal || 'unknown') : (hiringSigVal !== 'unknown' ? hiringSigVal : (existing.hiring_signal || 'unknown'));
      const nextHub = editedSet.has('hub_building') ? existing.hub_building : (hubBuilding || existing.hub_building || null);
      const nextFloor = editedSet.has('floor_suite') ? (existing.floor_suite ?? null) : (floorSuite || existing.floor_suite || null);
      const nextFitScore = editedSet.has('fit_score') ? (existing.fit_score ?? null) : (fitScore ?? existing.fit_score ?? null);
      const nextScoreReason = editedSet.has('score_reason') ? (existing.score_reason ?? null) : (scoreReason || existing.score_reason || null);
      const nextAts = editedSet.has('ats_platform') ? (existing.ats_platform ?? null) : (atsPlatform || existing.ats_platform || null);
      const nextLinkedin = editedSet.has('linkedin_url') ? (existing.linkedin_url ?? null) : (linkedinUrl || existing.linkedin_url || null);
      const nextWhatsapp = editedSet.has('whatsapp_url') ? (existing.whatsapp_url ?? null) : (whatsappUrl || existing.whatsapp_url || null);
      const nextMobileApp = editedSet.has('has_mobile_app') ? (existing.has_mobile_app ?? 0) : (hasMobileApp || existing.has_mobile_app ? 1 : 0);
      const nextEngProof = editedSet.has('engineering_proof') ? (existing.engineering_proof ?? null) : (engineeringProof || existing.engineering_proof || null);
      const nextNorm = buildDedupNormalizedName(nextNameAr, nextNameEn, nextNameDisplay);

      stmts.push(
        db
          .prepare(
            `UPDATE companies SET
              name_ar = ?, name_en = ?, name_display = ?, name_normalized = ?,
              category = ?, specialty = ?, work_hours = ?, company_class = ?, cr_number = ?, district = ?, address = ?, lat = ?, lng = ?,
              website = ?, domain = ?, has_developers = ?, careers_url = ?,
              detected_tech_stack = ?, hiring_signal = ?, hub_building = ?, floor_suite = ?,
              fit_score = ?, score_reason = ?, ats_platform = ?, linkedin_url = ?,
              whatsapp_url = ?, has_mobile_app = ?, engineering_proof = ?,
              confidence = ?, low_confidence = ?,
              filter_reason = COALESCE(?, filter_reason),
              source_type = ?, source_url = ?, fetched_at = ?, updated_at = ?
             WHERE id = ?`
          )
          .bind(
            nextNameAr, nextNameEn, nextNameDisplay, nextNorm,
            nextCategory, nextSpecialty, nextWorkHours, nextClass, nextCr, nextDistrict, nextAddress, nextLat, nextLng,
            nextWebsite, nextDomain, nextHasDev, nextCareers,
            nextStack, nextHiringSig, nextHub, nextFloor,
            nextFitScore, nextScoreReason, nextAts, nextLinkedin,
            nextWhatsapp, nextMobileApp, nextEngProof,
            confidence ?? existing.confidence, lowConf,
            filterReason, sourceType, sourceUrl, fetchedAt, now, companyId
          )
      );
      updated++;
    } else {
      companyId = crypto.randomUUID();
      stmts.push(
        db
          .prepare(
            `INSERT INTO companies (
              id, name_ar, name_en, name_display, name_normalized, category, specialty, work_hours,
              company_class, filter_reason, cr_number, district, address, lat, lng, coords_source,
              website, domain, has_developers, careers_url, detected_tech_stack,
              hiring_signal, hub_building, floor_suite,
              fit_score, score_reason, ats_platform, linkedin_url, whatsapp_url,
              has_mobile_app, engineering_proof, import_batch_id,
              pipeline_status, confidence, low_confidence,
              source_type, source_url, source_id, fetched_at, edited_fields, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, '[]', ?, ?)`
          )
          .bind(
            companyId, nameAr, nameEn, name, nameNorm, category, specialty, workHours,
            cls, filterReason, crNumber, district, address, lat, lng, lat !== null ? sourceType : null,
            primaryWebsite, domain, hasDevVal, careersUrl, detectedStack,
            hiringSigVal, hubBuilding, floorSuite,
            fitScore, scoreReason, atsPlatform, linkedinUrl, whatsappUrl,
            hasMobileApp, engineeringProof, batchId,
            confidence, lowConf,
            sourceType, sourceUrl, sourceId, fetchedAt, now, now
          )
      );
      inserted++;
    }

    // Contacts (INSERT OR IGNORE so we never clobber user-edited contact owner/consent, and never duplicate is_primary)
    const phones = splitMulti(r.phones)
      .map((p) => normalizeSaudiPhone(p))
      .filter((p): p is string => Boolean(p && getSaudiPhoneValidation(p).valid));
    for (let i = 0; i < Math.min(phones.length, 4); i++) {
      const ph = phones[i];
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO company_contacts (
              id, company_id, contact_type, value, phone_type, is_primary,
              source_type, source_url, fetched_at, created_at, updated_at
            ) VALUES (
              ?, ?, 'phone', ?, ?,
              CASE WHEN ? = 1 AND NOT EXISTS (SELECT 1 FROM company_contacts WHERE company_id = ? AND contact_type = 'phone' AND is_primary = 1) THEN 1 ELSE 0 END,
              ?, ?, ?, ?, ?
            )`
          )
          .bind(crypto.randomUUID(), companyId, ph, classifySaudiPhone(ph), i === 0 ? 1 : 0, companyId, sourceType, sourceUrl, fetchedAt, now, now)
      );
    }

    const emails = splitMulti(r.emails)
      .map((e) => e.toLowerCase())
      .filter((e) => e.includes('@'));
    for (let i = 0; i < Math.min(emails.length, 3); i++) {
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO company_contacts (
              id, company_id, contact_type, value, phone_type, is_primary,
              source_type, source_url, fetched_at, created_at, updated_at
            ) VALUES (
              ?, ?, 'email', ?, NULL,
              CASE WHEN ? = 1 AND NOT EXISTS (SELECT 1 FROM company_contacts WHERE company_id = ? AND contact_type = 'email' AND is_primary = 1) THEN 1 ELSE 0 END,
              ?, ?, ?, ?, ?
            )`
          )
          .bind(crypto.randomUUID(), companyId, emails[i], i === 0 ? 1 : 0, companyId, sourceType, sourceUrl, fetchedAt, now, now)
      );
    }
  }

  // Execute in safe D1 batches (<= 45 statements per batch)
  for (let i = 0; i < stmts.length; i += 40) {
    await db.batch(stmts.slice(i, i + 40));
  }

  return c.json({ inserted, updated, skipped });
});

// --- Company Detail ---
companiesRouter.get('/:id', async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;

  const [compRes, contactsRes, callsRes, visitsRes, msgsRes, interviewsRes, cvViewsRes] = await db.batch([
    db.prepare(`SELECT * FROM companies WHERE id = ?`).bind(id),
    db.prepare(`SELECT * FROM company_contacts WHERE company_id = ? ORDER BY is_primary DESC, created_at ASC`).bind(id),
    db.prepare(`SELECT * FROM calls WHERE company_id = ? ORDER BY called_at DESC LIMIT 50`).bind(id),
    db.prepare(`SELECT * FROM visits WHERE company_id = ? ORDER BY visited_at DESC LIMIT 50`).bind(id),
    db.prepare(`SELECT * FROM messages WHERE company_id = ? ORDER BY sent_at DESC LIMIT 50`).bind(id),
    db.prepare(`SELECT * FROM interviews WHERE company_id = ? ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT 20`).bind(id),
    db.prepare(
      `SELECT v.id, v.cv_id, cv.label as cv_label, v.company_id, v.viewed_at, v.user_agent, v.is_bot
       FROM cv_views v
       LEFT JOIN cvs cv ON cv.id = v.cv_id
       WHERE v.company_id = ?
       ORDER BY v.viewed_at DESC
       LIMIT 20`
    ).bind(id),
  ]);

  const company = compRes.results[0] as Company | undefined;
  if (!company) return c.json({ error: 'الشركة غير موجودة' }, 404);

  const contacts = contactsRes.results as CompanyContact[];
  const phones = contacts.filter((x) => x.contact_type === 'phone');
  const emails = contacts.filter((x) => x.contact_type === 'email');
  const mobileFirst = phones.find((p) => p.phone_type === 'mobile') ?? phones[0];
  const phoneTypes = Array.from(
    new Set(phones.map((p) => p.phone_type).filter((t): t is PhoneType => Boolean(t)))
  );

  return c.json({
    company: {
      ...stripExpiredGoogleCoords(company),
      primary_phone: mobileFirst?.value ?? null,
      primary_phone_type: mobileFirst?.phone_type ?? null,
      primary_email: emails[0]?.value ?? null,
      phone_types: phoneTypes,
    },
    contacts,
    calls: callsRes.results,
    visits: visitsRes.results,
    messages: msgsRes.results,
    interviews: interviewsRes.results,
    cv_views: cvViewsRes.results,
  });
});

// --- Update Company (tracks edited_fields so re-import never overwrites) ---
companiesRouter.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  const existing = await db.prepare(`SELECT * FROM companies WHERE id = ?`).bind(id).first<Company>();
  if (!existing) return c.json({ error: 'الشركة غير موجودة' }, 404);

  const body = await c.req.json<Record<string, unknown>>();
  const editableFields = [
    'name_ar', 'name_en', 'name_display', 'category', 'specialty',
    'company_class', 'filter_reason', 'cr_number', 'district', 'address',
    'lat', 'lng', 'coords_source', 'website', 'has_developers',
    'pipeline_status', 'hiring_stage', 'access_type', 'work_hours',
    'careers_url', 'application_url', 'referred_by', 'detected_tech_stack',
    'hiring_signal', 'hub_building', 'floor_suite',
    'fit_score', 'score_reason', 'ats_platform', 'linkedin_url',
    'whatsapp_url', 'has_mobile_app', 'engineering_proof',
    'do_not_contact', 'notes', 'next_follow_up_at', 'last_verified',
  ] as const;

  let edited: string[] = [];
  try {
    edited = JSON.parse(existing.edited_fields || '[]');
  } catch {
    edited = [];
  }
  const editedSet = new Set(edited);

  const updates: string[] = [];
  const params: unknown[] = [];

  for (const field of editableFields) {
    if (!(field in body)) continue;
    let val = body[field];

    if (field === 'company_class' && !VALID_CLASSES.has(String(val))) {
      return c.json({ error: 'تصنيف غير صالح' }, 400);
    }
    if (field === 'pipeline_status' && !VALID_STATUSES.has(String(val))) {
      return c.json({ error: 'حالة غير صالحة' }, 400);
    }
    if (field === 'hiring_stage' && !VALID_HIRING_STAGES.has(String(val))) {
      return c.json({ error: 'مرحلة توظيف غير صالحة' }, 400);
    }
    if (field === 'access_type' && !VALID_ACCESS_TYPES.has(String(val))) {
      return c.json({ error: 'نوع دخول غير صالح' }, 400);
    }
    if (field === 'hiring_signal' && !VALID_HIRING_SIGNALS.has(String(val))) {
      return c.json({ error: 'إشارة توظيف غير صالحة' }, 400);
    }
    if (field === 'has_developers' && !VALID_HAS_DEV.has(String(val))) {
      return c.json({ error: 'قيمة غير صالحة لحقل المطورين' }, 400);
    }
    if (field === 'do_not_contact') {
      val = val ? 1 : 0;
    }

    updates.push(`${field} = ?`);
    params.push(val === '' ? null : val);
    editedSet.add(field);

    if (field === 'company_class') {
      updates.push(`class_override = 1`);
    }
    if (field === 'website') {
      updates.push(`domain = ?`);
      params.push(extractDomain(typeof val === 'string' ? val : null));
    }
  }

  if (updates.length === 0) {
    return c.json({ ok: true });
  }

// --- Recompute name_normalized cleanly without duplication ---
  if ('name_ar' in body || 'name_en' in body || 'name_display' in body) {
    const na = ('name_ar' in body ? String(body.name_ar ?? '') : existing.name_ar ?? '');
    const ne = ('name_en' in body ? String(body.name_en ?? '') : existing.name_en ?? '');
    const nd = ('name_display' in body ? String(body.name_display ?? '') : existing.name_display ?? '') || na || ne;
    updates.push(`name_normalized = ?`);
    params.push(buildDedupNormalizedName(na, ne, nd));
  }

  updates.push(`edited_fields = ?`, `updated_at = ?`);
  params.push(JSON.stringify(Array.from(editedSet)), nowIso(), id);

  await db.prepare(`UPDATE companies SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run();
  const updated = await db.prepare(`SELECT * FROM companies WHERE id = ?`).bind(id).first<Company>();
  return c.json({ company: updated });
});

// --- Delete Company ---
companiesRouter.delete('/:id', async (c) => {
  const id = c.req.param('id');
  await c.env.DB.prepare(`DELETE FROM companies WHERE id = ?`).bind(id).run();
  return c.json({ deleted: true });
});

// --- Add Contact (phone/email) ---
companiesRouter.post('/:id/contacts', async (c) => {
  const companyId = c.req.param('id');
  const body = await c.req.json<Record<string, unknown>>();
  const contactType = body.contact_type === 'email' ? 'email' : 'phone';
  const rawVal = typeof body.value === 'string' ? body.value.trim() : '';

  if (!rawVal) return c.json({ error: 'القيمة مطلوبة' }, 400);

  let value = rawVal;
  let phoneType: PhoneType | null = null;

  if (contactType === 'phone') {
    const norm = normalizeSaudiPhone(rawVal);
    if (!norm) return c.json({ error: 'صيغة رقم الهاتف غير صحيحة (استخدم صيغة سعودية مثل 05XXXXXXXX أو +966...)' }, 400);
    const v = getSaudiPhoneValidation(norm);
    if (!v.valid) {
      return c.json({ error: `رقم الهاتف غير صالح: ${v.reason ?? 'صيغة غير معتمدة'}` }, 400);
    }
    value = norm;
    phoneType = classifySaudiPhone(norm);
  } else {
    value = rawVal.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      return c.json({ error: 'صيغة البريد الإلكتروني غير صحيحة' }, 400);
    }
  }

  const id = crypto.randomUUID();
  const now = nowIso();
  const consent = body.whatsapp_consent ? 1 : 0;

  const linkedinUrl = typeof body.linkedin_url === 'string' ? body.linkedin_url.trim() || null : null;

  try {
    await c.env.DB.prepare(
      `INSERT INTO company_contacts (
        id, company_id, contact_type, value, phone_type, owner_name, owner_role,
        linkedin_url, is_primary, whatsapp_consent, whatsapp_consent_at,
        source_type, source_url, fetched_at, last_verified, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        id,
        companyId,
        contactType,
        value,
        phoneType,
        typeof body.owner_name === 'string' ? body.owner_name.trim() || null : null,
        typeof body.owner_role === 'string' ? body.owner_role.trim() || null : null,
        linkedinUrl,
        body.is_primary ? 1 : 0,
        consent,
        consent ? now : null,
        typeof body.source_type === 'string' ? body.source_type.trim() || 'manual' : 'manual',
        typeof body.source_url === 'string' ? body.source_url.trim() || null : null,
        now,
        now,
        now,
        now
      )
      .run();
  } catch {
    return c.json({ error: 'جهة الاتصال هذه مسجلة بالفعل لهذه الشركة' }, 409);
  }

  const contact = await c.env.DB.prepare(`SELECT * FROM company_contacts WHERE id = ?`).bind(id).first<CompanyContact>();
  return c.json({ contact }, 201);
});

// --- Update Contact ---
companiesRouter.patch('/:id/contacts/:contactId', async (c) => {
  const { id: companyId, contactId } = c.req.param();
  const body = await c.req.json<Record<string, unknown>>();
  const now = nowIso();
  const db = c.env.DB;

  const existing = await db
    .prepare(`SELECT * FROM company_contacts WHERE id = ? AND company_id = ?`)
    .bind(contactId, companyId)
    .first<CompanyContact>();
  if (!existing) {
    return c.json({ error: 'جهة الاتصال غير موجودة' }, 404);
  }

  const updates: string[] = [];
  const params: unknown[] = [];

  let nextType: 'phone' | 'email' = existing.contact_type;
  if ('contact_type' in body) {
    nextType = body.contact_type === 'email' ? 'email' : 'phone';
    updates.push(`contact_type = ?`);
    params.push(nextType);
  }

  if ('value' in body) {
    const rawVal = typeof body.value === 'string' ? body.value.trim() : '';
    if (!rawVal) {
      return c.json({ error: 'قيمة الرقم أو البريد الإلكتروني مطلوبة' }, 400);
    }
    if (nextType === 'phone') {
      const normalized = normalizeSaudiPhone(rawVal);
      if (!normalized) {
        return c.json({ error: 'صيغة رقم الهاتف غير صحيحة' }, 400);
      }
      const v = getSaudiPhoneValidation(normalized);
      if (!v.valid) {
        return c.json({ error: `رقم الهاتف غير صالح: ${v.reason ?? 'صيغة غير معتمدة'}` }, 400);
      }
      updates.push(`value = ?`, `phone_type = ?`);
      params.push(normalized, classifySaudiPhone(normalized));
    } else {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawVal)) {
        return c.json({ error: 'صيغة البريد الإلكتروني غير صحيحة' }, 400);
      }
      updates.push(`value = ?`, `phone_type = ?`);
      params.push(rawVal.toLowerCase(), null);
    }
  } else if ('contact_type' in body && nextType !== existing.contact_type) {
    updates.push(`phone_type = ?`);
    params.push(nextType === 'phone' ? classifySaudiPhone(existing.value) : null);
  }

  if ('owner_name' in body) {
    updates.push(`owner_name = ?`);
    params.push(typeof body.owner_name === 'string' ? body.owner_name.trim() || null : null);
  }
  if ('owner_role' in body) {
    updates.push(`owner_role = ?`);
    params.push(typeof body.owner_role === 'string' ? body.owner_role.trim() || null : null);
  }
  if ('linkedin_url' in body) {
    updates.push(`linkedin_url = ?`);
    params.push(typeof body.linkedin_url === 'string' ? body.linkedin_url.trim() || null : null);
  }
  if ('source_type' in body) {
    updates.push(`source_type = ?`);
    params.push(typeof body.source_type === 'string' ? body.source_type.trim() || 'manual' : 'manual');
  }
  if ('warmth_tag' in body) {
    const wt = typeof body.warmth_tag === 'string' ? body.warmth_tag.trim() : '';
    const allowed = new Set(['champion', 'decision_maker', 'gatekeeper']);
    updates.push(`warmth_tag = ?`);
    params.push(allowed.has(wt) ? wt : null);
  }
  const settingPrimary = 'is_primary' in body && Boolean(body.is_primary);
  if ('is_primary' in body) {
    updates.push(`is_primary = ?`);
    params.push(settingPrimary ? 1 : 0);
  }
  if ('whatsapp_consent' in body) {
    const consent = body.whatsapp_consent ? 1 : 0;
    updates.push(`whatsapp_consent = ?`, `whatsapp_consent_at = ?`);
    params.push(consent, consent ? now : null);
  }
  if (body.mark_verified) {
    updates.push(`last_verified = ?`);
    params.push(now);
  }

  if (updates.length === 0) return c.json({ ok: true, contact: existing });
  updates.push(`updated_at = ?`);
  params.push(now, contactId, companyId);

  try {
    const stmts: D1PreparedStatement[] = [];
    if (settingPrimary) {
      stmts.push(
        db
          .prepare(
            `UPDATE company_contacts SET is_primary = 0 WHERE company_id = ? AND contact_type = ? AND id != ?`
          )
          .bind(companyId, nextType, contactId)
      );
    }
    stmts.push(
      db
        .prepare(`UPDATE company_contacts SET ${updates.join(', ')} WHERE id = ? AND company_id = ?`)
        .bind(...params)
    );
    await db.batch(stmts);
  } catch {
    return c.json({ error: 'جهة الاتصال هذه مسجلة بالفعل لهذه الشركة' }, 409);
  }

  const contact = await db
    .prepare(`SELECT * FROM company_contacts WHERE id = ?`)
    .bind(contactId)
    .first<CompanyContact>();
  return c.json({ contact });
});

// --- Delete Contact ---
companiesRouter.delete('/:id/contacts/:contactId', async (c) => {
  const { id: companyId, contactId } = c.req.param();
  await c.env.DB.prepare(`DELETE FROM company_contacts WHERE id = ? AND company_id = ?`)
    .bind(contactId, companyId)
    .run();
  return c.json({ deleted: true });
});

// --- Exclude Companies by Keywords (Preview + Apply, never deletes rows) ---
interface KwCandidateRow {
  id: string;
  name_display: string;
  name_normalized: string | null;
  category: string | null;
  specialty: string | null;
  notes: string | null;
  address: string | null;
  domain: string | null;
  district: string | null;
  company_class: string;
  class_override: number;
  calls_cnt: number;
  visits_cnt: number;
  interviews_cnt: number;
}

async function resolveExcludeKeywords(db: D1Database, input?: unknown): Promise<string[]> {
  let rawList: string[] = [];
  if (Array.isArray(input)) {
    rawList = input.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
  } else if (typeof input === 'string' && input.trim()) {
    rawList = input.split(/[,،\n]+/).map((x) => x.trim()).filter(Boolean);
  } else {
    const row = await db.prepare(`SELECT value FROM settings WHERE key = 'filter_keywords'`).first<{ value: string }>();
    if (row?.value) {
      try {
        const parsed = JSON.parse(row.value) as { exclude?: string[] };
        if (Array.isArray(parsed.exclude)) rawList = parsed.exclude.map((x) => String(x).trim()).filter(Boolean);
      } catch {
        rawList = [];
      }
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const kw of rawList) {
    const norm = normalizeText(kw);
    if (norm.length < 2 || seen.has(norm)) continue;
    seen.add(norm);
    out.push(kw);
  }
  return out.slice(0, 80);
}

function matchExcludeKeywords(
  row: KwCandidateRow,
  keywords: { raw: string; norm: string }[],
  includeNotes: boolean
): { matched: string[]; matchedIn: string[] } {
  const fields: { label: string; text: string }[] = [
    { label: 'الاسم', text: normalizeText([row.name_display, row.name_normalized].filter(Boolean).join(' ')) },
    { label: 'الفئة', text: normalizeText(row.category ?? '') },
    { label: 'التخصص', text: normalizeText(row.specialty ?? '') },
    { label: 'الدومين', text: normalizeText(row.domain ?? '') },
  ];
  if (includeNotes) {
    fields.push({ label: 'العنوان', text: normalizeText(row.address ?? '') });
    fields.push({ label: 'الملاحظات', text: normalizeText(row.notes ?? '') });
  }
  const hits = new Set<string>();
  const fieldsHit = new Set<string>();
  for (const kw of keywords) {
    for (const f of fields) {
      if (!f.text) continue;
      const padded = ` ${f.text} `;
      const isHit = kw.norm.length <= 3 ? padded.includes(` ${kw.norm} `) : f.text.includes(kw.norm);
      if (isHit) {
        hits.add(kw.raw);
        fieldsHit.add(f.label);
      }
    }
  }
  return { matched: Array.from(hits), matchedIn: Array.from(fieldsHit) };
}

companiesRouter.post('/exclude-by-keywords/preview', async (c) => {
  const body = await c.req.json<{
    keywords?: string[] | string;
    include_overridden?: boolean;
    include_with_activity?: boolean;
    include_notes?: boolean;
  }>();
  const db = c.env.DB;
  const rawKeywords = await resolveExcludeKeywords(db, body.keywords);
  if (rawKeywords.length === 0) {
    return c.json({ keywords: [], matches: [], total: 0 });
  }
  const keywords = rawKeywords.map((raw) => ({ raw, norm: normalizeText(raw) }));

  const res = await db
    .prepare(
      `SELECT c.id, c.name_display, c.name_normalized, c.category, c.specialty, c.notes, c.address,
              c.domain, c.district, c.company_class, COALESCE(c.class_override, 0) AS class_override,
              (SELECT COUNT(*) FROM calls cl WHERE cl.company_id = c.id) AS calls_cnt,
              (SELECT COUNT(*) FROM visits v WHERE v.company_id = c.id) AS visits_cnt,
              (SELECT COUNT(*) FROM interviews i WHERE i.company_id = c.id) AS interviews_cnt
       FROM companies c
       WHERE c.company_class != 'excluded'`
    )
    .all<KwCandidateRow>();

  const includeOverridden = Boolean(body.include_overridden);
  const includeWithActivity = Boolean(body.include_with_activity);
  const includeNotes = Boolean(body.include_notes);
  const matches: Array<{
    id: string;
    name_display: string;
    company_class: string;
    district: string | null;
    category: string | null;
    class_override: number;
    has_activity: boolean;
    matched_keywords: string[];
    matched_in: string[];
  }> = [];

  for (const row of res.results) {
    if (!includeOverridden && row.class_override === 1) continue;
    const hasActivity = row.calls_cnt + row.visits_cnt + row.interviews_cnt > 0;
    if (!includeWithActivity && hasActivity) continue;
    const { matched, matchedIn } = matchExcludeKeywords(row, keywords, includeNotes);
    if (matched.length > 0) {
      matches.push({
        id: row.id,
        name_display: row.name_display,
        company_class: row.company_class,
        district: row.district,
        category: row.category,
        class_override: row.class_override,
        has_activity: hasActivity,
        matched_keywords: matched,
        matched_in: matchedIn,
      });
    }
  }

  return c.json({ keywords: rawKeywords, matches: matches.slice(0, 100), total: matches.length });
});

companiesRouter.post('/exclude-by-keywords/apply', async (c) => {
  const body = await c.req.json<{
    items?: Array<{ id: string; reason?: string }>;
  }>();
  const items = Array.isArray(body.items) ? body.items.slice(0, 100) : [];
  if (items.length === 0) return c.json({ error: 'لا توجد شركات محددة للاستبعاد' }, 400);

  const db = c.env.DB;
  const now = nowIso();
  const stmts = items
    .filter((x) => typeof x.id === 'string' && x.id.trim())
    .map((x) =>
      db
        .prepare(
          `UPDATE companies
           SET company_class = 'excluded',
               class_override = 1,
               filter_reason = ?,
               updated_at = ?
           WHERE id = ? AND company_class != 'excluded'`
        )
        .bind(
          `keyword_exclude: ${(typeof x.reason === 'string' ? x.reason.trim() : '').slice(0, 120) || 'manual'}`,
          now,
          x.id.trim()
        )
    );

  if (stmts.length === 0) return c.json({ error: 'لا توجد شركات صالحة' }, 400);
  let excluded = 0;
  for (let i = 0; i < stmts.length; i += 35) {
    const res = await db.batch(stmts.slice(i, i + 35));
    for (const r of res) excluded += r.meta?.changes ?? 0;
  }
  return c.json({ ok: true, excluded });
});
