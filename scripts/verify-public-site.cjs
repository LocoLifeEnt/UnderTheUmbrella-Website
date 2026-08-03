const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const port = 9337;
const verificationDir = path.join(__dirname, "..", "verification");
const userDataDir = path.join(verificationDir, "chrome-profile");
const baseUrl = `${(
  process.env.EVS_PREVIEW_URL ||
  process.env.BASE_URL ||
  "http://127.0.0.1:4173"
).replace(/\/+$/, "")}/`;

const EVS_TREE = {
  label: "EVS",
  children: [
    {
      label: "Photography",
      children: [
        {
          label: "Portraits",
          children: [
            "Solo",
            "Couples",
            "Family",
            "Maternity",
            "Graduation",
            "Headshots",
            "Creative",
          ].map(leaf),
        },
        {
          label: "Events",
          children: [
            "Weddings",
            "Birthdays",
            "Baby Showers",
            "Gender Reveals",
            "Proms",
            "Corporate",
            "Church",
            "Concerts",
          ].map(leaf),
        },
        {
          label: "Commercial",
          children: [
            "Brand Shoots",
            "Product Photography",
            "Clothing Brands",
            "Real Estate",
            "Food",
            "Automotive",
            "Fashion",
          ].map(leaf),
        },
        {
          label: "Specialty",
          children: [
            "Drone",
            "Street",
            "Fitness",
            "Pets",
            "Cosplay",
            "Fine Art",
          ].map(leaf),
        },
      ],
    },
    {
      label: "Videography",
      children: [
        {
          label: "Entertainment",
          children: [
            "Music Videos",
            "Short Films",
            "Documentaries",
            "YouTube",
            "Streaming",
            "Gaming",
            "Trailers",
          ].map(leaf),
        },
        {
          label: "Business",
          children: [
            "Commercials",
            "Brand Videos",
            "Product Videos",
            "Testimonials",
            "Social Reels",
          ].map(leaf),
        },
        {
          label: "Events",
          children: [
            "Weddings",
            "Birthdays",
            "Live Performances",
            "Sports",
            "Graduations",
          ].map(leaf),
        },
        {
          label: "Editing",
          children: [
            "Video Editing",
            "Color Grading",
            "Audio Cleanup",
            "Captions",
            "Subtitles",
            "Short-form Reels",
          ].map(leaf),
        },
      ],
    },
    {
      label: "Graphic Design",
      children: [
        {
          label: "Design",
          children: [
            "Logo Design",
            "Brand Identity",
            "Business Cards",
            "Flyers",
            "Posters",
          ].map(leaf),
        },
        {
          label: "Covers",
          children: [
            "Album Covers",
            "Book Covers",
            "YouTube Thumbnails",
            "Social Media Graphics",
            "Website Graphics",
          ].map(leaf),
        },
        {
          label: "Photo Edit",
          children: [
            "Background Removal",
            "Object Removal",
            "Color Correction",
            "Retouching",
          ].map(leaf),
        },
        {
          label: "Artwork",
          children: [
            "Composites",
            "Manipulation",
            "Digital Art",
            "Promo Graphics",
          ].map(leaf),
        },
      ],
    },
  ],
};

