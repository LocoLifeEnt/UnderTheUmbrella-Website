(() => {
  const pricing = window.UtuEvsPricingConfig;
  const servicePaths = window.UtuEvsServicePathsConfig;
  const availability = window.UtuAvailabilityAdapter;
  const api = () => window.UdaApi;
  if (!pricing || !availability) return;

  const state = {
    inEvsPath: false,
    pathLabels: [],
    pathKey: "",
    activeLeafPathKey: "",
    activeLeafPathLabels: [],
    currentLabel: "EVS",
    childLabels: [],
    isLeaf: false,
    serviceRule: servicePaths?.findRule?.([]) || null,
    package: createDefaultPackage(),
    selectedDate: null,
    selectedSlot: null,
    calendarMonthOffset: 0,
    availabilityMode: availability.getMode(),
    availabilitySlots: [],
    availabilityMessage: "",
    availabilityError: "",
    availabilityLoading: false,
    checkoutHold: null,
    membershipTier: "free_portal",
    accountChoice: "guest",
    discountClaim: {
      promotionId: null,
      status: "available",
      redemptionStatus: "not_redeemed",
    },
    customerContact: { name: "", email: "" },
    checkoutStatus: "idle",
    checkoutMessage: "",
    checkoutResult: null,
    termsAccepted: false,
    termsAcceptedAt: "",
    stripeIntent: null,
    paymentConfirmation: null,
    printCart: {},
    eventDetails: {
      eventLocation: "",
      estimatedAttendance: "",
      coverage: "standard_coverage",
    },
  };

  let panel;
  let termsModal;
  let availabilityRequestId = 0;
  let stripeCheckout = {
    stripe: null,
    elements: null,
    paymentElement: null,
    clientSecret: null,
    mounted: false,
  };

  function firstKey(object) {
    return Object.keys(object || {})[0] || "";
  }
  function createDefaultPackage() {
    return {
      brand: "EVS / Eye Vision Studioz",
      serviceCategory: null,
      serviceType: null,
      photographyType: null,
      sessionType: null,
      duration: "one_hour",
      numberOfPeople: "one_person",
      locationType: firstKey(pricing.options.locationTypes),
      photoQuantity: firstKey(pricing.options.photoQuantities),
      editQuantity: firstKey(pricing.options.editQuantities),
      advancedEditing: firstKey(pricing.options.advancedEditing),
      rawOption: firstKey(pricing.options.rawOptions),
      travel: firstKey(pricing.options.travel),
      addOns: [],
      customRequests: "",
    };
  }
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
  function roundMoney(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  }
  function canDisplayPricing() {
    return api()?.config?.flags?.allowPrototypePricing === true;
  }
  function canStartCheckout() {
    const config = api()?.config;
    return Boolean(
      config?.flags?.allowPublicCheckout &&
      config?.stripeMode === "test",
    );
  }
  function formatMoney(value) {
    if (!canDisplayPricing()) return "Unavailable";
    if (value === null || value === undefined) return "Not configured";
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: pricing.currency || "USD",
    }).format(roundMoney(value));
  }
  function getSelectedOption(groupName, selectedKey) {
    return pricing.options[groupName]?.[selectedKey] || null;
  }
  function addQuoteItem(items, label, amount, note = "", meta = {}) {
    const price = roundMoney(Number(amount || 0));
    items.push({ label, price, note, ...meta });
    return price;
  }
  function activeRule() {
    return (
      state.serviceRule ||
      servicePaths?.findRule?.(state.pathLabels) || {
        visibility: {},
        people: {},
      }
    );
  }
  function fieldVisible(field) {
    const visibility = activeRule().visibility || {};
    if (field in visibility) return Boolean(visibility[field]);
    return true;
  }
  function selectedServiceName() {
    const rule = activeRule();
    if (rule.displayName) return rule.displayName;
    const leaf = state.pathLabels[2] || state.currentLabel || "EVS Service";
    if (rule.displayNameSuffix) return `${leaf} ${rule.displayNameSuffix}`;
    return `${leaf} EVS Service`;
  }
  function pathPriceParts(pkg = state.package) {
    if (
      !state.isLeaf ||
      !pkg.serviceCategory ||
      !pkg.serviceType ||
      !pkg.sessionType
    )
      return [];
    const service = pricing.services[pkg.serviceCategory];
    const type = service?.types?.[pkg.serviceType];
    const session = type?.sessions?.[pkg.sessionType];
    if (!service || !type || typeof session !== "number") return [];
    return [
      {
        label: selectedServiceName(),
        price:
          Number(service.base || 0) +
          Number(type.modifier || 0) +
          Number(session || 0),
        note: "Leaf service package",
      },
    ];
  }
  function calculatePrintTotals() {
    const lines = [];
    let subtotal = 0;
    let maxDepositRate = 0;
    Object.entries(state.printCart).forEach(([productId, quantity]) => {
      const product = pricing.printProducts[productId];
      if (!product || quantity <= 0) return;
      const lineTotal = roundMoney(product.price * quantity);
      subtotal += addQuoteItem(
        lines,
        `${product.label} × ${quantity}`,
        lineTotal,
        "Print product",
        { productId, quantity },
      );
      maxDepositRate = Math.max(
        maxDepositRate,
        Number(product.depositRate || 0),
      );
    });
    subtotal = roundMoney(subtotal);
    const totalQuantity = Object.values(state.printCart).reduce(
      (sum, qty) => sum + Number(qty || 0),
      0,
    );
    const eligibleRules = (pricing.printBundleRules || []).filter(
      (rule) => totalQuantity >= rule.minimumQuantity,
    );
    const bestRule =
      eligibleRules.sort((a, b) => b.discountPercent - a.discountPercent)[0] ||
      null;
    const discount = bestRule
      ? roundMoney(subtotal * bestRule.discountPercent)
      : 0;
    const total = roundMoney(subtotal - discount);
    const depositDueNow =
      maxDepositRate > 0 ? roundMoney(total * maxDepositRate) : total;
    return {
      lines,
      subtotal,
      discount,
      total,
      depositDueNow,
      remainingBalance: roundMoney(total - depositDueNow),
      bundleRule: bestRule,
      totalQuantity,
    };
  }
  function calculateQuote(pkg = state.package) {
    const items = [];
    let sessionSubtotal = 0;
    if (state.isLeaf) {
      pathPriceParts(pkg).forEach((part) => {
        sessionSubtotal += addQuoteItem(
          items,
          part.label,
          part.price,
          part.note,
        );
      });
      const optionGroups = [
        ["durations", pkg.duration, "duration"],
        ["people", pkg.numberOfPeople, "numberOfPeople"],
        ["locationTypes", pkg.locationType, "locationType"],
        ["photoQuantities", pkg.photoQuantity, "photoQuantity"],
        ["editQuantities", pkg.editQuantity, "editQuantity"],
        ["advancedEditing", pkg.advancedEditing, "advancedEditing"],
        ["rawOptions", pkg.rawOption, "rawOption"],
        ["travel", pkg.travel, "travel"],
      ];
      optionGroups.forEach(([groupName, selectedKey, visibilityKey]) => {
        if (!fieldVisible(visibilityKey)) return;
        const option = getSelectedOption(groupName, selectedKey);
        if (option)
          sessionSubtotal += addQuoteItem(
            items,
            option.label,
            option.price,
            groupName,
            { discountExcluded: option.discountExcluded },
          );
      });
      if (fieldVisible("coverage")) {
        const coverage =
          pricing.options.coverage?.[state.eventDetails.coverage];
        if (coverage)
          sessionSubtotal += addQuoteItem(
            items,
            coverage.label,
            coverage.price,
            "coverage",
          );
      }
      pkg.addOns.forEach((addOnKey) => {
        const addOn = pricing.addOns[addOnKey];
        if (addOn)
          sessionSubtotal += addQuoteItem(
            items,
            addOn.label,
            addOn.price,
            "Add-on",
            { discountExcluded: addOn.discountExcluded },
          );
      });
    }
    sessionSubtotal = roundMoney(Math.max(0, sessionSubtotal));
    const membership =
      pricing.memberships?.tiers?.[state.membershipTier] || null;
    const membershipCharge = membership
      ? Number(membership.monthlyPrice || 0)
      : 0;
    const membershipDiscountRate = membership
      ? Number(membership.discountPercent || 0)
      : 0;
    const freeIntroActive =
      state.discountClaim.promotionId ===
        pricing.discounts?.freePortalIntro?.promotionId &&
      state.discountClaim.status === "claimed";
    const freeIntroDiscount = freeIntroActive
      ? Number(pricing.discounts.freePortalIntro.percent || 0)
      : 0;
    const discountRate = Math.max(membershipDiscountRate, freeIntroDiscount);
    const discount = roundMoney(sessionSubtotal * discountRate);
    const taxableSession = roundMoney(sessionSubtotal - discount);
    const tax = roundMoney(taxableSession * Number(pricing.taxRate || 0));
    const sessionTotal = roundMoney(taxableSession + tax);
    const retainerDueNow = roundMoney(
      sessionTotal * Number(pricing.depositRate || 0),
    );
    const remainingSessionBalance = roundMoney(sessionTotal - retainerDueNow);
    const printTotals = calculatePrintTotals();
    const total = roundMoney(
      sessionTotal + printTotals.total + membershipCharge,
    );
    return {
      pricingStatus: pricing.pricingStatus,
      pricingNotice: pricing.pricingNotice,
      subtotal: sessionSubtotal,
      sessionSubtotal,
      discount,
      discountRate,
      tax,
      total,
      sessionTotal,
      depositRate: Number(pricing.depositRate || 0),
      retainerDueNow,
      remainingBalance: remainingSessionBalance,
      remainingSessionBalance,
      membershipCharge,
      membershipTier: state.membershipTier,
      printSubtotal: printTotals.subtotal,
      printDiscount: printTotals.discount,
      printTotal: printTotals.total,
      printDepositDueNow: printTotals.depositDueNow,
      printRemainingBalance: printTotals.remainingBalance,
      printBundleRule: printTotals.bundleRule,
      printTotalQuantity: printTotals.totalQuantity,
      items,
      printItems: printTotals.lines,
    };
  }
  function applyServiceRule() {
    const rule = activeRule();
    if (rule.people?.default)
      state.package.numberOfPeople = rule.people.default;
    if (!fieldVisible("coverage"))
      state.eventDetails.coverage = "standard_coverage";
  }
  function applyPathLabels(pathLabels, serviceRule = null) {
    const labels = Array.isArray(pathLabels) ? pathLabels : [];
    state.pathLabels = [...labels];
    state.pathKey = labels.join(" > ");
    state.serviceRule = serviceRule || servicePaths?.findRule?.(labels) || null;
    state.package.serviceCategory = labels[0] || null;
    state.package.serviceType = labels[1] || null;
    state.package.photographyType =
      labels[0] === "Photography" ? labels[1] || null : null;
    state.package.sessionType = labels[2] || null;
    applyServiceRule();
  }
  function resetState() {
    state.inEvsPath = false;
    state.pathLabels = [];
    state.pathKey = "";
    state.activeLeafPathKey = "";
    state.activeLeafPathLabels = [];
    state.currentLabel = "EVS";
    state.childLabels = [];
    state.isLeaf = false;
    state.serviceRule = servicePaths?.findRule?.([]) || null;
    state.package = createDefaultPackage();
    state.selectedDate = null;
    state.selectedSlot = null;
    state.calendarMonthOffset = 0;
    state.availabilitySlots = [];
    state.availabilityMessage = "";
    state.availabilityError = "";
    state.availabilityLoading = false;
    state.checkoutHold = null;
    state.accountChoice = "guest";
    state.customerContact = { name: "", email: "" };
    state.checkoutStatus = "idle";
    state.checkoutMessage = "";
    state.checkoutResult = null;
    state.stripeIntent = null;
    state.paymentConfirmation = null;
    stripeCheckout = {
      stripe: null,
      elements: null,
      paymentElement: null,
      clientSecret: null,
      mounted: false,
    };
    state.printCart = {};
    state.discountClaim = {
      promotionId: null,
      status: "available",
      redemptionStatus: "not_redeemed",
    };
    state.membershipTier = "free_portal";
    state.accountChoice = "guest";
    state.termsAccepted = false;
    state.termsAcceptedAt = "";
  }
  function createPanel() {
    panel = document.querySelector("[data-evs-builder]");
    if (panel) return;
    panel = document.createElement("aside");
    panel.className = "evs-builder-panel";
    panel.setAttribute("data-evs-builder", "");
    panel.setAttribute("aria-label", "EVS booking builder");
    panel.hidden = true;
    document.body.appendChild(panel);
  }
  function createTermsModal() {
    termsModal = document.querySelector("[data-terms-modal]");
    if (termsModal) return;
    termsModal = document.createElement("section");
    termsModal.className = "terms-modal";
    termsModal.setAttribute("data-terms-modal", "");
    termsModal.setAttribute("role", "dialog");
    termsModal.setAttribute("aria-modal", "true");
    termsModal.setAttribute("aria-labelledby", "terms-modal-title");
    termsModal.hidden = true;
    termsModal.innerHTML = `
      <div class="terms-backdrop" data-terms-close aria-hidden="true"></div>
      <article class="terms-dialog">
        <button class="modal-close" type="button" data-terms-close aria-label="Close EVS draft terms">×</button>
        <p class="assistant-panel-kicker">EVS / Under Da Umbrella</p>
        <h2 id="terms-modal-title">DRAFT — EVS Terms &amp; Agreements</h2>
        <p><strong>Version:</strong> ${escapeHtml(pricing.terms.version)} · <strong>Effective:</strong> ${escapeHtml(pricing.terms.effectiveDate)} · <strong>Document ID:</strong> ${escapeHtml(pricing.terms.documentId)}</p>
        <p><strong>NOT APPROVED FOR PUBLIC USE.</strong> This working draft is not owner- or attorney-approved and is not effective for public payment.</p>
        <iframe class="terms-frame" data-terms-viewer src="${escapeHtml(pricing.terms.htmlPath || pricing.terms.pdfPath)}" title="EVS draft terms preview"></iframe>
        <div class="offer-actions">
          <a class="offer-button primary" data-terms-download href="${escapeHtml(pricing.terms.pdfPath)}" download>Download PDF</a>
          <button class="offer-button secondary" type="button" data-terms-close>Close</button>
        </div>
      </article>
    `;
    document.body.appendChild(termsModal);
  }
  function pricingWarningMarkup() {
    const notice = canDisplayPricing()
      ? pricing.screenNotice
      : "Public prices and online payment are unavailable while EVS pricing and terms await owner approval.";
    return `<p class="pricing-warning" data-pricing-warning>${escapeHtml(notice)}</p>`;
  }
  function getProgressSteps() {
    const steps = [
      "Service",
      "Type",
      "Session",
      "Options",
      "Calendar",
      "Checkout",
    ];
    const currentIndex = state.selectedSlot ? 5 : 3;
    return steps.map((label, index) => {
      let status = "upcoming";
      if (index <= 2 && state.pathLabels[index]) status = "complete";
      if (state.selectedSlot && index === 3) status = "complete";
      if (state.selectedSlot && index === 4) status = "complete";
      if (index === currentIndex) status = "current";
      if (index > currentIndex) status = "upcoming";
      return { label, status };
    });
  }
  function renderProgress() {
    const steps = getProgressSteps();
    const currentIndex = Math.max(
      0,
      steps.findIndex((step) => step.status === "current"),
    );
    const current = steps[currentIndex] || steps[0];
    return `<div class="booking-progress-wrap" data-booking-progress aria-label="Booking progress"><p class="booking-progress-mobile-label" data-progress-mobile-label>Step ${currentIndex + 1} of ${steps.length} — ${escapeHtml(current.label)}</p><ol class="booking-progress" role="list">${steps
      .map((step, index) => {
        const stateText =
          step.status === "complete"
            ? "completed"
            : step.status === "current"
              ? "current"
              : "upcoming";
        return `<li data-progress-step data-progress-state="${escapeHtml(step.status)}" ${step.status === "current" ? 'aria-current="step"' : ""} aria-label="${escapeHtml(step.label)} ${stateText}"><span class="progress-marker" data-progress-dot data-progress-state="${escapeHtml(step.status)}" aria-hidden="true">${step.status === "complete" ? "✓" : ""}</span><span class="progress-label">${escapeHtml(step.label)}</span><span class="sr-only">${escapeHtml(stateText)}</span></li>`;
      })
      .join("")}</ol></div>`;
  }
  function renderSummary(quote) {
    const path = state.pathLabels
      .map((label) => `<span>${escapeHtml(label)}</span>`)
      .join("");
    const addOns = state.package.addOns.length
      ? state.package.addOns
          .map((key) => pricing.addOns[key]?.label)
          .filter(Boolean)
          .map((label) => `<span>${escapeHtml(label)}</span>`)
          .join("")
      : "<em>No add-ons selected.</em>";
    const selectedOptions = quote.items
      .map((item) => item.label)
      .filter(Boolean);
    return `
      <section class="builder-card builder-card--receipt" data-booking-summary>
        <div class="builder-card-heading"><h3>Selected service</h3><span>Receipt preview</span></div>
        ${renderProgress()}
        <h4 class="selected-service-name" data-selected-service>${escapeHtml(selectedServiceName())}</h4>
        <div class="summary-pills">${path}</div>
        <dl class="mini-summary">
          <div><dt>Selected options</dt><dd>${selectedOptions.map(escapeHtml).join(" · ") || "Pending"}</dd></div>
          <div><dt>Add-ons</dt><dd class="summary-pills summary-pills--inline">${addOns}</dd></div>
          <div><dt>Custom requests</dt><dd>${escapeHtml(state.package.customRequests || "None yet")}</dd></div>
        </dl>
        <div class="quote-lines" aria-label="Prototype price estimate">
          <div><span>Session subtotal</span><strong data-price-subtotal>${formatMoney(quote.sessionSubtotal)}</strong></div>
          <div><span>Discount</span><strong data-price-discount>-${formatMoney(quote.discount)}</strong></div>
          <div><span>Mock tax</span><strong data-price-tax>${formatMoney(quote.tax)}</strong></div>
          <div class="quote-total"><span>Total estimate</span><strong data-price-total>${formatMoney(quote.total)}</strong></div>
          <div><span>Booking retainer due now</span><strong data-price-retainer>${formatMoney(quote.retainerDueNow)}</strong></div>
          <div><span>Remaining session balance</span><strong data-price-balance>${formatMoney(quote.remainingSessionBalance)}</strong></div>
          <div><span>Print deposit/payment</span><strong data-price-print-deposit>${formatMoney(quote.printDepositDueNow)}</strong></div>
          <div><span>Membership charge</span><strong data-price-membership>${formatMoney(quote.membershipCharge)}</strong></div>
        </div>
      </section>`;
  }
  function renderSelect(label, field, groupName, options = {}) {
    const group = pricing.options[groupName] || {};
    const value = state.package[field];
    const hidden = options.hidden ? " hidden" : "";
    const disabled = options.disabled ? " disabled" : "";
    return `<label class="builder-field" data-field-group="${escapeHtml(field)}"${hidden}><span>${escapeHtml(label)}</span><select data-package-field="${escapeHtml(field)}"${disabled}>${Object.entries(
      group,
    )
      .map(
        ([key, option]) =>
          `<option value="${escapeHtml(key)}" ${key === value ? "selected" : ""}>${escapeHtml(option.label)}</option>`,
      )
      .join("")}</select></label>`;
  }
  function renderOptions() {
    const rule = activeRule();
    const peopleLocked = rule.people?.mode === "locked";
    return `
      <section class="builder-card">
        <div class="builder-card-heading"><h3>Service options</h3><span>Service-aware</span></div>
        <div class="builder-field-grid">
          ${renderSelect("Duration", "duration", "durations", { hidden: !fieldVisible("duration") })}
          ${renderSelect("Number of people", "numberOfPeople", "people", { hidden: !fieldVisible("numberOfPeople"), disabled: peopleLocked })}
          ${peopleLocked ? `<p class="builder-help">People count is already set by this path: ${escapeHtml(getSelectedOption("people", state.package.numberOfPeople)?.label || "locked")}.</p>` : ""}
          ${renderSelect("Location type", "locationType", "locationTypes", { hidden: !fieldVisible("locationType") })}
          ${renderSelect("Photo quantity", "photoQuantity", "photoQuantities", { hidden: !fieldVisible("photoQuantity") })}
          ${renderSelect("Edit quantity", "editQuantity", "editQuantities", { hidden: !fieldVisible("editQuantity") })}
          ${renderSelect("Advanced editing", "advancedEditing", "advancedEditing", { hidden: !fieldVisible("advancedEditing") })}
          ${renderSelect("RAW option", "rawOption", "rawOptions", { hidden: !fieldVisible("rawOption") })}
          ${renderSelect("Travel", "travel", "travel", { hidden: !fieldVisible("travel") })}
        </div>
        ${
          fieldVisible("eventDetails")
            ? `<div class="builder-field-grid event-fields" data-event-fields>
          <label class="builder-field"><span>Event location</span><input data-event-field="eventLocation" value="${escapeHtml(state.eventDetails.eventLocation)}" placeholder="Venue or city" /></label>
          <label class="builder-field"><span>Estimated attendance</span><input data-event-field="estimatedAttendance" value="${escapeHtml(state.eventDetails.estimatedAttendance)}" placeholder="Approx. guests" /></label>
          <label class="builder-field"><span>Coverage options</span><select data-event-field="coverage">${Object.entries(
            pricing.options.coverage || {},
          )
            .map(
              ([key, option]) =>
                `<option value="${escapeHtml(key)}" ${key === state.eventDetails.coverage ? "selected" : ""}>${escapeHtml(option.label)}</option>`,
            )
            .join("")}</select></label>
        </div>`
            : ""
        }
        <label class="builder-field builder-field--wide"><span>Custom requests</span><textarea data-custom-requests rows="3" placeholder="Tell EVS what you want. Keep it public-safe in this prototype.">${escapeHtml(state.package.customRequests)}</textarea></label>
      </section>`;
  }
  function slotsByDate() {
    return state.availabilitySlots.reduce((groups, slot, index) => {
      if (!groups[slot.date]) groups[slot.date] = [];
      groups[slot.date].push({ ...slot, index });
      return groups;
    }, {});
  }
  function formatSlotTime(slot) {
    const date = new Date(slot.start);
    if (Number.isNaN(date.getTime())) return slot.start;
    return new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone: availability.timezone,
    }).format(date);
  }
  function renderCalendarGrid() {
    const monthDate = availability.monthStart(state.calendarMonthOffset);
    const startWeekday = monthDate.getDay();
    const end = availability.monthEnd(state.calendarMonthOffset);
    const daysInMonth = end.getDate();
    const groups = slotsByDate();
    const cells = [];
    for (let i = 0; i < startWeekday; i += 1)
      cells.push(`<span class="calendar-empty" aria-hidden="true"></span>`);
    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = new Date(
        monthDate.getFullYear(),
        monthDate.getMonth(),
        day,
        12,
        0,
        0,
        0,
      );
      const dateKey = availability.ymd(date);
      const daySlots = groups[dateKey] || [];
      const status = availability.statusForDay(daySlots);
      const selected = state.selectedDate === dateKey;
      cells.push(
        `<button class="calendar-date ${selected ? "is-selected" : ""}" type="button" data-calendar-day data-date="${escapeHtml(dateKey)}" data-day-status="${escapeHtml(status)}" aria-label="${escapeHtml(dateKey)} ${escapeHtml(availability.describeStatus(status))}"><span>${day}</span><strong>${escapeHtml(availability.describeStatus(status))}</strong></button>`,
      );
    }
    return cells.join("");
  }
  function renderSelectedTimes() {
    if (!state.selectedDate)
      return `<p class="builder-help">Choose a date. Available times appear after the date is selected.</p>`;
    const slots = slotsByDate()[state.selectedDate] || [];
    if (!slots.length)
      return `<p class="builder-warning">No selectable times for this date.</p>`;
    return `<div class="slot-grid" data-time-slots>${slots
      .map((slot) => {
        const selected =
          state.selectedSlot?.start === slot.start &&
          state.selectedSlot?.end === slot.end;
        return `<button class="slot-button ${selected ? "is-selected" : ""}" type="button" data-slot-index="${slot.index}" data-slot-status="${escapeHtml(slot.status)}" ${slot.status === "unavailable" ? "disabled" : ""}><strong>${escapeHtml(formatSlotTime(slot))}</strong><span>${escapeHtml(availability.describeStatus(slot.status))}</span></button>`;
      })
      .join("")}</div>`;
  }
  function renderAvailability() {
    if (!canDisplayPricing()) {
      return `<section class="builder-card" data-availability-calendar><div class="builder-card-heading"><h3>Scheduling</h3><span>Request required</span></div><p class="builder-warning">Online availability is not published yet. EVS will confirm a date and time directly.</p><a class="offer-button primary" href="mailto:admin@underdaumbrella.com?subject=EVS%20scheduling%20request">Request scheduling help</a></section>`;
    }
    const monthDate = availability.monthStart(state.calendarMonthOffset);
    const monthLabel = new Intl.DateTimeFormat("en-US", {
      month: "long",
      year: "numeric",
    }).format(monthDate);
    const atRangeEnd =
      state.calendarMonthOffset >= availability.normalBookingMonths - 1;
    return `
      <section class="builder-card" data-availability-calendar>
        <div class="builder-card-heading"><h3>Availability calendar</h3><span>${escapeHtml(availability.timezone)}</span></div>
        <label class="builder-field availability-source"><span>Availability source</span><select data-availability-source><option value="mock" ${state.availabilityMode === "mock" ? "selected" : ""}>Mock prototype</option><option value="real-readonly" ${state.availabilityMode === "real-readonly" ? "selected" : ""}>Real read-only local API</option></select></label>
        <div class="availability-legend" aria-label="Availability color legend"><span class="status-dot status-available"></span> Green: Available <span class="status-dot status-approval"></span> Yellow: Approval required <span class="status-dot status-unavailable"></span> Red: Unavailable</div>
        <div class="calendar-nav">${state.calendarMonthOffset > 0 ? `<button type="button" data-calendar-prev>←</button>` : `<span></span>`}<strong>${escapeHtml(monthLabel)}</strong><button type="button" data-calendar-next ${atRangeEnd ? "disabled" : ""}>→</button></div>
        ${atRangeEnd ? `<p class="builder-warning">Special Request Required beyond the normal 3-month booking range.</p>` : ""}
        ${state.availabilityLoading ? `<p class="builder-help">Loading safe public availability slots…</p>` : ""}
        ${state.availabilityError ? `<p class="builder-warning">${escapeHtml(state.availabilityError)}</p>` : ""}
        ${state.availabilityMessage ? `<p class="builder-help">${escapeHtml(state.availabilityMessage)}</p>` : ""}
        <div class="calendar-weekdays" aria-hidden="true"><span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span></div>
        <div class="calendar-month-grid">${renderCalendarGrid()}</div>
        ${renderSelectedTimes()}
        ${state.selectedSlot ? `<p class="selected-slot-note">Selected: ${escapeHtml(state.selectedSlot.date)} at ${escapeHtml(formatSlotTime(state.selectedSlot))} — ${escapeHtml(availability.describeStatus(state.selectedSlot.status))}. ${escapeHtml(state.selectedSlot.message || "")}</p>` : ""}
        ${state.checkoutHold ? `<p class="builder-help" data-checkout-hold>Temporary checkout hold: 15 minutes plus 5-minute grace. Local hold ID ${escapeHtml(state.checkoutHold.id)}.</p>` : ""}
      </section>`;
  }
  function renderAddOns(quote) {
    if (!state.selectedSlot) return "";
    return `<section class="builder-card" data-addons-section><div class="builder-card-heading"><h3>Add-ons</h3><span>Before checkout</span></div>${Object.entries(
      pricing.addOns,
    )
      .map(
        ([key, addOn]) =>
          `<label class="addon-choice"><input type="checkbox" value="${escapeHtml(key)}" data-addon-choice ${state.package.addOns.includes(key) ? "checked" : ""} /><span>${escapeHtml(addOn.label)} — ${formatMoney(addOn.price)}</span></label>`,
      )
      .join("")}</section>`;
  }
  function renderPrints(quote) {
    if (!state.selectedSlot) return "";
    return `<section class="builder-card" data-prints-section><div class="builder-card-heading"><h3>Prints</h3><span>Separate print payment</span></div><p class="builder-help">Production begins after selections and required print payment. Shipping time is separate; delays may occur; screen and print color may vary slightly; approved custom orders may become non-refundable once production begins.</p><div class="print-grid">${Object.entries(
      pricing.printProducts,
    )
      .map(([key, product]) => {
        const qty = state.printCart[key] || 0;
        return `<article class="print-tile"><button type="button" data-print-product="${escapeHtml(key)}"><span>${escapeHtml(product.label)}</span><strong>${formatMoney(product.price)}</strong><em data-print-quantity>${qty}</em></button><div class="print-controls"><button type="button" data-print-decrement="${escapeHtml(key)}">−</button><button type="button" data-print-increment="${escapeHtml(key)}">+</button><button type="button" data-print-remove="${escapeHtml(key)}">Remove</button></div></article>`;
      })
      .join(
        "",
      )}</div><div class="print-cart-summary" data-print-cart-summary><strong>Print cart:</strong> ${formatMoney(quote.printTotal)}. ${quote.printBundleRule ? escapeHtml(quote.printBundleRule.label) : "Bundle applies automatically when eligible."} Print deposit/payment due now: ${formatMoney(quote.printDepositDueNow)}. Remaining print balance: ${formatMoney(quote.printRemainingBalance)}.</div></section>`;
  }
  function renderDiscountMembership() {
    if (!state.selectedSlot) return "";
    const accountLabel = state.accountChoice === "guest"
      ? "Guest Checkout"
      : state.accountChoice === "free_portal" ? "Free Customer Portal" : "Paid Membership";
    const paidOptions = Object.entries(pricing.memberships.tiers)
      .map(([key, tier]) => {
        const enrollmentAvailable = tier.enrollmentAvailable === true && api()?.config?.flags?.allowPaidMembershipEnrollment === true;
        const amount = tier.monthlyPrice == null ? "monthly price unavailable" : `${formatMoney(tier.monthlyPrice)}/mo`;
        return `<option value="${escapeHtml(key)}" ${state.membershipTier === key ? "selected" : ""} ${enrollmentAvailable ? "" : "disabled"}>${escapeHtml(tier.name)} — ${escapeHtml(amount)} — ${Math.round(tier.discountPercent * 100)}% eligible discount${enrollmentAvailable ? "" : " — enrollment unavailable"}</option>`;
      })
      .join("");
    return `<section class="builder-card" data-discount-membership><div class="builder-card-heading"><h3>Account, discounts &amp; memberships</h3><span>${escapeHtml(accountLabel)}</span></div><p class="builder-help">Guest checkout does not receive portal or membership discounts. The Free Customer Portal has no recurring charge and may receive one one-time 5% eligible introductory discount after verification.</p><div class="account-choice-row"><button class="offer-button secondary" type="button" data-account-choice="guest">Guest Checkout</button><button class="offer-button secondary" type="button" data-claim-free-discount>Choose Free Portal + 5% Intro Benefit</button></div><label class="builder-field"><span>Membership choice</span><select data-membership-tier><option value="free_portal" ${state.membershipTier === "free_portal" ? "selected" : ""}>Free Customer Portal — $0 recurring — one-time 5% eligible intro benefit</option>${paidOptions}</select></label><p class="pricing-warning">Paid membership enrollment is unavailable until owner-approved monthly amounts and final terms are configured. There is no permanently free 20% tier.</p><p class="builder-help">Selected account mode: <strong>${escapeHtml(accountLabel)}</strong>.</p></section>`;
  }
  function renderCheckout(quote) {
    if (!state.selectedSlot)
      return `<section class="builder-card builder-muted" data-checkout-preview><h3>Checkout preview</h3><p>Select a date and green or yellow time to preview checkout. No payment will be processed.</p></section>`;
    const addOns = state.package.addOns
      .map((key) => pricing.addOns[key]?.label)
      .filter(Boolean);
    const isProcessing = ["submitting", "processing"].includes(
      state.checkoutStatus,
    );
    const checkoutEnabled = canStartCheckout();
    const paymentActionDisabled = isProcessing || !state.termsAccepted;
    const accountLocked = state.accountChoice !== "guest";
    const resultMarkup = state.checkoutResult
      ? `<div class="checkout-result" data-checkout-result><p><strong>${escapeHtml(state.checkoutResult.heading || "Payment received and being confirmed")}</strong></p><p>${escapeHtml(state.checkoutResult.message || "Stripe accepted the sandbox payment. Backend webhook confirmation remains the authority.")}</p>${state.checkoutResult.receiptNumber ? `<p>Receipt: <strong>${escapeHtml(state.checkoutResult.receiptNumber)}</strong></p>` : ""}${state.checkoutResult.guestPortalUrl ? `<p>Guest portal: <a href="${escapeHtml(state.checkoutResult.guestPortalUrl)}" data-guest-portal-result>${escapeHtml(state.checkoutResult.guestPortalUrl)}</a></p>` : `<p>Portal: <a href="pages/portal.html" data-customer-portal-result>Customer Portal</a></p>`}</div>`
      : "";
    const statusMarkup = state.checkoutMessage
      ? `<p class="${state.checkoutStatus === "error" ? "builder-warning" : "builder-help"}" data-checkout-message>${escapeHtml(state.checkoutMessage)}</p>`
      : "";
    const paymentElementMarkup = checkoutEnabled && state.stripeIntent
      ? `<div class="stripe-payment-shell" data-stripe-payment-shell><p class="builder-help stripe-powered" data-stripe-powered>Secure payments powered by Stripe.</p><div class="stripe-payment-element" data-stripe-payment-element></div><button class="offer-button primary" type="button" data-stripe-checkout-submit ${isProcessing ? "disabled" : ""}>${isProcessing ? "Payment Processing…" : `Pay ${formatMoney((state.stripeIntent.amountDueTodayCents || 0) / 100)} with Stripe Sandbox`}</button><p class="builder-help">The browser will not mark the booking confirmed. The verified Stripe webhook updates the order, booking, receipt, portal, discounts, and membership state.</p></div>`
      : "";
    const hasAuthenticatedSession = Boolean(api()?.getSession?.()?.access_token);
    const checkoutActionMarkup = !checkoutEnabled
      ? `<div class="checkout-actions"><a class="offer-button primary" href="mailto:admin@underdaumbrella.com?subject=EVS%20booking%20request">Request an EVS quote</a></div>`
      : state.stripeIntent ? paymentElementMarkup
      : state.accountChoice === "guest" || hasAuthenticatedSession
        ? `<div class="checkout-actions"><button class="offer-button primary" type="button" data-create-stripe-intent ${paymentActionDisabled ? "disabled" : ""}>${isProcessing ? "Creating Secure Checkout…" : "Continue to Secure Stripe Payment"}</button></div>`
        : `<div class="checkout-actions"><a class="offer-button primary" href="${escapeHtml(authReturnUrl())}" data-auth-required-link>Log In / Sign Up to Continue</a></div>`;
    return `<section class="builder-card checkout-preview" data-checkout-preview>
      <div class="builder-card-heading"><h3>Checkout</h3><span>${checkoutEnabled ? "Stripe test mode" : "Online payment unavailable"}</span></div>
      ${pricingWarningMarkup()}
      <dl class="checkout-lines">
        <div><dt>Selected brand</dt><dd>EVS / Eye Vision Studioz</dd></div>
        <div><dt>Selected service</dt><dd>${state.pathLabels.map(escapeHtml).join(" → ")}</dd></div>
        <div><dt>Service display</dt><dd>${escapeHtml(selectedServiceName())}</dd></div>
        <div><dt>Add-ons</dt><dd>${addOns.length ? addOns.map(escapeHtml).join(" · ") : "None"}</dd></div>
        <div><dt>Prints</dt><dd>${quote.printTotalQuantity} item(s), print total ${formatMoney(quote.printTotal)}</dd></div>
        <div><dt>Selected date/time</dt><dd>${escapeHtml(state.selectedSlot.date)} at ${escapeHtml(formatSlotTime(state.selectedSlot))}</dd></div>
        <div><dt>Availability status</dt><dd>${escapeHtml(availability.describeStatus(state.selectedSlot.status))}</dd></div>
        <div><dt>Subtotal</dt><dd>${formatMoney(quote.sessionSubtotal)}</dd></div>
        <div><dt>Discount</dt><dd>-${formatMoney(quote.discount)}</dd></div>
        <div><dt>Mock tax</dt><dd>${formatMoney(quote.tax)}</dd></div>
        <div><dt>Total</dt><dd>${formatMoney(quote.total)}</dd></div>
        <div><dt>Booking retainer due now</dt><dd>${formatMoney(quote.retainerDueNow)}</dd></div>
        <div><dt>Remaining session balance</dt><dd>${formatMoney(quote.remainingSessionBalance)}</dd></div>
        <div><dt>Separate print deposit/payment</dt><dd>${formatMoney(quote.printDepositDueNow)}</dd></div>
        <div><dt>Separate membership charge</dt><dd>${formatMoney(quote.membershipCharge)}</dd></div>
      </dl>
      <div class="checkout-identity" data-checkout-identity data-account-choice="${escapeHtml(state.accountChoice)}">
        ${state.accountChoice === "guest" ? `<p class="builder-help">Guest checkout creates a temporary secure project link after Stripe webhook confirmation. Guest checkout does not receive Free Portal or paid-membership discounts.</p><label class="builder-field"><span>Guest customer name</span><input data-checkout-name value="${escapeHtml(state.customerContact.name)}" autocomplete="name" placeholder="Guest name" /></label><label class="builder-field"><span>Guest email</span><input data-checkout-email value="${escapeHtml(state.customerContact.email)}" type="email" autocomplete="email" placeholder="guest@example.com" /></label>` : `<p class="builder-help">${state.accountChoice === "free_portal" ? "Free Customer Portal selected. Login/signup is required and guest fields are hidden." : "Paid membership selected. Login/signup and recurring billing disclosure are required; membership activates only after Stripe confirmation."}</p>`}
      </div>
      <p class="terms-payment-notice">${escapeHtml(pricing.terms.checkoutNotice)} <button type="button" class="terms-link" data-terms-open>View DRAFT Terms &amp; Agreements</button>.</p>
      <label class="addon-choice"><input type="checkbox" data-terms-accept ${state.termsAccepted ? "checked" : ""} ${checkoutEnabled ? "" : "disabled"} /><span>I explicitly accept EVS Terms version ${escapeHtml(pricing.terms.version)} (${escapeHtml(pricing.terms.documentId)}) for this sandbox checkout.</span></label>
      ${statusMarkup}${checkoutActionMarkup}${resultMarkup}
      <div class="checkout-actions"><a class="offer-button secondary" data-terms-download href="${escapeHtml(pricing.terms.pdfPath)}" download>Download PDF</a>${accountLocked ? "" : ""}</div>
    </section>`;
  }
  function render(options = {}) {
    if (!panel) return;
    const oldShell = panel.querySelector(".builder-shell");
    const oldScroll =
      options.preserveScroll && oldShell ? oldShell.scrollTop : 0;
    const shouldShow = state.inEvsPath && state.isLeaf;
    document.body.classList.toggle("evs-builder-active", shouldShow);
    panel.hidden = !shouldShow;
    if (!shouldShow) return;
    const quote = calculateQuote();
    panel.innerHTML = `<div class="builder-shell"><div class="builder-header"><div><p class="assistant-panel-kicker">Eye Vision Studioz</p><h2>EVS booking builder</h2></div><button class="builder-assistant-button" type="button" data-assistant-open>Ask</button></div>${pricingWarningMarkup()}${renderSummary(quote)}${renderOptions()}${renderAvailability()}${renderAddOns(quote)}${renderPrints(quote)}${renderDiscountMembership()}${renderCheckout(quote)}</div>`;
    queueStripePaymentElementMount();
    if (options.preserveScroll) {
      const newShell = panel.querySelector(".builder-shell");
      if (newShell) newShell.scrollTop = oldScroll;
    }
  }
  async function refreshAvailability(options = {}) {
    if (!state.inEvsPath || !state.isLeaf) {
      state.availabilitySlots = [];
      state.availabilityMessage = "";
      state.availabilityError = "";
      render(options);
      return;
    }
    const requestId = ++availabilityRequestId;
    state.availabilityLoading = true;
    state.availabilityError = "";
    render({ preserveScroll: true });
    try {
      const monthStart = availability.monthStart(state.calendarMonthOffset);
      const monthEnd = availability.monthEnd(state.calendarMonthOffset);
      const response = await availability.getAvailability({
        mode: state.availabilityMode,
        start: availability.ymd(monthStart),
        days: availability.daysBetweenInclusive(monthStart, monthEnd),
      });
      if (requestId !== availabilityRequestId) return;
      state.availabilitySlots = Array.isArray(response.slots)
        ? response.slots
        : [];
      state.availabilityMessage = response.message || "";
      state.availabilityError = "";
    } catch (error) {
      if (requestId !== availabilityRequestId) return;
      state.availabilitySlots = [];
      state.availabilityMessage = "";
      state.availabilityError =
        error?.message ||
        "Availability source unavailable. Switch back to mock mode or start the local read-only server.";
      state.selectedSlot = null;
    } finally {
      if (requestId === availabilityRequestId) {
        state.availabilityLoading = false;
        render({ preserveScroll: true });
      }
    }
  }
  function handlePathState(detail) {
    if (detail.mode === "home") {
      resetState();
      render();
      return;
    }
    const nextIsLeaf = Boolean(detail.isLeaf);
    const nextLabels = Array.isArray(detail.pathLabels)
      ? detail.pathLabels
      : [];
    state.inEvsPath = detail.mode === "path";
    state.currentLabel = detail.currentLabel || "EVS";
    state.childLabels = Array.isArray(detail.childLabels)
      ? detail.childLabels
      : [];
    state.isLeaf = nextIsLeaf;
    applyPathLabels(nextLabels, detail.serviceRule || null);
    if (nextIsLeaf) {
      state.activeLeafPathKey = state.pathKey;
      state.activeLeafPathLabels = [...state.pathLabels];
    }
    render();
    refreshAvailability();
  }

  function bookingDraft() {
    return {
      accountChoice: state.accountChoice,
      membershipTier: state.membershipTier,
      pathLabels: clone(
        state.activeLeafPathLabels.length
          ? state.activeLeafPathLabels
          : state.pathLabels,
      ),
      selectedService: selectedServiceName(),
      selectedSlot: clone(state.selectedSlot),
      package: clone(state.package),
      eventDetails: clone(state.eventDetails),
      printCart: clone(state.printCart),
      quote: calculateQuote(),
      discountClaim: clone(state.discountClaim),
      customerContact: clone(state.customerContact),
      savedAt: new Date().toISOString(),
    };
  }
  function saveBookingDraft() {
    try {
      localStorage.setItem(
        "utu-evs-booking-draft",
        JSON.stringify(bookingDraft()),
      );
    } catch (_) {}
  }
  function restoreBookingDraftIfNeeded() {
    const params = new URLSearchParams(window.location.search);
    if (params.get("restore") !== "evs-checkout") return;
    try {
      const draft = JSON.parse(
        localStorage.getItem("utu-evs-booking-draft") || "null",
      );
      if (!draft?.pathLabels?.length) return;
      state.inEvsPath = true;
      state.isLeaf = true;
      state.activeLeafPathLabels = clone(draft.pathLabels || []);
      applyPathLabels(draft.pathLabels || []);
      state.selectedSlot = draft.selectedSlot || null;
      state.selectedDate = draft.selectedSlot?.date || null;
      state.package = { ...state.package, ...(draft.package || {}) };
      state.eventDetails = {
        ...state.eventDetails,
        ...(draft.eventDetails || {}),
      };
      state.printCart = draft.printCart || {};
      state.accountChoice = draft.accountChoice || "guest";
      state.membershipTier = draft.membershipTier || "free_portal";
      state.discountClaim = draft.discountClaim || state.discountClaim;
      state.customerContact = draft.customerContact || state.customerContact;
    } catch (_) {}
  }
  function resetStripeCheckout() {
    state.stripeIntent = null;
    state.paymentConfirmation = null;
    stripeCheckout = {
      stripe: null,
      elements: null,
      paymentElement: null,
      clientSecret: null,
      mounted: false,
    };
  }
  function authReturnUrl() {
    const prefix = location.pathname.includes("/pages/")
      ? "auth.html"
      : "pages/auth.html";
    const offer =
      state.accountChoice === "paid_membership"
        ? `membership-${state.membershipTier}`
        : "free-portal-intro-5";
    const params = new URLSearchParams({
      mode: api()?.config?.mode || new URLSearchParams(location.search).get("mode") || "production",
      return: "checkout",
      offer,
    });
    return `${prefix}?${params.toString()}`;
  }
  function requireAccount(choice, tier) {
    if (choice === "paid_membership" && api()?.config?.flags?.allowPaidMembershipEnrollment !== true) {
      state.checkoutStatus = "error";
      state.checkoutMessage = "Paid membership enrollment is unavailable until owner-approved monthly pricing is configured.";
      state.accountChoice = "guest";
      state.membershipTier = "free_portal";
      render({ preserveScroll: true });
      return;
    }
    resetStripeCheckout();
    state.accountChoice = choice;
    if (tier) state.membershipTier = tier;
    if (choice === "free_portal") {
      state.membershipTier = "free_portal";
      state.discountClaim = {
        promotionId: pricing.discounts.freePortalIntro.promotionId,
        status: "claimed",
        redemptionStatus: "not_redeemed",
        claimedAt: new Date().toISOString(),
      };
    }
    if (choice === "paid_membership") {
      state.discountClaim = {
        promotionId: null,
        status: "membership_pending",
        redemptionStatus: "not_redeemed",
      };
    }
    if (choice !== "guest") state.customerContact = { name: "", email: "" };
    saveBookingDraft();
    render({ preserveScroll: true });
    if (choice !== "guest" && !api()?.getSession?.()?.access_token)
      window.setTimeout(() => {
        window.location.href = authReturnUrl();
      }, 120);
  }

  function buildCheckoutPayload() {
    const quote = calculateQuote();
    const payload = {
      servicePath: clone(
        state.activeLeafPathLabels.length
          ? state.activeLeafPathLabels
          : state.pathLabels,
      ),
      selectedService: selectedServiceName(),
      selectedSlot: clone(state.selectedSlot),
      package: clone(state.package),
      eventDetails: clone(state.eventDetails),
      printCart: clone(state.printCart),
      quote,
      discountClaim: clone(state.discountClaim),
      membershipTier: state.membershipTier,
      accountChoice: state.accountChoice,
      agreement: {
        accepted: state.termsAccepted,
        acceptedAt: state.termsAcceptedAt,
        version: pricing.terms?.version,
        documentId: pricing.terms?.documentId,
        checkoutNotice: pricing.terms?.checkoutNotice,
      },
      checkoutHold: clone(state.checkoutHold),
    };
    if (state.accountChoice === "guest" && state.customerContact.email) {
      payload.guest = {
        email: state.customerContact.email,
        name: state.customerContact.name || "Guest Customer",
      };
    }
    return payload;
  }
  function validateCheckoutPayload() {
    if (!canStartCheckout())
      throw new Error("Online payment is unavailable. Request an EVS quote instead.");
    if (!state.termsAccepted || !state.termsAcceptedAt)
      throw new Error("Accept the identified EVS Terms version before continuing to payment.");
    if (!state.selectedSlot)
      throw new Error("Select a booking date and time before payment.");
    if (!state.pathLabels.length)
      throw new Error("Select a final EVS service before payment.");
    if (state.accountChoice === "guest") {
      if (!state.customerContact.name.trim())
        throw new Error("Guest name is required.");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(state.customerContact.email))
        throw new Error("A valid guest email is required.");
    } else if (!api()?.getSession?.()?.access_token) {
      saveBookingDraft();
      throw new Error(
        "Login or signup is required before payment for Free Portal or paid membership checkout.",
      );
    }
  }
  async function ensureStripe() {
    const client = api();
    if (!client?.config?.stripePublishableKey || client.config.stripeMode !== "test")
      throw new Error("Stripe sandbox publishable key is not configured.");
    if (!window.Stripe)
      throw new Error(
        "Stripe.js did not load. Check the browser connection and retry.",
      );
    if (!stripeCheckout.stripe)
      stripeCheckout.stripe = window.Stripe(client.config.stripePublishableKey);
    return stripeCheckout.stripe;
  }
  function queueStripePaymentElementMount() {
    if (!state.stripeIntent?.clientSecret) return;
    window.setTimeout(() => {
      mountStripePaymentElement().catch((error) => {
        state.checkoutStatus = "error";
        state.checkoutMessage =
          error.message || "Unable to load Stripe Payment Element.";
        render({ preserveScroll: true });
      });
    }, 0);
  }
  async function mountStripePaymentElement() {
    const mount = document.querySelector("[data-stripe-payment-element]");
    if (!mount || !state.stripeIntent?.clientSecret) return;
    if (
      stripeCheckout.mounted &&
      stripeCheckout.clientSecret === state.stripeIntent.clientSecret
    )
      return;
    const stripe = await ensureStripe();
    stripeCheckout.elements = stripe.elements({
      clientSecret: state.stripeIntent.clientSecret,
      appearance: {
        theme: "night",
        variables: {
          colorPrimary: "#7dd3fc",
          colorBackground: "#101827",
          colorText: "#f8fafc",
          borderRadius: "14px",
        },
      },
    });
    stripeCheckout.paymentElement = stripeCheckout.elements.create("payment", {
      layout: "tabs",
    });
    stripeCheckout.paymentElement.mount(mount);
    stripeCheckout.clientSecret = state.stripeIntent.clientSecret;
    stripeCheckout.mounted = true;
  }
  async function createStripeCheckoutIntent() {
    if (state.checkoutStatus === "submitting") return;
    try {
      validateCheckoutPayload();
    } catch (error) {
      state.checkoutStatus = "error";
      state.checkoutMessage = error.message || "Checkout validation failed.";
      render({ preserveScroll: true });
      if (
        state.accountChoice !== "guest" &&
        !api()?.getSession?.()?.access_token
      )
        window.setTimeout(() => {
          window.location.href = authReturnUrl();
        }, 700);
      return;
    }
    const client = api();
    if (!client?.functionRequest) {
      state.checkoutStatus = "error";
      state.checkoutMessage = "Supabase checkout function is not configured.";
      render({ preserveScroll: true });
      return;
    }
    state.checkoutStatus = "submitting";
    state.checkoutMessage =
      "Creating secure Stripe sandbox checkout. Backend recalculates the amount due today.";
    state.checkoutResult = null;
    state.paymentConfirmation = null;
    render({ preserveScroll: true });
    try {
      const payload = buildCheckoutPayload();
      payload.idempotencyKey = crypto.randomUUID();
      const result = await client.functionRequest(
        "create-evs-checkout-intent",
        payload,
      );
      state.stripeIntent = {
        clientSecret: result.clientSecret,
        paymentIntentId: result.paymentIntentId,
        amountDueTodayCents: result.amountDueTodayCents,
        currency: result.currency,
        projectId: result.projectId,
        projectNumber: result.projectNumber,
        bookingId: result.bookingId,
        bookingNumber: result.bookingNumber,
        orderId: result.orderId,
        orderNumber: result.orderNumber,
        paymentId: result.paymentId,
        guestToken: result.guestToken || null,
        guestPortalUrl: result.guestPortalUrl || "",
        serverQuote: result.serverQuote || null,
      };
      state.checkoutStatus = "ready";
      state.checkoutMessage = `Secure payments powered by Stripe. Backend amount due today: ${formatMoney(result.amountDueTodayCents / 100)}.`;
      saveBookingDraft();
      render({ preserveScroll: true });
    } catch (error) {
      resetStripeCheckout();
      state.checkoutStatus = "error";
      state.checkoutMessage =
        error.message || "Unable to create Stripe sandbox checkout.";
      render({ preserveScroll: true });
    }
  }
  async function pollCheckoutStatus() {
    if (!state.stripeIntent?.paymentIntentId) return null;
    const client = api();
    const payload = {
      action: "checkout_status",
      paymentIntentId: state.stripeIntent.paymentIntentId,
    };
    if (state.stripeIntent.guestToken)
      payload.guestToken = state.stripeIntent.guestToken;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      try {
        const status = await client.functionRequest(
          "create-evs-checkout-intent",
          payload,
        );
        if (
          status?.order?.status === "paid" &&
          ["confirmed", "scheduling_attention_required"].includes(status?.booking?.status) &&
          status?.receipt
        )
          return status;
      } catch (_) {}
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return null;
  }
  async function submitStripePayment() {
    if (
      !state.stripeIntent?.clientSecret ||
      state.checkoutStatus === "processing"
    )
      return;
    try {
      await mountStripePaymentElement();
      if (!stripeCheckout.stripe || !stripeCheckout.elements)
        throw new Error("Stripe Payment Element is not ready yet.");
      state.checkoutStatus = "processing";
      state.checkoutMessage =
        "Payment Processing. Waiting for Stripe sandbox confirmation…";
      const { error, paymentIntent } =
        await stripeCheckout.stripe.confirmPayment({
          elements: stripeCheckout.elements,
          confirmParams: {
            return_url: `${location.origin}${location.pathname}?payment=return`,
          },
          redirect: "if_required",
        });
      if (error)
        throw new Error(error.message || "Stripe sandbox payment failed.");
      state.paymentConfirmation = paymentIntent || null;
      state.checkoutStatus = "processing";
      state.checkoutMessage =
        "Payment received and being confirmed. The backend webhook remains the authority.";
      render({ preserveScroll: true });
      const backendStatus = await pollCheckoutStatus();
      if (backendStatus) {
        state.checkoutStatus = "created";
        state.checkoutMessage =
          "Stripe webhook confirmed payment and updated the EVS booking.";
        state.checkoutResult = {
          heading: "Payment confirmed by webhook",
          message: `Booking ${backendStatus.booking?.status || "confirmed"}; order ${backendStatus.order?.status || "paid"}.`,
          receiptNumber: backendStatus.receipt?.receiptNumber || "",
          guestPortalUrl:
            backendStatus.guestPortalUrl ||
            state.stripeIntent.guestPortalUrl ||
            "",
        };
      } else {
        state.checkoutStatus = "processing";
        state.checkoutResult = {
          heading: "Payment received and being confirmed",
          message:
            "Stripe accepted the sandbox payment. Refresh the portal/status after the webhook finishes.",
        };
      }
      render({ preserveScroll: true });
    } catch (error) {
      state.checkoutStatus = "error";
      state.checkoutMessage =
        error.message ||
        "Stripe sandbox payment failed. Booking remains pending.";
      render({ preserveScroll: true });
    }
  }
  function openTerms() {
    if (!termsModal) return;
    termsModal.hidden = false;
    window.requestAnimationFrame(() => termsModal.classList.add("is-visible"));
    window.setTimeout(
      () => termsModal.querySelector("[data-terms-close]")?.focus(),
      80,
    );
  }
  function closeTerms() {
    if (!termsModal) return;
    termsModal.classList.remove("is-visible");
    window.setTimeout(() => {
      termsModal.hidden = true;
    }, 180);
  }
  function startLocalHold(slot) {
    resetStripeCheckout();
    const now = Date.now();
    state.checkoutHold = {
      id: `HOLD-${now}`,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 15 * 60000).toISOString(),
      graceExpiresAt: new Date(now + 20 * 60000).toISOString(),
      maxTotalMinutes: 20,
      slot: clone(slot),
      source: "browser-local",
    };
    if (api() && api().config?.mode !== "production") {
      api()
        .post("/api/booking-holds", {
          start: slot.start,
          end: slot.end,
          projectId: state.checkoutResult?.projectId || "EVS-DEV",
        })
        .then((result) => {
          if (result.hold)
            state.checkoutHold = {
              ...state.checkoutHold,
              ...result.hold,
              source: "local-backend",
            };
        })
        .catch(() => {
          /* browser-local hold remains valid for offline preview */
        });
    }
  }
  function mutatePrint(productId, delta) {
    const next = Math.max(0, Number(state.printCart[productId] || 0) + delta);
    if (next === 0) delete state.printCart[productId];
    else state.printCart[productId] = next;
  }
  function bindEvents() {
    window.addEventListener("utu:evs-path-state", (event) =>
      handlePathState(event.detail || {}),
    );
    document.addEventListener("change", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target instanceof HTMLInputElement && target.matches("[data-terms-accept]")) {
        resetStripeCheckout();
        state.termsAccepted = target.checked;
        state.termsAcceptedAt = target.checked ? new Date().toISOString() : "";
        state.checkoutStatus = "idle";
        state.checkoutMessage = "";
        render();
      }
      if (target.matches("[data-package-field]")) {
        const field = target.getAttribute("data-package-field");
        if (field && field in state.package) {
          resetStripeCheckout();
          state.package[field] = target.value;
          render({ preserveScroll: true });
        }
      }
      if (target.matches("[data-addon-choice]")) {
        resetStripeCheckout();
        const checkboxes = [
          ...document.querySelectorAll("[data-addon-choice]"),
        ];
        state.package.addOns = checkboxes
          .filter((checkbox) => checkbox.checked)
          .map((checkbox) => checkbox.value);
        render({ preserveScroll: true });
      }
      if (target.matches("[data-availability-source]")) {
        state.availabilityMode = availability.setMode(target.value);
        state.selectedDate = null;
        state.selectedSlot = null;
        refreshAvailability({ preserveScroll: true });
      }
      if (target.matches("[data-membership-tier]")) {
        const tier = target.value;
        if (tier === "free_portal") requireAccount("free_portal");
        else requireAccount("paid_membership", tier);
      }
      if (target.matches("[data-event-field]")) {
        const field = target.getAttribute("data-event-field");
        if (field && field in state.eventDetails) {
          resetStripeCheckout();
          state.eventDetails[field] = target.value;
          render({ preserveScroll: true });
        }
      }
    });
    document.addEventListener("input", (event) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.matches("[data-custom-requests]")
      )
        state.package.customRequests = target.value;
      if (
        target instanceof HTMLInputElement &&
        target.matches("[data-checkout-name]")
      ) {
        resetStripeCheckout();
        state.customerContact.name = target.value;
      }
      if (
        target instanceof HTMLInputElement &&
        target.matches("[data-checkout-email]")
      ) {
        resetStripeCheckout();
        state.customerContact.email = target.value.trim();
      }
      if (
        target instanceof HTMLElement &&
        target.matches("[data-event-field]")
      ) {
        const field = target.getAttribute("data-event-field");
        if (field && field in state.eventDetails)
          state.eventDetails[field] = target.value;
      }
    });
    document.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const day = target.closest("[data-calendar-day]");
      if (day instanceof HTMLElement) {
        resetStripeCheckout();
        state.selectedDate = day.dataset.date || null;
        state.selectedSlot = null;
        state.checkoutHold = null;
        render({ preserveScroll: true });
        return;
      }
      if (target.closest("[data-calendar-next]")) {
        if (state.calendarMonthOffset < availability.normalBookingMonths - 1) {
          state.calendarMonthOffset += 1;
          state.selectedDate = null;
          state.selectedSlot = null;
          refreshAvailability({ preserveScroll: true });
        }
        return;
      }
      if (target.closest("[data-calendar-prev]")) {
        if (state.calendarMonthOffset > 0) {
          state.calendarMonthOffset -= 1;
          state.selectedDate = null;
          state.selectedSlot = null;
          refreshAvailability({ preserveScroll: true });
        }
        return;
      }
      const slotButton = target.closest("[data-slot-index]");
      if (slotButton instanceof HTMLButtonElement) {
        const index = Number(slotButton.dataset.slotIndex);
        const slot = state.availabilitySlots[index];
        if (!slot || slot.status === "unavailable") return;
        state.selectedSlot = clone(slot);
        startLocalHold(slot);
        render({ preserveScroll: true });
        return;
      }
      const printProduct = target.closest("[data-print-product]");
      if (printProduct instanceof HTMLElement) {
        resetStripeCheckout();
        mutatePrint(printProduct.dataset.printProduct, 1);
        render({ preserveScroll: true });
        return;
      }
      const printInc = target.closest("[data-print-increment]");
      if (printInc instanceof HTMLElement) {
        resetStripeCheckout();
        mutatePrint(printInc.dataset.printIncrement, 1);
        render({ preserveScroll: true });
        return;
      }
      const printDec = target.closest("[data-print-decrement]");
      if (printDec instanceof HTMLElement) {
        resetStripeCheckout();
        mutatePrint(printDec.dataset.printDecrement, -1);
        render({ preserveScroll: true });
        return;
      }
      const printRemove = target.closest("[data-print-remove]");
      if (printRemove instanceof HTMLElement) {
        resetStripeCheckout();
        delete state.printCart[printRemove.dataset.printRemove];
        render({ preserveScroll: true });
        return;
      }
      const accountChoice = target.closest("[data-account-choice]");
      if (accountChoice instanceof HTMLElement) {
        requireAccount(accountChoice.dataset.accountChoice || "guest");
        return;
      }
      if (target.closest("[data-claim-free-discount]")) {
        requireAccount("free_portal");
        return;
      }
      if (target.closest("[data-terms-open]")) {
        openTerms();
        return;
      }
      if (target.closest("[data-terms-close]")) {
        closeTerms();
        return;
      }
      if (target.closest("[data-create-stripe-intent]")) {
        createStripeCheckoutIntent();
        return;
      }
      if (target.closest("[data-stripe-checkout-submit]")) {
        submitStripePayment();
        return;
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && termsModal && !termsModal.hidden)
        closeTerms();
    });
  }
  function boot() {
    createPanel();
    createTermsModal();
    restoreBookingDraftIfNeeded();
    bindEvents();
    render();
    if (state.inEvsPath && state.isLeaf)
      refreshAvailability({ preserveScroll: true });
  }
  window.UtuEvsBookingBuilder = Object.freeze({
    getState: () => clone(state),
    getQuote: () => clone(calculateQuote()),
    refreshAvailability,
    reset: () => {
      resetState();
      render();
    },
    apiContract: availability.contract.futureApi,
  });
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();
