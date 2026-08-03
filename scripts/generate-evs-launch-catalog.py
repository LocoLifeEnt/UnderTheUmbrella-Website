#!/usr/bin/env python
"""Generate the EVS staging catalog artifact and idempotent Supabase seed.

Run with:
  uv run --with openpyxl==3.1.5 python scripts/generate-evs-launch-catalog.py \
    --workbook <private-workbook-path>

The workbook remains outside the public build. Generated JSON/SQL contain only the
approved staging catalog rows and source hash, never credentials or private PII.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from datetime import date, datetime
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from typing import Any

from openpyxl import load_workbook

CATALOG_VERSION = "evs-launch-v1"
EXPECTED_COUNTS = {
    "offers": 94,
    "add_ons": 33,
    "print_products": 24,
    "business_rules": 29,
}


def slug(*parts: Any) -> str:
    text = "-".join(str(part or "") for part in parts)
    text = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    if not text:
        raise ValueError(f"Cannot create key from {parts!r}")
    return text


def cents(value: Any) -> int | None:
    if value is None or value == "":
        return None
    return int((Decimal(str(value)) * Decimal("100")).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def percent_bps(value: Any) -> int | None:
    if value is None or value == "":
        return None
    number = Decimal(str(value).replace("%", "").strip())
    if number <= 1:
        number *= 100
    return int((number * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def plain(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    return value


def read_records(workbook: Any, sheet_name: str) -> list[dict[str, Any]]:
    sheet = workbook[sheet_name]
    rows = sheet.iter_rows(values_only=True)
    next(rows, None)  # title
    next(rows, None)  # visual spacer
    header = next(rows, None)
    if not header:
        raise ValueError(f"Missing header in {sheet_name}")
    names = [str(cell).strip() if cell is not None else "" for cell in header]
    records: list[dict[str, Any]] = []
    for row in rows:
        values = list(row)
        if not any(value not in (None, "") for value in values):
            continue
        record = {name: plain(values[index]) for index, name in enumerate(names) if name}
        records.append(record)
    return records


def ensure_unique(rows: list[dict[str, Any]], key: str, label: str) -> None:
    seen: set[str] = set()
    duplicates: list[str] = []
    for row in rows:
        value = str(row[key])
        if value in seen:
            duplicates.append(value)
        seen.add(value)
    if duplicates:
        raise ValueError(f"Duplicate {label} keys: {sorted(set(duplicates))}")


def parse_workbook(path: Path) -> dict[str, Any]:
    workbook = load_workbook(path, data_only=True, read_only=True)
    required_sheets = {"Launch Catalog", "Add-Ons", "Print Catalog", "Business Rules", "Launch Dashboard"}
    missing_sheets = sorted(required_sheets - set(workbook.sheetnames))
    if missing_sheets:
        raise ValueError(f"Workbook missing sheets: {missing_sheets}")

    source_sha = hashlib.sha256(path.read_bytes()).hexdigest()
    raw_offers = read_records(workbook, "Launch Catalog")
    raw_add_ons = read_records(workbook, "Add-Ons")
    raw_prints = read_records(workbook, "Print Catalog")
    raw_rules = read_records(workbook, "Business Rules")

    offers: list[dict[str, Any]] = []
    for row in raw_offers:
        required = ["Brand", "Department", "Category", "Service", "Offer / Package", "Pricing Mode", "Status"]
        if any(row.get(field) in (None, "") for field in required):
            raise ValueError(f"Incomplete launch offer row: {row}")
        if row["Brand"] != "EVS":
            raise ValueError(f"Unexpected brand in launch catalog: {row['Brand']!r}")
        base_cents = cents(row.get("Base Price"))
        retainer_cents = cents(row.get("50% Retainer"))
        member_cents = cents(row.get("Member Price (10% off eligible labor)"))
        if base_cents is not None:
            expected_retainer = int((Decimal(base_cents) * Decimal("0.5")).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
            expected_member = int((Decimal(base_cents) * Decimal("0.9")).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
            if retainer_cents != expected_retainer or member_cents != expected_member:
                raise ValueError(
                    f"Formula mismatch for {row['Service']} / {row['Offer / Package']}: "
                    f"base={base_cents}, retainer={retainer_cents}, member={member_cents}"
                )
        elif row["Pricing Mode"] != "Quote":
            raise ValueError(f"Non-quote offer is missing a workbook base price: {row}")

        status = str(row["Status"])
        if status not in {"Launch v1", "Manual approval"}:
            raise ValueError(f"Unsupported launch offer status: {status!r}")
        quote_trigger = str(row.get("Quote Trigger") or "").strip()
        min_quantity = 2 if "2-hour minimum" in quote_trigger.lower() else 1
        offer = {
            "offer_key": slug(row["Department"], row["Category"], row["Service"], row["Offer / Package"]),
            "brand": row["Brand"],
            "department": row["Department"],
            "category": row["Category"],
            "service_name": row["Service"],
            "offer_name": row["Offer / Package"],
            "pricing_mode": row["Pricing Mode"],
            "base_price_cents": base_cents,
            "retainer_bps": 5000,
            "workbook_retainer_cents": retainer_cents,
            "workbook_member_price_cents": member_cents,
            "duration_unit": str(row.get("Duration / Unit") or "").strip(),
            "included_deliverables": str(row.get("Included Deliverables") or "").strip(),
            "non_member_revisions": str(row.get("Non-member Revisions") or "").strip(),
            "member_revisions": str(row.get("Member Revisions") or "").strip(),
            "turnaround": str(row.get("Turnaround") or "").strip(),
            "tax_group": str(row.get("Tax Group") or "").strip(),
            "retainer_rule": str(row.get("Retainer Rule") or "").strip(),
            "quote_trigger": quote_trigger,
            "notes": str(row.get("Notes") or "").strip(),
            "workbook_status": status,
            "min_quantity": min_quantity,
            "manual_approval": status == "Manual approval" or row["Pricing Mode"] == "Quote" or base_cents is None,
            "checkout_eligible": status == "Launch v1" and row["Pricing Mode"] != "Quote" and base_cents is not None,
        }
        offers.append(offer)

    add_ons: list[dict[str, Any]] = []
    for row in raw_add_ons:
        required = ["Department", "Eligibility", "Add-On", "Pricing Mode", "Tax Group", "Status"]
        if any(row.get(field) in (None, "") for field in required):
            raise ValueError(f"Incomplete add-on row: {row}")
        status = str(row["Status"])
        if status not in {"Launch v1", "Manual approval"}:
            raise ValueError(f"Unsupported add-on status: {status!r}")
        mode = str(row["Pricing Mode"])
        raw_rate = row.get("Price / Rate")
        is_percent = "percent" in mode.lower() or "%" in str(raw_rate or "") or "coordination" in mode.lower()
        price_cents = None if is_percent else cents(raw_rate)
        rate_bps = percent_bps(raw_rate) if is_percent and raw_rate not in (None, "") else None
        manual = status == "Manual approval" or mode == "Quote" or (price_cents is None and rate_bps is None)
        add_ons.append(
            {
                "add_on_key": slug(row["Department"], row["Eligibility"], row["Add-On"]),
                "department": row["Department"],
                "eligibility": row["Eligibility"],
                "display_name": row["Add-On"],
                "pricing_mode": mode,
                "price_cents": price_cents,
                "rate_bps": rate_bps,
                "rule_text": str(row.get("Rule") or "").strip(),
                "tax_group": str(row["Tax Group"]).strip(),
                "workbook_status": status,
                "manual_approval": manual,
                "checkout_eligible": status == "Launch v1" and not manual,
                "membership_discount_eligible": row["Department"] not in {"All"} or row["Eligibility"] not in {"Travel", "Rentals / vendors"},
            }
        )

    print_products: list[dict[str, Any]] = []
    for row in raw_prints:
        required = ["Product Type", "Size / Package", "Pricing Mode", "Checkout Mode", "Tax Group"]
        if any(row.get(field) in (None, "") for field in required):
            raise ValueError(f"Incomplete print row: {row}")
        checkout_mode = str(row["Checkout Mode"])
        price_cents = cents(row.get("Customer Price"))
        manual = checkout_mode != "Auto" or price_cents is None
        print_products.append(
            {
                "product_key": slug(row["Product Type"], row["Size / Package"]),
                "product_type": row["Product Type"],
                "size_or_package": row["Size / Package"],
                "pricing_mode": row["Pricing Mode"],
                "customer_price_cents": price_cents,
                "checkout_mode": checkout_mode,
                "tax_group": row["Tax Group"],
                "production_note": str(row.get("Production Note") or "").strip(),
                "manual_approval": manual,
                "checkout_eligible": checkout_mode == "Auto" and price_cents is not None,
                "membership_discount_eligible": row["Product Type"] == "Photo Print" and checkout_mode == "Auto",
            }
        )

    business_rules: list[dict[str, Any]] = []
    for row in raw_rules:
        required = ["Rule", "Required Behavior", "Status"]
        if any(row.get(field) in (None, "") for field in required):
            raise ValueError(f"Incomplete business rule row: {row}")
        business_rules.append(
            {
                "rule_key": slug(row["Rule"]),
                "rule_name": row["Rule"],
                "required_behavior": row["Required Behavior"],
                "workbook_status": row["Status"],
            }
        )

    actual_counts = {
        "offers": len(offers),
        "add_ons": len(add_ons),
        "print_products": len(print_products),
        "business_rules": len(business_rules),
    }
    if actual_counts != EXPECTED_COUNTS:
        raise ValueError(f"Workbook counts changed: expected {EXPECTED_COUNTS}, got {actual_counts}")
    ensure_unique(offers, "offer_key", "offer")
    ensure_unique(add_ons, "add_on_key", "add-on")
    ensure_unique(print_products, "product_key", "print product")
    ensure_unique(business_rules, "rule_key", "business rule")

    return {
        "catalog_version": CATALOG_VERSION,
        "data_environment": "staging",
        "lifecycle_status": "staging_active",
        "publication_status": "owner_review_required",
        "source": {
            "file_name": path.name,
            "sha256": source_sha,
            "authority": "workbook",
        },
        "counts": actual_counts,
        "offers": offers,
        "add_ons": add_ons,
        "print_products": print_products,
        "business_rules": business_rules,
    }


def json_literal(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).replace("$catalog$", "$catalog_safe$")


def generate_seed_sql(catalog: dict[str, Any]) -> str:
    offers = json_literal(catalog["offers"])
    add_ons = json_literal(catalog["add_ons"])
    products = json_literal(catalog["print_products"])
    rules = json_literal(catalog["business_rules"])
    counts = catalog["counts"]
    source = catalog["source"]
    return f"""-- Generated from {source['file_name']}.
