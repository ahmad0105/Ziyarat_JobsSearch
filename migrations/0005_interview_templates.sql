-- Ziyarat D1 Migration 0005: Expand template stages for interviews & tech tests
PRAGMA defer_foreign_keys = ON;

CREATE TABLE templates_new (
  id TEXT PRIMARY KEY,
  stage TEXT NOT NULL CHECK (stage IN ('first_contact', 'after_call', 'after_visit', 'follow_up', 'interview_confirm', 'after_interview', 'tech_test_submit')),
  lang TEXT NOT NULL CHECK (lang IN ('ar', 'en')),
  activity TEXT NOT NULL DEFAULT 'general',
  title TEXT NOT NULL,
  subject TEXT,
  body TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO templates_new (id, stage, lang, activity, title, subject, body, updated_at)
SELECT id, stage, lang, activity, title, subject, body, updated_at FROM templates;

DROP TABLE templates;
ALTER TABLE templates_new RENAME TO templates;

-- Seed 4 interview-stage templates (INSERT OR IGNORE so existing rows stay untouched)
INSERT OR IGNORE INTO templates (id, stage, lang, activity, title, subject, body, updated_at) VALUES
(
  'tpl-interview-confirm-ar',
  'interview_confirm',
  'ar',
  'general',
  'تأكيد موعد المقابلة',
  'تأكيد موعد المقابلة — {company_name}',
  'السلام عليكم {contact_name}،
أشكركم على الدعوة الكريمة لإجراء المقابلة مع {company_name}.
أؤكد حضوري في الموعد المحدد بإذن الله، وأرفق رابط سيرتي الذاتية للاطلاع السريع:
{cv_link}

مع خالص التحية،
{my_name}',
  datetime('now')
),
(
  'tpl-after-interview-ar',
  'after_interview',
  'ar',
  'general',
  'شكر بعد المقابلة',
  'شكراً لكم على المقابلة — {company_name}',
  'السلام عليكم {contact_name}،
أشكركم جداً على وقتكم والحوار الممتع اليوم مع فريق {company_name}.
ازداد حماسي للانضمام إليكم والمساهمة في مشاريعكم التقنية.
سيرتي الذاتية متاحة دائماً عبر الرابط:
{cv_link}

أتطلع لسماع خطواتكم القادمة،
{my_name}',
  datetime('now')
),
(
  'tpl-tech-test-submit-ar',
  'tech_test_submit',
  'ar',
  'general',
  'تسليم الاختبار التقني',
  'تسليم الاختبار التقني — {company_name}',
  'السلام عليكم {contact_name}،
أتممت الاختبار التقني الخاص بـ {company_name} وأسعد بمشاركته معكم.
رابط الكود والمشاريع على GitHub:
{github}

يسعدني شرح أي تفاصيل أو قرارات تقنية في أي وقت يناسبكم.
مع التحية،
{my_name}',
  datetime('now')
),
(
  'tpl-after-interview-en',
  'after_interview',
  'en',
  'general',
  'Post-Interview Thank You',
  'Thank you for the interview — {company_name}',
  'Hi {contact_name},

Thank you so much for your time and the great conversation today with the {company_name} team. I enjoyed learning more about your engineering work and would be excited to contribute.

For easy reference, here is my CV:
{cv_link}

Looking forward to hearing about the next steps.

Best regards,
{my_name}',
  datetime('now')
);
