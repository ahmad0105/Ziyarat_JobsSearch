#!/usr/bin/env python3
"""Collect tech companies in Jeddah from Overture Maps (+ optional local CSV) into companies.csv.

Improvements:
- Uses Overture taxonomy.primary instead of generic basic_category.
- Normalizes Arabic (hamza, taa marbuta, alif maqsura, diacritics) before matching.
- Strong software/IT matches are never dropped by generic repair/exclude keywords.
- Tightens WEAK keywords so 'solutions'/'systems'/'cloud'/'IT' require tech context.
- Normalizes Saudi phones to +966 format and classifies phone type
  (mobile / landline / unified / toll_free / other).
- Deduplicates by domain, normalized phone, then normalized name + proximity (<150m).
- Drops places outside Jeddah and flags low-confidence (<0.50) records.
- Optionally merges Jeddah tech companies from collector/source_t.csv (Muqawil/CRM log).
"""
import csv
import json
import math
import re
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

BBOX = "39.05,21.30,39.40,21.85"  # west,south,east,north (Jeddah)
JEDDAH_LAT_MIN, JEDDAH_LAT_MAX = 21.30, 21.85
JEDDAH_LNG_MIN, JEDDAH_LNG_MAX = 39.05, 39.40

BASE_DIR = Path(__file__).resolve().parent
RAW = BASE_DIR / "jeddah_places.geojson"
SOURCE_T = BASE_DIR / "source_t.csv"
OUT = BASE_DIR / "companies.csv"

# --- Arabic & text normalization ---
AR_DIACRITICS = re.compile(r"[\u064b-\u065f\u0670\u0640]")


def normalize_arabic(text: str) -> str:
    if not text:
        return ""
    s = AR_DIACRITICS.sub("", text)
    s = re.sub(r"[إأآا]", "ا", s)
    s = s.replace("ة", "ه").replace("ى", "ي")
    return s


