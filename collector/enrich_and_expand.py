#!/usr/bin/env python3
"""
Ziyarat — Credit-Saving Jeddah Tech Company Cleaner, Enricher & Legal Open-Data Expander
Runs locally on Mac M2 Pro ($0 cost, ToS-compliant, robots.txt-checked, zero LLM tokens).

Phase 1 (Credit & Time Saving):
  - Auto-loads collector/.env (gitignored) — never paste keys inline in terminal
  - Sends exclude_domains + search_depth="basic" INSIDE Tavily payload (10 clean slots/credit)
  - Saves raw search hits in collector/raw_cache.json (re-filter offline with 0 credits)
  - Tracks monthly credit budget in collector/usage_log.json
  - Saves enriched_at per company and skips websites enriched within 30 days
  - Supports --dry-run, --skip-sources, --force-enrich, --batch N, --query "..."

Phase 2 (Actionable Field Data + General SWE Fit Score):
  - Polite robots.txt-checked fetch of Home + 1 /contact page (max 2 pages/domain)
  - Extracts Saudi phones (+9665x, 012, 9200, 800), hiring emails (hr@/careers@/jobs@),
    Jeddah CR (4030xxxxxx), og:site_name clean brand title, careers_url, tech stack
  - Computes general software-engineering fit_score (0-100) + score_reason

Phase 3 (Clean Workflow & Token Saving):
  - --summary prints a compact 10-line health snapshot (saves LLM/chat tokens)
  - --review routes new discoveries to collector/candidates_pending.csv for y/n review
"""

import argparse
import concurrent.futures
import csv
import datetime as dt
import html as html_lib
import json
import math
import os
import re
import ssl
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
from collections import Counter

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
INPUT_CSV = os.path.join(BASE_DIR, "companies.csv")
OUTPUT_CSV = os.path.join(BASE_DIR, "companies.csv")
PENDING_CSV = os.path.join(BASE_DIR, "candidates_pending.csv")
ENV_PATH = os.path.join(BASE_DIR, ".env")
SEARCH_HISTORY_PATH = os.path.join(BASE_DIR, "search_history.json")
RAW_CACHE_PATH = os.path.join(BASE_DIR, "raw_cache.json")
USAGE_LOG_PATH = os.path.join(BASE_DIR, "usage_log.json")

NOW = dt.datetime.now(dt.timezone.utc)
NOW_ISO = NOW.strftime("%Y-%m-%dT%H:%M:%SZ")
MONTH_KEY = NOW.strftime("%Y-%m")
ENRICH_TTL_DAYS = 30
USER_AGENT = "ZiyaratLocalCollector/2.0 (+https://github.com/ahmad0105/Ziyarat_JobsSearch)"

TAVILY_MONTHLY_FREE = 1000
SERPER_TOTAL_FREE = 2500

# Accurate Jeddah district centroids (lat, lng)
JEDDAH_DISTRICT_CENTROIDS = {
    "أبحر الشمالية": (21.7550, 39.0980),
    "أبحر الجنوبية": (21.7060, 39.1090),
    "المرجان": (21.6850, 39.1080),
    "البساتين": (21.6620, 39.1190),
    "المحمدية": (21.6440, 39.1240),
    "النعيم": (21.6220, 39.1410),
    "النهضة": (21.6120, 39.1240),
    "الشاطئ": (21.6010, 39.1090),
    "الزهراء": (21.5880, 39.1310),
    "السلامة": (21.5840, 39.1520),
    "الروضة": (21.5640, 39.1520),
    "الخالدية": (21.5610, 39.1360),
    "الفيصلية": (21.5640, 39.1770),
    "الصفا": (21.5760, 39.2050),
    "المروة": (21.6130, 39.2090),
    "النزهة": (21.6180, 39.1710),
    "الربوة": (21.5910, 39.1820),
    "الرحاب": (21.5450, 39.2110),
    "العزيزية": (21.5470, 39.1930),
    "مشرفة": (21.5390, 39.1810),
    "الأندلس": (21.5380, 39.1460),
    "الحمراء": (21.5190, 39.1630),
    "الرويس": (21.5110, 39.1760),
    "الشرفية": (21.5160, 39.1930),
    "بني مالك": (21.5290, 39.2040),
    "السليمانية": (21.5030, 39.2350),
    "النسيم": (21.5170, 39.2280),
    "الورود": (21.5290, 39.2190),
    "البغدادية": (21.4970, 39.1850),
    "البلد": (21.4858, 39.1865),
    "الجامعة": (21.4770, 39.2450),
    "الكندرة": (21.4860, 39.2050),
    "الحمدانية": (21.7550, 39.2160),
    "السامر": (21.5950, 39.2460),
}

DISTRICT_PATTERNS = [
    ("الروضة", re.compile(r"الروض[ةه]|al[\s-]?rawdah", re.I)),
    ("الحمراء", re.compile(r"الحمرا[ء]?|al[\s-]?hamra", re.I)),
    ("الشاطئ", re.compile(r"الشاط[ئىي]|al[\s-]?shati|ash[\s-]?shati", re.I)),
    ("السلامة", re.compile(r"السلام[ةه]|al[\s-]?salamah", re.I)),
    ("الزهراء", re.compile(r"الزهرا[ء]?|al[\s-]?zahra", re.I)),
    ("الخالدية", re.compile(r"الخالدي[ةه]|al[\s-]?khalidiy", re.I)),
    ("الأندلس", re.compile(r"ال[أا]ندلس|al[\s-]?andalus", re.I)),
    ("العزيزية", re.compile(r"العزيزي[ةه]|al[\s-]?aziziy", re.I)),
    ("الرحاب", re.compile(r"الرحاب|al[\s-]?rehab", re.I)),
    ("الصفا", re.compile(r"الصفا|al[\s-]?safa", re.I)),
    ("الفيصلية", re.compile(r"الفيصلي[ةه]|al[\s-]?faisaliy", re.I)),
    ("النهضة", re.compile(r"النهض[ةه]|al[\s-]?nahdah", re.I)),
    ("النعيم", re.compile(r"النعيم|al[\s-]?naeem", re.I)),
    ("المحمدية", re.compile(r"المحمدي[ةه]|al[\s-]?mohammad", re.I)),
    ("المرجان", re.compile(r"المرجان|al[\s-]?murjan", re.I)),
    ("أبحر الشمالية", re.compile(r"[أا]بحر الشمال|north obhur", re.I)),
    ("أبحر الجنوبية", re.compile(r"[أا]بحر الجنوب|south obhur", re.I)),
    ("البساتين", re.compile(r"البساتين|al[\s-]?basateen", re.I)),
    ("مشرفة", re.compile(r"مشرف[ةه]|mishrifah", re.I)),
    ("السليمانية", re.compile(r"السليماني[ةه]|sulaymaniyah", re.I)),
    ("النسيم", re.compile(r"النسيم|al[\s-]?naseem", re.I)),
    ("البلد", re.compile(r"البلد|al[\s-]?balad", re.I)),
    ("المروة", re.compile(r"المرو[ةه]|al[\s-]?marwah", re.I)),
    ("الحمدانية", re.compile(r"الحمداني[ةه]|hamdaniyah", re.I)),
    ("الربوة", re.compile(r"الربو[ةه]|al[\s-]?rabwah", re.I)),
    ("الشرفية", re.compile(r"الشرفي[ةه]|sharafiyah", re.I)),
    ("بني مالك", re.compile(r"بني مالك|bani malik", re.I)),
    ("البغدادية", re.compile(r"البغدادي[ةه]|baghdadiyah", re.I)),
    ("الورود", re.compile(r"الورود|al[\s-]?wurud", re.I)),
    ("النزهة", re.compile(r"النزه[ةه]|al[\s-]?nuzhah", re.I)),
    ("الرويس", re.compile(r"الرويس|al[\s-]?ruwais", re.I)),
]

# General software-engineering tech signatures (framework-agnostic)
TECH_SIGNATURES = [
    ("Next.js", re.compile(r"__NEXT_DATA__|/_next/static", re.I)),
    ("React", re.compile(r"react-dom|data-reactroot|__REACT", re.I)),
    ("Vue", re.compile(r"__VUE__|vue\.runtime|nuxt", re.I)),
    ("Angular", re.compile(r"ng-version|angular\.min\.js", re.I)),
    ("Laravel", re.compile(r"laravel|csrf-token.*laravel", re.I)),
    ("Django", re.compile(r"csrfmiddlewaretoken", re.I)),
    ("ASP.NET", re.compile(r"__VIEWSTATE|asp\.net", re.I)),
    ("Odoo", re.compile(r"/web/assets/|odoo\.define|odoo\.com", re.I)),
    ("Flutter", re.compile(r"flutter_bootstrap\.js|main\.dart\.js", re.I)),
    ("WordPress", re.compile(r"wp-content|wp-includes", re.I)),
    ("Shopify", re.compile(r"cdn\.shopify\.com", re.I)),
    ("Cloudflare", re.compile(r"cloudflareinsights|cf-ray", re.I)),
]
REAL_ENGINEERING_STACKS = {
    "Next.js", "React", "Vue", "Angular", "Laravel", "Django", "ASP.NET", "Odoo", "Flutter",
}

