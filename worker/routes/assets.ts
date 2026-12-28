import { Hono } from 'hono';
import type { WorkerEnv } from '../auth';
import {
  DEFAULT_FILTER_KEYWORDS,
  DEFAULT_TEMPLATES,
  DEFAULT_USER_PROFILE,
} from '../defaults';
import type { CvVersion, MessageTemplate } from '../../shared/types';

export const assetsRouter = new Hono<{ Bindings: WorkerEnv }>();

const MAX_CV_BYTES = 1_572_864; // 1.5 MB
const VALID_TEMPLATE_STAGES = new Set([
  'first_contact',
  'after_call',
  'after_visit',
  'follow_up',
  'interview_confirm',
  'after_interview',
  'tech_test_submit',
]);

function nowIso(): string {
  return new Date().toISOString();
}

function generateShareToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// --- CVs (Upload PDF up to 1.5MB to D1, multiple versions, default, revocable token, view stats) ---
assetsRouter.get('/cvs', async (c) => {
  const res = await c.env.DB.prepare(
    `SELECT c.id, c.label, c.filename, c.mime_type, c.size_bytes, c.share_token,
            c.is_default, c.is_revoked, c.created_at,
            (SELECT COUNT(*) FROM cv_views v WHERE v.cv_id = c.id AND v.is_bot = 0) as human_views,
            (SELECT COUNT(*) FROM cv_views v WHERE v.cv_id = c.id AND v.is_bot = 1) as bot_views,
            (SELECT MAX(v.viewed_at) FROM cv_views v WHERE v.cv_id = c.id AND v.is_bot = 0) as last_viewed_at
     FROM cvs c
     ORDER BY c.is_default DESC, c.created_at DESC`
  ).all<CvVersion>();
  return c.json({ cvs: res.results });
});

assetsRouter.get('/cvs/:id/views', async (c) => {
  const id = c.req.param('id');
  const res = await c.env.DB.prepare(
    `SELECT v.id, v.cv_id, v.company_id, co.name_display as company_name,
            v.viewed_at, v.user_agent, v.is_bot
     FROM cv_views v
     LEFT JOIN companies co ON co.id = v.company_id
     WHERE v.cv_id = ?
     ORDER BY v.viewed_at DESC
     LIMIT 100`
  )
    .bind(id)
    .all();
  return c.json({ views: res.results });
});

assetsRouter.post('/cvs', async (c) => {
  const form = await c.req.formData();
  const file = form.get('file');
  const label = String(form.get('label') ?? '').trim();
  const setDefault = form.get('is_default') === '1' || form.get('is_default') === 'true';

  if (!(file instanceof File)) {
    return c.json({ error: 'يرجى اختيار ملف PDF' }, 400);
  }
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    return c.json({ error: 'الملف يجب أن يكون بصيغة PDF فقط' }, 400);
  }
  if (file.size === 0 || file.size > MAX_CV_BYTES) {
    return c.json({ error: 'حجم ملف PDF يجب أن لا يتجاوز 1.5 ميجابايت' }, 400);
  }

  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  // Check PDF magic header "%PDF"
  if (bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46) {
    return c.json({ error: 'الملف المرفوع ليس ملف PDF صالحاً' }, 400);
  }

  const db = c.env.DB;
  const existingCount = await db.prepare(`SELECT COUNT(*) as cnt FROM cvs`).first<{ cnt: number }>();
  const makeDefault = setDefault || (existingCount?.cnt ?? 0) === 0;

  const id = crypto.randomUUID();
  const shareToken = generateShareToken();
  const now = nowIso();
  const finalLabel = label || file.name.replace(/\.pdf$/i, '');

  const stmts: D1PreparedStatement[] = [];
  if (makeDefault) {
    stmts.push(db.prepare(`UPDATE cvs SET is_default = 0`));
  }
  stmts.push(
    db
      .prepare(
        `INSERT INTO cvs (id, label, filename, mime_type, size_bytes, pdf_blob, share_token, is_default, is_revoked, created_at)
         VALUES (?, ?, ?, 'application/pdf', ?, ?, ?, ?, 0, ?)`
      )
      .bind(id, finalLabel, file.name, file.size, bytes, shareToken, makeDefault ? 1 : 0, now)
  );

  await db.batch(stmts);
  return c.json(
    {
      cv: {
        id,
        label: finalLabel,
        filename: file.name,
        mime_type: 'application/pdf',
        size_bytes: file.size,
        share_token: shareToken,
        is_default: makeDefault ? 1 : 0,
        is_revoked: 0,
        created_at: now,
      },
    },
    201
  );
});

