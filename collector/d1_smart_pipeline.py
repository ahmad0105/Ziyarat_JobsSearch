#!/usr/bin/env python3
"""
Ziyarat Data Intelligence Engine v6 (Approved 7-Gate Waterfall Pipeline)
- Single-command workflow: --auto-sync exports fresh D1 backup, runs 7-gate enrichment & discovery,
  verifies SQL in an in-memory SQLite replica, and safely syncs back to remote D1.
- Protects 100% of user activity (calls, visits, messages, interviews, cv_views),
  class_override=1 decisions, and edited_fields.
- Pure Tech & Developing Digital Agencies Only:
  * Removes non-tech Enterprise IT (banks, hospitals, retail, airlines, auto, aluminium, real estate)
    while keeping pure-tech leaders (e.g. Elm).
  * Keeps tech staffing/recruitment firms ONLY in Class B + access_type='remote_only' when they
    have an active Jeddah/Remote software job link.
  * Excludes hardware/repair/network shops, pure social-media/printing agencies, and training centers.
- Geography: Jeddah + KAUST/Thuwal + Makkah (e.g. Salla / Wadi Makkah) for field & outreach,
  plus Saudi tech companies advertising explicit Remote/Jeddah SWE roles tagged access_type='remote_only'.
- Contact Hygiene:
  * Cloudflare DoH MX validation (1.1.1.1) for corporate email domains ($0).
  * Footer agency email pollution guard (rejects foreign corporate email domains).
  * Keeps free emails (@gmail/@hotmail/...) as fallback ranked BEHIND corporate hr@/info@ emails.
  * Phone priority: mobile (+9665) -> landline Jeddah (+96612) -> unified (9200) -> toll_free (800).
- Two-Speed Decision-Maker Engine:
  * Speed 1 ($0): Crawls Home, /careers, /about, /team, /contact (robots.txt respected).
  * Speed 2 (cached Serper budget): Searches CTO / Tech Lead / Founder / HR for top Class A rows.
- Quarantines promising tech leads missing contacts as excluded with filter_reason='pending_contact:...'
  and exports them to collector/candidates_pending.csv so you can re-activate any lead from mobile.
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
import subprocess
import urllib.parse
import urllib.request
import urllib.robotparser
import uuid
from collections import Counter, defaultdict

import enrich_and_expand as base

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
GEOJSON_PATH = os.path.join(BASE_DIR, "jeddah_places.geojson")
SYNC_SQL_PATH = os.path.join(BASE_DIR, "d1_sync_batch.sql")

NOW = dt.datetime.now(dt.timezone.utc)
NOW_ISO = NOW.strftime("%Y-%m-%dT%H:%M:%SZ")

BAD_ASSET_URL_RE = re.compile(
    r"\.(?:css|js|mjs|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|pdf|zip|xml)(?:[?#]|$)|"
    r"cloudfront\.net/|/wp-content/|/wp-includes/|/assets/|bootstrap\.min",
    re.I,
)

FREE_EMAIL_DOMAINS = {
    "gmail.com", "googlemail.com", "hotmail.com", "outlook.com", "live.com",
    "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com",
}

DEAD_EMAIL_PREFIX_RE = re.compile(
    r"^(?:no-?reply|donotreply|do-not-reply|mailer-daemon|postmaster|webmaster|abuse|"
    r"privacy|legal|dpo|facebook|instagram|twitter|linkedin|example|test|admin@wix|"
    r"sentry|notifications?)@",
    re.I,
)

HIRING_EMAIL_PREFIX_RE = re.compile(
    r"^(?:hr|careers?|jobs?|talent|recruit\w*|hiring|cv|apply|people)@",
    re.I,
)

PARKED_OR_DEAD_RE = re.compile(
    r"sedoparking|hugedomains|afternic|dan\.com|bodis\.com|parkingcrew|"
    r"buy this domain|domain (?:is )?for sale|this domain may be for sale|"
    r"cgi-sys/suspendedpage\.cgi|account has been suspended|"
    r"coming soon.{0,60}godaddy|default web site page",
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
    "muqawil.org", "magicpin.com", "trustpilot.com", "provenexpert.com",
    "steelnetwork.me", "khalidfarhan.com", "easycarvan.com",
}

DIRECTORY_AND_NOISE_DOMAINS = set(base.NOISE_DOMAINS) | SHARED_OR_NON_CORP_DOMAINS | {
    "techbehemoths.com", "maps.yango.com", "yango.com", "expertini.com",
    "saudidirectory.net", "gludo.org", "absher.sa", "sabq.org", "okaz.com.sa",
    "maaal.com", "emarefa.net", "search.emarefa.net", "shogol.sa", "has.sa",
    "dxbhero.com", "metaintro.com", "elden.sa", "one.elden.sa", "impact46.sa",
    "svc.com.sa", "privatecapitalforum.com.sa", "jeddah.gov.sa", "uj.edu.sa",
    "dah.edu.sa", "fcit-ye.com", "sortlist.com", "themanifest.com",
    "designrush.com", "semrush.com", "bark.com", "upwork.com", "fiverr.com",
    "mostaql.com", "khamsat.com", "baims.com", "maroof.sa", "daleeli.com",
    "eyeofriyadh.com", "arabnews.com", "argaam.com", "zawya.com", "wamda.com",
    "magnitt.com", "wuzzuf.net", "forasna.com", "gulftalent.com", "akhtaboot.com",
    "jooble.org", "talent.com", "glassdoor.co.uk", "indeed.sa", "jobgether.com", "b8cdn.com",
    "nobleprog-ksa.com", "nobleprog.com", "glomacs.sa", "glomacs.com",
    "office-hub.com", "jeddhacityblog.com", "saudisigns.com", "midea.com",
    "mbt.midea.com", "kjee.sa", "aviation-horizons.com", "ary.fastnet.net.sa",
    "alrajhi-z.com", "amlakire.com", "masdaronline.com", "lucidmotors.com",
    "jasara.com.sa", "trigo-group.com", "fuku.com", "albaik.com", "panda.com.sa",
    "nahdi.sa", "bupa.com.sa", "savola.com", "bindawoodholding.com", "imc.med.sa",
    "alinma.com", "zahid.com", "sedco.com", "alahli.com", "tamergroup.com",
    "saudiatechnic.com", "flyadeal.com", "rsgt.com", "modernmills.com.sa",
    "daralriyadh.com", "emaarec.com", "maersk.com", "naghi.com", "mynaghi.com",
    "redseaint.com", "jec.sa", "hha.com.sa", "emiratesnbd.com.sa", "sans.com.sa",
}

PURE_TECH_ENTERPRISE_DOMAINS = {"elm.sa", "salla.com", "jeeny.me", "soum.sa", "lucidya.com", "resal.me", "sary.com"}

STAFFING_DOMAINS_OR_SLUGS = {
    "eram-talent", "eramtalent-1", "eramtalent.com", "provenarabia.com", "proven-sa",
    "rws", "rws.com", "black-grey", "hays.com", "michaelpage.ae", "robertwalters.com",
    "talentdimensionsconsulting", "menaconsultant", "jobsforhumanity",
}

STAFFING_NAME_RE = re.compile(
    r"eram talent|proven arabia|staffing|recruitment agency|headhunt|manpower|توظيف خارجي|تعهيد موارد بشرية|^rws$",
    re.I,
)

NON_HIRING_CATEGORIES = {
    "campus_building", "college_university", "government_office",
    "auto_parts_store", "b2b_surgical_appliances_and_supplies",
    "b2b_water_treatment_service", "machine_shop", "computer_coaching",
    "real_estate_service", "computer_store", "electronics_store",
    "computer_hardware_company", "it_service_and_computer_repair",
}

HARD_NOISE_NAME_RE = re.compile(
    r"كلية الحاسبات|faculty of computing|international school|مدرسة |أكاديمية |coding academy|"
    r"هيئة الاتصالات|مكاتب التسجيل والتفعيل|ابو سفيان لتركيب|مثبتات السرعة|شاشات السيارات|"
    r"medical equipment|surgical|water engineering|water tech|erp villa|"
    r"Al Khaleej Training|برنامج جدة التاريخية|جامعة جدة|university of jeddah|"
    r"صيانة جوال|كاميرات مراقبة|أحبار|تعبئة احبار|قرطاسية|مطبعة|لوحات اعلانية|خطاط|"
    r"فندق |hotel |elevator|escalator|مصاعد|aviation|طيران|training courses|training in jeddah|"
    r"دورات تدريبية|ملف عضو هيئة التدريس|أسبوع جدة للتقنية|"
    r"ألمنيوم|aluminium|الراجحي للألمنيوم|فنون البناء|عيون الوصول|أملاكي العقارية|عقارية|"
    r"auto care|tornado|reviews & ratings|كرفان|شاليهات|مقاولات بناء|سوبرماركت|مستشفى|"
    r"مصرف |بنك |بوبا العربية|صافولا|بن داود|البيك|زاهد|سدكو|النهدي|بنده|مجموعة تمر|"
    r"بوابة البحر الأحمر|المطاحن الحديثة|دار الرياض|إعمار المدينة|ميرسك|مايرسك|ناغي|"
    r"البحر الأحمر العالمية|جدة الاقتصادية|حاجي حسين علي رضا|خدمات الملاحة|جسارة|"
    r"food premium|setup your business|digital wings media|تقنية الشبكات|network.*trading|"
    r"computer diagnostic|azad tech|silvertech|afkarpro|wizzo|tunsi|amab|sultan technology|"
    r"future technology|مصدر \(masdar\)|لوسيد موتورز|osool integrated|^fuku$|^trigo$|^sihamco$",
    re.I,
)

# Pure social-media / signage / printing agencies without web/app/store dev signals
PURE_MEDIA_NOISE_RE = re.compile(
    r"للدعاية والاعلان|دعاية وإعلان|لوحة الألوان|تصميم جرافيك فقط|انتاج مرئي|تصوير فوتوغرافي|"
    r"outdoor signage|billboard|printing press|signage media|saudi signs",
    re.I,
)

DEV_AGENCY_PROOF_RE = re.compile(
    r"تطوير مواقع|تصميم مواقع|برمجة|متاجر|سلة|زد|تطبيقات|web\s*dev|app\s*dev|e-?commerce|"
    r"shopify|wordpress|woocommerce|ui\s*/?\s*ux|software|next\.js|react|vue|laravel|flutter|odoo|erp|saas",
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
    r"شركة تسويق إلكتروني في|وكالة تسويق رقمي في|نظام erp متكامل|موقع شاليهات|تواصل مع |"
    r"erp software jeddah|contact smart system|top web design company",
    re.I,
)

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
    "recruit", "candidate", "portal", "saudi-arabia", "jeddah", "alnaghigroupdemo",
    "emiratesnbd", "jasarapmc", "lucidmotors", "trigo", "fuku", "sihamco", "osool-1",
}

KNOWN_BRAND_FIXES = {
    "iwesabe.com": ("iWesabe (أي ويسابي ERP)", "https://www.iwesabe.com"),
    "smartsystem.sa": ("Smart System (سمارت سيستم Odoo)", "https://smartsystem.sa"),
    "masartech.sa": ("مسار تك (Masar Tech)", "https://masartech.sa"),
    "fresme.com": ("Fresme Digital Agency", "https://www.fresme.com"),
    "virtuenetz.com": ("VirtueNetz", "https://www.virtuenetz.com"),
    "bilytica.com": ("Bilytica", "https://www.bilytica.com"),
    "coreconcept.sa": ("Core Concept (المفهوم الأساسي)", "https://coreconcept.sa"),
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
    "toteel.com": ("توتيل (Toteel)", "https://toteel.com"),
    "stackzeno.com": ("Stackzeno", "https://stackzeno.com"),
    "uniquee-ws.com": ("Unique WS", "https://www.uniquee-ws.com"),
    "zoladigitalsolutions.com": ("Zola Digital Solutions", "https://zoladigitalsolutions.com"),
    "qalbtech.net.sa": ("قلب تك (Qalbtech)", "https://qalbtech.net.sa"),
    "mahampro.com.sa": ("مهام برو (Mahampro Odoo)", "https://www.mahampro.com.sa"),
    "techcorners.sa": ("تيك كورنرز (Techcorners)", "https://techcorners.sa"),
    "upscale-digital.com": ("Upscale Digital", "https://upscale-digital.com"),
}

KNOWN_ATS_SLUG_TO_COMPANY = {
    "salla": ("سلة (Salla - Makkah/Jeddah Tech)", "https://salla.com"),
    "lucidya": ("لوسيديا (Lucidya)", "https://lucidya.com"),
    "jeeny": ("جيني (Jeeny)", "https://jeeny.me"),
    "tajhr": ("تاج للموارد البشرية (Taj HR)", "https://tajhr.com"),
    "sohoby": ("سهوبي (Sohoby)", "https://sohoby.com"),
    "resal": ("رسالة (Resal)", "https://resal.me"),
    "raqmiyat": ("رقميات (Raqmiyat)", "https://raqmiyat.com"),
    "coorb": ("كورب (CoorB)", "https://coorb.com"),
    "proven-sa": ("بروفن العربية (Proven Arabia)", "https://provenarabia.com"),
    "horizontal": ("Horizontal Digital", "https://www.horizontaldigital.com"),
    "deliveryhero": ("Delivery Hero (HungerStation Tech)", "https://www.deliveryhero.com"),
    "soum": ("سوم (SOUM)", "https://soum.sa"),
}

# Tier 2 & Tier 3 High-Yield Pure-Tech Discovery Queries (Jeddah, KAUST/Thuwal, Makkah, Remote KSA)
V6_DISCOVERY_QUERIES = [
    # Tier 2: ZATCA e-invoicing approved software vendors in Jeddah / Makkah
    '("الفوترة الإلكترونية" OR "ZATCA" OR "Fatoora") ("مزود" OR "معتمد" OR "ERP") ("جدة" OR "Jeddah") site:.sa',
    # Tier 2: Salla & Zid app developers / agency partners
    '("apps.salla.sa" OR "شريك سلة" OR "شريك زد" OR "مطور تطبيقات سلة") ("جدة" OR "مكة" OR "Jeddah")',
    '("zid.sa" OR "تطوير تطبيقات" OR "تطوير متاجر") "سلة" "جدة" site:.sa',
    # Tier 3: KAUST / Blossom / Wadi Jeddah tech startups
    '("KAUST" OR "ثول" OR "وادي جدة" OR "Blossom") ("startup" OR "software" OR "AI" OR "SaaS") site:.sa',
    # Tier 1: Remote & Jeddah SWE roles on ATS portals
    'site:apply.workable.com ("Remote" OR "Jeddah") "Saudi Arabia" ("Software Engineer" OR "Full Stack" OR "Frontend" OR "Backend")',
    'site:jobs.lever.co OR site:boards.greenhouse.io "Saudi Arabia" ("Remote" OR "Jeddah") ("Software" OR "Engineer" OR "Developer")',
    'site:elevatus.io OR site:talentera.com ("جدة" OR "Jeddah" OR "مكة") ("Software" OR "Developer" OR "مطور" OR "مبرمج")',
    # Tier 5: Pure software / SaaS / web-app agencies in Jeddah business hubs
    '("شركة برمجيات" OR "تطوير البرمجيات") ("الروضة" OR "الشاطئ" OR "السلامة" OR "الحمراء") "جدة" site:.sa',
    '("Flutter" OR "React" OR "Next.js" OR "Laravel") ("Jeddah" OR "جدة") site:.sa',
    '"Odoo" ("Gold Partner" OR "Silver Partner" OR "شريك") "Jeddah" site:.sa',
]

GATED_HUB_KEYWORDS = re.compile(
    r"hq tower|headquarters business|برج المقر|king['’]?s?\s*road tower|برج طريق الملك|"
    r"servcorp|regus|the space|ذا سبيس|vibes|فايبز|white spaces|وايت سبيس|"
    r"wadi jeddah|وادي جدة|blossom|بلوسوم|emaar square|إعمار سكوير|kaust|ثول",
    re.I,
)

# Decision-maker extraction regexes (safe public HTML text only)
DM_ROLE_RE = re.compile(
    r"(?:CEO|CTO|Co-?Founder|Founder|Tech(?:nical)?\s+Lead|Engineering\s+Manager|"
    r"Head\s+of\s+(?:Engineering|Technology|IT|HR|People|Talent)|HR\s+Manager|"
    r"Talent\s+Acquisition|المؤسس|الشريك المؤسس|المدير التنفيذي|مدير التقنية|"
    r"مدير التطوير|مدير الموارد البشرية|مسؤول التوظيف)",
    re.I,
)

# In-process DNS MX cache (Cloudflare DoH 1.1.1.1)
_MX_CACHE: dict[str, bool] = {}


def check_domain_mx_doh(domain: str) -> bool:
    """Checks DNS MX record via Cloudflare DoH (free, fast, no external packages)."""
    d = (domain or "").strip().lower().removeprefix("www.")
    if not d or "." not in d:
        return False
    if d in FREE_EMAIL_DOMAINS:
        return True
    if d in _MX_CACHE:
        return _MX_CACHE[d]
    try:
        url = f"https://cloudflare-dns.com/dns-query?name={urllib.parse.quote(d)}&type=MX"
        req = urllib.request.Request(url, headers={"Accept": "application/dns-json", "User-Agent": base.USER_AGENT})
        with urllib.request.urlopen(req, timeout=3.5) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="ignore"))
            answers = data.get("Answer") or []
            has_mx = any(int(a.get("type") or 0) == 15 for a in answers)
            _MX_CACHE[d] = has_mx
            return has_mx
    except Exception:
        # Fail-open on transient network error so we never discard valid emails offline
        return True


def is_valid_saudi_phone(raw: str) -> str:
    return base.clean_saudi_phone(raw)


def phone_rank(phone: str) -> int:
    pt = base.classify_phone(phone)
    return {"mobile": 0, "landline": 1, "unified": 2, "toll_free": 3}.get(pt, 4)


def email_rank(email: str) -> int:
    el = email.lower()
    dom = el.split("@")[-1] if "@" in el else ""
    is_free = dom in FREE_EMAIL_DOMAINS
    if HIRING_EMAIL_PREFIX_RE.match(el) and not is_free:
        return 0
    if not is_free:
        return 1
    return 2


def root_registrable_domain(url_or_dom: str) -> str:
    dom = base.extract_domain(url_or_dom)
    if not dom:
        return ""
    for prefix in ("careers.", "jobs.", "career.", "apply.", "en.", "ar.", "portal.", "hr.", "apps."):
        if dom.startswith(prefix) and dom.count(".") >= 2:
            dom = dom[len(prefix):]
    return dom


def is_shared_or_noise_domain(dom: str) -> bool:
    if not dom:
        return True
    d = dom.lower().removeprefix("www.")
    if d.endswith(base.NOISE_DOMAIN_SUFFIXES) or re.search(r"\.(?:edu|gov|ac)\.[a-z]{2,3}$", d):
        return True
    if d in DIRECTORY_AND_NOISE_DOMAINS:
        return True
    for bad in DIRECTORY_AND_NOISE_DOMAINS:
        if d == bad or d.endswith("." + bad):
            return True
    if any(ats in d for ats in ("workable.com", "greenhouse.io", "lever.co", "elevatus.io", "talentera.com", "zohorecruit.", "bamboohr.com", "smartrecruiters.com", "oraclecloud.com", "successfactors.com")):
        return True
    return False


def clean_careers_url(url: str) -> str:
    u = (url or "").strip()
    if not u or not u.startswith(("http://", "https://")):
        return ""
    if BAD_ASSET_URL_RE.search(u):
        return ""
    return u


def is_staffing_company(name: str, dom: str, slug: str = "") -> bool:
    if slug and slug.lower() in STAFFING_DOMAINS_OR_SLUGS:
        return True
    if dom and dom.lower() in STAFFING_DOMAINS_OR_SLUGS:
        return True
    return bool(STAFFING_NAME_RE.search(name or ""))


def parse_ats_hit(url: str, title: str) -> tuple[str, str, str, str]:
    for ats_name, rx in ATS_HOST_PATTERNS:
        m = rx.search(url)
        if m:
            slug = m.group(1).strip().lower()
            if slug in ATS_GENERIC_SLUGS or len(slug) < 2:
                return ats_name, "", "", ""
            if slug in KNOWN_ATS_SLUG_TO_COMPANY:
                cname, cweb = KNOWN_ATS_SLUG_TO_COMPANY[slug]
                return ats_name, slug, cname, cweb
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


def resolve_ats_corporate_website(careers_url: str) -> str:
    """Attempts to extract employer's official corporate website from its ATS portal landing page."""
    if not careers_url or not careers_url.startswith("http"):
        return ""
    try:
        req = urllib.request.Request(careers_url, headers={"User-Agent": base.USER_AGENT})
        with urllib.request.urlopen(req, timeout=5) as resp:
            if "text/html" not in (resp.headers.get("Content-Type") or "").lower():
                return ""
            html = resp.read(110_000).decode("utf-8", errors="ignore")
    except Exception:
        return ""
    # Look for og:see_also or explicit homepage links not pointing to ATS / social
    for m in re.finditer(r'href=["\'](https?://[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:/[^"\']*)?)["\']', html, re.I):
        u = m.group(1).strip()
        rdom = root_registrable_domain(u)
        if not rdom or is_shared_or_noise_domain(rdom):
            continue
        if any(skip in rdom for skip in ("cloudfront", "amazonaws", "sentry", "w3.org", "googleapis", "gstatic", "googletagmanager", "fontawesome", "jsdelivr", "unpkg", "cookie", "onetrust", "intercom", "zendesk", "stripe")):
            continue
        return f"https://{rdom}"
    return ""


