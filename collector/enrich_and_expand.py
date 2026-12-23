#!/usr/bin/env python3
"""
Ziyarat — Jeddah Tech Company Cleaner, Enricher & Legal Open-Data Expander
Runs locally on Mac M2 Pro ($0 cost, ToS-compliant, robots.txt-checked).

1. Cleans collector/companies.csv:
   - Auto-tags Jeddah district from lat/lng centroids + address regex
   - Quarantines non-Saudi phone numbers (keeps only +9665x, +9661x, +9669200, +966800)
2. Fetches high-signal legal open sources:
   - GitHub REST API (orgs in Jeddah -> has_developers=yes)
   - OpenStreetMap Overpass API (ODbL 1.0, IT/software offices in Jeddah)
   - Wikidata SPARQL (CC0, software/IT companies in Jeddah)
3. Enriches websites politely (robots.txt checked, Home + /careers):
   - Detects careers_url, hiring_signal, detected_tech_stack, has_developers
4. Deduplicates and writes collector/companies.csv (compatible with Ziyarat CSV import).
"""

import argparse
import concurrent.futures
import csv
import datetime as dt
import json
import math
import os
import re
import ssl
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
INPUT_CSV = os.path.join(BASE_DIR, "companies.csv")
OUTPUT_CSV = os.path.join(BASE_DIR, "companies.csv")
SEARCH_HISTORY_PATH = os.path.join(BASE_DIR, "search_history.json")

NOW_ISO = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
USER_AGENT = "ZiyaratLocalCollector/1.0 (+https://github.com/ahmad0105/Ziyarat_JobsSearch)"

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

TECH_SIGNATURES = [
    ("Next.js", re.compile(r"__NEXT_DATA__|/_next/static", re.I)),
    ("React", re.compile(r"react-dom|data-reactroot|__REACT", re.I)),
    ("Vue", re.compile(r"__VUE__|vue\.runtime|nuxt", re.I)),
    ("Angular", re.compile(r"ng-version|angular\.min\.js", re.I)),
    ("Laravel", re.compile(r"laravel|csrf-token.*laravel", re.I)),
    ("Django", re.compile(r"csrfmiddlewaretoken", re.I)),
    ("ASP.NET", re.compile(r"__VIEWSTATE|asp\.net", re.I)),
    ("Odoo", re.compile(r"/web/assets/|odoo\.define|odoo\.com", re.I)),
    ("WordPress", re.compile(r"wp-content|wp-includes", re.I)),
    ("Shopify", re.compile(r"cdn\.shopify\.com", re.I)),
    ("Flutter", re.compile(r"flutter_bootstrap\.js|main\.dart\.js", re.I)),
    ("Cloudflare", re.compile(r"cloudflareinsights|cf-ray", re.I)),
]

CAREERS_LINK_RE = re.compile(r'href=["\']([^"\']*(?:career|jobs|join-us|hiring|وظائف|التوظيف)[^"\']*)["\']', re.I)
SWE_KEYWORD_RE = re.compile(
    r"software engineer|full[\s-]?stack|backend|frontend|mobile developer|flutter|devops|مطور برمجيات|مهندس برمجيات|تطوير البرمجيات",
    re.I,
)
EXCLUDE_OSM_RE = re.compile(
    r"repair|صيانة جوال|مقهى|cafe|cyber|cctv|كاميرات|مطبعة|قرطاسية|virgin megastore|مكتب الوزير|نقل عفش|نقل العفش|فندق|hotel|swissotel",
    re.I,
)
NOISE_DOMAIN_SUFFIXES = (".gov.sa", ".edu.sa", ".gov", ".edu")
NOISE_DOMAINS = {
    "linkedin.com", "facebook.com", "instagram.com", "twitter.com", "x.com",
    "youtube.com", "tiktok.com", "google.com", "wikipedia.org", "clutch.co",
    "goodfirms.co", "glassdoor.com", "indeed.com", "bayt.com", "naukrigulf.com",
    "tanqeeb.com", "haraj.com.sa", "saudiyellowpages.com", "yellowpages.com.sa",
    "findglocal.com", "tavily.com", "sabbar.com", "careers.sa", "layboard.es",
    "revenuebase.ai", "saudigazette.com.sa", "uaeappdevelopers.com",
    "omni-academy.com", "rapidgazalmarketing.com", "careers.salesforce.com",
}
NOISE_TEXT_RE = re.compile(
    r"نقل عفش|نقل العفش|swissotel|virgin megastore|مكتب الوزير|saudi press agency|ورشة عمل|accelerator program launched|top \d+ |best erp|software developer jobs|it & software jobs|trabajar como",
    re.I,
)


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
        # Common Saudi typo +9965... -> +9665...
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
        return ""  # Quarantine non-Saudi phones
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
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng / 2) ** 2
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
    best_name = ""
    best_dist = 999.0
    for name, (clat, clng) in JEDDAH_DISTRICT_CENTROIDS.items():
        d = haversine_km(lat, lng, clat, clng)
        if d < best_dist:
            best_dist = d
            best_name = name
    return best_name if best_dist <= 5.5 else ""


