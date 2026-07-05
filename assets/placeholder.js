const PAGE_DATA = {
  evs: {
    label: 'Eye Vision Studioz',
    title: 'EVS',
    joke: "Photographers don't make mistakes...<br />...they just call them artistic choices."
  },
  xls: {
    label: 'XL Studioz',
    title: 'XLS',
    joke: "The microphone wasn't clipping...<br />...it was expressing itself."
  },
  ll3: {
    label: 'LL3 Entertainment',
    title: 'LL3',
    joke: "Every artist says they're the next superstar...<br />...until it's time to show up on time."
  }
};

function setTheme(theme) {
  const nextTheme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = nextTheme;
  document.body.dataset.theme = nextTheme;
  localStorage.setItem('utu-theme', nextTheme);

  const toggle = document.querySelector('[data-theme-toggle]');
  const label = document.querySelector('[data-theme-label]');
  if (toggle) {
    const isDark = nextTheme === 'dark';
    toggle.setAttribute('aria-pressed', String(isDark));
    toggle.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
  }
  if (label) label.textContent = nextTheme === 'dark' ? 'Light' : 'Dark';
}

function initThemeToggle() {
  setTheme(localStorage.getItem('utu-theme') || 'light');
  const toggle = document.querySelector('[data-theme-toggle]');
  if (toggle) {
    toggle.addEventListener('click', () => {
      const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
      setTheme(current === 'dark' ? 'light' : 'dark');
    });
  }
}

function renderPlaceholder() {
  const company = document.body.dataset.company;
  const data = PAGE_DATA[company] || PAGE_DATA.ll3;
  const root = document.querySelector('[data-placeholder-root]');
  if (!root) return;

  document.title = `${data.label} — Under the Umbrella`;

  root.innerHTML = `
    <article class="placeholder-card" aria-labelledby="placeholder-title">
      <p class="placeholder-eyebrow">${data.label} Placeholder</p>
      <h1 id="placeholder-title" class="placeholder-title">${data.title}</h1>
      <p class="placeholder-joke">${data.joke}</p>
      <div class="placeholder-actions">
        <a class="home-link" href="../index.html">Back to Homepage</a>
      </div>
      <p class="prototype-note">Routing works. Full page coming later. Nobody panic, it's a prototype.</p>
    </article>
  `;
}

function bootPlaceholder() {
  initThemeToggle();
  renderPlaceholder();
  document.body.classList.add('is-ready', 'show-welcome', 'show-title', 'show-umbrella', 'show-person', 'show-cards');
}

document.addEventListener('DOMContentLoaded', bootPlaceholder);
