import { Hono } from 'hono';
import type { WorkerEnv } from '../auth';

export const statsRouter = new Hono<{ Bindings: WorkerEnv }>();

// --- Analytics & Pipeline Stats ---
statsRouter.get('/stats', async (c) => {
  const db = c.env.DB;

  const [
    classRes,
    pipelineRes,
    hiringRes,
    callOutcomesRes,
    visitOutcomesRes,
    cvHandedRes,
    messagesRes,
    phoneTypesRes,
    districtsRes,
  ] = await db.batch([
    db.prepare(`
      SELECT
        COUNT(*) as total_all,
        SUM(CASE WHEN company_class = 'A' THEN 1 ELSE 0 END) as class_a,
        SUM(CASE WHEN company_class = 'B' THEN 1 ELSE 0 END) as class_b,
        SUM(CASE WHEN company_class = 'excluded' THEN 1 ELSE 0 END) as class_excluded
      FROM companies
    `),
    db.prepare(`
      SELECT pipeline_status, COUNT(*) as cnt
      FROM companies
      WHERE company_class != 'excluded'
      GROUP BY pipeline_status
    `),
    db.prepare(`
      SELECT COALESCE(hiring_stage, 'none') as hiring_stage, COUNT(*) as cnt
      FROM companies
      WHERE company_class != 'excluded'
      GROUP BY COALESCE(hiring_stage, 'none')
    `),
    db.prepare(`
      SELECT outcome, COUNT(*) as cnt
      FROM calls
      GROUP BY outcome
    `),
    db.prepare(`
      SELECT outcome, COUNT(*) as cnt
      FROM visits
      GROUP BY outcome
    `),
    db.prepare(`
      SELECT SUM(CASE WHEN cv_handed = 1 THEN 1 ELSE 0 END) as cv_handed_total
      FROM visits
    `),
    db.prepare(`
      SELECT channel, COUNT(*) as cnt
      FROM messages
      GROUP BY channel
    `),
    db.prepare(`
      SELECT COALESCE(phone_type, 'other') as phone_type, COUNT(*) as cnt
      FROM company_contacts
      WHERE contact_type = 'phone'
      GROUP BY COALESCE(phone_type, 'other')
    `),
    db.prepare(`
      SELECT
        district,
        COUNT(*) as cnt,
        SUM(CASE WHEN pipeline_status != 'new' THEN 1 ELSE 0 END) as contacted,
        SUM(CASE WHEN pipeline_status IN ('visited', 'follow_up') THEN 1 ELSE 0 END) as visited
      FROM companies
      WHERE company_class != 'excluded'
        AND district IS NOT NULL
        AND TRIM(district) != ''
      GROUP BY district
      ORDER BY cnt DESC
      LIMIT 15
    `),
  ]);

  const clsRow = (classRes.results[0] as {
    total_all?: number;
    class_a?: number;
    class_b?: number;
    class_excluded?: number;
  }) ?? {};

  const classes = {
    A: Number(clsRow.class_a ?? 0),
    B: Number(clsRow.class_b ?? 0),
    excluded: Number(clsRow.class_excluded ?? 0),
  };

  const pipeline: Record<string, number> = {
    new: 0,
    called: 0,
    visit_scheduled: 0,
    visited: 0,
    follow_up: 0,
  };
  for (const row of pipelineRes.results as { pipeline_status: string; cnt: number }[]) {
    pipeline[row.pipeline_status] = Number(row.cnt ?? 0);
  }

  const callOutcomes: Record<string, number> = {
    no_answer: 0,
    wrong_number: 0,
    visit_welcomed: 0,
    send_email: 0,
    call_later: 0,
    no_openings: 0,
  };
  let totalCalls = 0;
  for (const row of callOutcomesRes.results as { outcome: string; cnt: number }[]) {
    const n = Number(row.cnt ?? 0);
    callOutcomes[row.outcome] = n;
    totalCalls += n;
  }

  const visitOutcomes: Record<string, number> = {
    interested: 0,
    no_openings: 0,
    hopeless: 0,
    visit_later: 0,
    worth_researching: 0,
  };
  let totalVisits = 0;
  for (const row of visitOutcomesRes.results as { outcome: string; cnt: number }[]) {
    const n = Number(row.cnt ?? 0);
    visitOutcomes[row.outcome] = n;
    totalVisits += n;
  }

  const messagesByChannel: Record<string, number> = {
    whatsapp: 0,
    email: 0,
  };
  let totalMessages = 0;
  for (const row of messagesRes.results as { channel: string; cnt: number }[]) {
    const n = Number(row.cnt ?? 0);
    messagesByChannel[row.channel] = n;
    totalMessages += n;
  }

  const phoneTypes: Record<string, number> = {
    mobile: 0,
    landline: 0,
    unified: 0,
    toll_free: 0,
    other: 0,
  };
  for (const row of phoneTypesRes.results as { phone_type: string; cnt: number }[]) {
    phoneTypes[row.phone_type] = Number(row.cnt ?? 0);
  }

  const topDistricts = (
    districtsRes.results as { district: string; cnt: number; contacted?: number; visited?: number }[]
  ).map((r) => {
    const count = Number(r.cnt ?? 0);
    const contacted = Number(r.contacted ?? 0);
    const visited = Number(r.visited ?? 0);
    return {
      district: r.district,
      count,
      contacted,
      visited,
      coverage_pct: count > 0 ? Math.round((contacted / count) * 100) : 0,
    };
  });

  const hiringStages: Record<string, number> = {
    none: 0,
    interview: 0,
    tech_test: 0,
    offer: 0,
    hired: 0,
    rejected: 0,
    dormant: 0,
  };
  for (const row of hiringRes.results as { hiring_stage: string; cnt: number }[]) {
    hiringStages[row.hiring_stage] = Number(row.cnt ?? 0);
  }

  const cvHandedTotal = Number(
    (cvHandedRes.results[0] as { cv_handed_total?: number } | undefined)?.cv_handed_total ?? 0
  );

  const contactedCount =
    (pipeline.called ?? 0) +
    (pipeline.visit_scheduled ?? 0) +
    (pipeline.visited ?? 0) +
    (pipeline.follow_up ?? 0);
  const visitedCount = (pipeline.visited ?? 0) + (pipeline.follow_up ?? 0);
  const interviewingCount =
    (hiringStages.interview ?? 0) +
    (hiringStages.tech_test ?? 0) +
    (hiringStages.offer ?? 0) +
    (hiringStages.hired ?? 0);

  return c.json({
    totals: {
      all: Number(clsRow.total_all ?? 0),
      active: classes.A + classes.B,
      calls: totalCalls,
      visits: totalVisits,
      cv_handed: cvHandedTotal,
      messages: totalMessages,
    },
    classes,
    pipeline,
    hiring_stages: hiringStages,
    funnel: {
      active: classes.A + classes.B,
      contacted: contactedCount,
      visited: visitedCount,
      interested: visitOutcomes.interested ?? 0,
      interviewing: interviewingCount,
      offers: (hiringStages.offer ?? 0) + (hiringStages.hired ?? 0),
    },
    call_outcomes: callOutcomes,
    visit_outcomes: visitOutcomes,
    messages_by_channel: messagesByChannel,
    phone_types: phoneTypes,
    top_districts: topDistricts,
  });
});

