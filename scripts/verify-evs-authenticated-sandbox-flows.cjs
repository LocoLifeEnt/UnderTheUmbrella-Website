const { spawn } = require("child_process");
const path = require("path");
const puppeteer = require("puppeteer-core");

const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const root = path.resolve(__dirname, "..");
const basePort = Number(process.env.EVS_AUTH_E2E_WEB_PORT || 4207);
const baseUrl = `http://127.0.0.1:${basePort}/`;
const authEmail = process.env.EVS_E2E_AUTH_EMAIL || "evs-sandbox-auth@example.invalid";
const authPassword = process.env.EVS_E2E_AUTH_PASSWORD || "";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function waitForHttp(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch (_) {}
    await delay(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}
async function clickSelector(page, selector, timeout = 15000) {
  await page.waitForSelector(selector, { visible: true, timeout });
  await page.click(selector);
  await delay(250);
}
async function typeSelector(page, selector, value) {
  await page.waitForSelector(selector, { visible: true, timeout: 15000 });
  await page.click(selector, { clickCount: 3 });
  await page.type(selector, value, { delay: 8 });
}
async function clickText(page, selector, text) {
  const ok = await page.evaluate(
    (selector, text) => {
      const el = [...document.querySelectorAll(selector)].find(
        (node) => node.textContent.trim() === text,
      );
      if (!el) return false;
      el.click();
      return true;
    },
    selector,
    text,
  );
  assert(ok, `Missing ${selector} text ${text}`);
  await delay(250);
}
async function chooseBaseEvsBooking(page, label) {
  await page.goto(`${baseUrl}index.html?mode=production&authFlow=${encodeURIComponent(label)}&t=${Date.now()}`, { waitUntil: "domcontentloaded" });
  await clickSelector(page, '[data-destination="evs"]');
  await clickText(page, "[data-path-choice]", "Photography");
  await clickText(page, "[data-path-choice]", "Portraits");
  await clickText(page, "[data-path-choice]", "Solo");
  await clickSelector(page, '[data-day-status="available"]');
  await clickSelector(page, '[data-slot-status="available"]');
  await page.waitForSelector("[data-checkout-preview]", { visible: true, timeout: 15000 });
}
async function loginFromAuthPage(page) {
  await page.waitForSelector("[data-auth-login]", { visible: true, timeout: 15000 });
  await typeSelector(page, '[data-auth-login] input[name="identity"]', authEmail);
  await typeSelector(page, '[data-auth-login] input[name="password"]', authPassword);
  await clickSelector(page, '[data-auth-login] button[type="submit"]');
  await page.waitForFunction(
    () => location.href.includes("restore=evs-checkout") && !!document.querySelector("[data-create-stripe-intent]"),
    { timeout: 45000 },
  );
}
async function findStripeInputFrame(page) {
  const started = Date.now();
  while (Date.now() - started < 30000) {
    for (const frame of page.frames()) {
      if (!/stripe/i.test(frame.url())) continue;
      let fields = [];
      try {
        fields = await frame.evaluate(() =>
          [...document.querySelectorAll("input")].map((el, index) => ({
            index,
            type: el.type,
            name: el.name,
            placeholder: el.placeholder,
            autocomplete: el.autocomplete,
            aria: el.getAttribute("aria-label") || "",
          })),
        );
      } catch (_) {
        fields = [];
      }
      if (fields.some((field) => /card|number|expiry|cvc|postal/i.test(Object.values(field).join(" ")))) {
        return { frame, fields };
      }
    }
    await delay(500);
  }
  throw new Error("Could not locate Stripe card input frame.");
}
async function fillStripeCard(page, cardNumber = "4242424242424242") {
  const { frame, fields } = await findStripeInputFrame(page);
  const pickField = (patterns) =>
    fields.find((candidate) =>
      patterns.some((pattern) =>
        pattern.test([
          candidate.name,
          candidate.placeholder,
          candidate.autocomplete,
          candidate.aria,
          candidate.type,
        ].join(" ")),
      ),
    );
  const inputHandles = await frame.$$("input");
  const typeField = async (field, value) => {
    if (field && inputHandles[field.index]) {
      await inputHandles[field.index].click({ clickCount: 3 });
      await inputHandles[field.index].type(value, { delay: 20 });
    } else {
      await page.keyboard.type(value, { delay: 20 });
    }
  };
  await typeField(pickField([/card.?number/i, /cc-number/i, /number/i]), cardNumber);
  await typeField(pickField([/exp/i, /cc-exp/i]), "1230");
  await typeField(pickField([/cvc/i, /security/i, /cc-csc/i]), "123");
  await typeField(pickField([/postal/i, /zip/i]), "12345");
}
async function createAndPay(page, label) {
  await clickSelector(page, "[data-create-stripe-intent]", 30000);
  await page.waitForFunction(
    () => document.body.innerText.includes("Secure payments powered by Stripe.") && document.querySelector("[data-stripe-payment-element] iframe"),
    { timeout: 45000 },
  );
  const stripeIntent = await page.evaluate(() => window.UtuEvsBookingBuilder?.getState?.()?.stripeIntent || {});
  await fillStripeCard(page);
  await clickSelector(page, "[data-stripe-checkout-submit]", 15000);
  await page.waitForFunction(
    () => /Payment confirmed by webhook|Stripe webhook confirmed payment|Payment received and being confirmed/i.test(document.body.innerText),
    { timeout: 120000 },
  );
  const result = await page.evaluate(() => ({
    text: document.body.innerText.slice(-1800),
    result: document.querySelector("[data-checkout-result]")?.textContent || "",
    message: document.querySelector("[data-checkout-message]")?.textContent || "",
    state: window.UtuEvsBookingBuilder?.getState?.()?.stripeIntent || {},
  }));
  return {
    scenario: label,
    amountDueTodayCents: stripeIntent.amountDueTodayCents,
    paymentIntentId: (result.state.paymentIntentId || stripeIntent.paymentIntentId || "").replace(/^(pi_.{6}).+(.{4})$/, "$1…$2"),
    orderId: `${String(result.state.orderId || stripeIntent.orderId || "").slice(0, 8)}…`,
    bookingId: `${String(result.state.bookingId || stripeIntent.bookingId || "").slice(0, 8)}…`,
    message: result.message,
    result: result.result.replace(/token=[^\s]+/g, "token=[redacted]"),
  };
}
async function portalSummary(page) {
  await page.goto(`${baseUrl}pages/portal.html?mode=production&t=${Date.now()}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => /Portal|Projects|Payments|Membership/i.test(document.body.innerText) && !/Loading portal/i.test(document.body.innerText),
    { timeout: 45000 },
  );
  return await page.evaluate(async () => {
    const apiData = await window.UdaApi.functionRequest("create-evs-checkout-intent", { action: "portal_me" });
    return {
      projectCount: apiData.projects?.length || 0,
      receiptCount: apiData.receipts?.length || 0,
      discountCount: apiData.discounts?.length || 0,
      membershipCount: apiData.memberships?.length || 0,
      memberships: (apiData.memberships || []).map((m) => ({ tier: m.tier, status: m.status, renewalDate: m.renewalDate, cancelAtPeriodEnd: m.cancelAtPeriodEnd, manageAction: m.manageAction })),
      discounts: (apiData.discounts || []).map((d) => ({ status: d.status, redemptionStatus: d.redemptionStatus })),
      hasSubscriptionStatus: /subscription|renewal|Manage Membership|cancel/i.test(document.body.innerText) || (apiData.memberships || []).length > 0,
      hasReceipt: /Receipt|Payments/i.test(document.body.innerText) || (apiData.receipts || []).length > 0,
      snippet: document.body.innerText.slice(0, 1800),
    };
  });
}
async function runFreePortal(page) {
  await chooseBaseEvsBooking(page, "free-portal");
  await clickSelector(page, "[data-claim-free-discount]");
  await page.waitForFunction(() => /pages\/auth\.html/.test(location.href), { timeout: 15000 });
  await loginFromAuthPage(page);
  const restored = await page.evaluate(() => ({
    url: location.href,
    accountChoice: window.UtuEvsBookingBuilder?.getState?.()?.accountChoice,
    selectedSlot: !!window.UtuEvsBookingBuilder?.getState?.()?.selectedSlot,
    text: document.body.innerText,
  }));
  assert(restored.accountChoice === "free_portal", "Free Portal account choice was not restored after login.");
  assert(restored.selectedSlot, "Free Portal selected slot was not restored after login.");
  const payment = await createAndPay(page, "Free Portal");
  const portal = await portalSummary(page);
  assert(portal.receiptCount > 0 && portal.discounts.some((discount) => discount.redemptionStatus === "redeemed"), "Free Portal portal/API did not show redeemed discount and receipt context.");
  return { restored: { url: restored.url.replace(/t=\d+/, "t=[redacted]"), accountChoice: restored.accountChoice, selectedSlot: restored.selectedSlot }, payment, portal: { hasReceipt: portal.hasReceipt, receiptCount: portal.receiptCount, discountCount: portal.discountCount, discounts: portal.discounts, hasSubscriptionStatus: portal.hasSubscriptionStatus } };
}
async function runPaidMembership(page) {
  await chooseBaseEvsBooking(page, "paid-membership");
  await page.select("[data-membership-tier]", "tier1");
  await page.waitForFunction(() => window.UtuEvsBookingBuilder?.getState?.()?.accountChoice === "paid_membership", { timeout: 15000 });
  const before = await page.evaluate(() => ({
    accountChoice: window.UtuEvsBookingBuilder?.getState?.()?.accountChoice,
    membershipTier: window.UtuEvsBookingBuilder?.getState?.()?.membershipTier,
    loggedIn: !!window.UdaApi?.getSession?.()?.access_token,
  }));
  assert(before.loggedIn, "Paid membership flow must stay logged in.");
  assert(before.membershipTier === "tier1", "Paid membership tier did not select tier1.");
  const payment = await createAndPay(page, "Paid Membership Tier 1");
  const portal = await portalSummary(page);
  assert(portal.hasSubscriptionStatus, "Portal did not display subscription/renewal/manage membership context.");
  return { before, payment, portal: { hasReceipt: portal.hasReceipt, hasSubscriptionStatus: portal.hasSubscriptionStatus, snippet: portal.snippet.slice(0, 700) } };
}
async function main() {
  assert(authPassword, "EVS_E2E_AUTH_PASSWORD is required; test passwords must not be stored in source.");
  const web = spawn(process.execPath, [path.join(root, "node_modules", "vite", "bin", "vite.js"), "--host", "127.0.0.1", "--port", String(basePort)], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  let browser;
  const errors = [];
  try {
    await waitForHttp(`${baseUrl}index.html`);
    browser = await puppeteer.launch({
      executablePath: chromePath,
      headless: "new",
      args: ["--no-first-run", "--no-default-browser-check", "--disable-gpu"],
    });
    const page = await browser.newPage();
    page.on("console", (msg) => {
      if (["error", "warning"].includes(msg.type())) errors.push({ type: msg.type(), text: msg.text() });
    });
    page.on("pageerror", (error) => errors.push({ type: "pageerror", text: error.message }));
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true });
    const freePortal = await runFreePortal(page);
    const paidMembership = await runPaidMembership(page);
    const nonStripeWarnings = errors.filter((entry) => !/test your Stripe\.js integration over HTTP/i.test(entry.text || ""));
    assert(nonStripeWarnings.length === 0, `Browser console/log errors: ${JSON.stringify(nonStripeWarnings)}`);
    console.log(JSON.stringify({
      evsAuthenticatedSandboxFlows: "passed",
      authEmail: authEmail.replace(/\+.*@/, "+…@"),
      viewport: "phone-390x844",
      freePortal,
      paidMembership,
    }, null, 2));
  } finally {
    if (browser) await browser.close().catch(() => {});
    web.kill("SIGTERM");
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
