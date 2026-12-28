// Saudi Arabia (Jeddah) Business-Day & Field Rhythm Helpers (zero external APIs)
// Workweek: Sunday (0) – Thursday (4); Weekend: Friday (5) – Saturday (6)
// Timezone: Asia/Riyadh (UTC+3, no DST)

const RIYADH_OFFSET_MS = 3 * 3600 * 1000;

export function getRiyadhParts(date: Date = new Date()) {
  const r = new Date(date.getTime() + RIYADH_OFFSET_MS);
  return {
    year: r.getUTCFullYear(),
    month: r.getUTCMonth(), // 0-11
    day: r.getUTCDate(),
    dow: r.getUTCDay(), // 0=Sun..6=Sat
    hour: r.getUTCHours(),
    minute: r.getUTCMinutes(),
    minutesOfDay: r.getUTCHours() * 60 + r.getUTCMinutes(),
  };
}

/**
 * Adds N Saudi business days (skipping Fri & Sat) and returns an ISO UTC string
 * set to `targetHour:targetMinute` Riyadh time (default 09:30 AM).
 */
export function addSaudiBusinessDaysIso(
  businessDays: number,
  fromDate: Date = new Date(),
  targetHour = 9,
  targetMinute = 30
): string {
  const p = getRiyadhParts(fromDate);
  const cursor = new Date(Date.UTC(p.year, p.month, p.day, 0, 0, 0));
  let added = 0;
  while (added < Math.max(1, businessDays)) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const dow = cursor.getUTCDay();
    if (dow !== 5 && dow !== 6) added++;
  }
  const utcMs =
    Date.UTC(
      cursor.getUTCFullYear(),
      cursor.getUTCMonth(),
      cursor.getUTCDate(),
      targetHour,
      targetMinute,
      0
    ) - RIYADH_OFFSET_MS;
  return new Date(utcMs).toISOString();
}

export function getSaudiFieldRhythmHint(now: Date = new Date()): {
  level: 'good' | 'pause' | 'quiet';
  message: string;
} | null {
  const { dow, minutesOfDay } = getRiyadhParts(now);

  // Weekend: Fri (5) or Sat (6)
  if (dow === 5 || dow === 6) {
    return {
      level: 'quiet',
      message:
        dow === 5
          ? 'اليوم جمعة (إجازة رسمية) — يُفضّل تأجيل الاتصالات وواتساب البارد إلى الأحد 9:30 صباحاً.'
          : 'اليوم سبت (إجازة رسمية) — وقت مثالي لتحضير قائمة الأحد أو مراجعة القوالب بدون إرسال رسائل باردة.',
    };
  }

  // Late evening (after 9 PM) or early morning (before 9 AM)
  if (minutesOfDay >= 21 * 60 || minutesOfDay < 8 * 60 + 30) {
    return {
      level: 'quiet',
      message: 'خارج أوقات التواصل الرسمي في جدة (9:00 ص – 9:00 م) — يُفضّل جدولة الإرسال لصباح الغد.',
    };
  }

  // Approximate Jeddah Dhuhr (~12:05–12:45) and Asr (~15:15–15:55) prayer pause windows
  if (minutesOfDay >= 12 * 60 + 5 && minutesOfDay <= 12 * 60 + 45) {
    return {
      level: 'pause',
      message: 'فترة صلاة الظهر في جدة — قد تغلق بعض المكاتب مؤقتاً لمدة 20–30 دقيقة.',
    };
  }
  if (minutesOfDay >= 15 * 60 + 15 && minutesOfDay <= 15 * 60 + 50) {
    return {
      level: 'pause',
      message: 'فترة صلاة العصر في جدة — وقت مناسب لاستراحة قصيرة قبل محطتك التالية.',
    };
  }

  // Peak calling window: Sun–Thu 10:00 AM – 12:00 PM
  if (minutesOfDay >= 10 * 60 && minutesOfDay < 12 * 60) {
    return {
      level: 'good',
      message: 'وقت الذروة المثالي للاتصالات والزيارات في جدة (10:00 ص – 12:00 م).',
    };
  }

  return null;
}
