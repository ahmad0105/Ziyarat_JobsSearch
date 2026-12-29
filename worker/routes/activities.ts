import { Hono } from 'hono';
import type { WorkerEnv } from '../auth';
import { addSaudiBusinessDaysIso } from '../../shared/saudiCalendar';

export const activitiesRouter = new Hono<{ Bindings: WorkerEnv }>();

const VALID_CALL_OUTCOMES = new Set([
  'no_answer', 'wrong_number', 'visit_welcomed', 'send_email', 'call_later', 'no_openings',
]);
const VALID_VISIT_OUTCOMES = new Set([
  'interested', 'no_openings', 'hopeless', 'visit_later', 'worth_researching',
]);
const VALID_INTERVIEW_STAGES = new Set([
  'hr', 'technical', 'system_design', 'live_coding', 'final', 'offer',
]);
const VALID_INTERVIEW_OUTCOMES = new Set([
  'scheduled', 'passed', 'rejected', 'offer', 'cancelled',
]);

// Max 200KB photo (base64 data URL is ~1.37x raw bytes => ~280,000 chars)
const MAX_PHOTO_CHARS = 285_000;

function nowIso(): string {
  return new Date().toISOString();
}

// --- Today Dashboard ---
activitiesRouter.get('/today', async (c) => {
  const db = c.env.DB;
  // Start & end of today in Asia/Riyadh (UTC+3)
  const riyadhNow = new Date(Date.now() + 3 * 3600 * 1000);
  const startOfTodayRiyadh = new Date(
    Date.UTC(riyadhNow.getUTCFullYear(), riyadhNow.getUTCMonth(), riyadhNow.getUTCDate(), 0, 0, 0) - 3 * 3600 * 1000
  ).toISOString();
  const endOfTodayRiyadh = new Date(
    Date.UTC(riyadhNow.getUTCFullYear(), riyadhNow.getUTCMonth(), riyadhNow.getUTCDate(), 23, 59, 59) - 3 * 3600 * 1000
  ).toISOString();

  const [
    followUpsRes,
    scheduledRes,
    statsRes,
    recentCallsRes,
    recentVisitsRes,
    interviewsRes,
    dailyProgressRes,
    targetsRes,
    missingNextRes,
    hotCvViewsRes,
    weekActivityRes,
  ] = await db.batch([
    db
      .prepare(
        `SELECT c.id, c.name_display, c.company_class, c.district, c.pipeline_status,
                c.hiring_stage, c.access_type, c.next_follow_up_at, c.last_contact_at,
                (SELECT cc.value FROM company_contacts cc WHERE cc.company_id = c.id AND cc.contact_type = 'phone'
                 ORDER BY CASE WHEN cc.phone_type = 'mobile' THEN 0 ELSE 1 END, cc.is_primary DESC LIMIT 1) as primary_phone,
                (SELECT cc.phone_type FROM company_contacts cc WHERE cc.company_id = c.id AND cc.contact_type = 'phone'
                 ORDER BY CASE WHEN cc.phone_type = 'mobile' THEN 0 ELSE 1 END, cc.is_primary DESC LIMIT 1) as primary_phone_type
         FROM companies c
         WHERE c.company_class != 'excluded' AND c.do_not_contact = 0
           AND COALESCE(c.hiring_stage, 'none') NOT IN ('rejected', 'dormant', 'hired')
           AND c.next_follow_up_at IS NOT NULL AND c.next_follow_up_at <= ?
         ORDER BY c.next_follow_up_at ASC LIMIT 30`
      )
      .bind(endOfTodayRiyadh),
    db
      .prepare(
        `SELECT c.id, c.name_display, c.company_class, c.district, c.address, c.lat, c.lng,
                c.access_type, c.work_hours, c.hub_building, c.next_follow_up_at,
                (SELECT cc.value FROM company_contacts cc WHERE cc.company_id = c.id AND cc.contact_type = 'phone'
                 ORDER BY CASE WHEN cc.phone_type = 'mobile' THEN 0 ELSE 1 END, cc.is_primary DESC LIMIT 1) as primary_phone
         FROM companies c
         WHERE c.company_class != 'excluded' AND c.pipeline_status = 'visit_scheduled'
         ORDER BY COALESCE(c.next_follow_up_at, c.updated_at) ASC LIMIT 20`
      ),
    db.prepare(`
      SELECT
        SUM(CASE WHEN company_class IN ('A','B') THEN 1 ELSE 0 END) as active_total,
        SUM(CASE WHEN company_class = 'A' THEN 1 ELSE 0 END) as class_a,
        SUM(CASE WHEN company_class = 'B' THEN 1 ELSE 0 END) as class_b,
        SUM(CASE WHEN pipeline_status = 'new' AND company_class != 'excluded' THEN 1 ELSE 0 END) as st_new,
        SUM(CASE WHEN pipeline_status = 'called' AND company_class != 'excluded' THEN 1 ELSE 0 END) as st_called,
        SUM(CASE WHEN pipeline_status = 'visit_scheduled' AND company_class != 'excluded' THEN 1 ELSE 0 END) as st_scheduled,
        SUM(CASE WHEN pipeline_status = 'visited' AND company_class != 'excluded' THEN 1 ELSE 0 END) as st_visited,
        SUM(CASE WHEN pipeline_status = 'follow_up' AND company_class != 'excluded' THEN 1 ELSE 0 END) as st_followup,
        SUM(CASE WHEN hiring_stage IN ('interview', 'tech_test', 'offer') AND company_class != 'excluded' THEN 1 ELSE 0 END) as st_interviewing
      FROM companies
    `),
    db.prepare(
      `SELECT cl.*, c.name_display as company_name
       FROM calls cl JOIN companies c ON c.id = cl.company_id
       ORDER BY cl.called_at DESC LIMIT 8`
    ),
    db.prepare(
      `SELECT v.id, v.company_id, v.outcome, v.met_person, v.cv_handed, v.visited_at, c.name_display as company_name
       FROM visits v JOIN companies c ON c.id = v.company_id
       ORDER BY v.visited_at DESC LIMIT 8`
    ),
    db.prepare(
      `SELECT i.*, c.name_display as company_name, c.district
       FROM interviews i JOIN companies c ON c.id = i.company_id
       WHERE i.outcome = 'scheduled'
       ORDER BY COALESCE(i.scheduled_at, i.created_at) ASC LIMIT 15`
    ),
    db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM calls WHERE called_at >= ?) as calls_today,
          (SELECT COUNT(*) FROM visits WHERE visited_at >= ?) as visits_today,
          (SELECT COUNT(*) FROM messages WHERE sent_at >= ?) as messages_today`
      )
      .bind(startOfTodayRiyadh, startOfTodayRiyadh, startOfTodayRiyadh),
    db.prepare(`SELECT value FROM settings WHERE key = 'daily_targets'`),
    db.prepare(
      `SELECT COUNT(*) as cnt FROM companies
       WHERE company_class != 'excluded' AND do_not_contact = 0
         AND pipeline_status IN ('called', 'visited', 'follow_up')
         AND COALESCE(hiring_stage, 'none') NOT IN ('rejected', 'dormant', 'hired')
         AND next_follow_up_at IS NULL`
    ),
    db
      .prepare(
        `SELECT
          c.id,
          c.name_display,
          c.company_class,
          c.district,
          c.pipeline_status,
          c.fit_score,
          COUNT(v.id) AS view_count,
          MAX(v.viewed_at) AS last_viewed_at,
          (SELECT cc.value FROM company_contacts cc WHERE cc.company_id = c.id AND cc.contact_type = 'phone'
           ORDER BY CASE WHEN cc.phone_type = 'mobile' THEN 0 ELSE 1 END, cc.is_primary DESC LIMIT 1) AS primary_phone
         FROM cv_views v
         JOIN companies c ON c.id = v.company_id
         WHERE v.is_bot = 0
           AND v.company_id IS NOT NULL
           AND v.viewed_at >= ?
           AND c.company_class != 'excluded'
           AND c.do_not_contact = 0
         GROUP BY c.id
         HAVING MAX(v.viewed_at) > COALESCE(c.last_contact_at, '')
         ORDER BY MAX(v.viewed_at) DESC
         LIMIT 10`
      )
      .bind(new Date(Date.now() - 14 * 86400 * 1000).toISOString()),
    db
      .prepare(
        `SELECT DISTINCT strftime('%Y-%m-%d', datetime(ts, '+3 hours')) AS riyadh_day FROM (
          SELECT called_at AS ts FROM calls WHERE called_at >= ?
          UNION ALL
          SELECT visited_at AS ts FROM visits WHERE visited_at >= ?
          UNION ALL
          SELECT sent_at AS ts FROM messages WHERE sent_at >= ?
        )`
      )
      .bind(
        new Date(Date.now() - 7 * 86400 * 1000).toISOString(),
        new Date(Date.now() - 7 * 86400 * 1000).toISOString(),
        new Date(Date.now() - 7 * 86400 * 1000).toISOString()
      ),
  ]);

  let dailyTargets = { calls: 10, visits: 3, followups: 5 };
  const targetRow = targetsRes.results[0] as { value?: string } | undefined;
  if (targetRow?.value) {
    try {
      dailyTargets = { ...dailyTargets, ...JSON.parse(targetRow.value) };
    } catch { /* keep default */ }
  }

  return c.json({
    hotCvViews: hotCvViewsRes.results,
    dueFollowUps: followUpsRes.results,
    scheduledVisits: scheduledRes.results,
    upcomingInterviews: interviewsRes.results,
    stats: statsRes.results[0] ?? {},
    dailyProgress: dailyProgressRes.results[0] ?? { calls_today: 0, visits_today: 0, messages_today: 0 },
    dailyTargets,
    missingNextAction: Number((missingNextRes.results[0] as { cnt?: number })?.cnt ?? 0),
    activeDaysThisWeek: (weekActivityRes.results as { riyadh_day: string }[]).map((r) => r.riyadh_day).filter(Boolean),
    recentCalls: recentCallsRes.results,
    recentVisits: recentVisitsRes.results,
  });
});

// --- Snooze or Clear Follow-Up (supports exact Saudi business-day ISO via `until`) ---
activitiesRouter.post('/companies/:id/snooze', async (c) => {
  const companyId = c.req.param('id');
  const body = await c.req.json<{ days?: number; clear?: boolean; until?: string }>();
  const now = nowIso();
  const parsedUntil =
    typeof body.until === 'string' && body.until.trim() && !Number.isNaN(Date.parse(body.until))
      ? new Date(body.until).toISOString()
      : null;
  const nextFollowUp = body.clear
    ? null
    : parsedUntil ??
      new Date(Date.now() + Math.max(1, Math.min(60, Number(body.days ?? 3))) * 86400 * 1000).toISOString();

  await c.env.DB.prepare(
    `UPDATE companies SET next_follow_up_at = ?, updated_at = ? WHERE id = ?`
  )
    .bind(nextFollowUp, now, companyId)
    .run();

  return c.json({ ok: true, next_follow_up_at: nextFollowUp });
});

// --- Bulk Snooze Follow-ups (atomic D1 batch, avoids 27+ sequential HTTP calls) ---
activitiesRouter.post('/followups/bulk-snooze', async (c) => {
  const body = await c.req.json<{ items?: Array<{ companyId?: string; follow_up_at?: string | null }> }>();
  const items = Array.isArray(body?.items) ? body.items.slice(0, 50) : [];
  if (items.length === 0) return c.json({ error: 'لا توجد عناصر للتحديث' }, 400);

  const now = nowIso();
  const stmts: D1PreparedStatement[] = [];
  for (const item of items) {
    const cid = typeof item.companyId === 'string' ? item.companyId.trim() : '';
    const nextAt = typeof item.follow_up_at === 'string' && item.follow_up_at.trim() ? item.follow_up_at.trim() : null;
    if (!cid) continue;
    stmts.push(
      c.env.DB.prepare(`UPDATE companies SET next_follow_up_at = ?, updated_at = ? WHERE id = ?`)
        .bind(nextAt, now, cid)
    );
  }
  if (stmts.length === 0) return c.json({ error: 'لا توجد شركات صالحة' }, 400);
  await c.env.DB.batch(stmts);
  return c.json({ ok: true, updated: stmts.length });
});

// --- Interviews CRUD ---
activitiesRouter.post('/companies/:id/interviews', async (c) => {
  const companyId = c.req.param('id');
  const body = await c.req.json<Record<string, unknown>>();
  const stage = VALID_INTERVIEW_STAGES.has(String(body.stage)) ? String(body.stage) : 'hr';
  const outcome = VALID_INTERVIEW_OUTCOMES.has(String(body.outcome)) ? String(body.outcome) : 'scheduled';

  const db = c.env.DB;
  const company = await db.prepare(`SELECT id FROM companies WHERE id = ?`).bind(companyId).first();
  if (!company) return c.json({ error: 'الشركة غير موجودة' }, 404);

  const id = crypto.randomUUID();
  const now = nowIso();
  const scheduledAt = typeof body.scheduled_at === 'string' && body.scheduled_at.trim() ? body.scheduled_at.trim() : null;
  const meetingUrl = typeof body.meeting_url === 'string' ? body.meeting_url.trim() || null : null;
  const location = typeof body.location === 'string' ? body.location.trim() || null : null;
  const interviewers = typeof body.interviewers === 'string' ? body.interviewers.trim() || null : null;
  const salaryRange = typeof body.salary_range === 'string' ? body.salary_range.trim() || null : null;
  const feedback = typeof body.feedback === 'string' ? body.feedback.trim() || null : null;
  const notes = typeof body.notes === 'string' ? body.notes.trim() || null : null;

  const nextHiringStage =
    outcome === 'offer' || stage === 'offer'
      ? 'offer'
      : outcome === 'rejected'
        ? 'rejected'
        : stage === 'live_coding'
          ? 'tech_test'
          : 'interview';

  await db.batch([
    db
      .prepare(
        `INSERT INTO interviews (
          id, company_id, stage, scheduled_at, meeting_url, location,
          interviewers, salary_range, outcome, feedback, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(id, companyId, stage, scheduledAt, meetingUrl, location, interviewers, salaryRange, outcome, feedback, notes, now, now),
    db
      .prepare(
        `UPDATE companies SET hiring_stage = ?, next_follow_up_at = COALESCE(?, next_follow_up_at), updated_at = ? WHERE id = ?`
      )
      .bind(nextHiringStage, scheduledAt, now, companyId),
  ]);

  const interview = await db.prepare(`SELECT * FROM interviews WHERE id = ?`).bind(id).first();
  return c.json({ interview, hiring_stage: nextHiringStage }, 201);
});

