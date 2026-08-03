(() => {
  const CATALOG_VERSION = "evs-launch-v1";
  const FUNCTION_NAME = "evs-catalog-preview";
  const root = document.querySelector("[data-evs-catalog-builder]");
  if (!root) return;

  const state = {
    status: "loading",
    message: "Loading the authoritative staging catalog…",
    catalog: null,
    department: "",
    category: "",
    serviceName: "",
    offerKey: "",
    baseQuantity: 1,
    addOns: {},
    printItems: {},
    quoteStatus: "idle",
    quoteMessage: "",
    quote: null,
  };

  let quoteRequestId = 0;
  let quoteTimer = 0;
  let quoteController = null;

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function unique(values) {
    return [...new Set(values.filter(Boolean))];
  }

  function selectedOffer() {
    return (
      state.catalog?.offers.find((offer) => offer.offer_key === state.offerKey) ||
      null
    );
  }

  function offersForSelection() {
    return (state.catalog?.offers || []).filter(
      (offer) =>
        offer.department === state.department &&
        offer.category === state.category &&
        offer.service_name === state.serviceName,
    );
  }

  function categoriesForDepartment() {
    return unique(
      (state.catalog?.offers || [])
        .filter((offer) => offer.department === state.department)
        .map((offer) => offer.category),
    );
  }

  function servicesForCategory() {
    return unique(
      (state.catalog?.offers || [])
        .filter(
          (offer) =>
            offer.department === state.department &&
            offer.category === state.category,
        )
        .map((offer) => offer.service_name),
    );
  }

  function initializeSelection() {
    const departments = unique(state.catalog.offers.map((offer) => offer.department));
    state.department = departments.includes(state.department)
      ? state.department
      : departments[0] || "";
    const categories = categoriesForDepartment();
    state.category = categories.includes(state.category)
      ? state.category
      : categories[0] || "";
    const services = servicesForCategory();
    state.serviceName = services.includes(state.serviceName)
      ? state.serviceName
      : services[0] || "";
    const offers = offersForSelection();
    state.offerKey = offers.some((offer) => offer.offer_key === state.offerKey)
      ? state.offerKey
      : offers[0]?.offer_key || "";
    const minimum = Number(selectedOffer()?.min_quantity || 1);
    if (!Number.isInteger(state.baseQuantity) || state.baseQuantity < minimum)
      state.baseQuantity = minimum;
    pruneSelections();
  }

  function normalizeCatalog(result) {
    const source = result?.catalog || result || {};
    const catalog = {
      catalogVersion: source.catalogVersion || source.catalog_version || "",
      dataEnvironment: source.dataEnvironment || source.data_environment || "",
      lifecycleStatus: source.lifecycleStatus || source.lifecycle_status || "",
      publicationStatus:
        source.publicationStatus || source.publication_status || "",
      source: source.source || {},
      counts: source.counts || {},
      offers: Array.isArray(source.offers) ? source.offers : [],
      addOns: Array.isArray(source.addOns)
        ? source.addOns
        : Array.isArray(source.add_ons)
          ? source.add_ons
          : [],
      printProducts: Array.isArray(source.printProducts)
        ? source.printProducts
        : Array.isArray(source.print_products)
          ? source.print_products
          : [],
      businessRules: Array.isArray(source.businessRules)
        ? source.businessRules
        : Array.isArray(source.business_rules)
          ? source.business_rules
          : [],
    };
    if (catalog.catalogVersion !== CATALOG_VERSION)
      throw new Error("The requested EVS staging catalog version is unavailable.");
    if (catalog.dataEnvironment !== "staging")
      throw new Error("The EVS preview received a non-staging catalog.");
    if (
      catalog.lifecycleStatus &&
      catalog.lifecycleStatus !== "staging_active"
    )
      throw new Error("The EVS staging catalog is not active.");
    if (!catalog.offers.length)
      throw new Error("The EVS staging catalog contains no offers.");
    return catalog;
  }

  async function edgeRequest(body, signal) {
    const client = window.UdaApi;
    if (!client?.functionRequest)
      throw new Error("The EVS catalog service is not configured.");
    return client.functionRequest(FUNCTION_NAME, body, { signal });
  }

  function formatCents(cents) {
    if (!Number.isInteger(cents)) return "Quote required";
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(cents / 100);
  }

  function formatRate(rateBps) {
    if (!Number.isInteger(rateBps)) return "";
    return `${rateBps / 100}%`;
  }

  function priceLabel(item, centsKey) {
    const cents = item[centsKey];
    if (!Number.isInteger(cents)) return "Quote required";
    const prefix = /starting at/i.test(item.pricing_mode || "")
      ? "Starting at "
      : "";
    return `${prefix}${formatCents(cents)}`;
  }

  function approvalBadge(item) {
    return item.manual_approval || item.workbook_status === "Manual approval"
      ? '<span class="catalog-badge catalog-badge--approval">Manual approval</span>'
      : '<span class="catalog-badge catalog-badge--launch">Launch v1</span>';
  }

  function pricingBadge(item) {
    return `<span class="catalog-badge">${escapeHtml(item.pricing_mode || "Workbook price")}</span>`;
  }

  function isRelevantAddOn(addOn) {
    const department = addOn.department || "";
    const eligibility = String(addOn.eligibility || "").toLowerCase();
    const category = state.category.toLowerCase();
    const service = state.serviceName.toLowerCase();

    if (department === "All") return true;
    if (
      state.department === "Photography" &&
      department === "Graphic Design" &&
      eligibility.includes("photo add-on")
    )
      return true;
    if (
      state.department === "Graphic Design" &&
      state.category === "Artwork" &&
      department === "Custom Artwork" &&
      /^custom\s/i.test(state.serviceName)
    )
      return true;
    if (department !== state.department) return false;
    if (eligibility === "all") return true;
    if (eligibility.includes(category) || eligibility.includes(service)) return true;
    if (state.category === "Portraits" && eligibility.includes("portrait"))
      return true;
    if (state.serviceName === "Family" && eligibility.includes("group"))
      return true;
    if (
      state.department === "Videography" &&
      state.category !== "Editing" &&
      eligibility.includes("capture")
    )
      return true;
    if (
      state.department === "Videography" &&
      ["Events", "Entertainment"].includes(state.category) &&
      eligibility.includes("production")
    )
      return true;
    return false;
  }

  function relevantAddOns() {
    return (state.catalog?.addOns || []).filter(isRelevantAddOn);
  }

  function isRelevantPrint(product) {
    if (state.department === "Photography")
      return product.product_type !== "Poster";
    if (state.department === "Graphic Design")
      return ["Poster", "Specialty"].includes(product.product_type);
    return false;
  }

  function relevantPrints() {
    return (state.catalog?.printProducts || []).filter(isRelevantPrint);
  }

  function pruneSelections() {
    const addOnKeys = new Set(relevantAddOns().map((item) => item.add_on_key));
    const printKeys = new Set(relevantPrints().map((item) => item.product_key));
    Object.keys(state.addOns).forEach((key) => {
      if (!addOnKeys.has(key)) delete state.addOns[key];
    });
    Object.keys(state.printItems).forEach((key) => {
      if (!printKeys.has(key)) delete state.printItems[key];
    });
  }

  function renderSelect(label, name, values, selected) {
    return `<label class="builder-field"><span>${escapeHtml(label)}</span><select data-catalog-select="${escapeHtml(name)}">${values
      .map(
        (value) =>
          `<option value="${escapeHtml(value)}" ${value === selected ? "selected" : ""}>${escapeHtml(value)}</option>`,
      )
      .join("")}</select></label>`;
  }

  function renderHierarchy() {
    const departments = unique(state.catalog.offers.map((offer) => offer.department));
    return `<section class="builder-card catalog-section" aria-labelledby="catalog-path-title">
      <div class="builder-card-heading"><h2 id="catalog-path-title">Choose a service</h2><span>Department → category → service → offer</span></div>
      <div class="catalog-select-grid">
        ${renderSelect("Department", "department", departments, state.department)}
        ${renderSelect("Category", "category", categoriesForDepartment(), state.category)}
        ${renderSelect("Service", "service", servicesForCategory(), state.serviceName)}
      </div>
      <div class="summary-pills" aria-label="Selected catalog path"><span>${escapeHtml(state.department)}</span><span>${escapeHtml(state.category)}</span><span>${escapeHtml(state.serviceName)}</span></div>
    </section>`;
  }

  function renderOffers() {
    const offers = offersForSelection();
    return `<section class="builder-card catalog-section" aria-labelledby="catalog-offers-title">
      <div class="builder-card-heading"><h2 id="catalog-offers-title">Offers</h2><span>${offers.length} workbook option${offers.length === 1 ? "" : "s"}</span></div>
      <div class="catalog-offer-grid">${offers
        .map((offer) => {
          const selected = offer.offer_key === state.offerKey;
          const price = priceLabel(offer, "base_price_cents");
          return `<label class="catalog-offer-card ${selected ? "is-selected" : ""}">
            <input type="radio" name="evs-offer" value="${escapeHtml(offer.offer_key)}" data-offer-choice ${selected ? "checked" : ""} />
            <span class="catalog-choice-heading"><strong>${escapeHtml(offer.offer_name)}</strong><span>${escapeHtml(price)}</span></span>
            <span class="catalog-badge-row">${pricingBadge(offer)}${approvalBadge(offer)}</span>
            <span class="catalog-detail"><b>${escapeHtml(offer.duration_unit)}</b> · ${escapeHtml(offer.included_deliverables)}</span>
            <span class="catalog-detail">Turnaround: ${escapeHtml(offer.turnaround)} · Retainer: ${escapeHtml(offer.retainer_rule)}</span>
            ${offer.quote_trigger ? `<span class="catalog-manual-note">Quote trigger: ${escapeHtml(offer.quote_trigger)}</span>` : ""}
          </label>`;
        })
        .join("")}</div>
      ${renderBaseQuantity()}
    </section>`;
  }

  function renderBaseQuantity() {
    const offer = selectedOffer();
    if (!offer) return "";
    const minimum = Number(offer.min_quantity || 1);
    return `<label class="builder-field catalog-quantity"><span>Base quantity</span><input type="number" min="${minimum}" max="999" step="1" value="${state.baseQuantity}" data-base-quantity /><small>Used for per-image, per-minute, hourly, and minimum-quantity offers. Fixed packages remain quantity 1 unless scope requires otherwise.</small></label>`;
  }

  function addOnAmount(addOn) {
    if (Number.isInteger(addOn.rate_bps))
      return `${formatRate(addOn.rate_bps)} of eligible service labor`;
    return priceLabel(addOn, "price_cents");
  }

  function renderAddOns() {
    const addOns = relevantAddOns();
    return `<section class="builder-card catalog-section" aria-labelledby="catalog-addons-title" data-addons-section>
      <div class="builder-card-heading"><h2 id="catalog-addons-title">Relevant add-ons</h2><span>Scoped to this path</span></div>
      <p class="builder-help">Cross-service photo/design options stay in this booking path. Manual items stop automatic checkout and remain quote requests.</p>
      <div class="catalog-choice-list">${addOns
        .map((addOn) => {
          const quantity = state.addOns[addOn.add_on_key] || 0;
          return `<div class="catalog-choice-row ${quantity ? "is-selected" : ""}">
            <label><input type="checkbox" value="${escapeHtml(addOn.add_on_key)}" data-addon-choice ${quantity ? "checked" : ""} /><span><strong>${escapeHtml(addOn.display_name)}</strong><small>${escapeHtml(addOnAmount(addOn))} · ${escapeHtml(addOn.pricing_mode)} · ${escapeHtml(addOn.eligibility)}</small><small>${escapeHtml(addOn.rule_text)}</small></span></label>
            <span class="catalog-badge-row">${approvalBadge(addOn)}</span>
            ${quantity ? `<label class="catalog-inline-quantity"><span>Qty</span><input type="number" min="1" max="100" step="1" value="${quantity}" data-addon-quantity="${escapeHtml(addOn.add_on_key)}" /></label>` : ""}
          </div>`;
        })
        .join("")}</div>
    </section>`;
  }

  function renderPrints() {
    const prints = relevantPrints();
    if (!prints.length)
      return `<section class="builder-card catalog-section" data-prints-section><div class="builder-card-heading"><h2>Prints</h2><span>Not applicable</span></div><p class="builder-help">No workbook print products are shown for this service path.</p></section>`;
    const groups = unique(prints.map((product) => product.product_type));
    return `<section class="builder-card catalog-section" aria-labelledby="catalog-prints-title" data-prints-section>
      <div class="builder-card-heading"><h2 id="catalog-prints-title">Relevant prints</h2><span>Workbook products</span></div>
      <p class="builder-help">Prices are the exact workbook amounts. Vendor checks, tax, and manual-production labels remain visible.</p>
      ${groups
        .map(
          (group) => `<details class="catalog-print-group" ${group === groups[0] ? "open" : ""}><summary>${escapeHtml(group)}</summary><div class="catalog-print-grid">${prints
            .filter((product) => product.product_type === group)
            .map((product) => {
              const quantity = state.printItems[product.product_key] || 0;
              return `<article class="catalog-print-card ${quantity ? "is-selected" : ""}">
                <label><input type="checkbox" value="${escapeHtml(product.product_key)}" data-print-choice ${quantity ? "checked" : ""} /><span><strong>${escapeHtml(product.size_or_package)}</strong><b>${escapeHtml(priceLabel(product, "customer_price_cents"))}</b></span></label>
                <span class="catalog-badge-row">${pricingBadge(product)}${product.manual_approval ? '<span class="catalog-badge catalog-badge--approval">Manual approval</span>' : '<span class="catalog-badge catalog-badge--launch">Auto</span>'}</span>
                <small>${escapeHtml(product.production_note)} · ${escapeHtml(product.checkout_mode)}</small>
                ${quantity ? `<label class="catalog-inline-quantity"><span>Qty</span><input type="number" min="1" max="100" step="1" value="${quantity}" data-print-quantity="${escapeHtml(product.product_key)}" /></label>` : ""}
              </article>`;
            })
            .join("")}</div></details>`,
        )
        .join("")}
    </section>`;
  }

  function quoteStatusLabel(quote) {
    if (quote.requires_manual_quote) return "Manual quote required";
    if (quote.tax_status === "provider_required") return "Tax review required";
    return "Server quote ready";
  }

  function renderQuoteLines(quote) {
    return (quote.line_items || [])
      .map(
        (line) => `<div><span>${escapeHtml(line.label)}${line.quantity > 1 ? ` × ${line.quantity}` : ""}</span><strong>${formatCents(line.amount_cents)}</strong></div>`,
      )
      .join("");
  }

  function renderQuote() {
    const offer = selectedOffer();
    const heading = offer
      ? `${state.serviceName} — ${offer.offer_name}`
      : "Select an offer";
    if (state.quoteStatus === "loading")
      return `<section class="builder-card catalog-quote-card" data-server-quote aria-live="polite"><div class="builder-card-heading"><h2>Server quote</h2><span>Calculating in integer cents</span></div><h3>${escapeHtml(heading)}</h3><p class="builder-help">Requesting the canonical server quote…</p></section>`;
    if (state.quoteStatus === "error")
      return `<section class="builder-card catalog-quote-card" data-server-quote aria-live="polite"><div class="builder-card-heading"><h2>Server quote</h2><span>Unavailable</span></div><h3>${escapeHtml(heading)}</h3><p class="builder-warning">${escapeHtml(state.quoteMessage)}</p><button class="offer-button primary" type="button" data-refresh-quote>Retry server quote</button></section>`;
    if (!state.quote)
      return `<section class="builder-card catalog-quote-card" data-server-quote aria-live="polite"><div class="builder-card-heading"><h2>Server quote</h2><span>Required</span></div><h3>${escapeHtml(heading)}</h3><p class="builder-help">Choose an offer, then request a server quote. The browser does not calculate totals.</p><button class="offer-button primary" type="button" data-refresh-quote>Request server quote</button></section>`;

    const quote = state.quote;
    const taxPending = quote.tax_status === "provider_required";
    const totalLabel = taxPending
      ? "Current server total (tax pending)"
      : "Server total";
    return `<section class="builder-card catalog-quote-card" data-server-quote aria-live="polite">
      <div class="builder-card-heading"><h2>Server quote</h2><span>${escapeHtml(quoteStatusLabel(quote))}</span></div>
      <h3>${escapeHtml(heading)}</h3>
      <div class="catalog-badge-row"><span class="catalog-badge">${escapeHtml(quote.catalog_version)}</span>${quote.requires_manual_quote ? '<span class="catalog-badge catalog-badge--approval">Manual approval</span>' : '<span class="catalog-badge catalog-badge--launch">Server calculated</span>'}</div>
      <div class="quote-lines" aria-label="Canonical server quote lines">${renderQuoteLines(quote)}
        <div><span>Subtotal</span><strong data-quote-subtotal>${formatCents(quote.subtotal_cents)}</strong></div>
        <div><span>Discount</span><strong>−${formatCents(quote.discount_cents)}</strong></div>
        <div><span>Tax</span><strong>${taxPending ? "Provider calculation required" : formatCents(quote.tax_cents)}</strong></div>
        <div class="quote-total"><span>${totalLabel}</span><strong data-quote-total>${formatCents(quote.total_cents)}</strong></div>
        <div><span>Amount due today</span><strong data-quote-due>${formatCents(quote.amount_due_today_cents)}</strong></div>
        <div><span>Remaining balance</span><strong>${formatCents(quote.remaining_balance_cents)}</strong></div>
      </div>
      ${quote.requires_manual_quote ? `<p class="catalog-manual-note">Automatic checkout is stopped. ${escapeHtml((quote.manual_reasons || []).join(" · ") || "This selection requires manual approval.")}</p>` : ""}
      ${taxPending ? '<p class="catalog-manual-note">Tax is not hard-coded in the browser or quote function. A trusted provider calculation is required before checkout.</p>' : ""}
      <p class="builder-help">Quote hash: <code>${escapeHtml(quote.quote_hash || "pending")}</code></p>
      <button class="offer-button secondary" type="button" data-refresh-quote>Refresh server quote</button>
    </section>`;
  }

  function renderLoading() {
    root.innerHTML = `<div class="evs-catalog-shell"><section class="builder-card catalog-status-card" aria-live="polite"><p class="assistant-panel-kicker">Eye Vision Studioz</p><h1>EVS services &amp; pricing</h1><p class="builder-help">${escapeHtml(state.message)}</p></section></div>`;
  }

  function renderError() {
    root.innerHTML = `<div class="evs-catalog-shell"><section class="builder-card catalog-status-card" aria-live="assertive"><p class="assistant-panel-kicker">Eye Vision Studioz</p><h1>EVS services &amp; pricing</h1><p class="builder-warning">${escapeHtml(state.message)}</p><button class="offer-button primary" type="button" data-reload-catalog>Retry catalog</button></section></div>`;
  }

  function render() {
    root.setAttribute("aria-busy", String(state.status === "loading"));
    if (state.status === "loading") return renderLoading();
    if (state.status === "error") return renderError();
    const catalog = state.catalog;
    root.innerHTML = `<div class="evs-catalog-shell">
      <section class="evs-catalog-hero">
        <div><p class="assistant-panel-kicker">Eye Vision Studioz · Under Da Umbrella</p><h1>Book from the workbook-backed EVS catalog.</h1><p>Explore every department, category, service, and offer. Prices shown here come from the active staging catalog; totals come only from the canonical server quote.</p></div>
        <div class="catalog-authority-card"><span>Catalog authority</span><strong>${escapeHtml(catalog.catalogVersion)}</strong><small>${escapeHtml(catalog.dataEnvironment)} · ${escapeHtml(catalog.publicationStatus.replaceAll("_", " "))}</small></div>
      </section>
      <p class="pricing-warning" data-pricing-warning>NON-PRODUCTION PREVIEW — owner review required. Workbook prices are displayed exactly; checkout is not enabled on this page.</p>
      <div class="evs-catalog-layout"><div class="evs-catalog-main">${renderHierarchy()}${renderOffers()}${renderAddOns()}${renderPrints()}</div><aside class="evs-catalog-quote-column">${renderQuote()}</aside></div>
    </div>`;
  }

  function quotePayload() {
    return {
      action: "quote",
      catalogVersion: CATALOG_VERSION,
      offerKey: state.offerKey,
      baseQuantity: state.baseQuantity,
      addOns: Object.entries(state.addOns).map(([key, quantity]) => ({
        key,
        quantity,
      })),
      printItems: Object.entries(state.printItems).map(([key, quantity]) => ({
        key,
        quantity,
      })),
    };
  }

  function invalidateQuote() {
    quoteRequestId += 1;
    if (quoteController) quoteController.abort();
    quoteController = null;
    state.quote = null;
    state.quoteStatus = "idle";
    state.quoteMessage = "";
  }

  function scheduleQuote(delay = 180) {
    window.clearTimeout(quoteTimer);
    if (!state.offerKey || state.status !== "ready") return;
    quoteTimer = window.setTimeout(requestServerQuote, delay);
  }

  async function requestServerQuote() {
    if (!state.offerKey || state.quoteStatus === "loading") return;
    const requestId = ++quoteRequestId;
    if (quoteController) quoteController.abort();
    quoteController = new AbortController();
    state.quoteStatus = "loading";
    state.quoteMessage = "";
    render();
    try {
      const result = await edgeRequest(
        quotePayload(),
        quoteController.signal,
      );
      if (requestId !== quoteRequestId) return;
      const quote = result?.quote || result;
      if (
        quote?.catalog_version !== CATALOG_VERSION ||
        quote?.offer_key !== state.offerKey ||
        !Number.isInteger(quote?.subtotal_cents) ||
        !Number.isInteger(quote?.total_cents) ||
        !Number.isInteger(quote?.amount_due_today_cents)
      )
        throw new Error("The server returned an invalid EVS quote.");
      state.quote = quote;
      state.quoteStatus = "ready";
    } catch (error) {
      if (error?.name === "AbortError" || requestId !== quoteRequestId) return;
      state.quote = null;
      state.quoteStatus = "error";
      state.quoteMessage =
        error?.message || "The canonical EVS quote service is unavailable.";
    } finally {
      if (requestId === quoteRequestId) {
        quoteController = null;
        render();
      }
    }
  }

  async function loadCatalog() {
    invalidateQuote();
    state.status = "loading";
    state.message = "Loading the authoritative staging catalog…";
    render();
    try {
      const result = await edgeRequest({
        action: "catalog",
        catalogVersion: CATALOG_VERSION,
      });
      state.catalog = normalizeCatalog(result);
      state.status = "ready";
      state.message = "";
      initializeSelection();
      render();
      scheduleQuote(0);
    } catch (error) {
      state.catalog = null;
      state.status = "error";
      state.message =
        error?.message || "The EVS staging catalog could not be loaded.";
      render();
    }
  }

  function applySelectionChange(name, value) {
    invalidateQuote();
    if (name === "department") {
      state.department = value;
      state.category = "";
      state.serviceName = "";
      state.offerKey = "";
      state.addOns = {};
      state.printItems = {};
    } else if (name === "category") {
      state.category = value;
      state.serviceName = "";
      state.offerKey = "";
      state.addOns = {};
      state.printItems = {};
    } else if (name === "service") {
      state.serviceName = value;
      state.offerKey = "";
      state.addOns = {};
      state.printItems = {};
    }
    initializeSelection();
    render();
    scheduleQuote();
  }

  function setQuantity(target, collection, key) {
    const value = Number(target.value);
    if (!Number.isInteger(value) || value < 1 || value > 100) {
      target.setCustomValidity("Use a whole-number quantity from 1 through 100.");
      target.reportValidity();
      return false;
    }
    target.setCustomValidity("");
    collection[key] = value;
    return true;
  }

  function bindEvents() {
    root.addEventListener("change", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement))
        return;
      if (target.matches("[data-catalog-select]")) {
        applySelectionChange(target.dataset.catalogSelect, target.value);
        return;
      }
      if (target.matches("[data-offer-choice]")) {
        invalidateQuote();
        state.offerKey = target.value;
        state.baseQuantity = Number(selectedOffer()?.min_quantity || 1);
        render();
        scheduleQuote();
        return;
      }
      if (target.matches("[data-base-quantity]")) {
        const minimum = Number(selectedOffer()?.min_quantity || 1);
        const value = Number(target.value);
        if (!Number.isInteger(value) || value < minimum || value > 999) {
          target.setCustomValidity(
            `Use a whole-number quantity from ${minimum} through 999.`,
          );
          target.reportValidity();
          return;
        }
        target.setCustomValidity("");
        invalidateQuote();
        state.baseQuantity = value;
        render();
        scheduleQuote();
        return;
      }
      if (target.matches("[data-addon-choice]")) {
        invalidateQuote();
        if (target.checked) state.addOns[target.value] = 1;
        else delete state.addOns[target.value];
        render();
        scheduleQuote();
        return;
      }
      if (target.matches("[data-addon-quantity]")) {
        const key = target.dataset.addonQuantity;
        if (!setQuantity(target, state.addOns, key)) return;
        invalidateQuote();
        render();
        scheduleQuote();
        return;
      }
      if (target.matches("[data-print-choice]")) {
        invalidateQuote();
        if (target.checked) state.printItems[target.value] = 1;
        else delete state.printItems[target.value];
        render();
        scheduleQuote();
        return;
      }
      if (target.matches("[data-print-quantity]")) {
        const key = target.dataset.printQuantity;
        if (!setQuantity(target, state.printItems, key)) return;
        invalidateQuote();
        render();
        scheduleQuote();
      }
    });

    root.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("[data-reload-catalog]")) {
        loadCatalog();
        return;
      }
      if (target.closest("[data-refresh-quote]")) {
        invalidateQuote();
        requestServerQuote();
      }
    });
  }

  function bindThemeToggle() {
    const toggle = document.querySelector("[data-theme-toggle]");
    if (!toggle) return;
    const label = document.querySelector("[data-theme-label]");
    const sync = () => {
      const dark = document.documentElement.dataset.theme === "dark";
      toggle.setAttribute("aria-pressed", String(dark));
      toggle.setAttribute(
        "aria-label",
        dark ? "Switch to light mode" : "Switch to dark mode",
      );
      if (label) label.textContent = dark ? "Light" : "Dark";
    };
    sync();
    toggle.addEventListener("click", () => {
      const next =
        document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      document.body.dataset.theme = next;
      localStorage.setItem("utu-theme", next);
      sync();
    });
  }

  window.UtuEvsBookingBuilder = Object.freeze({
    catalogVersion: CATALOG_VERSION,
    reloadCatalog: loadCatalog,
    refreshQuote: requestServerQuote,
    getState: () => clone(state),
    getQuote: () => clone(state.quote),
  });

  bindEvents();
  bindThemeToggle();
  loadCatalog();
})();
