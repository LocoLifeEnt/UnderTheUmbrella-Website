#!/usr/bin/env node
/**
 * verify-logo-branding.cjs — brand/logo verification for the current public tree.
 *
 * Verified contract (current tree):
 *   - Every page header carries `.site-brand-link` (aria-label "Under Da Umbrella — Home")
 *     containing `.brand-logo-mark.site-brand-mark`, rendered from the CSS variable
 *     `--brand-logo-src`:
 *       light theme -> assets/brand/under-da-umbrella/svg/Under_Da_Umbrella_Black_Transparent.svg
 *       dark theme  -> assets/brand/under-da-umbrella/svg/Under_Da_Umbrella_White_on_Black.svg
 *   - The homepage hero shows `.hero-brand-lockup img.hero-brand-logo`
 *     (Black_Transparent.svg, alt "Under Da Umbrella official logo"); dark mode renders
 *     it inverted via `--brand-logo-filter: invert(1)`.
 *   - The print-only variant Under_Da_Umbrella_Black_on_White.svg must never be
 *     referenced by any page.
 *   - The retired umbrella/person intro animation and the experimental /animation/
 *     files must stay gone.
 *
 * Usage: BASE_URL=http://127.0.0.1:4173/ node scripts/verify-logo-branding.cjs
 */
const puppeteer = require("puppeteer-core");

const CHROME_PATH = process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const BASE_URL = (process.env.BASE_URL || "http://127.0.0.1:4173/").replace(/\/$/, "/");
const BASE_ORIGIN = new URL(BASE_URL).origin;
const LIGHT_LOGO = "/assets/brand/under-da-umbrella/svg/Under_Da_Umbrella_Black_Transparent.svg";
const DARK_LOGO = "/assets/brand/under-da-umbrella/svg/Under_Da_Umbrella_White_on_Black.svg";
const FORBIDDEN_LOGOS = ["Under_Da_Umbrella_Black_on_White.svg"];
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
  return page.evaluate(
    ({ kind, lightLogo, darkLogo, forbiddenLogos, experimentalPath, logoRatio }) => {
      const qs = (selector) => document.querySelector(selector);
      const qsa = (selector) => [...document.querySelectorAll(selector)];
      const brandLink = qs(".site-brand-link");
      const headerMark = qs(".site-brand-link .site-brand-mark");
      const heroImg = qs(".hero-brand-lockup img.hero-brand-logo");
      const header = qs(".site-header");
      const main = qs("main");
      const markRect = headerMark?.getBoundingClientRect();
      const headerRect = header?.getBoundingClientRect();
      const mainRect = main?.getBoundingClientRect();
      const markBackground = headerMark ? getComputedStyle(headerMark).backgroundImage : "";
      const heroFilter = heroImg ? getComputedStyle(heroImg).filter : "";
      const heroRect = heroImg?.getBoundingClientRect();
      const scripts = qsa("script").map((node) => node.src || node.getAttribute("src") || "");
      const links = qsa("link").map((node) => node.href || node.getAttribute("href") || "");
      const images = qsa("img").map((node) => node.currentSrc || node.src || node.getAttribute("src") || "");
      const assetRefs = [...scripts, ...links, ...images, markBackground];
      const ratio = markRect && markRect.height ? markRect.width / markRect.height : 0;
      const intrinsicRatio =
        heroImg && heroImg.naturalHeight ? heroImg.naturalWidth / heroImg.naturalHeight : 0;
      const centerElement = markRect
        ? document.elementFromPoint(markRect.left + markRect.width / 2, markRect.top + markRect.height / 2)
        : null;

      return {
        url: location.href,
        title: document.title,
        kind,
        theme: document.documentElement.dataset.theme || "",
        bodyTheme: document.body.dataset.theme || "",
        bodyClasses: [...document.body.classList],
        bodyOpacity: Number(getComputedStyle(document.body).opacity),
        hasBrandLink: Boolean(brandLink),
        brandLinkLabel: brandLink?.getAttribute("aria-label") || "",
        brandLinkHref: brandLink?.getAttribute("href") || "",
        brandLinkResolvedPath: brandLink ? new URL(brandLink.href).pathname : "",
        hasHeaderMark: Boolean(headerMark),
        markBackground,
        usesLightLogo: markBackground.includes(lightLogo),
        usesDarkLogo: markBackground.includes(darkLogo),
        hasHeroImg: Boolean(heroImg),
        heroImgSrc: heroImg?.getAttribute("src") || "",
        heroImgAlt: heroImg?.getAttribute("alt") || "",
        heroImgComplete: Boolean(heroImg?.complete && heroImg.naturalWidth > 0),
        heroIntrinsicRatio: intrinsicRatio,
        heroFilter,
        heroRect: heroRect
          ? { width: heroRect.width, height: heroRect.height, bottom: heroRect.bottom }
          : null,
        usesForbiddenLogo: forbiddenLogos.some((name) => assetRefs.some((ref) => ref.includes(name))),
        loadsExperimentalAnimation: assetRefs.some((ref) => ref.includes(experimentalPath)),
        hasLegacyCanopy: Boolean(qs(".umbrella-canopy")),
        hasLegacyPerson: Boolean(qs(".umbrella-person")),
        hasLegacyInlineSvg: Boolean(qs(".umbrella-illustration")),
        markRect: markRect
          ? { left: markRect.left, top: markRect.top, width: markRect.width, height: markRect.height, right: markRect.right, bottom: markRect.bottom, ratio }
          : null,
        headerRect: headerRect
          ? { left: headerRect.left, top: headerRect.top, width: headerRect.width, height: headerRect.height, right: headerRect.right, bottom: headerRect.bottom }
          : null,
        logoCenterInsideHeader: Boolean(centerElement?.closest(".site-header")),
        mainRect: mainRect ? { top: mainRect.top } : null,
        viewportWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        markRatioDelta: Math.abs(ratio - logoRatio),
        heroRatioDelta: Math.abs(intrinsicRatio - logoRatio),
        themeToggleExists: Boolean(qs("[data-theme-toggle]")),
        h1Text: qs("h1")?.textContent.trim() || "",
      };
    },
    { kind, lightLogo: LIGHT_LOGO, darkLogo: DARK_LOGO, forbiddenLogos: FORBIDDEN_LOGOS, experimentalPath: EXPERIMENTAL_PATH, logoRatio: LOGO_RATIO },
  );
}