CAREERS_LINK_RE = re.compile(
    r'<a\b[^>]+href=["\']([^"\']*(?:career|jobs|join-us|hiring|وظائف|التوظيف)[^"\']*)["\']', re.I
)
CONTACT_LINK_RE = re.compile(
    r'<a\b[^>]+href=["\']([^"\']*(?:contact|اتصل|تواصل)[^"\']*)["\']', re.I
)
BAD_ASSET_URL_RE = re.compile(
    r"\.(?:css|js|mjs|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|pdf|zip|xml)(?:[?#]|$)|cloudfront\.net/",
    re.I,
)
OG_SITE_NAME_RE = re.compile(
    r'<meta[^>]+property=["\']og:site_name["\'][^>]+content=["\']([^"\']{2,60})["\']', re.I
)
SWE_KEYWORD_RE = re.compile(
    r"software engineer|full[\s-]?stack|backend|frontend|mobile developer|flutter|devops|"
    r"مطور برمجيات|مهندس برمجيات|تطوير البرمجيات|برمجة تطبيقات|تطوير تطبيقات",
    re.I,
)
PHONE_RAW_RE = re.compile(
    r"(?<![\d.])(?:(?:\+|00)966[\s\-]?|0)(?:5[03456789][\s\-]?\d{3}[\s\-]?\d{4}|1[1-467][\s\-]?\d{3}[\s\-]?\d{4}|9200[\s\-]?\d{5}|800[\s\-]?\d{7})(?!\d)"
)
DUMMY_PHONES = {
    "+966179208881",
    "+966501234567",
    "+966512345678",
    "+966500000000",
    "+966599999999",
    "+966570000000",
    "+966571428571",
    "+966111234567",
    "+966123456789",
    "+9668000000000",
    "+9668001233333",
    "+9668003000002",
    "+9668005000000",
}
SEQ_DIGIT_RE = re.compile(r"(?:012345|123456|234567|345678|456789|567890|987654|876543|765432|654321|543210|098765)")
REP_DIGIT_RE = re.compile(r"(\d)\1{5,}")
SCRIPT_STYLE_RE = re.compile(r"<(?:script|style|noscript|svg)[^>]*>.*?</(?:script|style|noscript|svg)>", re.I | re.S)
HTML_TAG_RE = re.compile(r"<[^>]+>")
EMAIL_RE = re.compile(r"\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b")
JEDDAH_CR_RE = re.compile(r"\b(4030\d{6})\b")
SEO_TITLE_RE = re.compile(
    r"أفضل |معايير لاختيار|دليل الاختيار|من نحن|تكلفة تصميم|best |top \d+|how to choose", re.I
)
BAD_EMAIL_DOMAINS = (
    "sentry.io", "wixpress.com", "example.com", "domain.com", "cloudflare.com", "googleapis.com",
)
HIRING_EMAIL_PREFIX_RE = re.compile(r"^(?:hr|careers?|jobs?|talent|recruit|hiring|cv|apply)@", re.I)

EXCLUDE_OSM_RE = re.compile(
    r"repair|صيانة جوال|مقهى|cafe|cyber|cctv|كاميرات|مطبعة|قرطاسية|virgin megastore|"
    r"مكتب الوزير|نقل عفش|نقل العفش|فندق|hotel|swissotel",
    re.I,
)
NOISE_DOMAIN_SUFFIXES = (".gov.sa", ".edu.sa", ".gov", ".edu")
NOISE_DOMAINS = [
    "linkedin.com", "facebook.com", "instagram.com", "twitter.com", "x.com",
    "youtube.com", "tiktok.com", "google.com", "wikipedia.org", "clutch.co",
    "goodfirms.co", "glassdoor.com", "indeed.com", "bayt.com", "naukrigulf.com",
    "tanqeeb.com", "haraj.com.sa", "saudiyellowpages.com", "yellowpages.com.sa",
    "findglocal.com", "tavily.com", "sabbar.com", "careers.sa", "layboard.es",
    "revenuebase.ai", "saudigazette.com.sa", "uaeappdevelopers.com",
    "omni-academy.com", "rapidgazalmarketing.com", "careers.salesforce.com",
    "spa.gov.sa", "monshaat.gov.sa", "mcit.gov.sa", "uqu.edu.sa", "kau.edu.sa",
    "bayut.sa", "evendo.com", "saudiexpats.com", "saddlepoint.sa", "rakez.sa",
    "forsank.com", "allematalghnia.com", "growaxis.net", "socialzmarketing.com",
    "projectsegy.com", "founditgulf.com", "bluepages.com.sa", "ajel.sa",
    "jobs-arab.com", "arabjobs.com", "blog-directory.org", "t.me",
    "wazaeeef.blogspot.com", "careerjet.com.sa", "x-kaizen.com",
]
NOISE_TEXT_RE = re.compile(
    r"نقل عفش|نقل العفش|تنظيف زجاج|مكافحة حشرات|شقق عزاب|للبيع في جدة|"
    r"swissotel|virgin megastore|مكتب الوزير|saudi press agency|"
    r"ورشة عمل|accelerator program launched|top \d+ |best erp|software developer jobs|"
    r"it & software jobs|trabajar como|معايير لاختيار|مقارنة \d+ شركة|أبرز الفروقات|"
    r"travel guide|expat guide|luxury guide|off plan property|villas:",
    re.I,
)

# High-precision queries targeting real Jeddah company contact/careers/CR/ATS pages (low listicle noise)
DEFAULT_SEARCH_QUERIES = [
    # ATS portals (highest ROI: 1 credit = companies actively hiring SWEs in Jeddah right now)
    'site:elevatus.io "Jeddah" ("software" OR "developer" OR "engineer")',
    'site:talentera.com "Jeddah" ("software" OR "developer" OR "engineer")',
    'site:workable.com "Jeddah" ("software" OR "developer" OR "engineer")',
    'site:greenhouse.io OR site:lever.co "Jeddah" "engineer"',
    'site:zohorecruit.com "Jeddah" ("developer" OR "software")',
    # Core Jeddah company pages
    'intitle:"تواصل معنا" "جدة" "برمجيات" site:.sa',
    '"careers" "Jeddah" "software engineer" site:.sa',
    '"4030" "تقنية المعلومات" "جدة"',
    '"hr@" OR "careers@" "Jeddah" "software"',
    '"شركة برمجة" "الروضة" "جدة"',
    '"شركة تقنية" "الحمراء" "جدة"',
    '"software" "Al Rawdah" OR "Al Hamra" "Jeddah"',
    '"شركة تقنية" "الشاطئ" OR "النهضة" "جدة"',
    '"شركة برمجيات" "السلامة" OR "الخالدية" "جدة"',
    '"شركة تقنية معلومات" "إعمار سكوير" OR "طريق الملك" "جدة"',
    '"SaaS" OR "ERP" "Jeddah" "Saudi Arabia" site:.sa',
    '"FinTech" startup "Jeddah" site:.sa',
    '"AI" OR "data analytics" company "Jeddah" site:.sa',
    '"cybersecurity" company "Jeddah" site:.sa',
    '"Flutter" OR "React Native" "Jeddah" company',
    '"Odoo" partner "Jeddah"',
    '"digital agency" "Jeddah" web OR app',
    '"creative agency" "Jeddah" website OR development',
    '"web design agency" "Jeddah"',
    '"وكالة رقمية" "جدة"',
    '"شركة تصميم مواقع" "جدة"',
    '"e-commerce agency" OR "shopify" OR "wordpress" "Jeddah"',
    '"تطوير متاجر" "سلة" OR "زد" "جدة"',
    '"UI UX" agency "Jeddah"',
    '"King Road Tower" OR "HQ Tower" "Jeddah" technology OR software',
    '"digital transformation" OR "cloud solutions" "Jeddah" site:.sa',
]