activitiesRouter.patch('/interviews/:interviewId', async (c) => {
  const interviewId = c.req.param('interviewId');
  const body = await c.req.json<Record<string, unknown>>();
  const db = c.env.DB;
  const existing = await db
    .prepare(`SELECT id, company_id, stage, outcome FROM interviews WHERE id = ?`)
    .bind(interviewId)
    .first<{ id: string; company_id: string; stage: string; outcome: string }>();
  if (!existing) return c.json({ error: 'المقابلة غير موجودة' }, 404);

  const now = nowIso();
  const updates: string[] = [];
  const params: unknown[] = [];

  for (const field of ['stage', 'scheduled_at', 'meeting_url', 'location', 'interviewers', 'salary_range', 'outcome', 'feedback', 'notes'] as const) {
    if (!(field in body)) continue;
    if (field === 'stage' && !VALID_INTERVIEW_STAGES.has(String(body[field]))) continue;
    if (field === 'outcome' && !VALID_INTERVIEW_OUTCOMES.has(String(body[field]))) continue;
    updates.push(`${field} = ?`);
    params.push(typeof body[field] === 'string' ? body[field].trim() || null : body[field]);
  }
  if (updates.length === 0) return c.json({ ok: true });
  updates.push(`updated_at = ?`);
  params.push(now, interviewId);

  const nextStage = VALID_INTERVIEW_STAGES.has(String(body.stage)) ? String(body.stage) : existing.stage;
  const nextOutcome = VALID_INTERVIEW_OUTCOMES.has(String(body.outcome)) ? String(body.outcome) : existing.outcome;
  const nextHiringStage =
    nextOutcome === 'offer' || nextStage === 'offer'
      ? 'offer'
      : nextOutcome === 'rejected'
        ? 'rejected'
        : nextOutcome === 'cancelled'
          ? 'dormant'
          : nextStage === 'live_coding'
            ? 'tech_test'
            : 'interview';

  await db.batch([
    db.prepare(`UPDATE interviews SET ${updates.join(', ')} WHERE id = ?`).bind(...params),
    db
      .prepare(`UPDATE companies SET hiring_stage = ?, updated_at = ? WHERE id = ?`)
      .bind(nextHiringStage, now, existing.company_id),
  ]);
  const interview = await db.prepare(`SELECT * FROM interviews WHERE id = ?`).bind(interviewId).first();
  return c.json({ interview, hiring_stage: nextHiringStage });
});