def http_get_json(url: str, headers=None, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
    ctx = ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
        return json.loads(resp.read().decode("utf-8", errors="ignore"))


def fetch_github_jeddah_orgs():
    results = []
    queries = ['type:org location:Jeddah', 'type:org location:"جدة"']
    seen_logins = set()
    for q in queries:
        url = f"https://api.github.com/search/users?q={urllib.parse.quote(q)}&per_page=50"
        try:
            data = http_get_json(url, headers={"Accept": "application/vnd.github+json"})
            for item in data.get("items", []):
                login = item.get("login")
                if not login or login in seen_logins:
                    continue
                seen_logins.add(login)
                try:
                    org = http_get_json(f"https://api.github.com/orgs/{login}", headers={"Accept": "application/vnd.github+json"})
                except Exception:
                    continue
                if (org.get("public_repos") or 0) < 1:
                    continue
                name = (org.get("name") or login).strip()
                blog = (org.get("blog") or "").strip()
                if blog and not blog.startswith("http"):
                    blog = "https://" + blog
                email = (org.get("email") or "").strip()
                results.append({
                    "class": "A",
                    "name": name,
                    "category": "github_tech_org",
                    "phones": "",
                    "phone_types": "",
                    "emails": email,
                    "websites": blog or org.get("html_url", ""),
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
            print(f"[GitHub] Skipped query '{q}': {e}")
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
        raw_phone = tags.get("phone") or tags.get("contact:phone") or ""
        phone = clean_saudi_phone(raw_phone)
        email = (tags.get("email") or tags.get("contact:email") or "").strip().lower()
        website = (tags.get("website") or tags.get("contact:website") or "").strip()
        addr = " ".join(filter(None, [tags.get("addr:street"), tags.get("addr:suburb"), tags.get("addr:district")]))
        dist = infer_district(addr, str(lat or ""), str(lng or ""))
        office = tags.get("office", "it")
        results.append({
            "class": "A" if office in ("it", "software", "tech") else "B",
            "name": name,
            "category": f"osm_{office}",
            "phones": phone,
            "phone_types": classify_phone(phone) if phone else "",
            "emails": email,
            "websites": website,
            "district": dist,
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


DEFAULT_SEARCH_QUERIES = [
    # Core Jeddah software / dev queries
    '"شركة برمجة" "جدة" site:.sa',
    '"تطوير تطبيقات" "جدة" site:.sa',
    '"software company" "Jeddah" careers',
    '"tech startup" "Jeddah" site:.sa',
    '"SaaS" OR "ERP" "Jeddah" "Saudi Arabia"',
    # By key Jeddah tech districts
    '"شركة برمجة" "الروضة" "جدة"',
    '"شركة تقنية" "الحمراء" "جدة"',
    '"software" "Al Rawdah" OR "Al Hamra" "Jeddah"',
    '"شركة تقنية" "الشاطئ" OR "النهضة" "جدة"',
    '"شركة برمجيات" "السلامة" OR "الخالدية" "جدة"',
    '"شركة تقنية معلومات" "إعمار سكوير" OR "طريق الملك" "جدة"',
    # By tech stack / specialty
    '"Flutter" OR "React Native" "Jeddah" company',
    '"React" OR "Next.js" "Jeddah" software',
    '"Laravel" OR "Django" "Jeddah" company',
    '".NET" OR "Java" "Jeddah" software company',
    '"Odoo" partner "Jeddah"',
    '"FinTech" startup "Jeddah" site:.sa',
    '"AI" OR "data analytics" company "Jeddah" site:.sa',
    '"cybersecurity" company "Jeddah" site:.sa',
]


def load_search_history():
    if not os.path.exists(SEARCH_HISTORY_PATH):
        return set()
    try:
        with open(SEARCH_HISTORY_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
            return set(data if isinstance(data, list) else data.get("queries", []))
    except Exception:
        return set()


def save_search_history(history: set):
    with open(SEARCH_HISTORY_PATH, "w", encoding="utf-8") as f:
        json.dump(sorted(history), f, ensure_ascii=False, indent=2)


def fetch_search_api_discovery(custom_query: str = "", batch_size: int = 8, reset_cache: bool = False):
    """
    Optional legal free-tier web search discovery using Tavily (1,000/mo free) or Serper (2,500 one-time free).
    Remembers executed queries in collector/search_history.json so credits are never wasted.
    Zero scraping of Google Maps or LinkedIn — skips social/gov/edu/news/job-board domains.
    """
    tavily_key = os.environ.get("TAVILY_API_KEY", "").strip()
    serper_key = os.environ.get("SERPER_API_KEY", "").strip()
    if not tavily_key and not serper_key:
        print("[Search API] Skipped (set TAVILY_API_KEY or SERPER_API_KEY to enable)")
        return []

    history = set() if reset_cache else load_search_history()
    if custom_query.strip():
        queries = [custom_query.strip()]
    else:
        unseen = [q for q in DEFAULT_SEARCH_QUERIES if q not in history]
        queries = unseen[: max(1, batch_size)]
        if not queries:
            print(f"[Search API] All {len(DEFAULT_SEARCH_QUERIES)} built-in queries already run (use --query '...' or --reset-search-cache).")
            return []
        print(f"[Search API] Running {len(queries)} new queries ({len(unseen) - len(queries)} remaining for future runs)")

    skip_domains = NOISE_DOMAINS

    found = []
    seen_dom = set()

    for q in queries:
        hits = []
        try:
            if tavily_key:
                body = json.dumps({"api_key": tavily_key, "query": q, "max_results": 10}).encode("utf-8")
                req = urllib.request.Request(
                    "https://api.tavily.com/search",
                    data=body,
                    headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
                )
                with urllib.request.urlopen(req, timeout=15) as resp:
                    data = json.loads(resp.read().decode("utf-8", errors="ignore"))
                    for r in data.get("results", []):
                        hits.append((r.get("title") or "", r.get("url") or "", r.get("content") or ""))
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
                        hits.append((r.get("title") or "", r.get("link") or "", r.get("snippet") or ""))
        except Exception as e:
            print(f"[Search API] Query failed ({q}): {e}")
            continue

        if not custom_query.strip():
            history.add(q)

        for title, url, snippet in hits:
            dom = extract_domain(url)
            if not dom or dom in seen_dom or dom.endswith(NOISE_DOMAIN_SUFFIXES) or any(sd in dom for sd in skip_domains):
                continue
            # Require Jeddah context in snippet/title/domain to reduce Riyadh noise
            blob = f"{title} {snippet} {url}".lower()
            if NOISE_TEXT_RE.search(blob):
                continue
            if not ("jeddah" in blob or "جدة" in blob or "جده" in blob):
                continue
            seen_dom.add(dom)
            clean_name = re.split(r"\s[-|–—]\s", title)[0].strip()[:80] or dom
            dist = infer_district(f"{title} {snippet}", "", "")
            pm = re.search(r"(?:\+?966|00966|0)?(?:5\d{8}|1[1-7]\d{7}|9200\d{5}|800\d{7})", snippet)
            extracted_phone = clean_saudi_phone(pm.group(0)) if pm else ""
            found.append({
                "class": "B",
                "name": clean_name,
                "category": "search_discovery",
                "phones": extracted_phone,
                "phone_types": classify_phone(extracted_phone) if extracted_phone else "",
                "emails": "",
                "websites": f"https://{dom}",
                "district": dist,
                "address": "جدة",
                "lat": "",
                "lng": "",
                "confidence": "0.60",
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

    if not custom_query.strip():
        save_search_history(history)
    return found


def load_curated_seed_file():
    """
    Loads optional manual/curated Saudi tech ecosystem CSV exported from:
    Fintech Saudi, Flat6Labs Jeddah, Wadi Jeddah, KAUST TAQADAM, Blossom, CST, Saudi Open Data.
    Place file at collector/ecosystem_seed.csv with columns matching companies.csv (minimum: name, websites).
    """
    seed_path = os.path.join(BASE_DIR, "ecosystem_seed.csv")
    if not os.path.exists(seed_path):
        return []
    rows = []
    with open(seed_path, "r", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            name = (r.get("name") or "").strip()
            if not name:
                continue
            rows.append({
                "class": (r.get("class") or "A").strip(),
                "name": name,
                "category": (r.get("category") or "saudi_ecosystem").strip(),
                "phones": clean_saudi_phone(r.get("phones") or ""),
                "phone_types": "",
                "emails": (r.get("emails") or "").strip().lower(),
                "websites": (r.get("websites") or "").strip(),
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
            website = b.get("website", {}).get("value", "").strip()
            results.append({
                "class": "A",
                "name": name,
                "category": "wikidata_tech",
                "phones": "",
                "phone_types": "",
                "emails": "",
                "websites": website,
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


def enrich_website(row: dict) -> dict:
    websites = [w.strip() for w in (row.get("websites") or "").split("|") if w.strip()]
    if not websites:
        return row
    target = websites[0]
    if "github.com" in target or "linkedin.com" in target or "instagram.com" in target or "facebook.com" in target:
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
            return row
    except Exception:
        pass  # no robots.txt or timeout -> proceed politely for homepage only

    try:
        req = urllib.request.Request(target, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=6) as resp:
            ct = resp.headers.get("Content-Type", "")
            if "text/html" not in ct.lower():
                return row
            html = resp.read(160_000).decode("utf-8", errors="ignore")
    except Exception:
        return row

    stacks = [name for name, rx in TECH_SIGNATURES if rx.search(html)]
    if stacks:
        row["detected_tech_stack"] = ", ".join(stacks[:6])

    cm = CAREERS_LINK_RE.search(html)
    if cm:
        href = cm.group(1).strip()
        row["careers_url"] = urllib.parse.urljoin(target, href)
        row["hiring_signal"] = "active"

    if SWE_KEYWORD_RE.search(html):
        row["has_developers"] = "yes"
        if row.get("low_confidence") == "1":
            row["low_confidence"] = "0"

    return row


def main():
    parser = argparse.ArgumentParser(description="Clean, enrich, and legally expand Jeddah tech companies CSV")
    parser.add_argument("--query", default="", help="Run a single custom search query via Tavily/Serper")
    parser.add_argument("--batch", type=int, default=8, help="Max new built-in search queries per run (default: 8)")
    parser.add_argument("--reset-search-cache", action="store_true", help="Clear saved search_history.json")
    args = parser.parse_args()

    if not os.path.exists(INPUT_CSV):
        print(f"Missing {INPUT_CSV}")
        return

    with open(INPUT_CSV, "r", encoding="utf-8-sig") as f:
        existing_rows = list(csv.DictReader(f))

    print(f"Loaded {len(existing_rows)} existing rows from companies.csv")

    cleaned = []
    foreign_removed = 0
    districts_filled = 0

    seen_domains = set()
    seen_phones = set()
    seen_names = set()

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
        if n and n in seen_names:
            return True
        return False

    for r in existing_rows:
        # 1. Clean Saudi phones
        raw_phones = [p.strip() for p in (r.get("phones") or "").split("|") if p.strip()]
        valid_phones = []
        for p in raw_phones:
            cp = clean_saudi_phone(p)
            if cp:
                if cp not in valid_phones:
                    valid_phones.append(cp)
            else:
                foreign_removed += 1
        r["phones"] = " | ".join(valid_phones)
        r["phone_types"] = " | ".join(sorted({classify_phone(p) for p in valid_phones})) if valid_phones else ""

        # 2. Auto-tag Jeddah district
        dist = (r.get("district") or "").strip()
        if not dist:
            dist = infer_district(r.get("address") or "", r.get("lat") or "", r.get("lng") or "")
            if dist:
                districts_filled += 1
        r["district"] = dist
        r.setdefault("has_developers", "unknown")
        r.setdefault("careers_url", "")
        r.setdefault("detected_tech_stack", "")
        r.setdefault("hiring_signal", "unknown")

        cleaned.append(r)
        register_seen(r)

    print(f"Cleaned existing rows: {districts_filled} districts auto-tagged, {foreign_removed} non-Saudi phones removed")

    # Fetch legal open data sources
    new_candidates = []
    gh = fetch_github_jeddah_orgs()
    print(f"[GitHub] Fetched {len(gh)} Jeddah tech orgs")
    new_candidates.extend(gh)

    osm = fetch_osm_jeddah_tech()
    print(f"[OSM Overpass] Fetched {len(osm)} Jeddah tech offices")
    new_candidates.extend(osm)

    wd = fetch_wikidata_jeddah_tech()
    print(f"[Wikidata] Fetched {len(wd)} Jeddah IT companies")
    new_candidates.extend(wd)

    seed = load_curated_seed_file()
    if seed:
        print(f"[Ecosystem Seed] Loaded {len(seed)} curated companies from collector/ecosystem_seed.csv")
        new_candidates.extend(seed)

    search_hits = fetch_search_api_discovery(
        custom_query=args.query,
        batch_size=args.batch,
        reset_cache=args.reset_search_cache,
    )
    if search_hits:
        print(f"[Search API] Fetched {len(search_hits)} Jeddah candidates")
        new_candidates.extend(search_hits)

    added = 0
    for cand in new_candidates:
        if not is_duplicate(cand):
            cleaned.append(cand)
            register_seen(cand)
            added += 1

    print(f"Added {added} net-new unique companies (total: {len(cleaned)})")

    # Polite concurrent website enrichment (careers + tech stack + has_developers)
    print("Running polite robots.txt-checked website enrichment...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        enriched = list(ex.map(enrich_website, cleaned))

    dev_yes = sum(1 for r in enriched if r.get("has_developers") == "yes")
    careers_found = sum(1 for r in enriched if r.get("careers_url"))
    stacks_found = sum(1 for r in enriched if r.get("detected_tech_stack"))
    total_districts = sum(1 for r in enriched if r.get("district"))

    fieldnames = [
        "class", "name", "category", "phones", "phone_types", "emails", "websites",
        "district", "address", "lat", "lng", "confidence", "low_confidence",
        "filter_reason", "has_developers", "careers_url", "detected_tech_stack",
        "hiring_signal", "source_type", "source_url", "source_id", "fetched_at",
    ]

    with open(OUTPUT_CSV, "w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(enriched)

    print(
        f"DONE! Wrote {len(enriched)} companies to {OUTPUT_CSV}\n"
        f"  - Districts tagged: {total_districts}/{len(enriched)}\n"
        f"  - has_developers=yes: {dev_yes}\n"
        f"  - careers_url found: {careers_found}\n"
        f"  - tech_stack detected: {stacks_found}"
    )


if __name__ == "__main__":
    main()
