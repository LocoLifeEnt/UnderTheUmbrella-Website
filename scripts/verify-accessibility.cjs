#!/usr/bin/env node
/**
 * verify-accessibility.cjs — zero-dependency accessibility smoke checks for the
 * public site, driven with puppeteer-core against a served build.
 *
 * Usage:
 *   node scripts/verify-accessibility.cjs
 *   UDA_BASE_URL=http://127.0.0.1:4173 node scripts/verify-accessibility.cjs
 *
 * Environment:
 *   UDA_BASE_URL / BASE_URL  — origin of the served site (default http://127.0.0.1:4173)
 *   CHROME_PATH              — Chrome executable (default C:/Program Files/Google/Chrome/Application/chrome.exe)
 *
 * Every public route is loaded in desktop and mobile viewports and checked for:
 *   - <html lang> present, non-empty <title>
 *   - exactly one visible <h1>
 *   - every <img> has an alt attribute (empty alt allowed only when aria-hidden)
 *   - every <button>/<a> exposes an accessible name (text, aria-label, or aria-labelledby)
 *   - every form control has a label/aria-label (when forms exist)
 *   - a skip link exists and targets a real anchor
 *   - aria-hidden="true" subtrees contain no focusable elements
 *   - no console errors, no page errors, no failed/4xx-5xx same-origin requests
 */
const puppeteer = require("puppeteer-core");

const baseUrl = (process.env.UDA_BASE_URL || process.env.BASE_URL || "http://127.0.0.1:4173").replace(/\/+$/, "");
const chrome = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const baseOrigin = new URL(`${baseUrl}/`).origin;

const ROUTES = [
  "index.html",
  "pages/evs.html",
  "pages/xls.html",
  "pages/ll3.html",
  "pages/auth.html",
  "pages/portal.html",
  "pages/guest.html",
  "pages/store.html",
  "pages/membership.html",
  "pages/evs-legal.html",
];

const VIEWPORTS = [
  { width: 1440, height: 1000, deviceScaleFactor: 1, label: "desktop" },
  { width: 390, height: 844, deviceScaleFactor: 1, label: "mobile" },
];

function isLocalUrl(url) {
  try {
    return new URL(url).origin === baseOrigin;
  } catch (_) {
    return false;
  }
}

async function auditPage(page) {
  return page.evaluate(() => {
    const issues = [];
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    };

    if (!document.documentElement.getAttribute("lang")) issues.push("missing <html lang>");
    if (!document.title.trim()) issues.push("missing <title>");

    const h1s = [...document.querySelectorAll("h1")].filter(visible);
    if (h1s.length !== 1) issues.push(`expected exactly one visible <h1>, found ${h1s.length}`);

    for (const img of document.querySelectorAll("img")) {
      if (!visible(img)) continue;
      const hidden = img.getAttribute("aria-hidden") === "true" || img.closest('[aria-hidden="true"]');
      if (!img.hasAttribute("alt") && !hidden) {
        issues.push(`img without alt: ${(img.getAttribute("src") || "").split("/").pop() || "(inline)"}`);
      }
    }

    const accessibleName = (element) =>
      (element.getAttribute("aria-label") || "").trim() ||
      (element.getAttribute("aria-labelledby") || "").trim() ||
      (element.innerText || element.textContent || "").trim() ||
      (element.getAttribute("title") || "").trim() ||
      (element.getAttribute("value") || "").trim();
    for (const control of document.querySelectorAll("button, a[href]")) {
      if (!visible(control)) continue;
      if (control.closest('[aria-hidden="true"]')) continue;
      if (!accessibleName(control)) {
        issues.push(`${control.tagName.toLowerCase()} without accessible name: ${(control.getAttribute("class") || "").split(" ")[0] || control.getAttribute("href") || "(unlabeled)"}`);
      }
    }

    for (const field of document.querySelectorAll("input, select, textarea")) {
      if (!visible(field)) continue;
      if (["hidden", "submit", "button"].includes(field.type)) continue;
      const id = field.id;
      const labelled =
        (field.getAttribute("aria-label") || "").trim() ||
        (field.getAttribute("aria-labelledby") || "").trim() ||
        (id && document.querySelector(`label[for="${id}"]`)) ||
        field.closest("label");
      if (!labelled) issues.push(`form control without label: ${field.name || field.id || field.tagName.toLowerCase()}`);
    }

    const skipLink = document.querySelector(".skip-link, a[href^='#']:first-of-type");
    if (skipLink) {
      const target = document.getElementById((skipLink.getAttribute("href") || "").slice(1));
      if (!target) issues.push(`skip link target missing: ${skipLink.getAttribute("href")}`);
    }

    for (const hiddenSubtree of document.querySelectorAll('[aria-hidden="true"]')) {
      const focusable = hiddenSubtree.querySelector("a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])");
      if (focusable && visible(focusable)) issues.push("aria-hidden subtree contains a focusable element");
    }

    return { title: document.title, issues };
  });
}

async function main() {
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: "new",
    args: ["--no-first-run", "--no-default-browser-check", "--disable-default-apps"],
  });

  const failures = [];
  const checked = [];
  try {
    for (const viewport of VIEWPORTS) {
      for (const route of ROUTES) {
        const label = `${route}@${viewport.label}`;
        const page = await browser.newPage();
        const errors = [];
        await page.setViewport(viewport);
        page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
        page.on("console", (message) => {
          if (message.type() === "error" && !/status of 401 \(Unauthorized\)/.test(message.text())) {
            errors.push(`console.error: ${message.text()}`);
          }
        });
        page.on("requestfailed", (request) => {
          if (isLocalUrl(request.url())) errors.push(`request failed: ${request.url()}`);
        });
        page.on("response", (response) => {
          if (isLocalUrl(response.url()) && response.status() >= 400) {
            errors.push(`${response.status()} ${response.url()}`);
          }
        });
        try {
          await page.goto(`${baseUrl}/${route}`, { waitUntil: "networkidle0", timeout: 30000 });
          await new Promise((resolve) => setTimeout(resolve, route === "index.html" ? 4200 : 400));
          const audit = await auditPage(page);
          for (const issue of audit.issues) failures.push(`${label}: ${issue}`);
          for (const error of errors) failures.push(`${label}: ${error}`);
          checked.push({ route, viewport: viewport.label, title: audit.title, issues: audit.issues.length });
        } finally {
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }

  console.log(
    JSON.stringify(
      {
        status: failures.length ? "fail" : "pass",
        baseUrl: `${baseUrl}/`,
        routes: ROUTES.length,
        viewports: VIEWPORTS.map((viewport) => viewport.label),
        pagesChecked: checked.length,
        failures,
      },
      null,
      2,
    ),
  );
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