activitiesRouter.delete('/interviews/:interviewId', async (c) => {
  const interviewId = c.req.param('interviewId');
  await c.env.DB.prepare(`DELETE FROM interviews WHERE id = ?`).bind(interviewId).run();
  return c.json({ deleted: true });
});

// --- Log a Call ---
activitiesRouter.post('/companies/:id/calls', async (c) => {
  const companyId = c.req.param('id');
  const body = await c.req.json<Record<string, unknown>>();
  const outcome = String(body.outcome ?? '');

  if (!VALID_CALL_OUTCOMES.has(outcome)) {
    return c.json({ error: 'نتيجة المكالمة غير صالحة' }, 400);
  }

  const db = c.env.DB;
  const company = await db
    .prepare(`SELECT id, pipeline_status FROM companies WHERE id = ?`)
    .bind(companyId)
    .first<{ id: string; pipeline_status: string }>();
  if (!company) return c.json({ error: 'الشركة غير موجودة' }, 404);

  const id = crypto.randomUUID();
  const now = nowIso();
  const contactId = typeof body.contact_id === 'string' && body.contact_id ? body.contact_id : null;
  const contactPerson = typeof body.contact_person === 'string' ? body.contact_person.trim() || null : null;
  const contactRole = typeof body.contact_role === 'string' ? body.contact_role.trim() || null : null;
  const appointmentAt = typeof body.appointment_at === 'string' && body.appointment_at.trim() ? body.appointment_at.trim() : null;
  const waConsent = body.whatsapp_consent ? 1 : 0;
  const waConsentAt = waConsent ? now : null;
  const notes = typeof body.notes === 'string' ? body.notes.trim() || null : null;
  const calledAt = typeof body.called_at === 'string' && body.called_at ? body.called_at : now;

  let nextStatus = company.pipeline_status;
  if (outcome === 'visit_welcomed') {
    nextStatus = 'visit_scheduled';
  } else if (company.pipeline_status === 'new') {
    nextStatus = 'called';
  }

  // Smart auto follow-up scheduling — ONLY fills if no future reminder/appointment is already scheduled
  const autoCallFollowUp =
    outcome === 'no_answer' || outcome === 'call_later'
      ? addSaudiBusinessDaysIso(2)
      : outcome === 'send_email'
        ? addSaudiBusinessDaysIso(3)
        : outcome === 'visit_welcomed'
          ? addSaudiBusinessDaysIso(1)
          : null;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO calls (
          id, company_id, contact_id, outcome, contact_person, contact_role,
          appointment_at, whatsapp_consent, whatsapp_consent_at, notes, called_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(id, companyId, contactId, outcome, contactPerson, contactRole, appointmentAt, waConsent, waConsentAt, notes, calledAt, now),
    db
      .prepare(
        `UPDATE companies SET
          pipeline_status = ?,
          last_contact_at = ?,
          next_follow_up_at = CASE
            WHEN ? IS NOT NULL THEN ?
            WHEN ? IS NOT NULL AND (next_follow_up_at IS NULL OR next_follow_up_at <= ?) THEN ?
            WHEN next_follow_up_at IS NOT NULL AND next_follow_up_at <= ? THEN NULL
            ELSE next_follow_up_at
          END,
          updated_at = ?
         WHERE id = ?`
      )
      .bind(nextStatus, calledAt, appointmentAt, appointmentAt, autoCallFollowUp, now, autoCallFollowUp, now, now, companyId),
  ];

  if (contactId && (waConsent || contactPerson || contactRole)) {
    stmts.push(
      db
        .prepare(
          `UPDATE company_contacts SET
            whatsapp_consent = CASE WHEN ? = 1 THEN 1 ELSE whatsapp_consent END,
            whatsapp_consent_at = CASE WHEN ? = 1 THEN ? ELSE whatsapp_consent_at END,
            owner_name = COALESCE(?, owner_name),
            owner_role = COALESCE(?, owner_role),
            last_verified = ?,
            updated_at = ?
           WHERE id = ? AND company_id = ?`
        )
        .bind(waConsent, waConsent, now, contactPerson, contactRole, now, now, contactId, companyId)
    );
  }

  await db.batch(stmts);
  return c.json({ id, pipeline_status: nextStatus }, 201);
});