assetsRouter.patch('/cvs/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<Record<string, unknown>>();
  const db = c.env.DB;

  const stmts: D1PreparedStatement[] = [];
  if (body.is_default === true || body.is_default === 1) {
    stmts.push(db.prepare(`UPDATE cvs SET is_default = 0`));
    stmts.push(db.prepare(`UPDATE cvs SET is_default = 1 WHERE id = ?`).bind(id));
  }
  if ('is_revoked' in body) {
    stmts.push(db.prepare(`UPDATE cvs SET is_revoked = ? WHERE id = ?`).bind(body.is_revoked ? 1 : 0, id));
  }
  if (body.regenerate_token) {
    stmts.push(db.prepare(`UPDATE cvs SET share_token = ?, is_revoked = 0 WHERE id = ?`).bind(generateShareToken(), id));
  }
  if (typeof body.label === 'string' && body.label.trim()) {
    stmts.push(db.prepare(`UPDATE cvs SET label = ? WHERE id = ?`).bind(body.label.trim(), id));
  }

  if (stmts.length > 0) await db.batch(stmts);
  const cv = await db
    .prepare(`SELECT id, label, filename, mime_type, size_bytes, share_token, is_default, is_revoked, created_at FROM cvs WHERE id = ?`)
    .bind(id)
    .first<CvVersion>();
  return c.json({ cv });
});

assetsRouter.delete('/cvs/:id', async (c) => {
  const id = c.req.param('id');
  await c.env.DB.prepare(`DELETE FROM cvs WHERE id = ?`).bind(id).run();
  return c.json({ deleted: true });
});

// --- Templates (auto-seeded on first GET) ---
assetsRouter.get('/templates', async (c) => {
  const db = c.env.DB;
  let res = await db.prepare(`SELECT * FROM templates ORDER BY lang ASC, stage ASC, title ASC`).all<MessageTemplate>();
  if (res.results.length === 0) {
    const now = nowIso();
    const stmts = DEFAULT_TEMPLATES.map((t) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO templates (id, stage, lang, activity, title, subject, body, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(t.id, t.stage, t.lang, t.activity, t.title, t.subject, t.body, now)
    );
    await db.batch(stmts);
    res = await db.prepare(`SELECT * FROM templates ORDER BY lang ASC, stage ASC, title ASC`).all<MessageTemplate>();
  }
  return c.json({ templates: res.results });
});

assetsRouter.post('/templates', async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const title = String(body.title ?? '').trim();
  const tplBody = String(body.body ?? '').trim();
  const stage = String(body.stage ?? 'first_contact');
  if (!VALID_TEMPLATE_STAGES.has(stage)) return c.json({ error: 'مرحلة القالب غير صالحة' }, 400);
  const lang = body.lang === 'en' ? 'en' : 'ar';
  const activity = String(body.activity ?? 'general').trim() || 'general';
  const subject = typeof body.subject === 'string' ? body.subject.trim() || null : null;

  if (!title || !tplBody) return c.json({ error: 'العنوان ونص القالب مطلوبان' }, 400);

  const id = crypto.randomUUID();
  const now = nowIso();
  await c.env.DB.prepare(
    `INSERT INTO templates (id, stage, lang, activity, title, subject, body, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(id, stage, lang, activity, title, subject, tplBody, now)
    .run();

  const template = await c.env.DB.prepare(`SELECT * FROM templates WHERE id = ?`).bind(id).first<MessageTemplate>();
  return c.json({ template }, 201);
});

assetsRouter.put('/templates/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json<Record<string, unknown>>();
  const title = String(body.title ?? '').trim();
  const tplBody = String(body.body ?? '').trim();
  if (!title || !tplBody) return c.json({ error: 'العنوان ونص القالب مطلوبان' }, 400);
  const stage = String(body.stage ?? 'first_contact');
  if (!VALID_TEMPLATE_STAGES.has(stage)) return c.json({ error: 'مرحلة القالب غير صالحة' }, 400);

  const now = nowIso();
  await c.env.DB.prepare(
    `UPDATE templates SET stage = ?, lang = ?, activity = ?, title = ?, subject = ?, body = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      stage,
      body.lang === 'en' ? 'en' : 'ar',
      String(body.activity ?? 'general').trim() || 'general',
      title,
      typeof body.subject === 'string' ? body.subject.trim() || null : null,
      tplBody,
      now,
      id
    )
    .run();

  const template = await c.env.DB.prepare(`SELECT * FROM templates WHERE id = ?`).bind(id).first<MessageTemplate>();
  return c.json({ template });
});