-- Source SHA-256: {source['sha256']}
-- Authoritative staging catalog only. No production publication.

insert into public.evs_catalog_versions (
  version_key, data_environment, lifecycle_status, publication_status,
  source_file_name, source_sha256, source_metadata,
  offer_count, add_on_count, print_product_count, business_rule_count
)
values (
  '{CATALOG_VERSION}', 'staging', 'staging_active', 'owner_review_required',
  '{source['file_name']}', '{source['sha256']}',
  '{{"authority":"workbook"}}'::jsonb,
  {counts['offers']}, {counts['add_ons']}, {counts['print_products']}, {counts['business_rules']}
)
on conflict (version_key) do update
set data_environment = excluded.data_environment,
    lifecycle_status = excluded.lifecycle_status,
    publication_status = excluded.publication_status,
    source_file_name = excluded.source_file_name,
    source_sha256 = excluded.source_sha256,
    source_metadata = excluded.source_metadata,
    offer_count = excluded.offer_count,
    add_on_count = excluded.add_on_count,
    print_product_count = excluded.print_product_count,
    business_rule_count = excluded.business_rule_count,
    updated_at = now();

with source_rows as (
  select * from jsonb_to_recordset($catalog${offers}$catalog$::jsonb) as x(
    offer_key text, brand text, department text, category text,
    service_name text, offer_name text, pricing_mode text,
    base_price_cents integer, retainer_bps integer,
    workbook_retainer_cents integer, workbook_member_price_cents integer,
    duration_unit text, included_deliverables text,
    non_member_revisions text, member_revisions text, turnaround text,
    tax_group text, retainer_rule text, quote_trigger text, notes text,
    workbook_status text, min_quantity integer,
    manual_approval boolean, checkout_eligible boolean
  )
)
insert into public.evs_catalog_offers (
  catalog_version, data_environment, offer_key, brand, department, category,
  service_name, offer_name, pricing_mode, base_price_cents, retainer_bps,
  duration_unit, included_deliverables, non_member_revisions,
  member_revisions, turnaround, tax_group, retainer_rule, quote_trigger,
  notes, workbook_status, min_quantity, manual_approval,
  checkout_eligible, metadata
)
select
  '{CATALOG_VERSION}', 'staging', offer_key, brand, department, category,
  service_name, offer_name, pricing_mode, base_price_cents, retainer_bps,
  duration_unit, included_deliverables, non_member_revisions,
  member_revisions, turnaround, tax_group, retainer_rule, quote_trigger,
  notes, workbook_status, min_quantity, manual_approval,
  checkout_eligible,
  jsonb_build_object(
    'workbook_retainer_cents', workbook_retainer_cents,
    'workbook_member_price_cents', workbook_member_price_cents,
    'source_sha256', '{source['sha256']}'
  )
