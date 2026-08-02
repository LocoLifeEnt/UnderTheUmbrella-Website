const puppeteer = require("puppeteer-core");

const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const BASE_URL = (process.env.BASE_URL || "http://127.0.0.1:4173/").replace(/\/$/, "/");
const BASE_ORIGIN = new URL(BASE_URL).origin;
const BLACK_LOGO = "/assets/brand/under-da-umbrella/svg/Under_Da_Umbrella_Black_Transparent.svg";
const WHITE_LOGO = "/assets/brand/under-da-umbrella/svg/Under_Da_Umbrella_White_Transparent.svg";
const FORBIDDEN_LOGOS = ["Under_Da_Umbrella_Black_on_White.svg", "Under_Da_Umbrella_White_on_Black.svg"];
const EXPERIMENTAL_PATH = "/animation/under-da-umbrella/source/";
const LOGO_RATIO = 1961.835 / 1429.883;

const ROUTES = [
  { path: "index.html", kind: "home", label: "Homepage" },
  { path: "pages/evs.html", kind: "inner", label: "EVS" },
  { path: "pages/xls.html", kind: "inner", label: "XLS" },
  { path: "pages/ll3.html", kind: "inner", label: "LL3" },
  { path: "pages/auth.html", kind: "inner", label: "Auth" },
  { path: "pages/portal.html", kind: "inner", label: "Portal" },
  { path: "pages/guest.html", kind: "inner", label: "Guest" },
  { path: "pages/admin.html", kind: "inner", label: "Admin" },
  { path: "pages/customer-preview.html", kind: "inner", label: "Customer Preview" },
  { path: "pages/email-preview.html", kind: "inner", label: "Email Preview" },
];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function routeUrl(routePath) {
  return new URL(routePath, BASE_URL).href;
}

function isLocalUrl(url) {
  try {
    return new URL(url).origin === BASE_ORIGIN;
  } catch (_) {
    return false;
  }
}

async function newCheckedPage(browser, label, theme, viewport) {
  const page = await browser.newPage();
  const errors = [];
  const badRequests = [];

  await page.setViewport(viewport);
  await page.evaluateOnNewDocument((nextTheme) => {
    try {
      localStorage.setItem("utu-theme", nextTheme);
    } catch (_) {}
  }, theme);

  page.on("console", (message) => {
    const text = message.text();
    if (["error"].includes(message.type()) && !/status of 401 \(Unauthorized\)/.test(text)) {
      errors.push(`${label}: console.${message.type()}: ${text}`);
    }
  });
  page.on("pageerror", (error) => {
    errors.push(`${label}: pageerror: ${error.message}`);
  });
  page.on("requestfailed", (request) => {
    if (isLocalUrl(request.url())) badRequests.push(`${label}: request failed ${request.url()} ${request.failure()?.errorText || "unknown"}`);
  });
  page.on("response", (response) => {
    if (isLocalUrl(response.url()) && response.status() >= 400) {
      badRequests.push(`${label}: ${response.status()} ${response.url()}`);
    }
  });

  return { page, errors, badRequests };
}