function assertSharedLogoState(state, expectedTheme, expectedLogo, context) {
  assert(state.theme === expectedTheme, `${context}: expected html theme ${expectedTheme}, got ${state.theme}`);
  assert(state.bodyOpacity > 0.95, `${context}: body is not visible; opacity=${state.bodyOpacity}`);
  assert(state.hasHeaderMark && state.markRect && state.markRect.width > 20 && state.markRect.height > 20, `${context}: header logo mark is not visible/sized`);
  assert(state.markRatioDelta < 0.06, `${context}: header logo ratio distorted; got ${state.markRect?.ratio}`);
  assert(state.scrollWidth <= state.viewportWidth + 1, `${context}: horizontal overflow ${state.scrollWidth} > ${state.viewportWidth}`);
  assert(!state.usesForbiddenLogo, `${context}: forbidden print logo variant is referenced`);
  assert(!state.loadsExperimentalAnimation, `${context}: experimental animation files are loaded`);
  if (expectedLogo === LIGHT_LOGO) assert(state.usesLightLogo && !state.usesDarkLogo, `${context}: expected light-theme black transparent header logo`);
  if (expectedLogo === DARK_LOGO) assert(state.usesDarkLogo && !state.usesLightLogo, `${context}: expected dark-theme white header logo`);
}

function assertHomepageState(state, context) {
  assert(state.hasHeroImg, `${context}: homepage hero logo img missing`);
  assert(state.heroImgAlt === "Under Da Umbrella official logo", `${context}: homepage hero logo accessible name changed`);
  assert(state.heroImgSrc.replace(/^\//, "").endsWith(LIGHT_LOGO.replace(/^\//, "")), `${context}: homepage hero logo is not the approved black transparent SVG: ${state.heroImgSrc}`);
  assert(state.heroImgComplete, `${context}: homepage hero logo did not finish loading`);
  assert(state.heroRatioDelta < 0.03, `${context}: homepage hero logo intrinsic ratio distorted; got ${state.heroIntrinsicRatio}`);
  assert(state.heroRect && state.heroRect.width >= 100, `${context}: homepage hero logo is not prominent enough (${state.heroRect?.width}px)`);
  assert(state.h1Text === "Under Da Umbrella", `${context}: homepage h1 changed: ${state.h1Text}`);
  assert(!state.hasLegacyCanopy && !state.hasLegacyPerson && !state.hasLegacyInlineSvg, `${context}: legacy umbrella/person animation still exists`);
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
    await page.waitForSelector(".site-brand-link .site-brand-mark", { timeout: 10000 });
    if (route.kind === "home") await delay(4200);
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
    await delay(4200);
    const before = await readState(page, "home");
    const beforeClasses = before.bodyClasses.join(" ");
    await page.click("[data-theme-toggle]");
    await page.waitForFunction(
      (darkLogo) => {
        const mark = document.querySelector(".site-brand-link .site-brand-mark");
        return document.documentElement.dataset.theme === "dark" && getComputedStyle(mark).backgroundImage.includes(darkLogo);
      },
      {},
      DARK_LOGO,
    );
    await delay(250);
    const after = await readState(page, "home");
    const afterClasses = after.bodyClasses.join(" ");
    assert(before.usesLightLogo, "homepage-toggle: header logo was not the light variant before toggle");
    assert(after.usesDarkLogo, "homepage-toggle: header logo was not the dark variant after toggle");
    assert(/invert\(1\)/.test(after.heroFilter), "homepage-toggle: hero logo is not inverted in dark mode");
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
        results.push(await verifyRoute(browser, route, "light", viewport, LIGHT_LOGO));
        results.push(await verifyRoute(browser, route, "dark", viewport, DARK_LOGO));
      }
    }

    const toggle = await verifyHomepageToggle(browser);

    const report = {
      baseUrl: BASE_URL,
      checkedRoutes: ROUTES.map((route) => route.path),
      checkedViewports: [desktop, mobile].map(({ width, height }) => `${width}x${height}`),
      checks: {
        everyPageHasHeaderLogoLink: true,
        headerLogoLinksReturnHome: true,
        headerLightUsesBlackTransparentSvg: true,
        headerDarkUsesWhiteOnBlackSvg: true,
        homepageHeroUsesApprovedLogoImg: true,
        homepageDarkHeroInvertsViaCssFilter: true,
        legacyUmbrellaPersonAnimationRemoved: true,
        failedExperimentalAnimationNotLoaded: true,
        printOnlyLogoVariantNeverReferenced: true,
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
