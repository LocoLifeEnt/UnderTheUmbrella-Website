const { spawn } = require("child_process");
const path = require("path");
const puppeteer = require("puppeteer-core");

const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const root = path.resolve(__dirname, "..");
const basePort = Number(process.env.EVS_STRIPE_PAYMENT_WEB_PORT || 4197);
const baseUrl = `http://127.0.0.1:${basePort}/`;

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
async function clickSelector(page, selector) {
  await page.waitForSelector(selector, { visible: true, timeout: 15000 });
  await page.click(selector);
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
async function typeSelector(page, selector, value) {
  await page.waitForSelector(selector, { visible: true, timeout: 15000 });
  await page.click(selector, { clickCount: 3 });
  await page.type(selector, value, { delay: 10 });
}
async function openGuestCheckout(page, label) {
  await page.goto(
    `${baseUrl}index.html?mode=production&attempt=${encodeURIComponent(label)}`,
    { waitUntil: "domcontentloaded" },
  );
  await clickSelector(page, '[data-destination="evs"]');
  await clickText(page, "[data-path-choice]", "Photography");
  await clickText(page, "[data-path-choice]", "Portraits");
  await clickText(page, "[data-path-choice]", "Solo");
  await clickSelector(page, '[data-day-status="available"]');
  await clickSelector(page, '[data-slot-status="available"]');
  await typeSelector(page, "[data-checkout-name]", `EVS Sandbox ${label}`);
  await typeSelector(
    page,
    "[data-checkout-email]",
    process.env.EVS_EMAIL_TEST_RECIPIENT || "evs-sandbox-payment@example.invalid",
  );
  await clickSelector(page, "[data-create-stripe-intent]");
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("Secure payments powered by Stripe.") &&
      document.querySelector("[data-stripe-payment-element] iframe"),
    { timeout: 30000 },
  );
}
async function findStripeInputFrame(page) {
  const started = Date.now();
  while (Date.now() - started < 30000) {
    for (const frame of page.frames()) {
      if (!/stripe/i.test(frame.url())) continue;
      let fieldSummary = [];
      try {
        fieldSummary = await frame.evaluate(() =>
          [
            ...document.querySelectorAll(
              'input, textarea, select, [role="textbox"]',
            ),
          ].map((el) => ({
            tag: el.tagName,
            type: el.getAttribute("type"),
            name: el.getAttribute("name"),
            autocomplete: el.getAttribute("autocomplete"),
            placeholder: el.getAttribute("placeholder"),
            aria: el.getAttribute("aria-label"),
            id: el.id || "",
          })),
        );
      } catch (_) {
        fieldSummary = [];
      }
      const hasCardish = fieldSummary.some((field) =>
        /card|number|expiry|cvc|postal/i.test(Object.values(field).join(" ")),
      );
      if (hasCardish) return frame;
    }
    await delay(500);
  }
  const safeFrames = page
    .frames()
    .filter((frame) => /stripe/i.test(frame.url()))
    .map((frame) => ({
      host: new URL(frame.url()).host,
      path: new URL(frame.url()).pathname.slice(0, 80),
    }));
  throw new Error(
    `Could not locate Stripe card input frame. Stripe frames: ${JSON.stringify(safeFrames)}`,
  );
}
async function fillStripeCard(page, cardNumber) {
  const frame = await findStripeInputFrame(page);
  const fields = await frame.evaluate(() =>
    [...document.querySelectorAll("input")].map((el, index) => ({
      index,
      type: el.type,
      name: el.name,
      placeholder: el.placeholder,
      autocomplete: el.autocomplete,
      aria: el.getAttribute("aria-label") || "",
    })),
  );
  const pickField = (patterns) =>
    fields.find((candidate) =>
      patterns.some((pattern) =>
        pattern.test(
          [
            candidate.name,
            candidate.placeholder,
            candidate.autocomplete,
            candidate.aria,
            candidate.type,
          ].join(" "),
        ),
      ),
    );
  const numberField = pickField([/card.?number/i, /cc-number/i, /number/i]);
  const expiryField = pickField([/exp/i, /cc-exp/i]);
  const cvcField = pickField([/cvc/i, /security/i, /cc-csc/i]);
  const postalField = pickField([/postal/i, /zip/i]);
  assert(
    numberField,
    `Stripe card number field not found. Fields: ${JSON.stringify(fields)}`,
  );
  const inputHandles = await frame.$$("input");
  const typeField = async (field, value) => {
    if (field && inputHandles[field.index]) {
      await inputHandles[field.index].click({ clickCount: 3 });
      await inputHandles[field.index].type(value, { delay: 25 });
    } else {
      await page.keyboard.type(value, { delay: 25 });
    }
  };
  await typeField(numberField, cardNumber);
  await typeField(expiryField, "1230");
  await typeField(cvcField, "123");
  await typeField(postalField, "12345");
  return fields;
}
async function runAttempt(page, cardNumber, label, expectSuccess) {
  await openGuestCheckout(page, label);
  const fields = await fillStripeCard(page, cardNumber);
  await clickSelector(page, "[data-stripe-checkout-submit]");
  const pattern = expectSuccess
    ? /Payment confirmed by webhook|webhook confirmed/i
    : /declined|failed|card|Booking remains pending|payment failed/i;
  await page.waitForFunction(
    (source) => new RegExp(source, "i").test(document.body.innerText),
    { timeout: 90000 },
    pattern.source,
  );
  const result = await page.evaluate(() => ({
    text: document.body.innerText.slice(-1600),
    message:
      document.querySelector("[data-checkout-message]")?.textContent || "",
    result: document.querySelector("[data-checkout-result]")?.textContent || "",
    guestPortal:
      document
        .querySelector("[data-guest-portal-result]")
        ?.getAttribute("href") || "",
    paymentIntentId:
      window.UtuEvsBookingBuilder?.getState?.()?.stripeIntent
        ?.paymentIntentId || "",
    orderId:
      window.UtuEvsBookingBuilder?.getState?.()?.stripeIntent?.orderId || "",
    bookingId:
      window.UtuEvsBookingBuilder?.getState?.()?.stripeIntent?.bookingId || "",
    paymentId:
      window.UtuEvsBookingBuilder?.getState?.()?.stripeIntent?.paymentId || "",
    guestToken:
      window.UtuEvsBookingBuilder?.getState?.()?.stripeIntent?.guestToken || "",
    stateGuestPortalUrl:
      window.UtuEvsBookingBuilder?.getState?.()?.stripeIntent?.guestPortalUrl ||
      "",
  }));
  return {
    scenario: label,
    expectSuccess,
    stripeFieldCount: fields.length,
    ...result,
  };
}
async function main() {
  const web = spawn(
    process.execPath,
    [
      path.join(root, "node_modules", "vite", "bin", "vite.js"),
      "--host",
      "127.0.0.1",
      "--port",
      String(basePort),
    ],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
  );
  let browser;
  const errors = [];
  const requests = [];
  try {
    await waitForHttp(`${baseUrl}index.html`);
    browser = await puppeteer.launch({
      executablePath: chromePath,
      headless: "new",
      args: ["--no-first-run", "--no-default-browser-check", "--disable-gpu"],
    });
    const page = await browser.newPage();
    page.on("console", (msg) => {
      if (["error", "warning"].includes(msg.type()))
        errors.push({ type: msg.type(), text: msg.text() });
    });
    page.on("pageerror", (error) =>
      errors.push({ type: "pageerror", text: error.message }),
    );
    page.on("request", (request) => requests.push(request.url()));
    await page.setViewport({ width: 1366, height: 900, deviceScaleFactor: 1 });
    const success = await runAttempt(page, "4242424242424242", "Success", true);
    let guestPortalDisplayed = false;
    if (success.stateGuestPortalUrl) {
      await page.goto(
        `${baseUrl}${success.stateGuestPortalUrl.replace(/^\//, "")}`,
        { waitUntil: "domcontentloaded" },
      );
      try {
        await page.waitForFunction(
          () =>
            /Guest Project|Receipts|Guest access active|Payment/.test(
              document.body.innerText,
            ),
          { timeout: 30000 },
        );
      } catch (error) {
        const body = await page.evaluate(() =>
          document.body.innerText.slice(0, 1500),
        );
        throw new Error(
          `Guest portal did not display confirmed booking. Body: ${body}`,
        );
      }
      guestPortalDisplayed = await page.evaluate(() =>
        /Guest Project|Receipts|Guest access active/.test(
          document.body.innerText,
        ),
      );
    }
    const failed = await runAttempt(page, "4000000000000002", "Failed", false);
    const nonStripeWarnings = errors.filter(
      (entry) =>
        !/test your Stripe\.js integration over HTTP/i.test(entry.text || ""),
    );
    assert(
      nonStripeWarnings.length === 0,
      `Browser console/log errors: ${JSON.stringify(nonStripeWarnings)}`,
    );
    assert(
      requests.every((url) => !url.includes("127.0.0.1:8790")),
      "Production checkout must not request local Node/SQLite API.",
    );
    const safe = (id) => (id ? `${id.slice(0, 8)}…${id.slice(-4)}` : "");
    console.log(
      JSON.stringify(
        {
          evsStripeSandboxPaymentUi: "passed",
          success: {
            scenario: success.scenario,
            message: success.message,
            result: (success.result || "").replace(
              /token=[a-z0-9]+/gi,
              "token=[redacted]",
            ),
            safePaymentIntent: safe(success.paymentIntentId),
            safeOrderId: safe(success.orderId),
            safeBookingId: safe(success.bookingId),
            safePaymentId: safe(success.paymentId),
            guestPortalDisplayed,
          },
          failed: {
            scenario: failed.scenario,
            message: failed.message,
            safePaymentIntent: safe(failed.paymentIntentId),
            safeOrderId: safe(failed.orderId),
            safeBookingId: safe(failed.bookingId),
            safePaymentId: safe(failed.paymentId),
          },
          productionLocalhostRequests: 0,
        },
        null,
        2,
      ),
    );
  } finally {
    if (browser) await browser.close().catch(() => {});
    web.kill();
  }
}
main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