async function readState(page, kind) {
  return page.evaluate(({ kind, blackLogo, whiteLogo, forbiddenLogos, experimentalPath, logoRatio }) => {
    const qs = (selector) => document.querySelector(selector);
    const qsa = (selector) => [...document.querySelectorAll(selector)];
    const activeMark = kind === "home" ? qs(".logo-figure .brand-logo-mark--hero") : qs(".site-brand-link .site-brand-mark");
    const homeLogo = qs(".logo-figure");
    const brandLink = qs(".site-brand-link");
    const header = qs(".site-header");
    const main = qs("main");
    const markRect = activeMark?.getBoundingClientRect();
    const headerRect = header?.getBoundingClientRect();
    const mainRect = main?.getBoundingClientRect();
    const bg = activeMark ? getComputedStyle(activeMark).backgroundImage : "";
    const scripts = qsa("script").map((node) => node.src || node.getAttribute("src") || "");
    const links = qsa("link").map((node) => node.href || node.getAttribute("href") || "");
    const images = qsa("img").map((node) => node.currentSrc || node.src || node.getAttribute("src") || "");
    const assetRefs = [...scripts, ...links, ...images, bg];
    const ratio = markRect && markRect.height ? markRect.width / markRect.height : 0;
    const centerElement = markRect ? document.elementFromPoint(markRect.left + markRect.width / 2, markRect.top + markRect.height / 2) : null;
    const bodyOpacity = Number(getComputedStyle(document.body).opacity);

    return {
      url: location.href,
      title: document.title,
      kind,
      theme: document.documentElement.dataset.theme || "",
      bodyTheme: document.body.dataset.theme || "",
      bodyClasses: [...document.body.classList],
      bodyOpacity,
      hasHomeLogo: Boolean(homeLogo),
      homeLogoLabel: homeLogo?.getAttribute("aria-label") || "",
      hasHeroMark: Boolean(qs(".logo-figure .brand-logo-mark--hero")),
      hasBrandLink: Boolean(brandLink),
      brandLinkLabel: brandLink?.getAttribute("aria-label") || "",
      brandLinkHref: brandLink?.getAttribute("href") || "",
      brandLinkResolvedPath: brandLink ? new URL(brandLink.href).pathname : "",
      backgroundImage: bg,
      usesBlackLogo: bg.includes(blackLogo),
      usesWhiteLogo: bg.includes(whiteLogo),
      usesForbiddenLogo: forbiddenLogos.some((name) => assetRefs.some((ref) => ref.includes(name))),
      loadsExperimentalAnimation: assetRefs.some((ref) => ref.includes(experimentalPath)),
      hasLegacyCanopy: Boolean(qs(".umbrella-canopy")),
      hasLegacyPerson: Boolean(qs(".umbrella-person")),
      hasLegacyInlineSvg: Boolean(qs(".umbrella-illustration")),
      markRect: markRect ? { left: markRect.left, top: markRect.top, width: markRect.width, height: markRect.height, right: markRect.right, bottom: markRect.bottom, ratio } : null,
      headerRect: headerRect ? { left: headerRect.left, top: headerRect.top, width: headerRect.width, height: headerRect.height, right: headerRect.right, bottom: headerRect.bottom } : null,
      logoCenterInsideHeader: Boolean(centerElement?.closest(".site-header")),
      mainRect: mainRect ? { left: mainRect.left, top: mainRect.top, width: mainRect.width, height: mainRect.height, right: mainRect.right, bottom: mainRect.bottom } : null,
      viewportWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      ratioDelta: Math.abs(ratio - logoRatio),
      themeToggleExists: Boolean(qs("[data-theme-toggle]")),
      visibleText: document.body.innerText,
    };
  }, { kind, blackLogo: BLACK_LOGO, whiteLogo: WHITE_LOGO, forbiddenLogos: FORBIDDEN_LOGOS, experimentalPath: EXPERIMENTAL_PATH, logoRatio: LOGO_RATIO });
}

function assertSharedLogoState(state, expectedTheme, expectedLogo, context) {
  assert(state.theme === expectedTheme, `${context}: expected html theme ${expectedTheme}, got ${state.theme}`);
  assert(state.bodyOpacity > 0.95, `${context}: body is not visible; opacity=${state.bodyOpacity}`);
  assert(state.markRect && state.markRect.width > 20 && state.markRect.height > 20, `${context}: logo mark is not visible/sized`);
  assert(state.ratioDelta < 0.03, `${context}: logo ratio distorted; got ${state.markRect?.ratio}`);
  assert(state.scrollWidth <= state.viewportWidth + 1, `${context}: horizontal overflow ${state.scrollWidth} > ${state.viewportWidth}`);
  assert(!state.usesForbiddenLogo, `${context}: forbidden print/background logo variant is referenced`);
  assert(!state.loadsExperimentalAnimation, `${context}: experimental animation files are loaded`);
  if (expectedLogo === BLACK_LOGO) assert(state.usesBlackLogo && !state.usesWhiteLogo, `${context}: expected black transparent logo`);
  if (expectedLogo === WHITE_LOGO) assert(state.usesWhiteLogo && !state.usesBlackLogo, `${context}: expected white transparent logo`);
}

function assertHomepageState(state, context) {
  assert(state.hasHomeLogo && state.hasHeroMark, `${context}: homepage approved logo mark missing`);
  assert(state.homeLogoLabel === "Under Da Umbrella", `${context}: homepage accessible label wrong`);
  assert(!state.hasLegacyCanopy && !state.hasLegacyPerson && !state.hasLegacyInlineSvg, `${context}: legacy umbrella/person animation still exists`);
  assert(state.markRect.width >= 280, `${context}: homepage logo is not prominent enough (${state.markRect.width}px)`);
}

function assertInnerState(state, context) {
  assert(state.hasBrandLink, `${context}: inner-page logo link missing`);
  assert(state.brandLinkLabel === "Under Da Umbrella — Home", `${context}: inner-page logo accessible label wrong`);
  assert(state.brandLinkHref === "../index.html", `${context}: inner-page logo link href changed: ${state.brandLinkHref}`);
  assert(state.brandLinkResolvedPath.endsWith("/index.html"), `${context}: inner-page logo does not resolve to homepage: ${state.brandLinkResolvedPath}`);
  assert(state.markRect.width <= 90 && state.markRect.height <= 75, `${context}: inner-page logo too large (${state.markRect.width}x${state.markRect.height})`);
  assert(state.headerRect && state.markRect.bottom <= state.headerRect.bottom + 1, `${context}: logo escapes header vertically`);
  assert(state.logoCenterInsideHeader, `${context}: logo center is obstructed by non-header content`);
}

