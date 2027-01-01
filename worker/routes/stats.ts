import { Hono } from 'hono';
import type { WorkerEnv } from '../auth';

export const statsRouter = new Hono<{ Bindings: WorkerEnv }>();

// --- Analytics & Pipeline Stats ---
statsRouter.get('/stats', async (c) => {
  const db = c.env.DB;
  const sevenDaysAgo = new Date(Date.now() - 7 * 86400 * 1000).toISOString();
  const fourteenDaysAgo = new Date(Date.now() - 14 * 86400 * 1000).toISOString();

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
    weeklyRes,
    fitBandsRes,
    callHoursRes,
    staleWarmRes,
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
    db
      .prepare(`
        SELECT
          (SELECT COUNT(*) FROM calls WHERE called_at >= ?) AS calls_7d,
          (SELECT COUNT(*) FROM calls WHERE called_at >= ? AND called_at < ?) AS calls_prev7d,
          (SELECT COUNT(*) FROM visits WHERE visited_at >= ?) AS visits_7d,
          (SELECT COUNT(*) FROM visits WHERE visited_at >= ? AND visited_at < ?) AS visits_prev7d,
          (SELECT COUNT(*) FROM messages WHERE sent_at >= ?) AS messages_7d,
          (SELECT COUNT(*) FROM messages WHERE sent_at >= ? AND sent_at < ?) AS messages_prev7d,
          (SELECT COUNT(*) FROM cv_views WHERE is_bot = 0 AND viewed_at >= ?) AS cv_views_7d,
          (SELECT COUNT(*) FROM cv_views WHERE is_bot = 0 AND viewed_at >= ? AND viewed_at < ?) AS cv_views_prev7d
      `)
      .bind(
        sevenDaysAgo, fourteenDaysAgo, sevenDaysAgo,
        sevenDaysAgo, fourteenDaysAgo, sevenDaysAgo,
        sevenDaysAgo, fourteenDaysAgo, sevenDaysAgo,
        sevenDaysAgo, fourteenDaysAgo, sevenDaysAgo
      ),
    db.prepare(`
      SELECT
        CASE
          WHEN COALESCE(fit_score, 0) >= 60 THEN 'hot'
          WHEN COALESCE(fit_score, 0) >= 35 THEN 'warm'
          ELSE 'other'
        END AS band,
        COUNT(*) AS total,
        SUM(CASE WHEN pipeline_status != 'new' THEN 1 ELSE 0 END) AS contacted,
        SUM(CASE WHEN hiring_stage IN ('interview', 'tech_test', 'offer', 'hired') THEN 1 ELSE 0 END) AS interviewing
      FROM companies
      WHERE company_class != 'excluded'
      GROUP BY band
    `),
    db.prepare(`
      SELECT
        ((CAST(strftime('%H', called_at) AS INTEGER) + 3) % 24) AS riyadh_hour,
        COUNT(*) AS total,
        SUM(CASE WHEN outcome IN ('visit_welcomed', 'send_email', 'call_later') THEN 1 ELSE 0 END) AS positive
      FROM calls
      GROUP BY riyadh_hour
      ORDER BY positive DESC, total DESC
      LIMIT 5
    `),
    db
      .prepare(`
        SELECT c.id, c.name_display, c.district, c.pipeline_status, c.last_contact_at, c.fit_score
        FROM companies c
        WHERE c.company_class != 'excluded'
          AND c.do_not_contact = 0
          AND c.pipeline_status IN ('visit_scheduled', 'visited', 'follow_up')
          AND COALESCE(c.hiring_stage, 'none') NOT IN ('rejected', 'dormant', 'hired')
          AND c.last_contact_at IS NOT NULL AND c.last_contact_at < ?
        ORDER BY COALESCE(c.fit_score, 0) DESC, c.last_contact_at ASC
        LIMIT 5
      `)
      .bind(sevenDaysAgo),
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
    weekly_summary: weeklyRes.results[0] ?? {
      calls_7d: 0, calls_prev7d: 0,
      visits_7d: 0, visits_prev7d: 0,
      messages_7d: 0, messages_prev7d: 0,
      cv_views_7d: 0, cv_views_prev7d: 0,
    },
    fit_band_roi: fitBandsRes.results,
    best_call_hours: callHoursRes.results,
    stale_warm: staleWarmRes.results,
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
  fit_score: number | null;
  score_reason: string | null;
  hiring_signal: string | null;
  ats_platform: string | null;
  referred_by: string | null;
  access_type: string | null;
  hub_building: string | null;
  has_hiring_email: number;
  unfollowed_cv_view: number;
  bad_visit_or_no_openings: number;
  repeated_no_answer: number;
  primary_phone_type: string | null;
  primary_whatsapp_consent: number;
  score: number;
}

statsRouter.get('/priority', async (c) => {
  const db = c.env.DB;
  const now = new Date().toISOString();
  const fourteenDaysAgo = new Date(Date.now() - 14 * 86400 * 1000).toISOString();

  // Priority Engine v2: 2 lightweight CTEs in 1 SQL query (<2ms CPU)
  const res = await db
    .prepare(
      `WITH contact_flags AS (
        SELECT
          company_id,
          MAX(CASE WHEN contact_type = 'phone' AND phone_type = 'mobile' THEN 1 ELSE 0 END) AS has_mobile,
          MAX(CASE WHEN contact_type = 'email' THEN 1 ELSE 0 END) AS has_email,
          MAX(CASE WHEN contact_type = 'email' AND (
            LOWER(value) LIKE 'hr@%' OR LOWER(value) LIKE 'career%' OR LOWER(value) LIKE 'jobs@%'
            OR LOWER(value) LIKE 'talent%' OR LOWER(value) LIKE 'recruit%' OR LOWER(value) LIKE 'hiring%'
          ) THEN 1 ELSE 0 END) AS has_hiring_email
        FROM company_contacts
        GROUP BY company_id
      ),
      cv_hot AS (
        SELECT
          company_id,
          MAX(viewed_at) AS last_human_view_at
        FROM cv_views
        WHERE is_bot = 0 AND company_id IS NOT NULL AND viewed_at >= ?
        GROUP BY company_id
      ),
      neg_signals AS (
        SELECT
          company_id,
          MAX(CASE WHEN outcome = 'no_openings' THEN 1 ELSE 0 END) AS call_no_openings,
          SUM(CASE WHEN outcome = 'no_answer' THEN 1 ELSE 0 END) AS no_answer_cnt
        FROM calls
        GROUP BY company_id
      ),
      visit_neg AS (
        SELECT
          company_id,
          MAX(CASE WHEN outcome IN ('hopeless', 'no_openings') THEN 1 ELSE 0 END) AS bad_visit
        FROM visits
        GROUP BY company_id
      )
      SELECT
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
        c.fit_score,
        c.score_reason,
        c.hiring_signal,
        c.ats_platform,
        c.referred_by,
        c.access_type,
        c.hub_building,
        COALESCE(cf.has_mobile, 0) AS has_mobile,
        COALESCE(cf.has_email, 0) AS has_email,
        COALESCE(cf.has_hiring_email, 0) AS has_hiring_email,
        CASE WHEN ch.last_human_view_at IS NOT NULL AND ch.last_human_view_at > COALESCE(c.last_contact_at, '') THEN 1 ELSE 0 END AS unfollowed_cv_view,
        CASE WHEN c.next_follow_up_at IS NOT NULL AND c.next_follow_up_at <= ? THEN 1 ELSE 0 END AS is_overdue,
        CASE WHEN COALESCE(vn.bad_visit, 0) = 1 OR COALESCE(ns.call_no_openings, 0) = 1 THEN 1 ELSE 0 END AS bad_visit_or_no_openings,
        CASE WHEN COALESCE(ns.no_answer_cnt, 0) >= 3 THEN 1 ELSE 0 END AS repeated_no_answer,
        (
          SELECT cc.value FROM company_contacts cc
          WHERE cc.company_id = c.id AND cc.contact_type = 'phone'
          ORDER BY CASE cc.phone_type WHEN 'mobile' THEN 0 WHEN 'landline' THEN 1 WHEN 'unified' THEN 2 WHEN 'toll_free' THEN 3 ELSE 4 END, cc.is_primary DESC, cc.created_at ASC
          LIMIT 1
        ) AS primary_phone,
        (
          SELECT cc.phone_type FROM company_contacts cc
          WHERE cc.company_id = c.id AND cc.contact_type = 'phone'
          ORDER BY CASE cc.phone_type WHEN 'mobile' THEN 0 WHEN 'landline' THEN 1 WHEN 'unified' THEN 2 WHEN 'toll_free' THEN 3 ELSE 4 END, cc.is_primary DESC, cc.created_at ASC
          LIMIT 1
        ) AS primary_phone_type,
        COALESCE((
          SELECT cc.whatsapp_consent FROM company_contacts cc
          WHERE cc.company_id = c.id AND cc.contact_type = 'phone'
          ORDER BY CASE cc.phone_type WHEN 'mobile' THEN 0 WHEN 'landline' THEN 1 WHEN 'unified' THEN 2 WHEN 'toll_free' THEN 3 ELSE 4 END, cc.is_primary DESC, cc.created_at ASC
          LIMIT 1
        ), 0) AS primary_whatsapp_consent,
        (
          SELECT cc.value FROM company_contacts cc
          WHERE cc.company_id = c.id AND cc.contact_type = 'email'
          ORDER BY CASE WHEN (LOWER(cc.value) LIKE 'hr@%' OR LOWER(cc.value) LIKE 'career%@%' OR LOWER(cc.value) LIKE 'job%@%' OR LOWER(cc.value) LIKE 'talent%@%' OR LOWER(cc.value) LIKE 'recruit%@%' OR LOWER(cc.value) LIKE 'hiring%@%') AND LOWER(cc.value) NOT LIKE '%@gmail.com' AND LOWER(cc.value) NOT LIKE '%@hotmail.com' AND LOWER(cc.value) NOT LIKE '%@yahoo.com' AND LOWER(cc.value) NOT LIKE '%@outlook.com' THEN 0 WHEN LOWER(cc.value) LIKE '%@gmail.com' OR LOWER(cc.value) LIKE '%@hotmail.com' OR LOWER(cc.value) LIKE '%@yahoo.com' OR LOWER(cc.value) LIKE '%@outlook.com' OR LOWER(cc.value) LIKE '%@live.com' OR LOWER(cc.value) LIKE '%@icloud.com' THEN 2 ELSE 1 END, cc.is_primary DESC, cc.created_at ASC
          LIMIT 1
        ) AS primary_email,
        (
          CAST(ROUND(COALESCE(c.fit_score, CASE WHEN c.company_class = 'A' THEN 45 ELSE 25 END) * 0.45) AS INTEGER) +
          (CASE WHEN ch.last_human_view_at IS NOT NULL AND ch.last_human_view_at > COALESCE(c.last_contact_at, '') THEN 45 ELSE 0 END) +
          (CASE WHEN c.next_follow_up_at IS NOT NULL AND c.next_follow_up_at <= ? THEN 30 ELSE 0 END) +
          (CASE WHEN c.referred_by IS NOT NULL AND TRIM(c.referred_by) != '' THEN 20 ELSE 0 END) +
          (CASE WHEN c.hiring_signal = 'active' THEN 15 ELSE 0 END) +
          (CASE WHEN c.ats_platform IS NOT NULL AND TRIM(c.ats_platform) != '' THEN 10 ELSE 0 END) +
          (CASE WHEN COALESCE(cf.has_mobile, 0) = 1 OR COALESCE(cf.has_hiring_email, 0) = 1 THEN 10 ELSE 0 END) +
          (CASE WHEN c.last_contact_at IS NULL THEN 10 ELSE 0 END) +
          (CASE WHEN c.hub_building IS NOT NULL AND TRIM(c.hub_building) != '' AND c.pipeline_status = 'new' THEN 8 ELSE 0 END) +
          (CASE WHEN COALESCE(vn.bad_visit, 0) = 1 OR COALESCE(ns.call_no_openings, 0) = 1 THEN -35 ELSE 0 END) +
          (CASE WHEN c.access_type = 'remote_only' THEN -10 ELSE 0 END) +
          (CASE WHEN COALESCE(ns.no_answer_cnt, 0) >= 3 THEN -10 ELSE 0 END)
        ) AS score
      FROM companies c
      LEFT JOIN contact_flags cf ON cf.company_id = c.id
      LEFT JOIN cv_hot ch ON ch.company_id = c.id
      LEFT JOIN neg_signals ns ON ns.company_id = c.id
      LEFT JOIN visit_neg vn ON vn.company_id = c.id
      WHERE c.company_class != 'excluded'
        AND c.do_not_contact = 0
        AND COALESCE(c.hiring_stage, 'none') NOT IN ('rejected', 'dormant', 'hired')
      ORDER BY score DESC, COALESCE(c.fit_score, 0) DESC, c.updated_at DESC
      LIMIT 35`
    )
    .bind(fourteenDaysAgo, now, now)
    .all<PriorityRow>();

  const items = res.results.map((row) => {
    const reasons: string[] = [];
    const basePts = Math.round((row.fit_score ?? (row.company_class === 'A' ? 45 : 25)) * 0.45);
    reasons.push(row.fit_score !== null ? `ملاءمة ${row.fit_score} (+${basePts})` : `فئة ${row.company_class} (+${basePts})`);
    if (row.unfollowed_cv_view) reasons.push('🔥 فتحوا السيرة الذاتية (+45)');
    if (row.is_overdue) reasons.push('متابعة متأخرة (+30)');
    if (row.referred_by?.trim()) reasons.push('توصية/ترشيح (+20)');
    if (row.hiring_signal === 'active') reasons.push('توظيف نشط (+15)');
    if (row.ats_platform?.trim()) reasons.push(`منصة ${row.ats_platform} (+10)`);
    if (row.has_mobile || row.has_hiring_email) reasons.push('جوال/إيميل توظيف (+10)');
    if (!row.last_contact_at) reasons.push('لم يتم التواصل (+10)');
    if (row.hub_building?.trim() && row.pipeline_status === 'new') reasons.push('داخل برج مجمّع (+8)');
    if (row.bad_visit_or_no_openings) reasons.push('لا شواغر/زيارة سلبية (-35)');
    if (row.access_type === 'remote_only') reasons.push('عن بُعد فقط (-10)');
    if (row.repeated_no_answer) reasons.push('عدم رد متكرر (-10)');

    return {
      ...row,
      score: Number(row.score ?? 0),
      reasons,
    };
  });

  return c.json({ items, total: items.length });
});
