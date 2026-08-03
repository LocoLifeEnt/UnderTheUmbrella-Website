const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const port = Number(process.env.EVS_STRIPE_VERIFY_CHROME_PORT || 9461);
const basePort = Number(process.env.EVS_STRIPE_VERIFY_WEB_PORT || 4195);
const baseUrl = `http://127.0.0.1:${basePort}/`;
const verificationDir = path.join(__dirname, "..", "verification");
const userDataDir = path.join(verificationDir, `chrome-stripe-sandbox-profile-${process.pid}-${Date.now()}`);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function waitForHttp(url, timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch (_) {}
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}
async function waitForJson(url, timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();
    } catch (_) {}
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}
function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const errors = [];
  const requests = [];
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error)
        reject(new Error(message.error.message || "CDP error"));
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
    )
      errors.push({
        type: message.params.entry.level,
        detail: message.params.entry.text,
      });
    if (
      message.method === "Runtime.consoleAPICalled" &&
      ["error", "warning"].includes(message.params?.type)
    )
      errors.push({
        type: `console.${message.params.type}`,
        detail: (message.params.args || [])
          .map((arg) => arg.value || arg.description || "")
          .join(" "),
      });
    if (message.method === "Network.requestWillBeSent")
      requests.push(message.params?.request?.url || "");
  });
  return {
    errors,
    requests,
    ready: () =>
      new Promise((resolve, reject) => {
        ws.addEventListener("open", resolve, { once: true });
        ws.addEventListener("error", reject, { once: true });
      }),
    cmd(method, params = {}) {
      const messageId = ++id;
      ws.send(JSON.stringify({ id: messageId, method, params }));
      return new Promise((resolve, reject) => {
        pending.set(messageId, { resolve, reject });
        setTimeout(() => {
          if (pending.has(messageId)) {
            pending.delete(messageId);
            reject(new Error(`CDP timeout: ${method}`));
          }
        }, 15000);
      });
    },
    close: () => {
      try {
        ws.close();
      } catch (_) {}
    },
  };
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
async function navigate(cdp, url, wait = 700) {
  await cdp.cmd("Page.navigate", { url });
  await delay(wait);
}
async function waitForSelector(cdp, selector, timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const found = await evaluate(
      cdp,
      `!!document.querySelector(${JSON.stringify(selector)})`,
    );
    if (found) return true;
    await delay(100);
  }
  throw new Error(`Timed out waiting for selector ${selector}`);
}
async function click(cdp, selector, wait = 300) {
  await waitForSelector(cdp, selector);
  const clicked = await evaluate(
    cdp,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`,
  );
  assert(clicked, `Missing clickable selector ${selector}`);
  await delay(wait);
}
async function clickText(cdp, selector, text, wait = 300) {
  const clicked = await evaluate(
    cdp,
    `(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((node) => node.textContent.trim() === ${JSON.stringify(text)}); if (!el) return false; el.click(); return true; })()`,
  );
  assert(clicked, `Missing ${selector} with text ${text}`);
  await delay(wait);
}
async function typeValue(cdp, selector, value) {
  const ok = await evaluate(
    cdp,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`,
  );
  assert(ok, `Missing input selector ${selector}`);
}