def extract_json_ld_org_name(html: str) -> str:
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
            ntype = str(node.get("@type") or "").lower()
            if ntype in ("organization", "localbusiness", "corporation", "softwareapplication", "professionalservice"):
                nm = str(node.get("name") or "").strip()
                if 2 <= len(nm) <= 45 and not GENERIC_PAGE_TITLE_RE.search(nm) and not base.SEO_TITLE_RE.search(nm):
                    return html_lib.unescape(nm)
            for v in node.values():
                if isinstance(v, (dict, list)):
                    stack.append(v)
    return ""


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


def extract_decision_maker_from_html(html: str) -> tuple[str, str]:
    """Conservative extraction of CTO/Founder/HR name + role from JSON-LD founder/employee or clean headings."""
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
            founder = node.get("founder")
            if isinstance(founder, list) and founder:
                founder = founder[0]
            if isinstance(founder, dict) and founder.get("name"):
                nm = str(founder["name"]).strip()
                if 3 <= len(nm) <= 45 and not re.search(r"company|ltd|llc|شركة", nm, re.I):
                    return nm, "Founder"
            if str(node.get("@type") or "").lower() == "person" and node.get("name") and node.get("jobTitle"):
                raw_jt = node["jobTitle"]
                jt = str(raw_jt[0] if isinstance(raw_jt, list) and raw_jt else raw_jt).strip()
                if DM_ROLE_RE.search(jt):
                    nm = str(node["name"]).strip()
                    if 3 <= len(nm) <= 45 and not re.search(r"tel:|mailto:|فضل|اضغط|اتصل", jt, re.I):
                        return nm, jt[:45]
            for v in node.values():
                if isinstance(v, (dict, list)):
                    stack.append(v)
    return "", ""


