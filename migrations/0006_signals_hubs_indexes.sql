-- Ziyarat D1 Migration 0006: Hub floor/suite, contact warmth tag & composite performance indexes
-- Safe additive-only migration

ALTER TABLE companies ADD COLUMN floor_suite TEXT;
ALTER TABLE company_contacts ADD COLUMN warmth_tag TEXT;

CREATE INDEX IF NOT EXISTS idx_companies_hub_building ON companies(hub_building);
CREATE INDEX IF NOT EXISTS idx_cv_views_bot_time ON cv_views(is_bot, viewed_at DESC);
CREATE INDEX IF NOT EXISTS idx_calls_called_at ON calls(called_at DESC);
CREATE INDEX IF NOT EXISTS idx_visits_visited_at ON visits(visited_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_sent_at ON messages(sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_interviews_outcome_sched ON interviews(outcome, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_contacts_primary_lookup ON company_contacts(company_id, contact_type, phone_type, is_primary);
