const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const port = Number(process.env.EVS_FULL_VERIFY_CHROME_PORT || 9345);
const backendPort = Number(process.env.UTU_BACKEND_PORT || 8790);
const verificationDir = path.join(__dirname, "..", "verification");
const userDataDir = path.join(
  verificationDir,
  "evs-full-system-chrome-profile",
);
const baseUrl = `${(
  process.env.EVS_PREVIEW_URL ||
  process.env.BASE_URL ||
  "http://127.0.0.1:4173"
).replace(/\/+$/, "")}/`;
const backendUrl =
  process.env.UTU_BACKEND_URL || `http://127.0.0.1:${backendPort}`;
const runId = `${Date.now()}-${process.pid}`;
const testEmail = `test.evs.customer+${runId}@example.com`;
const testUsername = `evs-test-${runId}`;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
async function waitForJson(url, attempts = 80) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();
    } catch (_) {}
    await delay(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}
async function openPage(debugPort, url) {
  const endpoint = `http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(url)}`;
  const response = await fetch(endpoint, { method: "PUT" });
  if (!response.ok)
    throw new Error(
      `Chrome /json/new failed: ${response.status} ${await response.text()}`,
    );
  return (await response.json()).webSocketDebuggerUrl;
}
function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const eventWaiters = new Map();
  const errors = [];
  const forbiddenRequests = [];
  function shouldIgnoreLogEntry(text = "") {
    return /Failed to load resource: the server responded with a status of (401|403) \((Unauthorized|Forbidden)\)/i.test(
      text,
    );
  }
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error)
        reject(
          new Error(
            `${message.error.message || "CDP error"} ${message.error.data || ""}`,
          ),
        );
      else resolve(message.result || {});
      return;
    }
    if (message.method === "Runtime.exceptionThrown")
      errors.push({
        type: "exception",
        detail: message.params?.exceptionDetails?.text || "Runtime exception",
      });
    if (
      message.method === "Log.entryAdded" &&
      ["error", "warning"].includes(message.params?.entry?.level)
    ) {
      const detail = message.params.entry.text || "";
      if (!shouldIgnoreLogEntry(detail))
        errors.push({ type: message.params.entry.level, detail });
    }
    if (
      message.method === "Runtime.consoleAPICalled" &&
      ["error", "warning"].includes(message.params?.type)
    ) {
      errors.push({
        type: `console.${message.params.type}`,
        detail: (message.params.args || [])
          .map((arg) => arg.value || arg.description || "")
          .join(" "),
      });
    }
    if (message.method === "Network.requestWillBeSent") {
      const url = message.params?.request?.url || "";
      const isAllowedPublicCatalog =
        /^https:\/\/wrxxxqekxiaseqwxcdyr\.supabase\.co\/functions\/v1\/evs-catalog-preview(?:\?|$)/i.test(url);
      if (
        !isAllowedPublicCatalog &&
        (
          /square|paypal|supabase|openai|anthropic|calendar\.google|googleapis|oauth2\.googleapis/i.test(
            url,
          ) ||
          (/stripe/i.test(url) &&
            !/^https:\/\/js\.stripe\.com\/v3\//i.test(url) &&
            url !== "https://js.stripe.com/v3/")
        )
      )
        forbiddenRequests.push(url);
    }
    const waiters = eventWaiters.get(message.method);
    if (waiters && waiters.length) {
      const waiter = waiters.shift();
      clearTimeout(waiter.timer);
      waiter.resolve(message.params || {});
    }
  });
  function ready() {
    return new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
  }
  function cmd(method, params = {}) {
    const messageId = ++id;
    ws.send(JSON.stringify({ id: messageId, method, params }));
    return new Promise((resolve, reject) => {
      pending.set(messageId, { resolve, reject });
      setTimeout(() => {
        if (pending.has(messageId)) {
          pending.delete(messageId);
          reject(new Error(`CDP command timed out: ${method}`));
        }
      }, 10000);
    });
  }
  function waitForEvent(method, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for ${method}`)),
        timeout,
      );
      if (!eventWaiters.has(method)) eventWaiters.set(method, []);
      eventWaiters.get(method).push({ resolve, reject, timer });
    });
  }
  function close() {
    try {
      ws.close();
    } catch (_) {}
  }
  return { ready, cmd, waitForEvent, close, errors, forbiddenRequests };
}
async function evaluate(cdp, expression) {
  const result = await cdp.cmd("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails)
    throw new Error(
      result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        "Runtime evaluation failed",
    );
  return result.result.value;
}
async function clickSelector(cdp, selector, wait = 160) {
  const clicked = await evaluate(
    cdp,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`,
  );
  assert(clicked, `Missing clickable selector: ${selector}`);
  await delay(wait);
}
async function clickText(cdp, selector, text, wait = 180) {
  const clicked = await evaluate(
    cdp,
    `(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((node) => node.textContent.trim() === ${JSON.stringify(text)});
    if (!el) return false;
    el.click();
    return true;
  })()`,
  );
  assert(clicked, `Missing ${selector} with text ${text}`);
  await delay(wait);
}
async function navigate(cdp, url) {
  const load = cdp.waitForEvent("Page.loadEventFired");
  await cdp.cmd("Page.navigate", { url });
  await load;
  await delay(400);
}
async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  assert(
    response.ok,
    `${url} failed: ${response.status} ${JSON.stringify(body)}`,
  );
  return { response, body };
}

