import type { FilterKeywordsConfig, MessageTemplate, UserProfile } from '../shared/types';

export const DEFAULT_USER_PROFILE: UserProfile = {
  name: '',
  phone: '',
  email: '',
  github: '',
  linkedin: '',
  call_script:
    'السلام عليكم، معك {my_name}، مهندس برمجيات في جدة.\n' +
    'أعرف إنكم تعملون في مجال {activity} وحبيت أستفسر هل عندكم فريق تطوير برمجيات داخلي أو فرص لمهندس برمجيات؟\n' +
    'وهل يناسب أزوركم في المكتب أو أرسل لكم السيرة الذاتية عبر الواتساب أو الإيميل؟',
};

export const DEFAULT_FILTER_KEYWORDS: FilterKeywordsConfig = {
  strong: [
    'software', 'saas', 'erp', 'cyber', 'web development', 'app development',
    'information technology', 'fintech', 'برمج', 'سوفت وير', 'سيبراني',
    'تقنية المعلومات', 'نظم المعلومات', 'تطوير التطبيقات', 'تطوير المواقع',
  ],
  weak: [
    'technology', 'digital', 'cloud', 'computer', 'it solutions', 'devops',
    'تقنية', 'تكنولوجيا', 'رقمي', 'حاسب آلي', 'ذكاء اصطناعي', 'سحابي',
  ],
  exclude: [
    'mobile phone', 'phone repair', 'cctv', 'internet cafe', 'toner',
    'صيانة جوالات', 'جوالات', 'كاميرات مراقبة', 'مقهى انترنت', 'أحبار',
    'ألمنيوم', 'مقاولات', 'حديد', 'عقارية', 'شاليهات', 'كرفان', 'فندق', 'hotel',
    'مستشفى', 'عيادة', 'auto care', 'سيارات', 'طباعة', 'خطاط', 'لوحات اعلانية',
    'أكاديمية', 'تدريب', 'دورات', 'جامعة', 'كلية', 'مدرسة', 'school', 'university',
  ],
};

