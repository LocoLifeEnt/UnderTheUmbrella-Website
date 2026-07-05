const DESTINATIONS = [
  {
    key: "evs",
    href: "pages/evs.html",
    headline: "Want to capture the moment?",
    title: "EVS",
    subtitle: ["Photography", "Videography", "Creative Media"],
  },
  {
    key: "xls",
    href: "pages/xls.html",
    headline: "Need a place to create your sound?",
    title: "XLS",
    subtitle: ["Recording", "Mixing", "Mastering", "Music Production"],
  },
  {
    key: "ll3",
    href: "pages/ll3.html",
    headline: "Ready to build your brand?",
    title: "LL3",
    subtitle: ["Entertainment", "Artist Development", "Promotion"],
  },
];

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
          ].map(createLeaf),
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
          ].map(createLeaf),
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
          ].map(createLeaf),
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
          ].map(createLeaf),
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
          ].map(createLeaf),
        },
        {
          label: "Business",
          children: [
            "Commercials",
            "Brand Videos",
            "Product Videos",
            "Testimonials",
            "Social Reels",
          ].map(createLeaf),
        },
        {
          label: "Events",
          children: [
            "Weddings",
            "Birthdays",
            "Live Performances",
            "Sports",
            "Graduations",
          ].map(createLeaf),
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
          ].map(createLeaf),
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
          ].map(createLeaf),
        },
        {
          label: "Covers",
          children: [
            "Album Covers",
            "Book Covers",
            "YouTube Thumbnails",
            "Social Media Graphics",
            "Website Graphics",
          ].map(createLeaf),
        },
        {
          label: "Photo Edit",
          children: [
            "Background Removal",
            "Object Removal",
            "Color Correction",
            "Retouching",
          ].map(createLeaf),
        },
        {
          label: "Artwork",
          children: [
            "Composites",
            "Manipulation",
            "Digital Art",
            "Promo Graphics",
          ].map(createLeaf),
        },
      ],
    },
  ],
};

const OFFER_DELAY_MS = 12000;
let evsPath = null;

function createLeaf(label) {
  return { label, children: [] };
}

function createDestinationCard(destination, index) {
  const card = document.createElement("a");
  card.className = "destination-card";
  card.href = destination.href;
  card.setAttribute("data-destination", destination.key);
  card.style.setProperty("--card-delay", `${index * 120}ms`);
  card.setAttribute(
    "aria-label",
    `${destination.title}: ${destination.headline}`,
  );

  const subtitle = destination.subtitle
    .map((line) => `<span>${line}</span>`)
    .join("");

  card.innerHTML = `
    <span class="card-texture" aria-hidden="true"></span>
    <div>
      <div class="destination-headline">${destination.headline}</div>
      <div class="destination-title">${destination.title}</div>
    </div>
    <div class="destination-subtitle">${subtitle}</div>
    <span class="card-arrow" aria-hidden="true">↗</span>
  `;

  return card;
}

function getCurrentEVSNode() {
  if (!evsPath) return EVS_TREE;

  return evsPath.reduce((node, index) => node.children[index], EVS_TREE);
}

function getLabelSize(label) {
  const compactLength = label.replace(/\s+/g, "").length;
  if (compactLength <= 6) return "xl";
  if (compactLength <= 9) return "lg";
  if (compactLength <= 12) return "md";
  if (compactLength <= 16) return "sm";
  return "xs";
}

function getPathColumns(childCount) {
  if (childCount <= 3) return 3;
  if (childCount === 4) return 4;
  return 3;
}

function createEVSButton(node, index) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "destination-card evs-path-button";
  button.setAttribute("data-destination", "evs");
  button.setAttribute("data-path-choice", "");
  button.setAttribute("data-node-index", String(index));
  button.setAttribute("data-label-size", getLabelSize(node.label));
  button.setAttribute("aria-label", node.label);
  button.style.setProperty("--card-delay", `${index * 90}ms`);

  const texture = document.createElement("span");
  texture.className = "card-texture";
  texture.setAttribute("aria-hidden", "true");

  const title = document.createElement("div");
  title.className = "destination-title";
  title.textContent = node.label;

  button.append(texture, title);
  return button;
}