def build_specialty(row: dict) -> str:
    cat = (row.get("category") or "").strip().lower()
    name = f"{row.get('name_display') or ''} {row.get('name') or ''}".lower()
    stacks = [s.strip() for s in (row.get("detected_tech_stack") or "").split(",") if s.strip() and s.strip() != "Cloudflare"]

    if row.get("_is_staffing"):
        label = "توظيف تقني (عن بُعد)"
    elif "odoo" in name or "Odoo" in stacks or "erp" in name or "zatca" in name:
        label = "أنظمة ERP / Odoo وحلول أعمال"
    elif "fintech" in cat or "fintech" in name or "مالية" in name or "مدفوعات" in name:
        label = "تقنية مالية (FinTech)"
    elif "cyber" in name or "سيبراني" in name or "أمن معلومات" in name or "security" in name:
        label = "أمن سيبراني وحلول تقنية"
    elif any(k in name for k in ("سلة", "زد", "متاجر", "shopify", "e-commerce", "التجارة الإلكترونية")):
        label = "تطوير متاجر وتجارة إلكترونية"
    elif cat in ("marketing_agency", "internet_marketing_service", "advertising_agency", "b2b_advertising_and_marketing_service") or any(k in name for k in ("وكالة", "agency", "digital")):
        label = "وكالة رقمية وتطوير مواقع"
    elif cat == "web_designer" or any(k in name for k in ("تصميم مواقع", "تطوير مواقع", "web design", "ui/ux")):
        label = "تصميم وتطوير مواقع وتطبيقات"
    elif cat in ("software_development", "github_tech_org", "github_user_company") or any(k in name for k in ("برمج", "software", "تطبيقات", "apps", "saas")):
        label = "تطوير برمجيات وتطبيقات"
    elif cat == "tech_startup":
        label = "شركة تقنية ناشئة (Startup)"
    elif cat == "tech_hub":
        label = "حاضنة ومجمع أعمال تقني"
    else:
        label = "برمجيات وحلول رقمية"

    if stacks:
        return f"{label} · {', '.join(stacks[:3])}"
    return label


def filter_and_extract_clean_emails(html: str, corp_dom: str, existing_emails: list[str]) -> list[str]:
    """
    Extracts emails while blocking:
    - Dead prefixes (noreply@, facebook@, abuse@, etc.)
    - Footer agency pollution (emails belonging to a DIFFERENT corporate domain than corp_dom!)
    Keeps free emails (@gmail/@hotmail/...) as requested, ranked behind corporate emails.
    """
    clean_text = base.HTML_TAG_RE.sub(" ", base.SCRIPT_STYLE_RE.sub(" ", html))
    mailto_hits = re.findall(r'href=["\']mailto:([^"\'?#]+)', html, re.I)
    raw_candidates = list(existing_emails) + mailto_hits + base.EMAIL_RE.findall(clean_text)

    accepted = []
    seen = set()
    for em in raw_candidates:
        el = em.strip().lower().rstrip(".,;")
        if not el or "@" not in el or el in seen:
            continue
        if any(bd in el for bd in base.BAD_EMAIL_DOMAINS):
            continue
        if el.endswith((".png", ".jpg", ".svg", ".webp", ".gif", ".css", ".js")):
            continue
        if DEAD_EMAIL_PREFIX_RE.match(el):
            continue
        em_dom = root_registrable_domain(el.split("@")[-1])
        # Footer agency pollution guard: if we know the company's corporate domain, reject OTHER corporate domains!
        # Free emails (@gmail/@hotmail) are explicitly KEPT per user preference, ranked after corporate emails.
        if corp_dom and em_dom and em_dom not in FREE_EMAIL_DOMAINS and em_dom != corp_dom:
            # Allow brand substring match (e.g. smartsystem.sa -> smartsystem.com)
            c_root = corp_dom.split(".")[0]
            e_root = em_dom.split(".")[0]
            if len(c_root) >= 4 and (c_root in e_root or e_root in c_root):
                pass
            else:
                continue
        seen.add(el)
        accepted.append(el)

    accepted.sort(key=email_rank)
    return accepted[:4]


