#!/usr/bin/env python3
"""Diagnostic analysis of raw Overture Maps Jeddah places using current collect_jeddah.py rules."""
import json
import random
import re
from collections import Counter
from pathlib import Path

RAW = Path("collector/jeddah_places.geojson")

STRONG = re.compile(
    r"software|saas|\berp\b|cyber|app(lication)?[ _]develop|web[ _](design|develop)|"
    r"information[ _]technology|\bdevelopers?\b(?!.*real[ _]estate)|برمج|سيبراني|تطوير (التطبيقات|تطبيقات|المواقع|مواقع)",
    re.I,
)
WEAK = re.compile(
    r"\btech\b|technolog|\bdigital\b|\bsystems?\b|\bsolutions?\b|\bIT\b|"
    r"computer|cloud|تقني|تقنية|رقمي|رقمية|أنظمة|انظمة|حلول",
    re.I,
)
EXCLUDE = re.compile(
    r"repair|mobile[ _]phone|cctv|internet[ _]cafe|صيانة|جوالات|كاميرات|مقهى",
    re.I,
)

# Individual term probes to measure broadness
WEAK_TERMS = {
    "tech": re.compile(r"\btech\b", re.I),
    "technolog": re.compile(r"technolog", re.I),
    "digital": re.compile(r"\bdigital\b", re.I),
    "systems": re.compile(r"\bsystems?\b", re.I),
    "solutions": re.compile(r"\bsolutions?\b", re.I),
    "IT": re.compile(r"\bIT\b", re.I),
    "computer": re.compile(r"computer", re.I),
    "cloud": re.compile(r"cloud", re.I),
    "تقني/ة": re.compile(r"تقني|تقنية"),
    "رقمي/ة": re.compile(r"رقمي|رقمية"),
    "أنظمة/انظمة": re.compile(r"أنظمة|انظمة"),
    "حلول": re.compile(r"حلول"),
}


