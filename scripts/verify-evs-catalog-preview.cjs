const fs = require("fs");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const puppeteer = require("puppeteer-core");
const { execFileSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const port = Number(process.env.EVS_CATALOG_VERIFY_PORT || 4219);
const mockBaseUrl = `http://127.0.0.1:${port}/`;
const baseUrl = `${(process.env.EVS_PREVIEW_URL || mockBaseUrl).replace(/\/+$/, "")}/`;
const functionsBase = `${mockBaseUrl}functions/v1`;
const chromePath =
  process.env.CHROME_PATH ||
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const catalog = JSON.parse(
  fs.readFileSync(
    path.join(root, "supabase/catalog/evs-launch-v1.catalog.json"),
    "utf8",
  ),
);
const quoteRequests = [];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function mime(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".woff2": "font/woff2",
    }[extension] || "application/octet-stream"
  );
}

function jsonResponse(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  });
  response.end(JSON.stringify(body));
}

function canonicalLocalQuote(payload) {
  const offer = catalog.offers.find(
    (candidate) => candidate.offer_key === payload.offerKey,
  );
  assert(offer, `Mock quote received unknown offer ${payload.offerKey}`);
  const baseQuantity = Number(payload.baseQuantity || 1);
  const lineItems = [];
  const manualReasons = [];
  let requiresManual = Boolean(
    offer.manual_approval || !offer.checkout_eligible || offer.base_price_cents == null,
  );
  let baseSubtotal = 0;
  let eligibleServiceSubtotal = 0;
  let flatAddOnSubtotal = 0;
  let percentAddOnSubtotal = 0;
  let printSubtotal = 0;
  let taxableReviewRequired =
    String(offer.tax_group).toLowerCase() !== "digital photography";

  if (Number.isInteger(offer.base_price_cents)) {
    baseSubtotal = offer.base_price_cents * baseQuantity;
    eligibleServiceSubtotal = baseSubtotal;
    lineItems.push({
      kind: "offer",
      key: offer.offer_key,
      label: `${offer.service_name} — ${offer.offer_name}`,
      quantity: baseQuantity,
      unit_amount_cents: offer.base_price_cents,
      amount_cents: baseSubtotal,
      tax_group: offer.tax_group,
      source: catalog.catalog_version,
    });
  } else {
    manualReasons.push("offer_price_requires_quote");
  }
  if (offer.manual_approval || !offer.checkout_eligible)
    manualReasons.push("offer_requires_manual_approval");

  const addOns = (payload.addOns || []).map((item) => ({
    item,
    definition: catalog.add_ons.find(
      (candidate) => candidate.add_on_key === item.key,
    ),
  }));
  for (const { item, definition } of addOns) {
    assert(definition, `Mock quote received unknown add-on ${item.key}`);
    if (definition.manual_approval || !definition.checkout_eligible) {
      requiresManual = true;
      manualReasons.push(`add_on:${item.key}:manual_approval`);
    }
    if (!Number.isInteger(definition.rate_bps)) {
      if (Number.isInteger(definition.price_cents)) {
        const amount = definition.price_cents * item.quantity;
        flatAddOnSubtotal += amount;
        if (definition.membership_discount_eligible)
          eligibleServiceSubtotal += amount;
        lineItems.push({
          kind: "add_on",
          key: definition.add_on_key,
          label: definition.display_name,
          quantity: item.quantity,
          unit_amount_cents: definition.price_cents,
          amount_cents: amount,
          tax_group: definition.tax_group,
          source: catalog.catalog_version,
        });
      } else {
        requiresManual = true;
      }
    }
    if (
      !["digital photography", "service", "same as base"].includes(
        String(definition.tax_group).toLowerCase(),
      )
    )
      taxableReviewRequired = true;
  }
  for (const { item, definition } of addOns) {
    if (Number.isInteger(definition.rate_bps)) {
      const amount =
        Math.round((eligibleServiceSubtotal * definition.rate_bps) / 10000) *
        item.quantity;
      percentAddOnSubtotal += amount;
      lineItems.push({
        kind: "add_on_percent",
        key: definition.add_on_key,
        label: definition.display_name,
        quantity: item.quantity,
        rate_bps: definition.rate_bps,
        amount_cents: amount,
        tax_group: definition.tax_group,
        source: catalog.catalog_version,
      });
    }
  }

  for (const item of payload.printItems || []) {
    const definition = catalog.print_products.find(
      (candidate) => candidate.product_key === item.key,
    );
    assert(definition, `Mock quote received unknown print ${item.key}`);
    if (Number.isInteger(definition.customer_price_cents)) {
      const amount = definition.customer_price_cents * item.quantity;
      printSubtotal += amount;
      lineItems.push({
        kind: "print",
        key: definition.product_key,
        label: `${definition.product_type} — ${definition.size_or_package}`,
        quantity: item.quantity,
        unit_amount_cents: definition.customer_price_cents,
        amount_cents: amount,
        tax_group: definition.tax_group,
        source: catalog.catalog_version,
      });
    } else {
      requiresManual = true;
      manualReasons.push(`print:${item.key}:price_requires_quote`);
    }
    if (definition.manual_approval || !definition.checkout_eligible) {
      requiresManual = true;
      manualReasons.push(`print:${item.key}:manual_or_vendor_approval`);
    }
    taxableReviewRequired = true;
  }

  const subtotal =
    baseSubtotal + flatAddOnSubtotal + percentAddOnSubtotal + printSubtotal;
  if (taxableReviewRequired) {
    requiresManual = true;
    manualReasons.push("tax_provider_calculation_required");
  }
  const total = subtotal;
  const dueToday = Math.round((total * offer.retainer_bps) / 10000);
  const quoteBody = {
    catalog_version: catalog.catalog_version,
    data_environment: "staging",
    currency: "usd",
    offer_key: offer.offer_key,
    line_items: lineItems,
    subtotal_cents: subtotal,
    service_discount_cents: 0,
    print_discount_cents: 0,
    discount_cents: 0,
    tax_cents: 0,
    tax_status: taxableReviewRequired ? "provider_required" : "not_required",
    tax_source: null,
    total_cents: total,
    retainer_bps: offer.retainer_bps,
    amount_due_today_cents: dueToday,
    remaining_balance_cents: total - dueToday,
    membership_applied: false,
    requires_manual_quote: requiresManual,
    manual_reasons: manualReasons,
    checkout_eligible: !requiresManual,
  };
  return {
    ...quoteBody,
    quote_hash: crypto
      .createHash("sha256")
      .update(JSON.stringify(quoteBody))
      .digest("hex"),
    generated_at: new Date().toISOString(),
  };
}