# Known Jeddah business towers / startup hubs for auto-tagging walk-in clusters (within ~250m)
JEDDAH_HUB_BUILDINGS = [
    ("Headquarters Business Park (HQ Tower)", 21.6223, 39.1088, re.compile(r"headquarters business|hq tower|برج المقر|الهيد\s*كوارترز", re.I)),
    ("King Road Tower (برج طريق الملك)", 21.6002, 39.1154, re.compile(r"king['’]?s?\s*road tower|برج طريق الملك", re.I)),
    ("Emaar Square (إعمار سكوير)", 21.5035, 39.2185, re.compile(r"emaar square|إعمار سكوير|اعمار سكوير|jeddah gate", re.I)),
    ("Jameel Square (جميل سكوير)", 21.5529, 39.1462, re.compile(r"jameel square|جميل سكوير", re.I)),
    ("Zahran Business Center (مركز زهران للأعمال)", 21.5648, 39.1433, re.compile(r"zahran business|مركز زهران", re.I)),
    ("Al Murjanah Tower (برج المرجانة)", 21.5546, 39.1422, re.compile(r"murjanah tower|برج المرجان", re.I)),
    ("Al Hayat Center / Tower (مركز الحياة)", 21.5474, 39.1566, re.compile(r"al\s*hayat|مركز الحياة|برج الحياة", re.I)),
    ("Al Waleed Tower (برج الوليد)", 21.5425, 39.1670, re.compile(r"al\s*waleed|برج الوليد", re.I)),
    ("Matbouli Plaza (متبولي بلازا)", 21.5450, 39.1610, re.compile(r"matbouli|متبولي بلازا", re.I)),
    ("Salma Commercial Center (مركز سلمى)", 21.5510, 39.1585, re.compile(r"salma\s+(?:center|tower|commercial)|مركز سلمى", re.I)),
    ("Servcorp / Regus Offices", 21.5500, 39.1450, re.compile(r"servcorp|سيرفكورب", re.I)),
    ("The Space (النهضة)", 21.6138, 39.1235, re.compile(r"the space jeddah|ذا سبيس", re.I)),
    ("Vibes Offices", 21.5670, 39.1560, re.compile(r"vibes offices|فايبز", re.I)),
    ("White Spaces", 21.5605, 39.1440, re.compile(r"white spaces|وايت سبيس", re.I)),
    ("Wadi Jeddah Innovation Hub (وادي جدة)", 21.4955, 39.2470, re.compile(r"wadi jeddah|وادي جدة", re.I)),
    ("Blossom Accelerator (بلوسوم - الروضة)", 21.5655, 39.1550, re.compile(r"blossom accelerator|بلوسوم", re.I)),
]

ATS_PATTERNS = [
    ("Elevatus", re.compile(r"https?://[a-z0-9.-]*elevatus\.io[^\s\"'<>]*", re.I)),
    ("Talentera", re.compile(r"https?://[a-z0-9.-]*talentera\.com[^\s\"'<>]*", re.I)),
    ("Workable", re.compile(r"https?://(?:apply\.)?workable\.com/[^\s\"'<>]+", re.I)),
    ("Greenhouse", re.compile(r"https?://(?:boards|job-boards)\.greenhouse\.io/[^\s\"'<>]+", re.I)),
    ("Lever", re.compile(r"https?://jobs\.lever\.co/[^\s\"'<>]+", re.I)),
    ("Zoho Recruit", re.compile(r"https?://[a-z0-9.-]*zohorecruit\.[a-z.]+[^\s\"'<>]*", re.I)),
    ("BambooHR", re.compile(r"https?://[a-z0-9.-]*bamboohr\.com/careers[^\s\"'<>]*", re.I)),
    ("SmartRecruiters", re.compile(r"https?://careers\.smartrecruiters\.com/[^\s\"'<>]+", re.I)),
    ("Oracle Cloud", re.compile(r"https?://[a-z0-9.-]*oraclecloud\.com/hcmUI/CandidateExperience[^\s\"'<>]*", re.I)),
    ("SuccessFactors", re.compile(r"https?://career[s0-9.-]*\.successfactors\.com[^\s\"'<>]*", re.I)),
]