def main():
    random.seed(42)
    data = json.loads(RAW.read_text(encoding="utf-8"))
    features = data["features"]
    print(f"=== TOTAL RAW FEATURES: {len(features)} ===")

    closed_or_noname = 0
    matched_a = []
    matched_b = []
    excluded_all = []
    excluded_but_strong = []
    excluded_but_weak = []
    unmatched = []

    cat_a = Counter()
    cat_b = Counter()
    cat_excl = Counter()
    cat_all_tech_like = Counter()
    weak_term_hits = Counter()
    weak_only_term_hits = Counter()
    conf_buckets = Counter()
    outside_cities = Counter()

    for f in features:
        p = f.get("properties") or {}
        names = p.get("names") or {}
        name = names.get("primary")
        if not name or p.get("operating_status") == "permanently_closed":
            closed_or_noname += 1
            continue

        cat = p.get("basic_category") or (p.get("categories") or {}).get("primary", "") or "(none)"
        category_blob = [p.get("basic_category"), p.get("taxonomy"), p.get("categories")]
        text = json.dumps([names, category_blob], ensure_ascii=False)
        lng, lat = f["geometry"]["coordinates"][:2]
        addr = (p.get("addresses") or [{}])[0]
        locality = (addr.get("locality") or "").strip()
        freeform = (addr.get("freeform") or "").strip()
        conf = round(p.get("confidence") or 0, 2)
        phones = p.get("phones") or []
        websites = p.get("websites") or []

        rec = {
            "name": name,
            "cat": cat,
            "lat": round(lat, 4),
            "lng": round(lng, 4),
            "locality": locality,
            "addr": freeform[:60],
            "conf": conf,
            "phones": phones[:2],
            "websites": websites[:1],
        }

        is_excl = bool(EXCLUDE.search(text))
        is_strong = bool(STRONG.search(text))
        is_weak = bool(WEAK.search(text))

        if is_excl:
            rec["reason"] = "excluded:" + ",".join(set(m.group(0).lower() for m in EXCLUDE.finditer(text)))
            excluded_all.append(rec)
            cat_excl[cat] += 1
            if is_strong:
                excluded_but_strong.append(rec)
            elif is_weak:
                excluded_but_weak.append(rec)
        elif is_strong:
            rec["class"] = "A"
            rec["reason"] = ",".join(set(m.group(0).lower() for m in STRONG.finditer(text)))
            matched_a.append(rec)
            cat_a[cat] += 1
        elif is_weak:
            rec["class"] = "B"
            hits = [k for k, rx in WEAK_TERMS.items() if rx.search(text)]
            for h in hits:
                weak_term_hits[h] += 1
            if len(hits) == 1:
                weak_only_term_hits[hits[0]] += 1
            rec["reason"] = ",".join(hits)
            matched_b.append(rec)
            cat_b[cat] += 1
        else:
            unmatched.append(rec)

        if is_strong or is_weak:
            if conf < 0.5:
                conf_buckets["<0.50"] += 1
            elif conf < 0.7:
                conf_buckets["0.50-0.69"] += 1
            elif conf < 0.85:
                conf_buckets["0.70-0.84"] += 1
            else:
                conf_buckets[">=0.85"] += 1
            if locality:
                outside_cities[locality] += 1

    print(f"Closed or no name: {closed_or_noname}")
    print(f"Matched A: {len(matched_a)}")
    print(f"Matched B: {len(matched_b)}")
    print(f"Total Matched (A+B): {len(matched_a) + len(matched_b)}")
    print(f"Excluded (total): {len(excluded_all)}")
    print(f"  - Excluded that ALSO matched STRONG: {len(excluded_but_strong)}")
    print(f"  - Excluded that ALSO matched WEAK: {len(excluded_but_weak)}")
    print(f"Unmatched: {len(unmatched)}")

    print("\n=== CONFIDENCE DISTRIBUTION (Matched + Excluded-tech) ===")
    for k, v in sorted(conf_buckets.items()):
        print(f"  {k}: {v}")

    print("\n=== TOP 25 LOCALITIES (Matched + Excluded-tech) ===")
    for k, v in outside_cities.most_common(25):
        print(f"  {k}: {v}")

    print("\n=== TOP 25 CATEGORIES IN CLASS A ===")
    for k, v in cat_a.most_common(25):
        print(f"  {k}: {v}")

    print("\n=== TOP 25 CATEGORIES IN CLASS B ===")
    for k, v in cat_b.most_common(25):
        print(f"  {k}: {v}")

    print("\n=== WEAK TERM HITS (Class B) ===")
    for k, v in weak_term_hits.most_common():
        print(f"  {k}: {v} (sole trigger: {weak_only_term_hits[k]})")

    print("\n=== EXCLUDED THAT ALSO MATCHED STRONG (up to 25) ===")
    for r in excluded_but_strong[:25]:
        print(f"  [{r['cat']}] {r['name']} | {r['reason']} | conf={r['conf']} | {r['addr']}")

    print("\n=== 30 RANDOM MATCHED (15 A + 15 B) ===")
    sample_a = random.sample(matched_a, min(15, len(matched_a)))
    sample_b = random.sample(matched_b, min(15, len(matched_b)))
    for i, r in enumerate(sample_a + sample_b, 1):
        print(
            f"  {i:2d}. [{r['class']}] {r['name']} | cat={r['cat']} | hit={r['reason']} | "
            f"conf={r['conf']} | loc={r['locality'] or '-'} | tel={len(r['phones'])} web={len(r['websites'])}"
        )

    print("\n=== 30 RANDOM REJECTED (15 Excluded-with-tech + 15 Unmatched) ===")
    excl_tech = excluded_but_strong + excluded_but_weak
    sample_excl = random.sample(excl_tech, min(15, len(excl_tech)))
    sample_unm = random.sample(unmatched, min(15, len(unmatched)))
    for i, r in enumerate(sample_excl + sample_unm, 1):
        tag = r.get("reason", "unmatched")
        print(
            f"  {i:2d}. [{tag}] {r['name']} | cat={r['cat']} | conf={r['conf']} | loc={r['locality'] or '-'}"
        )


if __name__ == "__main__":
    main()