def polite_enrich_site_v6(row: dict) -> dict:
    """Fetches Home + sitemap + /contact + /careers + /about (max 4 small HTML pages, robots.txt respected)."""
    web = (row.get("website") or row.get("websites") or "").split("|")[0].strip()
    if not web:
        # Still try ATS landing page corporate website resolution if missing!
        if row.get("careers_url"):
            resolved = resolve_ats_corporate_website(row["careers_url"])
            if resolved:
                row["website"] = resolved
                row["domain"] = root_registrable_domain(resolved)
                web = resolved
            else:
                return row
        else:
            return row

    dom = base.extract_domain(web)
    rdom = root_registrable_domain(web)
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
        req_r = urllib.request.Request(origin + "/robots.txt", headers={"User-Agent": base.USER_AGENT})
        with urllib.request.urlopen(req_r, timeout=3.5) as rr:
            rp.parse(rr.read(50_000).decode("utf-8", errors="ignore").splitlines())
        if not rp.can_fetch(base.USER_AGENT, web):
            return row
    except Exception:
        pass

    html = ""
    try:
        req = urllib.request.Request(web, headers={"User-Agent": base.USER_AGENT})
        with urllib.request.urlopen(req, timeout=6) as resp:
            final_url = resp.geturl() or web
            if "text/html" not in (resp.headers.get("Content-Type") or "").lower():
                return row
            html = resp.read(180_000).decode("utf-8", errors="ignore")
            if final_url.startswith("https://") and web.startswith("http://"):
                row["website"] = f"https://{dom}"
    except Exception:
        # Mark dead/unreachable http:// sites gently without crashing
        if web.startswith("http://"):
            row["_site_dead"] = True
        return row

    # Parked / Suspended / For Sale Detector (Gate 1)
    if PARKED_OR_DEAD_RE.search(html[:35000]):
        row["_site_parked"] = True
        return row

    # Canonical Brand Name Extraction (Gate 4)
    cur_name = (row.get("name_display") or row.get("name") or "").strip()
    if rdom in KNOWN_BRAND_FIXES:
        cur_name = KNOWN_BRAND_FIXES[rdom][0]
    elif not cur_name or len(cur_name) <= 3 or GENERIC_PAGE_TITLE_RE.search(cur_name) or base.SEO_TITLE_RE.search(cur_name):
        jname = extract_json_ld_org_name(html)
        if jname:
            cur_name = jname
        else:
            og = base.OG_SITE_NAME_RE.search(html)
            if og:
                cand = html_lib.unescape(og.group(1)).strip()
                if 2 <= len(cand) <= 45 and not GENERIC_PAGE_TITLE_RE.search(cand) and not base.SEO_TITLE_RE.search(cand):
                    cur_name = cand
            if not cur_name or GENERIC_PAGE_TITLE_RE.search(cur_name):
                tm = re.search(r"<title[^>]*>(.*?)</title>", html, re.I | re.S)
                if tm:
                    raw_t = html_lib.unescape(re.sub(r"\s+", " ", tm.group(1))).strip()
                    parts = [p.strip() for p in re.split(r"\s[-|–—:]\s", raw_t) if p.strip()]
                    root_lbl = rdom.split(".")[0]
                    # Prefer part matching domain label!
                    brand_part = next((p for p in parts if root_lbl[:4] in p.lower().replace(" ", "") and 2 <= len(p) <= 42), "")
                    if brand_part and not GENERIC_PAGE_TITLE_RE.search(brand_part):
                        cur_name = brand_part
                    else:
                        for p in parts:
                            if 2 <= len(p) <= 42 and not GENERIC_PAGE_TITLE_RE.search(p) and not base.SEO_TITLE_RE.search(p):
                                cur_name = p
                                break
    if cur_name:
        row["name"] = cur_name
        row["name_display"] = cur_name

    # Tech stack, opening hours, SWE & dev-agency signals
    stacks = [name for name, rx in base.TECH_SIGNATURES if rx.search(html)]
    if stacks:
        existing_st = [s.strip() for s in (row.get("detected_tech_stack") or "").split(",") if s.strip()]
        row["detected_tech_stack"] = ", ".join(list(dict.fromkeys(existing_st + stacks))[:6])

    if not row.get("work_hours"):
        oh = extract_opening_hours_from_json_ld(html)
        if oh:
            row["work_hours"] = oh

    # Extract decision maker from JSON-LD on homepage
    dm_name, dm_role = extract_decision_maker_from_html(html)
    if dm_name and not row.get("_dm_name"):
        row["_dm_name"], row["_dm_role"] = dm_name, dm_role

    # Store clean careers / contact / about links from <a> tags ONLY
    contact_url = ""
    about_url = ""
    careers_page_url = ""
    for m in re.finditer(r'<a\b[^>]+href=["\']([^"\']+)["\']', html, re.I):
        href = m.group(1).strip()
        if not href or href.startswith(("#", "javascript:", "mailto:", "tel:")):
            continue
        full_u = urllib.parse.urljoin(web, href)
        if BAD_ASSET_URL_RE.search(full_u) or root_registrable_domain(full_u) != rdom:
            continue
        low_h = href.lower()
        if not careers_page_url and re.search(r"(?:career|jobs|join-us|hiring|وظائف|التوظيف)", low_h):
            careers_page_url = clean_careers_url(full_u)
            if careers_page_url and not row.get("careers_url"):
                row["careers_url"] = careers_page_url
                row["hiring_signal"] = "active"
        elif not contact_url and re.search(r"(?:contact|اتصل|تواصل)", low_h):
            contact_url = full_u
        elif not about_url and re.search(r"(?:/about|/team|من-نحن|فريق)", low_h):
            about_url = full_u

    if base.SWE_KEYWORD_RE.search(html):
        row["has_developers"] = "yes"
    if DEV_AGENCY_PROOF_RE.search(html):
        row["_has_dev_agency_proof"] = True

    # Collect HTML blob from Home + up to 3 useful internal pages (/contact, /careers, /about)
    html_blobs = [html]
    for sub_u in [contact_url, careers_page_url, about_url]:
        if not sub_u:
            continue
        # Skip unnecessary fetches if we already have everything
        if sub_u == contact_url and row.get("phones") and row.get("emails") and (row.get("lat") and row.get("lng")):
            continue
        if sub_u == about_url and row.get("_dm_name"):
            continue
        try:
            req_s = urllib.request.Request(sub_u, headers={"User-Agent": base.USER_AGENT})
            with urllib.request.urlopen(req_s, timeout=4.5) as resp_s:
                if "text/html" in (resp_s.headers.get("Content-Type") or "").lower():
                    sh = resp_s.read(140_000).decode("utf-8", errors="ignore")
                    html_blobs.append(sh)
                    if not row.get("work_hours"):
                        oh2 = extract_opening_hours_from_json_ld(sh)
                        if oh2:
                            row["work_hours"] = oh2
                    if not row.get("_dm_name"):
                        dn, dr = extract_decision_maker_from_html(sh)
                        if dn:
                            row["_dm_name"], row["_dm_role"] = dn, dr
        except Exception:
            continue

    combined = "\n".join(html_blobs)

    # Extract contacts (phones + JSON-LD + Maps iframe + WhatsApp + LinkedIn + ATS)
    base.extract_contacts_from_html(combined, row)
    row["careers_url"] = clean_careers_url(row.get("careers_url") or "")

    # Strictly filter emails against footer agency pollution & dead prefixes (keep free emails behind corporate!)
    cur_emails = [e.strip() for e in (row.get("emails") or "").split("|") if e.strip()]
    clean_em = filter_and_extract_clean_emails(combined, rdom, cur_emails)
    row["emails"] = " | ".join(clean_em)

    # Geography signals from site HTML
    if re.search(r"جدة|جده|jeddah|\+966\s*12|012\s*\d{3}|4030\d{6}", combined, re.I):
        row["_web_mentions_jeddah"] = True
    if re.search(r"kaust|thuwal|ثول|جامعة الملك عبدالله|مكة|مكه|makkah|wadi makkah|وادي مكة", combined, re.I):
        row["_web_mentions_nearby_hub"] = True
    if re.search(r"\bremote\b|عن\s*ب[ُ]?عد|work from home", combined, re.I) and row.get("careers_url"):
        row["_web_mentions_remote_job"] = True

    if not row.get("floor_suite") and row.get("address"):
        row["floor_suite"] = base.extract_floor_suite(row.get("address") or "")
    if not row.get("hub_building"):
        row["hub_building"] = base.infer_hub_building(row.get("address") or "", str(row.get("lat") or ""), str(row.get("lng") or ""))
    if not row.get("district"):
        row["district"] = base.infer_district(row.get("address") or "", str(row.get("lat") or ""), str(row.get("lng") or ""))

    return row


def serper_search_cached(query: str, raw_cache: dict, serper_key: str, hl: str = "ar") -> tuple[dict, bool]:
    cache_key = f"serper_v2:{query}"
    if cache_key in raw_cache and isinstance(raw_cache[cache_key], dict):
        return raw_cache[cache_key], False
    if query in raw_cache and isinstance(raw_cache[query], list):
        return {"organic": [{"title": h[0], "link": h[1], "snippet": h[2]} for h in raw_cache[query]]}, False
    if not serper_key:
        return {}, False

    body = json.dumps({"q": query, "gl": "sa", "hl": hl, "num": 10}).encode("utf-8")
    req = urllib.request.Request(
        "https://google.serper.dev/search",
        data=body,
        headers={"Content-Type": "application/json", "X-API-KEY": serper_key, "User-Agent": base.USER_AGENT},
    )
    ctx = ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=15, context=ctx) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="ignore"))
    compact = {
        "knowledgeGraph": data.get("knowledgeGraph") or {},
        "places": (data.get("places") or [])[:3],
        "organic": [
            {"title": r.get("title") or "", "link": r.get("link") or "", "snippet": r.get("snippet") or ""}
            for r in (data.get("organic") or [])[:10]
        ],
    }
    raw_cache[cache_key] = compact
    base.bump_usage("serper", 1)
    return compact, True