async function recomputeCompanyActivityState(
  db: D1Database,
  companyId: string,
  followUpPatch?: { set: boolean; value: string | null }
): Promise<{ pipeline_status: string; last_contact_at: string | null }> {
  const [callsRes, visitsRes, msgsRes] = await db.batch([
    db.prepare(`SELECT outcome, appointment_at, called_at FROM calls WHERE company_id = ? ORDER BY called_at DESC`).bind(companyId),
    db.prepare(`SELECT outcome, follow_up_date, visited_at FROM visits WHERE company_id = ? ORDER BY visited_at DESC`).bind(companyId),
    db.prepare(`SELECT sent_at FROM messages WHERE company_id = ? ORDER BY sent_at DESC LIMIT 1`).bind(companyId),
  ]);

  const calls = callsRes.results as Array<{ outcome: string; appointment_at: string | null; called_at: string }>;
  const visits = visitsRes.results as Array<{ outcome: string; follow_up_date: string | null; visited_at: string }>;
  const msgs = msgsRes.results as Array<{ sent_at: string }>;

  const timestamps: string[] = [];
  if (calls[0]?.called_at) timestamps.push(calls[0].called_at);
  if (visits[0]?.visited_at) timestamps.push(visits[0].visited_at);
  if (msgs[0]?.sent_at) timestamps.push(msgs[0].sent_at);
  timestamps.sort((a, b) => (Date.parse(b) || 0) - (Date.parse(a) || 0));
  const lastContactAt = timestamps[0] ?? null;

  const nowMs = Date.now();
  const hasFutureAppt = calls.some((cl) => cl.outcome === 'visit_welcomed' && (!cl.appointment_at || (Date.parse(cl.appointment_at) || 0) >= nowMs));
  const latestVisit = visits[0];
  let nextStatus = 'new';

  if (latestVisit) {
    nextStatus = latestVisit.follow_up_date ? 'follow_up' : 'visited';
  } else if (hasFutureAppt) {
    nextStatus = 'visit_scheduled';
  } else if (calls.length > 0) {
    nextStatus = 'called';
  } else if (msgs.length > 0) {
    nextStatus = 'follow_up';
  }

  if (followUpPatch?.set) {
    await db
      .prepare(`UPDATE companies SET pipeline_status = ?, last_contact_at = ?, next_follow_up_at = ?, updated_at = ? WHERE id = ?`)
      .bind(nextStatus, lastContactAt, followUpPatch.value, nowIso(), companyId)
      .run();
  } else {
    await db
      .prepare(`UPDATE companies SET pipeline_status = ?, last_contact_at = ?, updated_at = ? WHERE id = ?`)
      .bind(nextStatus, lastContactAt, nowIso(), companyId)
      .run();
  }

  return { pipeline_status: nextStatus, last_contact_at: lastContactAt };
}

