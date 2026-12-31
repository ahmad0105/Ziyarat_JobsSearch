#!/usr/bin/env python3
"""
Ziyarat — Smart D1 Data Cleaning, Multi-Source Enrichment & 4-Gate Filtering Pipeline
- Syncs directly from a live D1 SQL export (e.g. backup-YYYYMMDD.sql)
- Preserves 100% of user activity (calls, visits, messages, interviews, cv_views),
  class_override=1 decisions, and edited_fields.
- Cross-matches local 35MB Overture Maps GeoJSON (0 credits) for verified Jeddah coords/districts/phones
  + mines high-confidence Jeddah digital/software agencies with corporate websites.
- Uses Serper / Tavily free search credits wisely (cached permanently in collector/raw_cache.json)
  to enrich missing websites/contacts and discover active ATS/tech/agency employers in Jeddah.
- Enforces the 4 Quality Gates (Jeddah Geo, Noise Exclusion, Actionability, Smart Dedup & A/B Tiering)
  and outputs an idempotent SQL sync file for remote D1 + updated collector/companies.csv.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import datetime as dt
import html as html_lib
import json
import os
import re
import sqlite3
import ssl
import urllib.parse
import urllib.request
import urllib.robotparser
import uuid
from collections import Counter, defaultdict

# Reuse constants & helpers from enrich_and_expand
import enrich_and_expand as base

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
GEOJSON_PATH = os.path.join(BASE_DIR, "jeddah_places.geojson")
SYNC_SQL_PATH = os.path.join(BASE_DIR, "d1_sync_batch.sql")

NOW_ISO = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

# Strict asset exclusion so careers_url / contact_url never match .css/.js/.pdf/cdn assets
BAD_ASSET_URL_RE = re.compile(
    r"\.(?:css|js|mjs|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|pdf|zip|xml)(?:[?#]|$)|"
    r"cloudfront\.net/|/wp-content/|/wp-includes/|/assets/|bootstrap\.min",
    re.I,
)

SHARED_OR_NON_CORP_DOMAINS = {
    "linkedin.com", "facebook.com", "instagram.com", "twitter.com", "x.com",
    "youtube.com", "tiktok.com", "snapchat.com", "google.com", "maps.google.com",
    "goo.gl", "maps.app.goo.gl", "github.com", "gitlab.com", "bitbucket.org",
    "linktr.ee", "linkfly.to", "taplink.cc", "bio.link", "beacons.ai",
    "wa.me", "api.whatsapp.com", "whatsapp.com", "t.me",
    "behance.net", "dribbble.com", "medium.com", "blogspot.com", "wordpress.com",
    "site123.me", "wixsite.com", "business.site", "carrd.co",
    "noon.com", "amazon.sa", "salla.sa", "zid.store", "oyorooms.com", "odoo.com",
}

ATS_HOST_PATTERNS = [
    ("Workable", re.compile(r"https?://apply\.workable\.com/([a-zA-Z0-9_-]+)", re.I)),
    ("Workable", re.compile(r"https?://jobs\.workable\.com/view/[a-zA-Z0-9]+/[^\s\"'<>]*-at-([a-zA-Z0-9-]+)", re.I)),
    ("Greenhouse", re.compile(r"https?://(?:boards|job-boards(?:\.eu)?)\.greenhouse\.io/([a-zA-Z0-9_-]+)", re.I)),
    ("Lever", re.compile(r"https?://jobs\.lever\.co/([a-zA-Z0-9_-]+)", re.I)),
    ("Elevatus", re.compile(r"https?://([a-zA-Z0-9_-]+)\.elevatus\.io", re.I)),
    ("Talentera", re.compile(r"https?://([a-zA-Z0-9_-]+)\.talentera\.com", re.I)),
    ("Zoho Recruit", re.compile(r"https?://([a-zA-Z0-9_-]+)\.zohorecruit\.[a-z.]+", re.I)),
    ("BambooHR", re.compile(r"https?://([a-zA-Z0-9_-]+)\.bamboohr\.com", re.I)),
    ("SmartRecruiters", re.compile(r"https?://careers\.smartrecruiters\.com/([a-zA-Z0-9_-]+)", re.I)),
]

ATS_GENERIC_SLUGS = {
    "www", "demo", "app", "api", "mail", "blog", "help", "support", "docs",
    "jobs", "careers", "career", "apply", "view", "search", "boards", "job-boards",
    "recruit", "candidate", "portal", "saudi-arabia", "jeddah", "jobsforhumanity",
    "eram-talent", "menaconsultant", "talentdimensionsconsulting", "black-grey",
}

DIRECTORY_AND_NOISE_DOMAINS = set(base.NOISE_DOMAINS) | {
    "techbehemoths.com", "behance.net", "maps.yango.com", "yango.com",
    "expertini.com", "saudidirectory.net", "gludo.org", "absher.sa",
    "sabq.org", "okaz.com.sa", "maaal.com", "emarefa.net", "search.emarefa.net",
    "shogol.sa", "has.sa", "dxbhero.com", "metaintro.com", "elden.sa",
    "one.elden.sa", "impact46.sa", "svc.com.sa", "privatecapitalforum.com.sa",
    "jeddah.gov.sa", "uj.edu.sa", "dah.edu.sa", "fcit-ye.com",
    "sortlist.com", "themanifest.com", "designrush.com", "semrush.com",
    "bark.com", "upwork.com", "fiverr.com", "mostaql.com", "khamsat.com",
    "baims.com", "maroof.sa", "daleeli.com", "eyeofriyadh.com",
    "arabnews.com", "argaam.com", "zawya.com", "wamda.com", "magnitt.com",
    "wuzzuf.net", "forasna.com", "gulftalent.com", "akhtaboot.com",
    "jooble.org", "talent.com", "glassdoor.co.uk", "indeed.sa",
    "nobleprog-ksa.com", "nobleprog.com", "glomacs.sa", "glomacs.com",
    "office-hub.com", "jeddhacityblog.com", "oyorooms.com", "noon.com",
    "saudisigns.com", "midea.com", "mbt.midea.com", "kjee.sa", "aviation-horizons.com",
    "ary.fastnet.net.sa",
}

NON_HIRING_CATEGORIES = {
    "campus_building", "college_university", "government_office",
    "auto_parts_store", "b2b_surgical_appliances_and_supplies",
    "b2b_water_treatment_service", "machine_shop", "computer_coaching",
    "real_estate_service",
}

RETAIL_REPAIR_CATEGORIES = {
    "computer_store", "electronics_store", "it_service_and_computer_repair",
}

HARD_NOISE_NAME_RE = re.compile(
    r"كلية الحاسبات|faculty of computing|international school|مدرسة |أكاديمية |coding academy|"
    r"هيئة الاتصالات|مكاتب التسجيل والتفعيل|ابو سفيان لتركيب|مثبتات السرعة|شاشات السيارات|"
    r"medical equipment|surgical|water engineering|water tech|erp villa|"
    r"Al Khaleej Training|برنامج جدة التاريخية|جامعة جدة|university of jeddah|"
    r"صيانة جوال|كاميرات مراقبة|أحبار|تعبئة احبار|قرطاسية|مطبعة|لوحات اعلانية|خطاط|"
    r"فندق |hotel |elevator|escalator|مصاعد|aviation|طيران خاص|training courses|training in jeddah|"
    r"دورات تدريبية|ملف عضو هيئة التدريس|أسبوع جدة للتقنية",
    re.I,
)

OUT_OF_JEDDAH_ONLY_RE = re.compile(
    r"(?:شركة [^\n]{0,30} في الرياض|تخدم جدة|company in riyadh|based in dubai|cairo, egypt)",
    re.I,
)

GENERIC_PAGE_TITLE_RE = re.compile(
    r"^(?:تواصل معنا|اتصل بنا|من نحن|الرئيسية|وظائف|التوظيف|contact(?:\s+us)?|about(?:\s+us)?|"
    r"home|careers?|career portal|demo portal|application|www|jobs?|search|maps|jeddah|جدة|en|ar|"
    r"whatsapp\.com|software house|website development|arabic \(saudi arabia\))$|"
    r"job details|job application|candidates in|archives|معايير لاختيار|أفضل شركة|احسن شركة|"
    r"شركة تطوير تطبيقات الجوال|وكالة تطوير مواقع|web design agency for jeddah|"
    r"creative agency in jeddah|ui/ux design agency in|digital transformation strategy|"
    r"التعافي من كوارث|مكاتب استشارات|king's road tower led media|"
    r"شركة برمجة تطبيقات|شركة برمجيات سعودية|تطوير تطبيقات الجوال في|تصميم متاجر إلكترونية في|"
    r"شركة تسويق إلكتروني في|وكالة تسويق رقمي في|نظام erp متكامل|موقع شاليهات|تواصل مع ",
    re.I,
)

# High-yield, surgical Jeddah discovery queries (Serper gl=sa)
HIGH_SIGNAL_DISCOVERY_QUERIES = [
    # 1. Direct ATS & Saudi Enterprise Career Portals in Jeddah
    'site:apply.workable.com "Jeddah" ("Software" OR "Developer" OR "Engineer" OR "Frontend" OR "Backend")',
    'site:bamboohr.com "Jeddah" ("Software" OR "Developer" OR "Engineer" OR "IT")',
    'site:careers.smartrecruiters.com "Jeddah" ("Software" OR "Developer" OR "Engineer")',
    'site:jobs.lever.co "Jeddah" ("Software" OR "Developer" OR "Engineer")',
    'site:elevatus.io "جدة" ("مهندس" OR "مطور" OR "برمجيات" OR "تقنية")',
    'site:talentera.com "Jeddah" ("Software" OR "Developer" OR "Applications" OR "Digital")',
    'inurl:careers "Jeddah" ("Software Engineer" OR "Full Stack" OR "Flutter" OR "Frontend") site:.sa',
    # 2. Jeddah Software Houses, SaaS, ERP/Odoo, Salla/Zid Tech Partners
    '"شركة برمجة" OR "شركة برمجيات" "جدة" "+966" site:.sa',
    '"تطوير تطبيقات" "جدة" ("الروضة" OR "السلامة" OR "الشاطئ" OR "الحمراء" OR "طريق الملك") site:.sa',
    '"Odoo" ("Partner" OR "شريك") ("Jeddah" OR "جدة") site:.sa',
    '"نظام ERP" OR "الحلول السحابية" "جدة" "تواصل معنا" site:.sa',
    '"تطوير متاجر" ("سلة" OR "زد" OR "شوبيفاي") "جدة" site:.sa',
    '"software house" OR "software development company" "Jeddah" "+966"',
    # 3. Digital, Web, E-Commerce & UI/UX Agencies in Jeddah (high demand for devs)
    '"وكالة رقمية" OR "وكالة تسويق رقمي" "تطوير مواقع" "جدة" site:.sa',
    '"تصميم وتطوير المواقع" "جدة" "+966" site:.sa',
    '"digital agency" "Jeddah" ("web development" OR "app development" OR "UI/UX") site:.sa',
    '"web development" "Jeddah" ("Al Rawdah" OR "Al Salamah" OR "Al Shati" OR "Al Hamra" OR "King Road")',
    # 4. FinTech, Logistics Tech & HealthTech in Jeddah
    '("تقنية مالية" OR "Fintech" OR "Logistics tech" OR "Healthtech") ("جدة" OR "Jeddah") site:.sa',
    '"4030" ("برمجيات" OR "تطوير التطبيقات" OR "الحلول الرقمية") "جدة"',
    '"hr@" ("جدة" OR "Jeddah") ("برمجيات" OR "software" OR "digital") site:.sa',
]

KNOWN_BRAND_FIXES = {
    "masartech.sa": ("مسار تك (Masar Tech)", "https://masartech.sa"),
    "sans.com.sa": ("خدمات الملاحة الجوية السعودية (SANS)", "https://www.sans.com.sa"),
    "bupa.com.sa": ("بوبا العربية (Bupa Arabia)", "https://www.bupa.com.sa"),
    "careers.bupa.com.sa": ("بوبا العربية (Bupa Arabia)", "https://www.bupa.com.sa"),
    "hha.com.sa": ("شركة حاجي حسين علي رضا وشركاه المحدودة (HHA)", "https://www.hha.com.sa"),
    "careers.hha.com.sa": ("شركة حاجي حسين علي رضا وشركاه المحدودة (HHA)", "https://www.hha.com.sa"),
    "modernmills.com.sa": ("شركة المطاحن الحديثة (Modern Mills)", "https://modernmills.com.sa"),
    "careers.modernmills.com.sa": ("شركة المطاحن الحديثة (Modern Mills)", "https://modernmills.com.sa"),
    "fresme.com": ("Fresme Digital Agency", "https://www.fresme.com"),
    "virtuenetz.com": ("VirtueNetz", "https://www.virtuenetz.com"),
    "bilytica.com": ("Bilytica", "https://www.bilytica.com"),
    "coreconcept.sa": ("Core Concept (المفهوم الأساسي)", "https://coreconcept.sa"),
    "en.coreconcept.sa": ("Core Concept (المفهوم الأساسي)", "https://coreconcept.sa"),
    "itc.com.sa": ("الاتصالات المتكاملة (Salam / ITC)", "https://itc.com.sa"),
    "ps.sa": ("حلول الشبكات والأنظمة (PS.sa)", "https://www.ps.sa"),
    "nsn.sa": ("NSN Digital", "https://nsn.sa"),
    "ay.sa": ("AY Digital Agency", "https://www.ay.sa"),
    "oai.sa": ("OAI Solutions", "https://oai.sa"),
    "safit.sa": ("صافيت لتقنية المعلومات (Safit)", "https://safit.sa"),
    "wameedagency.sa": ("وكالة وميض الرقمية (Wameed)", "https://wameedagency.sa"),
    "semicolon.sa": ("سيمي كولن للبرمجيات (Semicolon)", "https://semicolon.sa"),
    "globaldirections.sa": ("الاتجاهات العالمية للتقنية (Global Directions)", "https://globaldirections.sa"),
    "zoomtech.sa": ("زووم تك (ZoomTech)", "https://zoomtech.sa"),
    "almasader.sa": ("المصادر لتقنية المعلومات (Almasader)", "https://almasader.sa"),
    "smartbase.sa": ("سمارت بيس (SmartBase Odoo)", "https://smartbase.sa"),
    "alsdarh.sa": ("الصدارة الرقمية (Alsdarh)", "https://alsdarh.sa"),
    "azeidkgroup.com": ("مجموعة أزيدك التقنية (Azeidk)", "https://azeidkgroup.com"),
    "ejjadh.sa": ("إجادة للحلول الرقمية (Ejjadh)", "https://ejjadh.sa"),
    "safha.sa": ("وكالة صفحة الرقمية (Safha)", "https://safha.sa"),
    "alzaman.net": ("الزمن لتقنية المعلومات (Alzaman)", "https://alzaman.net"),
    "csit.sa": ("CSIT لتقنية المعلومات", "https://csit.sa"),
    "nsq4.sa": ("نسق التقنية (NSQ4)", "https://nsq4.sa"),
    "techus.sa": ("تيك أس للبرمجيات (TechUs / FastBill)", "https://techus.sa"),
    "propos.com.sa": ("بروبوز للأنظمة والبرمجيات (ProPOS)", "https://propos.com.sa"),
    "alnafitha.com": ("النافذة الدولية لتقنية المعلومات (Alnafitha IT)", "https://alnafitha.com"),
}

KNOWN_ATS_SLUG_TO_COMPANY = {
    "salla": ("سلة (Salla - Makkah/Jeddah Tech)", "https://salla.com"),
    "lucidya": ("لوسيديا (Lucidya)", "https://lucidya.com"),
    "jeeny": ("جيني (Jeeny)", "https://jeeny.me"),
    "tajhr": ("تاج للموارد البشرية (Taj HR)", "https://tajhr.com"),
    "lucidmotors": ("لوسيد موتورز (Lucid Motors)", "https://lucidmotors.com"),
    "sohoby": ("سهوبي (Sohoby)", "https://sohoby.com"),
    "resal": ("رسالة (Resal)", "https://resal.me"),
    "raqmiyat": ("رقميات (Raqmiyat)", "https://raqmiyat.com"),
    "coorb": ("كورب (CoorB)", "https://coorb.com"),
    "proven-sa": ("بروفن العربية (Proven Arabia)", "https://provenarabia.com"),
    "masdar": ("مصدر (Masdar)", ""),
    "horizontal": ("Horizontal Digital", "https://www.horizontaldigital.com"),
    "deliveryhero": ("Delivery Hero (HungerStation / Talabat Tech)", "https://www.deliveryhero.com"),
    "soum": ("سوم (SOUM)", "https://soum.sa"),
    "jasarapmc": ("جسارة لإدارة المشاريع (JASARA)", "https://jasara.com.sa"),
    "alnaghigroupdemo": ("مجموعة محمد يوسف ناغي (Al Naghi Group)", "https://mynaghi.com"),
    "emiratesnbd": ("بنك الإمارات دبي الوطني (Emirates NBD KSA)", "https://www.emiratesnbd.com.sa"),
}


def is_valid_saudi_phone(raw: str) -> str:
    return base.clean_saudi_phone(raw)


def is_shared_or_noise_domain(dom: str) -> bool:
    if not dom:
        return True
    d = dom.lower().removeprefix("www.")
    if d.endswith(base.NOISE_DOMAIN_SUFFIXES) or re.search(r"\.(?:edu|gov|ac)\.[a-z]{2,3}$", d):
        return True
    if d in SHARED_OR_NON_CORP_DOMAINS or d in DIRECTORY_AND_NOISE_DOMAINS:
        return True
    for bad in SHARED_OR_NON_CORP_DOMAINS | DIRECTORY_AND_NOISE_DOMAINS:
        if d == bad or d.endswith("." + bad):
            return True
    for _, rx in ATS_HOST_PATTERNS:
        if rx.match("https://" + d + "/test"):
            return True
    if any(ats in d for ats in ("workable.com", "greenhouse.io", "lever.co", "elevatus.io", "talentera.com", "zohorecruit.", "bamboohr.com", "smartrecruiters.com", "oraclecloud.com", "successfactors.com")):
        return True
    return False


def root_registrable_domain(url_or_dom: str) -> str:
    dom = base.extract_domain(url_or_dom)
    if not dom:
        return ""
    for prefix in ("careers.", "jobs.", "career.", "apply.", "en.", "ar.", "portal.", "hr."):
        if dom.startswith(prefix) and dom.count(".") >= 2:
            dom = dom[len(prefix):]
    return dom


def clean_careers_url(url: str) -> str:
    u = (url or "").strip()
    if not u or not u.startswith(("http://", "https://")):
        return ""
    if BAD_ASSET_URL_RE.search(u):
        return ""
    return u


def parse_ats_hit(url: str, title: str) -> tuple[str, str, str, str]:
    """Returns (ats_name, slug, clean_company_name, corporate_website) if URL is an ATS portal."""
    for ats_name, rx in ATS_HOST_PATTERNS:
        m = rx.search(url)
        if m:
            slug = m.group(1).strip().lower()
            if slug in ATS_GENERIC_SLUGS or len(slug) < 2:
                return ats_name, "", "", ""
            if slug in KNOWN_ATS_SLUG_TO_COMPANY:
                cname, cweb = KNOWN_ATS_SLUG_TO_COMPANY[slug]
                return ats_name, slug, cname, cweb
            # Extract clean name from title ONLY if it matches the slug (never pick a job title!)
            cname = slug.replace("-", " ").replace("_", " ").title()
            slug_compact = re.sub(r"[^a-z0-9]", "", slug)
            t_clean = re.sub(r"^(?:Jobs at|Apply on Jobs at|Carrières chez|Current Openings -?)\s*", "", title or "", flags=re.I)
            t_parts = [p.strip() for p in re.split(r"\s[-|–—]\s", t_clean) if p.strip()]
            for part in reversed(t_parts):
                part_compact = re.sub(r"[^a-z0-9]", "", part.lower())
                if slug_compact[:4] and slug_compact[:4] in part_compact and 2 <= len(part) <= 40:
                    if not any(k in part.lower() for k in ("workable", "greenhouse", "zoho", "elevatus", "talentera", "careers", "jobs", "developer", "engineer", "executive")):
                        cname = part
                        break
            return ats_name, slug, cname, ""
    return "", "", "", ""


def build_specialty(row: dict) -> str:
    """Produces a clear, organized Arabic specialty string for every company."""
    cat = (row.get("category") or "").strip().lower()
    name = f"{row.get('name_display') or ''} {row.get('name') or ''}".lower()
    stacks = [s.strip() for s in (row.get("detected_tech_stack") or "").split(",") if s.strip() and s.strip() != "Cloudflare"]

    label = ""
    if "odoo" in name or "Odoo" in stacks or "erp" in name:
        label = "أنظمة ERP وحلول أعمال"
    elif "fintech" in cat or "fintech" in name or "مالية" in name or "مدفوعات" in name:
        label = "تقنية مالية (FinTech)"
    elif "cyber" in name or "سيبراني" in name or "أمن معلومات" in name or "security" in name:
        label = "أمن سيبراني وحلول تقنية"
    elif any(k in name for k in ("سلة", "زد", "متاجر", "shopify", "e-commerce", "التجارة الإلكترونية")):
        label = "تطوير متاجر وتجارة إلكترونية"
    elif cat in ("marketing_agency", "internet_marketing_service", "advertising_agency", "b2b_advertising_and_marketing_service") or any(k in name for k in ("وكالة", "agency", "تسويق رقمي", "digital marketing", "creative", "إبداعية", "ميديا")):
        label = "وكالة رقمية وتطوير مواقع"
    elif cat == "web_designer" or any(k in name for k in ("تصميم مواقع", "تطوير مواقع", "web design", "ui/ux", "واجهات")):
        label = "تصميم وتطوير مواقع وتطبيقات"
    elif cat in ("software_development", "github_tech_org", "github_user_company") or any(k in name for k in ("برمج", "software", "تطبيقات", "apps", "saas")):
        label = "تطوير برمجيات وتطبيقات"
    elif cat == "enterprise_it":
        label = "إدارة تقنية المعلومات والتحول الرقمي"
    elif cat == "tech_startup":
        label = "شركة تقنية ناشئة (Startup)"
    elif cat == "tech_hub":
        label = "حاضنة ومجمع أعمال تقني"
    elif cat in ("telecommunications_company", "osm_telecommunication", "internet_service_provider", "web_hosting_service"):
        label = "اتصالات واستضافة سحابية"
    elif cat in ("technical_service", "b2b_science_and_technology_service", "professional_service", "corporate_or_business_office"):
        label = "استشارات وحلول تقنية"
    else:
        label = "تقنية معلومات وحلول رقمية"

    if stacks:
        return f"{label} · {', '.join(stacks[:3])}"
    return label


def extract_opening_hours_from_json_ld(html: str) -> str:
    for raw in base.JSON_LD_RE.findall(html)[:6]:
        try:
            data = json.loads(raw.strip())
        except Exception:
            continue
        stack = data if isinstance(data, list) else [data]
        while stack:
            node = stack.pop(0)
            if isinstance(node, list):
                stack.extend(node)
                continue
            if not isinstance(node, dict):
                continue
            oh = node.get("openingHours")
            if isinstance(oh, str) and 4 <= len(oh.strip()) <= 80:
                return oh.strip()
            if isinstance(oh, list) and oh and all(isinstance(x, str) for x in oh):
                joined = " | ".join(x.strip() for x in oh[:3] if x.strip())
                if joined:
                    return joined[:100]
            spec = node.get("openingHoursSpecification")
            if isinstance(spec, dict):
                spec = [spec]
            if isinstance(spec, list) and spec:
                first = spec[0]
                if isinstance(first, dict) and first.get("opens") and first.get("closes"):
                    return f"{first['opens']} - {first['closes']}"
            for v in node.values():
                if isinstance(v, (dict, list)):
                    stack.append(v)
    return ""


def polite_enrich_site(row: dict) -> dict:
    """Fetches Home + /contact + /careers politely (respecting robots.txt) with strict URL cleaning."""
    web = (row.get("website") or row.get("websites") or "").split("|")[0].strip()
    if not web:
        return row
    dom = base.extract_domain(web)
    if not dom or is_shared_or_noise_domain(dom):
        return row
    if not web.startswith(("http://", "https://")):
        web = "https://" + web
    parsed = urllib.parse.urlparse(web)
    if not parsed.hostname:
        return row
    origin = f"{parsed.scheme}://{parsed.hostname}"

    # Respect robots.txt
    rp = urllib.robotparser.RobotFileParser()
    try:
        req = urllib.request.Request(origin + "/robots.txt", headers={"User-Agent": base.USER_AGENT})
        with urllib.request.urlopen(req, timeout=4) as r:
            rp.parse(r.read(60_000).decode("utf-8", errors="ignore").splitlines())
        if not rp.can_fetch(base.USER_AGENT, web):
            return row
    except Exception:
        pass

    try:
        req = urllib.request.Request(web, headers={"User-Agent": base.USER_AGENT})
        with urllib.request.urlopen(req, timeout=6) as resp:
            ctype = (resp.headers.get("Content-Type") or "").lower()
            if "text/html" not in ctype:
                return row
            html = resp.read(170_000).decode("utf-8", errors="ignore")
    except Exception:
        return row

    # Brand title improvement if current name is generic/short/SEO
    cur_name = (row.get("name_display") or row.get("name") or "").strip()
    rdom = root_registrable_domain(dom)
    if dom in KNOWN_BRAND_FIXES:
        cur_name = KNOWN_BRAND_FIXES[dom][0]
    elif rdom in KNOWN_BRAND_FIXES:
        cur_name = KNOWN_BRAND_FIXES[rdom][0]
    elif not cur_name or len(cur_name) <= 3 or GENERIC_PAGE_TITLE_RE.search(cur_name) or base.SEO_TITLE_RE.search(cur_name):
        og = base.OG_SITE_NAME_RE.search(html)
        if og:
            cand = html_lib.unescape(og.group(1)).strip()
            if 2 <= len(cand) <= 48 and not GENERIC_PAGE_TITLE_RE.search(cand) and not base.SEO_TITLE_RE.search(cand):
                cur_name = cand
        if not cur_name or GENERIC_PAGE_TITLE_RE.search(cur_name):
            tm = re.search(r"<title[^>]*>(.*?)</title>", html, re.I | re.S)
            if tm:
                raw_t = html_lib.unescape(re.sub(r"\s+", " ", tm.group(1))).strip()
                parts = [p.strip() for p in re.split(r"\s[-|–—:]\s", raw_t) if p.strip()]
                for p in parts:
                    if 2 <= len(p) <= 45 and not GENERIC_PAGE_TITLE_RE.search(p) and not base.SEO_TITLE_RE.search(p):
                        cur_name = p
                        break
    if cur_name:
        row["name"] = cur_name
        row["name_display"] = cur_name

    # Tech stack
    stacks = [name for name, rx in base.TECH_SIGNATURES if rx.search(html)]
    if stacks:
        existing_st = [s.strip() for s in (row.get("detected_tech_stack") or "").split(",") if s.strip()]
        merged_st = list(dict.fromkeys(existing_st + stacks))[:6]
        row["detected_tech_stack"] = ", ".join(merged_st)

    # Opening hours from JSON-LD
    if not row.get("work_hours"):
        oh = extract_opening_hours_from_json_ld(html)
        if oh:
            row["work_hours"] = oh

    # Clean careers link (only from <a href="...">, never <link rel="stylesheet">)
    for m in re.finditer(r'<a\b[^>]+href=["\']([^"\']+)["\']', html, re.I):
        href = m.group(1).strip()
        if re.search(r"(?:career|jobs|join-us|hiring|وظائف|التوظيف)", href, re.I):
            full_c = clean_careers_url(urllib.parse.urljoin(web, href))
            if full_c and not row.get("careers_url"):
                row["careers_url"] = full_c
                row["hiring_signal"] = "active"
                break

    if base.SWE_KEYWORD_RE.search(html):
        row["has_developers"] = "yes"

    # Extract phones/emails/JSON-LD/Maps coords/ATS/WhatsApp/LinkedIn
    base.extract_contacts_from_html(html, row)
    row["careers_url"] = clean_careers_url(row.get("careers_url") or "")

    # Track whether explicit Jeddah evidence appears on the website
    if re.search(r"جدة|جده|jeddah|\+966\s*12|012\s*\d{3}|4030\d{6}", html, re.I):
        row["_web_mentions_jeddah"] = True

    # Sitemap + Contact page if still missing contacts or coords
    sitemap_contact = ""
    if not row.get("careers_url") or not row.get("phones") or not (row.get("lat") and row.get("lng")):
        sitemap_contact = base.fetch_sitemap_discover(origin, row)
        row["careers_url"] = clean_careers_url(row.get("careers_url") or "")

    need_more = not row.get("phones") or not row.get("emails") or not (row.get("lat") and row.get("lng"))
    if need_more:
        contact_url = ""
        for m in re.finditer(r'<a\b[^>]+href=["\']([^"\']+)["\']', html, re.I):
            href = m.group(1).strip()
            if re.search(r"(?:contact|اتصل|تواصل)", href, re.I):
                cand_u = urllib.parse.urljoin(web, href)
                if not BAD_ASSET_URL_RE.search(cand_u):
                    contact_url = cand_u
                    break
        if not contact_url:
            contact_url = sitemap_contact
        if contact_url and root_registrable_domain(contact_url) == rdom:
            try:
                req2 = urllib.request.Request(contact_url, headers={"User-Agent": base.USER_AGENT})
                with urllib.request.urlopen(req2, timeout=5) as resp2:
                    if "text/html" in (resp2.headers.get("Content-Type") or "").lower():
                        c_html = resp2.read(150_000).decode("utf-8", errors="ignore")
                        base.extract_contacts_from_html(c_html, row)
                        if not row.get("work_hours"):
                            oh2 = extract_opening_hours_from_json_ld(c_html)
                            if oh2:
                                row["work_hours"] = oh2
                        if re.search(r"جدة|جده|jeddah|\+966\s*12|012\s*\d{3}|4030\d{6}", c_html, re.I):
                            row["_web_mentions_jeddah"] = True
                        row["careers_url"] = clean_careers_url(row.get("careers_url") or "")
            except Exception:
                pass

    if not row.get("floor_suite") and row.get("address"):
        row["floor_suite"] = base.extract_floor_suite(row.get("address") or "")
    if not row.get("hub_building"):
        row["hub_building"] = base.infer_hub_building(row.get("address") or "", str(row.get("lat") or ""), str(row.get("lng") or ""))
    if not row.get("district"):
        row["district"] = base.infer_district(row.get("address") or "", str(row.get("lat") or ""), str(row.get("lng") or ""))

    return row


def load_overture_index_and_agencies() -> tuple[dict, dict, dict, list[dict]]:
    """
    Streams collector/jeddah_places.geojson (0 API credits!) to build:
      - by_domain: corporate domain -> Overture place info
      - by_phone: +966 phone -> Overture place info
      - by_name: normalized distinctive name -> Overture place info
      - agency_candidates: high-confidence Jeddah digital/web/software agencies with corporate websites
    """
    by_domain: dict[str, dict] = {}
    by_phone: dict[str, dict] = {}
    by_name: dict[str, dict] = {}
    agency_candidates: list[dict] = []

    if not os.path.exists(GEOJSON_PATH):
        return by_domain, by_phone, by_name, agency_candidates

    agency_cats = {
        "software_development",
        "information_technology_company",
        "web_designer",
        "web_hosting_service",
        "internet_marketing_service",
        "marketing_agency",
        "advertising_agency",
        "b2b_advertising_and_marketing_service",
        "b2b_science_and_technology_service",
    }
    agency_exclude_re = re.compile(
        r"مطبعة|طباعة|خطاط|لوحات|اعلانات طرق|هدايا|دعاية واعلان.*طباعة|تنظيم حفلات|معارض|"
        r"printing|press|signage|billboard|neon|gift|promotional items|event",
        re.I,
    )
    generic_names = {
        "شركه", "مؤسسه", "جده", "السعوديه", "تقنيه المعلومات", "تسويق", "مكتب", "فرع",
    }

    with open(GEOJSON_PATH, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip().rstrip(",")
            if not line.startswith('{"id":'):
                continue
            try:
                feat = json.loads(line)
            except Exception:
                continue
            coords = (feat.get("geometry") or {}).get("coordinates") or []
            if len(coords) < 2:
                continue
            lng, lat = float(coords[0]), float(coords[1])
            if not (21.28 <= lat <= 21.86 and 39.03 <= lng <= 39.41):
                continue
            props = feat.get("properties") or {}
            conf = float(props.get("confidence") or 0.0)
            if conf < 0.55:
                continue
            name = ((props.get("names") or {}).get("primary") or "").strip()
            if not name or HARD_NOISE_NAME_RE.search(name):
                continue

            tax = props.get("taxonomy") or {}
            cat = (tax.get("primary") or (props.get("categories") or {}).get("primary") or "").strip()

            websites = [w.strip() for w in (props.get("websites") or []) if isinstance(w, str) and w.strip()]
            corp_web = ""
            corp_dom = ""
            for w in websites:
                d = root_registrable_domain(w)
                if d and not is_shared_or_noise_domain(d):
                    corp_web = w if w.startswith("http") else f"https://{w}"
                    corp_dom = d
                    break

            phones = []
            for p in (props.get("phones") or []):
                cp = is_valid_saudi_phone(str(p))
                if cp and cp not in phones:
                    phones.append(cp)

            emails = []
            for e in (props.get("emails") or []):
                if isinstance(e, str) and "@" in e:
                    el = e.strip().lower()
                    if not any(bd in el for bd in base.BAD_EMAIL_DOMAINS):
                        emails.append(el)

            addrs = props.get("addresses") or []
            addr_str = ""
            if addrs and isinstance(addrs[0], dict):
                addr_str = (addrs[0].get("freeform") or "").strip()

            district = base.infer_district(addr_str, str(lat), str(lng))
            info = {
                "overture_id": feat.get("id"),
                "name": name,
                "category": cat,
                "lat": round(lat, 6),
                "lng": round(lng, 6),
                "district": district,
                "address": addr_str[:160],
                "website": corp_web,
                "domain": corp_dom,
                "phones": phones,
                "emails": emails,
                "confidence": round(conf, 3),
            }

            if corp_dom and (corp_dom not in by_domain or conf > by_domain[corp_dom]["confidence"]):
                by_domain[corp_dom] = info
            for ph in phones:
                if ph not in by_phone or conf > by_phone[ph]["confidence"]:
                    by_phone[ph] = info
            nn = base.normalize_text(name)
            if len(nn) >= 5 and nn not in generic_names:
                if nn not in by_name or conf > by_name[nn]["confidence"]:
                    by_name[nn] = info

            # High-confidence digital/software agencies with a real corporate website!
            if cat in agency_cats and corp_dom and conf >= 0.65 and not agency_exclude_re.search(name):
                cls = "A" if cat in ("software_development", "information_technology_company", "web_designer") else "B"
                agency_candidates.append({
                    "class": cls,
                    "name": name,
                    "name_display": name,
                    "category": cat,
                    "phones": " | ".join(phones),
                    "emails": " | ".join(emails),
                    "website": corp_web,
                    "websites": corp_web,
                    "domain": corp_dom,
                    "cr_number": "",
                    "district": district,
                    "hub_building": base.infer_hub_building(addr_str, str(lat), str(lng)),
                    "floor_suite": base.extract_floor_suite(addr_str),
                    "address": addr_str[:160] or "جدة",
                    "lat": f"{lat:.6f}",
                    "lng": f"{lng:.6f}",
                    "confidence": f"{conf:.2f}",
                    "low_confidence": "0",
                    "filter_reason": f"overture_verified_agency:{cat}",
                    "has_developers": "yes" if cat == "software_development" else "unknown",
                    "careers_url": "",
                    "ats_platform": "",
                    "detected_tech_stack": "",
                    "hiring_signal": "unknown",
                    "linkedin_url": "",
                    "whatsapp_url": "",
                    "has_mobile_app": "",
                    "engineering_proof": "",
                    "work_hours": "",
                    "source_type": "overture:Overture",
                    "source_url": "https://overturemaps.org",
                    "source_id": f"overture:{feat.get('id')}",
                    "fetched_at": NOW_ISO,
                })

    return by_domain, by_phone, by_name, agency_candidates


def serper_search_cached(query: str, raw_cache: dict, serper_key: str, hl: str = "ar") -> tuple[dict, bool]:
    """
    Runs a Google web search via Serper (gl=sa) with permanent caching in raw_cache.json.
    Returns (full_response_dict, spent_credit_bool).
    """
    cache_key = f"serper_v2:{query}"
    if cache_key in raw_cache and isinstance(raw_cache[cache_key], dict):
        return raw_cache[cache_key], False
    # Also reuse legacy list cache if available!
    if query in raw_cache and isinstance(raw_cache[query], list):
        return {"organic": [{"title": h[0], "link": h[1], "snippet": h[2]} for h in raw_cache[query]]}, False
    if not serper_key:
        return {}, False

    body = json.dumps({"q": query, "gl": "sa", "hl": hl, "num": 10}).encode("utf-8")
    req = urllib.request.Request(
        "https://google.serper.dev/search",
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-API-KEY": serper_key,
            "User-Agent": base.USER_AGENT,
        },
    )
    ctx = ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=15, context=ctx) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="ignore"))
    # Keep compact fields to avoid bloating raw_cache.json
    compact = {
        "knowledgeGraph": data.get("knowledgeGraph") or {},
        "places": (data.get("places") or [])[:3],
        "organic": [
            {
                "title": r.get("title") or "",
                "link": r.get("link") or "",
                "snippet": r.get("snippet") or "",
            }
            for r in (data.get("organic") or [])[:10]
        ],
    }
    raw_cache[cache_key] = compact
    base.bump_usage("serper", 1)
    return compact, True


def core_brand_tokens(name: str) -> list[str]:
    stop = {
        "شركه", "شركة", "مؤسسه", "مؤسسة", "مجموعه", "مجموعة", "للاتصالات", "وتقنيه",
        "لتقنيه", "تقنيه", "المعلومات", "للبرمجيات", "البرمجيات", "المحدوده", "المحدودة",
        "الحاسب", "الالي", "للخدمات", "التقنيه", "التقنية", "النظم", "نظم", "حلول",
        "شخص", "واحد", "المكتب", "الرئيسي", "جده", "جدة", "السعوديه", "السعودية",
        "company", "information", "technology", "system", "systems", "solutions",
        "services", "tech", "software", "digital", "jeddah", "saudi", "arabia",
        "head", "office", "ltd", "llc", "co", "for", "and", "business",
    }
    norm = base.normalize_text(name)
    return [t for t in norm.split() if len(t) >= 3 and t not in stop]


def enrich_missing_via_serper(row: dict, raw_cache: dict, serper_key: str) -> bool:
    """
    Uses 1 Serper query to find official website, phone, address, work_hours, or careers_url
    for an existing company that lacks a corporate website or lacks all contacts.
    Returns True if a credit was spent.
    """
    name = (row.get("name_display") or "").strip()
    if not name:
        return False
    clean_q_name = re.sub(r"\s*\([^)]*\)", "", name).replace("||", " ").strip()
    query = f'"{clean_q_name}" جدة'
    try:
        data, spent = serper_search_cached(query, raw_cache, serper_key, hl="ar")
    except Exception as e:
        print(f"  [Serper Enrich Error] {clean_q_name}: {e}")
        return False

    tokens = core_brand_tokens(clean_q_name)
    kg = data.get("knowledgeGraph") or {}
    if isinstance(kg, dict) and kg:
        kg_web = (kg.get("website") or "").strip()
        kg_dom = root_registrable_domain(kg_web)
        if kg_dom and not is_shared_or_noise_domain(kg_dom) and not row.get("website"):
            row["website"] = kg_web if kg_web.startswith("http") else f"https://{kg_web}"
            row["domain"] = kg_dom
        kg_phone = is_valid_saudi_phone(str(kg.get("phoneNumber") or kg.get("phone") or ""))
        if kg_phone:
            row.setdefault("_new_phones", []).append(kg_phone)
        kg_addr = str(kg.get("address") or "").strip()
        if kg_addr and ("جدة" in kg_addr or "jeddah" in kg_addr.lower()):
            if not row.get("address") or row.get("address") == "جدة":
                row["address"] = kg_addr[:160]
            if not row.get("district"):
                row["district"] = base.infer_district(kg_addr, "", "")
        kg_hours = kg.get("hours") or (kg.get("attributes") or {}).get("ساعات العمل") or (kg.get("attributes") or {}).get("Hours")
        if isinstance(kg_hours, str) and not row.get("work_hours"):
            row["work_hours"] = kg_hours.strip()[:100]

    # Check places snippet if present in standard /search response
    for pl in (data.get("places") or [])[:2]:
        if not isinstance(pl, dict):
            continue
        pl_title = base.normalize_text(pl.get("title") or "")
        if tokens and not any(t in pl_title for t in tokens):
            continue
        pl_addr = str(pl.get("address") or "")
        if pl_addr and not row.get("district"):
            row["district"] = base.infer_district(pl_addr, "", "")
            if not row.get("address") or row.get("address") == "جدة":
                row["address"] = pl_addr[:160]
        pl_phone = is_valid_saudi_phone(str(pl.get("phoneNumber") or ""))
        if pl_phone:
            row.setdefault("_new_phones", []).append(pl_phone)

    # Check organic results for official website, LinkedIn company page, ATS, and phones in snippets
    for org in (data.get("organic") or [])[:6]:
        link = (org.get("link") or "").strip()
        title = (org.get("title") or "").strip()
        snippet = (org.get("snippet") or "").strip()
        blob = f"{title} {snippet}"

        if "linkedin.com/company/" in link.lower() and not row.get("linkedin_url"):
            m_li = base.LINKEDIN_CO_RE.search(link)
            if m_li:
                row["linkedin_url"] = m_li.group(0).rstrip("/")

        ats_name, slug, _, cweb = parse_ats_hit(link, title)
        if ats_name and slug and not row.get("careers_url"):
            row["careers_url"] = clean_careers_url(link)
            row["ats_platform"] = ats_name
            row["hiring_signal"] = "active"
            if cweb and not row.get("website"):
                row["website"] = cweb
                row["domain"] = root_registrable_domain(cweb)

        dom = root_registrable_domain(link)
        if dom and not is_shared_or_noise_domain(dom) and not row.get("website"):
            norm_blob = base.normalize_text(f"{title} {dom.split('.')[0]}")
            # Require at least one distinctive brand token to match title or domain so we never attach a wrong site!
            if tokens and any(t in norm_blob or t in dom.replace("-", "") for t in tokens):
                if not OUT_OF_JEDDAH_ONLY_RE.search(title):
                    row["website"] = f"https://{dom}"
                    row["domain"] = dom

        # Phone in snippet if snippet mentions brand token + Jeddah
        if tokens and any(t in base.normalize_text(blob) for t in tokens) and ("جدة" in blob or "jeddah" in blob.lower() or "+96612" in blob or "012" in blob):
            for pm in base.PHONE_RAW_RE.findall(snippet):
                cp = is_valid_saudi_phone(pm)
                if cp:
                    row.setdefault("_new_phones", []).append(cp)
            cr_m = base.JEDDAH_CR_RE.search(snippet)
            if cr_m and not row.get("cr_number"):
                row["cr_number"] = cr_m.group(1)

    return spent


def extract_discovery_candidates_from_hits(hits: list[tuple[str, str, str]], source_tag: str) -> list[dict]:
    """Parses search hits (properly handling both ATS portals and corporate domains)."""
    candidates = []
    for title, url, snippet in hits:
        url = (url or "").strip()
        title = (title or "").strip()
        snippet = (snippet or "").strip()
        if not url or BAD_ASSET_URL_RE.search(url):
            continue
        blob = f"{title} {snippet} {url}"
        low_blob = blob.lower()
        if base.NOISE_TEXT_RE.search(blob) or HARD_NOISE_NAME_RE.search(title) or OUT_OF_JEDDAH_ONLY_RE.search(title):
            continue
        if not ("jeddah" in low_blob or "جدة" in low_blob or "جده" in low_blob or "4030" in low_blob):
            continue

        # Case 1: ATS Portal URL (preserve full careers URL + company slug!)
        ats_name, slug, ats_co_name, ats_co_web = parse_ats_hit(url, title)
        if ats_name:
            if not slug:
                continue
            pm = base.PHONE_RAW_RE.search(snippet)
            ph = is_valid_saudi_phone(pm.group(0)) if pm else ""
            candidates.append({
                "class": "A",
                "name": ats_co_name,
                "name_display": ats_co_name,
                "category": "software_development",
                "phones": ph,
                "emails": "",
                "website": ats_co_web,
                "websites": ats_co_web,
                "domain": root_registrable_domain(ats_co_web) if ats_co_web else "",
                "cr_number": "",
                "district": base.infer_district(blob, "", ""),
                "hub_building": base.infer_hub_building(blob, "", ""),
                "floor_suite": "",
                "address": "جدة",
                "lat": "",
                "lng": "",
                "confidence": "0.85",
                "low_confidence": "0",
                "filter_reason": f"ats_hiring_jeddah:{ats_name}:{slug}",
                "has_developers": "yes",
                "careers_url": clean_careers_url(url),
                "ats_platform": ats_name,
                "detected_tech_stack": "",
                "hiring_signal": "active",
                "linkedin_url": "",
                "whatsapp_url": "",
                "has_mobile_app": "",
                "engineering_proof": f"ats:{ats_name}",
                "work_hours": "",
                "source_type": source_tag,
                "source_url": url,
                "source_id": f"ats:{ats_name.lower().replace(' ', '_')}:{slug}",
                "fetched_at": NOW_ISO,
                "_ats_slug": slug,
            })
            continue

        # Case 2: Corporate website domain
        dom = root_registrable_domain(url)
        if not dom or is_shared_or_noise_domain(dom):
            continue
        # Reject blog listicles ("best 10 companies...", "/blog/...", "/archives/...") unless it's a careers/contact page
        low_path = urllib.parse.urlparse(url).path.lower()
        is_career_hit = any(k in low_path for k in ("/career", "/jobs", "/join", "/hiring")) or url.lower().startswith("https://careers.")
        if any(k in low_path for k in ("/blog/", "/blogs/", "/article/", "/archives/", "/news/", "/speaker/", "/event/")) and not is_career_hit:
            if base.SEO_TITLE_RE.search(title):
                continue

        brand_name = KNOWN_BRAND_FIXES[dom][0] if dom in KNOWN_BRAND_FIXES else base.clean_search_title(title, dom)
        if GENERIC_PAGE_TITLE_RE.search(brand_name) or len(brand_name) <= 2:
            brand_name = dom.split(".")[0].replace("-", " ").title()

        pm = base.PHONE_RAW_RE.search(snippet)
        ph = is_valid_saudi_phone(pm.group(0)) if pm else ""
        cr_m = base.JEDDAH_CR_RE.search(snippet)
        candidates.append({
            "class": "A" if is_career_hit else "B",
            "name": brand_name,
            "name_display": brand_name,
            "category": "software_development" if is_career_hit else "search_discovery",
            "phones": ph,
            "emails": "",
            "website": KNOWN_BRAND_FIXES[dom][1] if dom in KNOWN_BRAND_FIXES else f"https://{dom}",
            "websites": KNOWN_BRAND_FIXES[dom][1] if dom in KNOWN_BRAND_FIXES else f"https://{dom}",
            "domain": dom,
            "cr_number": cr_m.group(1) if cr_m else "",
            "district": base.infer_district(blob, "", ""),
            "hub_building": base.infer_hub_building(blob, "", ""),
            "floor_suite": "",
            "address": "جدة",
            "lat": "",
            "lng": "",
            "confidence": "0.78" if is_career_hit else "0.70",
            "low_confidence": "0",
            "filter_reason": f"jeddah_search:{source_tag}",
            "has_developers": "yes" if is_career_hit else "unknown",
            "careers_url": clean_careers_url(url) if is_career_hit else "",
            "ats_platform": "",
            "detected_tech_stack": "",
            "hiring_signal": "active" if is_career_hit else "unknown",
            "linkedin_url": "",
            "whatsapp_url": "",
            "has_mobile_app": "",
            "engineering_proof": "",
            "work_hours": "",
            "source_type": source_tag,
            "source_url": url,
            "source_id": f"domain:{dom}",
            "fetched_at": NOW_ISO,
        })
    return candidates


def passes_four_gates(row: dict) -> tuple[bool, str]:
    """
    Evaluates a company against the 4 strict quality gates:
      Gate 1: Noise / Directory / Non-Tech Exclusion
      Gate 2: Jeddah Geography Verification
      Gate 3: Actionability (Phone OR Email OR Careers/ATS OR Verified Jeddah Coords/Hub)
    Returns (passed, reason_if_failed).
    """
    name = (row.get("name_display") or row.get("name") or "").strip()
    cat = (row.get("category") or "").strip()
    web = (row.get("website") or row.get("websites") or "").strip()
    dom = root_registrable_domain(web) if web else (row.get("domain") or "").strip()

    # Gate 1: Noise & Non-Hiring Exclusion
    if not name or len(name) < 2:
        return False, "empty_name"
    if HARD_NOISE_NAME_RE.search(name) or OUT_OF_JEDDAH_ONLY_RE.search(name):
        return False, "noise_name"
    if cat in NON_HIRING_CATEGORIES:
        return False, f"non_hiring_category:{cat}"
    if cat in RETAIL_REPAIR_CATEGORIES and row.get("has_developers") != "yes" and not row.get("careers_url") and dom not in ("alnafitha.com",):
        return False, f"retail_or_repair:{cat}"
    if dom and (dom in DIRECTORY_AND_NOISE_DOMAINS or re.search(r"\.(?:edu|gov|ac)\.[a-z]{2,3}$", dom)):
        return False, f"noise_domain:{dom}"
    if GENERIC_PAGE_TITLE_RE.search(name):
        return False, "generic_or_uncleaned_title"

    # Reject Riyadh-only landline (+96611...) when there is NO Jeddah landline, NO Jeddah coords, and NO Jeddah district
    phones = [p.strip() for p in (row.get("phones") or "").split("|") if p.strip()]
    if phones and all(p.startswith("+96611") for p in phones) and not row.get("district") and not (row.get("lat") and row.get("lng")):
        return False, "riyadh_landline_only"

    # Gate 2: Jeddah Geography Verification
    has_jeddah_coords = False
    try:
        if row.get("lat") not in (None, "") and row.get("lng") not in (None, ""):
            lat, lng = float(row["lat"]), float(row["lng"])
            if 21.20 <= lat <= 21.92 and 38.95 <= lng <= 39.48:
                has_jeddah_coords = True
            else:
                return False, f"coords_outside_jeddah:{lat:.2f},{lng:.2f}"
    except (TypeError, ValueError):
        pass

    emails = [e.strip() for e in (row.get("emails") or "").split("|") if e.strip()]
    careers = clean_careers_url(row.get("careers_url") or "")

    has_jeddah_signal = (
        has_jeddah_coords
        or bool(row.get("district"))
        or bool(row.get("hub_building"))
        or any(p.startswith("+96612") for p in phones)
        or str(row.get("cr_number") or "").startswith("4030")
        or bool(row.get("_web_mentions_jeddah"))
        or "جدة" in (row.get("address") or "")
        or "jeddah" in (row.get("address") or "").lower()
    )
    if not has_jeddah_signal:
        return False, "no_jeddah_signal"

    # Gate 3: Actionability Gate (must have at least 1 real channel!)
    has_channel = (
        len(phones) > 0
        or len(emails) > 0
        or bool(careers)
        or (has_jeddah_coords and bool(row.get("address") and row.get("address") != "جدة"))
        or bool(row.get("hub_building"))
    )
    if not has_channel:
        return False, "unactionable_zero_channels"

    return True, "ok"


def determine_company_class(row: dict) -> str:
    """Assigns Class A (high-priority SWE/dev target) vs Class B (exploratory digital/IT target)."""
    stacks = {s.strip() for s in (row.get("detected_tech_stack") or "").split(",") if s.strip()}
    cat = (row.get("category") or "").strip()
    score = int(row.get("fit_score") or 0)
    has_strong_eng = (
        bool(row.get("careers_url"))
        or bool(row.get("ats_platform"))
        or row.get("has_developers") == "yes"
        or str(row.get("has_mobile_app")) in ("1", "yes", "True")
        or bool(stacks & base.REAL_ENGINEERING_STACKS)
        or cat in ("software_development", "tech_startup", "fintech_saudi", "enterprise_it")
    )
    if has_strong_eng and score >= 35:
        return "A"
    if score >= 50:
        return "A"
    return "B"


def sql_lit(v) -> str:
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, (int, float)):
        return str(v)
    s = str(v)
    return "'" + s.replace("'", "''") + "'"


def main():
    base.load_dotenv(base.ENV_PATH)
    parser = argparse.ArgumentParser(description="Ziyarat Smart D1 Data Cleaning & Enrichment Pipeline")
    parser.add_argument("--backup", default=os.path.join(ROOT_DIR, "backup-20261231.sql"), help="Path to D1 SQL backup")
    parser.add_argument("--enrich-budget", type=int, default=45, help="Max Serper credits for missing-contact existing rows")
    parser.add_argument("--discover-budget", type=int, default=20, help="Max Serper credits for new discovery queries")
    args = parser.parse_args()

    serper_key = os.environ.get("SERPER_API_KEY", "").strip()
    raw_cache = base.load_json(base.RAW_CACHE_PATH, {})
    credits_spent = 0

    print(f"=== Ziyarat Smart Data Pipeline ===\nInitial usage: {base.format_usage_line()}")

    # 1. Load D1 backup into in-memory SQLite
    con = sqlite3.connect(":memory:")
    con.row_factory = sqlite3.Row
    with open(args.backup, "r", encoding="utf-8") as f:
        con.executescript(f.read())
    cur = con.cursor()

    # Load all companies & contacts & activity flags
    companies_db = [dict(r) for r in cur.execute("SELECT * FROM companies").fetchall()]
    contacts_db = [dict(r) for r in cur.execute("SELECT * FROM company_contacts ORDER BY is_primary DESC, created_at ASC").fetchall()]
    act_ids = set()
    for tbl in ("calls", "visits", "messages", "interviews", "cv_views"):
        for r in cur.execute(f"SELECT DISTINCT company_id FROM {tbl}").fetchall():
            if r[0]:
                act_ids.add(r[0])

    contacts_by_co: dict[str, list[dict]] = defaultdict(list)
    for ct in contacts_db:
        contacts_by_co[ct["company_id"]].append(ct)

    sql_statements: list[str] = []

    # 2. Clean invalid/dummy phones in company_contacts
    deleted_bad_contacts = 0
    for cid, cts in list(contacts_by_co.items()):
        kept = []
        removed_primary_phone = False
        for ct in cts:
            if ct["contact_type"] == "phone":
                vp = is_valid_saudi_phone(ct["value"])
                if not vp:
                    sql_statements.append(f"DELETE FROM company_contacts WHERE id = {sql_lit(ct['id'])};")
                    deleted_bad_contacts += 1
                    if ct.get("is_primary"):
                        removed_primary_phone = True
                    continue
                if vp != ct["value"]:
                    ct["value"] = vp
                    sql_statements.append(
                        f"UPDATE OR IGNORE company_contacts SET value = {sql_lit(vp)}, phone_type = {sql_lit(base.classify_phone(vp))}, updated_at = {sql_lit(NOW_ISO)} WHERE id = {sql_lit(ct['id'])};"
                    )
            else:
                el = (ct["value"] or "").strip().lower()
                if not el or "@" not in el or any(bd in el for bd in base.BAD_EMAIL_DOMAINS):
                    sql_statements.append(f"DELETE FROM company_contacts WHERE id = {sql_lit(ct['id'])};")
                    deleted_bad_contacts += 1
                    continue
            kept.append(ct)
        if removed_primary_phone:
            rem_phones = [x for x in kept if x["contact_type"] == "phone"]
            if rem_phones:
                best = next((x for x in rem_phones if x.get("phone_type") == "mobile"), rem_phones[0])
                best["is_primary"] = 1
                sql_statements.append(f"UPDATE company_contacts SET is_primary = 1 WHERE id = {sql_lit(best['id'])};")
        contacts_by_co[cid] = kept

    print(f"[Stage 1] Purged {deleted_bad_contacts} invalid/dummy contacts from D1.")

    # 3. Load 35MB Overture GeoJSON index + verified agency candidates (0 credits!)
    by_dom_ov, by_phone_ov, by_name_ov, ov_agencies = load_overture_index_and_agencies()
    print(f"[Stage 2] Indexed Overture Jeddah GeoJSON: domains={len(by_dom_ov)}, phones={len(by_phone_ov)}, names={len(by_name_ov)}, agency_leads={len(ov_agencies)}")

    # 4. Pre-clean existing companies (ATS truncations, bad careers_url, known brands) & merge duplicates
    by_id = {c["id"]: c for c in companies_db}
    for c in companies_db:
        cid = c["id"]
        cts = contacts_by_co[cid]
        c["phones"] = " | ".join(x["value"] for x in cts if x["contact_type"] == "phone")
        c["emails"] = " | ".join(x["value"] for x in cts if x["contact_type"] == "email")
        c["careers_url"] = clean_careers_url(c.get("careers_url") or "")

        # Fix ATS URLs stored as website
        surl = (c.get("source_url") or "").strip()
        web = (c.get("website") or "").strip()
        for check_u in (surl, web):
            ats_name, slug, ats_cname, ats_cweb = parse_ats_hit(check_u, c.get("name_display") or "")
            if ats_name and slug:
                if not c["careers_url"]:
                    c["careers_url"] = clean_careers_url(check_u)
                c["ats_platform"] = c.get("ats_platform") or ats_name
                c["hiring_signal"] = "active"
                if is_shared_or_noise_domain(base.extract_domain(web)):
                    c["website"] = ats_cweb or None
                    c["domain"] = root_registrable_domain(ats_cweb) if ats_cweb else None
                if ats_cname and (GENERIC_PAGE_TITLE_RE.search(c.get("name_display") or "") or len(c.get("name_display") or "") <= 3):
                    c["name_display"] = ats_cname
                break

        # Fix shared domains stored as company.domain (linktr.ee, wa.me, github.com)
        if c.get("domain") and is_shared_or_noise_domain(c["domain"]):
            if "wa.me/" in web or "api.whatsapp.com" in web:
                wm = base.WA_LINK_RE.search(web)
                if wm:
                    wp = is_valid_saudi_phone(wm.group(1))
                    if wp:
                        c["whatsapp_url"] = f"https://wa.me/{wp.lstrip('+')}"
                        c.setdefault("_new_phones", []).append(wp)
            c["domain"] = None
            if any(h in web.lower() for h in ("wa.me/", "techbehemoths.com", "behance.net", "maps.yango.com", "saudidirectory.net", "gludo.org", "expertini.com")):
                c["website"] = None

        # Apply known brand fixes (e.g. "تواصل معنا" on masartech.sa -> Masar Tech)
        rdom = root_registrable_domain(c.get("website") or c.get("domain") or "")
        if rdom:
            c["domain"] = rdom
            if rdom in KNOWN_BRAND_FIXES:
                bname, bweb = KNOWN_BRAND_FIXES[rdom]
                if GENERIC_PAGE_TITLE_RE.search(c.get("name_display") or "") or len(c.get("name_display") or "") <= 4:
                    c["name_display"] = bname
                c["website"] = bweb

    # Merge true duplicates among active non-overridden rows sharing corporate domain or exact normalized brand
    merged_away_ids: set[str] = set()
    domain_groups: dict[str, list[dict]] = defaultdict(list)
    for c in companies_db:
        if c["company_class"] == "excluded":
            continue
        rdom = root_registrable_domain(c.get("website") or c.get("domain") or "")
        if rdom and not is_shared_or_noise_domain(rdom):
            domain_groups[rdom].append(c)

    def merge_group(group: list[dict]):
        if len(group) < 2:
            return
        # Pick best canonical record: has activity > class_override > class A > has coords > earliest created
        group.sort(
            key=lambda r: (
                1 if r["id"] in act_ids else 0,
                int(r.get("class_override") or 0),
                1 if r.get("company_class") == "A" else 0,
                0 if GENERIC_PAGE_TITLE_RE.search(r.get("name_display") or "") else 1,
                1 if (r.get("lat") and r.get("lng")) else 0,
                len(r.get("phones") or ""),
            ),
            reverse=True,
        )
        keeper = group[0]
        for dup in group[1:]:
            if dup["id"] in act_ids or int(dup.get("class_override") or 0) == 1:
                continue
            # Merge missing fields & contacts into keeper
            for fld in ("cr_number", "district", "address", "lat", "lng", "coords_source", "website", "domain", "careers_url", "ats_platform", "detected_tech_stack", "hub_building", "floor_suite", "linkedin_url", "whatsapp_url", "work_hours"):
                if not keeper.get(fld) and dup.get(fld):
                    keeper[fld] = dup[fld]
            for ct in contacts_by_co[dup["id"]]:
                if ct["contact_type"] == "phone":
                    keeper.setdefault("_new_phones", []).append(ct["value"])
                else:
                    keeper.setdefault("_new_emails", []).append(ct["value"])
            merged_away_ids.add(dup["id"])
            sql_statements.append(f"DELETE FROM companies WHERE id = {sql_lit(dup['id'])};")

    for _, grp in domain_groups.items():
        merge_group(grp)

    # Also merge exact normalized name duplicates (e.g. Al-Hazzazi x2, Kenzie x3)
    name_groups: dict[str, list[dict]] = defaultdict(list)
    for c in companies_db:
        if c["id"] in merged_away_ids or c["company_class"] == "excluded":
            continue
        nn = base.normalize_text(c.get("name_display") or "")
        if "kenzie" in nn and "saudi gulf" in nn or nn == "kenzie":
            nn = "kenzie saudi gulf hosting"
        if len(nn) >= 4:
            name_groups[nn].append(c)
    for _, grp in name_groups.items():
        merge_group(grp)

    print(f"[Stage 3] Merged {len(merged_away_ids)} duplicate company rows in D1.")

    # 5. Cross-match surviving companies against Overture GeoJSON (0 credits!)
    ov_enriched_count = 0
    active_surviving = [c for c in companies_db if c["id"] not in merged_away_ids]
    for c in active_surviving:
        if c["company_class"] == "excluded":
            continue
        rdom = root_registrable_domain(c.get("website") or c.get("domain") or "")
        phones = [p.strip() for p in (c.get("phones") or "").split("|") if p.strip()]
        nn = base.normalize_text(c.get("name_display") or "")
        ov = (
            (by_dom_ov.get(rdom) if rdom else None)
            or next((by_phone_ov[p] for p in phones if p in by_phone_ov), None)
            or (by_name_ov.get(nn) if len(nn) >= 6 else None)
        )
        if not ov:
            continue
        changed = False
        if not (c.get("lat") and c.get("lng")):
            c["lat"], c["lng"] = ov["lat"], ov["lng"]
            c["coords_source"] = "overture_match"
            changed = True
        if not c.get("district") and ov.get("district"):
            c["district"] = ov["district"]
            changed = True
        if (not c.get("address") or c.get("address") == "جدة") and ov.get("address"):
            c["address"] = ov["address"]
            changed = True
        if not c.get("website") and ov.get("website"):
            c["website"] = ov["website"]
            c["domain"] = ov["domain"]
            changed = True
        for ph in ov.get("phones") or []:
            if ph not in phones:
                c.setdefault("_new_phones", []).append(ph)
                changed = True
        if changed:
            ov_enriched_count += 1

    print(f"[Stage 4] Enriched {ov_enriched_count} existing companies with Overture Jeddah coords/phones/websites (0 credits).")

    # 6. Targeted Serper enrichment for active non-noise companies still missing website or all contacts
    enrich_candidates = []
    for c in active_surviving:
        if c["company_class"] == "excluded":
            continue
        name = (c.get("name_display") or "").strip()
        rdom = root_registrable_domain(c.get("website") or c.get("domain") or "")
        if (
            HARD_NOISE_NAME_RE.search(name)
            or GENERIC_PAGE_TITLE_RE.search(name)
            or name.startswith("http")
            or c.get("category") in (NON_HIRING_CATEGORIES | RETAIL_REPAIR_CATEGORIES)
            or (rdom and rdom in DIRECTORY_AND_NOISE_DOMAINS)
        ):
            continue
        has_any_contact = bool(c.get("phones") or c.get("_new_phones") or c.get("emails") or c.get("_new_emails"))
        has_corp_web = bool(rdom and not is_shared_or_noise_domain(rdom))
        # If it already has a corporate website, Stage 6 (website crawler) can fetch contacts for 0 credits!
        # Only spend Serper credits when corporate website is MISSING, or when both contacts & careers_url are missing on high-priority rows.
        if not has_corp_web:
            enrich_candidates.append(c)

    # Prioritize Class A and rows without website first
    enrich_candidates.sort(key=lambda r: (0 if r.get("company_class") == "A" else 1, 0 if not r.get("website") else 1))
    serper_enriched = 0
    for c in enrich_candidates:
        nm = (c.get("name_display") or "").strip()
        if re.search(r"الكهربائية والميكانيكية|البيئيه الصناعية|زهير فايز", nm):
            continue
        clean_q_name = re.sub(r"\s*\([^)]*\)", "", nm).replace("||", " ").strip()
        q_key = f'serper_v2:"{clean_q_name}" جدة'
        if q_key not in raw_cache and credits_spent >= args.enrich_budget:
            continue
        spent = enrich_missing_via_serper(c, raw_cache, serper_key)
        if spent:
            credits_spent += 1
        serper_enriched += 1

    base.save_json(base.RAW_CACHE_PATH, raw_cache)
    print(f"[Stage 5] Ran targeted search enrichment on {serper_enriched} companies (new credits spent: {credits_spent}).")

    # 7. Polite concurrent website enrichment on existing companies that lack contacts, coords, stack, or got a new website
    to_web_enrich = [
        c for c in active_surviving
        if c["company_class"] != "excluded"
        and c.get("website")
        and not is_shared_or_noise_domain(base.extract_domain(c["website"]))
        and (
            not (c.get("phones") or c.get("_new_phones"))
            or not (c.get("emails") or c.get("_new_emails"))
            or not (c.get("lat") and c.get("lng"))
            or not c.get("detected_tech_stack")
            or GENERIC_PAGE_TITLE_RE.search(c.get("name_display") or "")
        )
    ]
    print(f"[Stage 6] Politely enriching {len(to_web_enrich)} existing company websites (robots.txt checked)...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=24) as ex:
        list(ex.map(polite_enrich_site, to_web_enrich))

    # Re-match Overture by any newly discovered websites/phones!
    for c in to_web_enrich:
        rdom = root_registrable_domain(c.get("website") or "")
        if rdom and rdom in by_dom_ov and not (c.get("lat") and c.get("lng")):
            ov = by_dom_ov[rdom]
            c["lat"], c["lng"] = ov["lat"], ov["lng"]
            c["coords_source"] = "overture_match"
            if not c.get("district") and ov.get("district"):
                c["district"] = ov["district"]
            if (not c.get("address") or c.get("address") == "جدة") and ov.get("address"):
                c["address"] = ov["address"]

    # 8. Multi-Source Discovery: Re-mine cached search hits (0 credits) + Overture agencies (0 credits) + fresh high-signal Serper queries
    raw_discovered: list[dict] = []
    raw_discovered.extend(ov_agencies)

    # Re-mine all existing cached queries in raw_cache.json (0 credits!)
    for q_key, val in list(raw_cache.items()):
        if q_key.startswith("serper_v2:"):
            continue
        if isinstance(val, list):
            hits = [(h[0], h[1], h[2]) for h in val if isinstance(h, list) and len(h) >= 3]
            raw_discovered.extend(extract_discovery_candidates_from_hits(hits, "cached_search"))

    # Run fresh HIGH_SIGNAL_DISCOVERY_QUERIES within discover_budget
    disc_credits = 0
    for q in HIGH_SIGNAL_DISCOVERY_QUERIES:
        cache_k = f"serper_v2:{q}"
        is_cached = cache_k in raw_cache or q in raw_cache
        if not is_cached and disc_credits >= args.discover_budget:
            continue
        try:
            data, spent = serper_search_cached(q, raw_cache, serper_key, hl="ar")
            if spent:
                disc_credits += 1
                credits_spent += 1
            hits = [(r.get("title") or "", r.get("link") or "", r.get("snippet") or "") for r in (data.get("organic") or [])]
            raw_discovered.extend(extract_discovery_candidates_from_hits(hits, "serper_search"))
        except Exception as e:
            print(f"  [Discovery Query Error] {q}: {e}")

    base.save_json(base.RAW_CACHE_PATH, raw_cache)
    print(f"[Stage 7] Collected {len(raw_discovered)} raw candidates (discovery credits spent: {disc_credits} | total credits spent: {credits_spent}).")

    # Deduplicate candidates against ALL existing D1 rows (including excluded so we never re-add excluded noise!)
    existing_domains = set()
    existing_phones = set()
    existing_names = set()
    existing_source_ids = set()

    def index_existing_row(r: dict):
        if r.get("source_id"):
            existing_source_ids.add(r["source_id"])
        rdom = root_registrable_domain(r.get("website") or r.get("domain") or "")
        if rdom and not is_shared_or_noise_domain(rdom):
            existing_domains.add(rdom)
        for p in (r.get("phones") or "").split("|"):
            if p.strip():
                existing_phones.add(p.strip())
        for p in (r.get("_new_phones") or []):
            if p.strip():
                existing_phones.add(p.strip())
        nn = base.normalize_text(r.get("name_display") or r.get("name") or "")
        if len(nn) >= 3:
            existing_names.add(nn)

    for c in active_surviving:
        index_existing_row(c)

    unique_candidates: list[dict] = []
    for cand in raw_discovered:
        sid = cand.get("source_id") or ""
        rdom = root_registrable_domain(cand.get("website") or cand.get("domain") or "")
        c_phones = [p.strip() for p in (cand.get("phones") or "").split("|") if p.strip()]
        nn = base.normalize_text(cand.get("name_display") or cand.get("name") or "")
        if (sid and sid in existing_source_ids) or (rdom and rdom in existing_domains) or any(p in existing_phones for p in c_phones) or (len(nn) >= 4 and nn in existing_names):
            continue
        unique_candidates.append(cand)
        index_existing_row(cand)

    print(f"[Stage 8] Politely enriching {len(unique_candidates)} unique new candidate websites...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=24) as ex:
        unique_candidates = list(ex.map(polite_enrich_site, unique_candidates))

    # Cross-match new candidates with Overture GeoJSON too (0 credits!)
    for cand in unique_candidates:
        rdom = root_registrable_domain(cand.get("website") or cand.get("domain") or "")
        c_phones = [p.strip() for p in (cand.get("phones") or "").split("|") if p.strip()]
        nn = base.normalize_text(cand.get("name_display") or "")
        ov = (
            (by_dom_ov.get(rdom) if rdom else None)
            or next((by_phone_ov[p] for p in c_phones if p in by_phone_ov), None)
            or (by_name_ov.get(nn) if len(nn) >= 6 else None)
        )
        if ov:
            if not (cand.get("lat") and cand.get("lng")):
                cand["lat"], cand["lng"] = f"{ov['lat']:.6f}", f"{ov['lng']:.6f}"
            if not cand.get("district") and ov.get("district"):
                cand["district"] = ov["district"]
            if (not cand.get("address") or cand.get("address") == "جدة") and ov.get("address"):
                cand["address"] = ov["address"]
            if ov.get("phones"):
                merged_p = list(dict.fromkeys(c_phones + ov["phones"]))[:4]
                cand["phones"] = " | ".join(merged_p)

    # 9. Apply 4 Gates, Fit Score, Specialty & Generate D1 Sync SQL
    quarantined_pending: list[dict] = []
    auto_excluded_existing = 0
    updated_existing = 0
    inserted_new = 0
    new_contacts_added = 0

    for c in active_surviving:
        cid = c["id"]
        edited_set = set()
        try:
            edited_set = set(json.loads(c.get("edited_fields") or "[]"))
        except Exception:
            pass
        is_protected = (cid in act_ids) or (int(c.get("class_override") or 0) == 1)

        # Merge newly discovered phones & emails into c["phones"] / c["emails"]
        existing_ph_vals = [x["value"] for x in contacts_by_co[cid] if x["contact_type"] == "phone"]
        existing_em_vals = [x["value"].lower() for x in contacts_by_co[cid] if x["contact_type"] == "email"]

        all_phones_raw = existing_ph_vals + [p.strip() for p in (c.get("phones") or "").split("|") if p.strip()] + (c.get("_new_phones") or [])
        clean_phones = []
        for p in all_phones_raw:
            vp = is_valid_saudi_phone(p)
            if vp and vp not in clean_phones:
                clean_phones.append(vp)

        all_emails_raw = existing_em_vals + [e.strip().lower() for e in (c.get("emails") or "").split("|") if e.strip()] + [e.strip().lower() for e in (c.get("_new_emails") or []) if e.strip()]
        clean_emails = []
        for e in all_emails_raw:
            if "@" in e and not any(bd in e for bd in base.BAD_EMAIL_DOMAINS) and not e.endswith((".png", ".jpg", ".svg", ".webp")) and e not in clean_emails:
                clean_emails.append(e)

        c["phones"] = " | ".join(clean_phones)
        c["emails"] = " | ".join(clean_emails)

        if c["company_class"] == "excluded":
            continue

        passed, fail_reason = passes_four_gates(c)
        if not passed and not is_protected:
            c["company_class"] = "excluded"
            c["filter_reason"] = f"auto_gate:{fail_reason}"
            auto_excluded_existing += 1
            quarantined_pending.append({**c, "class": "excluded"})
            sql_statements.append(
                f"UPDATE companies SET company_class = 'excluded', filter_reason = {sql_lit(c['filter_reason'])}, updated_at = {sql_lit(NOW_ISO)} WHERE id = {sql_lit(cid)} AND class_override = 0;"
            )
            continue

        # Score, Specialty & Class
        c["has_mobile_app_str"] = "yes" if c.get("has_mobile_app") in (1, "1", "yes", True) else ""
        score, s_reason = base.compute_fit_score({**c, "has_mobile_app": c["has_mobile_app_str"]})
        c["fit_score"] = score
        c["score_reason"] = s_reason
        if "specialty" not in edited_set:
            c["specialty"] = build_specialty(c)
        if not is_protected and "company_class" not in edited_set:
            c["company_class"] = determine_company_class(c)

        rdom = root_registrable_domain(c.get("website") or "") or None
        c["domain"] = rdom
        nd = c.get("name_display") or ""
        na = c.get("name_ar") or (nd if re.search(r"[\u0600-\u06ff]", nd) else None)
        ne = c.get("name_en") or (nd if not re.search(r"[\u0600-\u06ff]", nd) else None)
        nn_parts = []
        for part in (na, ne, nd):
            np = base.normalize_text(part or "")
            if np and np not in nn_parts:
                nn_parts.append(np)
        name_norm = " ".join(nn_parts) or base.normalize_text(nd)

        lat_v = float(c["lat"]) if c.get("lat") not in (None, "") else None
        lng_v = float(c["lng"]) if c.get("lng") not in (None, "") else None
        has_app_int = 1 if str(c.get("has_mobile_app")) in ("1", "yes", "True") else 0

        # Respect edited_fields when writing UPDATE
        upd_cols = []
        field_map = [
            ("name_display", nd),
            ("name_ar", na),
            ("name_en", ne),
            ("specialty", c.get("specialty") or None),
            ("company_class", c.get("company_class")),
            ("cr_number", c.get("cr_number") or None),
            ("district", c.get("district") or None),
            ("address", c.get("address") or None),
            ("lat", lat_v),
            ("lng", lng_v),
            ("coords_source", c.get("coords_source") or ("website" if lat_v is not None else None)),
            ("website", c.get("website") or None),
            ("domain", rdom),
            ("has_developers", c.get("has_developers") if c.get("has_developers") in ("yes", "no", "unknown") else "unknown"),
            ("work_hours", c.get("work_hours") or None),
            ("careers_url", clean_careers_url(c.get("careers_url") or "") or None),
            ("detected_tech_stack", c.get("detected_tech_stack") or None),
            ("hiring_signal", c.get("hiring_signal") if c.get("hiring_signal") in ("active", "none", "unknown") else "unknown"),
            ("hub_building", c.get("hub_building") or None),
            ("floor_suite", c.get("floor_suite") or None),
            ("fit_score", int(score)),
            ("score_reason", s_reason or None),
            ("ats_platform", c.get("ats_platform") or None),
            ("linkedin_url", c.get("linkedin_url") or None),
            ("whatsapp_url", c.get("whatsapp_url") or None),
            ("has_mobile_app", has_app_int),
            ("engineering_proof", c.get("engineering_proof") or None),
        ]
        for col, val in field_map:
            if col in edited_set:
                continue
            if col == "company_class" and is_protected:
                continue
            upd_cols.append(f"{col} = {sql_lit(val)}")
        if not any(k in edited_set for k in ("name_display", "name_ar", "name_en")):
            upd_cols.append(f"name_normalized = {sql_lit(name_norm)}")
        upd_cols.append(f"updated_at = {sql_lit(NOW_ISO)}")
        sql_statements.append(f"UPDATE companies SET {', '.join(upd_cols)} WHERE id = {sql_lit(cid)};")
        updated_existing += 1

        # Insert any newly discovered contacts for this existing company
        has_prim_ph = len(existing_ph_vals) > 0
        for idx, ph in enumerate(clean_phones):
            if ph not in existing_ph_vals:
                is_p = 1 if (not has_prim_ph and idx == 0) else 0
                if is_p:
                    has_prim_ph = True
                sql_statements.append(
                    f"INSERT OR IGNORE INTO company_contacts (id, company_id, contact_type, value, phone_type, is_primary, source_type, fetched_at, created_at, updated_at) "
                    f"VALUES ({sql_lit(str(uuid.uuid4()))}, {sql_lit(cid)}, 'phone', {sql_lit(ph)}, {sql_lit(base.classify_phone(ph))}, {is_p}, 'smart_enricher', {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)});"
                )
                new_contacts_added += 1

        has_prim_em = len(existing_em_vals) > 0
        for idx, em in enumerate(clean_emails):
            if em not in existing_em_vals:
                is_p = 1 if (not has_prim_em and idx == 0) else 0
                if is_p:
                    has_prim_em = True
                sql_statements.append(
                    f"INSERT OR IGNORE INTO company_contacts (id, company_id, contact_type, value, phone_type, is_primary, source_type, fetched_at, created_at, updated_at) "
                    f"VALUES ({sql_lit(str(uuid.uuid4()))}, {sql_lit(cid)}, 'email', {sql_lit(em)}, NULL, {is_p}, 'smart_enricher', {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)});"
                )
                new_contacts_added += 1

    # Evaluate & insert newly discovered companies passing all 4 Gates
    approved_new_rows: list[dict] = []
    batch_id = f"smart_pipeline_{dt.datetime.now(dt.timezone.utc).strftime('%Y%m%d')}"
    for cand in unique_candidates:
        passed, fail_reason = passes_four_gates(cand)
        score, s_reason = base.compute_fit_score(cand)
        cand["fit_score"] = score
        cand["score_reason"] = s_reason
        cand["specialty"] = build_specialty(cand)
        if not passed:
            cand["filter_reason"] = f"pending:{fail_reason}"
            quarantined_pending.append(cand)
            continue

        cls = determine_company_class(cand)
        cand["class"] = cls
        cand["company_class"] = cls
        cid = str(uuid.uuid4())
        nd = (cand.get("name_display") or cand.get("name") or "").strip()
        is_ar = bool(re.search(r"[\u0600-\u06ff]", nd))
        na = nd if is_ar else None
        ne = nd if not is_ar else None
        name_norm = base.normalize_text(nd)
        web = (cand.get("website") or "").strip() or None
        rdom = root_registrable_domain(web or "") or None
        lat_v = float(cand["lat"]) if cand.get("lat") not in (None, "") else None
        lng_v = float(cand["lng"]) if cand.get("lng") not in (None, "") else None
        has_app_int = 1 if str(cand.get("has_mobile_app")) in ("1", "yes", "True") else 0
        careers = clean_careers_url(cand.get("careers_url") or "") or None
        has_dev = cand.get("has_developers") if cand.get("has_developers") in ("yes", "no", "unknown") else "unknown"
        hsig = "active" if careers else "unknown"

        sql_statements.append(
            "INSERT INTO companies ("
            "id, name_ar, name_en, name_display, name_normalized, category, specialty, work_hours, "
            "company_class, class_override, filter_reason, cr_number, district, address, lat, lng, coords_source, "
            "website, domain, has_developers, careers_url, detected_tech_stack, hiring_signal, "
            "hub_building, floor_suite, fit_score, score_reason, ats_platform, linkedin_url, whatsapp_url, "
            "has_mobile_app, engineering_proof, import_batch_id, pipeline_status, confidence, low_confidence, "
            "source_type, source_url, source_id, fetched_at, edited_fields, created_at, updated_at"
            ") VALUES ("
            f"{sql_lit(cid)}, {sql_lit(na)}, {sql_lit(ne)}, {sql_lit(nd)}, {sql_lit(name_norm)}, "
            f"{sql_lit(cand.get('category') or 'search_discovery')}, {sql_lit(cand['specialty'])}, {sql_lit(cand.get('work_hours') or None)}, "
            f"{sql_lit(cls)}, 0, {sql_lit(cand.get('filter_reason'))}, {sql_lit(cand.get('cr_number') or None)}, "
            f"{sql_lit(cand.get('district') or None)}, {sql_lit(cand.get('address') or 'جدة')}, {sql_lit(lat_v)}, {sql_lit(lng_v)}, "
            f"{sql_lit(cand.get('source_type') if lat_v is not None else None)}, {sql_lit(web)}, {sql_lit(rdom)}, "
            f"{sql_lit(has_dev)}, {sql_lit(careers)}, {sql_lit(cand.get('detected_tech_stack') or None)}, {sql_lit(hsig)}, "
            f"{sql_lit(cand.get('hub_building') or None)}, {sql_lit(cand.get('floor_suite') or None)}, "
            f"{sql_lit(int(score))}, {sql_lit(s_reason or None)}, {sql_lit(cand.get('ats_platform') or None)}, "
            f"{sql_lit(cand.get('linkedin_url') or None)}, {sql_lit(cand.get('whatsapp_url') or None)}, "
            f"{has_app_int}, {sql_lit(cand.get('engineering_proof') or None)}, {sql_lit(batch_id)}, "
            f"'new', {sql_lit(float(cand.get('confidence') or 0.75))}, 0, "
            f"{sql_lit(cand.get('source_type'))}, {sql_lit(cand.get('source_url'))}, {sql_lit(cand.get('source_id'))}, "
            f"{sql_lit(NOW_ISO)}, '[]', {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)}"
            ");"
        )

        phones = [is_valid_saudi_phone(p.strip()) for p in (cand.get("phones") or "").split("|") if p.strip()]
        phones = [p for p in dict.fromkeys(phones) if p][:4]
        for idx, ph in enumerate(phones):
            sql_statements.append(
                f"INSERT OR IGNORE INTO company_contacts (id, company_id, contact_type, value, phone_type, is_primary, source_type, source_url, fetched_at, created_at, updated_at) "
                f"VALUES ({sql_lit(str(uuid.uuid4()))}, {sql_lit(cid)}, 'phone', {sql_lit(ph)}, {sql_lit(base.classify_phone(ph))}, {1 if idx == 0 else 0}, {sql_lit(cand.get('source_type'))}, {sql_lit(cand.get('source_url'))}, {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)});"
            )
            new_contacts_added += 1

        emails = [e.strip().lower() for e in (cand.get("emails") or "").split("|") if "@" in e]
        emails = [e for e in dict.fromkeys(emails) if not any(bd in e for bd in base.BAD_EMAIL_DOMAINS)][:3]
        for idx, em in enumerate(emails):
            sql_statements.append(
                f"INSERT OR IGNORE INTO company_contacts (id, company_id, contact_type, value, phone_type, is_primary, source_type, source_url, fetched_at, created_at, updated_at) "
                f"VALUES ({sql_lit(str(uuid.uuid4()))}, {sql_lit(cid)}, 'email', {sql_lit(em)}, NULL, {1 if idx == 0 else 0}, {sql_lit(cand.get('source_type'))}, {sql_lit(cand.get('source_url'))}, {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)});"
            )
            new_contacts_added += 1

        inserted_new += 1
        approved_new_rows.append(cand)

    # 10. Dry-run apply SQL statements against our in-memory SQLite replica of D1 to verify ZERO SQL/constraint errors!
    sql_script = "\n".join(sql_statements) + "\n"
    con.executescript(sql_script)

    with open(SYNC_SQL_PATH, "w", encoding="utf-8") as f:
        f.write(sql_script)

    # Export clean CSVs (collector/companies.csv & collector/candidates_pending.csv)
    csv_fields = base.FIELDNAMES + ["specialty", "work_hours"]
    final_active = cur.execute(
        "SELECT * FROM companies WHERE company_class != 'excluded' ORDER BY CASE WHEN company_class='A' THEN 0 ELSE 1 END, COALESCE(fit_score,0) DESC"
    ).fetchall()
    csv_out_rows = []
    for r in final_active:
        rd = dict(r)
        cts = cur.execute("SELECT contact_type, value, phone_type FROM company_contacts WHERE company_id = ? ORDER BY is_primary DESC", (rd["id"],)).fetchall()
        phs = [x["value"] for x in cts if x["contact_type"] == "phone"]
        ptypes = sorted({x["phone_type"] for x in cts if x["contact_type"] == "phone" and x["phone_type"]})
        ems = [x["value"] for x in cts if x["contact_type"] == "email"]
        csv_out_rows.append({
            "class": rd["company_class"],
            "name": rd["name_display"],
            "category": rd["category"] or "",
            "specialty": rd["specialty"] or "",
            "work_hours": rd["work_hours"] or "",
            "phones": " | ".join(phs),
            "phone_types": " | ".join(ptypes),
            "emails": " | ".join(ems),
            "websites": rd["website"] or "",
            "cr_number": rd["cr_number"] or "",
            "district": rd["district"] or "",
            "hub_building": rd["hub_building"] or "",
            "floor_suite": rd["floor_suite"] or "",
            "address": rd["address"] or "",
            "lat": rd["lat"] if rd["lat"] is not None else "",
            "lng": rd["lng"] if rd["lng"] is not None else "",
            "confidence": rd["confidence"] if rd["confidence"] is not None else "",
            "low_confidence": rd["low_confidence"] or 0,
            "filter_reason": rd["filter_reason"] or "",
            "has_developers": rd["has_developers"] or "unknown",
            "careers_url": rd["careers_url"] or "",
            "ats_platform": rd["ats_platform"] or "",
            "detected_tech_stack": rd["detected_tech_stack"] or "",
            "hiring_signal": rd["hiring_signal"] or "unknown",
            "linkedin_url": rd["linkedin_url"] or "",
            "whatsapp_url": rd["whatsapp_url"] or "",
            "has_mobile_app": "yes" if rd.get("has_mobile_app") else "",
            "engineering_proof": rd["engineering_proof"] or "",
            "fit_score": rd["fit_score"] or 0,
            "score_reason": rd["score_reason"] or "",
            "enriched_at": NOW_ISO,
            "source_type": rd["source_type"] or "",
            "source_url": rd["source_url"] or "",
            "source_id": rd["source_id"] or "",
            "fetched_at": rd["fetched_at"] or NOW_ISO,
        })

    with open(base.OUTPUT_CSV, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=csv_fields, extrasaction="ignore")
        w.writeheader()
        w.writerows(csv_out_rows)

    with open(base.PENDING_CSV, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=csv_fields, extrasaction="ignore")
        w.writeheader()
        w.writerows(quarantined_pending)

    # Print verified Before vs After report from in-memory D1 replica
    tot_by_cls = dict(cur.execute("SELECT company_class, COUNT(*) FROM companies GROUP BY company_class").fetchall())
    act_cnt = cur.execute("SELECT COUNT(*) FROM companies WHERE company_class != 'excluded'").fetchone()[0]
    with_contact = cur.execute(
        "SELECT COUNT(*) FROM companies c WHERE c.company_class != 'excluded' AND EXISTS (SELECT 1 FROM company_contacts cc WHERE cc.company_id = c.id)"
    ).fetchone()[0]
    with_actionable = cur.execute(
        "SELECT COUNT(*) FROM companies c WHERE c.company_class != 'excluded' AND ("
        "EXISTS (SELECT 1 FROM company_contacts cc WHERE cc.company_id = c.id) "
        "OR (c.careers_url IS NOT NULL AND c.careers_url != '') "
        "OR (c.lat IS NOT NULL AND c.lng IS NOT NULL))"
    ).fetchone()[0]
    with_coords = cur.execute("SELECT COUNT(*) FROM companies WHERE company_class != 'excluded' AND lat IS NOT NULL AND lng IS NOT NULL").fetchone()[0]
    with_dist = cur.execute("SELECT COUNT(*) FROM companies WHERE company_class != 'excluded' AND district IS NOT NULL AND district != ''").fetchone()[0]
    with_spec = cur.execute("SELECT COUNT(*) FROM companies WHERE company_class != 'excluded' AND specialty IS NOT NULL AND specialty != ''").fetchone()[0]
    with_careers = cur.execute("SELECT COUNT(*) FROM companies WHERE company_class != 'excluded' AND careers_url IS NOT NULL AND careers_url != ''").fetchone()[0]
    with_hub = cur.execute("SELECT COUNT(*) FROM companies WHERE company_class != 'excluded' AND hub_building IS NOT NULL AND hub_building != ''").fetchone()[0]
    with_hours = cur.execute("SELECT COUNT(*) FROM companies WHERE company_class != 'excluded' AND work_hours IS NOT NULL AND work_hours != ''").fetchone()[0]

    print("\n=== VERIFIED D1 REPLICA SUMMARY ===")
    print(f"Classes: {tot_by_cls} (Active={act_cnt})")
    print(f"Merged duplicates={len(merged_away_ids)} | Auto-excluded noise/dead={auto_excluded_existing} | Updated existing={updated_existing} | Inserted new verified={inserted_new}")
    print(f"New valid contacts added={new_contacts_added} | Quarantined to candidates_pending.csv={len(quarantined_pending)}")
    print(
        f"Active Quality ({act_cnt} companies):\n"
        f"  - Actionable (Phone/Email/Careers/Map): {with_actionable}/{act_cnt} ({with_actionable*100//max(1,act_cnt)}%)\n"
        f"  - Direct Phone or Email: {with_contact}/{act_cnt} ({with_contact*100//max(1,act_cnt)}%)\n"
        f"  - Map Coordinates (lat/lng): {with_coords}/{act_cnt} ({with_coords*100//max(1,act_cnt)}%)\n"
        f"  - District tagged: {with_dist}/{act_cnt} ({with_dist*100//max(1,act_cnt)}%)\n"
        f"  - Specialty populated: {with_spec}/{act_cnt} ({with_spec*100//max(1,act_cnt)}%)\n"
        f"  - Careers/ATS link: {with_careers} | Business Towers/Hubs: {with_hub} | Work Hours: {with_hours}"
    )
    print(f"SQL statements generated: {len(sql_statements)} -> {SYNC_SQL_PATH}")
    print(f"Final API usage: {base.format_usage_line()}")


if __name__ == "__main__":
    main()