def search_decision_maker_cached(row: dict, raw_cache: dict, serper_key: str) -> bool:
    """Speed 2: 1 cached Serper search for CTO / Tech Lead / Founder / HR on top Class A companies."""
    name = (row.get("name_display") or "").strip()
    clean_n = re.sub(r"\s*\([^)]*\)", "", name).replace("||", " ").strip()
    if len(clean_n) < 3:
        return False
    query = f'"{clean_n}" (CTO OR Founder OR "Tech Lead" OR "HR Manager" OR "المؤسس" OR "مدير التقنية") جدة'
    try:
        data, spent = serper_search_cached(query, raw_cache, serper_key, hl="ar")
    except Exception:
        return False

    for org in (data.get("organic") or [])[:5]:
        title = (org.get("title") or "").strip()
        snippet = (org.get("snippet") or "").strip()
        # Look for "Name - Role at Company" patterns legally from search snippet (never scrapes LinkedIn!)
        m = re.search(r"^([A-Za-z][A-Za-z .'-]{3,34}|[\u0600-\u06ff]{2,15}\s+[\u0600-\u06ff]{2,18})\s*[-–|]\s*([^|–-]{3,42})", title)
        if m:
            person = m.group(1).strip()
            role = m.group(2).strip()
            if DM_ROLE_RE.search(role) and not re.search(r"jeddah|saudi|linkedin|company|شركة|جدة|careers|jobs", person, re.I):
                row["_dm_name"] = person
                row["_dm_role"] = role[:45]
                break
        if DM_ROLE_RE.search(snippet) and not row.get("_dm_name"):
            mr = DM_ROLE_RE.search(snippet)
            if mr and ("جدة" in snippet or "jeddah" in snippet.lower() or clean_n.lower()[:4] in snippet.lower()):
                row["_dm_role"] = mr.group(0)[:45]
    return spent


def extract_discovery_candidates(hits: list[tuple[str, str, str]], source_tag: str) -> list[dict]:
    cands = []
    for title, url, snippet in hits:
        url, title, snippet = (url or "").strip(), (title or "").strip(), (snippet or "").strip()
        if not url or BAD_ASSET_URL_RE.search(url):
            continue
        blob = f"{title} {snippet} {url}"
        low = blob.lower()
        if base.NOISE_TEXT_RE.search(blob) or HARD_NOISE_NAME_RE.search(title):
            continue
        is_geo_hit = any(k in low for k in ("jeddah", "جدة", "جده", "kaust", "ثول", "مكة", "makkah", "4030", "remote"))
        if not is_geo_hit:
            continue

        ats_name, slug, ats_co_name, ats_co_web = parse_ats_hit(url, title)
        if ats_name:
            if not slug:
                continue
            staff = is_staffing_company(ats_co_name, "", slug)
            cands.append({
                "class": "B" if staff else "A",
                "name": ats_co_name,
                "name_display": ats_co_name,
                "category": "tech_staffing" if staff else "software_development",
                "phones": "",
                "emails": "",
                "website": ats_co_web,
                "domain": root_registrable_domain(ats_co_web) if ats_co_web else "",
                "address": "جدة" if ("jeddah" in low or "جدة" in low) else "السعودية (عن بُعد)",
                "careers_url": clean_careers_url(url),
                "ats_platform": ats_name,
                "has_developers": "yes",
                "hiring_signal": "active",
                "access_type": "remote_only" if (staff or "remote" in low) else "unknown",
                "source_type": source_tag,
                "source_url": url,
                "source_id": f"ats:{ats_name.lower().replace(' ', '_')}:{slug}",
                "_is_staffing": staff,
                "_web_mentions_remote_job": "remote" in low,
                "_web_mentions_jeddah": ("jeddah" in low or "جدة" in low or "جده" in low),
                "_web_mentions_nearby_hub": ("kaust" in low or "ثول" in low or "مكة" in low or "makkah" in low),
                "confidence": "0.85",
            })
            continue

        dom = root_registrable_domain(url)
        if not dom or is_shared_or_noise_domain(dom):
            continue
        low_path = urllib.parse.urlparse(url).path.lower()
        is_career = any(k in low_path for k in ("/career", "/jobs", "/join", "/hiring")) or url.lower().startswith("https://careers.")
        if any(k in low_path for k in ("/blog/", "/blogs/", "/article/", "/archives/", "/news/", "/speaker/", "/event/")) and not is_career:
            continue

        brand = KNOWN_BRAND_FIXES[dom][0] if dom in KNOWN_BRAND_FIXES else base.clean_search_title(title, dom)
        if GENERIC_PAGE_TITLE_RE.search(brand) or len(brand) <= 2:
            brand = dom.split(".")[0].replace("-", " ").title()
        pm = base.PHONE_RAW_RE.search(snippet)
        ph = is_valid_saudi_phone(pm.group(0)) if pm else ""
        cr_m = base.JEDDAH_CR_RE.search(snippet)
        cands.append({
            "class": "A" if is_career else "B",
            "name": brand,
            "name_display": brand,
            "category": "software_development" if is_career else "search_discovery",
            "phones": ph,
            "emails": "",
            "website": KNOWN_BRAND_FIXES[dom][1] if dom in KNOWN_BRAND_FIXES else f"https://{dom}",
            "domain": dom,
            "cr_number": cr_m.group(1) if cr_m else "",
            "district": base.infer_district(blob, "", ""),
            "hub_building": base.infer_hub_building(blob, "", ""),
            "address": "جدة" if ("jeddah" in low or "جدة" in low) else "السعودية",
            "careers_url": clean_careers_url(url) if is_career else "",
            "has_developers": "yes" if is_career else "unknown",
            "hiring_signal": "active" if is_career else "unknown",
            "source_type": source_tag,
            "source_url": url,
            "source_id": f"domain:{dom}",
            "_web_mentions_jeddah": ("jeddah" in low or "جدة" in low or "جده" in low),
            "_web_mentions_nearby_hub": ("kaust" in low or "ثول" in low or "مكة" in low or "makkah" in low),
            "_web_mentions_remote_job": ("remote" in low and is_career),
            "confidence": "0.78" if is_career else "0.70",
        })
    return cands


def compute_v6_fit_score(row: dict) -> tuple[int, str]:
    """Approved v6 Fit Score (0-100): Hiring 35 + Engineering 30 + Channels 20 + Field 15."""
    score = 0
    reasons = []
    if row.get("careers_url"):
        score += 25
        reasons.append("careers+25")
    if row.get("ats_platform"):
        score += 10
        reasons.append("ats+10")

    stacks = {s.strip() for s in (row.get("detected_tech_stack") or "").split(",") if s.strip()}
    if row.get("has_developers") == "yes" or row.get("source_type") in ("github_api", "github_user_company") or str(row.get("has_mobile_app")) in ("1", "yes", "True"):
        score += 15
        reasons.append("eng_proof+15")
    if stacks & base.REAL_ENGINEERING_STACKS:
        score += 15
        reasons.append("eng_stack+15")
    elif "WordPress" in stacks and not row.get("careers_url") and row.get("has_developers") != "yes":
        score -= 25
        reasons.append("wp_only-25")

    phones = [p.strip() for p in (row.get("phones") or "").split("|") if p.strip()]
    emails = [e.strip() for e in (row.get("emails") or "").split("|") if e.strip()]
    has_mobile = any(base.classify_phone(p) == "mobile" for p in phones)
    has_hr_email = any(email_rank(e) == 0 for e in emails)
    if has_mobile or has_hr_email or row.get("whatsapp_url"):
        score += 20
        reasons.append("direct_ch+20")
    elif phones or emails:
        score += 10
        reasons.append("ch+10")

    if row.get("hub_building") or (row.get("lat") and row.get("lng")):
        score += 10
        reasons.append("map_or_hub+10")
    if row.get("district") or row.get("work_hours"):
        score += 5
        reasons.append("field_info+5")

    return max(0, min(100, score)), " ".join(reasons)


def infer_access_type(row: dict) -> str:
    if row.get("_is_staffing"):
        return "remote_only"
    if row.get("_is_remote_only"):
        return "remote_only"
    hub_blob = f"{row.get('hub_building') or ''} {row.get('address') or ''}"
    if GATED_HUB_KEYWORDS.search(hub_blob):
        return "appointment_only"
    if row.get("lat") and row.get("lng"):
        return "open"
    if row.get("careers_url") and not (row.get("lat") and row.get("lng")):
        return "remote_only"
    return row.get("access_type") or "unknown"