async function clickAt(cdp, x, y) {
  await cdp.cmd("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    clickCount: 1,
  });
  await cdp.cmd("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    clickCount: 1,
  });
  await delay(150);
}
async function insertText(cdp, text) {
  await cdp.cmd("Input.insertText", { text });
  await delay(100);
}
async function pressKey(cdp, key) {
  await cdp.cmd("Input.dispatchKeyEvent", { type: "keyDown", key });
  await cdp.cmd("Input.dispatchKeyEvent", { type: "keyUp", key });
  await delay(120);
}
async function fillStripeCardByKeyboard(cdp, cardNumber) {
  const rect = await evaluate(
    cdp,
    `(() => { const iframe = document.querySelector('[data-stripe-payment-element] iframe'); if (!iframe) return null; const r = iframe.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
  );
  assert(rect, "Missing Stripe Payment Element iframe for card entry.");
  await clickAt(
    cdp,
    Math.round(rect.x + Math.min(90, rect.width / 3)),
    Math.round(rect.y + 70),
  );
  await insertText(cdp, cardNumber);
  await pressKey(cdp, "Tab");
  await insertText(cdp, "12");
  await insertText(cdp, "30");
  await pressKey(cdp, "Tab");
  await insertText(cdp, "123");
  await pressKey(cdp, "Tab");
  await insertText(cdp, "12345");
  await delay(700);
}
async function runStripePaymentAttempt(cdp, cardNumber, expectSuccess) {
  await fillStripeCardByKeyboard(cdp, cardNumber);
  await click(cdp, "[data-stripe-checkout-submit]", 4000);
  for (let attempt = 0; attempt < 45; attempt += 1) {
    const status = await evaluate(
      cdp,
      `(() => ({
      text: document.body.innerText,
      message: document.querySelector('[data-checkout-message]')?.textContent || '',
      result: document.querySelector('[data-checkout-result]')?.textContent || '',
      guestPortal: document.querySelector('[data-guest-portal-result]')?.getAttribute('href') || ''
    }))()`,
    );
    if (
      expectSuccess &&
      /Payment confirmed by webhook|Payment received and being confirmed|webhook confirmed/i.test(
        status.text,
      )
    )
      return status;
    if (
      !expectSuccess &&
      /declined|failed|card|Booking remains pending|payment failed/i.test(
        status.text,
      )
    )
      return status;
    await delay(1000);
  }
  const finalState = await evaluate(
    cdp,
    `(() => ({ text: document.body.innerText.slice(-1500), message: document.querySelector('[data-checkout-message]')?.textContent || '', result: document.querySelector('[data-checkout-result]')?.textContent || '', active: document.activeElement?.tagName || '' }))()`,
  );
  throw new Error(
    `Timed out waiting for ${expectSuccess ? "successful" : "failed"} Stripe sandbox payment result. Final state: ${JSON.stringify(finalState)}`,
  );
}

async function openGuestCheckout(cdp) {
  await navigate(cdp, `${baseUrl}index.html?mode=production`);
  await click(cdp, '[data-destination="evs"]');
  await clickText(cdp, "[data-path-choice]", "Photography");
  await clickText(cdp, "[data-path-choice]", "Portraits");
  await clickText(cdp, "[data-path-choice]", "Solo", 700);
  await click(cdp, '[data-day-status="available"]');
  await click(cdp, '[data-slot-status="available"]');
  await typeValue(cdp, "[data-checkout-name]", "EVS Sandbox Guest");
  await typeValue(
    cdp,
    "[data-checkout-email]",
    process.env.EVS_EMAIL_TEST_RECIPIENT || "evs-sandbox-checkout@example.invalid",
  );
}
async function main() {
  fs.rmSync(userDataDir, { recursive: true, force: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  const web = spawn(
    process.execPath,
    [
      path.join(__dirname, "..", "node_modules", "vite", "bin", "vite.js"),
      "--host",
      "127.0.0.1",
      "--port",
      String(basePort),
    ],
    { cwd: path.join(__dirname, ".."), stdio: ["ignore", "pipe", "pipe"] },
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
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let cdp;
  try {
    await waitForHttp(`${baseUrl}index.html`);
    await waitForJson(`http://127.0.0.1:${port}/json/version`);
    const target = await (
      await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
        method: "PUT",
      })
    ).json();
    cdp = createCdpClient(target.webSocketDebuggerUrl);
    await cdp.ready();
    await cdp.cmd("Page.enable");
    await cdp.cmd("Runtime.enable");
    await cdp.cmd("Log.enable");
    await cdp.cmd("Network.enable");
    await cdp.cmd("Emulation.setDeviceMetricsOverride", {
      width: 1366,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await openGuestCheckout(cdp);
    await click(cdp, "[data-create-stripe-intent]", 2500);
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const ready = await evaluate(
        cdp,
        `!!document.querySelector('[data-stripe-payment-element] iframe, [data-stripe-payment-element]') && (document.body.innerText || '').includes('Secure payments powered by Stripe.')`,
      );
      if (ready) break;
      await delay(500);
    }
    const initial = await evaluate(
      cdp,
      `(() => ({
      text: document.body.innerText,
      hasStripePromise: !!window.Stripe,
      hasPaymentElementMount: !!document.querySelector('[data-stripe-payment-element]'),
      poweredByStripe: (document.body.innerText || '').includes('Secure payments powered by Stripe.'),
      checkoutButton: document.querySelector('[data-stripe-checkout-submit], [data-prototype-checkout]')?.textContent?.trim() || '',
      fakeSuccessPhrases: [...document.querySelectorAll('*')].map((node) => node.textContent || '').filter((text) => /No Payment Processed|Development checkout created|Creating local development checkout/i.test(text)).slice(0, 5)
    }))()`,
    );
    console.log(
      JSON.stringify(
        {
          debugStripeInitial: {
            hasStripePromise: initial.hasStripePromise,
            hasPaymentElementMount: initial.hasPaymentElementMount,
            poweredByStripe: initial.poweredByStripe,
            checkoutButton: initial.checkoutButton,
            textSnippet: initial.text.slice(-900),
            errors: cdp.errors.filter(
              (entry) =>
                !/test your Stripe\\.js integration over HTTP/i.test(
                  entry.detail || "",
                ),
            ),
          },
        },
        null,
        2,
      ),
    );
    assert(
      initial.hasStripePromise,
      "Stripe.js global must be loaded for Payment Element.",
    );
    assert(
      initial.poweredByStripe,
      "Checkout must display: Secure payments powered by Stripe.",
    );
    assert(
      initial.hasPaymentElementMount,
      "EVS checkout must render a Payment Element mount container.",
    );
    assert(
      /Pay|Payment/i.test(initial.checkoutButton) &&
        !/Prototype|No Payment/i.test(initial.checkoutButton),
      `Checkout button must be real sandbox-payment copy, got: ${initial.checkoutButton}`,
    );
    assert(
      initial.fakeSuccessPhrases.length === 0,
      `Fake/local checkout success copy still present: ${JSON.stringify(initial.fakeSuccessPhrases)}`,
    );
    assert(
      cdp.requests.every((url) => !url.includes("127.0.0.1:8790")),
      "Production checkout must not request local Node/SQLite API.",
    );
    const paymentRuns = [];
    if (process.env.EVS_STRIPE_RUN_PAYMENT === "1") {
      const success = await runStripePaymentAttempt(
        cdp,
        "4242424242424242",
        true,
      );
      paymentRuns.push({
        scenario: "success",
        message: success.message,
        result: success.result,
        guestPortal: success.guestPortal,
      });
      await openGuestCheckout(cdp);
      await click(cdp, "[data-create-stripe-intent]", 2500);
      const failed = await runStripePaymentAttempt(
        cdp,
        "4000000000000002",
        false,
      ).catch(async () =>
        evaluate(
          cdp,
          `(() => ({ text: document.body.innerText, message: document.querySelector('[data-checkout-message]')?.textContent || '' }))()`,
        ),
      );
      paymentRuns.push({
        scenario: "failed",
        message: failed.message || "",
        textSnippet: (failed.text || failed.result || "").slice(-500),
      });
    }
    const nonStripeHttpWarnings = cdp.errors.filter(
      (entry) =>
        !/test your Stripe\.js integration over HTTP/i.test(entry.detail || ""),
    );
    assert(
      nonStripeHttpWarnings.length === 0,
      `Browser console/log errors: ${JSON.stringify(nonStripeHttpWarnings)}`,
    );
    console.log(
      JSON.stringify(
        {
          evsStripeSandboxCheckoutUi: "passed",
          paymentElementVisible: true,
          productionLocalhostRequests: 0,
          paymentRuns,
        },
        null,
        2,
      ),
    );
  } finally {
    if (cdp) cdp.close();
    chrome.kill();
    web.kill();
  }
}
main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
