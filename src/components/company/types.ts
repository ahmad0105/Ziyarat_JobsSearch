import type {
  CallOutcome,
  CallRecord,
  Company,
  CompanyContact,
  CvVersion,
  CvViewRecord,
  HiringStage,
  InterviewOutcome,
  InterviewRecord,
  InterviewStage,
  MessageLog,
  MessageTemplate,
  PipelineStatus,
  UserProfile,
  VisitOutcome,
  VisitRecord,
} from '../../../shared/types';

export interface DetailData {
  company: Company;
  contacts: CompanyContact[];
  calls: CallRecord[];
  visits: VisitRecord[];
  messages: MessageLog[];
  interviews?: InterviewRecord[];
  cv_views?: CvViewRecord[];
}

export type SubTab = 'overview' | 'call' | 'visit' | 'interview' | 'outreach';

export interface CallFormState {
  contact_id: string;
  outcome: CallOutcome;
  contact_person: string;
  contact_role: string;
  appointment_at: string;
  whatsapp_consent: boolean;
  notes: string;
}

export interface VisitFormState {
  outcome: VisitOutcome;
  met_person: string;
  met_role: string;
  tech_stack: string;
  cv_handed: boolean;
  notes: string;
  follow_up_date: string;
  photo_data: string;
}

export interface InterviewFormState {
  stage: InterviewStage;
  scheduled_at: string;
  meeting_url: string;
  location: string;
  interviewers: string;
  salary_range: string;
  outcome: InterviewOutcome;
  feedback: string;
  notes: string;
}

export const SHARED_CACHE_TTL_MS = 60_000;
export interface SharedCompanyAssets {
  fetchedAt: number;
  profile: UserProfile;
  templates: MessageTemplate[];
  cvs: CvVersion[];
}

export function pickTemplateForStatus(
  templates: MessageTemplate[],
  status: PipelineStatus,
  hiringStage?: HiringStage
): MessageTemplate | undefined {
  if (hiringStage === 'interview') {
    const t =
      templates.find((x) => x.stage === 'interview_confirm') ??
      templates.find((x) => x.stage === 'after_interview');
    if (t) return t;
  }
  if (hiringStage === 'tech_test') {
    const t = templates.find((x) => x.stage === 'tech_test_submit');
    if (t) return t;
  }
  const desiredStage =
    status === 'visited'
      ? 'after_visit'
      : status === 'follow_up'
        ? 'follow_up'
        : status === 'called' || status === 'visit_scheduled'
          ? 'after_call'
          : 'first_contact';
  return templates.find((t) => t.stage === desiredStage) ?? templates[0];
}