def evaluate_seven_gates(row: dict) -> tuple[str, str]:
    """
    Returns (verdict, reason):
      verdict in ('pass_A', 'pass_B', 'pending_contact', 'exclude')
    """
    name = (row.get("name_display") or row.get("name") or "").strip()
    cat = (row.get("category") or "").strip()
    web = (row.get("website") or row.get("websites") or "").strip()
    dom = root_registrable_domain(web) if web else (row.get("domain") or "").strip()
    slug = (row.get("_ats_slug") or "").strip().lower()
    is_pure_tech_giant = dom in PURE_TECH_ENTERPRISE_DOMAINS

    # Gate 1: Domain purity + parked/dead check
    if not name or len(name) < 2:
        return "exclude", "gate1:empty_name"
    if row.get("_site_parked"):
        return "exclude", "gate1:parked_domain"
    if dom and dom in DIRECTORY_AND_NOISE_DOMAINS and not is_pure_tech_giant:
        return "exclude", f"gate1:noise_domain:{dom}"
    if row.get("_site_dead") and not row.get("phones") and not row.get("emails") and not row.get("careers_url"):
        return "exclude", "gate1:dead_site_no_contact"

    # Gate 2: Pure-Tech & Anti-Staffing Gate
    if not is_pure_tech_giant:
        if cat == "enterprise_it":
            return "exclude", "gate2:non_tech_enterprise"
        if HARD_NOISE_NAME_RE.search(name):
            return "exclude", "gate2:non_tech_or_hardware"
        if cat in NON_HIRING_CATEGORIES:
            return "exclude", f"gate2:excluded_category:{cat}"
        if PURE_MEDIA_NOISE_RE.search(name) and not row.get("_has_dev_agency_proof") and not DEV_AGENCY_PROOF_RE.search(name):
            return "exclude", "gate2:pure_media_no_dev"

    # Tech Staffing check (user decision: keep ONLY with active Jeddah/Remote SWE link as Class B + remote_only)
    staff = is_staffing_company(name, dom, slug)
    if staff:
        row["_is_staffing"] = True
        if not clean_careers_url(row.get("careers_url") or ""):
            return "exclude", "gate2:staffing_no_active_job"

    # Gate 3: Geography (Jeddah + KAUST/Thuwal + Makkah + Saudi Remote SWE jobs)
    has_jeddah_or_nearby_coords = False
    try:
        if row.get("lat") not in (None, "") and row.get("lng") not in (None, ""):
            lat, lng = float(row["lat"]), float(row["lng"])
            # Includes Jeddah (21.2-21.92), Makkah (~21.42, 39.82), and KAUST/Thuwal (~22.31, 39.10)
            if (21.20 <= lat <= 22.42 and 38.95 <= lng <= 40.00):
                has_jeddah_or_nearby_coords = True
            else:
                return "exclude", f"gate3:coords_outside_western_region:{lat:.2f},{lng:.2f}"
    except (TypeError, ValueError):
        pass

    phones = [p.strip() for p in (row.get("phones") or "").split("|") if p.strip()]
    has_jeddah_landline = any(p.startswith("+96612") for p in phones)
    has_other_city_landline_only = bool(phones) and all(re.match(r"^\+9661[13467]", p) for p in phones)
    has_jeddah_cr = str(row.get("cr_number") or "").startswith("4030")
    has_geo_proof = (
        has_jeddah_or_nearby_coords
        or has_jeddah_landline
        or has_jeddah_cr
        or bool(row.get("district"))
        or bool(row.get("hub_building"))
        or bool(row.get("_web_mentions_jeddah"))
        or bool(row.get("_web_mentions_nearby_hub"))
        or any(k in (row.get("address") or "").lower() for k in ("جدة", "jeddah", "مكة", "makkah", "kaust", "ثول"))
    )
    has_remote_swe = bool(row.get("_web_mentions_remote_job")) and bool(row.get("careers_url"))

    if has_other_city_landline_only and not has_jeddah_or_nearby_coords and not row.get("district") and not has_remote_swe:
        return "exclude", "gate3:out_of_jeddah_seo"
    if not has_geo_proof and not has_remote_swe:
        return "exclude", "gate3:no_jeddah_signal"
    if not has_geo_proof and has_remote_swe:
        row["_is_remote_only"] = True

    # Gate 4: Generic uncleaned title check
    if GENERIC_PAGE_TITLE_RE.search(name) and not dom:
        return "exclude", "gate4:generic_title_no_domain"

    # Gate 6: Actionability Gate (pending_contact if promising tech company in Jeddah lacks channels!)
    emails = [e.strip() for e in (row.get("emails") or "").split("|") if e.strip()]
    careers = clean_careers_url(row.get("careers_url") or "")
    has_direct_channel = bool(phones or emails or careers)
    has_hub_walkin = bool(row.get("hub_building"))
    if not has_direct_channel and not has_hub_walkin:
        return "pending_contact", "pending_contact:no_phone_email_careers"

    if staff:
        return "pass_B", "staffing_tech_remote"

    # Tier Assignment
    score = int(row.get("fit_score") or 0)
    stacks = {s.strip() for s in (row.get("detected_tech_stack") or "").split(",") if s.strip()}
    has_eng = (
        bool(careers)
        or bool(row.get("ats_platform"))
        or row.get("has_developers") == "yes"
        or str(row.get("has_mobile_app")) in ("1", "yes", "True")
        or bool(stacks & base.REAL_ENGINEERING_STACKS)
        or cat in ("software_development", "tech_startup", "fintech_saudi")
    )
    if has_eng and score >= 40:
        return "pass_A", "ok"
    if score >= 50:
        return "pass_A", "ok"
    return "pass_B", "ok"


def sql_lit(v) -> str:
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, (int, float)):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


def split_bilingual_name(display_name: str, existing_ar: str | None, existing_en: str | None) -> tuple[str | None, str | None]:
    na, ne = existing_ar or None, existing_en or None
    paren = re.search(r"\(([^)]+)\)", display_name)
    main = re.sub(r"\([^)]*\)", "", display_name).strip()
    if main:
        if re.search(r"[\u0600-\u06ff]", main):
            na = na or main
        else:
            ne = ne or main
    if paren:
        p = paren.group(1).strip()
        if re.search(r"^[A-Za-z0-9\s.&'-]{2,45}$", p):
            ne = ne or p
        elif re.search(r"[\u0600-\u06ff]", p):
            na = na or p
    return na, ne