WA_LINK_RE = re.compile(
    r"https?://(?:wa\.me|api\.whatsapp\.com/send\?phone=)(\+?\d{9,15})[^\s\"'<>]*", re.I
)
LINKEDIN_CO_RE = re.compile(
    r"https?://(?:www\.|[a-z]{2}\.)?linkedin\.com/company/[a-zA-Z0-9._%-]+", re.I
)
GITHUB_ORG_RE = re.compile(
    r"https?://(?:www\.)?github\.com/([a-zA-Z0-9][a-zA-Z0-9-]{1,38})(?:/|\b)", re.I
)
APP_STORE_RE = re.compile(r"https?://(?:apps\.apple\.com|play\.google\.com/store/apps)/[^\s\"'<>]+", re.I)
MAPS_EMBED_RE = re.compile(
    r"https?://(?:www\.)?(?:google\.[a-z.]+/maps|maps\.google\.[a-z.]+)[^\s\"'<>]+", re.I
)
COORD_AT_RE = re.compile(r"@(21\.\d{4,}),(39\.\d{4,})")
COORD_PB_RE = re.compile(r"!2d(39\.\d{4,})!3d(21\.\d{4,})")
COORD_Q_RE = re.compile(r"[?&](?:q|ll|destination|center)=(21\.\d{4,})(?:,|%2C)(39\.\d{4,})", re.I)
JSON_LD_RE = re.compile(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', re.I | re.S)
SITEMAP_LOC_RE = re.compile(r"<loc>\s*(https?://[^<\s]+)\s*</loc>", re.I)

GITHUB_IGNORE_PATHS = {
    "features", "enterprise", "pricing", "login", "signup", "explore", "topics",
    "collections", "events", "sponsors", "about", "blog", "security", "site",
}

FIELDNAMES = [
    "class", "name", "category", "phones", "phone_types", "emails", "websites",
    "cr_number", "district", "hub_building", "floor_suite", "address", "lat", "lng",
    "confidence", "low_confidence", "filter_reason", "has_developers",
    "careers_url", "ats_platform", "detected_tech_stack", "hiring_signal",
    "linkedin_url", "whatsapp_url", "has_mobile_app", "engineering_proof",
    "fit_score", "score_reason", "enriched_at",
    "source_type", "source_url", "source_id", "fetched_at",
]


def load_dotenv(path: str):
    if not os.path.exists(path):
        return
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and v and k not in os.environ:
                os.environ[k] = v


def load_json(path: str, default):
    if not os.path.exists(path):
        return default
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def save_json(path: str, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def bump_usage(provider: str, count: int = 1):
    usage = load_json(USAGE_LOG_PATH, {})
    bucket = usage.setdefault(provider, {})
    bucket[MONTH_KEY] = int(bucket.get(MONTH_KEY, 0)) + count
    bucket["total"] = int(bucket.get("total", 0)) + count
    save_json(USAGE_LOG_PATH, usage)


def format_usage_line() -> str:
    usage = load_json(USAGE_LOG_PATH, {})
    t_mo = int(usage.get("tavily", {}).get(MONTH_KEY, 0))
    s_tot = int(usage.get("serper", {}).get("total", 0))
    return f"Tavily({MONTH_KEY}): {t_mo}/{TAVILY_MONTHLY_FREE} | Serper(total): {s_tot}/{SERPER_TOTAL_FREE}"


def normalize_text(s: str) -> str:
    if not s:
        return ""
    s = re.sub(r"[\u064b-\u065f\u0670\u0640]", "", s)
    s = re.sub(r"[إأآا]", "ا", s)
    s = s.replace("ة", "ه").replace("ى", "ي").lower()
    s = re.sub(r"[^\w\s]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def extract_domain(url: str) -> str:
    if not url:
        return ""
    u = url.strip()
    if not re.match(r"^https?://", u, re.I):
        u = "https://" + u
    try:
        host = urllib.parse.urlparse(u).hostname or ""
        return host.lower().removeprefix("www.")
    except Exception:
        return ""


def clean_saudi_phone(raw: str) -> str:
    digits = re.sub(r"\D+", "", raw or "")
    if not digits:
        return ""
    if digits.startswith("00966"):
        digits = digits[2:]
    elif digits.startswith("9965") and len(digits) == 12:
        digits = "966" + digits[3:]
    elif digits.startswith("9660"):
        digits = "966" + digits[4:]
    elif digits.startswith("0") and len(digits) in (9, 10):
        digits = "966" + digits[1:]
    elif digits.startswith("5") and len(digits) == 9:
        digits = "966" + digits
    elif digits.startswith("9200") and len(digits) == 9:
        digits = "966" + digits
    elif digits.startswith("800") and len(digits) == 10:
        digits = "966" + digits

    if not digits.startswith("966"):
        return ""
    local = digits[3:]
    if not re.match(r"^(?:5[03456789]\d{7}|1[1-467]\d{7}|9200\d{5}|800\d{7})$", local):
        return ""
    if REP_DIGIT_RE.search(local) or SEQ_DIGIT_RE.search(local):
        return ""
    full = "+966" + local
    if full in DUMMY_PHONES:
        return ""
    return full


def classify_phone(phone: str) -> str:
    if not phone.startswith("+966"):
        return "other"
    local = phone[4:]
    if re.match(r"^5[03456789]\d{7}$", local):
        return "mobile"
    if re.match(r"^1[1-467]\d{7}$", local):
        return "landline"
    if re.match(r"^9200\d{5}$", local):
        return "unified"
    if re.match(r"^800\d{7}$", local):
        return "toll_free"
    return "other"


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng / 2) ** 2
    )
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def infer_district(address: str, lat_s: str, lng_s: str) -> str:
    if address:
        for name, rx in DISTRICT_PATTERNS:
            if rx.search(address):
                return name
    try:
        lat = float(lat_s)
        lng = float(lng_s)
    except (TypeError, ValueError):
        return ""
    if not (21.25 <= lat <= 21.88 and 39.00 <= lng <= 39.42):
        return ""
    best_name, best_dist = "", 999.0
    for name, (clat, clng) in JEDDAH_DISTRICT_CENTROIDS.items():
        d = haversine_km(lat, lng, clat, clng)
        if d < best_dist:
            best_name, best_dist = name, d
    return best_name if best_dist <= 5.5 else ""


FLOOR_SUITE_RE = re.compile(
    r"((?:floor|level|fl\.?)\s*\d+(?:\s*[,،\-]\s*(?:office|suite|unit|no\.?)\s*[A-Za-z0-9\-]+)?|"
    r"(?:office|suite|unit)\s*(?:no\.?\s*)?[A-Za-z0-9\-]+|"
    r"(?:الدور|الطابق)\s*(?:الأرضي|الارضي|الأول|الاول|الثاني|الثالث|الرابع|الخامس|\d+)(?:\s*[,،\-]?\s*(?:مكتب|جناح|رقم)\s*\d+)?|"
    r"(?:مكتب|جناح)\s*(?:رقم\s*)?\d+)",
    re.I,
)


def extract_floor_suite(address: str) -> str:
    if not address:
        return ""
    m = FLOOR_SUITE_RE.search(address)
    return m.group(1).strip() if m else ""


def infer_hub_building(address: str, lat_s: str, lng_s: str) -> str:
    if address:
        for label, _, _, rx in JEDDAH_HUB_BUILDINGS:
            if rx.search(address):
                return label
    try:
        lat = float(lat_s)
        lng = float(lng_s)
    except (TypeError, ValueError):
        return ""
    for label, hlat, hlng, _ in JEDDAH_HUB_BUILDINGS:
        if haversine_km(lat, lng, hlat, hlng) <= 0.25:
            return label
    return ""


def compute_fit_score(row: dict) -> tuple[int, str]:
    """General Software Engineering Fit Score (0-100), framework-agnostic."""
    score = 0
    reasons = []
    if row.get("careers_url"):
        score += 30
        reasons.append("careers+30")
    if row.get("ats_platform"):
        score += 10
        reasons.append(f"ats:{row['ats_platform']}+10")
    if row.get("has_developers") == "yes" or row.get("source_type") in ("github_api", "github_user_company"):
        score += 25
        reasons.append("devs+25")
    if row.get("has_mobile_app") == "yes":
        score += 10
        reasons.append("app+10")
    stacks = {s.strip() for s in (row.get("detected_tech_stack") or "").split(",") if s.strip()}
    if stacks & REAL_ENGINEERING_STACKS:
        score += 20
        reasons.append("eng_stack+20")
    phones = row.get("phones") or ""
    emails = row.get("emails") or ""
    has_mobile = any(classify_phone(p.strip()) == "mobile" for p in phones.split("|") if p.strip())
    has_hiring_email = any(HIRING_EMAIL_PREFIX_RE.match(e.strip()) for e in emails.split("|") if e.strip())
    if has_mobile or has_hiring_email or row.get("whatsapp_url"):
        score += 15
        reasons.append("direct_contact+15")
    elif phones or emails:
        score += 7
        reasons.append("contact+7")
    has_jeddah_landline = "+96612" in phones
    has_jeddah_cr = (row.get("cr_number") or "").startswith("4030")
    if has_jeddah_landline or has_jeddah_cr or (row.get("lat") and row.get("lng")) or row.get("district"):
        score += 10
        reasons.append("jeddah+10")
    # Penalize WordPress-only brochure agencies without careers or confirmed developers
    if (
        "WordPress" in stacks
        and not (stacks & REAL_ENGINEERING_STACKS)
        and not row.get("careers_url")
        and row.get("has_developers") != "yes"
    ):
        score -= 40
        reasons.append("wp_only-40")
    score = max(0, min(100, score))
    return score, " ".join(reasons)


def is_recently_enriched(row: dict, ttl_days: int = ENRICH_TTL_DAYS) -> bool:
    ts = (row.get("enriched_at") or "").strip()
    if not ts:
        return False
    try:
        t = dt.datetime.strptime(ts, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)
        return (NOW - t).days < ttl_days
    except Exception:
        return False


def http_get_json(url: str, headers=None, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
    ctx = ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
        return json.loads(resp.read().decode("utf-8", errors="ignore"))


def fetch_github_jeddah_orgs():
    results = []
    gh_token = os.environ.get("GITHUB_TOKEN", "").strip()
    headers = {"Accept": "application/vnd.github+json"}
    if gh_token:
        headers["Authorization"] = f"Bearer {gh_token}"
    queries = ['type:org location:Jeddah', 'type:org location:"جدة"']
    seen_logins = set()
    for q in queries:
        url = f"https://api.github.com/search/users?q={urllib.parse.quote(q)}&per_page=50"
        try:
            data = http_get_json(url, headers=headers)
            for item in data.get("items", []):
                login = item.get("login")
                if not login or login in seen_logins:
                    continue
                seen_logins.add(login)
                try:
                    org = http_get_json(f"https://api.github.com/orgs/{login}", headers=headers)
                except Exception:
                    continue
                if (org.get("public_repos") or 0) < 1:
                    continue
                name = (org.get("name") or login).strip()
                blog = (org.get("blog") or "").strip()
                if blog and not blog.startswith("http"):
                    blog = "https://" + blog
                results.append({
                    "class": "A",
                    "name": name,
                    "category": "github_tech_org",
                    "phones": "",
                    "phone_types": "",
                    "emails": (org.get("email") or "").strip().lower(),
                    "websites": blog or org.get("html_url", ""),
                    "cr_number": "",
                    "district": infer_district(org.get("location") or "", "", ""),
                    "address": org.get("location") or "Jeddah, Saudi Arabia",
                    "lat": "",
                    "lng": "",
                    "confidence": "0.85",
                    "low_confidence": "0",
                    "filter_reason": "github_jeddah_org",
                    "has_developers": "yes",
                    "careers_url": "",
                    "detected_tech_stack": "",
                    "hiring_signal": "unknown",
                    "source_type": "github_api",
                    "source_url": org.get("html_url", ""),
                    "source_id": f"github_org:{login}",
                    "fetched_at": NOW_ISO,
                })
        except Exception as e:
            print(f"[GitHub] Skipped '{q}': {e}")
    return results


def fetch_github_jeddah_users(max_profiles: int = 25):
    """Discover real Jeddah employers from active developers' GitHub profile 'company' fields."""
    results = []
    gh_token = os.environ.get("GITHUB_TOKEN", "").strip()
    headers = {"Accept": "application/vnd.github+json"}
    if gh_token:
        headers["Authorization"] = f"Bearer {gh_token}"
    skip_companies = {
        "freelance", "freelancer", "self-employed", "self employed", "student",
        "kau", "king abdulaziz university", "university", "independent", "none", "n/a",
        "github", "home", "jeddah", "saudi arabia", "remote",
    }
    url = "https://api.github.com/search/users?q=" + urllib.parse.quote("type:user location:Jeddah") + "&sort=followers&per_page=30"
    seen_co = set()
    try:
        data = http_get_json(url, headers=headers)
        for item in (data.get("items") or [])[:max_profiles]:
            login = item.get("login")
            if not login:
                continue
            try:
                user = http_get_json(f"https://api.github.com/users/{login}", headers=headers)
            except Exception:
                continue
            raw_co = (user.get("company") or "").strip().lstrip("@").strip()
            if not raw_co or len(raw_co) < 2:
                continue
            norm_co = normalize_text(raw_co)
            if not norm_co or norm_co in seen_co or any(sk in norm_co for sk in skip_companies):
                continue
            seen_co.add(norm_co)
            blog = (user.get("blog") or "").strip()
            if blog and not blog.startswith("http"):
                blog = "https://" + blog
            if any(s in blog for s in ("github.com", "linkedin.com", "twitter.com", "x.com", "medium.com")):
                blog = ""
            results.append({
                "class": "B",
                "name": raw_co[:80],
                "category": "github_user_company",
                "phones": "",
                "phone_types": "",
                "emails": "",
                "websites": blog,
                "cr_number": "",
                "district": infer_district(user.get("location") or "", "", ""),
                "hub_building": "",
                "address": "جدة",
                "lat": "",
                "lng": "",
                "confidence": "0.65",
                "low_confidence": "0",
                "filter_reason": f"github_dev_employer:{login}",
                "has_developers": "yes",
                "careers_url": "",
                "ats_platform": "",
                "detected_tech_stack": "",
                "hiring_signal": "unknown",
                "linkedin_url": "",
                "whatsapp_url": "",
                "has_mobile_app": "",
                "engineering_proof": f"github_dev:@{login}",
                "source_type": "github_user_company",
                "source_url": user.get("html_url", ""),
                "source_id": f"github_emp:{norm_co.replace(' ', '_')[:40]}",
                "fetched_at": NOW_ISO,
            })
    except Exception as e:
        print(f"[GitHub Users] Skipped: {e}")
    return results


def fetch_osm_jeddah_tech():
    overpass_query = """
    [out:json][timeout:25];
    (
      node["office"~"^(it|software|tech|telecommunication)$"](21.30,39.05,21.82,39.38);
      way["office"~"^(it|software|tech|telecommunication)$"](21.30,39.05,21.82,39.38);
      node["name"~"برمج|Software|Tech|تقنية المعلومات",i]["office"](21.30,39.05,21.82,39.38);
    );
    out center 250;
    """
    mirrors = [
        "https://overpass-api.de/api/interpreter",
        "https://overpass.kumi.systems/api/interpreter",
        "https://overpass.private.coffee/api/interpreter",
    ]
    payload = ("data=" + urllib.parse.quote(overpass_query)).encode("utf-8")
    data = None
    for url in mirrors:
        try:
            req = urllib.request.Request(
                url,
                data=payload,
                headers={"User-Agent": USER_AGENT, "Content-Type": "application/x-www-form-urlencoded"},
            )
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="ignore"))
                print(f"[OSM Overpass] OK via {url}")
                break
        except Exception as e:
            print(f"[OSM Overpass] Mirror failed ({url}): {e}")
    if not data:
        return []

    results = []
    for el in data.get("elements", []):
        tags = el.get("tags") or {}
        name = (tags.get("name:ar") or tags.get("name") or tags.get("name:en") or "").strip()
        if not name or EXCLUDE_OSM_RE.search(name):
            continue
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lng = el.get("lon") or (el.get("center") or {}).get("lon")
        phone = clean_saudi_phone(tags.get("phone") or tags.get("contact:phone") or "")
        addr = " ".join(filter(None, [tags.get("addr:street"), tags.get("addr:suburb"), tags.get("addr:district")]))
        office = tags.get("office", "it")
        results.append({
            "class": "A" if office in ("it", "software", "tech") else "B",
            "name": name,
            "category": f"osm_{office}",
            "phones": phone,
            "phone_types": classify_phone(phone) if phone else "",
            "emails": (tags.get("email") or tags.get("contact:email") or "").strip().lower(),
            "websites": (tags.get("website") or tags.get("contact:website") or "").strip(),
            "cr_number": "",
            "district": infer_district(addr, str(lat or ""), str(lng or "")),
            "address": addr,
            "lat": f"{lat:.6f}" if lat else "",
            "lng": f"{lng:.6f}" if lng else "",
            "confidence": "0.80",
            "low_confidence": "0",
            "filter_reason": f"osm_office:{office}",
            "has_developers": "yes" if office == "software" else "unknown",
            "careers_url": "",
            "detected_tech_stack": "",
            "hiring_signal": "unknown",
            "source_type": "openstreetmap",
            "source_url": f"https://www.openstreetmap.org/{el.get('type')}/{el.get('id')}",
            "source_id": f"osm:{el.get('type')}:{el.get('id')}",
            "fetched_at": NOW_ISO,
        })
    return results


