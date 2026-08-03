const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const port = Number(process.env.EVS_PROD_VERIFY_CHROME_PORT || 9451);
const basePort = Number(process.env.EVS_PROD_VERIFY_WEB_PORT || 4173);
const baseUrl = `http://127.0.0.1:${basePort}/`;
const verificationDir = path.join(__dirname, "..", "verification");
const userDataDir = path.join(verificationDir, `chrome-production-readiness-profile-${process.pid}-${Date.now()}`);

function assert(condition, message) { if (!condition) throw new Error(message); }
function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function waitForJson(url, timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { const response = await fetch(url); if (response.ok) return await response.json(); } catch (_) {}
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}
async function waitForHttp(url, timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { const response = await fetch(url); if (response.ok) return true; } catch (_) {}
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
      if (message.error) reject(new Error(message.error.message || "CDP error"));
      else resolve(message.result || {});
      return;
    }
    if (message.method === "Runtime.exceptionThrown") errors.push({ type: "exception", detail: message.params?.exceptionDetails?.text || "Runtime exception" });
    if (message.method === "Log.entryAdded" && ["error", "warning"].includes(message.params?.entry?.level)) errors.push({ type: message.params.entry.level, detail: message.params.entry.text });
    if (message.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(message.params?.type)) errors.push({ type: `console.${message.params.type}`, detail: (message.params.args || []).map((arg) => arg.value || arg.description || "").join(" ") });
    if (message.method === "Network.requestWillBeSent") requests.push(message.params?.request?.url || "");
  });
  return {
    errors,
    requests,
    ready: () => new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); }),
    cmd: (method, params = {}) => {
      const messageId = ++id;
      ws.send(JSON.stringify({ id: messageId, method, params }));
      return new Promise((resolve, reject) => {
        pending.set(messageId, { resolve, reject });
        setTimeout(() => { if (pending.has(messageId)) { pending.delete(messageId); reject(new Error(`CDP timeout: ${method}`)); } }, 10000);
      });
    },
    close: () => { try { ws.close(); } catch (_) {} },
  };
}
async function evaluate(cdp, expression) {
  const result = await cdp.cmd("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "Runtime evaluation failed");
  return result.result.value;
}
async function navigate(cdp, url, wait = 700) { await cdp.cmd("Page.navigate", { url }); await delay(wait); }
async function click(cdp, selector, wait = 250) {
  let clicked = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    clicked = await evaluate(cdp, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
    if (clicked) break;
    await delay(125);
  }
  assert(clicked, `Missing clickable selector ${selector}`);
  await delay(wait);
}
async function clickText(cdp, selector, text, wait = 250) {
  let clicked = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    clicked = await evaluate(cdp, `(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((node) => node.textContent.trim() === ${JSON.stringify(text)}); if (!el) return false; el.click(); return true; })()`);
    if (clicked) break;
    await delay(125);
  }
  assert(clicked, `Missing ${selector} with text ${text}`);
  await delay(wait);
}