assetsRouter.delete('/templates/:id', async (c) => {
  const id = c.req.param('id');
  await c.env.DB.prepare(`DELETE FROM templates WHERE id = ?`).bind(id).run();
  return c.json({ deleted: true });
});

// --- Settings & Quota Usage ---
assetsRouter.get('/settings', async (c) => {
  const db = c.env.DB;
  const [settingsRes, usageRes] = await db.batch([
    db.prepare(`SELECT key, value FROM settings`),
    db.prepare(`SELECT day, sku, count FROM api_usage ORDER BY day DESC LIMIT 60`),
  ]);

  const map = new Map<string, string>();
  for (const row of settingsRes.results as { key: string; value: string }[]) {
    map.set(row.key, row.value);
  }

  let profile = DEFAULT_USER_PROFILE;
  let keywords = DEFAULT_FILTER_KEYWORDS;
  let dailyTargets = { calls: 10, visits: 3, followups: 5 };
  try {
    if (map.has('profile')) profile = { ...DEFAULT_USER_PROFILE, ...JSON.parse(map.get('profile')!) };
  } catch { /* fallback to default */ }
  try {
    if (map.has('filter_keywords')) keywords = { ...DEFAULT_FILTER_KEYWORDS, ...JSON.parse(map.get('filter_keywords')!) };
  } catch { /* fallback to default */ }
  try {
    if (map.has('daily_targets')) dailyTargets = { ...dailyTargets, ...JSON.parse(map.get('daily_targets')!) };
  } catch { /* fallback to default */ }

  return c.json({
    profile,
    filter_keywords: keywords,
    daily_targets: dailyTargets,
    api_usage: usageRes.results,
  });
});

assetsRouter.put('/settings', async (c) => {
  const body = await c.req.json<{ profile?: unknown; filter_keywords?: unknown; daily_targets?: unknown }>();
  const db = c.env.DB;
  const now = nowIso();
  const stmts: D1PreparedStatement[] = [];

  if (body.profile) {
    stmts.push(
      db
        .prepare(`INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('profile', ?, ?)`)
        .bind(JSON.stringify(body.profile), now)
    );
  }
  if (body.filter_keywords) {
    stmts.push(
      db
        .prepare(`INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('filter_keywords', ?, ?)`)
        .bind(JSON.stringify(body.filter_keywords), now)
    );
  }
  if (body.daily_targets) {
    stmts.push(
      db
        .prepare(`INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('daily_targets', ?, ?)`)
        .bind(JSON.stringify(body.daily_targets), now)
    );
  }

  if (stmts.length > 0) await db.batch(stmts);
  return c.json({ ok: true });
});

// --- Full Export & Import (JSON Backup, supports ?include_photos=0) ---
assetsRouter.get('/backup/export', async (c) => {
  const db = c.env.DB;
  const includePhotos = c.req.query('include_photos') !== '0';
  const visitsSql = includePhotos
    ? `SELECT * FROM visits`
    : `SELECT id, company_id, contact_id, outcome, met_person, met_role, tech_stack, cv_handed, notes, NULL as photo_data, follow_up_date, visited_at, created_at FROM visits`;

  const [companies, contacts, calls, visits, interviews, templates, messages, cvViews, settings, apiUsage] = await db.batch([
    db.prepare(`SELECT * FROM companies`),
    db.prepare(`SELECT * FROM company_contacts`),
    db.prepare(`SELECT * FROM calls`),
    db.prepare(visitsSql),
    db.prepare(`SELECT * FROM interviews`),
    db.prepare(`SELECT * FROM templates`),
    db.prepare(`SELECT * FROM messages`),
    db.prepare(`SELECT * FROM cv_views`),
    db.prepare(`SELECT * FROM settings`),
    db.prepare(`SELECT * FROM api_usage`),
  ]);

  return c.json({
    version: 3,
    exported_at: nowIso(),
    include_photos: includePhotos,
    data: {
      companies: companies.results,
      company_contacts: contacts.results,
      calls: calls.results,
      visits: visits.results,
      interviews: interviews.results,
      templates: templates.results,
      messages: messages.results,
      cv_views: cvViews.results,
      settings: settings.results,
      api_usage: apiUsage.results,
    },
  });
});