async function verifyRoute(browser, route, theme, viewport, expectedLogo) {
  const label = `${route.label}/${theme}/${viewport.width}`;
  const { page, errors, badRequests } = await newCheckedPage(browser, label, theme, viewport);
  try {
    await page.goto(routeUrl(route.path), { waitUntil: "networkidle0", timeout: 30000 });
    await page.waitForSelector(route.kind === "home" ? ".logo-figure .brand-logo-mark--hero" : ".site-brand-link .site-brand-mark", { timeout: 10000 });
    if (route.kind === "home") await delay(3800);
    else await delay(300);
    const state = await readState(page, route.kind);
    assertSharedLogoState(state, theme, expectedLogo, label);
    if (route.kind === "home") assertHomepageState(state, label);
    else assertInnerState(state, label);
    assert(errors.length === 0, `${label}: console/page errors: ${errors.join(" | ")}`);
    assert(badRequests.length === 0, `${label}: broken local requests: ${badRequests.join(" | ")}`);
    return state;
  } finally {
    await page.close();
  }
}

async function verifyHomepageToggle(browser) {
  const { page, errors, badRequests } = await newCheckedPage(browser, "homepage-toggle", "light", { width: 1440, height: 1000, deviceScaleFactor: 1 });
  try {
    await page.goto(routeUrl("index.html"), { waitUntil: "networkidle0", timeout: 30000 });
    await page.waitForSelector("[data-theme-toggle]", { timeout: 10000 });
    await delay(3800);
    const before = await readState(page, "home");
    const beforeClasses = before.bodyClasses.join(" ");
    await page.click("[data-theme-toggle]");
    await page.waitForFunction((whiteLogo) => {
      const mark = document.querySelector(".logo-figure .brand-logo-mark--hero");
      return document.documentElement.dataset.theme === "dark" && getComputedStyle(mark).backgroundImage.includes(whiteLogo);
    }, {}, WHITE_LOGO);
    await delay(250);
    const after = await readState(page, "home");
    const afterClasses = after.bodyClasses.join(" ");
    assert(before.usesBlackLogo, "homepage-toggle: light logo was not black before toggle");
    assert(after.usesWhiteLogo, "homepage-toggle: dark logo was not white after toggle");
    assert(beforeClasses === afterClasses, `homepage-toggle: theme switch replayed/changed intro classes (${beforeClasses} -> ${afterClasses})`);
    assert(errors.length === 0, `homepage-toggle: console/page errors: ${errors.join(" | ")}`);
    assert(badRequests.length === 0, `homepage-toggle: broken local requests: ${badRequests.join(" | ")}`);
    return { before, after };
  } finally {
    await page.close();
  }
}

async function main() {
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: "new",
    args: ["--no-first-run", "--no-default-browser-check", "--disable-default-apps"],
  });

  try {
    const desktop = { width: 1440, height: 1000, deviceScaleFactor: 1 };
    const mobile = { width: 390, height: 844, deviceScaleFactor: 1 };
    const results = [];

    for (const viewport of [desktop, mobile]) {
      for (const route of ROUTES) {
        results.push(await verifyRoute(browser, route, "light", viewport, BLACK_LOGO));
        results.push(await verifyRoute(browser, route, "dark", viewport, WHITE_LOGO));
      }
    }

    const toggle = await verifyHomepageToggle(browser);

    const report = {
      baseUrl: BASE_URL,
      checkedRoutes: ROUTES.map((route) => route.path),
      checkedViewports: [desktop, mobile].map(({ width, height }) => `${width}x${height}`),
      checks: {
        homepageCompleteStaticLogo: true,
        homepageLightUsesBlackTransparentSvg: true,
        homepageDarkUsesWhiteTransparentSvg: true,
        legacyUmbrellaPersonAnimationRemoved: true,
        failedExperimentalAnimationNotLoaded: true,
        everyInnerPageHasLogoLink: true,
        innerLogoLinksReturnHome: true,
        innerLightUsesBlackTransparentSvg: true,
        innerDarkUsesWhiteTransparentSvg: true,
        themeToggleSwitchesLogoWithoutIntroReplay: true,
        noHorizontalOverflow: true,
        noConsoleErrors: true,
        noBrokenLocalAssetRequests: true,
      },
      sample: {
        homepageLightDesktop: results.find((state) => state.kind === "home" && state.theme === "light" && state.viewportWidth === 1440),
        homepageDarkDesktop: results.find((state) => state.kind === "home" && state.theme === "dark" && state.viewportWidth === 1440),
        toggleBeforeTheme: toggle.before.theme,
        toggleAfterTheme: toggle.after.theme,
      },
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
