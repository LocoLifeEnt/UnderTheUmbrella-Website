const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const port = Number(process.env.EVS_VERIFY_CHROME_PORT || 9341);
const verificationDir = path.join(__dirname, "..", "verification");
const userDataDir = path.join(verificationDir, "evs-booking-chrome-profile");
const baseUrl = process.env.BASE_URL || "http://127.0.0.1:4173/";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitForJson(url, attempts = 60) {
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
  if (!response.ok) {
    throw new Error(
      `Chrome /json/new failed: ${response.status} ${await response.text()}`,
    );
  }
  const pageInfo = await response.json();
  return pageInfo.webSocketDebuggerUrl;
}

function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const eventWaiters = new Map();
  const errors = [];
  const blockedRequests = [];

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

    if (message.method === "Runtime.exceptionThrown") {
      errors.push({
        type: "exception",
        detail: message.params?.exceptionDetails?.text || "Runtime exception",
      });
    }
    if (
      message.method === "Log.entryAdded" &&
      ["error", "warning"].includes(message.params?.entry?.level)
    ) {
      errors.push({
        type: message.params.entry.level,
        detail: message.params.entry.text,
      });
    }
    if (
      message.method === "Runtime.consoleAPICalled" &&
      ["error", "warning"].includes(message.params?.type)
    ) {
      const text = (message.params.args || [])
        .map((arg) => arg.value || arg.description || "")
        .join(" ");
      errors.push({ type: `console.${message.params.type}`, detail: text });
    }
    if (message.method === "Network.requestWillBeSent") {
      const url = message.params?.request?.url || "";
      if (
        /googleapis|calendar\.google|square|supabase|openai|anthropic|oauth|token/i.test(
          url,
        ) ||
        (/stripe/i.test(url) &&
          !/^https:\/\/js\.stripe\.com\/v3\//i.test(url) &&
          url !== "https://js.stripe.com/v3/")
      ) {
        blockedRequests.push(url);
      }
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
      const waiter = { resolve, reject, timer };
      if (!eventWaiters.has(method)) eventWaiters.set(method, []);
      eventWaiters.get(method).push(waiter);
    });
  }

  function close() {
    try {
      ws.close();
    } catch (_) {}
  }

  return { ready, cmd, waitForEvent, close, errors, blockedRequests };
}

async function evaluate(cdp, expression) {
  const result = await cdp.cmd("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    const detail =
      result.exceptionDetails.exception?.description ||
      result.exceptionDetails.text ||
      "Runtime evaluation failed";
    throw new Error(detail);
  }
  return result.result.value;
}

async function clickSelector(cdp, selector) {
  const clicked = await evaluate(
    cdp,
    `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) return false; element.click(); return true; })()`,
  );
  assert(clicked, `Missing clickable selector: ${selector}`);
  await delay(120);
}

async function clickChoice(cdp, label) {
  const clicked = await evaluate(
    cdp,
    `(() => {
    const button = [...document.querySelectorAll('[data-path-choice]')].find((candidate) => candidate.textContent.trim() === ${JSON.stringify(label)});
    if (!button) return false;
    button.click();
    return true;
  })()`,
  );
  assert(clicked, `Missing EVS path button: ${label}`);
  await delay(140);
}

async function assistantAsk(cdp, text) {
  return evaluate(
    cdp,
    `(() => {
    const opener = document.querySelector('[data-assistant-open]');
    opener?.click();
    const input = document.querySelector('[data-assistant-input]');
    const form = document.querySelector('[data-assistant-form]');
    if (!input || !form) return null;
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const messages = [...document.querySelectorAll('.assistant-message-bot')].map((node) => node.textContent.trim());
    return messages.at(-1) || null;
  })()`,
  );
}

