-- Ziyarat D1 Migration 0003: Per-company CV view tracking with bot/preview filtering
-- Safe additive-only migration

CREATE TABLE IF NOT EXISTS cv_views (
  id TEXT PRIMARY KEY,
  cv_id TEXT NOT NULL REFERENCES cvs(id) ON DELETE CASCADE,
  company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
  viewed_at TEXT NOT NULL,
  user_agent TEXT,
  is_bot INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_cv_views_cv ON cv_views(cv_id, viewed_at DESC);
CREATE INDEX IF NOT EXISTS idx_cv_views_company ON cv_views(company_id, viewed_at DESC);