activitiesRouter.patch('/companies/:id/calls/:callId', async (c) => {
  const { id, callId } = c.req.param();
  const db = c.env.DB;
  const existing = await db
    .prepare(`SELECT * FROM calls WHERE id = ? AND company_id = ?`)
    .bind(callId, id)
    .first<{ id: string; outcome: string; whatsapp_consent: number }>();
  if (!existing) return c.json({ error: 'المكالمة غير موجودة' }, 404);

  const body = await c.req.json<Record<string, unknown>>();
  const updates: string[] = [];
  const params: unknown[] = [];

  if ('outcome' in body) {
    const out = String(body.outcome ?? '');
    if (!VALID_CALL_OUTCOMES.has(out)) return c.json({ error: 'نتيجة المكالمة غير صالحة' }, 400);
    updates.push(`outcome = ?`);
    params.push(out);
  }
  if ('contact_person' in body) {
    updates.push(`contact_person = ?`);
    params.push(typeof body.contact_person === 'string' ? body.contact_person.trim() || null : null);
  }
  if ('contact_role' in body) {
    updates.push(`contact_role = ?`);
    params.push(typeof body.contact_role === 'string' ? body.contact_role.trim() || null : null);
  }
  if ('appointment_at' in body) {
    updates.push(`appointment_at = ?`);
    params.push(typeof body.appointment_at === 'string' && body.appointment_at.trim() ? body.appointment_at.trim() : null);
  }
  if ('whatsapp_consent' in body) {
    const consent = body.whatsapp_consent ? 1 : 0;
    updates.push(`whatsapp_consent = ?`, `whatsapp_consent_at = ?`);
    params.push(consent, consent ? nowIso() : null);
  }
  if ('notes' in body) {
    updates.push(`notes = ?`);
    params.push(typeof body.notes === 'string' ? body.notes.trim() || null : null);
  }

  if (updates.length > 0) {
    params.push(callId, id);
    await db.prepare(`UPDATE calls SET ${updates.join(', ')} WHERE id = ? AND company_id = ?`).bind(...params).run();
  }

  const apptPatch =
    'appointment_at' in body
      ? {
          set: true,
          value: typeof body.appointment_at === 'string' && body.appointment_at.trim() ? body.appointment_at.trim() : null,
        }
      : undefined;
  const state = await recomputeCompanyActivityState(db, id, apptPatch);
  const call = await db.prepare(`SELECT * FROM calls WHERE id = ?`).bind(callId).first();
  return c.json({ call, ...state });
});