export const DEFAULT_TEMPLATES: Omit<MessageTemplate, 'updated_at'>[] = [
  {
    id: 'tpl-ar-first',
    stage: 'first_contact',
    lang: 'ar',
    activity: 'general',
    title: 'تواصل أولي — عربي',
    subject: 'استفسار عن فرص هندسة البرمجيات — {my_name}',
    body:
      'السلام عليكم أستاذ {contact_name}،\n' +
      'معك {my_name}، مهندس برمجيات مقيم في جدة.\n' +
      'اطلعت على أعمال {company_name} في مجال {activity} وأعجبني توجهكم، وحبيت أستفسر عن إمكانية وجود فرص في فريق التطوير لديكم.\n' +
      'هذه سيرتي الذاتية للاطلاع: {cv_link}\n' +
      'شاكر لكم وقتكم وتعاونكم.',
  },
  {
    id: 'tpl-ar-after-call',
    stage: 'after_call',
    lang: 'ar',
    activity: 'general',
    title: 'بعد المكالمة — عربي',
    subject: 'السيرة الذاتية بعد مكالمتنا — {my_name}',
    body:
      'السلام عليكم أستاذ {contact_name}،\n' +
      'سعدت بالتحدث معك اليوم بخصوص فرص هندسة البرمجيات في {company_name} ({activity}).\n' +
      'كما اتفقنا، أرفق لك رابط سيرتي الذاتية: {cv_link}\n' +
      'وبانتظار تواصلكم أو تحديد موعد زيارة يناسبكم.\n' +
      'تحياتي، {my_name}',
  },
  {
    id: 'tpl-ar-after-visit',
    stage: 'after_visit',
    lang: 'ar',
    activity: 'general',
    title: 'بعد الزيارة — عربي',
    subject: 'شكراً لحسن الاستقبال في {company_name} — {my_name}',
    body:
      'السلام عليكم أستاذ {contact_name}،\n' +
      'أشكركم جداً على حسن الاستقبال والوقت الذي منحتموني إياه خلال زيارتي لمقر {company_name}.\n' +
      'سعدت بالتعرف على عملكم في {activity}، وأضع بين أيديكم النسخة الرقمية من سيرتي الذاتية: {cv_link}\n' +
      'أتطلع لفرصة التعاون معكم قريباً.\n' +
      'أخوكم {my_name}',
  },
  {
    id: 'tpl-ar-follow-up',
    stage: 'follow_up',
    lang: 'ar',
    activity: 'general',
    title: 'متابعة — عربي',
    subject: 'متابعة بخصوص التقديم — {my_name}',
    body:
      'السلام عليكم أستاذ {contact_name}،\n' +
      'أتمنى تكون بخير. حبيت أتابع معكم بخصوص طلبي للانضمام لفريق التطوير في {company_name} ({activity}).\n' +
      'سيرتي الذاتية المحدثة: {cv_link}\n' +
      'شاكر لكم اهتمامكم، {my_name}',
  },
  {
    id: 'tpl-en-first',
    stage: 'first_contact',
    lang: 'en',
    activity: 'general',
    title: 'First Contact — English',
    subject: 'Software Engineering Inquiry — {my_name}',
    body:
      'Hello {contact_name},\n\n' +
      'My name is {my_name}, a Software Engineer based in Jeddah.\n' +
      'I came across {company_name} and your work in {activity}, and I would love to inquire about any Software Engineering opportunities on your team.\n\n' +
      'Here is my CV: {cv_link}\n\n' +
      'Best regards,\n{my_name}',
  },
  {
    id: 'tpl-en-after-visit',
    stage: 'after_visit',
    lang: 'en',
    activity: 'general',
    title: 'After Visit — English',
    subject: 'Thank you for meeting me at {company_name} — {my_name}',
    body:
      'Hello {contact_name},\n\n' +
      'Thank you for welcoming me at {company_name} and sharing more about your work in {activity}.\n' +
      'As promised, here is the digital copy of my CV: {cv_link}\n\n' +
      'Looking forward to staying in touch.\nBest regards,\n{my_name}',
  },
  {
    id: 'tpl-interview-confirm-ar',
    stage: 'interview_confirm',
    lang: 'ar',
    activity: 'general',
    title: 'تأكيد موعد المقابلة',
    subject: 'تأكيد موعد المقابلة — {company_name}',
    body:
      'السلام عليكم {contact_name}،\n' +
      'أشكركم على الدعوة الكريمة لإجراء المقابلة مع {company_name}.\n' +
      'أؤكد حضوري في الموعد المحدد بإذن الله، وأرفق رابط سيرتي الذاتية للاطلاع السريع:\n' +
      '{cv_link}\n\n' +
      'مع خالص التحية،\n{my_name}',
  },
  {
    id: 'tpl-after-interview-ar',
    stage: 'after_interview',
    lang: 'ar',
    activity: 'general',
    title: 'شكر بعد المقابلة',
    subject: 'شكراً لكم على المقابلة — {company_name}',
    body:
      'السلام عليكم {contact_name}،\n' +
      'أشكركم جداً على وقتكم والحوار الممتع اليوم مع فريق {company_name}.\n' +
      'ازداد حماسي للانضمام إليكم والمساهمة في مشاريعكم التقنية.\n' +
      'سيرتي الذاتية متاحة دائماً عبر الرابط:\n' +
      '{cv_link}\n\n' +
      'أتطلع لسماع خطواتكم القادمة،\n{my_name}',
  },
  {
    id: 'tpl-tech-test-submit-ar',
    stage: 'tech_test_submit',
    lang: 'ar',
    activity: 'general',
    title: 'تسليم الاختبار التقني',
    subject: 'تسليم الاختبار التقني — {company_name}',
    body:
      'السلام عليكم {contact_name}،\n' +
      'أتممت الاختبار التقني الخاص بـ {company_name} وأسعد بمشاركته معكم.\n' +
      'رابط الكود والمشاريع على GitHub:\n' +
      '{github}\n\n' +
      'يسعدني شرح أي تفاصيل أو قرارات تقنية في أي وقت يناسبكم.\n' +
      'مع التحية،\n{my_name}',
  },
  {
    id: 'tpl-after-interview-en',
    stage: 'after_interview',
    lang: 'en',
    activity: 'general',
    title: 'Post-Interview Thank You',
    subject: 'Thank you for the interview — {company_name}',
    body:
      'Hi {contact_name},\n\n' +
      'Thank you so much for your time and the great conversation today with the {company_name} team. I enjoyed learning more about your engineering work and would be excited to contribute.\n\n' +
      'For easy reference, here is my CV:\n{cv_link}\n\n' +
      'Looking forward to hearing about the next steps.\n\n' +
      'Best regards,\n{my_name}',
  },
];