def fetch_wikidata_jeddah_tech():
    sparql = """
    SELECT ?item ?itemLabel ?arLabel ?website WHERE {
      { ?item wdt:P159 wd:Q374365 . } UNION { ?item wdt:P131 wd:Q374365 . }
      ?item wdt:P452 ?ind .
      VALUES ?ind { wd:Q11661 wd:Q7397 wd:Q880371 wd:Q638608 wd:Q1301371 }
      OPTIONAL { ?item wdt:P856 ?website . }
      OPTIONAL { ?item rdfs:label ?arLabel . FILTER(LANG(?arLabel) = "ar") }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en,ar". }
    } LIMIT 80
    """
    url = "https://query.wikidata.org/sparql?format=json&query=" + urllib.parse.quote(sparql)
    results = []
    try:
        data = http_get_json(url, headers={"Accept": "application/sparql-results+json"})
        for b in data.get("results", {}).get("bindings", []):
            qid = b["item"]["value"].split("/")[-1]
            name = (b.get("arLabel", {}).get("value") or b.get("itemLabel", {}).get("value") or "").strip()
            if not name or name.startswith("Q"):
                continue
            results.append({
                "class": "A",
                "name": name,
                "category": "wikidata_tech",
                "phones": "",
                "phone_types": "",
                "emails": "",
                "websites": b.get("website", {}).get("value", "").strip(),
                "cr_number": "",
                "district": "",
                "address": "جدة",
                "lat": "",
                "lng": "",
                "confidence": "0.90",
                "low_confidence": "0",
                "filter_reason": "wikidata_jeddah_it",
                "has_developers": "yes",
                "careers_url": "",
                "detected_tech_stack": "",
                "hiring_signal": "unknown",
                "source_type": "wikidata",
                "source_url": b["item"]["value"],
                "source_id": f"wikidata:{qid}",
                "fetched_at": NOW_ISO,
            })
    except Exception as e:
        print(f"[Wikidata] Warning: {e}")
    return results