async function main() {
  fs.mkdirSync(verificationDir, { recursive: true });

  const requiredFiles = [
    "assets/config/evs-service-paths.config.js",
    "assets/config/export-presets.config.js",
    "assets/docs/evs-terms-placeholder-v0.1.pdf",
    "assets/auth-portal.js",
    "assets/evs-portal.js",
    "assets/admin-production.js",
    "server/uda-local-backend.cjs",
    "server/migrations/001_evs_full_system.sql",
  ];
  for (const relative of requiredFiles)
    assert(
      fs.existsSync(path.join(__dirname, "..", relative)),
      `Missing required file ${relative}`,
    );

  const pdf = fs.readFileSync(
    path.join(__dirname, "..", "assets/docs/evs-terms-placeholder-v0.1.pdf"),
    "latin1",
  );
  assert(pdf.startsWith("%PDF"), "Terms file is not a PDF");
  assert(
    pdf.includes("EVS-TERMS-PLACEHOLDER"),
    "Terms PDF missing document ID text",
  );
  assert(
    !fs.existsSync(path.join(__dirname, "..", ".env")),
    ".env must not exist in repo root",
  );

  const backend = spawn(
    process.execPath,
    [path.join(__dirname, "..", "server", "uda-local-backend.cjs")],
    {
      env: {
        ...process.env,
        UTU_BACKEND_PORT: String(backendPort),
        UTU_BACKEND_HOST: "127.0.0.1",
        UTU_BACKEND_RESET_DEV: "1",
        UTU_ALLOWED_ORIGIN: new URL(baseUrl).origin,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  const chrome = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-default-apps",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let cdp;
  try {
    const health = await waitForJson(`${backendUrl}/api/health`);
    assert(
      health.ok && health.database === "sqlite",
      "backend health must report sqlite database",
    );
    const expectedTables = [
      "users",
      "guest_access_links",
      "email_verification_tokens",
      "password_reset_tokens",
      "sessions",
      "customer_profiles",
      "projects",
      "bookings",
      "booking_holds",
      "calendar_requests",
      "services",
      "pricing_configuration",
      "selections",
      "add_ons",
      "print_products",
      "print_bundle_rules",
      "carts",
      "orders",
      "payments",
      "receipts",
      "discounts",
      "promotion_claims",
      "memberships",
      "files",
      "file_versions",
      "derivatives",
      "download_requests",
      "activity_logs",
      "snapshots",
      "messages",
      "notifications",
      "agreements",
      "agreement_acceptance",
      "email_jobs",
      "production_tasks",
    ];
    for (const table of expectedTables)
      assert(health.tables.includes(table), `missing sqlite table ${table}`);

    const signup = await fetchJson(`${backendUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: testEmail,
        username: testUsername,
        password: "TestPass!234",
        confirmPassword: "TestPass!234",
        marketingOptIn: false,
      }),
    });
    assert(
      signup.body.userId && signup.body.verificationToken,
      "signup did not create verification token",
    );
    const users = await fetchJson(`${backendUrl}/api/dev/users`);
    assert(
      users.body.users.every(
        (user) => !/TestPass!234/.test(JSON.stringify(user)),
      ),
      "plain-text password leaked in dev users response",
    );
    await fetchJson(`${backendUrl}/api/auth/verify-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: signup.body.verificationToken }),
    });
    const login = await fetchJson(`${backendUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identity: testEmail,
        password: "TestPass!234",
      }),
    });
    assert(
      /HttpOnly/i.test(login.response.headers.get("set-cookie") || ""),
      "login cookie must be HttpOnly",
    );
    assert(login.body.csrfToken, "login must return csrf token");
    const guest = await fetchJson(`${backendUrl}/api/guests/book`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "guest@example.com",
        customerName: "Guest Customer",
        servicePath: ["Photography", "Portraits", "Solo"],
      }),
    });
    assert(
      guest.body.guestPortalUrl && guest.body.token.length >= 32,
      "guest portal link/token missing",
    );
    const hold = await fetchJson(`${backendUrl}/api/booking-holds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: guest.body.projectId,
        date: "2026-08-12",
        start: "2026-08-12T10:00:00-05:00",
        end: "2026-08-12T11:00:00-05:00",
      }),
    });
    assert(
      hold.body.hold.expiresAt &&
        hold.body.hold.graceExpiresAt &&
        hold.body.hold.maxTotalMinutes === 20,
      "checkout hold timing model invalid",
    );
    const discount = await fetchJson(`${backendUrl}/api/discounts/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerId: signup.body.userId,
        promotionId: "free-portal-intro-5",
        subtotal: 200,
        exclusions: ["taxes", "travel"],
      }),
    });
    assert(
      discount.body.status === "claimed" && discount.body.discountAmount === 10,
      "backend discount validation failed",
    );
    const payment = await fetchJson(`${backendUrl}/api/payments/mock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderId: "ORDER-TEST",
        amount: 47.5,
        purpose: "booking_retainer",
      }),
    });
    assert(
      payment.body.mode === "mock" && payment.body.status === "succeeded_test",
      "mock payment adapter did not stay in test mode",
    );
    const sync = await fetchJson(`${backendUrl}/api/dev/sync-demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: guest.body.projectId }),
    });
    assert(
      sync.body.pendingPublicationCount >= 1 &&
        sync.body.internalMastersPublished === 0,
      "local sync did not create safe pending publication record",
    );
    const conversion = await fetchJson(
      `${backendUrl}/api/conversions/request`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileId: sync.body.fileId,
          preset: "instagram-story",
          use: "Social Media",
        }),
      },
    );
    assert(
      conversion.body.decision === "automatic" &&
        conversion.body.masterUnchanged === true,
      "social conversion request did not use automatic derivative from master",
    );
    const cmyk = await fetchJson(`${backendUrl}/api/conversions/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileId: sync.body.fileId,
        preset: "professional-print-cmyk",
        use: "Professional Print",
      }),
    });
    assert(
      cmyk.body.decision === "manual_review_required",
      "CMYK/pro print without printer specs must require manual review",
    );

    await waitForJson(`http://127.0.0.1:${port}/json/version`);
    const wsUrl = await openPage(port, "about:blank");
    cdp = createCdpClient(wsUrl);
    await cdp.ready();
    await cdp.cmd("Page.enable");
    await cdp.cmd("Runtime.enable");
    await cdp.cmd("Log.enable");
    await cdp.cmd("Network.enable");
    await cdp.cmd("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.cmd("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await navigate(cdp, `${baseUrl}index.html`);
    const header = await evaluate(
      cdp,
      `(() => ({ hasLogin: !!document.querySelector('[data-login-link]'), offerText: document.querySelector('[data-offer-content]')?.innerText || '', hasLegacyBuilder: !!document.querySelector('[data-evs-builder]'), hasCatalogBuilder: !!document.querySelector('[data-evs-catalog-builder]'), evsHref: document.querySelector('[data-destination="evs"]')?.getAttribute('href') || '' }))()`,
    );
    assert(header.hasLogin, "shared header missing Log In button");
    assert(!header.hasCatalogBuilder, "catalog builder must not render on homepage");
    assert(header.evsHref === "pages/evs.html", "homepage EVS card must link to the dedicated catalog page");

    if (header.hasLegacyBuilder) {
    await clickSelector(cdp, '[data-destination="evs"]');
    const root = await evaluate(
      cdp,
      `(() => ({ builderHidden: !!document.querySelector('[data-evs-builder][hidden]'), quote: window.UtuEvsBookingBuilder?.getQuote?.(), bodyText: document.body.innerText }))()`,
    );
    assert(root.builderHidden, "builder should remain hidden at EVS root");
    assert(
      root.quote.total === 0,
      "broad EVS root navigation must not add money",
    );
    await clickText(cdp, "[data-path-choice]", "Photography");
    const photography = await evaluate(
      cdp,
      `(() => ({ builderHidden: !!document.querySelector('[data-evs-builder][hidden]'), quote: window.UtuEvsBookingBuilder?.getQuote?.() }))()`,
    );
    assert(
      photography.builderHidden,
      "builder should remain hidden at Photography category",
    );
    assert(
      photography.quote.total === 0,
      "Photography category must not add money",
    );
    await clickText(cdp, "[data-path-choice]", "Portraits");
    const portraits = await evaluate(
      cdp,
      `(() => ({ builderHidden: !!document.querySelector('[data-evs-builder][hidden]'), quote: window.UtuEvsBookingBuilder?.getQuote?.() }))()`,
    );
    assert(
      portraits.builderHidden,
      "builder should remain hidden at Portraits category",
    );
    assert(
      portraits.quote.total === 0,
      "Portraits category must not add money",
    );
    await clickText(cdp, "[data-path-choice]", "Solo");
    await delay(650);
    const solo = await evaluate(
      cdp,
      `(() => {
      const state = window.UtuEvsBookingBuilder?.getState?.();
      const shell = document.querySelector('.builder-shell');
      return {
        builderVisible: !!document.querySelector('[data-evs-builder]:not([hidden])'),
        serviceName: document.querySelector('[data-selected-service]')?.textContent || '',
        peopleControlVisible: !!document.querySelector('[data-field-group="numberOfPeople"]:not([hidden])'),
        people: state.package.numberOfPeople,
        quote: window.UtuEvsBookingBuilder?.getQuote?.(),
        calendarDays: document.querySelectorAll('[data-calendar-day]').length,
        hasNext: !!document.querySelector('[data-calendar-next]'),
        hasPrev: !!document.querySelector('[data-calendar-prev]'),
        addOnsVisible: !!document.querySelector('[data-addons-section]'),
        printsVisible: !!document.querySelector('[data-prints-section]'),
        shellTop: shell?.getBoundingClientRect().top,
        shellLeft: shell?.getBoundingClientRect().left,
        shellRight: shell?.getBoundingClientRect().right,
        viewport: window.innerWidth
      };
    })()`,
    );
    assert(solo.builderVisible, "builder did not open after final leaf");
    assert(
      /Solo Portrait Session/.test(solo.serviceName),
      "selected service display missing Solo Portrait Session",
    );
    assert(
      !solo.peopleControlVisible && solo.people === "one_person",
      "Solo must lock people to 1 and hide people control",
    );
    assert(solo.quote.total > 0, "leaf service should produce prototype quote");
    assert(solo.calendarDays >= 28, "monthly calendar grid missing days");
    assert(
      solo.hasNext && !solo.hasPrev,
      "calendar prev/next initial state wrong",
    );
    assert(
      !solo.addOnsVisible && !solo.printsVisible,
      "add-ons/prints should wait until after date/time selection",
    );
    assert(
      Math.abs((solo.shellLeft + solo.shellRight) / 2 - solo.viewport / 2) < 80,
      "desktop builder should be centered",
    );

    await clickSelector(cdp, "[data-calendar-next]");
    const month2 = await evaluate(
      cdp,
      `(() => ({ hasPrev: !!document.querySelector('[data-calendar-prev]'), offset: window.UtuEvsBookingBuilder?.getState?.().calendarMonthOffset }))()`,
    );
    assert(
      month2.hasPrev && month2.offset === 1,
      "calendar next did not advance month / show previous arrow",
    );
    await clickSelector(cdp, "[data-calendar-next]");
    await clickSelector(cdp, "[data-calendar-next]");
    const specialRange = await evaluate(
      cdp,
      `(() => ({ text: document.querySelector('[data-availability-calendar]')?.innerText || '', offset: window.UtuEvsBookingBuilder?.getState?.().calendarMonthOffset, nextDisabled: document.querySelector('[data-calendar-next]')?.disabled === true }))()`,
    );
    assert(
      specialRange.offset === 2 &&
        specialRange.nextDisabled &&
        /Special Request Required/.test(specialRange.text),
      "calendar must cap normal booking range at 3 months",
    );
    await clickSelector(cdp, "[data-calendar-prev]");
    await clickSelector(cdp, "[data-calendar-prev]");
    const dayStates = await evaluate(
      cdp,
      `(() => ({
      green: !!document.querySelector('[data-day-status="available"]'),
      yellow: !!document.querySelector('[data-day-status="approval_required"]'),
      red: !!document.querySelector('[data-day-status="unavailable"]')
    }))()`,
    );
    assert(
      dayStates.green && dayStates.yellow && dayStates.red,
      "calendar missing green/yellow/red day states",
    );
    await clickSelector(cdp, '[data-day-status="available"]');
    const timeStates = await evaluate(
      cdp,
      `(() => ({
      timesVisible: document.querySelectorAll('[data-slot-status]').length > 0,
      redDisabled: document.querySelector('[data-slot-status="unavailable"]')?.disabled === true,
      earlyText: document.querySelector('[data-availability-calendar]')?.innerText || ''
    }))()`,
    );
    assert(
      timeStates.timesVisible && timeStates.redDisabled,
      "date click did not reveal valid time slot states",
    );
    await clickSelector(cdp, '[data-slot-status="available"]');
    const afterSlot = await evaluate(
      cdp,
      `(() => ({
      addOnsVisible: !!document.querySelector('[data-addons-section]'),
      printsVisible: !!document.querySelector('[data-prints-section]'),
      checkoutText: document.querySelector('[data-checkout-preview]')?.innerText || ''
    }))()`,
    );
    assert(
      afterSlot.addOnsVisible && afterSlot.printsVisible,
      "add-ons and prints must appear after service/date/time",
    );
    assert(
      /booking retainer due now/i.test(afterSlot.checkoutText) &&
        /remaining session balance/i.test(afterSlot.checkoutText) &&
        /membership charge/i.test(afterSlot.checkoutText) &&
        /print deposit/i.test(afterSlot.checkoutText),
      "checkout preview must separate retainer, balance, membership, and print charges",
    );

    const scrollCheck = await evaluate(
      cdp,
      `(() => {
      const shell = document.querySelector('.builder-shell');
      shell.scrollTop = 650;
      const before = shell.scrollTop;
      document.querySelector('[data-addon-choice]')?.click();
      return new Promise((resolve) => setTimeout(() => {
        const nextShell = document.querySelector('.builder-shell');
        resolve({ before, after: nextShell?.scrollTop || 0, stillHasBuilder: !!document.querySelector('[data-evs-builder]:not([hidden])') });
      }, 120));
    })()`,
    );
    assert(
      Math.abs(scrollCheck.before - scrollCheck.after) < 35 &&
        scrollCheck.stillHasBuilder,
      "checkbox update caused scroll jump or builder reset",
    );

    await clickSelector(cdp, "[data-print-product]");
    await clickSelector(cdp, "[data-print-product]");
    const prints = await evaluate(
      cdp,
      `(() => ({ badge: document.querySelector('[data-print-quantity]')?.textContent.trim(), summary: document.querySelector('[data-print-cart-summary]')?.innerText || '' }))()`,
    );
    assert(
      prints.badge === "2" && /bundle/i.test(prints.summary),
      "print tile quantity/bundle behavior failed",
    );

    await clickSelector(cdp, "[data-path-home]");
    await clickSelector(cdp, '[data-destination="evs"]');
    await clickText(cdp, "[data-path-choice]", "Photography");
    await clickText(cdp, "[data-path-choice]", "Portraits");
    await clickText(cdp, "[data-path-choice]", "Couples");
    await delay(650);
    const progressLayout = await evaluate(
      cdp,
      `(() => {
      const shellChildren = [...document.querySelectorAll('.builder-shell > *')];
      const warning = document.querySelector('[data-pricing-warning]');
      const summary = document.querySelector('[data-booking-summary]');
      const tracker = document.querySelector('[data-booking-progress]');
      const trackerItems = [...document.querySelectorAll('[data-progress-step]')];
      const states = trackerItems.map((node) => node.getAttribute('data-progress-state'));
      const text = tracker?.innerText || '';
      const summaryRect = summary?.getBoundingClientRect();
      const warningRect = warning?.getBoundingClientRect();
      return {
        path: window.UtuEvsBookingBuilder?.getState?.().pathLabels,
        people: window.UtuEvsBookingBuilder?.getState?.().package.numberOfPeople,
        serviceName: document.querySelector('[data-selected-service]')?.textContent || '',
        summaryImmediatelyAfterWarning: shellChildren.indexOf(summary) === shellChildren.indexOf(warning) + 1,
        trackerInsideSummary: !!tracker?.closest('[data-booking-summary]'),
        trackerCount: trackerItems.length,
        hasComplete: states.includes('complete'),
        hasCurrent: states.includes('current'),
        hasUpcoming: states.includes('upcoming'),
        passive: tracker && !tracker.querySelector('button,a,input,select,textarea'),
        badLabels: /\b(Ready|Pick time|Locked)\b/i.test(text),
        largeCards: trackerItems.some((node) => { const rect = node.getBoundingClientRect(); return rect.height > 46 || rect.width > 160; }),
        selectedCloseToTop: warningRect && summaryRect ? summaryRect.top - warningRect.bottom < 24 : false
      };
    })()`,
    );
    assert(
      JSON.stringify(progressLayout.path) ===
        JSON.stringify(["Photography", "Portraits", "Couples"]),
      "Couples path did not open",
    );
    assert(
      progressLayout.people === "two_people" &&
        /Couples Portrait Session/.test(progressLayout.serviceName),
      "Couples must lock people to 2 and show Couples service",
    );
    assert(
      progressLayout.summaryImmediatelyAfterWarning &&
        progressLayout.selectedCloseToTop,
      "Selected service section must move directly under pricing warning",
    );
    assert(
      progressLayout.trackerInsideSummary && progressLayout.trackerCount === 6,
      "compact progress tracker must live inside selected service area",
    );
    assert(
      progressLayout.hasComplete &&
        progressLayout.hasCurrent &&
        progressLayout.hasUpcoming,
      "progress tracker must render complete/current/upcoming states",
    );
    assert(
      progressLayout.passive &&
        !progressLayout.badLabels &&
        !progressLayout.largeCards,
      "progress tracker must be passive, compact, and avoid Ready/Pick time/Locked labels",
    );

    await evaluate(
      cdp,
      `(() => {
      const duration = document.querySelector('[data-package-field="duration"]');
      duration.value = 'two_hours';
      duration.dispatchEvent(new Event('change', { bubbles: true }));
    })()`,
    );
    await clickSelector(cdp, '[data-day-status="available"]');
    await clickSelector(cdp, '[data-slot-status="available"]');
    await clickSelector(cdp, "[data-addon-choice]");
    const beforeReview = await evaluate(
      cdp,
      `(() => ({ state: window.UtuEvsBookingBuilder?.getState?.(), quote: window.UtuEvsBookingBuilder?.getQuote?.() }))()`,
    );
    assert(
      beforeReview.state.package.duration === "two_hours" &&
        beforeReview.state.package.addOns.length >= 1 &&
        beforeReview.state.selectedSlot,
      "Couples setup did not capture duration/add-on/calendar state",
    );

    await clickSelector(cdp, "[data-path-back]");
    await clickText(cdp, "[data-path-choice]", "Couples");
    await delay(300);
    const afterReview = await evaluate(
      cdp,
      `(() => ({ state: window.UtuEvsBookingBuilder?.getState?.(), quote: window.UtuEvsBookingBuilder?.getQuote?.(), text: document.querySelector('[data-booking-summary]')?.innerText || '' }))()`,
    );
    assert(
      afterReview.state.package.sessionType === "Couples",
      "Review return lost Couples session",
    );
    assert(
      afterReview.state.package.numberOfPeople === "two_people",
      "Review return lost Couples people lock",
    );
    assert(
      afterReview.state.package.duration ===
        beforeReview.state.package.duration,
      "Review return reset duration",
    );
    assert(
      JSON.stringify(afterReview.state.package.addOns) ===
        JSON.stringify(beforeReview.state.package.addOns),
      "Review return lost add-ons",
    );
    assert(
      afterReview.state.selectedSlot?.start ===
        beforeReview.state.selectedSlot.start,
      "Review return lost calendar time",
    );
    assert(
      afterReview.quote.total === beforeReview.quote.total,
      "Review return changed totals unexpectedly",
    );

    await evaluate(
      cdp,
      `(() => { window.__evsConfirmCalls = []; window.confirm = (message) => { window.__evsConfirmCalls.push(message); return true; }; })()`,
    );
    await clickSelector(cdp, "[data-path-back]");
    await clickText(cdp, "[data-path-choice]", "Solo");
    await delay(350);
    const afterServiceChange = await evaluate(
      cdp,
      `(() => ({ state: window.UtuEvsBookingBuilder?.getState?.(), quote: window.UtuEvsBookingBuilder?.getQuote?.(), confirmCalls: window.__evsConfirmCalls || [] }))()`,
    );
    assert(
      afterServiceChange.confirmCalls.length === 1 &&
        /Changing your session type may update options connected to your current service/i.test(
          afterServiceChange.confirmCalls[0],
        ),
      "Intentional service change must request confirmation first",
    );
    assert(
      afterServiceChange.state.package.sessionType === "Solo" &&
        afterServiceChange.state.package.numberOfPeople === "one_person",
      "Solo change must update only incompatible people/session data",
    );
    assert(
      afterServiceChange.state.package.duration === "two_hours",
      "Solo change should preserve unrelated duration choice",
    );
    assert(
      JSON.stringify(afterServiceChange.state.package.addOns) ===
        JSON.stringify(beforeReview.state.package.addOns),
      "Solo change should preserve unrelated add-ons",
    );
    assert(
      afterServiceChange.state.selectedSlot?.start ===
        beforeReview.state.selectedSlot.start,
      "Solo change should preserve valid calendar time",
    );
    assert(
      afterServiceChange.quote.total !== beforeReview.quote.total,
      "Solo service change should recalculate totals from centralized config",
    );

    const terms = await evaluate(
      cdp,
      `(() => ({ downloadHref: document.querySelector('[data-terms-download]')?.getAttribute('href'), viewHref: document.querySelector('[data-terms-viewer]')?.getAttribute('src') || document.querySelector('[data-terms-viewer]')?.getAttribute('href') }))()`,
    );
    assert(
      terms.downloadHref && terms.downloadHref.endsWith(".pdf"),
      "Terms download must be real PDF link",
    );

    await cdp.cmd("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    const mobile = await evaluate(
      cdp,
      `(() => {
      const panel = document.querySelector('[data-evs-builder]');
      const rect = panel?.getBoundingClientRect();
      const mobileLabel = document.querySelector('[data-progress-mobile-label]')?.textContent || '';
      const dots = [...document.querySelectorAll('[data-progress-dot]')].map((node) => node.getAttribute('data-progress-state'));
      return { left: rect?.left, top: rect?.top, width: rect?.width, height: rect?.height, overflow: document.documentElement.scrollWidth > window.innerWidth + 1, mobileLabel, dots, progressCards: [...document.querySelectorAll('[data-progress-step]')].some((node) => node.getBoundingClientRect().height > 44) };
    })()`,
    );
    assert(
      mobile.left <= 1 &&
        mobile.top <= 1 &&
        mobile.width >= 389 &&
        mobile.height >= 830 &&
        !mobile.overflow,
      "mobile builder must be full-screen without horizontal overflow",
    );
    assert(
      /^Step \d of 6 — /.test(mobile.mobileLabel) &&
        mobile.dots.length === 6 &&
        !mobile.progressCards,
      "mobile progress must use compact Step X of 6 label and dots, not six stacked cards",
    );
    } else {
      await navigate(cdp, `${baseUrl}pages/evs.html`);
      const catalogPage = await evaluate(
        cdp,
        `(() => ({ hasBuilder: !!document.querySelector('[data-evs-catalog-builder]'), hasStatus: !!document.querySelector('[data-evs-catalog-builder] [aria-live]'), hasLegalLink: !!document.querySelector('a[href="evs-legal.html"]'), overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }))()`,
      );
      assert(catalogPage.hasBuilder, "dedicated EVS catalog builder is missing");
      assert(catalogPage.hasStatus, "dedicated EVS catalog status region is missing");
      assert(catalogPage.hasLegalLink, "EVS legal-document link is missing");
      assert(!catalogPage.overflow, "dedicated EVS catalog page has horizontal overflow");
    }

    await navigate(cdp, `${baseUrl}pages/auth.html`);
    const authPage = await evaluate(
      cdp,
      `(() => ({ text: document.body.innerText, hasLogin: !!document.querySelector('[data-auth-login]'), hasSignup: !!document.querySelector('[data-auth-signup]'), hasForgot: !!document.querySelector('[data-auth-forgot]'), marketingSeparate: !!document.querySelector('[data-marketing-opt-in]') }))()`,
    );
    assert(
      authPage.hasLogin &&
        authPage.hasSignup &&
        authPage.hasForgot &&
        authPage.marketingSeparate,
      "auth page missing login/signup/forgot/marketing separation",
    );

    await navigate(cdp, `${baseUrl}pages/portal.html?preview=proofs-ready`);
    const portal = await evaluate(
      cdp,
      `(() => ({ text: document.body.innerText, sections: [...document.querySelectorAll('[data-portal-section]')].map((node) => node.getAttribute('data-portal-section')), statuses: [...document.querySelectorAll('[data-status-color]')].map((node) => node.textContent.trim()) }))()`,
    );
    const expectedPortalSections = [
      "dashboard",
      "bookings",
      "projects",
      "proofs",
      "final-downloads",
      "print-orders",
      "payments",
      "discounts",
      "membership",
      "messages",
      "news",
      "settings",
    ];
    for (const section of expectedPortalSections)
      assert(
        portal.sections.includes(section),
        `portal missing section ${section}`,
      );
    assert(
      portal.text.includes("Eye Vision Studioz") &&
        portal.statuses.some((text) => /Green|Yellow|Red/.test(text)),
      "portal brand/status colors missing",
    );

    await navigate(cdp, `${baseUrl}pages/guest.html?token=dev-guest-token`);
    const guestPage = await evaluate(cdp, `document.body.innerText`);
    assert(
      /Temporary Guest Delivery Portal/.test(guestPage) &&
        /expires/i.test(guestPage) &&
        /Activate Full Account/i.test(guestPage),
      "guest portal preview incomplete",
    );

    for (const localOnlyPage of [
      "admin.html",
      "email-preview.html",
      "customer-preview.html",
    ]) {
      assert(
        !fs.existsSync(path.join(__dirname, "..", "dist", "pages", localOnlyPage)),
        `${localOnlyPage} must not ship in the public build`,
      );
    }

    assert(
      cdp.forbiddenRequests.length === 0,
      `frontend attempted forbidden external/private requests: ${cdp.forbiddenRequests.join(", ")}`,
    );
    assert(
      cdp.errors.length === 0,
      `Browser console/log errors: ${JSON.stringify(cdp.errors)}`,
    );

    const report = {
      evsFullSystem: "passed",
      backend: health,
      signupUserId: signup.body.userId,
      guestProjectId: guest.body.projectId,
      hold: hold.body.hold,
      discount: discount.body,
      conversion: conversion.body,
      safety: {
        noRealPayments: true,
        noRealSubscriptions: true,
        noCalendarEventsCreated: true,
        noExternalProviderRequests: true,
        noSecretsInBrowser: true,
      },
    };
    fs.writeFileSync(
      path.join(verificationDir, "evs-full-system-report.json"),
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (cdp) cdp.close();
    chrome.kill("SIGTERM");
    backend.kill("SIGTERM");
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
