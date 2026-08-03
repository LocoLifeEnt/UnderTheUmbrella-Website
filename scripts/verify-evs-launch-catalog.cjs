#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.resolve(__dirname, "..");
const catalogPath = path.join(root, "supabase", "catalog", "evs-launch-v1.catalog.json");
const seedPath = path.join(root, "supabase", "migrations", "202608020003_evs_launch_v1_catalog_seed.sql");
const legalDir = path.join(root, "assets", "docs", "evs");
// Verified against the private authoritative-input manifest created during safe extraction.
const expectedWorkbookSha = "a04958167fb2b567c515695ca3e9f7a8ab75d8781775c6c9006076a2771c4704";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
assert(catalog.catalog_version === "evs-launch-v1", "wrong catalog version");
assert(catalog.data_environment === "staging", "catalog is not staging");
assert(catalog.lifecycle_status === "staging_active", "catalog is not staging_active");
assert(catalog.publication_status === "owner_review_required", "owner review gate is missing");
assert(catalog.source.sha256 === expectedWorkbookSha, "authority workbook hash changed");
assert(catalog.counts.offers === 94 && catalog.offers.length === 94, "expected 94 service offers");
assert(catalog.counts.add_ons === 33 && catalog.add_ons.length === 33, "expected 33 add-ons");
assert(catalog.counts.print_products === 24 && catalog.print_products.length === 24, "expected 24 print products");
assert(catalog.counts.business_rules === 29 && catalog.business_rules.length === 29, "expected 29 rules");

const express = catalog.offers.find((row) => row.offer_key === "photography-portraits-solo-express");
assert(express?.base_price_cents === 14900, "Solo Express workbook price changed");
assert(express?.workbook_retainer_cents === 7450, "Solo Express retainer changed");
assert(express?.workbook_member_price_cents === 13410, "Solo Express member price changed");

const quoteOnly = catalog.offers.filter((row) => row.base_price_cents === null);
assert(quoteOnly.length === 1, "expected one offer without a workbook price");
assert(quoteOnly[0].manual_approval && !quoteOnly[0].checkout_eligible, "missing-price offer must remain manual");
for (const row of catalog.offers) {
  if (row.checkout_eligible) assert(Number.isInteger(row.base_price_cents), `checkout offer ${row.offer_key} lacks an integer-cent price`);
  assert(row.workbook_status !== "production", `production offer found: ${row.offer_key}`);
}
for (const row of [...catalog.add_ons, ...catalog.print_products]) {
  if (row.manual_approval) assert(!row.checkout_eligible, `manual row is checkout eligible: ${row.add_on_key || row.product_key}`);
}

const fourBySix = catalog.print_products.find((row) => row.product_key === "photo-print-4x6");
assert(fourBySix?.customer_price_cents === 300, "4x6 print workbook price changed");
assert(catalog.print_products.filter((row) => row.checkout_eligible).length === 4, "expected four auto-checkout print products");

const seed = fs.readFileSync(seedPath, "utf8");
assert(seed.includes(expectedWorkbookSha), "generated seed does not include authority hash");
assert(!seed.includes("'production'"), "generated seed contains a production SQL literal");

const legalManifest = JSON.parse(fs.readFileSync(path.join(legalDir, "legal-document-manifest.json"), "utf8"));
assert(legalManifest.documents.length === 11, "expected 11 public legal PDFs");
for (const document of legalManifest.documents) {
  assert(!document.file.startsWith("00_") && !document.file.startsWith("12_"), `private legal document published: ${document.file}`);
  const bytes = fs.readFileSync(path.join(legalDir, document.file));
  assert(crypto.createHash("sha256").update(bytes).digest("hex") === document.sha256, `legal document hash mismatch: ${document.file}`);
}

console.log(JSON.stringify({
  status: "pass",
  catalogVersion: catalog.catalog_version,
  workbookSha256: expectedWorkbookSha,
  counts: catalog.counts,
  manual: {
    offers: catalog.offers.filter((row) => row.manual_approval).length,
    addOns: catalog.add_ons.filter((row) => row.manual_approval).length,
    printProducts: catalog.print_products.filter((row) => row.manual_approval).length,
  },
  publicLegalDocuments: legalManifest.documents.length,
}, null, 2));
