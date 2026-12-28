export type CompanyClass = 'A' | 'B' | 'excluded';
export type HasDevelopers = 'yes' | 'no' | 'unknown';
export type PipelineStatus = 'new' | 'called' | 'visit_scheduled' | 'visited' | 'follow_up';
export type HiringStage = 'none' | 'interview' | 'tech_test' | 'offer' | 'hired' | 'rejected' | 'dormant';
export type AccessType = 'open' | 'appointment_only' | 'remote_only' | 'unknown';
export type HiringSignal = 'active' | 'none' | 'unknown';
export type PhoneType = 'mobile' | 'landline' | 'unified' | 'toll_free' | 'other';
export type ContactType = 'phone' | 'email';

export type InterviewStage = 'hr' | 'technical' | 'system_design' | 'live_coding' | 'final' | 'offer';
export type InterviewOutcome = 'scheduled' | 'passed' | 'rejected' | 'offer' | 'cancelled';

export type CallOutcome =
  | 'no_answer'
  | 'wrong_number'
  | 'visit_welcomed'
  | 'send_email'
  | 'call_later'
  | 'no_openings';

export type VisitOutcome =
  | 'interested'
  | 'no_openings'
  | 'hopeless'
  | 'visit_later'
  | 'worth_researching';

export type TemplateStage =
  | 'first_contact'
  | 'after_call'
  | 'after_visit'
  | 'follow_up'
  | 'interview_confirm'
  | 'after_interview'
  | 'tech_test_submit';

export interface CompanyContact {
  id: string;
  company_id: string;
  contact_type: ContactType;
  value: string;
  phone_type: PhoneType | null;
  owner_name: string | null;
  owner_role: string | null;
  linkedin_url?: string | null;
  warmth_tag?: 'champion' | 'decision_maker' | 'gatekeeper' | null;
  is_primary: number;
  whatsapp_consent: number;
  whatsapp_consent_at: string | null;
  source_type: string | null;
  source_url: string | null;
  fetched_at: string | null;
  last_verified: string | null;
  created_at: string;
  updated_at: string;
}

export interface Company {
  id: string;
  name_ar: string | null;
  name_en: string | null;
  name_display: string;
  name_normalized: string;
  category: string | null;
  specialty: string | null;
  company_class: CompanyClass;
  class_override: number;
  filter_reason: string | null;
  cr_number: string | null;
  district: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  coords_source: string | null;
  coords_expires_at: string | null;
  website: string | null;
  domain: string | null;
  has_developers: HasDevelopers;
  place_id: string | null;
  pipeline_status: PipelineStatus;
  hiring_stage?: HiringStage;
  access_type?: AccessType;
  work_hours?: string | null;
  careers_url?: string | null;
  application_url?: string | null;
  referred_by?: string | null;
  detected_tech_stack?: string | null;
  hiring_signal?: HiringSignal;
  hub_building?: string | null;
  floor_suite?: string | null;
  fit_score?: number | null;
  score_reason?: string | null;
  ats_platform?: string | null;
  linkedin_url?: string | null;
  whatsapp_url?: string | null;
  has_mobile_app?: number;
  engineering_proof?: string | null;
  import_batch_id?: string | null;
  do_not_contact: number;
  confidence: number | null;
  low_confidence: number;
  notes: string | null;
  last_contact_at: string | null;
  next_follow_up_at: string | null;
  source_type: string | null;
  source_url: string | null;
  source_id: string | null;
  fetched_at: string | null;
  last_verified: string | null;
  edited_fields: string;
  created_at: string;
  updated_at: string;
  // Hydrated fields on list/detail
  contacts?: CompanyContact[];
  distance_km?: number | null;
  primary_phone?: string | null;
  primary_phone_type?: PhoneType | null;
  primary_email?: string | null;
  phone_types?: PhoneType[];
}

export interface MapPin {
  id: string;
  name_display: string;
  company_class: CompanyClass;
  pipeline_status: PipelineStatus;
  hiring_stage: HiringStage;
  access_type: AccessType;
  district: string | null;
  address: string | null;
  hub_building: string | null;
  floor_suite?: string | null;
  category: string | null;
  specialty: string | null;
  detected_tech_stack?: string | null;
  has_developers: HasDevelopers;
  hiring_signal: HiringSignal;
  fit_score?: number | null;
  lat: number;
  lng: number;
  primary_phone: string | null;
  primary_phone_type: PhoneType | null;
  primary_email: string | null;
  next_follow_up_at: string | null;
  last_contact_at: string | null;
}

export interface InterviewRecord {
  id: string;
  company_id: string;
  company_name?: string;
  stage: InterviewStage;
  scheduled_at: string | null;
  meeting_url: string | null;
  location: string | null;
  interviewers: string | null;
  salary_range: string | null;
  outcome: InterviewOutcome;
  feedback: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface DailyTargets {
  calls: number;
  visits: number;
  followups: number;
}

export interface CallRecord {
  id: string;
  company_id: string;
  contact_id: string | null;
  outcome: CallOutcome;
  contact_person: string | null;
  contact_role: string | null;
  appointment_at: string | null;
  whatsapp_consent: number;
  whatsapp_consent_at: string | null;
  notes: string | null;
  called_at: string;
  created_at: string;
}

export interface VisitRecord {
  id: string;
  company_id: string;
  outcome: VisitOutcome;
  met_person: string | null;
  met_role: string | null;
  tech_stack: string | null;
  cv_handed: number;
  notes: string | null;
  photo_data: string | null;
  follow_up_date: string | null;
  visited_at: string;
  created_at: string;
}

export interface CvVersion {
  id: string;
  label: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  share_token: string;
  is_default: number;
  is_revoked: number;
  created_at: string;
  human_views?: number;
  bot_views?: number;
  last_viewed_at?: string | null;
}

export interface CvViewRecord {
  id: string;
  cv_id: string;
  company_id: string | null;
  company_name?: string | null;
  cv_label?: string | null;
  viewed_at: string;
  user_agent: string | null;
  is_bot: number;
}

export interface MessageTemplate {
  id: string;
  stage: TemplateStage;
  lang: 'ar' | 'en';
  activity: string;
  title: string;
  subject: string | null;
  body: string;
  updated_at: string;
}

export interface MessageLog {
  id: string;
  company_id: string;
  contact_id: string | null;
  channel: 'whatsapp' | 'email';
  recipient: string;
  template_id: string | null;
  cv_id: string | null;
  subject: string | null;
  body: string;
  consent_present: number;
  sent_at: string;
}

export interface UserProfile {
  name: string;
  phone: string;
  email: string;
  github: string;
  linkedin: string;
  call_script: string;
}

export interface FilterKeywordsConfig {
  strong: string[];
  weak: string[];
  exclude: string[];
}