activitiesRouter.delete('/companies/:id/calls/:callId', async (c) => {
  const { id, callId } = c.req.param();
  const db = c.env.DB;
  await db.prepare(`DELETE FROM calls WHERE id = ? AND company_id = ?`).bind(callId, id).run();
  const state = await recomputeCompanyActivityState(db, id);
  return c.json({ deleted: true, ...state });
});

// --- Log a Visit (under 30 seconds!) ---
activitiesRouter.post('/companies/:id/visits', async (c) => {
  const companyId = c.req.param('id');
  const body = await c.req.json<Record<string, unknown>>();
  const outcome = String(body.outcome ?? '');

  if (!VALID_VISIT_OUTCOMES.has(outcome)) {
    return c.json({ error: 'نتيجة الزيارة غير صالحة' }, 400);
  }

  const photoData = typeof body.photo_data === 'string' && body.photo_data.trim() ? body.photo_data.trim() : null;
  if (photoData && photoData.length > MAX_PHOTO_CHARS) {
    return c.json({ error: 'حجم الصورة يتجاوز الحد الأقصى (200 كيلوبايت)' }, 400);
  }

  const db = c.env.DB;
  const company = await db
    .prepare(`SELECT id, detected_tech_stack FROM companies WHERE id = ?`)
    .bind(companyId)
    .first<{ id: string; detected_tech_stack: string | null }>();
  if (!company) return c.json({ error: 'الشركة غير موجودة' }, 404);

  const id = crypto.randomUUID();
  const now = nowIso();
  const metPerson = typeof body.met_person === 'string' ? body.met_person.trim() || null : null;
  const metRole = typeof body.met_role === 'string' ? body.met_role.trim() || null : null;
  const techStack = typeof body.tech_stack === 'string' ? body.tech_stack.trim() || null : null;
  const cvHanded = body.cv_handed ? 1 : 0;
  const notes = typeof body.notes === 'string' ? body.notes.trim() || null : null;
  const followUpDate = typeof body.follow_up_date === 'string' && body.follow_up_date.trim() ? body.follow_up_date.trim() : null;
  const visitedAt = typeof body.visited_at === 'string' && body.visited_at ? body.visited_at : now;

  // Merge newly discovered visit tech stack into company.detected_tech_stack without losing existing tags
  let nextDetectedStack = company.detected_tech_stack;
  if (techStack) {
    const existingSet = new Map<string, string>();
    for (const item of `${company.detected_tech_stack ?? ''},${techStack}`.split(/[,،]/)) {
      const clean = item.trim();
      if (!clean) continue;
      if (!existingSet.has(clean.toLowerCase())) existingSet.set(clean.toLowerCase(), clean);
    }
    nextDetectedStack = Array.from(existingSet.values()).join(', ') || null;
  }

  const autoVisitFollowUp =
    outcome === 'interested'
      ? addSaudiBusinessDaysIso(2)
      : outcome === 'worth_researching'
        ? addSaudiBusinessDaysIso(3)
        : outcome === 'visit_later'
          ? addSaudiBusinessDaysIso(5)
          : null;
  const nextStatus = followUpDate || autoVisitFollowUp ? 'follow_up' : 'visited';

  await db.batch([
    db
      .prepare(
        `INSERT INTO visits (
          id, company_id, outcome, met_person, met_role, tech_stack,
          cv_handed, notes, photo_data, follow_up_date, visited_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(id, companyId, outcome, metPerson, metRole, techStack, cvHanded, notes, photoData, followUpDate, visitedAt, now),
    db
      .prepare(
        `UPDATE companies SET
          pipeline_status = ?,
          detected_tech_stack = ?,
          last_contact_at = ?,
          next_follow_up_at = CASE
            WHEN ? IS NOT NULL THEN ?
            WHEN ? IS NOT NULL AND (next_follow_up_at IS NULL OR next_follow_up_at <= ?) THEN ?
            WHEN next_follow_up_at IS NOT NULL AND next_follow_up_at <= ? THEN NULL
            ELSE next_follow_up_at
          END,
          updated_at = ?
         WHERE id = ?`
      )
      .bind(nextStatus, nextDetectedStack, visitedAt, followUpDate, followUpDate, autoVisitFollowUp, now, autoVisitFollowUp, now, now, companyId),
  ]);

  return c.json({ id, pipeline_status: nextStatus }, 201);
});

activitiesRouter.patch('/companies/:id/visits/:visitId', async (c) => {
  const { id, visitId } = c.req.param();
  const db = c.env.DB;
  const existing = await db
    .prepare(`SELECT id FROM visits WHERE id = ? AND company_id = ?`)
    .bind(visitId, id)
    .first<{ id: string }>();
  if (!existing) return c.json({ error: 'الزيارة غير موجودة' }, 404);

  const body = await c.req.json<Record<string, unknown>>();
  const updates: string[] = [];
  const params: unknown[] = [];

  if ('outcome' in body) {
    const out = String(body.outcome ?? '');
    if (!VALID_VISIT_OUTCOMES.has(out)) return c.json({ error: 'نتيجة الزيارة غير صالحة' }, 400);
    updates.push(`outcome = ?`);
    params.push(out);
  }
  if ('met_person' in body) {
    updates.push(`met_person = ?`);
    params.push(typeof body.met_person === 'string' ? body.met_person.trim() || null : null);
  }
  if ('met_role' in body) {
    updates.push(`met_role = ?`);
    params.push(typeof body.met_role === 'string' ? body.met_role.trim() || null : null);
  }
  if ('tech_stack' in body) {
    updates.push(`tech_stack = ?`);
    params.push(typeof body.tech_stack === 'string' ? body.tech_stack.trim() || null : null);
  }
  if ('cv_handed' in body) {
    updates.push(`cv_handed = ?`);
    params.push(body.cv_handed ? 1 : 0);
  }
  if ('notes' in body) {
    updates.push(`notes = ?`);
    params.push(typeof body.notes === 'string' ? body.notes.trim() || null : null);
  }
  if ('follow_up_date' in body) {
    updates.push(`follow_up_date = ?`);
    params.push(typeof body.follow_up_date === 'string' && body.follow_up_date.trim() ? body.follow_up_date.trim() : null);
  }

  if (updates.length > 0) {
    params.push(visitId, id);
    await db.prepare(`UPDATE visits SET ${updates.join(', ')} WHERE id = ? AND company_id = ?`).bind(...params).run();
  }

  const followPatch =
    'follow_up_date' in body
      ? {
          set: true,
          value: typeof body.follow_up_date === 'string' && body.follow_up_date.trim() ? body.follow_up_date.trim() : null,
        }
      : undefined;
  const state = await recomputeCompanyActivityState(db, id, followPatch);
  const visit = await db.prepare(`SELECT * FROM visits WHERE id = ?`).bind(visitId).first();
  return c.json({ visit, ...state });
});

activitiesRouter.delete('/companies/:id/visits/:visitId', async (c) => {
  const { id, visitId } = c.req.param();
  const db = c.env.DB;
  await db.prepare(`DELETE FROM visits WHERE id = ? AND company_id = ?`).bind(visitId, id).run();
  const state = await recomputeCompanyActivityState(db, id);
  return c.json({ deleted: true, ...state });
});

// --- Log an Outreach Message (WhatsApp / Email) ---
activitiesRouter.post('/companies/:id/messages', async (c) => {
  const companyId = c.req.param('id');
  const body = await c.req.json<Record<string, unknown>>();
  const channel = body.channel === 'email' ? 'email' : 'whatsapp';
  const recipient = typeof body.recipient === 'string' ? body.recipient.trim() : '';
  const msgBody = typeof body.body === 'string' ? body.body.trim() : '';

  if (!recipient || !msgBody) {
    return c.json({ error: 'المستلم ونص الرسالة مطلوبان' }, 400);
  }

  const db = c.env.DB;
  const company = await db
    .prepare(`SELECT id FROM companies WHERE id = ?`)
    .bind(companyId)
    .first<{ id: string }>();
  if (!company) return c.json({ error: 'الشركة غير موجودة' }, 404);

  const id = crypto.randomUUID();
  const now = nowIso();

  await db.batch([
    db
      .prepare(
        `INSERT INTO messages (
          id, company_id, contact_id, channel, recipient, template_id,
          cv_id, subject, body, consent_present, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        companyId,
        typeof body.contact_id === 'string' ? body.contact_id || null : null,
        channel,
        recipient,
        typeof body.template_id === 'string' ? body.template_id || null : null,
        typeof body.cv_id === 'string' ? body.cv_id || null : null,
        typeof body.subject === 'string' ? body.subject.trim() || null : null,
        msgBody,
        body.consent_present ? 1 : 0,
        now
      ),
    db
      .prepare(
        `UPDATE companies SET
          pipeline_status = CASE WHEN pipeline_status = 'new' THEN 'follow_up' ELSE pipeline_status END,
          last_contact_at = ?,
          updated_at = ?
         WHERE id = ?`
      )
      .bind(now, now, companyId),
  ]);

  return c.json({ id, sent_at: now }, 201);
});