def load_curated_seed_file():
    seed_path = os.path.join(BASE_DIR, "ecosystem_seed.csv")
    if not os.path.exists(seed_path):
        return []
    rows = []
    with open(seed_path, "r", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            name = (r.get("name") or "").strip()
            if not name:
                continue
            phone = clean_saudi_phone(r.get("phones") or "")
            rows.append({
                "class": (r.get("class") or "A").strip(),
                "name": name,
                "category": (r.get("category") or "saudi_ecosystem").strip(),
                "phones": phone,
                "phone_types": classify_phone(phone) if phone else "",
                "emails": (r.get("emails") or "").strip().lower(),
                "websites": (r.get("websites") or "").strip(),
                "cr_number": (r.get("cr_number") or "").strip(),
                "district": (r.get("district") or "").strip(),
                "hub_building": (r.get("hub_building") or "").strip(),
                "address": (r.get("address") or "جدة").strip(),
                "lat": (r.get("lat") or "").strip(),
                "lng": (r.get("lng") or "").strip(),
                "confidence": "0.90",
                "low_confidence": "0",
                "filter_reason": "saudi_ecosystem_seed",
                "has_developers": (r.get("has_developers") or "unknown").strip(),
                "careers_url": (r.get("careers_url") or "").strip(),
                "ats_platform": (r.get("ats_platform") or "").strip(),
                "detected_tech_stack": (r.get("detected_tech_stack") or "").strip(),
                "hiring_signal": (r.get("hiring_signal") or ("active" if r.get("careers_url") else "unknown")).strip(),
                "linkedin_url": (r.get("linkedin_url") or "").strip(),
                "whatsapp_url": (r.get("whatsapp_url") or "").strip(),
                "has_mobile_app": (r.get("has_mobile_app") or "").strip(),
                "engineering_proof": (r.get("engineering_proof") or "").strip(),
                "source_type": (r.get("source_type") or "saudi_ecosystem").strip(),
                "source_url": (r.get("source_url") or "").strip(),
                "source_id": (r.get("source_id") or f"seed:{normalize_text(name)}").strip(),
                "fetched_at": NOW_ISO,
            })
    return rows


def clean_search_title(title: str, dom: str) -> str:
    base = re.split(r"\s[-|–—:]\s", title)[0].strip()[:80]
    if not base or SEO_TITLE_RE.search(base) or len(base) > 48:
        label = dom.split(".")[0].replace("-", " ").replace("_", " ").title()
        return label or base or dom
    return base


def fetch_search_api_discovery(
    custom_query: str = "",
    batch_size: int = 6,
    reset_cache: bool = False,
    dry_run: bool = False,
    provider_pref: str = "auto",
):
    tavily_key = os.environ.get("TAVILY_API_KEY", "").strip()
    serper_key = os.environ.get("SERPER_API_KEY", "").strip()
    use_serper = (provider_pref == "serper" and bool(serper_key)) or (provider_pref == "auto" and bool(serper_key) and not tavily_key)
    use_tavily = (provider_pref == "tavily" and bool(tavily_key)) or (provider_pref == "auto" and bool(tavily_key) and not use_serper)

    history = set() if reset_cache else set(load_json(SEARCH_HISTORY_PATH, []))
    raw_cache = load_json(RAW_CACHE_PATH, {})

    if custom_query.strip():
        queries = [custom_query.strip()]
    else:
        unseen = [q for q in DEFAULT_SEARCH_QUERIES if q not in history]
        queries = unseen[: max(1, batch_size)]
        if not queries:
            print(f"[Search API] All {len(DEFAULT_SEARCH_QUERIES)} queries already cached. Use --query '...' to add more.")
            return []

    if dry_run:
        provider = "Serper" if use_serper else ("Tavily" if use_tavily else "NO KEY SET")
        print(f"[DRY RUN] Would run {len(queries)} queries via {provider} ({format_usage_line()}):")
        for i, q in enumerate(queries, 1):
            cached_tag = " (CACHED - 0 credits!)" if q in raw_cache else " (1 credit)"
            print(f"  {i}. {q}{cached_tag}")
        return []

    if not tavily_key and not serper_key:
        print("[Search API] Skipped (add TAVILY_API_KEY or SERPER_API_KEY to collector/.env)")
        return []

    found = []
    seen_dom = set()

    for q in queries:
        hits = raw_cache.get(q)
        if hits is None:
            hits = []
            try:
                if use_serper:
                    body = json.dumps({"q": q, "gl": "sa", "num": 10}).encode("utf-8")
                    req = urllib.request.Request(
                        "https://google.serper.dev/search",
                        data=body,
                        headers={"Content-Type": "application/json", "X-API-KEY": serper_key, "User-Agent": USER_AGENT},
                    )
                    with urllib.request.urlopen(req, timeout=15) as resp:
                        data = json.loads(resp.read().decode("utf-8", errors="ignore"))
                        for r in data.get("organic", []):
                            hits.append([r.get("title") or "", r.get("link") or "", r.get("snippet") or ""])
                    bump_usage("serper", 1)
                elif use_tavily:
                    body = json.dumps({
                        "api_key": tavily_key,
                        "query": q,
                        "search_depth": "basic",
                        "max_results": 10,
                        "exclude_domains": NOISE_DOMAINS,
                    }).encode("utf-8")
                    req = urllib.request.Request(
                        "https://api.tavily.com/search",
                        data=body,
                        headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
                    )
                    with urllib.request.urlopen(req, timeout=15) as resp:
                        data = json.loads(resp.read().decode("utf-8", errors="ignore"))
                        for r in data.get("results", []):
                            hits.append([r.get("title") or "", r.get("url") or "", r.get("content") or ""])
                    bump_usage("tavily", 1)
                raw_cache[q] = hits
            except Exception as e:
                print(f"[Search API] Query failed ({q}): {e}")
                continue
        else:
            print(f"[Search API] Reusing cached results (0 credits): {q}")

        if not custom_query.strip():
            history.add(q)

        for title, url, snippet in hits:
            dom = extract_domain(url)
            if not dom or dom in seen_dom or dom.endswith(NOISE_DOMAIN_SUFFIXES) or any(sd in dom for sd in NOISE_DOMAINS):
                continue
            blob = f"{title} {snippet} {url}".lower()
            if NOISE_TEXT_RE.search(blob):
                continue
            if not ("jeddah" in blob or "جدة" in blob or "جده" in blob):
                continue
            seen_dom.add(dom)
            pm = PHONE_RAW_RE.search(snippet)
            extracted_phone = clean_saudi_phone(pm.group(0)) if pm else ""
            cr_m = JEDDAH_CR_RE.search(snippet)
            found.append({
                "class": "B",
                "name": clean_search_title(title, dom),
                "category": "search_discovery",
                "phones": extracted_phone,
                "phone_types": classify_phone(extracted_phone) if extracted_phone else "",
                "emails": "",
                "websites": f"https://{dom}",
                "cr_number": cr_m.group(1) if cr_m else "",
                "district": infer_district(f"{title} {snippet}", "", ""),
                "address": "جدة",
                "lat": "",
                "lng": "",
                "confidence": "0.65",
                "low_confidence": "0",
                "filter_reason": f"search_api:{'tavily' if tavily_key else 'serper'}",
                "has_developers": "unknown",
                "careers_url": "",
                "detected_tech_stack": "",
                "hiring_signal": "unknown",
                "source_type": "tavily_search" if tavily_key else "serper_search",
                "source_url": url,
                "source_id": f"search:{dom}",
                "fetched_at": NOW_ISO,
            })

    save_json(RAW_CACHE_PATH, raw_cache)
    if not custom_query.strip():
        save_json(SEARCH_HISTORY_PATH, sorted(history))
    return found


def extract_coords_from_text(text: str) -> tuple[str, str]:
    for rx, swap in ((COORD_AT_RE, False), (COORD_Q_RE, False), (COORD_PB_RE, True)):
        m = rx.search(text)
        if m:
            lat_s, lng_s = (m.group(2), m.group(1)) if swap else (m.group(1), m.group(2))
            try:
                lat, lng = float(lat_s), float(lng_s)
                if 21.20 <= lat <= 21.90 and 38.95 <= lng <= 39.45:
                    return f"{lat:.6f}", f"{lng:.6f}"
            except ValueError:
                pass
    return "", ""


def _walk_json_ld(node, row: dict):
    if isinstance(node, list):
        for item in node:
            _walk_json_ld(item, row)
        return
    if not isinstance(node, dict):
        return
    # Coordinates
    geo = node.get("geo")
    if isinstance(geo, dict) and not (row.get("lat") and row.get("lng")):
        try:
            lat = float(geo.get("latitude"))
            lng = float(geo.get("longitude"))
            if 21.20 <= lat <= 21.90 and 38.95 <= lng <= 39.45:
                row["lat"] = f"{lat:.6f}"
                row["lng"] = f"{lng:.6f}"
        except (TypeError, ValueError):
            pass
    # Telephone
    tel = node.get("telephone")
    if isinstance(tel, str):
        cp = clean_saudi_phone(tel)
        if cp:
            cur = [p.strip() for p in (row.get("phones") or "").split("|") if p.strip()]
            if cp not in cur and len(cur) < 4:
                cur.append(cp)
                row["phones"] = " | ".join(cur)
                row["phone_types"] = " | ".join(sorted({classify_phone(p) for p in cur}))
    # Email
    em = node.get("email")
    if isinstance(em, str) and "@" in em:
        el = em.replace("mailto:", "").strip().lower()
        cur_e = [e.strip().lower() for e in (row.get("emails") or "").split("|") if e.strip()]
        if el not in cur_e and not any(bd in el for bd in BAD_EMAIL_DOMAINS) and len(cur_e) < 3:
            cur_e.append(el)
            row["emails"] = " | ".join(cur_e)
    # Address / district
    addr = node.get("address")
    if isinstance(addr, dict):
        parts = [str(addr.get(k) or "").strip() for k in ("streetAddress", "addressLocality", "addressRegion")]
        addr_str = ", ".join(p for p in parts if p)
        if addr_str and not row.get("district"):
            row["district"] = infer_district(addr_str, row.get("lat") or "", row.get("lng") or "")
        if addr_str and (not row.get("address") or row.get("address") == "جدة"):
            row["address"] = addr_str[:160]
    # sameAs social/engineering links
    same_as = node.get("sameAs")
    if isinstance(same_as, str):
        same_as = [same_as]
    if isinstance(same_as, list):
        for s in same_as:
            if not isinstance(s, str):
                continue
            if "linkedin.com/company/" in s.lower() and not row.get("linkedin_url"):
                row["linkedin_url"] = s.strip()
            if "github.com/" in s.lower():
                gm = GITHUB_ORG_RE.search(s)
                if gm and gm.group(1).lower() not in GITHUB_IGNORE_PATHS:
                    proofs = [p.strip() for p in (row.get("engineering_proof") or "").split("|") if p.strip()]
                    tag = f"github:{gm.group(1)}"
                    if tag not in proofs:
                        proofs.append(tag)
                        row["engineering_proof"] = " | ".join(proofs[:4])
                    row["has_developers"] = "yes"
    for v in node.values():
        if isinstance(v, (dict, list)):
            _walk_json_ld(v, row)


def extract_json_ld(html: str, row: dict):
    for raw in JSON_LD_RE.findall(html)[:6]:
        try:
            data = json.loads(raw.strip())
            _walk_json_ld(data, row)
        except Exception:
            continue


def extract_golden_links(html: str, row: dict):
    # JSON-LD structured data (GeoCoordinates, telephone, sameAs)
    extract_json_ld(html, row)

    # Embedded Google Maps iframes / links for missing lat/lng (0 API credits!)
    if not (row.get("lat") and row.get("lng")):
        for m_url in MAPS_EMBED_RE.findall(html)[:8]:
            lat_s, lng_s = extract_coords_from_text(html_lib.unescape(m_url))
            if lat_s and lng_s:
                row["lat"], row["lng"] = lat_s, lng_s
                break

    # Direct WhatsApp link (often a mobile number different from landline!)
    wm = WA_LINK_RE.search(html)
    if wm and not row.get("whatsapp_url"):
        wa_phone = clean_saudi_phone(wm.group(1))
        if wa_phone:
            row["whatsapp_url"] = f"https://wa.me/{wa_phone.lstrip('+')}"
            cur = [p.strip() for p in (row.get("phones") or "").split("|") if p.strip()]
            if wa_phone not in cur and len(cur) < 4:
                cur.insert(0, wa_phone)
                row["phones"] = " | ".join(cur)
                row["phone_types"] = " | ".join(sorted({classify_phone(p) for p in cur}))

    # Company LinkedIn URL
    if not row.get("linkedin_url"):
        lm = LINKEDIN_CO_RE.search(html)
        if lm:
            row["linkedin_url"] = lm.group(0).rstrip("/")

    # Proof of real engineering: published mobile app or GitHub org
    proofs = [p.strip() for p in (row.get("engineering_proof") or "").split("|") if p.strip()]
    if APP_STORE_RE.search(html):
        row["has_mobile_app"] = "yes"
        row["has_developers"] = "yes"
        if "mobile_app" not in proofs:
            proofs.append("mobile_app")

    gm = GITHUB_ORG_RE.search(html)
    if gm and gm.group(1).lower() not in GITHUB_IGNORE_PATHS:
        tag = f"github:{gm.group(1)}"
        if tag not in proofs:
            proofs.append(tag)
        row["has_developers"] = "yes"

    # ATS portals (Elevatus / Talentera / Workable / Greenhouse / Lever / etc.)
    for ats_name, rx in ATS_PATTERNS:
        am = rx.search(html)
        if am:
            row["ats_platform"] = ats_name
            if not row.get("careers_url"):
                row["careers_url"] = am.group(0).rstrip(".,)")
            row["hiring_signal"] = "active"
            tag = f"ats:{ats_name}"
            if tag not in proofs:
                proofs.append(tag)
            break

    if proofs:
        row["engineering_proof"] = " | ".join(proofs[:4])

    # Auto-tag hub_building if coordinates/address match a known Jeddah business hub
    if not row.get("hub_building"):
        hub = infer_hub_building(row.get("address") or "", row.get("lat") or "", row.get("lng") or "")
        if hub:
            row["hub_building"] = hub


def fetch_sitemap_discover(origin: str, row: dict) -> str:
    """Checks /sitemap.xml to uncover hidden /careers or /contact URLs (React/Next.js SPAs). Returns contact_url if found."""
    try:
        req = urllib.request.Request(origin + "/sitemap.xml", headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=4) as resp:
            xml = resp.read(120_000).decode("utf-8", errors="ignore")
    except Exception:
        return ""
    contact_url = ""
    for loc in SITEMAP_LOC_RE.findall(xml)[:120]:
        low = loc.lower()
        if not row.get("careers_url") and any(k in low for k in ("/career", "/jobs", "/join-us", "/hiring")):
            row["careers_url"] = loc.strip()
            row["hiring_signal"] = "active"
        if not contact_url and any(k in low for k in ("/contact", "/اتصل", "/تواصل")):
            contact_url = loc.strip()
    return contact_url


def extract_contacts_from_html(html: str, row: dict):
    # Strip <script>/<style>/<svg> & tags so timestamps/CSS/JS numbers never pollute phones
    clean_text = HTML_TAG_RE.sub(" ", SCRIPT_STYLE_RE.sub(" ", html))
    tel_hits = re.findall(r'href=["\']tel:([^"\']+)["\']', html, re.I)
    phone_source = " ".join(tel_hits) + " " + clean_text

    # Phones (Saudi only, strictly re-validate existing + newly extracted phones)
    existing_phones = []
    for raw_p in (row.get("phones") or "").split("|"):
        cp = clean_saudi_phone(raw_p.strip())
        if cp and cp not in existing_phones:
            existing_phones.append(cp)
    for m in PHONE_RAW_RE.findall(phone_source):
        cp = clean_saudi_phone(m)
        if cp and cp not in DUMMY_PHONES and cp not in existing_phones and len(existing_phones) < 4:
            existing_phones.append(cp)
    if existing_phones:
        row["phones"] = " | ".join(existing_phones)
        row["phone_types"] = " | ".join(sorted({classify_phone(p) for p in existing_phones}))
    else:
        row["phones"] = ""
        row["phone_types"] = ""

    # Emails (prioritize hr@/careers@/jobs@)
    existing_emails = [e.strip().lower() for e in (row.get("emails") or "").split("|") if e.strip()]
    found_emails = []
    for em in EMAIL_RE.findall(clean_text):
        el = em.lower()
        if any(bd in el for bd in BAD_EMAIL_DOMAINS) or el.endswith((".png", ".jpg", ".svg", ".webp")):
            continue
        if el not in existing_emails and el not in found_emails:
            found_emails.append(el)
    found_emails.sort(key=lambda e: 0 if HIRING_EMAIL_PREFIX_RE.match(e) else 1)
    merged_emails = (existing_emails + found_emails)[:3]
    if merged_emails:
        row["emails"] = " | ".join(merged_emails)

    # Jeddah CR (4030xxxxxx)
    if not row.get("cr_number"):
        cr_m = JEDDAH_CR_RE.search(html)
        if cr_m:
            row["cr_number"] = cr_m.group(1)

    # District if missing
    if not row.get("district"):
        row["district"] = infer_district(html[:12000], row.get("lat") or "", row.get("lng") or "")

    # Golden links, JSON-LD, Maps iframe, ATS, mobile app, hub_building
    extract_golden_links(html, row)


def enrich_website(row: dict, force_enrich: bool = False) -> dict:
    if not force_enrich and is_recently_enriched(row):
        return row

    websites = [w.strip() for w in (row.get("websites") or "").split("|") if w.strip()]
    if not websites:
        return row
    target = websites[0]
    if any(skip in target for skip in ("github.com", "linkedin.com", "instagram.com", "facebook.com")):
        return row
    if not target.startswith("http"):
        target = "https://" + target
    parsed = urllib.parse.urlparse(target)
    if not parsed.hostname:
        return row
    origin = f"{parsed.scheme}://{parsed.hostname}"

    # Respect robots.txt
    rp = urllib.robotparser.RobotFileParser()
    rp.set_url(origin + "/robots.txt")
    try:
        req = urllib.request.Request(origin + "/robots.txt", headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=4) as r:
            rp.parse(r.read().decode("utf-8", errors="ignore").splitlines())
        if not rp.can_fetch(USER_AGENT, target):
            row["enriched_at"] = NOW_ISO
            return row
    except Exception:
        pass

    try:
        req = urllib.request.Request(target, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=6) as resp:
            if "text/html" not in (resp.headers.get("Content-Type") or "").lower():
                return row
            html = resp.read(160_000).decode("utf-8", errors="ignore")
    except Exception:
        return row

    row["enriched_at"] = NOW_ISO

    # Clean SEO title using og:site_name when available
    if SEO_TITLE_RE.search(row.get("name") or "") or len(row.get("name") or "") > 48:
        og = OG_SITE_NAME_RE.search(html)
        if og:
            og_name = html_lib.unescape(og.group(1)).strip()
            if 2 <= len(og_name) <= 45 and not SEO_TITLE_RE.search(og_name):
                row["name"] = og_name

    # Tech stack, careers URL, SWE signals
    stacks = [name for name, rx in TECH_SIGNATURES if rx.search(html)]
    if stacks:
        row["detected_tech_stack"] = ", ".join(stacks[:6])

    cm = CAREERS_LINK_RE.search(html)
    if cm:
        cand_c = urllib.parse.urljoin(target, cm.group(1).strip())
        if not BAD_ASSET_URL_RE.search(cand_c):
            row["careers_url"] = cand_c
            row["hiring_signal"] = "active"

    if SWE_KEYWORD_RE.search(html):
        row["has_developers"] = "yes"
        if row.get("low_confidence") == "1":
            row["low_confidence"] = "0"

    # Extract contacts + JSON-LD + Maps coords + WhatsApp/LinkedIn/App/ATS from homepage
    extract_contacts_from_html(html, row)

    # Check /sitemap.xml if still missing careers or contact info (helps React/Next.js SPAs)
    sitemap_contact_url = ""
    if not row.get("careers_url") or not row.get("phones") or not (row.get("lat") and row.get("lng")):
        sitemap_contact_url = fetch_sitemap_discover(origin, row)

    # If still missing phone, email, or coords, politely fetch ONE /contact page
    need_more = not row.get("phones") or not row.get("emails") or not (row.get("lat") and row.get("lng"))
    if need_more:
        contact_m = CONTACT_LINK_RE.search(html)
        contact_url = (
            urllib.parse.urljoin(target, contact_m.group(1).strip())
            if contact_m
            else sitemap_contact_url
        )
        if contact_url and extract_domain(contact_url) == extract_domain(origin):
            try:
                req2 = urllib.request.Request(contact_url, headers={"User-Agent": USER_AGENT})
                with urllib.request.urlopen(req2, timeout=5) as resp2:
                    if "text/html" in (resp2.headers.get("Content-Type") or "").lower():
                        c_html = resp2.read(140_000).decode("utf-8", errors="ignore")
                        extract_contacts_from_html(c_html, row)
                        if not row.get("careers_url"):
                            cm2 = CAREERS_LINK_RE.search(c_html)
                            if cm2:
                                row["careers_url"] = urllib.parse.urljoin(contact_url, cm2.group(1).strip())
                                row["hiring_signal"] = "active"
            except Exception:
                pass

    return row


def print_summary(rows: list[dict]):
    by_src = Counter(r.get("source_type") for r in rows)
    scores = [int(r.get("fit_score") or 0) for r in rows]
    hot = sum(1 for s in scores if s >= 60)
    mid = sum(1 for s in scores if 35 <= s < 60)
    print(f"SUMMARY ({len(rows)} companies) | {format_usage_line()}")
    print(f"  Classes: A={sum(1 for r in rows if r.get('class')=='A')} | B={sum(1 for r in rows if r.get('class')=='B')}")
    print(f"  Fit Score: >=60 (Hot)={hot} | 35-59={mid} | <35={len(rows)-hot-mid}")
    print(
        f"  Data: phone={sum(1 for r in rows if r.get('phones'))} | "
        f"email={sum(1 for r in rows if r.get('emails'))} | "
        f"coords={sum(1 for r in rows if r.get('lat') and r.get('lng'))} | "
        f"district={sum(1 for r in rows if r.get('district'))} | "
        f"CR={sum(1 for r in rows if r.get('cr_number'))} | "
        f"hubs={sum(1 for r in rows if r.get('hub_building'))}"
    )
    print(
        f"  Signals: devs=yes:{sum(1 for r in rows if r.get('has_developers')=='yes')} | "
        f"careers={sum(1 for r in rows if r.get('careers_url'))} | "
        f"ATS={sum(1 for r in rows if r.get('ats_platform'))} | "
        f"app={sum(1 for r in rows if r.get('has_mobile_app')=='yes')} | "
        f"wa={sum(1 for r in rows if r.get('whatsapp_url'))} | "
        f"linkedin={sum(1 for r in rows if r.get('linkedin_url'))}"
    )
    print(f"  Sources: {dict(by_src.most_common(7))}")


def review_candidates(candidates: list[dict]) -> list[dict]:
    if not candidates:
        return []
    candidates.sort(key=lambda r: int(r.get("fit_score") or 0), reverse=True)
    with open(PENDING_CSV, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDNAMES, extrasaction="ignore")
        w.writeheader()
        w.writerows(candidates)
    print(f"\n[REVIEW] Saved {len(candidates)} pending candidates to {PENDING_CSV}")
    approved = []
    accept_all = False
    for idx, c in enumerate(candidates, 1):
        if accept_all:
            approved.append(c)
            continue
        print(
            f"\n[{idx}/{len(candidates)}] {c['name']} | score={c.get('fit_score')} "
            f"| {c.get('websites')} | stack={c.get('detected_tech_stack') or '-'} "
            f"| ph={c.get('phones') or '-'} | careers={'✓' if c.get('careers_url') else '-'}"
        )
        ans = input("  Add to companies.csv? [y=yes / n=skip / a=all / q=quit]: ").strip().lower()
        if ans == "a":
            accept_all = True
            approved.append(c)
        elif ans == "q":
            break
        elif ans == "y":
            approved.append(c)
    return approved


def main():
    load_dotenv(ENV_PATH)

    parser = argparse.ArgumentParser(description="Credit-saving Jeddah tech company collector & enricher")
    parser.add_argument("--query", default="", help="Run one custom Tavily/Serper search query")
    parser.add_argument("--batch", type=int, default=6, help="Max new built-in search queries per run (default: 6)")
    parser.add_argument("--dry-run", action="store_true", help="Preview queries & credits without calling APIs")
    parser.add_argument("--skip-sources", action="store_true", help="Only clean, enrich & score existing CSV (0 API credits)")
    parser.add_argument("--force-enrich", action="store_true", help="Ignore 30-day enriched_at cache")
    parser.add_argument("--review", action="store_true", help="Review new candidates interactively before merging")
    parser.add_argument("--summary", action="store_true", help="Print compact 6-line summary only and exit")
    parser.add_argument("--provider", choices=["auto", "serper", "tavily"], default="auto", help="Search API provider")
    parser.add_argument("--reset-search-cache", action="store_true", help="Clear search_history.json")
    args = parser.parse_args()

    if not os.path.exists(INPUT_CSV):
        print(f"Missing {INPUT_CSV}")
        return

    with open(INPUT_CSV, "r", encoding="utf-8-sig") as f:
        existing_rows = list(csv.DictReader(f))

    if args.summary:
        print_summary(existing_rows)
        return

    if args.dry_run:
        fetch_search_api_discovery(
            custom_query=args.query,
            batch_size=args.batch,
            reset_cache=args.reset_search_cache,
            dry_run=True,
            provider_pref=args.provider,
        )
        return

    print(f"Loaded {len(existing_rows)} rows | {format_usage_line()}")

    cleaned = []
    seen_domains, seen_phones, seen_names = set(), set(), set()

    def register_seen(r):
        for w in (r.get("websites") or "").split("|"):
            d = extract_domain(w)
            if d and d not in ("github.com", "linkedin.com", "facebook.com", "instagram.com", "twitter.com", "x.com"):
                seen_domains.add(d)
        for p in (r.get("phones") or "").split("|"):
            if p.strip():
                seen_phones.add(p.strip())
        n = normalize_text(r.get("name") or "")
        if n:
            seen_names.add(n)

    def is_duplicate(r):
        for w in (r.get("websites") or "").split("|"):
            d = extract_domain(w)
            if d and d in seen_domains:
                return True
        for p in (r.get("phones") or "").split("|"):
            if p.strip() and p.strip() in seen_phones:
                return True
        n = normalize_text(r.get("name") or "")
        return bool(n and n in seen_names)

    for r in existing_rows:
        valid_phones = []
        for p in (r.get("phones") or "").split("|"):
            cp = clean_saudi_phone(p.strip())
            if cp and cp not in valid_phones:
                valid_phones.append(cp)
        r["phones"] = " | ".join(valid_phones)
        r["phone_types"] = " | ".join(sorted({classify_phone(p) for p in valid_phones})) if valid_phones else ""
        if not (r.get("district") or "").strip():
            r["district"] = infer_district(r.get("address") or "", r.get("lat") or "", r.get("lng") or "")
        if not (r.get("hub_building") or "").strip():
            r["hub_building"] = infer_hub_building(r.get("address") or "", r.get("lat") or "", r.get("lng") or "")
        if not (r.get("floor_suite") or "").strip():
            r["floor_suite"] = extract_floor_suite(r.get("address") or "")
        for col, default_v in [
            ("cr_number", ""), ("hub_building", ""), ("floor_suite", ""), ("has_developers", "unknown"),
            ("careers_url", ""), ("ats_platform", ""), ("detected_tech_stack", ""),
            ("hiring_signal", "unknown"), ("linkedin_url", ""), ("whatsapp_url", ""),
            ("has_mobile_app", ""), ("engineering_proof", ""),
            ("fit_score", "0"), ("score_reason", ""), ("enriched_at", ""),
        ]:
            r.setdefault(col, default_v)
        cleaned.append(r)
        register_seen(r)

    new_candidates = []
    if not args.skip_sources:
        gh = fetch_github_jeddah_orgs()
        print(f"[GitHub Orgs] {len(gh)} orgs")
        new_candidates.extend(gh)

        ghu = fetch_github_jeddah_users()
        print(f"[GitHub Users] {len(ghu)} Jeddah dev employers")
        new_candidates.extend(ghu)

        osm = fetch_osm_jeddah_tech()
        print(f"[OSM Overpass] {len(osm)} offices")
        new_candidates.extend(osm)

        wd = fetch_wikidata_jeddah_tech()
        print(f"[Wikidata] {len(wd)} companies")
        new_candidates.extend(wd)

        seed = load_curated_seed_file()
        if seed:
            print(f"[Ecosystem Seed] {len(seed)} rows")
            new_candidates.extend(seed)

        hits = fetch_search_api_discovery(
            custom_query=args.query,
            batch_size=args.batch,
            reset_cache=args.reset_search_cache,
            provider_pref=args.provider,
        )
        print(f"[Search API] {len(hits)} filtered Jeddah candidates")
        new_candidates.extend(hits)

    unique_new = []
    for cand in new_candidates:
        if not is_duplicate(cand):
            unique_new.append(cand)
            register_seen(cand)

    print(f"Unique new candidates: {len(unique_new)}")

    # Enrich websites (respects 30-day enriched_at cache unless --force-enrich)
    to_enrich_existing = sum(1 for r in cleaned if not is_recently_enriched(r) or args.force_enrich)
    print(f"Enriching {to_enrich_existing} existing + {len(unique_new)} new sites (30d cache active)...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        cleaned = list(ex.map(lambda r: enrich_website(r, args.force_enrich), cleaned))
        unique_new = list(ex.map(lambda r: enrich_website(r, True), unique_new))

    for r in cleaned + unique_new:
        s, reason = compute_fit_score(r)
        r["fit_score"] = str(s)
        r["score_reason"] = reason

    if args.review and unique_new:
        approved = review_candidates(unique_new)
        cleaned.extend(approved)
        print(f"Approved {len(approved)}/{len(unique_new)} new candidates.")
    else:
        cleaned.extend(unique_new)

    # Sort highest fit_score first so Ziyarat import starts with best leads
    cleaned.sort(key=lambda r: (0 if r.get("class") == "A" else 1, -int(r.get("fit_score") or 0)))

    with open(OUTPUT_CSV, "w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=FIELDNAMES, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(cleaned)

    print()
    print_summary(cleaned)


if __name__ == "__main__":
    main()