from source_rows
on conflict (catalog_version, offer_key) do update
set brand = excluded.brand,
    department = excluded.department,
    category = excluded.category,
    service_name = excluded.service_name,
    offer_name = excluded.offer_name,
    pricing_mode = excluded.pricing_mode,
    base_price_cents = excluded.base_price_cents,
    retainer_bps = excluded.retainer_bps,
    duration_unit = excluded.duration_unit,
    included_deliverables = excluded.included_deliverables,
    non_member_revisions = excluded.non_member_revisions,
    member_revisions = excluded.member_revisions,
    turnaround = excluded.turnaround,
    tax_group = excluded.tax_group,
    retainer_rule = excluded.retainer_rule,
    quote_trigger = excluded.quote_trigger,
    notes = excluded.notes,
    workbook_status = excluded.workbook_status,
    min_quantity = excluded.min_quantity,
    manual_approval = excluded.manual_approval,
    checkout_eligible = excluded.checkout_eligible,
    metadata = excluded.metadata,
    updated_at = now();

with source_rows as (
  select * from jsonb_to_recordset($catalog${add_ons}$catalog$::jsonb) as x(
    add_on_key text, department text, eligibility text, display_name text,
    pricing_mode text, price_cents integer, rate_bps integer, rule_text text,
    tax_group text, workbook_status text, manual_approval boolean,
    checkout_eligible boolean, membership_discount_eligible boolean
  )
)
insert into public.evs_catalog_add_ons (
  catalog_version, data_environment, add_on_key, department, eligibility,
  display_name, pricing_mode, price_cents, rate_bps, rule_text, tax_group,
  workbook_status, manual_approval, checkout_eligible,
  membership_discount_eligible, metadata
)
select
  '{CATALOG_VERSION}', 'staging', add_on_key, department, eligibility,
  display_name, pricing_mode, price_cents, rate_bps, rule_text, tax_group,
  workbook_status, manual_approval, checkout_eligible,
  membership_discount_eligible,
  jsonb_build_object('source_sha256', '{source['sha256']}')