function createEVSNav() {
  const nav = document.createElement("div");
  nav.className = "evs-path-nav";
  nav.setAttribute("aria-label", "EVS navigation controls");

  const back = document.createElement("button");
  back.type = "button";
  back.className = "evs-nav-button";
  back.setAttribute("data-path-back", "");
  back.textContent = "Back";

  const home = document.createElement("button");
  home.type = "button";
  home.className = "evs-nav-button";
  home.setAttribute("data-path-home", "");
  home.textContent = "Home";

  nav.append(back, home);
  return nav;
}

function renderDestinations() {
  const grid = document.querySelector("[data-destination-grid]");
  if (!grid) return;

  document.title = "Under the Umbrella";
  evsPath = null;
  document.body.classList.remove("evs-path-mode");
  grid.classList.remove("destination-grid--path");
  grid.removeAttribute("data-path-depth");
  grid.removeAttribute("data-path-count");
  grid.style.removeProperty("--path-columns");
  grid.setAttribute("aria-label", "Choose the company you are looking for");

  const fragment = document.createDocumentFragment();
  DESTINATIONS.forEach((destination, index) => {
    fragment.appendChild(createDestinationCard(destination, index));
  });

  grid.replaceChildren(fragment);
}

function renderEVSPath(nextPath = []) {
  const grid = document.querySelector("[data-destination-grid]");
  if (!grid) return;

  closeVisibleOffer();
  evsPath = nextPath;
  const node = getCurrentEVSNode();
  document.title =
    node.label === "EVS" ? "EVS — Under the Umbrella" : `${node.label} — EVS`;
  document.body.classList.add("evs-path-mode");
  grid.classList.add("destination-grid--path");
  grid.setAttribute("data-path-depth", String(nextPath.length));
  grid.setAttribute("data-path-count", String(node.children.length));
  grid.style.setProperty(
    "--path-columns",
    String(getPathColumns(node.children.length)),
  );
  grid.setAttribute("aria-label", `${node.label} navigation choices`);

  const fragment = document.createDocumentFragment();
  node.children.forEach((child, index) => {
    fragment.appendChild(createEVSButton(child, index));
  });
  fragment.appendChild(createEVSNav());

  grid.replaceChildren(fragment);
}

function goBackEVSPath() {
  if (!evsPath || evsPath.length === 0) {
    renderDestinations();
    return;
  }

  renderEVSPath(evsPath.slice(0, -1));
}

function initEVSPathNavigation() {
  const grid = document.querySelector("[data-destination-grid]");
  if (!grid) return;

  grid.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target.closest("[data-path-home]")) {
      renderDestinations();
      return;
    }

    if (target.closest("[data-path-back]")) {
      goBackEVSPath();
      return;
    }

    const pathChoice = target.closest("[data-path-choice]");
    if (pathChoice instanceof HTMLElement) {
      const index = Number(pathChoice.dataset.nodeIndex);
      if (!Number.isNaN(index)) renderEVSPath([...(evsPath || []), index]);
      return;
    }

    const evsCard = target.closest('[data-destination="evs"]');
    if (evsCard && evsCard instanceof HTMLAnchorElement) {
      event.preventDefault();
      renderEVSPath([]);
    }
  });
}

function setTheme(theme) {
  const nextTheme = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = nextTheme;
  document.body.dataset.theme = nextTheme;
  localStorage.setItem("utu-theme", nextTheme);

  const toggle = document.querySelector("[data-theme-toggle]");
  const label = document.querySelector("[data-theme-label]");

  if (toggle) {
    const isDark = nextTheme === "dark";
    toggle.setAttribute("aria-pressed", String(isDark));
    toggle.setAttribute(
      "aria-label",
      isDark ? "Switch to light mode" : "Switch to dark mode",
    );
  }

  if (label) {
    label.textContent = nextTheme === "dark" ? "Light" : "Dark";
  }
}

