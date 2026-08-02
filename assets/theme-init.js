(() => {
  try {
    const savedTheme = localStorage.getItem("utu-theme");
    document.documentElement.dataset.theme = savedTheme === "dark" ? "dark" : "light";
  } catch (_) {
    document.documentElement.dataset.theme = "light";
  }

  function installPrimaryNavigation() {
    if (!document.body || document.querySelector("[data-primary-nav]")) return;

    const onPage = window.location.pathname.includes("/pages/");
    const root = onPage ? "../" : "";
    const links = [
      ["Book Now", `${root}index.html?book=evs`, "book"],
      ["Dashboard", `${root}pages/portal.html`, "portal.html"],
      ["Store", `${root}pages/store.html`, "store.html"],
      ["Membership", `${root}pages/membership.html`, "membership.html"],
      ["Log In / Account", `${root}pages/auth.html`, "auth.html"],
    ];
    const pathName = window.location.pathname.split("/").pop() || "index.html";
    const nav = document.createElement("nav");
    nav.className = "primary-nav";
    nav.dataset.primaryNav = "";
    nav.setAttribute("aria-label", "Primary navigation");
    nav.innerHTML = links.map(([label, href, key]) => {
      const current = key === "book"
        ? pathName === "index.html" && new URLSearchParams(window.location.search).get("book") === "evs"
        : pathName === key;
      return `<a class="primary-nav-link" href="${href}"${current ? ' aria-current="page"' : ""}>${label}</a>`;
    }).join("");

    const header = document.querySelector(".site-header");
    if (header) header.insertAdjacentElement("afterend", nav);
    else document.body.prepend(nav);
    document.body.classList.add("has-primary-nav");
  }

  function bindThemeToggle() {
    const toggle = document.querySelector("[data-theme-toggle]");
    const label = document.querySelector("[data-theme-label]");
    const applyTheme = (theme) => {
      const next = theme === "dark" ? "dark" : "light";
      document.documentElement.dataset.theme = next;
      document.body.dataset.theme = next;
      try { localStorage.setItem("utu-theme", next); } catch (_) {}
      if (toggle) {
        const isDark = next === "dark";
        toggle.setAttribute("aria-pressed", String(isDark));
        toggle.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
      }
      if (label) label.textContent = next === "dark" ? "Light" : "Dark";
    };
    applyTheme(document.documentElement.dataset.theme);
    if (toggle && !toggle.dataset.themeBound) {
      toggle.dataset.themeBound = "true";
      toggle.addEventListener("click", () => {
        applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
      });
    }
  }

  function initializeShell() {
    installPrimaryNavigation();
    bindThemeToggle();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeShell, { once: true });
  } else {
    initializeShell();
  }
})();