// --- Smart Priority Queue (Top 30 active companies) ---
interface PriorityRow {
  id: string;
  name_display: string;
  company_class: string;
  district: string | null;
  specialty: string | null;
  category: string | null;
  pipeline_status: string;
  has_developers: string;
  low_confidence: number;
  last_contact_at: string | null;
  next_follow_up_at: string | null;
  has_mobile: number;
  has_email: number;
  is_overdue: number;
  primary_phone: string | null;
  primary_email: string | null;
  score: number;
}

statsRouter.get('/priority', async (c) => {
  const db = c.env.DB;
  const now = new Date().toISOString();

  const res = await db
    .prepare(
      `SELECT
        c.id,
        c.name_display,
        c.company_class,
        c.district,
        c.specialty,
        c.category,
        c.pipeline_status,
        c.has_developers,
        c.low_confidence,
        c.last_contact_at,
        c.next_follow_up_at,
        EXISTS (
          SELECT 1 FROM company_contacts cc
          WHERE cc.company_id = c.id AND cc.contact_type = 'phone' AND cc.phone_type = 'mobile'
        ) AS has_mobile,
        EXISTS (
          SELECT 1 FROM company_contacts cc
          WHERE cc.company_id = c.id AND cc.contact_type = 'email'
        ) AS has_email,
        CASE
          WHEN c.next_follow_up_at IS NOT NULL AND c.next_follow_up_at <= ? THEN 1
          ELSE 0
        END AS is_overdue,
        (
          SELECT cc.value FROM company_contacts cc
          WHERE cc.company_id = c.id AND cc.contact_type = 'phone'
          ORDER BY CASE WHEN cc.phone_type = 'mobile' THEN 0 ELSE 1 END, cc.is_primary DESC, cc.created_at ASC
          LIMIT 1
        ) AS primary_phone,
        (
          SELECT cc.value FROM company_contacts cc
          WHERE cc.company_id = c.id AND cc.contact_type = 'email'
          ORDER BY cc.is_primary DESC, cc.created_at ASC
          LIMIT 1
        ) AS primary_email,
        (
          (CASE WHEN c.company_class = 'A' THEN 40 ELSE 0 END) +
          (CASE WHEN c.has_developers = 'yes' THEN 25 ELSE 0 END) +
          (CASE WHEN EXISTS (
            SELECT 1 FROM company_contacts cc
            WHERE cc.company_id = c.id AND cc.contact_type = 'phone' AND cc.phone_type = 'mobile'
          ) THEN 15 ELSE 0 END) +
          (CASE WHEN EXISTS (
            SELECT 1 FROM company_contacts cc
            WHERE cc.company_id = c.id AND cc.contact_type = 'email'
          ) THEN 5 ELSE 0 END) +
          (CASE WHEN c.last_contact_at IS NULL THEN 15 ELSE 0 END) +
          (CASE WHEN c.next_follow_up_at IS NOT NULL AND c.next_follow_up_at <= ? THEN 30 ELSE 0 END) +
          (CASE WHEN c.hiring_signal = 'active' THEN 20 ELSE 0 END) +
          (CASE WHEN c.referred_by IS NOT NULL AND TRIM(c.referred_by) != '' THEN 20 ELSE 0 END) +
          (CASE WHEN c.low_confidence = 1 THEN -15 ELSE 0 END) +
          (CASE WHEN EXISTS (
            SELECT 1 FROM visits v WHERE v.company_id = c.id AND v.outcome IN ('hopeless', 'no_openings')
          ) THEN -35 ELSE 0 END)
        ) AS score
      FROM companies c
      WHERE c.company_class != 'excluded'
        AND c.do_not_contact = 0
        AND COALESCE(c.hiring_stage, 'none') NOT IN ('rejected', 'dormant', 'hired')
      ORDER BY score DESC, c.updated_at DESC
      LIMIT 30`
    )
    .bind(now, now)
    .all<PriorityRow>();

  const items = res.results.map((row) => {
    const reasons: string[] = [];
    if (row.company_class === 'A') reasons.push('فئة A (+40)');
    if (row.has_developers === 'yes') reasons.push('لديها مطورون (+25)');
    if (row.has_mobile) reasons.push('رقم جوال (+15)');
    if (row.has_email) reasons.push('بريد إلكتروني (+5)');
    if (!row.last_contact_at) reasons.push('لم يتم التواصل (+15)');
    if (row.is_overdue) reasons.push('متابعة متأخرة (+30)');
    if (row.low_confidence === 1) reasons.push('ثقة منخفضة (-15)');

    return {
      ...row,
      score: Number(row.score ?? 0),
      reasons,
    };
  });

  return c.json({ items, total: items.length });
});