from source_rows
on conflict (catalog_version, add_on_key) do update
set department = excluded.department,
    eligibility = excluded.eligibility,
    display_name = excluded.display_name,
    pricing_mode = excluded.pricing_mode,
    price_cents = excluded.price_cents,
    rate_bps = excluded.rate_bps,
    rule_text = excluded.rule_text,
    tax_group = excluded.tax_group,
    workbook_status = excluded.workbook_status,
    manual_approval = excluded.manual_approval,
    checkout_eligible = excluded.checkout_eligible,
    membership_discount_eligible = excluded.membership_discount_eligible,
    metadata = excluded.metadata,
    updated_at = now();

with source_rows as (
  select * from jsonb_to_recordset($catalog${products}$catalog$::jsonb) as x(
    product_key text, product_type text, size_or_package text,
    pricing_mode text, customer_price_cents integer, checkout_mode text,
    tax_group text, production_note text, manual_approval boolean,
    checkout_eligible boolean, membership_discount_eligible boolean
  )
)
insert into public.evs_catalog_print_products (
  catalog_version, data_environment, product_key, product_type,
  size_or_package, pricing_mode, customer_price_cents, checkout_mode,
  tax_group, production_note, manual_approval, checkout_eligible,
  membership_discount_eligible, metadata
)
select
  '{CATALOG_VERSION}', 'staging', product_key, product_type,
  size_or_package, pricing_mode, customer_price_cents, checkout_mode,
  tax_group, production_note, manual_approval, checkout_eligible,
  membership_discount_eligible,
  jsonb_build_object('source_sha256', '{source['sha256']}')