def main():
    base.load_dotenv(base.ENV_PATH)
    parser = argparse.ArgumentParser(description="Ziyarat Data Intelligence Engine v6 (7-Gate Waterfall)")
    parser.add_argument("--backup", default=os.path.join(ROOT_DIR, "backup-20270101.sql"), help="D1 SQL backup path")
    parser.add_argument("--discover-budget", type=int, default=10, help="Max Serper credits for Tier 1-3 discovery")
    parser.add_argument("--dm-budget", type=int, default=20, help="Max Serper credits for Class A decision makers")
    parser.add_argument("--auto-sync", action="store_true", help="Export fresh D1 backup, run engine, and apply SQL to remote D1")
    args = parser.parse_args()

    backup_path = args.backup
    if args.auto_sync:
        ts = dt.datetime.now().strftime("%Y%m%d-%H%M")
        backup_path = os.path.join(ROOT_DIR, f"backup-{ts}.sql")
        print(f"[Auto-Sync] Exporting live D1 backup to {backup_path}...")
        env = dict(os.environ)
        env["PATH"] = f"/opt/homebrew/bin:{env.get('PATH', '')}"
        subprocess.run(
            ["npx", "wrangler", "d1", "export", "ziyarat-db", "--remote", "-y", f"--output={backup_path}"],
            cwd=ROOT_DIR,
            env=env,
            check=True,
        )

    serper_key = os.environ.get("SERPER_API_KEY", "").strip()
    raw_cache = base.load_json(base.RAW_CACHE_PATH, {})
    credits_spent = 0

    print(f"=== Ziyarat Data Intelligence Engine v6 ===\nInitial usage: {base.format_usage_line()}")

    con = sqlite3.connect(":memory:")
    con.row_factory = sqlite3.Row
    with open(backup_path, "r", encoding="utf-8") as f:
        con.executescript(f.read())
    cur = con.cursor()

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

    # Step 1: Normalize & hydrate existing rows + clean ATS/brand/shared domains
    for c in companies_db:
        cid = c["id"]
        cts = contacts_by_co[cid]
        c["phones"] = " | ".join(x["value"] for x in cts if x["contact_type"] == "phone")
        c["emails"] = " | ".join(x["value"] for x in cts if x["contact_type"] == "email")
        c["careers_url"] = clean_careers_url(c.get("careers_url") or "")

        surl = (c.get("source_url") or "").strip()
        web = (c.get("website") or "").strip()
        for check_u in (surl, web):
            ats_name, slug, ats_cname, ats_cweb = parse_ats_hit(check_u, c.get("name_display") or "")
            if ats_name and slug:
                c["_ats_slug"] = slug
                c["ats_platform"] = c.get("ats_platform") or ats_name
                if not c["careers_url"]:
                    c["careers_url"] = clean_careers_url(check_u)
                if ats_cweb and not c.get("website"):
                    c["website"] = ats_cweb
                    c["domain"] = root_registrable_domain(ats_cweb)
                if ats_cname and (GENERIC_PAGE_TITLE_RE.search(c.get("name_display") or "") or len(c.get("name_display") or "") <= 3):
                    c["name_display"] = ats_cname
                break

        rdom = root_registrable_domain(c.get("website") or c.get("domain") or "")
        if rdom in KNOWN_BRAND_FIXES:
            c["name_display"], c["website"] = KNOWN_BRAND_FIXES[rdom]
            c["domain"] = rdom
        elif rdom and is_shared_or_noise_domain(rdom) and rdom not in PURE_TECH_ENTERPRISE_DOMAINS:
            c["domain"] = rdom  # keep temporarily so Gate 1 catches muqawil.org / magicpin.com!

    # Step 2: Run v6 polite crawler on active non-excluded sites missing stack/hours/emails/DM/brand
    to_crawl = [
        c for c in companies_db
        if c["company_class"] != "excluded"
        and (
            (c.get("website") and not is_shared_or_noise_domain(root_registrable_domain(c["website"])))
            or (c.get("careers_url") and not c.get("website"))
        )
        and (
            not c.get("detected_tech_stack")
            or not c.get("emails")
            or not c.get("work_hours")
            or not c.get("website")
            or (c.get("website") or "").startswith("http://")
            or GENERIC_PAGE_TITLE_RE.search(c.get("name_display") or "")
        )
        and root_registrable_domain(c.get("website") or "") not in DIRECTORY_AND_NOISE_DOMAINS
    ]
    print(f"[Waterfall Step 2] Crawling {len(to_crawl)} tech websites (Home/Contact/Careers/About + parked check)...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=20) as ex:
        list(ex.map(polite_enrich_site_v6, to_crawl))

    # Step 3: DNS MX verification via Cloudflare DoH on corporate email domains ($0)
    unique_em_doms = set()
    for c in companies_db:
        if c["company_class"] == "excluded":
            continue
        for em in (c.get("emails") or "").split("|"):
            em = em.strip().lower()
            if "@" in em:
                ed = em.split("@")[-1]
                if ed not in FREE_EMAIL_DOMAINS:
                    unique_em_doms.add(ed)
    print(f"[Waterfall Step 3] Verifying DNS MX records for {len(unique_em_doms)} corporate domains via Cloudflare DoH...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:
        list(ex.map(check_domain_mx_doh, list(unique_em_doms)))

    # Step 4: Tier 1-3 Discovery Queries (ZATCA / Salla / Zid / KAUST / Blossom / Remote KSA)
    raw_discovered: list[dict] = []
    disc_credits = 0
    for q in V6_DISCOVERY_QUERIES:
        ck = f"serper_v2:{q}"
        if ck not in raw_cache and q not in raw_cache and disc_credits >= args.discover_budget:
            continue
        try:
            data, spent = serper_search_cached(q, raw_cache, serper_key, hl="ar")
            if spent:
                disc_credits += 1
                credits_spent += 1
            hits = [(r.get("title") or "", r.get("link") or "", r.get("snippet") or "") for r in (data.get("organic") or [])]
            raw_discovered.extend(extract_discovery_candidates(hits, "v6_discovery"))
        except Exception as e:
            print(f"  [Discovery Error] {q}: {e}")

    # Deduplicate discovered against ALL existing rows
    seen_doms = {root_registrable_domain(c.get("website") or c.get("domain") or "") for c in companies_db if root_registrable_domain(c.get("website") or c.get("domain") or "")}
    seen_names = {base.normalize_text(c.get("name_display") or "") for c in companies_db if c.get("name_display")}
    seen_sids = {c.get("source_id") for c in companies_db if c.get("source_id")}
    unique_new: list[dict] = []
    for cand in raw_discovered:
        d = cand.get("domain") or ""
        n = base.normalize_text(cand.get("name_display") or "")
        s = cand.get("source_id") or ""
        if (s and s in seen_sids) or (d and d in seen_doms) or (len(n) >= 4 and n in seen_names):
            continue
        unique_new.append(cand)
        if s: seen_sids.add(s)
        if d: seen_doms.add(d)
        if len(n) >= 4: seen_names.add(n)

    print(f"[Waterfall Step 4] Enriching {len(unique_new)} new v6 candidates (discovery credits spent: {disc_credits})...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:
        unique_new = list(ex.map(polite_enrich_site_v6, unique_new))

    # Step 5: Two-Speed Decision Maker Search (top Class A lacking owner_name)
    existing_dm_co_ids = {ct["company_id"] for ct in contacts_db if (ct.get("owner_name") or "").strip()}
    dm_candidates = [
        c for c in companies_db
        if c["company_class"] == "A"
        and c["id"] not in existing_dm_co_ids
        and not c.get("_dm_name")
        and root_registrable_domain(c.get("website") or c.get("domain") or "") not in DIRECTORY_AND_NOISE_DOMAINS
        and not HARD_NOISE_NAME_RE.search(c.get("name_display") or "")
    ]
    dm_candidates.sort(key=lambda r: -(int(r.get("fit_score") or 0)))
    dm_credits = 0
    for c in dm_candidates:
        if dm_credits >= args.dm_budget:
            break
        spent = search_decision_maker_cached(c, raw_cache, serper_key)
        if spent:
            dm_credits += 1
            credits_spent += 1

    base.save_json(base.RAW_CACHE_PATH, raw_cache)
    print(f"[Waterfall Step 5] Decision-maker search spent {dm_credits} credits (total new credits: {credits_spent}).")

    # Step 6: Evaluate ALL 7 Gates & Build SQL Statements
    stats = Counter()
    pending_csv_rows: list[dict] = []

    for c in companies_db:
        cid = c["id"]
        if c["company_class"] == "excluded":
            continue
        is_protected = (cid in act_ids) or (int(c.get("class_override") or 0) == 1)
        edited_set = set()
        try:
            edited_set = set(json.loads(c.get("edited_fields") or "[]"))
        except Exception:
            pass

        # Clean emails with MX check (drop corporate emails ONLY if MX definitively False)
        raw_ems = [e.strip().lower() for e in (c.get("emails") or "").split("|") if "@" in e]
        clean_ems = []
        for em in raw_ems:
            if DEAD_EMAIL_PREFIX_RE.match(em):
                continue
            ed = em.split("@")[-1]
            if ed not in FREE_EMAIL_DOMAINS and _MX_CACHE.get(ed) is False:
                stats["mx_dropped_emails"] += 1
                continue
            if em not in clean_ems:
                clean_ems.append(em)
        clean_ems.sort(key=email_rank)
        c["emails"] = " | ".join(clean_ems)

        score, s_reason = compute_v6_fit_score(c)
        c["fit_score"] = score
        c["score_reason"] = s_reason

        verdict, reason = evaluate_seven_gates(c)

        if verdict in ("exclude", "pending_contact") and not is_protected:
            stats[verdict] += 1
            fr = reason if reason.startswith("pending_contact:") else f"v6:{reason}"
            extra_clear = ", lat = NULL, lng = NULL, coords_source = NULL" if verdict == "exclude" and c.get("coords_source") == "google_places" else ""
            sql_statements.append(
                f"UPDATE companies SET company_class = 'excluded', filter_reason = {sql_lit(fr)}{extra_clear}, updated_at = {sql_lit(NOW_ISO)} WHERE id = {sql_lit(cid)} AND class_override = 0;"
            )
            if verdict == "pending_contact":
                pending_csv_rows.append({**c, "filter_reason": fr})
            continue

        # Passing active company (or protected user row)
        next_cls = c["company_class"]
        if not is_protected and "company_class" not in edited_set:
            next_cls = "A" if verdict == "pass_A" else "B"
        next_access = c.get("access_type") or "unknown"
        if "access_type" not in edited_set:
            next_access = infer_access_type(c)
        next_spec = c.get("specialty")
        if "specialty" not in edited_set:
            next_spec = build_specialty(c)

        nd = (c.get("name_display") or "").strip()
        na, ne = split_bilingual_name(nd, c.get("name_ar"), c.get("name_en"))
        nn_parts = []
        for p in (na, ne, nd):
            np = base.normalize_text(p or "")
            if np and np not in nn_parts:
                nn_parts.append(np)
        name_norm = " ".join(nn_parts) or base.normalize_text(nd)

        rdom = root_registrable_domain(c.get("website") or "") or None
        if rdom and rdom in DIRECTORY_AND_NOISE_DOMAINS and rdom not in PURE_TECH_ENTERPRISE_DOMAINS:
            rdom = None
            c["website"] = None

        upd = [
            ("name_display", nd),
            ("name_ar", na),
            ("name_en", ne),
            ("company_class", next_cls),
            ("access_type", next_access),
            ("specialty", next_spec),
            ("website", c.get("website") or None),
            ("domain", rdom),
            ("work_hours", c.get("work_hours") or None),
            ("careers_url", clean_careers_url(c.get("careers_url") or "") or None),
            ("ats_platform", c.get("ats_platform") or None),
            ("detected_tech_stack", c.get("detected_tech_stack") or None),
            ("fit_score", int(score)),
            ("score_reason", s_reason or None),
            ("district", c.get("district") or None),
            ("hub_building", c.get("hub_building") or None),
            ("floor_suite", c.get("floor_suite") or None),
            ("linkedin_url", c.get("linkedin_url") or None),
            ("whatsapp_url", c.get("whatsapp_url") or None),
            ("cr_number", c.get("cr_number") or None),
        ]
        cols_sql = []
        for col, val in upd:
            if col in edited_set:
                continue
            if col == "company_class" and is_protected:
                continue
            cols_sql.append(f"{col} = {sql_lit(val)}")
        if not any(k in edited_set for k in ("name_display", "name_ar", "name_en")):
            cols_sql.append(f"name_normalized = {sql_lit(name_norm)}")
        cols_sql.append(f"updated_at = {sql_lit(NOW_ISO)}")
        sql_statements.append(f"UPDATE companies SET {', '.join(cols_sql)} WHERE id = {sql_lit(cid)};")
        stats[f"kept_{next_cls}"] += 1

        # Reorder is_primary on existing phones (mobile -> landline -> 9200) and emails (hr corporate -> corporate -> free)
        existing_cts = contacts_by_co[cid]
        ex_phones = [x for x in existing_cts if x["contact_type"] == "phone"]
        if ex_phones:
            ex_phones.sort(key=lambda x: phone_rank(x["value"]))
            best_p_id = ex_phones[0]["id"]
            sql_statements.append(f"UPDATE company_contacts SET is_primary = CASE WHEN id = {sql_lit(best_p_id)} THEN 1 ELSE 0 END WHERE company_id = {sql_lit(cid)} AND contact_type = 'phone';")

        # Save new valid contacts & attach discovered decision maker (never overwriting existing owner_name!)
        ex_ph_set = {x["value"] for x in ex_phones}
        for p in (c.get("phones") or "").split("|"):
            vp = is_valid_saudi_phone(p.strip())
            if vp and vp not in ex_ph_set:
                ex_ph_set.add(vp)
                sql_statements.append(
                    f"INSERT OR IGNORE INTO company_contacts (id, company_id, contact_type, value, phone_type, is_primary, source_type, fetched_at, created_at, updated_at) "
                    f"VALUES ({sql_lit(str(uuid.uuid4()))}, {sql_lit(cid)}, 'phone', {sql_lit(vp)}, {sql_lit(base.classify_phone(vp))}, 0, 'v6_engine', {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)});"
                )
                stats["new_contacts"] += 1

        ex_em_set = {x["value"].lower() for x in existing_cts if x["contact_type"] == "email"}
        for em in clean_ems:
            if em not in ex_em_set:
                ex_em_set.add(em)
                sql_statements.append(
                    f"INSERT OR IGNORE INTO company_contacts (id, company_id, contact_type, value, phone_type, is_primary, source_type, fetched_at, created_at, updated_at) "
                    f"VALUES ({sql_lit(str(uuid.uuid4()))}, {sql_lit(cid)}, 'email', {sql_lit(em)}, NULL, 0, 'v6_engine', {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)});"
                )
                stats["new_contacts"] += 1

        if c.get("_dm_name") and cid not in existing_dm_co_ids:
            sql_statements.append(
                f"UPDATE company_contacts SET owner_name = {sql_lit(c['_dm_name'])}, owner_role = {sql_lit(c.get('_dm_role') or 'Leader')} "
                f"WHERE id = (SELECT id FROM company_contacts WHERE company_id = {sql_lit(cid)} AND (owner_name IS NULL OR owner_name = '') ORDER BY is_primary DESC LIMIT 1);"
            )
            stats["dm_attached"] += 1

    # Insert approved new v6 discoveries
    batch_id = f"v6_engine_{dt.datetime.now(dt.timezone.utc).strftime('%Y%m%d')}"
    for cand in unique_new:
        score, s_reason = compute_v6_fit_score(cand)
        cand["fit_score"] = score
        cand["score_reason"] = s_reason
        verdict, reason = evaluate_seven_gates(cand)
        if verdict == "exclude":
            stats["new_excluded"] += 1
            continue
        if verdict == "pending_contact":
            pending_csv_rows.append({**cand, "filter_reason": reason})
            stats["new_pending"] += 1
            continue

        cls = "A" if verdict == "pass_A" else "B"
        access = infer_access_type(cand)
        spec = build_specialty(cand)
        cid = str(uuid.uuid4())
        nd = (cand.get("name_display") or "").strip()
        na, ne = split_bilingual_name(nd, None, None)
        name_norm = " ".join(dict.fromkeys(p for p in (base.normalize_text(na or ""), base.normalize_text(ne or ""), base.normalize_text(nd)) if p))
        web = cand.get("website") or None
        rdom = root_registrable_domain(web or "") or None
        lat_v = float(cand["lat"]) if cand.get("lat") not in (None, "") else None
        lng_v = float(cand["lng"]) if cand.get("lng") not in (None, "") else None

        sql_statements.append(
            "INSERT INTO companies ("
            "id, name_ar, name_en, name_display, name_normalized, category, specialty, work_hours, "
            "company_class, class_override, filter_reason, cr_number, district, address, lat, lng, coords_source, "
            "website, domain, has_developers, careers_url, detected_tech_stack, hiring_signal, access_type, "
            "hub_building, floor_suite, fit_score, score_reason, ats_platform, linkedin_url, whatsapp_url, "
            "has_mobile_app, engineering_proof, import_batch_id, pipeline_status, confidence, low_confidence, "
            "source_type, source_url, source_id, fetched_at, edited_fields, created_at, updated_at"
            ") VALUES ("
            f"{sql_lit(cid)}, {sql_lit(na)}, {sql_lit(ne)}, {sql_lit(nd)}, {sql_lit(name_norm)}, "
            f"{sql_lit(cand.get('category') or 'search_discovery')}, {sql_lit(spec)}, {sql_lit(cand.get('work_hours') or None)}, "
            f"{sql_lit(cls)}, 0, 'v6_approved', {sql_lit(cand.get('cr_number') or None)}, "
            f"{sql_lit(cand.get('district') or None)}, {sql_lit(cand.get('address') or 'جدة')}, {sql_lit(lat_v)}, {sql_lit(lng_v)}, "
            f"{sql_lit(cand.get('source_type') if lat_v is not None else None)}, {sql_lit(web)}, {sql_lit(rdom)}, "
            f"{sql_lit(cand.get('has_developers') or 'unknown')}, {sql_lit(clean_careers_url(cand.get('careers_url') or '') or None)}, "
            f"{sql_lit(cand.get('detected_tech_stack') or None)}, {sql_lit('active' if cand.get('careers_url') else 'unknown')}, "
            f"{sql_lit(access)}, {sql_lit(cand.get('hub_building') or None)}, {sql_lit(cand.get('floor_suite') or None)}, "
            f"{sql_lit(int(score))}, {sql_lit(s_reason or None)}, {sql_lit(cand.get('ats_platform') or None)}, "
            f"{sql_lit(cand.get('linkedin_url') or None)}, {sql_lit(cand.get('whatsapp_url') or None)}, "
            f"{1 if str(cand.get('has_mobile_app')) in ('1','yes','True') else 0}, {sql_lit(cand.get('engineering_proof') or None)}, "
            f"{sql_lit(batch_id)}, 'new', {sql_lit(float(cand.get('confidence') or 0.78))}, 0, "
            f"{sql_lit(cand.get('source_type'))}, {sql_lit(cand.get('source_url'))}, {sql_lit(cand.get('source_id'))}, "
            f"{sql_lit(NOW_ISO)}, '[]', {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)}"
            ");"
        )
        phones = sorted(dict.fromkeys(is_valid_saudi_phone(p.strip()) for p in (cand.get("phones") or "").split("|") if p.strip() and is_valid_saudi_phone(p.strip())), key=phone_rank)[:4]
        for idx, ph in enumerate(phones):
            sql_statements.append(
                f"INSERT OR IGNORE INTO company_contacts (id, company_id, contact_type, value, phone_type, is_primary, owner_name, owner_role, source_type, fetched_at, created_at, updated_at) "
                f"VALUES ({sql_lit(str(uuid.uuid4()))}, {sql_lit(cid)}, 'phone', {sql_lit(ph)}, {sql_lit(base.classify_phone(ph))}, {1 if idx==0 else 0}, {sql_lit(cand.get('_dm_name') if idx==0 else None)}, {sql_lit(cand.get('_dm_role') if idx==0 else None)}, 'v6_engine', {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)});"
            )
        emails = sorted(dict.fromkeys(e.strip().lower() for e in (cand.get("emails") or "").split("|") if "@" in e and not DEAD_EMAIL_PREFIX_RE.match(e.strip())), key=email_rank)[:3]
        for idx, em in enumerate(emails):
            sql_statements.append(
                f"INSERT OR IGNORE INTO company_contacts (id, company_id, contact_type, value, phone_type, is_primary, source_type, fetched_at, created_at, updated_at) "
                f"VALUES ({sql_lit(str(uuid.uuid4()))}, {sql_lit(cid)}, 'email', {sql_lit(em)}, NULL, {1 if idx==0 else 0}, 'v6_engine', {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)}, {sql_lit(NOW_ISO)});"
            )
        stats["new_inserted"] += 1

    # Dry-run verify SQL in our in-memory SQLite replica
    sql_script = "\n".join(sql_statements) + "\n"
    con.executescript(sql_script)

    with open(SYNC_SQL_PATH, "w", encoding="utf-8") as f:
        f.write(sql_script)

    with open(base.PENDING_CSV, "w", encoding="utf-8", newline="") as f:
        fields = ["name_display", "website", "district", "hub_building", "filter_reason", "source_type", "source_url"]
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        w.writerows(pending_csv_rows)

    cls_counts = dict(cur.execute("SELECT company_class, COUNT(*) FROM companies GROUP BY company_class").fetchall())
    access_counts = dict(cur.execute("SELECT access_type, COUNT(*) FROM companies WHERE company_class != 'excluded' GROUP BY access_type").fetchall())
    dm_total = cur.execute("SELECT COUNT(DISTINCT company_id) FROM company_contacts WHERE owner_name IS NOT NULL AND owner_name != ''").fetchone()[0]
    pending_db = cur.execute("SELECT COUNT(*) FROM companies WHERE company_class = 'excluded' AND filter_reason LIKE 'pending_contact:%'").fetchone()[0]
    act_total = cls_counts.get("A", 0) + cls_counts.get("B", 0)

    print("\n=== VERIFIED v6 D1 REPLICA SUMMARY ===")
    print(f"Classes: {cls_counts} (Pure-Tech Active={act_total})")
    print(f"Access types (active): {access_counts}")
    print(f"Decision Makers (owner_name populated): {dm_total} companies | pending_contact in D1: {pending_db}")
    print(f"Stats: {dict(stats)}")
    print(f"SQL: {len(sql_statements)} statements -> {SYNC_SQL_PATH}")
    print(f"API Usage: {base.format_usage_line()}")

    if args.auto_sync:
        print("\n[Auto-Sync] Applying verified SQL to remote D1 ziyarat-db...")
        env = dict(os.environ)
        env["PATH"] = f"/opt/homebrew/bin:{env.get('PATH', '')}"
        subprocess.run(
            ["npx", "wrangler", "d1", "execute", "ziyarat-db", "--remote", "-y", f"--file={SYNC_SQL_PATH}"],
            cwd=ROOT_DIR,
            env=env,
            check=True,
        )
        print("[Auto-Sync] Remote D1 synced successfully!")


if __name__ == "__main__":
    main()