function catalogPayload() {
  return {
    catalogVersion: catalog.catalog_version,
    dataEnvironment: catalog.data_environment,
    lifecycleStatus: "staging_active",
    publicationStatus: catalog.publication_status,
    source: catalog.source,
    counts: {
      offers: catalog.offers.length,
      addOns: catalog.add_ons.length,
      printProducts: catalog.print_products.length,
      businessRules: catalog.business_rules.length,
    },
    offers: catalog.offers,
    addOns: catalog.add_ons,
    printProducts: catalog.print_products,
    businessRules: catalog.business_rules,
  };
}

function startServer() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, mockBaseUrl);
    if (url.pathname === "/functions/v1/evs-catalog-preview") {
      if (request.method === "OPTIONS") {
        response.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "authorization, apikey, content-type",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
        });
        response.end();
        return;
      }
      if (request.method !== "POST") {
        jsonResponse(response, 405, { error: "Method not allowed" });
        return;
      }
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        try {
          const payload = JSON.parse(body || "{}");
          if (payload.action === "catalog") {
            jsonResponse(response, 200, catalogPayload());
            return;
          }
          if (payload.action === "quote") {
            quoteRequests.push(payload);
            jsonResponse(response, 200, {
              quote: canonicalLocalQuote(payload),
            });
            return;
          }
          jsonResponse(response, 400, { publicMessage: "Unknown action" });
        } catch (error) {
          jsonResponse(response, 400, { publicMessage: error.message });
        }
      });
      return;
    }

    if (url.pathname === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }
    if (
      url.pathname === "/assets/config/uda-public-env.local.js" &&
      !fs.existsSync(path.join(root, "assets/config/uda-public-env.local.js"))
    ) {
      response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      response.end("window.UdaPublicEnv = Object.freeze({});");
      return;
    }

    const relative = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    const requestedPath = path.resolve(root, `.${relative}`);
    if (!requestedPath.startsWith(`${root}${path.sep}`) || !fs.existsSync(requestedPath)) {
      response.writeHead(404, { "Content-Type": "text/plain" });
      response.end("Not found");
      return;
    }
    const stat = fs.statSync(requestedPath);
    if (!stat.isFile()) {
      response.writeHead(404, { "Content-Type": "text/plain" });
      response.end("Not found");
      return;
    }
    response.writeHead(200, { "Content-Type": mime(requestedPath) });
    fs.createReadStream(requestedPath).pipe(response);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

