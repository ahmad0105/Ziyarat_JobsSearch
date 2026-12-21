-- Ziyarat D1 Schema (Phase 1 + 2 + Phase 3 quota guard foundation)
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  name_ar TEXT,
  name_en TEXT,
  name_display TEXT NOT NULL,
  name_normalized TEXT NOT NULL,
  category TEXT,
  specialty TEXT,
  company_class TEXT NOT NULL DEFAULT 'B' CHECK (company_class IN ('A', 'B', 'excluded')),
  class_override INTEGER NOT NULL DEFAULT 0,
  filter_reason TEXT,
  cr_number TEXT,
  district TEXT,
  address TEXT,
  lat REAL,
  lng REAL,
  coords_source TEXT,
  coords_expires_at TEXT,
  website TEXT,
  domain TEXT,
  has_developers TEXT NOT NULL DEFAULT 'unknown' CHECK (has_developers IN ('yes', 'no', 'unknown')),
  place_id TEXT,
  pipeline_status TEXT NOT NULL DEFAULT 'new' CHECK (pipeline_status IN ('new', 'called', 'visit_scheduled', 'visited', 'follow_up')),
  do_not_contact INTEGER NOT NULL DEFAULT 0,
  confidence REAL,
  low_confidence INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  last_contact_at TEXT,
  next_follow_up_at TEXT,
  source_type TEXT,
  source_url TEXT,
  source_id TEXT,
  fetched_at TEXT,
  last_verified TEXT,
  edited_fields TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_companies_source_id ON companies(source_id);
CREATE INDEX IF NOT EXISTS idx_companies_name_norm ON companies(name_normalized);
CREATE INDEX IF NOT EXISTS idx_companies_class_status ON companies(company_class, pipeline_status);
CREATE INDEX IF NOT EXISTS idx_companies_district ON companies(district);
CREATE INDEX IF NOT EXISTS idx_companies_lat_lng ON companies(lat, lng);
CREATE INDEX IF NOT EXISTS idx_companies_domain ON companies(domain);
CREATE INDEX IF NOT EXISTS idx_companies_cr ON companies(cr_number);
CREATE INDEX IF NOT EXISTS idx_companies_followup ON companies(next_follow_up_at);
CREATE INDEX IF NOT EXISTS idx_companies_last_contact ON companies(last_contact_at);

CREATE TABLE IF NOT EXISTS company_contacts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  contact_type TEXT NOT NULL CHECK (contact_type IN ('phone', 'email')),
  value TEXT NOT NULL,
  phone_type TEXT CHECK (phone_type IN ('mobile', 'landline', 'unified', 'toll_free', 'other') OR phone_type IS NULL),
  owner_name TEXT,
  owner_role TEXT,
  is_primary INTEGER NOT NULL DEFAULT 0,
  whatsapp_consent INTEGER NOT NULL DEFAULT 0,
  whatsapp_consent_at TEXT,
  source_type TEXT,
  source_url TEXT,
  fetched_at TEXT,
  last_verified TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(company_id, contact_type, value)
);

CREATE INDEX IF NOT EXISTS idx_contacts_company ON company_contacts(company_id);
CREATE INDEX IF NOT EXISTS idx_contacts_value ON company_contacts(value);
CREATE INDEX IF NOT EXISTS idx_contacts_phone_type ON company_contacts(phone_type);

CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  contact_id TEXT REFERENCES company_contacts(id) ON DELETE SET NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('no_answer', 'wrong_number', 'visit_welcomed', 'send_email', 'call_later', 'no_openings')),
  contact_person TEXT,
  contact_role TEXT,
  appointment_at TEXT,
  whatsapp_consent INTEGER NOT NULL DEFAULT 0,
  whatsapp_consent_at TEXT,
  notes TEXT,
  called_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_calls_company ON calls(company_id, called_at DESC);

CREATE TABLE IF NOT EXISTS visits (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL CHECK (outcome IN ('interested', 'no_openings', 'hopeless', 'visit_later', 'worth_researching')),
  met_person TEXT,
  met_role TEXT,
  tech_stack TEXT,
  cv_handed INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  photo_data TEXT,
  follow_up_date TEXT,
  visited_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_visits_company ON visits(company_id, visited_at DESC);

CREATE TABLE IF NOT EXISTS cvs (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/pdf',
  size_bytes INTEGER NOT NULL,
  pdf_blob BLOB NOT NULL,
  share_token TEXT NOT NULL UNIQUE,
  is_default INTEGER NOT NULL DEFAULT 0,
  is_revoked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cvs_token ON cvs(share_token);

CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  stage TEXT NOT NULL CHECK (stage IN ('first_contact', 'after_call', 'after_visit', 'follow_up')),
  lang TEXT NOT NULL CHECK (lang IN ('ar', 'en')),
  activity TEXT NOT NULL DEFAULT 'general',
  title TEXT NOT NULL,
  subject TEXT,
  body TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  contact_id TEXT REFERENCES company_contacts(id) ON DELETE SET NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email')),
  recipient TEXT NOT NULL,
  template_id TEXT REFERENCES templates(id) ON DELETE SET NULL,
  cv_id TEXT REFERENCES cvs(id) ON DELETE SET NULL,
  subject TEXT,
  body TEXT NOT NULL,
  consent_present INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_company ON messages(company_id, sent_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_usage (
  day TEXT NOT NULL,
  sku TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, sku)
);
