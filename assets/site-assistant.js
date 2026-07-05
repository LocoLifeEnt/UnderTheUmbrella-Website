function createAssistantPanel() {
  if (document.querySelector('[data-assistant-panel]')) return;

  const panel = document.createElement('section');
  panel.className = 'assistant-panel';
  panel.id = 'site-assistant-panel';
  panel.setAttribute('data-assistant-panel', '');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'false');
  panel.setAttribute('aria-labelledby', 'assistant-panel-title');
  panel.hidden = true;

  panel.innerHTML = `
    <div class="assistant-panel-shell">
      <div class="assistant-panel-header">
        <div>
          <p class="assistant-panel-kicker">Under the Umbrella AI</p>
          <h2 id="assistant-panel-title">Creative concierge</h2>
        </div>
        <button class="assistant-panel-close" type="button" data-assistant-close aria-label="Close assistant">×</button>
      </div>
      <div class="assistant-message assistant-message-bot">
        I can help you choose between EVS, XLS, and LL3. What are you trying to create?
      </div>
      <div class="assistant-quick-actions" aria-label="Sample assistant prompts">
        <button type="button" data-assistant-sample="photo">I need photos or video</button>
        <button type="button" data-assistant-sample="music">I need studio time</button>
        <button type="button" data-assistant-sample="brand">I need brand help</button>
      </div>
      <form class="assistant-form" data-assistant-form>
        <label class="sr-only" for="assistant-input">Ask Under the Umbrella</label>
        <input id="assistant-input" data-assistant-input type="text" autocomplete="off" placeholder="Ask Under the Umbrella..." />
        <button type="submit">Send</button>
      </form>
    </div>
  `;

  document.body.appendChild(panel);
}

function initSiteAssistant() {
  createAssistantPanel();

  const panel = document.querySelector('[data-assistant-panel]');
  const opener = document.querySelector('[data-assistant-open]');
  const input = document.querySelector('[data-assistant-input]');
  const form = document.querySelector('[data-assistant-form]');
  if (!panel || !opener) return;

  let restoreFocusTo = null;

  function openAssistant() {
    restoreFocusTo = document.activeElement instanceof HTMLElement ? document.activeElement : opener;
    panel.hidden = false;
    opener.setAttribute('aria-expanded', 'true');
    window.requestAnimationFrame(() => panel.classList.add('is-open'));
    window.setTimeout(() => input?.focus(), 170);
  }

  function closeAssistant() {
    panel.classList.remove('is-open');
    opener.setAttribute('aria-expanded', 'false');
    window.setTimeout(() => {
      panel.hidden = true;
      restoreFocusTo?.focus();
    }, 220);
  }

  function addUserMessage(text) {
    const message = document.createElement('div');
    message.className = 'assistant-message assistant-message-user';
    message.textContent = text;
    const quickActions = panel.querySelector('.assistant-quick-actions');
    quickActions?.before(message);
  }

  function addBotMessage(text) {
    const message = document.createElement('div');
    message.className = 'assistant-message assistant-message-bot';
    message.textContent = text;
    const quickActions = panel.querySelector('.assistant-quick-actions');
    quickActions?.before(message);
  }

  opener.addEventListener('click', openAssistant);

  panel.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target.matches('[data-assistant-close]')) {
      closeAssistant();
      return;
    }

    const sample = target.closest('[data-assistant-sample]');
    if (sample) {
      const topic = sample.getAttribute('data-assistant-sample');
      const copy = {
        photo: 'EVS is the photography, videography, and creative media path.',
        music: 'XLS is the recording, mixing, mastering, and production path.',
        brand: 'LL3 is the artist development, entertainment, and promotion path.'
      };
      addUserMessage(sample.textContent.trim());
      addBotMessage(copy[topic] || 'Tell me what you want to create and I will point you in the right direction.');
    }
  });

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = input?.value.trim();
    if (!value) return;
    addUserMessage(value);
    addBotMessage('Prototype mode: I would route this to the right company next. For now, choose EVS for visuals, XLS for sound, or LL3 for brand and artist development.');
    input.value = '';
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) {
      closeAssistant();
    }
  });

  window.UmbrellaAssistant = Object.freeze({ open: openAssistant, close: closeAssistant });
}

document.addEventListener('DOMContentLoaded', initSiteAssistant);