async function main() {
  fs.rmSync(userDataDir, { recursive: true, force: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  const web = spawn(process.execPath, [path.join(__dirname, "..", "node_modules", "vite", "bin", "vite.js"), "--host", "127.0.0.1", "--port", String(basePort)], { cwd: path.join(__dirname, ".."), stdio: ["ignore", "pipe", "pipe"] });
  const chrome = spawn(chromePath, ["--headless=new", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`, "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: ["ignore", "pipe", "pipe"] });
  let cdp;
  try {
    await waitForHttp(`${baseUrl}index.html`);
    await waitForJson(`http://127.0.0.1:${port}/json/version`);
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
    cdp = createCdpClient(target.webSocketDebuggerUrl);
    await cdp.ready();
    await cdp.cmd("Page.enable");
    await cdp.cmd("Runtime.enable");
    await cdp.cmd("Log.enable");
    await cdp.cmd("Network.enable");
    await cdp.cmd("Emulation.setDeviceMetricsOverride", { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });

    await navigate(cdp, `${baseUrl}index.html`);
    await click(cdp, "[data-login-link]", 250);
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const ready = await evaluate(cdp, `!!document.querySelector('[data-auth-login] input[name="identity"]')`);
      if (ready) break;
      await delay(150);
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const hasConnectionError = await evaluate(cdp, `(document.body.innerText || '').includes("We’re having trouble connecting right now. Please try again.")`);
      if (hasConnectionError) break;
      await delay(150);
    }
    const auth = await evaluate(cdp, `(() => ({
      url: location.href,
      text: document.body.innerText,
      white: document.body.innerText.trim().length === 0,
      hasIdentity: !!document.querySelector('[data-auth-login] input[name="identity"]'),
      hasPassword: !!document.querySelector('[data-auth-login] input[name="password"]'),
      hasSignup: !!document.querySelector('[data-auth-signup]'),
      hasForgot: !!document.querySelector('[data-auth-forgot]'),
      hasConnectionError: (document.body.innerText || '').includes("We’re having trouble connecting right now. Please try again.")
    }))()`);
    assert(auth.url.endsWith("/pages/auth.html"), `Log In should navigate to pages/auth.html, got ${auth.url}`);
    assert(!auth.white, "login page rendered blank/white");
    assert(auth.hasIdentity && auth.hasPassword && auth.hasSignup && auth.hasForgot, "login page missing required controls");
    if (auth.hasConnectionError) {
      assert(auth.text.includes("We’re having trouble connecting right now. Please try again."), "backend-unavailable login page must show customer-readable connection error");
    }

    await navigate(cdp, `${baseUrl}index.html`);
    await click(cdp, '[data-destination="evs"]');
    await clickText(cdp, '[data-path-choice]', 'Photography');
    await clickText(cdp, '[data-path-choice]', 'Portraits');
    await clickText(cdp, '[data-path-choice]', 'Solo', 700);
    await click(cdp, '[data-day-status="available"]');
    await click(cdp, '[data-slot-status="available"]');
    await click(cdp, '[data-claim-free-discount]', 500);
    const freePortal = await evaluate(cdp, `(() => ({
      url: location.href,
      draft: JSON.parse(localStorage.getItem('utu-evs-booking-draft') || 'null'),
      text: document.body.innerText,
      state: window.UtuEvsBookingBuilder?.getState?.() || null,
      guestFieldsVisible: !!document.querySelector('[data-checkout-name], [data-checkout-email]')
    }))()`);
    assert(freePortal.draft?.accountChoice === "free_portal", "Claim Free Portal must persist free_portal account choice");
    assert(freePortal.draft?.selectedSlot, "Claim Free Portal must preserve selected booking date/time");
    assert(!freePortal.guestFieldsVisible || /auth\.html/.test(freePortal.url), "Free Portal mode must hide guest fields or move customer to auth flow");
    assert(/auth\.html/.test(freePortal.url), "Claim Free Portal must open login/signup instead of silently doing nothing");

    await navigate(cdp, `${baseUrl}index.html`);
    await evaluate(cdp, `localStorage.removeItem('utu-evs-booking-draft')`);
    await click(cdp, '[data-destination="evs"]');
    await clickText(cdp, '[data-path-choice]', 'Photography');
    await clickText(cdp, '[data-path-choice]', 'Portraits');
    await clickText(cdp, '[data-path-choice]', 'Solo', 700);
    await click(cdp, '[data-day-status="available"]');
    await click(cdp, '[data-slot-status="available"]');
    const membershipChoice = await evaluate(cdp, `(() => {
      const select = document.querySelector('[data-membership-tier]');
      const option = [...select.options].find((item) => item.value !== 'free_portal');
      if (!option) return null;
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return { value: option.value, disabled: option.disabled };
    })()`);
    assert(membershipChoice?.value, "Paid membership option must exist for benefit disclosure");
    assert(membershipChoice.disabled, "Unapproved paid membership option must be disabled");
    await delay(500);
    const membership = await evaluate(cdp, `(() => ({
      url: location.href,
      draft: JSON.parse(localStorage.getItem('utu-evs-booking-draft') || 'null'),
      guestFieldsVisible: !!document.querySelector('[data-checkout-name], [data-checkout-email]'),
      text: document.body.innerText
    }))()`);
    assert(membership.draft?.accountChoice !== "paid_membership", "Unapproved paid membership selection must not persist");
    assert(membership.draft?.membershipTier !== membershipChoice.value, "Unapproved paid tier must not become active");
    assert(!/auth\.html/.test(membership.url), "Disabled paid enrollment must not force a misleading auth flow");
    assert(/enrollment is unavailable|monthly price unavailable/i.test(membership.text), "Paid membership unavailable state must remain visible");

    await navigate(cdp, `${baseUrl}index.html`);
    await evaluate(cdp, `localStorage.setItem('utu-api-mode','production'); localStorage.removeItem('utu-api-base'); localStorage.removeItem('utu-supabase-url'); localStorage.removeItem('utu-supabase-anon-key');`);
    await navigate(cdp, `${baseUrl}pages/auth.html?mode=production`);
    const productionAuth = await evaluate(cdp, `(() => ({ text: document.body.innerText, localRequests: performance.getEntriesByType('resource').map((entry) => entry.name).filter((url) => url.includes('127.0.0.1:8790')) }))()`);
    assert(productionAuth.localRequests.length === 0, `production auth attempted localhost API: ${productionAuth.localRequests.join(', ')}`);
    assert(/Account connection is unavailable|We’re having trouble connecting|Log In/i.test(productionAuth.text), "production auth must render a customer-readable account state");

    await cdp.cmd("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await navigate(cdp, `${baseUrl}pages/auth.html`);
    const mobileAuth = await evaluate(cdp, `(() => ({
      text: document.body.innerText,
      white: document.body.innerText.trim().length === 0,
      hasIdentity: !!document.querySelector('[data-auth-login] input[name="identity"]'),
      hasPassword: !!document.querySelector('[data-auth-login] input[name="password"]')
    }))()`);
    assert(!mobileAuth.white && mobileAuth.hasIdentity && mobileAuth.hasPassword, "mobile login page must render controls and never be blank");
    await navigate(cdp, `${baseUrl}pages/portal.html`);
    const mobilePortal = await evaluate(cdp, `(() => ({ text: document.body.innerText, white: document.body.innerText.trim().length === 0 }))()`);
    assert(!mobilePortal.white, "mobile portal direct navigation must not render blank");

    const unexpectedErrors = cdp.errors.filter((entry) => !/status of 401 \(Unauthorized\)/.test(entry.detail || ""));
    const report = { evsProductionReadiness: "passed", loginNeverBlank: true, freePortalOpensAuth: true, paidMembershipEnrollmentLocked: true, mobileAuthPortalRender: true, productionLocalhostRequests: 0, consoleErrors: unexpectedErrors, expectedUnauthorizedResourceLogs: cdp.errors.length - unexpectedErrors.length };
    assert(unexpectedErrors.length === 0, `Browser console/log errors: ${JSON.stringify(unexpectedErrors)}`);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (cdp) cdp.close();
    chrome.kill();
    web.kill();
  }
}
main().catch((error) => { console.error(error.stack || error.message); process.exit(1); });