async function main() {
  fs.mkdirSync(verificationDir, { recursive: true });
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

    const load = cdp.waitForEvent("Page.loadEventFired");
    await cdp.cmd("Page.navigate", { url: `${baseUrl}index.html` });
    await load;
    await delay(900);

    const boot = await evaluate(
      cdp,
      `(() => ({
      hasPricingConfig: !!window.UtuEvsPricingConfig,
      hasAvailabilityAdapter: !!window.UtuAvailabilityAdapter,
      hasBuilderApi: !!window.UtuEvsBookingBuilder,
      hasAssistantKnowledge: !!window.UtuAssistantKnowledge,
      hasHomepageCards: document.querySelectorAll('.destination-card').length === 3,
      hasPaymentForms: !!document.querySelector('form[action*="stripe"], form[action*="square"], [data-payment-live]')
    }))()`,
    );
    assert(boot.hasPricingConfig, "centralized EVS pricing config missing");
    assert(boot.hasAvailabilityAdapter, "availability adapter missing");
    assert(boot.hasBuilderApi, "EVS booking builder API missing");
    assert(boot.hasAssistantKnowledge, "assistant knowledge config missing");
    assert(boot.hasHomepageCards, "homepage cards missing");
    assert(!boot.hasPaymentForms, "live payment form marker found");

    await clickSelector(cdp, '[data-destination="evs"]');
    await clickChoice(cdp, "Photography");
    await clickChoice(cdp, "Portraits");
    await clickChoice(cdp, "Solo");

    const leafState = await evaluate(
      cdp,
      `(() => ({
      path: window.UtuEvsBookingBuilder?.getState?.().pathLabels,
      summary: document.querySelector('[data-booking-summary]')?.innerText || '',
      warningCount: [...document.querySelectorAll('[data-pricing-warning]')].filter((node) => /sandbox|unapproved|public prices are unavailable/i.test(node.textContent)).length,
      subtotal: document.querySelector('[data-price-subtotal]')?.textContent.trim(),
      tax: document.querySelector('[data-price-tax]')?.textContent.trim(),
      total: document.querySelector('[data-price-total]')?.textContent.trim(),
      retainer: document.querySelector('[data-price-retainer]')?.textContent.trim(),
      balance: document.querySelector('[data-price-balance]')?.textContent.trim(),
      math: window.UtuEvsBookingBuilder?.getQuote?.(),
      packageData: window.UtuEvsBookingBuilder?.getState?.().package
    }))()`,
    );
    assert(
      JSON.stringify(leafState.path) ===
        JSON.stringify(["Photography", "Portraits", "Solo"]),
      "EVS selections did not persist to leaf",
    );
    assert(
      leafState.summary.includes("Photography") &&
        leafState.summary.includes("Solo"),
      "booking summary missing selected path",
    );
    assert(leafState.warningCount >= 1, "prototype pricing warning missing");
    assert(
      leafState.math && leafState.math.subtotal > 0,
      "quote subtotal should be positive after service selection",
    );
    assert(
      leafState.math.retainerDueNow ===
        Math.round(leafState.math.total * 0.5 * 100) / 100,
      "50% retainer calculation mismatch",
    );
    assert(
      leafState.math.remainingBalance ===
        Math.round(
          (leafState.math.total - leafState.math.retainerDueNow) * 100,
        ) /
          100,
      "remaining balance calculation mismatch",
    );
    assert(
      leafState.packageData.serviceCategory === "Photography",
      "package service category not saved",
    );
    assert(
      leafState.packageData.photographyType === "Portraits",
      "package photography type not saved",
    );
    assert(
      leafState.packageData.sessionType === "Solo",
      "package session type not saved",
    );

    await clickSelector(cdp, "[data-path-back]");
    const afterBack = await evaluate(
      cdp,
      `(() => ({
      choices: [...document.querySelectorAll('[data-path-choice]')].map((button) => button.textContent.trim()),
      path: window.UtuEvsBookingBuilder?.getState?.().pathLabels,
      summary: document.querySelector('[data-booking-summary]')?.innerText || ''
    }))()`,
    );
    assert(
      afterBack.choices.includes("Solo"),
      "Back did not return to prior EVS choice level",
    );
    assert(
      JSON.stringify(afterBack.path) ===
        JSON.stringify(["Photography", "Portraits"]),
      "Back did not preserve parent selections",
    );
    assert(
      afterBack.summary.includes("Photography") &&
        afterBack.summary.includes("Portraits"),
      "Back summary lost prior selections",
    );
    await clickChoice(cdp, "Solo");

    const dayStates = await evaluate(
      cdp,
      `(() => ({
      green: !!document.querySelector('[data-day-status="available"]'),
      yellow: !!document.querySelector('[data-day-status="approval_required"]'),
      red: !!document.querySelector('[data-day-status="unavailable"]'),
      calendarDays: document.querySelectorAll('[data-calendar-day]').length
    }))()`,
    );
    assert(dayStates.calendarDays >= 28, "monthly calendar grid missing");
    assert(dayStates.green, "green available day missing");
    assert(dayStates.yellow, "yellow approval-required day missing");
    assert(dayStates.red, "red unavailable day missing");

    await clickSelector(cdp, '[data-day-status="available"]');
    const slots = await evaluate(
      cdp,
      `(() => ({
      green: !!document.querySelector('[data-slot-status="available"]'),
      yellow: !!document.querySelector('[data-slot-status="approval_required"]'),
      red: !!document.querySelector('[data-slot-status="unavailable"]'),
      redDisabled: document.querySelector('[data-slot-status="unavailable"]')?.disabled === true
    }))()`,
    );
    assert(slots.green, "green available slot missing after date selection");
    assert(slots.red, "red unavailable slot missing after date selection");
    assert(slots.redDisabled, "red unavailable slot should be disabled");

    await clickSelector(cdp, '[data-slot-status="unavailable"]');
    const redSelection = await evaluate(
      cdp,
      `window.UtuEvsBookingBuilder?.getState?.().selectedSlot || null`,
    );
    assert(redSelection === null, "red slot should not be selectable");

    await clickSelector(cdp, '[data-day-status="approval_required"]');
    await clickSelector(cdp, '[data-slot-status="approval_required"]');
    const yellowSelection = await evaluate(
      cdp,
      `window.UtuEvsBookingBuilder?.getState?.().selectedSlot`,
    );
    assert(
      yellowSelection?.status === "approval_required",
      "yellow slot should select with approval_required status",
    );
    const yellowTextVisible = await evaluate(
      cdp,
      `(document.body.innerText || '').includes('Approval') || (document.body.innerText || '').includes('Early Booking')`,
    );
    assert(
      yellowTextVisible,
      "yellow selection should show approval requirement",
    );

    await clickSelector(cdp, '[data-day-status="available"]');
    await clickSelector(cdp, '[data-slot-status="available"]');
    const checkout = await evaluate(
      cdp,
      `(() => ({
      selectedSlot: window.UtuEvsBookingBuilder?.getState?.().selectedSlot,
      text: document.querySelector('[data-checkout-preview]')?.innerText || '',
      termsVisibleBefore: !!document.querySelector('[data-terms-modal]:not([hidden])'),
      finalButtonDisabled: document.querySelector('[data-create-stripe-intent]')?.disabled === true,
      hasGuestFields: !!document.querySelector('[data-checkout-name]') && !!document.querySelector('[data-checkout-email]')
    }))()`,
    );
    assert(
      checkout.selectedSlot?.status === "available",
      "green slot should be selected",
    );
    assert(
      checkout.text.includes("EVS / Eye Vision Studioz"),
      "checkout preview missing brand",
    );
    assert(
      /sandbox|unapproved|public prices are unavailable/i.test(checkout.text),
      "checkout missing pricing warning",
    );
    assert(
      checkout.text.includes("DRAFT") && checkout.text.includes("accept"),
      "checkout missing terms payment notice",
    );
    assert(
      checkout.finalButtonDisabled,
      "sandbox payment action must remain disabled until explicit Terms acceptance",
    );
    assert(
      checkout.hasGuestFields,
      "checkout should expose guest name/email fallback fields for non-logged-in customers",
    );

    await clickSelector(cdp, "[data-terms-open]");
    const terms = await evaluate(
      cdp,
      `(() => ({
      visible: !!document.querySelector('[data-terms-modal]:not([hidden])'),
      text: document.querySelector('[data-terms-modal]')?.innerText || '',
      hasCheckbox: !!document.querySelector('[data-terms-modal] input[type="checkbox"], [data-checkout-preview] input[type="checkbox"]')
    }))()`,
    );
    assert(terms.visible, "Terms link did not open terms modal");
    assert(
      terms.text.includes("DRAFT") && terms.text.includes("NOT APPROVED"),
      "Terms modal should clearly identify the unapproved draft",
    );
    assert(terms.hasCheckbox, "Versioned Agreement checkbox is required");
    await clickSelector(cdp, '[data-terms-close]');
    await clickSelector(cdp, '[data-terms-accept]');
    const acceptedTerms = await evaluate(
      cdp,
      `(() => ({
        accepted: window.UtuEvsBookingBuilder?.getState?.().termsAccepted === true,
        acceptedAt: window.UtuEvsBookingBuilder?.getState?.().termsAcceptedAt || '',
        paymentDisabled: document.querySelector('[data-create-stripe-intent]')?.disabled === true
      }))()`,
    );
    assert(acceptedTerms.accepted && acceptedTerms.acceptedAt, "Terms acceptance was not versioned in booking state");
    assert(!acceptedTerms.paymentDisabled, "sandbox payment action did not unlock after explicit Terms acceptance");

    const pricingAnswer = await assistantAsk(cdp, "How much does EVS cost?");
    assert(
      /unavailable|unapproved|not published|request.*quote|final pricing/i.test(pricingAnswer || ""),
      "assistant invented or failed pricing disclaimer",
    );
    const colorsAnswer = await assistantAsk(
      cdp,
      "What do green yellow red availability colors mean?",
    );
    assert(
      /green/i.test(colorsAnswer || "") &&
        /yellow/i.test(colorsAnswer || "") &&
        /red/i.test(colorsAnswer || ""),
      "assistant did not explain availability colors",
    );
    const contactAnswer = await assistantAsk(
      cdp,
      "Who do I email for booking and EVS help?",
    );
    assert(
      (contactAnswer || "").includes("admin@underdaumbrella.com"),
      "assistant did not route email contacts",
    );

    await clickSelector(cdp, "[data-path-home]");
    const home = await evaluate(
      cdp,
      `(() => ({
      hasHomeMode: !document.body.classList.contains('evs-path-mode'),
      path: window.UtuEvsBookingBuilder?.getState?.().pathLabels || [],
      selectedSlot: window.UtuEvsBookingBuilder?.getState?.().selectedSlot || null,
      cards: [...document.querySelectorAll('.destination-card')].map((card) => card.textContent.trim())
    }))()`,
    );
    assert(home.hasHomeMode, "Home did not reset to homepage mode");
    assert(home.path.length === 0, "Home did not reset booking path state");
    assert(home.selectedSlot === null, "Home did not clear selected slot");
    assert(
      home.cards.some((text) => text.includes("EVS")) &&
        home.cards.some((text) => text.includes("XLS")) &&
        home.cards.some((text) => text.includes("LL3")),
      "homepage cards not restored",
    );

    assert(
      cdp.blockedRequests.length === 0,
      `frontend attempted forbidden external/private requests: ${cdp.blockedRequests.join(", ")}`,
    );
    assert(
      cdp.errors.length === 0,
      `Browser console/log errors: ${JSON.stringify(cdp.errors)}`,
    );

    const sourceScan = {
      envFiles: fs
        .readdirSync(path.join(__dirname, ".."))
        .filter(
          (name) =>
            /^\.env/.test(name) &&
            ![".env.example", ".env.local"].includes(name),
        ),
      hasGoogleSecretsInPublicAssets: false,
    };
    const secretPatterns = [
      /AIza[0-9A-Za-z_-]{20,}/,
      /ya29\.[0-9A-Za-z._-]+/,
      new RegExp("-----BEGIN " + "PRIVATE KEY-----"),
      /sk-[0-9A-Za-z_-]{20,}/,
      /xox[baprs]-[0-9A-Za-z-]+/,
    ];
    for (const relative of ["assets", "pages", "scripts", "server"]) {
      const dir = path.join(__dirname, "..", relative);
      if (!fs.existsSync(dir)) continue;
      const stack = [dir];
      while (stack.length) {
        const current = stack.pop();
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
          const full = path.join(current, entry.name);
          if (entry.isDirectory()) stack.push(full);
          else if (/\.(js|cjs|html|css|json|md)$/i.test(entry.name)) {
            const text = fs.readFileSync(full, "utf8");
            if (secretPatterns.some((pattern) => pattern.test(text)))
              sourceScan.hasGoogleSecretsInPublicAssets = true;
          }
        }
      }
    }
    assert(
      sourceScan.envFiles.length === 0,
      `.env files found in repo root: ${sourceScan.envFiles.join(", ")}`,
    );
    assert(
      !sourceScan.hasGoogleSecretsInPublicAssets,
      "secret-looking values found in public source files",
    );

    const report = {
      evsBookingPrototype: "passed",
      quote: leafState.math,
      checkoutSelectedSlot: checkout.selectedSlot,
      assistant: {
        pricingAnswer,
        colorsAnswer,
        contactAnswer,
      },
      externalPrivateRequests: cdp.blockedRequests,
      browserErrors: cdp.errors,
      safety: {
        noPaymentProcessed: true,
        noBookingCreated: true,
        noCalendarEventCreated: true,
        noSecretsInPublicSource: true,
      },
    };
    fs.writeFileSync(
      path.join(verificationDir, "evs-booking-prototype-report.json"),
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (cdp) cdp.close();
    chrome.kill("SIGTERM");
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
