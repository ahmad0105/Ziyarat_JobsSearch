-- Ziyarat D1 Migration 0002: Field Visit Reality, Post-Visit Hiring Pipeline, Interviews, and Import Batches
-- Safe additive-only migration (no table rebuilds, zero risk of CASCADE deletes)

ALTER TABLE companies ADD COLUMN hiring_stage TEXT NOT NULL DEFAULT 'none';
ALTER TABLE companies ADD COLUMN access_type TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE companies ADD COLUMN work_hours TEXT;
ALTER TABLE companies ADD COLUMN careers_url TEXT;
ALTER TABLE companies ADD COLUMN application_url TEXT;
ALTER TABLE companies ADD COLUMN referred_by TEXT;
ALTER TABLE companies ADD COLUMN detected_tech_stack TEXT;
ALTER TABLE companies ADD COLUMN hiring_signal TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE companies ADD COLUMN hub_building TEXT;
ALTER TABLE companies ADD COLUMN import_batch_id TEXT;

CREATE INDEX IF NOT EXISTS idx_companies_hiring_stage ON companies(hiring_stage);
CREATE INDEX IF NOT EXISTS idx_companies_access_type ON companies(access_type);
CREATE INDEX IF NOT EXISTS idx_companies_import_batch ON companies(import_batch_id);

-- Contact linkage on visits & LinkedIn profile URL on contacts
ALTER TABLE company_contacts ADD COLUMN linkedin_url TEXT;
ALTER TABLE visits ADD COLUMN contact_id TEXT;

-- Post-visit Interviews & Offers tracker
CREATE TABLE IF NOT EXISTS interviews (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  stage TEXT NOT NULL DEFAULT 'hr' CHECK (stage IN ('hr', 'technical', 'system_design', 'live_coding', 'final', 'offer')),
  scheduled_at TEXT,
  meeting_url TEXT,
  location TEXT,
  interviewers TEXT,
  salary_range TEXT,
  outcome TEXT NOT NULL DEFAULT 'scheduled' CHECK (outcome IN ('scheduled', 'passed', 'rejected', 'offer', 'cancelled')),
  feedback TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_interviews_company ON interviews(company_id, scheduled_at DESC);
CREATE INDEX IF NOT EXISTS idx_interviews_scheduled ON interviews(scheduled_at);
