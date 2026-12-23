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
    r'href=["\']([^"\']*(?:career|jobs|join-us|hiring|وظائف|التوظيف)[^"\']*)["\']', re.I
)
CONTACT_LINK_RE = re.compile(
    r'href=["\']([^"\']*(?:contact|اتصل|تواصل)[^"\']*)["\']', re.I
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
    r"(?:(?:\+|00)966[\s\-]?|0)?(?:5\d[\s\-]?\d{3}[\s\-]?\d{4}|1[1-7][\s\-]?\d{3}[\s\-]?\d{4}|9200[\s\-]?\d{5}|800[\s\-]?\d{7})"
)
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

# High-precision queries targeting real Jeddah company contact/careers/CR pages (low listicle noise)
DEFAULT_SEARCH_QUERIES = [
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
]

FIELDNAMES = [
    "class", "name", "category", "phones", "phone_types", "emails", "websites",
    "cr_number", "district", "address", "lat", "lng", "confidence", "low_confidence",
    "filter_reason", "has_developers", "careers_url", "detected_tech_stack",
    "hiring_signal", "fit_score", "score_reason", "enriched_at",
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
    if re.match(r"^(?:5\d{8}|1[1-7]\d{7}|9200\d{5}|800\d{7})$", local):
        return "+966" + local
    return ""


def classify_phone(phone: str) -> str:
    if not phone.startswith("+966"):
        return "other"
    local = phone[4:]
    if re.match(r"^5\d{8}$", local):
        return "mobile"
    if re.match(r"^1[1-7]\d{7}$", local):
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


def compute_fit_score(row: dict) -> tuple[int, str]:
    """General Software Engineering Fit Score (0-100), framework-agnostic."""
    score = 0
    reasons = []
    if row.get("careers_url"):
        score += 30
        reasons.append("careers+30")
    if row.get("has_developers") == "yes" or row.get("source_type") == "github_api":
        score += 25
        reasons.append("devs+25")
    stacks = {s.strip() for s in (row.get("detected_tech_stack") or "").split(",") if s.strip()}
    if stacks & REAL_ENGINEERING_STACKS:
        score += 20
        reasons.append("eng_stack+20")
    phones = row.get("phones") or ""
    emails = row.get("emails") or ""
    has_mobile = any(classify_phone(p.strip()) == "mobile" for p in phones.split("|") if p.strip())
    has_hiring_email = any(HIRING_EMAIL_PREFIX_RE.match(e.strip()) for e in emails.split("|") if e.strip())
    if has_mobile or has_hiring_email:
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
                "address": (r.get("address") or "جدة").strip(),
                "lat": (r.get("lat") or "").strip(),
                "lng": (r.get("lng") or "").strip(),
                "confidence": "0.85",
                "low_confidence": "0",
                "filter_reason": "saudi_ecosystem_seed",
                "has_developers": (r.get("has_developers") or "unknown").strip(),
                "careers_url": (r.get("careers_url") or "").strip(),
                "detected_tech_stack": "",
                "hiring_signal": "unknown",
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
):
    tavily_key = os.environ.get("TAVILY_API_KEY", "").strip()
    serper_key = os.environ.get("SERPER_API_KEY", "").strip()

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
        provider = "Tavily" if tavily_key else ("Serper" if serper_key else "NO KEY SET")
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
                if tavily_key:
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
                elif serper_key:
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


def extract_contacts_from_html(html: str, row: dict):
    # Phones (Saudi only)
    existing_phones = [p.strip() for p in (row.get("phones") or "").split("|") if p.strip()]
    for m in PHONE_RAW_RE.findall(html):
        cp = clean_saudi_phone(m)
        if cp and cp not in existing_phones and len(existing_phones) < 4:
            existing_phones.append(cp)
    if existing_phones:
        row["phones"] = " | ".join(existing_phones)
        row["phone_types"] = " | ".join(sorted({classify_phone(p) for p in existing_phones}))

    # Emails (prioritize hr@/careers@/jobs@)
    existing_emails = [e.strip().lower() for e in (row.get("emails") or "").split("|") if e.strip()]
    found_emails = []
    for em in EMAIL_RE.findall(html):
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
        row["district"] = infer_district(html[:12000], "", "")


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
        row["careers_url"] = urllib.parse.urljoin(target, cm.group(1).strip())
        row["hiring_signal"] = "active"

    if SWE_KEYWORD_RE.search(html):
        row["has_developers"] = "yes"
        if row.get("low_confidence") == "1":
            row["low_confidence"] = "0"

    # Extract contacts from homepage
    extract_contacts_from_html(html, row)

    # If still missing phone or hiring email, politely fetch ONE /contact page
    need_phone = not row.get("phones")
    need_email = not row.get("emails")
    if need_phone or need_email:
        contact_m = CONTACT_LINK_RE.search(html)
        if contact_m:
            contact_url = urllib.parse.urljoin(target, contact_m.group(1).strip())
            if extract_domain(contact_url) == extract_domain(origin):
                try:
                    req2 = urllib.request.Request(contact_url, headers={"User-Agent": USER_AGENT})
                    with urllib.request.urlopen(req2, timeout=5) as resp2:
                        if "text/html" in (resp2.headers.get("Content-Type") or "").lower():
                            c_html = resp2.read(120_000).decode("utf-8", errors="ignore")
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
    print(f"  Data: phone={sum(1 for r in rows if r.get('phones'))} | email={sum(1 for r in rows if r.get('emails'))} | district={sum(1 for r in rows if r.get('district'))} | CR={sum(1 for r in rows if r.get('cr_number'))}")
    print(f"  Signals: devs=yes:{sum(1 for r in rows if r.get('has_developers')=='yes')} | careers={sum(1 for r in rows if r.get('careers_url'))} | stack={sum(1 for r in rows if r.get('detected_tech_stack'))}")
    print(f"  Sources: {dict(by_src.most_common(6))}")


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
        for col, default_v in [
            ("cr_number", ""), ("has_developers", "unknown"), ("careers_url", ""),
            ("detected_tech_stack", ""), ("hiring_signal", "unknown"),
            ("fit_score", "0"), ("score_reason", ""), ("enriched_at", ""),
        ]:
            r.setdefault(col, default_v)
        cleaned.append(r)
        register_seen(r)

    new_candidates = []
    if not args.skip_sources:
        gh = fetch_github_jeddah_orgs()
        print(f"[GitHub] {len(gh)} orgs")
        new_candidates.extend(gh)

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
