-- Ziyarat D1 Migration 0004: Collector v3 Enrichment Signals
-- Safe additive-only migration (no table rebuilds)

ALTER TABLE companies ADD COLUMN fit_score INTEGER;
ALTER TABLE companies ADD COLUMN score_reason TEXT;
ALTER TABLE companies ADD COLUMN ats_platform TEXT;
ALTER TABLE companies ADD COLUMN linkedin_url TEXT;
ALTER TABLE companies ADD COLUMN whatsapp_url TEXT;
ALTER TABLE companies ADD COLUMN has_mobile_app INTEGER NOT NULL DEFAULT 0;
ALTER TABLE companies ADD COLUMN engineering_proof TEXT;

CREATE INDEX IF NOT EXISTS idx_companies_fit_score ON companies(fit_score DESC);