function initThemeToggle() {
  const savedTheme = localStorage.getItem("utu-theme");
  setTheme(savedTheme || "light");

  const toggle = document.querySelector("[data-theme-toggle]");
  if (!toggle) return;

  toggle.addEventListener("click", () => {
    const current =
      document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    setTheme(current === "dark" ? "light" : "dark");
  });
}

function runIntro() {
  const reducedMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  document.body.classList.add("is-ready");

  if (reducedMotion) {
    document.body.classList.add(
      "show-welcome",
      "show-title",
      "show-umbrella",
      "show-person",
      "show-cards",
    );
    return;
  }

  window.setTimeout(() => document.body.classList.add("show-welcome"), 450);
  window.setTimeout(() => document.body.classList.add("show-title"), 1400);
  window.setTimeout(() => document.body.classList.add("show-umbrella"), 2050);
  window.setTimeout(() => document.body.classList.add("show-person"), 2800);
  window.setTimeout(() => document.body.classList.add("show-cards"), 3550);
}

function offerInitialMarkup() {
  return `
    <div class="offer-kicker" id="offer-title">🎉 Special Visitor Offer</div>
    <h2>Click below to reveal your exclusive discount.</h2>
    <p>A private little reward for wandering into the creative lobby instead of doom-scrolling like a civilized raccoon.</p>
    <div class="offer-actions">
      <button class="offer-button primary" type="button" data-claim-discount>Claim Discount</button>
      <button class="offer-button secondary" type="button" data-close-offer>Maybe Later</button>
    </div>
  `;
}

function offerGotchaMarkup() {
  return `
    <div class="offer-kicker" id="offer-title">😂 Gotcha!</div>
    <h2>Fool, you're not getting no damn discount. 😆</h2>
    <p>Prototype confirmed: promotional popup works, punchline delivered, capitalism briefly defeated.</p>
    <div class="offer-actions">
      <button class="offer-button primary" type="button" data-close-offer>Back to Homepage</button>
    </div>
  `;
}

function closeVisibleOffer() {
  const modal = document.querySelector("[data-offer-modal]");
  const content = document.querySelector("[data-offer-content]");
  if (!modal) return;

  modal.classList.remove("is-visible");
  modal.hidden = true;
  if (content) content.innerHTML = "";
}

function initOfferPopup() {
  const modal = document.querySelector("[data-offer-modal]");
  const content = document.querySelector("[data-offer-content]");
  if (!modal || !content) return;

  let hasOpened = false;
  let restoreFocusTo = null;

  function renderInitial() {
    content.innerHTML = offerInitialMarkup();
  }

  function showOffer() {
    if (hasOpened || document.body.classList.contains("evs-path-mode")) return;
    hasOpened = true;
    restoreFocusTo =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    renderInitial();
    modal.hidden = false;
    window.requestAnimationFrame(() => modal.classList.add("is-visible"));
    window.setTimeout(() => {
      const primary = modal.querySelector("[data-claim-discount]");
      if (primary) primary.focus();
    }, 180);
  }

  function closeOffer() {
    modal.classList.remove("is-visible");
    window.setTimeout(() => {
      modal.hidden = true;
      content.innerHTML = "";
      if (restoreFocusTo) restoreFocusTo.focus();
    }, 260);
  }

  modal.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target.matches("[data-claim-discount]")) {
      content.innerHTML = offerGotchaMarkup();
      const backButton = modal.querySelector("[data-close-offer]");
      if (backButton) backButton.focus();
      return;
    }

    if (target.matches("[data-close-offer]")) {
      closeOffer();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !modal.hidden) {
      closeOffer();
    }
  });

  window.setTimeout(showOffer, OFFER_DELAY_MS);

  window.UmbrellaPrototype = Object.freeze({
    showOffer,
    closeOffer,
    openEVSPath: () => renderEVSPath([]),
    home: renderDestinations,
    destinations: DESTINATIONS.map((destination) => ({ ...destination })),
  });
}

function bootHomepage() {
  renderDestinations();
  initEVSPathNavigation();
  initThemeToggle();
  runIntro();
  initOfferPopup();
}

document.addEventListener("DOMContentLoaded", bootHomepage);
