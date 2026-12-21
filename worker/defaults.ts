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
];