from source_rows
on conflict (catalog_version, product_key) do update
set product_type = excluded.product_type,
    size_or_package = excluded.size_or_package,
    pricing_mode = excluded.pricing_mode,
    customer_price_cents = excluded.customer_price_cents,
    checkout_mode = excluded.checkout_mode,
    tax_group = excluded.tax_group,
    production_note = excluded.production_note,
    manual_approval = excluded.manual_approval,
    checkout_eligible = excluded.checkout_eligible,
    membership_discount_eligible = excluded.membership_discount_eligible,
    metadata = excluded.metadata,
    updated_at = now();

with source_rows as (
  select * from jsonb_to_recordset($catalog${rules}$catalog$::jsonb) as x(
    rule_key text, rule_name text, required_behavior text, workbook_status text
  )
)
insert into public.evs_catalog_business_rules (
  catalog_version, data_environment, rule_key, rule_name,
  required_behavior, workbook_status, metadata
)
select
  '{CATALOG_VERSION}', 'staging', rule_key, rule_name,
  required_behavior, workbook_status,
  jsonb_build_object('source_sha256', '{source['sha256']}')
from source_rows
on conflict (catalog_version, rule_key) do update
set rule_name = excluded.rule_name,
    required_behavior = excluded.required_behavior,
    workbook_status = excluded.workbook_status,
    metadata = excluded.metadata,
    updated_at = now();

-- Fail the migration if any authoritative count is wrong after the idempotent upsert.
do $$
declare
  actual_offers integer;
  actual_add_ons integer;
  actual_prints integer;
  actual_rules integer;
begin
  select count(*) into actual_offers from public.evs_catalog_offers where catalog_version = '{CATALOG_VERSION}';
  select count(*) into actual_add_ons from public.evs_catalog_add_ons where catalog_version = '{CATALOG_VERSION}';
  select count(*) into actual_prints from public.evs_catalog_print_products where catalog_version = '{CATALOG_VERSION}';
  select count(*) into actual_rules from public.evs_catalog_business_rules where catalog_version = '{CATALOG_VERSION}';
  if actual_offers <> {counts['offers']} or actual_add_ons <> {counts['add_ons']}
     or actual_prints <> {counts['print_products']} or actual_rules <> {counts['business_rules']} then
    raise exception 'EVS catalog count mismatch: offers %, add-ons %, prints %, rules %',
      actual_offers, actual_add_ons, actual_prints, actual_rules;
  end if;
end $$;
"""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workbook", required=True, type=Path)
    parser.add_argument(
        "--json-output",
        type=Path,
        default=Path("supabase/catalog/evs-launch-v1.catalog.json"),
    )
    parser.add_argument(
        "--sql-output",
        type=Path,
        default=Path("supabase/migrations/202608020003_evs_launch_v1_catalog_seed.sql"),
    )
    args = parser.parse_args()
    if not args.workbook.is_file():
        raise SystemExit(f"Workbook not found: {args.workbook}")
    catalog = parse_workbook(args.workbook)
    args.json_output.parent.mkdir(parents=True, exist_ok=True)
    args.sql_output.parent.mkdir(parents=True, exist_ok=True)
    args.json_output.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    args.sql_output.write_text(generate_seed_sql(catalog), encoding="utf-8")
    print(
        json.dumps(
            {
                "catalog_version": CATALOG_VERSION,
                "environment": "staging",
                "publication_status": "owner_review_required",
                "counts": catalog["counts"],
                "source_sha256": catalog["source"]["sha256"],
                "json_output": str(args.json_output.resolve()),
                "sql_output": str(args.sql_output.resolve()),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
