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
      ["Book Now", `${root}pages/evs.html`, "evs.html"],
      ["EVS FAQ", `${root}pages/evs-faq.html`, "evs-faq.html"],
      ["Dashboard", `${root}pages/portal.html`, "portal.html"],
      ["Store", `${root}pages/store.html`, "store.html"],
      ["Membership", `${root}pages/membership.html`, "membership.html"],
      ["Log In / Account", `${root}pages/auth.html`, "auth.html"],
    ];
    const pathName = window.location.pathname.split("/").pop() || "index.html";
    const linkMarkup = (className) => links.map(([label, href, key]) => {
      const current = pathName === key;
      return `<a class="${className}" href="${href}"${current ? ' aria-current="page"' : ""}>${label}</a>`;
    }).join("");
    const nav = document.createElement("nav");
    nav.className = "primary-nav";
    nav.dataset.primaryNav = "";
    nav.setAttribute("aria-label", "Primary navigation");
    nav.innerHTML = linkMarkup("primary-nav-link");

    const header = document.querySelector(".site-header");
    if (header) header.insertAdjacentElement("afterend", nav);
    else document.body.prepend(nav);

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "nav-drawer-toggle";
    toggle.dataset.navDrawerToggle = "";
    toggle.setAttribute("aria-controls", "site-nav-drawer");
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-label", "Open navigation menu");
    toggle.innerHTML = '<span aria-hidden="true"></span><span aria-hidden="true"></span><span class="nav-drawer-toggle-label">Menu</span>';
    if (header) header.append(toggle);

    const backdrop = document.createElement("button");
    backdrop.type = "button";
    backdrop.className = "nav-drawer-backdrop";
    backdrop.dataset.navDrawerClose = "";
    backdrop.setAttribute("aria-label", "Close navigation menu");
    backdrop.hidden = true;

    const drawer = document.createElement("aside");
    drawer.id = "site-nav-drawer";
    drawer.className = "nav-drawer";
    drawer.dataset.navDrawer = "";
    drawer.setAttribute("aria-label", "Site navigation drawer");
    drawer.hidden = true;
    drawer.innerHTML = `
      <div class="nav-drawer-heading">
        <a class="nav-drawer-brand" href="${root}index.html" aria-label="Under Da Umbrella — Home">
          <span class="brand-logo-mark" aria-hidden="true"></span>
          <strong>Under Da Umbrella</strong>
        </a>
        <button class="nav-drawer-close" type="button" data-nav-drawer-close aria-label="Close navigation menu">×</button>
      </div>
      <nav class="nav-drawer-links" aria-label="Mobile primary navigation">${linkMarkup("nav-drawer-link")}</nav>`;
    document.body.append(backdrop, drawer);

    const setDrawerOpen = (open) => {
      drawer.hidden = !open;
      backdrop.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? "Close navigation menu" : "Open navigation menu");
      document.body.classList.toggle("nav-drawer-open", open);
      if (open) drawer.querySelector("[data-nav-drawer-close]")?.focus();
      else toggle.focus();
    };
    toggle.addEventListener("click", () => setDrawerOpen(toggle.getAttribute("aria-expanded") !== "true"));
    backdrop.addEventListener("click", () => setDrawerOpen(false));
    drawer.addEventListener("click", (event) => {
      if (event.target.closest("[data-nav-drawer-close], a")) setDrawerOpen(false);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && toggle.getAttribute("aria-expanded") === "true") setDrawerOpen(false);
    });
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