assetsRouter.post('/backup/import', async (c) => {
  const payload = await c.req.json<{ data?: Record<string, Record<string, unknown>[]> }>();
  if (!payload?.data) return c.json({ error: 'ملف النسخة الاحتياطية غير صالح' }, 400);

  const db = c.env.DB;
  const {
    companies = [],
    company_contacts = [],
    calls = [],
    visits = [],
    interviews = [],
    templates = [],
    messages = [],
    cv_views = [],
    settings = [],
    api_usage = [],
  } = payload.data;

  const runInBatches = async (stmts: D1PreparedStatement[]) => {
    for (let i = 0; i < stmts.length; i += 35) {
      await db.batch(stmts.slice(i, i + 35));
    }
  };

  // Safe UPSERT companies (never DELETE+INSERT so child CASCADE rows & cv_views stay intact!)
  await runInBatches(
    companies.map((r) =>
      db
        .prepare(
          `INSERT INTO companies (
            id, name_ar, name_en, name_display, name_normalized, category, specialty,
            company_class, class_override, filter_reason, cr_number, district, address,
            lat, lng, coords_source, coords_expires_at, website, domain, has_developers,
            place_id, pipeline_status, hiring_stage, access_type, work_hours, careers_url,
            application_url, referred_by, detected_tech_stack, hiring_signal, hub_building,
            floor_suite, fit_score, score_reason, ats_platform, linkedin_url, whatsapp_url,
            has_mobile_app, engineering_proof,
            import_batch_id, do_not_contact, confidence, low_confidence, notes,
            last_contact_at, next_follow_up_at, source_type, source_url, source_id,
            fetched_at, last_verified, edited_fields, created_at, updated_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            name_ar = excluded.name_ar,
            name_en = excluded.name_en,
            name_display = excluded.name_display,
            name_normalized = excluded.name_normalized,
            category = excluded.category,
            specialty = excluded.specialty,
            company_class = excluded.company_class,
            class_override = excluded.class_override,
            filter_reason = excluded.filter_reason,
            cr_number = excluded.cr_number,
            district = excluded.district,
            address = excluded.address,
            lat = excluded.lat,
            lng = excluded.lng,
            coords_source = excluded.coords_source,
            coords_expires_at = excluded.coords_expires_at,
            website = excluded.website,
            domain = excluded.domain,
            has_developers = excluded.has_developers,
            place_id = excluded.place_id,
            pipeline_status = excluded.pipeline_status,
            hiring_stage = excluded.hiring_stage,
            access_type = excluded.access_type,
            work_hours = excluded.work_hours,
            careers_url = excluded.careers_url,
            application_url = excluded.application_url,
            referred_by = excluded.referred_by,
            detected_tech_stack = excluded.detected_tech_stack,
            hiring_signal = excluded.hiring_signal,
            hub_building = excluded.hub_building,
            floor_suite = excluded.floor_suite,
            fit_score = excluded.fit_score,
            score_reason = excluded.score_reason,
            ats_platform = excluded.ats_platform,
            linkedin_url = excluded.linkedin_url,
            whatsapp_url = excluded.whatsapp_url,
            has_mobile_app = excluded.has_mobile_app,
            engineering_proof = excluded.engineering_proof,
            import_batch_id = excluded.import_batch_id,
            do_not_contact = excluded.do_not_contact,
            confidence = excluded.confidence,
            low_confidence = excluded.low_confidence,
            notes = excluded.notes,
            last_contact_at = excluded.last_contact_at,
            next_follow_up_at = excluded.next_follow_up_at,
            source_type = excluded.source_type,
            source_url = excluded.source_url,
            source_id = excluded.source_id,
            fetched_at = excluded.fetched_at,
            last_verified = excluded.last_verified,
            edited_fields = excluded.edited_fields,
            updated_at = excluded.updated_at`
        )
        .bind(
          r.id, r.name_ar, r.name_en, r.name_display, r.name_normalized, r.category, r.specialty,
          r.company_class, r.class_override ?? 0, r.filter_reason, r.cr_number, r.district, r.address,
          r.lat, r.lng, r.coords_source, r.coords_expires_at, r.website, r.domain, r.has_developers ?? 'unknown',
          r.place_id, r.pipeline_status ?? 'new', r.hiring_stage ?? 'none', r.access_type ?? 'unknown',
          r.work_hours ?? null, r.careers_url ?? null, r.application_url ?? null, r.referred_by ?? null,
          r.detected_tech_stack ?? null, r.hiring_signal ?? 'unknown', r.hub_building ?? null,
          r.floor_suite ?? null, r.fit_score ?? null, r.score_reason ?? null, r.ats_platform ?? null, r.linkedin_url ?? null,
          r.whatsapp_url ?? null, r.has_mobile_app ?? 0, r.engineering_proof ?? null,
          r.import_batch_id ?? null, r.do_not_contact ?? 0, r.confidence, r.low_confidence ?? 0, r.notes,
          r.last_contact_at, r.next_follow_up_at, r.source_type, r.source_url, r.source_id,
          r.fetched_at, r.last_verified, r.edited_fields ?? '[]', r.created_at, r.updated_at
        )
    )
  );

  await runInBatches(
    company_contacts.map((r) =>
      db
        .prepare(
          `INSERT INTO company_contacts (
            id, company_id, contact_type, value, phone_type, owner_name, owner_role,
            linkedin_url, is_primary, whatsapp_consent, whatsapp_consent_at, source_type, source_url,
            fetched_at, last_verified, created_at, updated_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            contact_type = excluded.contact_type,
            value = excluded.value,
            phone_type = excluded.phone_type,
            owner_name = excluded.owner_name,
            owner_role = excluded.owner_role,
            linkedin_url = COALESCE(excluded.linkedin_url, company_contacts.linkedin_url),
            is_primary = excluded.is_primary,
            whatsapp_consent = excluded.whatsapp_consent,
            whatsapp_consent_at = excluded.whatsapp_consent_at,
            source_type = excluded.source_type,
            source_url = excluded.source_url,
            fetched_at = excluded.fetched_at,
            last_verified = excluded.last_verified,
            updated_at = excluded.updated_at`
        )
        .bind(
          r.id, r.company_id, r.contact_type, r.value, r.phone_type, r.owner_name, r.owner_role,
          r.linkedin_url ?? null, r.is_primary ?? 0, r.whatsapp_consent ?? 0, r.whatsapp_consent_at,
          r.source_type, r.source_url, r.fetched_at, r.last_verified, r.created_at, r.updated_at
        )
    )
  );

  await runInBatches(
    calls.map((r) =>
      db
        .prepare(
          `INSERT INTO calls (
            id, company_id, contact_id, outcome, contact_person, contact_role,
            appointment_at, whatsapp_consent, whatsapp_consent_at, notes, called_at, created_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            contact_id = excluded.contact_id,
            outcome = excluded.outcome,
            contact_person = excluded.contact_person,
            contact_role = excluded.contact_role,
            appointment_at = excluded.appointment_at,
            whatsapp_consent = excluded.whatsapp_consent,
            whatsapp_consent_at = excluded.whatsapp_consent_at,
            notes = excluded.notes,
            called_at = excluded.called_at`
        )
        .bind(
          r.id, r.company_id, r.contact_id, r.outcome, r.contact_person, r.contact_role,
          r.appointment_at, r.whatsapp_consent ?? 0, r.whatsapp_consent_at, r.notes, r.called_at, r.created_at
        )
    )
  );

  await runInBatches(
    visits.map((r) =>
      db
        .prepare(
          `INSERT INTO visits (
            id, company_id, contact_id, outcome, met_person, met_role, tech_stack,
            cv_handed, notes, photo_data, follow_up_date, visited_at, created_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            contact_id = excluded.contact_id,
            outcome = excluded.outcome,
            met_person = excluded.met_person,
            met_role = excluded.met_role,
            tech_stack = excluded.tech_stack,
            cv_handed = excluded.cv_handed,
            notes = excluded.notes,
            photo_data = COALESCE(excluded.photo_data, visits.photo_data),
            follow_up_date = excluded.follow_up_date,
            visited_at = excluded.visited_at`
        )
        .bind(
          r.id, r.company_id, r.contact_id ?? null, r.outcome, r.met_person, r.met_role, r.tech_stack,
          r.cv_handed ?? 0, r.notes, r.photo_data ?? null, r.follow_up_date, r.visited_at, r.created_at
        )
    )
  );

  await runInBatches(
    interviews.map((r) =>
      db
        .prepare(
          `INSERT INTO interviews (
            id, company_id, stage, scheduled_at, meeting_url, location,
            interviewers, salary_range, outcome, feedback, notes, created_at, updated_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            stage = excluded.stage,
            scheduled_at = excluded.scheduled_at,
            meeting_url = excluded.meeting_url,
            location = excluded.location,
            interviewers = excluded.interviewers,
            salary_range = excluded.salary_range,
            outcome = excluded.outcome,
            feedback = excluded.feedback,
            notes = excluded.notes,
            updated_at = excluded.updated_at`
        )
        .bind(
          r.id, r.company_id, r.stage ?? 'hr', r.scheduled_at, r.meeting_url, r.location,
          r.interviewers, r.salary_range, r.outcome ?? 'scheduled', r.feedback, r.notes, r.created_at, r.updated_at
        )
    )
  );

  await runInBatches(
    templates.map((r) =>
      db
        .prepare(
          `INSERT INTO templates (id, stage, lang, activity, title, subject, body, updated_at)
           VALUES (?,?,?,?,?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET
             stage = excluded.stage,
             lang = excluded.lang,
             activity = excluded.activity,
             title = excluded.title,
             subject = excluded.subject,
             body = excluded.body,
             updated_at = excluded.updated_at`
        )
        .bind(r.id, r.stage, r.lang, r.activity, r.title, r.subject, r.body, r.updated_at)
    )
  );

  let existingCvIds = new Set<string>();
  if (messages.length > 0 || cv_views.length > 0) {
    const existingCvsRes = await db.prepare(`SELECT id FROM cvs`).all<{ id: string }>();
    existingCvIds = new Set(existingCvsRes.results.map((r) => r.id));
  }

  await runInBatches(
    messages.map((r) =>
      db
        .prepare(
          `INSERT INTO messages (
            id, company_id, contact_id, channel, recipient, template_id, cv_id, subject, body, consent_present, sent_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            contact_id = excluded.contact_id,
            channel = excluded.channel,
            recipient = excluded.recipient,
            template_id = excluded.template_id,
            cv_id = COALESCE(excluded.cv_id, messages.cv_id),
            subject = excluded.subject,
            body = excluded.body,
            consent_present = excluded.consent_present,
            sent_at = excluded.sent_at`
        )
        .bind(
          r.id,
          r.company_id,
          r.contact_id,
          r.channel,
          r.recipient,
          r.template_id,
          typeof r.cv_id === 'string' && existingCvIds.has(r.cv_id) ? r.cv_id : null,
          r.subject,
          r.body,
          r.consent_present ?? 0,
          r.sent_at
        )
    )
  );

  if (cv_views.length > 0) {
    await runInBatches(
      cv_views
        .filter((r) => typeof r.cv_id === 'string' && existingCvIds.has(r.cv_id))
        .map((r) =>
          db
            .prepare(
              `INSERT OR IGNORE INTO cv_views (id, cv_id, company_id, viewed_at, user_agent, is_bot)
               VALUES (?, ?, ?, ?, ?, ?)`
            )
            .bind(r.id, r.cv_id, r.company_id ?? null, r.viewed_at, r.user_agent ?? null, r.is_bot ?? 0)
        )
    );
  }

  await runInBatches(
    settings.map((r) =>
      db
        .prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        )
        .bind(r.key, r.value, r.updated_at)
    )
  );

  await runInBatches(
    api_usage.map((r) =>
      db
        .prepare(
          `INSERT INTO api_usage (day, sku, count) VALUES (?, ?, ?)
           ON CONFLICT(day, sku) DO UPDATE SET count = excluded.count`
        )
        .bind(r.day, r.sku, r.count ?? 0)
    )
  );

  return c.json({
    restored: {
      companies: companies.length,
      contacts: company_contacts.length,
      calls: calls.length,
      visits: visits.length,
      interviews: interviews.length,
      templates: templates.length,
      messages: messages.length,
      cv_views: cv_views.length,
      api_usage: api_usage.length,
    },
  });
});