function leaf(label) {
  return { label, children: [] };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sameList(actual, expected) {
  return (
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitForJson(url, attempts = 50) {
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
  const pageInfo = await response.json();
  return pageInfo.webSocketDebuggerUrl;
}

function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const eventWaiters = new Map();
  const errors = [];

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

  return { ready, cmd, waitForEvent, close, errors };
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
  await delay(80);
}

async function clickChoice(cdp, label) {
  const clicked = await evaluate(
    cdp,
    `(() => {
      const button = [...document.querySelectorAll('[data-path-choice]')]
        .find((candidate) => candidate.textContent.trim() === ${JSON.stringify(label)});
      if (!button) return false;
      button.click();
      return true;
    })()`,
  );
  assert(clicked, `Missing EVS path button: ${label}`);
  await delay(80);
}

async function getHomepageState(cdp) {
  return evaluate(
    cdp,
    `(() => ({
      title: document.title,
      bodyClasses: [...document.body.classList],
      cards: [...document.querySelectorAll('.destination-card')].map((card) => ({
        title: card.querySelector('.destination-title')?.textContent.trim(),
        href: card.getAttribute('href'),
        destination: card.getAttribute('data-destination'),
        headline: card.querySelector('.destination-headline')?.textContent.trim(),
        subtitle: [...card.querySelectorAll('.destination-subtitle span')].map((span) => span.textContent.trim())
      })),
      hasLogo: !!document.querySelector('.hero-brand-lockup'),
      hasOfficialLogoMark: !!document.querySelector('.hero-brand-logo'),
      logoAccessibleName: document.querySelector('.hero-brand-logo')?.getAttribute('alt') || '',
      logoBackgroundImage: document.querySelector('.hero-brand-logo')?.getAttribute('src') || '',
      hasLegacyCanopyGroup: !!document.querySelector('.umbrella-canopy'),
      hasLegacyPersonGroup: !!document.querySelector('.umbrella-person'),
      hasLegacyInlineLogoSvg: !!document.querySelector('.umbrella-illustration'),
      hasAssistantEntry: !!document.querySelector('[data-assistant-open]'),
      primaryNavLabels: [...document.querySelectorAll('.primary-nav-link')].map((link) => link.textContent.trim()),
      headerDisplay: getComputedStyle(document.querySelector('.site-header')).display,
      logoDisplay: getComputedStyle(document.querySelector('.hero-brand-lockup')).display,
      introDisplay: getComputedStyle(document.querySelector('.intro-lockup')).display
    }))()`,
  );
}

async function getPathState(cdp) {
  return evaluate(
    cdp,
    `(() => {
      const grid = document.querySelector('[data-destination-grid]');
      const visibleText = (grid?.innerText || '')
        .split(String.fromCharCode(10))
        .map((line) => line.trim())
        .filter(Boolean);
      const buttons = [...document.querySelectorAll('[data-path-choice]')];
      const buttonRects = buttons.map((button) => {
        const card = button.getBoundingClientRect();
        const title = button.querySelector('.destination-title');
        const titleRect = title.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(title);
        const lineRects = [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 1);
        range.detach();
        return {
          label: button.textContent.trim(),
          card: { left: card.left, right: card.right, top: card.top, bottom: card.bottom, width: card.width, height: card.height },
          layoutWidth: button.offsetWidth,
          layoutHeight: button.offsetHeight,
          title: { left: titleRect.left, right: titleRect.right, top: titleRect.top, bottom: titleRect.bottom, width: titleRect.width, height: titleRect.height },
          lineCount: lineRects.length,
          lines: lineRects.map((rect) => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height })),
          scrollWidth: button.scrollWidth,
          clientWidth: button.clientWidth,
          scrollHeight: button.scrollHeight,
          clientHeight: button.clientHeight,
          computedFontSize: getComputedStyle(title).fontSize
        };
      });
      const widths = buttonRects.map((metric) => Math.round(metric.layoutWidth));
      const heights = buttonRects.map((metric) => Math.round(metric.layoutHeight));
      const maxCardBottom = buttonRects.reduce((max, metric) => Math.max(max, metric.card.bottom), 0);
      const nav = document.querySelector('.evs-path-nav')?.getBoundingClientRect();
      const layoutIssues = [];
      if (document.documentElement.scrollWidth > window.innerWidth + 1) {
        layoutIssues.push('document has horizontal overflow');
      }
      if (buttons.length > 1 && Math.max(...widths) - Math.min(...widths) > 1) {
        layoutIssues.push('cards are not uniform width');
      }
      if (buttons.length > 1 && Math.max(...heights) - Math.min(...heights) > 1) {
        layoutIssues.push('cards are not uniform height');
      }
      if (nav && maxCardBottom > nav.top - 12) {
        layoutIssues.push('navigation overlaps card content');
      }
      buttonRects.forEach((metric) => {
        const tolerance = 8;
        if (metric.scrollWidth > metric.clientWidth + tolerance) layoutIssues.push(metric.label + ' card has horizontal scroll overflow (' + metric.scrollWidth + ' > ' + metric.clientWidth + ', font ' + metric.computedFontSize + ')');
        if (metric.scrollHeight > metric.clientHeight + tolerance) layoutIssues.push(metric.label + ' card has vertical scroll overflow (' + metric.scrollHeight + ' > ' + metric.clientHeight + ')');
        if (metric.lineCount > 2) layoutIssues.push(metric.label + ' wraps into more than two lines (' + metric.lineCount + ')');
        metric.lines.forEach((line, index) => {
          if (line.left < metric.card.left - tolerance || line.right > metric.card.right + tolerance) {
            layoutIssues.push(metric.label + ' line ' + (index + 1) + ' escapes card horizontally (line ' + Math.round(line.left) + '-' + Math.round(line.right) + ', card ' + Math.round(metric.card.left) + '-' + Math.round(metric.card.right) + ', font ' + metric.computedFontSize + ')');
          }
          if (line.top < metric.card.top - tolerance || line.bottom > metric.card.bottom + tolerance) {
            layoutIssues.push(metric.label + ' line ' + (index + 1) + ' escapes card vertically (line ' + Math.round(line.top) + '-' + Math.round(line.bottom) + ', card ' + Math.round(metric.card.top) + '-' + Math.round(metric.card.bottom) + ')');
          }
        });
      });
      return {
        bodyClasses: [...document.body.classList],
        choices: buttons.map((button) => button.textContent.trim()),
        navButtons: [...document.querySelectorAll('[data-path-back], [data-path-home]')].map((button) => button.textContent.trim()),
        hasToolbar: !!document.querySelector('[data-path-toolbar]'),
        headlineCount: document.querySelectorAll('.destination-grid--path .destination-headline').length,
        subtitleCount: document.querySelectorAll('.destination-grid--path .destination-subtitle').length,
        logoDisplay: getComputedStyle(document.querySelector('.hero-brand-lockup')).display,
        introDisplay: getComputedStyle(document.querySelector('.intro-lockup')).display,
        headerDisplay: getComputedStyle(document.querySelector('.site-header')).display,
        skipDisplay: getComputedStyle(document.querySelector('.skip-link')).display,
        visibleText,
        layout: {
          viewportWidth: window.innerWidth,
          documentScrollWidth: document.documentElement.scrollWidth,
          buttonRects,
          layoutIssues
        }
      };
    })()`,
  );
}

function assertHomepage(state, messagePrefix = "Homepage") {
  assert(
    !state.bodyClasses.includes("evs-path-mode"),
    `${messagePrefix}: EVS path mode should be off`,
  );
  assert(
    state.hasLogo && state.hasOfficialLogoMark,
    `${messagePrefix}: approved homepage logo structure missing`,
  );
  assert(
    state.logoAccessibleName === "Under Da Umbrella official logo",
    `${messagePrefix}: homepage logo accessible name changed`,
  );
  assert(
    sameList(state.primaryNavLabels, ["Book Now", "Dashboard", "Store", "Membership", "Log In / Account"]),
    `${messagePrefix}: required primary navigation is missing or reordered`,
  );
  assert(
    !state.hasLegacyCanopyGroup && !state.hasLegacyPersonGroup && !state.hasLegacyInlineLogoSvg,
    `${messagePrefix}: legacy separate umbrella/person animation still present`,
  );
  assert(
    state.headerDisplay !== "none" &&
      state.logoDisplay !== "none" &&
      state.introDisplay !== "none",
    `${messagePrefix}: homepage header/logo/intro hidden`,
  );
  assert(
    state.cards.length === 3,
    `${messagePrefix}: expected 3 homepage cards`,
  );
  assert(
    sameList(
      state.cards.map((card) => card.title),
      ["EVS", "XLS", "LL3"],
    ),
    `${messagePrefix}: card titles changed`,
  );
  assert(
    state.cards[0].href === "pages/evs.html",
    `${messagePrefix}: EVS href changed`,
  );
  assert(
    state.cards[1].href === "pages/xls.html",
    `${messagePrefix}: XLS href changed`,
  );
  assert(
    state.cards[2].href === "pages/ll3.html",
    `${messagePrefix}: LL3 href changed`,
  );
  assert(
    state.cards[0].headline === "Want to capture the moment?",
    `${messagePrefix}: EVS headline changed`,
  );
  assert(
    state.cards[1].headline === "Need a place to create your sound?",
    `${messagePrefix}: XLS headline changed`,
  );
  assert(
    state.cards[2].headline === "Ready to build your brand?",
    `${messagePrefix}: LL3 headline changed`,
  );
}

function assertPathState(state, expectedChoices, context) {
  assert(
    state.bodyClasses.includes("evs-path-mode"),
    `${context}: EVS path mode should be on`,
  );
  assert(
    state.logoDisplay === "none",
    `${context}: homepage logo still visible after EVS entry`,
  );
  assert(
    state.introDisplay === "none",
    `${context}: homepage intro still visible after EVS entry`,
  );
  assert(
    state.headerDisplay === "none",
    `${context}: homepage header still visible after EVS entry`,
  );
  assert(
    state.skipDisplay === "none",
    `${context}: skip link still visible after EVS entry`,
  );
  assert(
    !state.hasToolbar,
    `${context}: found forbidden toolbar/title/description container`,
  );
  assert(
    state.headlineCount === 0,
    `${context}: found forbidden headline text`,
  );
  assert(
    state.subtitleCount === 0,
    `${context}: found forbidden subtitle/preview text`,
  );
  assert(
    sameList(state.choices, expectedChoices),
    `${context}: choices mismatch. Expected ${expectedChoices.join(" | ")}, got ${state.choices.join(" | ")}`,
  );
  assert(
    sameList(state.navButtons, ["Back", "Home"]),
    `${context}: Back/Home controls missing or renamed`,
  );
  const expectedVisible = [...expectedChoices, "Back", "Home"];
  assert(
    sameList(state.visibleText, expectedVisible),
    `${context}: visible text contains extra UI. Expected ${expectedVisible.join(" | ")}, got ${state.visibleText.join(" | ")}`,
  );
  assert(
    state.layout.layoutIssues.length === 0,
    `${context}: layout issues: ${state.layout.layoutIssues.join("; ")}`,
  );
}

async function verifyNode(cdp, node, trail, visitedPaths) {
  const expectedChoices = node.children.map((child) => child.label);
  assertPathState(await getPathState(cdp), expectedChoices, trail.join(" > "));

  for (const child of node.children) {
    await clickChoice(cdp, child.label);
    const childTrail = [...trail, child.label];
    visitedPaths.push(childTrail.join(" > "));

    if (child.children.length) {
      await verifyNode(cdp, child, childTrail, visitedPaths);
    } else {
      assertPathState(await getPathState(cdp), [], childTrail.join(" > "));
    }

    await clickSelector(cdp, "[data-path-back]");
    assertPathState(
      await getPathState(cdp),
      expectedChoices,
      `${childTrail.join(" > ")} > Back`,
    );
  }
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
    await cdp.cmd("Console.enable").catch(() => {});
    await cdp.cmd("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const load = cdp.waitForEvent("Page.loadEventFired");
    await cdp.cmd("Page.navigate", { url: `${baseUrl}index.html` });
    await load;
    await delay(5000);

    const homepage = await getHomepageState(cdp);
    assertHomepage(homepage, "Initial homepage");

    await cdp
      .cmd("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      })
      .then((shot) => {
        fs.writeFileSync(
          path.join(verificationDir, "homepage-desktop.png"),
          Buffer.from(shot.data, "base64"),
        );
      });

    const evsHref = await evaluate(
      cdp,
      `document.querySelector('[data-destination="evs"]')?.getAttribute('href') || ''`,
    );
    assert(
      evsHref === "pages/evs.html",
      `Homepage EVS destination must link to pages/evs.html; received ${evsHref}`,
    );

    const evsLoad = cdp.waitForEvent("Page.loadEventFired");
    await clickSelector(cdp, '[data-destination="evs"]');
    await evsLoad;
    await delay(2500);
    const evsPage = await evaluate(
      cdp,
      `(() => {
        const root = document.querySelector('[data-evs-catalog-builder]');
        const legal = document.querySelector('a[href="evs-legal.html"]');
        return {
          path: location.pathname,
          title: document.title,
          hasCatalogBuilder: Boolean(root),
          hasLiveStatus: Boolean(root?.querySelector('[aria-live]')),
          hasLegalLink: Boolean(legal),
          legalLabel: legal?.textContent?.trim() || '',
        };
      })()`,
    );
    assert(evsPage.path.endsWith("/pages/evs.html"), `EVS link navigated to ${evsPage.path}`);
    assert(evsPage.hasCatalogBuilder, "EVS catalog builder root is missing");
    assert(evsPage.hasLiveStatus, "EVS catalog builder lacks an accessible live status region");
    assert(evsPage.hasLegalLink, "EVS booking terms link is missing");

    if (cdp.errors.length)
      throw new Error(
        `Browser console/log errors: ${JSON.stringify(cdp.errors)}`,
      );

    const report = {
      homepage,
      evsPage,
      browserErrors: cdp.errors,
      screenshots: [path.join(verificationDir, "homepage-desktop.png")],
    };

    fs.writeFileSync(
      path.join(verificationDir, "verification-report.json"),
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