def normalize_for_match(text: str) -> str:
    s = normalize_arabic(text).lower()
    s = re.sub(r"[^\w\s\u0600-\u06ff]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


# --- Saudi phone normalization & classification ---
def normalize_saudi_phone(raw: str) -> str | None:
    if not raw:
        return None
    digits = re.sub(r"\D+", "", raw)
    if not digits:
        return None
    if digits.startswith("00966"):
        digits = digits[2:]
    elif digits.startswith("00"):
        return "+" + digits[2:]
    if digits.startswith("9660"):
        digits = "966" + digits[4:]
    elif digits.startswith("0") and len(digits) in (9, 10):
        # 05XXXXXXXX (10 digits) or 012XXXXXXX (10 digits) or 01XXXXXXX
        digits = "966" + digits[1:]
    elif digits.startswith("5") and len(digits) == 9:
        digits = "966" + digits
    elif digits.startswith("9200") and len(digits) == 9:
        digits = "966" + digits
    elif digits.startswith("800") and len(digits) == 10:
        digits = "966" + digits

    if digits.startswith("966"):
        local = digits[3:]
        if len(local) < 8 or len(local) > 10:
            return None
        return "+966" + local
    if 8 <= len(digits) <= 15:
        return "+" + digits
    return None


def classify_saudi_phone(phone: str) -> str:
    """Classify a normalized phone number into: mobile, landline, unified, toll_free, other."""
    if not phone:
        return "other"
    p = phone.lstrip("+")
    if not p.startswith("966"):
        return "other"
    local = p[3:]
    if local.startswith("5") and len(local) == 9:
        return "mobile"
    if local.startswith(("11", "12", "13", "14", "16", "17")) and len(local) == 9:
        return "landline"
    if local.startswith("9200") and len(local) == 9:
        return "unified"
    if local.startswith("800") and len(local) == 10:
        return "toll_free"
    return "other"


def extract_domain(url: str) -> str:
    if not url:
        return ""
    u = url.strip()
    if not u.startswith(("http://", "https://")):
        u = "https://" + u
    try:
        host = (urlparse(u).hostname or "").lower()
    except ValueError:
        return ""
    if host.startswith("www."):
        host = host[4:]
    # Ignore social/generic directory domains for deduplication
    if host in (
        "facebook.com", "instagram.com", "twitter.com", "x.com",
        "linkedin.com", "youtube.com", "tiktok.com", "snapchat.com",
        "wa.me", "linktr.ee", "google.com", "maps.google.com",
    ):
        return ""
    return host


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


# --- Category & Keyword Rules (tuned from real Jeddah Overture results) ---
STRONG_TAXONOMIES = {
    "software_development",
    "information_technology_company",
    "web_designer",
    "web_hosting_service",
}

TECH_CONTEXT_TAXONOMIES = STRONG_TAXONOMIES | {
    "it_service_and_computer_repair",
    "b2b_science_and_technology_service",
    "telecommunications_company",
    "internet_service_provider",
    "internet_marketing_service",
    "computer_hardware_company",
    "computer_store",
    "business_consulting",
    "corporate_or_business_office",
    "professional_service",
    "technical_service",
    "b2b_service",
    "b2b_office_and_professional_service",
    "marketing_agency",
}

NON_TECH_TAXONOMIES = {
    "gym", "fitness_center", "hospital", "clinic", "medical_center", "pharmacy",
    "restaurant", "fast_food_restaurant", "casual_eatery", "coffee_shop", "cafe",
    "bakery", "hotel", "motel", "resort", "lodging", "food_and_beverage_store",
    "fashion_and_apparel_store", "clothing_store", "jewelry_store", "beauty_salon",
    "barber_shop", "spa", "car_wash", "automotive_repair", "tire_dealer_and_repair",
    "truck_repair", "motorcycle_repair", "shoe_repair", "appliance_repair_service",
    "mobile_phone_store", "mobile_phone_repair", "internet_cafe", "gas_station",
    "supermarket", "grocery_store", "mosque", "park", "real_estate_agency",
    "travel_agency", "currency_exchange", "bank_or_credit_union", "credit_union",
}

STRONG_NAME_RX = re.compile(
    r"software|saas|\berp\b|cyber|app(?:lication)?\s*develop|web\s*(?:design|develop)|"
    r"information\s*technology|\bdevelopers?\b(?!.*real\s*estate)|fintech|edtech|healthtech|"
    r"برمج|سوفت\s*وير|سيبراني|امن\s*معلومات|تقنيه\s*المعلومات|تكنولوجيا\s*المعلومات|"
    r"نظم\s*المعلومات|تطوير\s*(?:التطبيقات|تطبيقات|المواقع|مواقع|الويب|البرمجيات)|"
    r"تصميم\s*(?:المواقع|مواقع|تطبيقات|الويب)|تطبيقات\s*الجوال|برامج\s*محاسبي",
    re.I,
)

# Narrowed WEAK keywords — require tech-compatible category (never match gyms/hospitals/yogurt)
WEAK_NAME_RX = re.compile(
    r"\btech(?:nolog(?:y|ies))?\b|\bdigital\b|\bcloud\b|\bcomputer(?:s)?\b|"
    r"\bit\s+(?:solutions?|services?|systems?|consulting|compound)\b|\bsaudia\s+it\b|"
    r"\bdata\s+(?:science|analytics|systems?)\b|\bartificial\s+intelligence\b|\bdevops\b|"
    r"تقني|تقنيه|تكنولوجي|رقمي|رقميه|انظمه\s*(?:معلومات|حاسب|برمج|تقني)|"
    r"حاسب\s*الي|حاسبات\s*الكترونيه|شبكات\s*ومعلومات|ذكاء\s*اصطناعي|سحابي",
    re.I,
)

EXCLUDE_NAME_RX = re.compile(
    r"mobile\s*phone|phone\s*repair|cell\s*phone|cctv|surveillance|internet\s*cafe|"
    r"ink(?:s)?\s*&|toner|photocopy|printing\s*press|solar\s*tech|frozen\s*yogurt|"
    r"hotel|فندق|صرافه|exchange|صيانه\s*(?:جوال|هاتف|مكيف|سيار|اجهز)|"
    r"جوالات|محل\s*جوال|كاميرات\s*مراقبه|مقهي\s*انترنت|احبار|قرطاسيه|"
    r"لتقنيه\s*(?:الكهرباء|المعادن|الطرق|المياه|البناء)|لتقنيات\s*المياه|"
    r"التقنيه\s*البحريه|الجيو\s*تقنيه|تقنيه\s*المنازل|لتاجير\s*المعدات|"
    r"للطاقه\s*الشمسيه|تكييف|سباكه|مقاولات\s*عامه",
    re.I,
)

NON_JEDDAH_LOCALITY_RX = re.compile(
    r"رياض|riyadh|مكه|مكة|makkah|mecca|دمام|dammam|خبر|khobar|المدينه|madinah|medina|طائف|taif|ينبع|yanbu",
    re.I,
)


def download():
    if RAW.exists():
        print(f"Using existing {RAW} (delete it to download again)")
        return
    tmp = RAW.with_suffix(".part")
    subprocess.run(
        ["overturemaps", "download", f"--bbox={BBOX}", "-f", "geojson",
         "--type=place", "-o", str(tmp)],
        check=True,
    )
    tmp.rename(RAW)


def classify_place(name: str, taxonomy_primary: str, basic_cat: str) -> tuple[str | None, str]:
    norm_name = normalize_for_match(name)
    tax = (taxonomy_primary or "").lower().strip()
    basic = (basic_cat or "").lower().strip()

    # 1. Explicit non-tech Overture categories (fixes hotels/exchanges/gyms/hospitals/yogurt)
    if tax in NON_TECH_TAXONOMIES or basic in NON_TECH_TAXONOMIES:
        if not STRONG_NAME_RX.search(norm_name):
            return None, "non_tech_category"

    # 2. Strong name match (beats generic exclude unless clearly a hotel/exchange/phone repair)
    has_strong_name = bool(STRONG_NAME_RX.search(norm_name))
    has_excl_name = bool(EXCLUDE_NAME_RX.search(norm_name))

    if has_strong_name and not re.search(r"فندق|hotel|صرافه|exchange|جوالات|mobile\s*phone", norm_name):
        return "A", "strong_name"

    if has_excl_name:
        return None, "excluded_name"

    # 3. Strong Overture taxonomy (software_development, information_technology_company, web_designer...)
    if tax in STRONG_TAXONOMIES:
        # Guard against obvious misclassified POIs in Overture (e.g. hotels/exchanges)
        return "A", f"taxonomy:{tax}"

    # 4. IT service & computer repair: keep if name indicates IT/tech/solutions (not pure repair shop)
    if tax == "it_service_and_computer_repair":
        if WEAK_NAME_RX.search(norm_name) or re.search(r"\bit\b|solutions?|afkar|tech|تقني|انظم|حلول", norm_name):
            return "B", "it_service_taxonomy"
        return None, "computer_repair_only"

    # 5. Weak name match ONLY in tech-compatible or unknown categories
    if WEAK_NAME_RX.search(norm_name):
        if not tax or tax in TECH_CONTEXT_TAXONOMIES or basic in TECH_CONTEXT_TAXONOMIES:
            return "B", "weak_name_tech_ctx"
        return None, f"weak_in_non_tech:{tax or basic}"

    return None, "unmatched"


def parse_overture(now: str) -> list[dict]:
    features = json.loads(RAW.read_text(encoding="utf-8"))["features"]
    rows = []
    dropped_outside = 0
    for f in features:
        p = f.get("properties") or {}
        names = p.get("names") or {}
        name = (names.get("primary") or "").strip()
        if not name or p.get("operating_status") == "permanently_closed":
            continue

        lng, lat = f["geometry"]["coordinates"][:2]
        if not (JEDDAH_LAT_MIN <= lat <= JEDDAH_LAT_MAX and JEDDAH_LNG_MIN <= lng <= JEDDAH_LNG_MAX):
            dropped_outside += 1
            continue

        address = (p.get("addresses") or [{}])[0]
        locality = (address.get("locality") or "").strip()
        if locality and NON_JEDDAH_LOCALITY_RX.search(normalize_arabic(locality)):
            dropped_outside += 1
            continue

        tax = p.get("taxonomy") or {}
        tax_primary = tax.get("primary") or ""
        basic_cat = p.get("basic_category") or ""

        cls, reason = classify_place(name, tax_primary, basic_cat)
        if not cls:
            continue

        norm_phones = []
        seen_p = set()
        for raw_p in (p.get("phones") or []):
            np = normalize_saudi_phone(raw_p)
            if np and np not in seen_p:
                seen_p.add(np)
                norm_phones.append(np)

        phone_types = sorted({classify_saudi_phone(ph) for ph in norm_phones})
        conf = round(float(p.get("confidence") or 0), 2)
        src_datasets = sorted({s.get("dataset", "") for s in p.get("sources") or [] if s.get("dataset")})

        rows.append({
            "class": cls,
            "name": name,
            "category": tax_primary or basic_cat or "",
            "phones": " | ".join(norm_phones),
            "emails": " | ".join(sorted({e.strip().lower() for e in (p.get("emails") or []) if e and "@" in e})),
            "websites": " | ".join(p.get("websites") or []),
            "address": (address.get("freeform") or "").strip(),
            "lat": round(lat, 6),
            "lng": round(lng, 6),
            "confidence": conf,
            "source_type": "overture:" + ",".join(src_datasets) if src_datasets else "overture",
            "source_url": "https://overturemaps.org",
            "source_id": p.get("id") or f.get("id", ""),
            "fetched_at": now,
            # Extra helpful metadata (optional columns, ignored if not needed, supported by app importer)
            "phone_types": " | ".join(phone_types),
            "low_confidence": "1" if conf < 0.50 else "0",
            "filter_reason": reason,
        })
    print(f"Overture: {len(features)} raw -> {len(rows)} matched (dropped {dropped_outside} outside Jeddah)")
    return rows


def parse_source_t(now: str) -> list[dict]:
    if not SOURCE_T.exists():
        return []
    grouped = defaultdict(lambda: {"cities": set(), "phones": [], "emails": set(), "contacts": []})
    with SOURCE_T.open(encoding="utf-8-sig") as fh:
        for row in csv.DictReader(fh):
            name = (row.get("اسم الشركة / المقاول") or "").strip()
            city = (row.get("المدينة") or "").strip()
            phone = (row.get("رقم التواصل") or "").strip()
            detail = (row.get("تفاصيل الإجراء / الحركة") or "").strip()
            if not name:
                continue
            g = grouped[name]
            if city:
                g["cities"].add(city)
            if phone:
                g["phones"].append(phone)
            for m in re.finditer(r"(?:\+?966|05|012)\d{7,9}", detail):
                g["phones"].append(m.group(0))
            for m in re.finditer(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", detail):
                g["emails"].add(m.group(0).lower())

    rows = []
    for name, info in grouped.items():
        if not any("جد" in normalize_arabic(c) or "jeddah" in c.lower() for c in info["cities"]):
            continue
        norm_name = normalize_for_match(name)
        if EXCLUDE_NAME_RX.search(norm_name):
            continue
        if STRONG_NAME_RX.search(norm_name):
            cls, reason = "A", "t_csv_strong_name"
        elif WEAK_NAME_RX.search(norm_name):
            # Exclude pure construction/contracting companies unless clearly IT/computer/networks
            if "للمقاولات" in name and not re.search(r"تقنيه المعلومات|حاسب|شبكات|برمج|اتصالات", norm_name):
                continue
            cls, reason = "B", "t_csv_weak_name"
        else:
            continue

        norm_phones = []
        seen_p = set()
        for raw_p in info["phones"]:
            np = normalize_saudi_phone(raw_p)
            if np and np not in seen_p:
                seen_p.add(np)
                norm_phones.append(np)

        phone_types = sorted({classify_saudi_phone(ph) for ph in norm_phones})
        rows.append({
            "class": cls,
            "name": name,
            "category": "information_technology_company" if cls == "A" else "technical_service",
            "phones": " | ".join(norm_phones),
            "emails": " | ".join(sorted(info["emails"])),
            "websites": "",
            "address": "جدة",
            "lat": "",
            "lng": "",
            "confidence": 0.75,
            "source_type": "muqawil_crm_csv",
            "source_url": "local:t.csv",
            "source_id": "tcsv:" + re.sub(r"\s+", "_", norm_name)[:64],
            "fetched_at": now,
            "phone_types": " | ".join(phone_types),
            "low_confidence": "0",
            "filter_reason": reason,
        })
    print(f"source_t.csv: {len(grouped)} unique -> {len(rows)} Jeddah tech companies extracted")
    return rows


def deduplicate(rows: list[dict]) -> list[dict]:
    """Deduplicate by domain -> normalized phone -> normalized name + proximity (<150m)."""
    # Sort so higher class (A before B) and higher confidence win as primary record
    rows.sort(key=lambda r: (r["class"], -(float(r["confidence"]) if r["confidence"] != "" else 0), -len(r["phones"])))

    kept: list[dict] = []
    by_domain: dict[str, int] = {}
    by_phone: dict[str, int] = {}
    by_name: dict[str, list[int]] = defaultdict(list)
    merged_count = 0

    def merge_into(dst: dict, src: dict):
        # Merge phones, emails, websites without duplicates
        for field in ("phones", "emails", "websites"):
            existing = [x for x in dst[field].split(" | ") if x]
            for item in [x for x in src[field].split(" | ") if x]:
                if item not in existing:
                    existing.append(item)
            dst[field] = " | ".join(existing)
        # Recompute phone_types
        phones_list = [x for x in dst["phones"].split(" | ") if x]
        dst["phone_types"] = " | ".join(sorted({classify_saudi_phone(ph) for ph in phones_list}))
        if not dst["address"] and src["address"]:
            dst["address"] = src["address"]
        if dst["lat"] == "" and src["lat"] != "":
            dst["lat"] = src["lat"]
            dst["lng"] = src["lng"]

    for r in rows:
        domains = [d for w in r["websites"].split(" | ") if (d := extract_domain(w))]
        phones = [p for p in r["phones"].split(" | ") if p]
        nname = normalize_for_match(r["name"])

        dup_idx = None
        for d in domains:
            if d in by_domain:
                dup_idx = by_domain[d]
                break
        if dup_idx is None:
            for p in phones:
                if p in by_phone:
                    dup_idx = by_phone[p]
                    break
        if dup_idx is None and nname in by_name:
            for idx in by_name[nname]:
                k = kept[idx]
                if r["lat"] == "" or k["lat"] == "":
                    dup_idx = idx
                    break
                if haversine_m(float(r["lat"]), float(r["lng"]), float(k["lat"]), float(k["lng"])) < 150:
                    dup_idx = idx
                    break

        if dup_idx is not None:
            merge_into(kept[dup_idx], r)
            merged_count += 1
            continue

        idx = len(kept)
        kept.append(r)
        for d in domains:
            by_domain[d] = idx
        for p in phones:
            by_phone[p] = idx
        by_name[nname].append(idx)

    print(f"Deduplication: merged {merged_count} duplicates -> {len(kept)} unique companies")
    return kept


def main():
    download()
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    rows = parse_overture(now) + parse_source_t(now)
    if not rows:
        sys.exit("No matching companies found.")

    rows = deduplicate(rows)
    rows.sort(key=lambda r: (r["class"], -float(r["confidence"])))

    fieldnames = [
        "class", "name", "category", "phones", "emails", "websites",
        "address", "lat", "lng", "confidence", "source_type", "source_url",
        "source_id", "fetched_at", "phone_types", "low_confidence", "filter_reason",
    ]
    with OUT.open("w", newline="", encoding="utf-8-sig") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    a = sum(r["class"] == "A" for r in rows)
    b = len(rows) - a
    with_phone = sum(bool(r["phones"]) for r in rows)
    low_conf = sum(r["low_confidence"] == "1" for r in rows)
    pt_counts = Counter()
    for r in rows:
        for pt in r["phone_types"].split(" | "):
            if pt:
                pt_counts[pt] += 1

    print(f"\n=== FINAL OUTPUT: {OUT} ===")
    print(f"Total: {len(rows)} companies (A={a}, B={b}) | With phone: {with_phone} | Low confidence (<0.5): {low_conf}")
    print(f"Phone types across companies: {dict(pt_counts)}")


if __name__ == "__main__":
    main()