async function choose(page, selector, stateKey, value) {
  const selected = await page.select(selector, value);
  assert(selected.includes(value), `Missing ${selector} option ${value}`);
  try {
    await page.waitForFunction(
      (key, expected) => window.UtuEvsBookingBuilder.getState()[key] === expected,
      { timeout: 5000 },
      stateKey,
      value,
    );
  } catch (error) {
    const snapshot = await page.evaluate(
      (query) => ({
        state: window.UtuEvsBookingBuilder.getState(),
        options: [...document.querySelector(query).options].map((option) => option.value),
      }),
      selector,
    );
    throw new Error(
      `Selection ${stateKey}=${value} did not settle: ${JSON.stringify(snapshot)}`,
      { cause: error },
    );
  }
}

async function selectPath(page, department, category, service) {
  await choose(
    page,
    '[data-catalog-select="department"]',
    "department",
    department,
  );
  await choose(
    page,
    '[data-catalog-select="category"]',
    "category",
    category,
  );
  await choose(
    page,
    '[data-catalog-select="service"]',
    "serviceName",
    service,
  );
}

function verifyStaticContracts() {
  assert(catalog.catalog_version === "evs-launch-v1", "Wrong catalog version");
  assert(catalog.data_environment === "staging", "Catalog must remain staging-only");
  assert(catalog.offers.length === 94, "Expected 94 workbook offers");
  assert(catalog.add_ons.length === 33, "Expected 33 workbook add-ons");
  assert(catalog.print_products.length === 24, "Expected 24 workbook print products");
  assert(catalog.business_rules.length === 29, "Expected 29 workbook rules");
  const manualOffer = catalog.offers.find(
    (offer) => offer.offer_key === "videography-entertainment-short-films-custom-production",
  );
  assert(
    manualOffer?.base_price_cents == null && manualOffer.manual_approval,
    "Short Films manual-approval offer drifted",
  );
  const express = catalog.offers.find(
    (offer) => offer.offer_key === "photography-portraits-solo-express",
  );
  assert(express?.base_price_cents === 14900, "Solo Express workbook price drifted");

  const builder = fs.readFileSync(path.join(root, "assets/evs-booking-builder.js"), "utf8");
  const html = fs.readFileSync(path.join(root, "pages/evs.html"), "utf8");
  const edge = fs.readFileSync(
    path.join(root, "supabase/functions/evs-catalog-preview/index.ts"),
    "utf8",
  );
  const app = fs.readFileSync(path.join(root, "assets/app.js"), "utf8");
  assert(
    builder.includes('const CATALOG_VERSION = "evs-launch-v1"') &&
      builder.includes('action: "catalog"') &&
      builder.includes('action: "quote"'),
    "Frontend is not pinned to catalog and quote endpoint actions",
  );
  assert(
    !/\b14900\b|\b219900\b|\b3500\b/.test(builder),
    "Frontend contains duplicated workbook price literals",
  );
  assert(
    builder.includes("quote.subtotal_cents") &&
      builder.includes("quote.total_cents") &&
      !builder.includes("calculateQuote"),
    "Frontend must render canonical response fields without a browser quote engine",
  );
  assert(
    html.includes("data-evs-catalog-builder") &&
      html.includes("evs-booking-builder.css") &&
      !html.includes("evs-pricing.config.js"),
    "EVS page is not using the catalog-driven builder exclusively",
  );
  assert(
    edge.includes("evs_quote_catalog_v1") &&
      edge.includes("p_membership_active: false") &&
      edge.includes("p_tax_cents: null") &&
      edge.includes("SUPABASE_SERVICE_ROLE_KEY"),
    "Edge endpoint does not safely call the service-role-only canonical quote RPC",
  );
  assert(
    app.includes("EVS now follows its href") &&
      !/const evsCard[\s\S]{0,180}event\.preventDefault\(\)/.test(app),
    "Home EVS card still activates the retired browser-priced prototype",
  );
  const protectedDiff = execFileSync(
    "git",
    ["diff", "--name-only", "--", "supabase/functions/create-evs-checkout-intent"],
    { cwd: root, encoding: "utf8" },
  ).trim();
  assert(!protectedDiff, "create-evs-checkout-intent was modified");
}

