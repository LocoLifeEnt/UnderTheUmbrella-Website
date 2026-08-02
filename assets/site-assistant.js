(() => {
  const knowledge = window.UtuAssistantKnowledge || {
    contacts: {
      booking: "booking@underdaumbrella.com",
      evs: "evs@underdaumbrella.com",
      support: "support@underdaumbrella.com",
    },
    pricing: {
      disclaimer: "Public EVS pricing is unavailable until owner approval.",
      screenNotice: "Public pricing and online payment are unavailable.",
      retainer: "No public retainer or payment amount is offered yet. Contact EVS for a quote.",
    },
    suggestions: [],
  };

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function createAssistantPanel() {
    if (document.querySelector("[data-assistant-panel]")) return;

    const panel = document.createElement("section");
    panel.className = "assistant-panel";
    panel.id = "site-assistant-panel";
    panel.setAttribute("data-assistant-panel", "");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "false");
    panel.setAttribute("aria-labelledby", "assistant-panel-title");
    panel.hidden = true;

    const suggestions = knowledge.suggestions?.length
      ? knowledge.suggestions
      : [
          { label: "I need photos or video", prompt: "I need photos or video", action: "open-evs" },
          { label: "I need studio time", prompt: "I need studio time" },
          { label: "I need brand help", prompt: "I need brand help" },
        ];

    panel.innerHTML = `
      <div class="assistant-panel-shell">
        <div class="assistant-panel-header">
          <div>
            <p class="assistant-panel-kicker">Under Da Umbrella Assistant</p>
            <h2 id="assistant-panel-title">Creative concierge</h2>
          </div>
          <button class="assistant-panel-close" type="button" data-assistant-close aria-label="Close assistant">×</button>
        </div>
        <div class="assistant-thread" data-assistant-messages>
          <div class="assistant-message assistant-message-bot">
            I can help with EVS services, account access, membership benefits, draft Terms, booking requests, and the right contact. What do you need?
          </div>
        </div>
        <div class="assistant-quick-actions" aria-label="Suggested assistant prompts">
          ${suggestions
            .map(
              (suggestion) => `
                <button type="button" data-assistant-sample="${escapeHtml(suggestion.prompt)}" ${suggestion.action ? `data-assistant-action-after="${escapeHtml(suggestion.action)}"` : ""}>${escapeHtml(suggestion.label)}</button>
              `,
            )
            .join("")}
        </div>
        <form class="assistant-form" data-assistant-form>
          <label class="sr-only" for="assistant-input">Ask Under Da Umbrella</label>
          <input id="assistant-input" data-assistant-input type="text" autocomplete="off" placeholder="Ask Under Da Umbrella..." />
          <button type="submit">Send</button>
        </form>
      </div>
    `;

    document.body.appendChild(panel);
  }

  function normalize(text) {
    return String(text || "").toLowerCase();
  }

  function includesAny(text, words) {
    return words.some((word) => text.includes(word));
  }

  function answerQuestion(rawQuestion) {
    const question = normalize(rawQuestion);
    const contacts = knowledge.contacts || {};
    const pricing = knowledge.pricing || {};
    const booking = knowledge.booking || {};
    const brand = knowledge.brand || {};
    const verifiedSupportAddress = contacts.admin || "admin@underdaumbrella.com";

    if (includesAny(question, ["price", "pricing", "cost", "quote", "total", "how much", "rate", "rates"])) {
      return {
        text: pricing.disclaimer || "Public EVS pricing is unavailable until owner approval.",
      };
    }

    if (includesAny(question, ["deposit", "retainer", "balance", "pay now", "payment"])) {
      return {
        text: pricing.retainer || "This prototype previews a 50% retainer and remaining balance. No real payment is processed.",
      };
    }

    if (includesAny(question, ["green", "yellow", "red", "availability", "calendar", "available", "unavailable", "approval"])) {
      return {
        text: `${booking.availability?.green || "Green means Available."} ${booking.availability?.yellow || "Yellow means Needs approval."} ${booking.availability?.red || "Red means Unavailable."} Customers never see private Google Calendar event titles, labels, names, notes, or internal reasons.`,
      };
    }

    if (includesAny(question, ["7 business", "seven business", "early booking", "same day", "notice", "rush"])) {
      return { text: `${booking.notice || "Normal minimum notice is 7 business days. Early and same-day requests require approval and may include a fee."}` };
    }

    if (includesAny(question, ["hold", "checkout hold", "15", "20 minutes", "reserve slot"])) {
      return { text: booking.holds || "Checkout holds are local prototype records for 15 minutes plus a 5-minute grace period. No Google Calendar event is created." };
    }

    if (includesAny(question, ["account", "guest", "login", "sign up", "portal", "temporary link", "verified"])) {
      return { text: `${knowledge.portal?.accountVsGuest || "You can book with an account or as a guest."} ${knowledge.portal?.customerPortal || "The portal keeps EVS projects, payments, proofs, downloads, prints, discounts, and messages organized."}`, actions: [{ label: "Open account page", href: "pages/auth.html" }] };
    }

    if (includesAny(question, ["proof", "proofs", "final payment", "unlock", "selection", "included photo", "extra photo"])) {
      return { text: knowledge.proofs || "Final payment unlocks the proof gallery; included photos are not charged again, and extra selections can be purchased." };
    }

    if (includesAny(question, ["print", "prints", "bundle", "canvas", "production", "shipping", "pickup"])) {
      return { text: knowledge.prints || "Prints are separate from the session retainer and bundles apply automatically when eligible." };
    }

    if (includesAny(question, ["discount", "membership", "20%", "claim", "redeem", "recurring", "free account"])) {
      return { text: knowledge.discounts || "Discounts are configurable; claimed is not redeemed until checkout completes. Membership charges are mock/test only here." };
    }

    if (includesAny(question, ["download", "conversion", "instagram", "tiktok", "youtube", "social", "website", "profile", "crop", "format"])) {
      return { text: knowledge.downloads || "Download presets create simple customer-facing versions like Instagram Story, TikTok Vertical, YouTube Thumbnail, and Full Quality." };
    }

    if (includesAny(question, ["rgb", "cmyk", "icc", "upscale", "billboard", "large format", "master", "file quality"])) {
      return { text: knowledge.fileQuality || "EVS preserves a protected RGB master; CMYK/pro print and large format require printer specs or manual review." };
    }

    if (includesAny(question, ["term", "agreement", "contract", "download"])) {
      return {
        text: booking.terms || "The current EVS Terms document is a working draft and is not approved or effective for public payment.",
        actions: [{ label: "Open draft Terms", action: "open-terms" }],
      };
    }

    if (includesAny(question, ["email", "contact", "support", "department", "who do i email", "booking help", "evs help"])) {
      return {
        text: `Booking, EVS, and account support questions go to ${verifiedSupportAddress}.`,
      };
    }

    if (includesAny(question, ["back", "restart", "home", "go back", "start over", "reset"])) {
      return {
        text: booking.navigation || "Use Back to move one EVS step backward without wiping earlier choices. Use Home to reset the prototype.",
        actions: [{ label: "Open EVS path", action: "open-evs" }],
      };
    }

    if (includesAny(question, ["book", "booking", "schedule", "appointment", "reserve", "hold", "how do i start", "how does this work", "process"])) {
      return {
        text: booking.process || "Choose EVS and follow the service path, then use the contact link to request scheduling help while public pricing and payment remain unavailable.",
        actions: [{ label: "Start EVS builder", action: "open-evs" }],
      };
    }

    if (includesAny(question, ["photo", "photos", "photography", "portrait", "headshot", "video", "videography", "camera", "visual", "evs", "eye vision"])) {
      return {
        text: `${brand.evs || "EVS / Eye Vision Studioz handles photography, videography, and visual creative media."} Use the EVS path to build a prototype service package and preview availability.`,
        actions: [
          { label: "Open EVS", action: "open-evs" },
          { label: "Highlight EVS", action: "highlight-evs" },
        ],
      };
    }

    if (includesAny(question, ["music", "studio", "record", "recording", "mix", "master", "xls", "xl studioz", "song", "audio"])) {
      return {
        text: brand.xls || "XLS / XL Studioz is the path for recording, mixing, mastering, and music production.",
        actions: [{ label: "Go to XLS placeholder", href: "pages/xls.html" }],
      };
    }

    if (includesAny(question, ["ll3", "loco", "artist", "promotion", "brand", "development", "entertainment", "umbrella difference", "difference"])) {
      return {
        text: `${brand.evs || "EVS handles visual media."} ${brand.xls || "XLS handles sound and studio work."} ${brand.ll3 || "LL3 handles entertainment, artist development, promotion, and brand support."}`,
        actions: [{ label: "Highlight EVS", action: "highlight-evs" }],
      };
    }

    if (includesAny(question, ["raw", "edit", "edits", "travel", "location", "people", "addons", "add-ons", "custom"])) {
      return {
        text: "The EVS prototype supports service category, photography type, session type, duration, people count, location type, photo quantity, edit quantity, advanced editing, RAW option, travel, add-ons, and custom requests. Those are calculator inputs only until final pricing is approved.",
        actions: [{ label: "Open EVS builder", action: "open-evs" }],
      };
    }

    return {
      text: `I can help route you. Choose EVS for visuals, XLS for sound/studio work, or LL3 for artist development and promotion. For booking and support: ${verifiedSupportAddress}.`,
      actions: [{ label: "Open EVS", action: "open-evs" }],
    };
  }

  function initSiteAssistant() {
    createAssistantPanel();

    const panel = document.querySelector("[data-assistant-panel]");
    const input = document.querySelector("[data-assistant-input]");
    const form = document.querySelector("[data-assistant-form]");
    const messages = document.querySelector("[data-assistant-messages]");
    if (!panel || !messages) return;

    let restoreFocusTo = null;

    function openAssistant(opener) {
      restoreFocusTo = document.activeElement instanceof HTMLElement ? document.activeElement : opener || null;
      panel.hidden = false;
      document.querySelectorAll("[data-assistant-open]").forEach((button) => button.setAttribute("aria-expanded", "true"));
      window.requestAnimationFrame(() => panel.classList.add("is-open"));
      window.setTimeout(() => input?.focus(), 170);
    }

    function closeAssistant() {
      panel.classList.remove("is-open");
      document.querySelectorAll("[data-assistant-open]").forEach((button) => button.setAttribute("aria-expanded", "false"));
      window.setTimeout(() => {
        panel.hidden = true;
        restoreFocusTo?.focus();
      }, 220);
    }

    function addUserMessage(text) {
      const message = document.createElement("div");
      message.className = "assistant-message assistant-message-user";
      message.textContent = text;
      messages.appendChild(message);
      message.scrollIntoView({ block: "nearest" });
    }

    function resolveSiteHref(href) {
      if (document.body.classList.contains("placeholder-page") && href.startsWith("pages/")) return `../${href}`;
      return href;
    }

    function addBotMessage(response) {
      const message = document.createElement("div");
      message.className = "assistant-message assistant-message-bot";
      message.textContent = response.text;
      messages.appendChild(message);

      if (response.actions?.length) {
        const actions = document.createElement("div");
        actions.className = "assistant-message-actions";
        response.actions.forEach((item) => {
          const control = item.href ? document.createElement("a") : document.createElement("button");
          control.className = "assistant-action";
          control.textContent = item.label;
          if (item.href) {
            control.href = resolveSiteHref(item.href);
          } else {
            control.type = "button";
            control.setAttribute("data-assistant-action", item.action);
          }
          actions.appendChild(control);
        });
        messages.appendChild(actions);
      }
      message.scrollIntoView({ block: "nearest" });
    }

    function highlightEVS() {
      const card = document.querySelector('[data-destination="evs"]');
      if (!card) return;
      card.classList.add("assistant-highlight");
      card.scrollIntoView({ block: "center", behavior: "smooth" });
      window.setTimeout(() => card.classList.remove("assistant-highlight"), 1800);
    }

    function openEVS() {
      if (window.UmbrellaPrototype?.openEVSPath) {
        window.UmbrellaPrototype.openEVSPath();
        closeAssistant();
        return;
      }
      const evsCard = document.querySelector('[data-destination="evs"]');
      if (evsCard instanceof HTMLElement) {
        evsCard.click();
        closeAssistant();
        return;
      }
      window.location.href = document.body.classList.contains("placeholder-page") ? "../index.html" : "index.html";
    }

    function performAction(action) {
      if (action === "open-evs") openEVS();
      if (action === "highlight-evs") highlightEVS();
      if (action === "open-terms") {
        const terms = document.querySelector("[data-terms-open]");
        if (terms instanceof HTMLElement) terms.click();
      }
    }

    function ask(text) {
      const value = String(text || "").trim();
      if (!value) return;
      addUserMessage(value);
      addBotMessage(answerQuestion(value));
    }

    document.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const opener = target.closest("[data-assistant-open]");
      if (opener) {
        openAssistant(opener);
        return;
      }

      if (target.matches("[data-assistant-close]")) {
        closeAssistant();
        return;
      }

      const sample = target.closest("[data-assistant-sample]");
      if (sample) {
        const prompt = sample.getAttribute("data-assistant-sample") || sample.textContent.trim();
        ask(prompt);
        const followUpAction = sample.getAttribute("data-assistant-action-after");
        if (followUpAction) {
          const responseAction = document.createElement("button");
          responseAction.type = "button";
          responseAction.className = "assistant-action assistant-action-inline";
          responseAction.setAttribute("data-assistant-action", followUpAction);
          responseAction.textContent = "Do it";
        }
        return;
      }

      const action = target.closest("[data-assistant-action]");
      if (action) {
        performAction(action.getAttribute("data-assistant-action"));
      }
    });

    form?.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = input?.value.trim();
      if (!value) return;
      ask(value);
      input.value = "";
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !panel.hidden) closeAssistant();
    });

    window.UmbrellaAssistant = Object.freeze({
      open: () => openAssistant(null),
      close: closeAssistant,
      ask,
      answer: (question) => answerQuestion(question).text,
      mode: knowledge.mode || "local-deterministic",
    });
  }

  document.addEventListener("DOMContentLoaded", initSiteAssistant);
})();