async function main() {
  verifyStaticContracts();
  assert(fs.existsSync(chromePath), `Chrome not found at ${chromePath}`);
  const server = await startServer();
  let browser;
  const browserErrors = [];
  try {
    browser = await puppeteer.launch({
      executablePath: chromePath,
      headless: true,
      args: ["--no-first-run", "--no-default-browser-check", "--disable-gpu"],
    });
    const page = await browser.newPage();
    page.on("pageerror", (error) => browserErrors.push(error.message));
    page.on("response", (response) => {
      if (
        response.status() >= 400 &&
        !response.url().endsWith(
          "/assets/brand/under-da-umbrella/svg/Under_Da_Umbrella_Black_Transparent.svg",
        )
      )
        browserErrors.push(`${response.status()} ${response.url()}`);
    });
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        !message.text().startsWith("Failed to load resource:")
      )
        browserErrors.push(message.text());
    });
    await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
    await page.goto(
      `${baseUrl}pages/evs.html?mode=development&functionsBase=${encodeURIComponent(functionsBase)}`,
      { waitUntil: "networkidle0" },
    );
    await page.waitForFunction(
      () => window.UtuEvsBookingBuilder?.getState().status === "ready",
    );
    await page.waitForFunction(
      () => window.UtuEvsBookingBuilder?.getState().quoteStatus === "ready",
    );

    const initial = await page.evaluate(() => ({
      state: window.UtuEvsBookingBuilder.getState(),
      text: document.querySelector("[data-evs-catalog-builder]").textContent,
      busy: document.querySelector("[data-evs-catalog-builder]").getAttribute("aria-busy"),
      departments: [...document.querySelector('[data-catalog-select="department"]').options].map(
        (option) => option.value,
      ),
    }));
    assert(initial.busy === "false", "Catalog root remained aria-busy after load");
    assert(
      JSON.stringify(initial.departments) ===
        JSON.stringify(["Photography", "Videography", "Graphic Design"]),
      "Department hierarchy did not render in workbook order",
    );
    assert(
      initial.state.catalog.offers.length === 94 &&
        initial.state.catalog.addOns.length === 33 &&
        initial.state.catalog.printProducts.length === 24,
      "Browser did not load the complete staging catalog",
    );
    assert(
      initial.text.includes("Express") &&
        initial.text.includes("$149.00") &&
        initial.text.includes("Server quote ready") &&
        initial.text.includes("$149.00"),
      `Exact Solo Express catalog price/server quote did not render: ${JSON.stringify({ offerKey: initial.state.offerKey, quoteStatus: initial.state.quoteStatus, quote: initial.state.quote, text: initial.text.slice(0, 1600) })}`,
    );

    await selectPath(page, "Videography", "Entertainment", "Short Films");
    await page.waitForFunction(
      () => window.UtuEvsBookingBuilder.getState().quoteStatus === "ready",
    );
    const manual = await page.evaluate(() => ({
      text: document.querySelector("[data-evs-catalog-builder]").textContent,
      quote: window.UtuEvsBookingBuilder.getQuote(),
    }));
    assert(
      manual.text.includes("Custom Production") &&
        manual.text.includes("Quote required") &&
        manual.text.includes("Manual approval"),
      "Manual-approval offer labeling is incomplete",
    );
    assert(
      manual.quote.requires_manual_quote &&
        manual.quote.manual_reasons.includes("offer_price_requires_quote"),
      "Manual offer did not use a server manual quote response",
    );

    await selectPath(page, "Videography", "Editing", "Video Editing");
    const videoEditing = await page.evaluate(() =>
      document.querySelector("[data-evs-catalog-builder]").textContent,
    );
    assert(
      videoEditing.includes("Prints") &&
        videoEditing.includes("No workbook print products") &&
        !videoEditing.includes("Basic background removal"),
      "Irrelevant photo add-ons/prints leaked into a video editing path",
    );

    await selectPath(page, "Photography", "Portraits", "Solo");
    await page.waitForSelector(
      'input[data-addon-choice][value="photography-all-portrait-paths-extra-finished-image"]',
    );
    const relevant = await page.evaluate(() => ({
      text: document.querySelector("[data-addons-section]").textContent,
      hasVideoCapture: Boolean(
        document.querySelector(
          'input[data-addon-choice][value="videography-all-capture-paths-additional-capture-hour"]',
        ),
      ),
    }));
    assert(
      relevant.text.includes("Extra finished image") &&
        relevant.text.includes("$20.00") &&
        relevant.text.includes("Basic background removal") &&
        !relevant.hasVideoCapture,
      "Relevant/cross-service add-on filtering failed",
    );
    await page.click(
      'input[data-addon-choice][value="photography-all-portrait-paths-extra-finished-image"]',
    );
    await page.waitForFunction(
      () => window.UtuEvsBookingBuilder.getQuote()?.total_cents === 16900,
    );
    const pricedQuote = await page.evaluate(() => ({
      quote: window.UtuEvsBookingBuilder.getQuote(),
      text: document.querySelector("[data-server-quote]").textContent,
    }));
    assert(
      pricedQuote.quote.subtotal_cents === 16900 &&
        pricedQuote.quote.amount_due_today_cents === 8450 &&
        pricedQuote.text.includes("$169.00") &&
        pricedQuote.text.includes("$84.50"),
      "Canonical server quote amounts did not render exactly",
    );
    const latestRequest = quoteRequests.at(-1);
    assert(
      latestRequest.offerKey === "photography-portraits-solo-express" &&
        latestRequest.addOns[0].key ===
          "photography-all-portrait-paths-extra-finished-image" &&
        !Object.keys(latestRequest).some((key) => /cents|subtotal|total|tax/i.test(key)),
      "Browser sent calculated money fields instead of catalog keys/quantities",
    );

    await page.click(
      'input[data-print-choice][value="photo-print-11x14"]',
    );
    await page.waitForFunction(
      () => window.UtuEvsBookingBuilder.getQuote()?.total_cents === 20400,
    );
    const printQuote = await page.evaluate(() => ({
      text: document.querySelector("[data-evs-catalog-builder]").textContent,
      quote: window.UtuEvsBookingBuilder.getQuote(),
    }));
    assert(
      printQuote.text.includes("11x14") &&
        printQuote.text.includes("$35.00") &&
        printQuote.text.includes("Provider calculation required") &&
        printQuote.quote.requires_manual_quote &&
        printQuote.quote.tax_status === "provider_required",
      "Manual/vendor print and tax-provider state did not render",
    );

    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    const mobile = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
      selectWidth: document.querySelector('[data-catalog-select="department"]').getBoundingClientRect().width,
      rootWidth: document.querySelector("[data-evs-catalog-builder]").getBoundingClientRect().width,
    }));
    assert(
      mobile.scroll <= mobile.viewport + 1 &&
        mobile.selectWidth > 250 &&
        mobile.rootWidth <= mobile.viewport,
      `Mobile layout overflows: ${JSON.stringify(mobile)}`,
    );
    assert(!browserErrors.length, `Browser errors: ${browserErrors.join(" | ")}`);

    console.log(
      JSON.stringify(
        {
          status: "passed",
          catalogVersion: catalog.catalog_version,
          catalogCounts: catalog.counts,
          quoteRequests: quoteRequests.length,
          verified: [
            "department-category-service-offer hierarchy",
            "exact workbook prices and manual labels",
            "relevant add-ons and prints",
            "server-only quote payload and response rendering",
            "mobile no-overflow layout",
            "protected checkout function untouched",
          ],
        },
        null,
        2,
      ),
    );
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exitCode = 1;
});
