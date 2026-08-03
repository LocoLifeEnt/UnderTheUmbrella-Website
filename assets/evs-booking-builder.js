(() => {
  const CATALOG_VERSION = "evs-launch-v1";
  const CATALOG_FUNCTION = "evs-catalog-preview";
  const CHECKOUT_FUNCTION = "create-evs-checkout-intent";
  const STORAGE_KEY = "utu-evs-booking-v1";
  const DOCS_BASE = "../assets/docs/evs/";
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
    contact: { name: "", email: "" },
    slot: null,
    calendar: {
      status: "idle",
      mode: "",
      message: "",
      monthOffset: 0,
      slots: [],
      selectedDate: "",
      requestId: 0,
    },
    agreementsAccepted: false,
    releaseOptIn: false,
    idempotencyKey: "",
    quoteStatus: "idle",
    quoteMessage: "",
    quote: null,
    submit: { status: "idle", message: "", result: null, reasons: [], statusCheck: "" },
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

  function newIdempotencyKey() {
    const random =
      window.crypto?.randomUUID?.() ||
      `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    return `evs-web-${random}`.slice(0, 200);
  }

  /* ------------------------------------------------------------------ */
  /* Session-state preservation (back / refresh safe)                    */
  /* ------------------------------------------------------------------ */

  function persistState() {
    try {
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          department: state.department,
          category: state.category,
          serviceName: state.serviceName,
          offerKey: state.offerKey,
          baseQuantity: state.baseQuantity,
          addOns: state.addOns,
          printItems: state.printItems,
          contact: state.contact,
          slot: state.slot,
          selectedDate: state.calendar.selectedDate,
          monthOffset: state.calendar.monthOffset,
          releaseOptIn: state.releaseOptIn,
          idempotencyKey: state.idempotencyKey,
        }),
      );
    } catch (_) {
      /* sessionStorage may be unavailable; the flow still works. */
    }
  }

  function restoreState() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "null");
      if (!saved || typeof saved !== "object") return;
      state.department = String(saved.department || "");
      state.category = String(saved.category || "");
      state.serviceName = String(saved.serviceName || "");
      state.offerKey = String(saved.offerKey || "");
      state.baseQuantity = Number(saved.baseQuantity) || 1;
      state.addOns =
        saved.addOns && typeof saved.addOns === "object" ? saved.addOns : {};
      state.printItems =
        saved.printItems && typeof saved.printItems === "object"
          ? saved.printItems
          : {};
      state.contact = {
        name: String(saved.contact?.name || ""),
        email: String(saved.contact?.email || ""),
      };
      state.slot = saved.slot && typeof saved.slot === "object" ? saved.slot : null;
      state.calendar.selectedDate = String(saved.selectedDate || "");
      state.calendar.monthOffset = Number.isInteger(saved.monthOffset)
        ? Math.min(Math.max(saved.monthOffset, 0), 3)
        : 0;
      state.releaseOptIn = saved.releaseOptIn === true;
      state.idempotencyKey = String(saved.idempotencyKey || "");
    } catch (_) {
      /* corrupt state is ignored */
    }
  }

  function clampSelectionsToCatalog() {
    const offerKeys = new Set(state.catalog.offers.map((o) => o.offer_key));
    if (state.offerKey && !offerKeys.has(state.offerKey)) state.offerKey = "";
    const addOnKeys = new Set(state.catalog.addOns.map((a) => a.add_on_key));
    Object.keys(state.addOns).forEach((key) => {
      const qty = Number(state.addOns[key]);
      if (!addOnKeys.has(key)) delete state.addOns[key];
      else state.addOns[key] = Math.min(Math.max(Math.floor(qty) || 1, 1), 100);
    });
    const printKeys = new Set(
      state.catalog.printProducts.map((p) => p.product_key),
    );
    Object.keys(state.printItems).forEach((key) => {
      const qty = Number(state.printItems[key]);
      if (!printKeys.has(key)) delete state.printItems[key];
      else state.printItems[key] = Math.min(Math.max(Math.floor(qty) || 1, 1), 100);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Catalog helpers                                                     */
  /* ------------------------------------------------------------------ */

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

  async function edgeRequest(functionName, body, signal) {
    const client = window.UdaApi;
    if (!client?.functionRequest)
      throw new Error("The EVS catalog service is not configured.");
    return client.functionRequest(functionName, body, { signal });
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

  function hasPrintSelection() {
    return Object.keys(state.printItems).length > 0;
  }

  /* ------------------------------------------------------------------ */
  /* Agreement mapping (assets/docs/evs legal manifest)                  */
  /* ------------------------------------------------------------------ */

  function applicableAgreements() {
    const docs = [
      {
        file: "01_EVS_General_Terms_of_Service.pdf",
        title: "EVS General Terms of Service",
        note: "Bookings, payments, schedules, revisions, delivery, rights, and disputes.",
      },
      {
        file: "11_EVS_Privacy_Policy.pdf",
        title: "EVS Privacy Policy",
        note: "How customer and project information is collected, used, and retained.",
      },
    ];
    if (state.department === "Photography") {
      docs.push(
        state.category === "Events"
          ? {
              file: "03_EVS_Event_Photography_Agreement.pdf",
              title: "EVS Event Photography Agreement",
              note: "Weddings, birthdays, corporate, church, concerts, and live events.",
            }
          : {
              file: "02_EVS_Photography_Agreement.pdf",
              title: "EVS Photography Agreement",
              note: "Portrait, commercial, and specialty photography services.",
            },
      );
    }
    if (state.department === "Videography") {
      docs.push({
        file: "04_EVS_Videography_Agreement.pdf",
        title: "EVS Videography Agreement",
        note: "Video production, event coverage, entertainment, business, and editing.",
      });
    }
    if (state.department === "Graphic Design") {
      docs.push(
        state.category === "Artwork" && /^custom\s/i.test(state.serviceName)
          ? {
              file: "06_EVS_Custom_Artwork_Agreement.pdf",
              title: "EVS Custom Artwork Agreement",
              note: "Commissioned physical and digital artwork.",
            }
          : {
              file: "05_EVS_Graphic_Design_and_Photo_Editing_Agreement.pdf",
              title: "EVS Graphic Design & Photo Editing Agreement",
              note: "Design, photo editing, covers, identity work, and digital artwork.",
            },
      );
    }
    if (hasPrintSelection()) {
      docs.push({
        file: "07_EVS_Print_and_Specialty_Production_Agreement.pdf",
        title: "EVS Print & Specialty Production Agreement",
        note: "Prints, books, posters, cards, finishing, and specialty products.",
      });
    }
    if (
      (state.department === "Photography" && state.category === "Commercial") ||
      (state.department === "Videography" && state.category === "Business")
    ) {
      docs.push({
        file: "09_EVS_Commercial_Use_License_Addendum.pdf",
        title: "EVS Commercial Use License Addendum",
        note: "Additional rights for advertising, sponsors, publication, merchandise, and paid media.",
      });
    }
    return docs;
  }

  /* ------------------------------------------------------------------ */
  /* Availability calendar                                               */
  /* ------------------------------------------------------------------ */

  function availabilityAdapter() {
    return window.UtuAvailabilityAdapter || null;
  }

  async function loadAvailability(monthOffset = state.calendar.monthOffset) {
    const adapter = availabilityAdapter();
    const requestId = state.calendar.requestId + 1;
    state.calendar.requestId = requestId;
    if (!adapter) {
      state.calendar.status = "error";
      state.calendar.message =
        "The scheduling service did not load. You can still request a quote by email.";
      render();
      return;
    }
    state.calendar.status = "loading";
    state.calendar.monthOffset = monthOffset;
    render();
    try {
      const start = adapter.monthStart(monthOffset);
      const end = adapter.monthEnd(monthOffset);
      const days = adapter.daysBetweenInclusive(start, end);
      const result = await adapter.getAvailability({
        start: adapter.ymd(start),
        days,
      });
      if (requestId !== state.calendar.requestId) return;
      state.calendar.status = "ready";
      state.calendar.mode = result.mode || "";
      state.calendar.message = result.message || "";
      state.calendar.slots = Array.isArray(result.slots) ? result.slots : [];
      if (
        state.slot &&
        !state.calendar.slots.some(
          (slot) => slot.start === state.slot.start && slot.status !== "unavailable",
        ) &&
        state.calendar.mode !== "unavailable"
      ) {
        state.slot = null;
      }
      persistState();
      render();
    } catch (error) {
      if (requestId !== state.calendar.requestId) return;
      state.calendar.status = "error";
      state.calendar.message =
        error?.message || "Availability could not be loaded.";
      render();
    }
  }

  function slotsByDate() {
    const map = new Map();
    (state.calendar.slots || []).forEach((slot) => {
      if (!map.has(slot.date)) map.set(slot.date, []);
      map.get(slot.date).push(slot);
    });
    return map;
  }

  function slotTimeLabel(slot) {
    const match = /T(\d{2}):(\d{2})/.exec(slot.start || "");
    if (!match) return slot.start || "";
    const hour = Number(match[1]);
    const suffix = hour >= 12 ? "PM" : "AM";
    const display = hour % 12 === 0 ? 12 : hour % 12;
    return `${display}:${match[2]} ${suffix} CT`;
  }

  function renderCalendar() {
    const adapter = availabilityAdapter();
    const calendar = state.calendar;
    const headingId = "catalog-schedule-title";
    if (calendar.status === "idle" || calendar.status === "loading")
      return `<section class="builder-card catalog-section" aria-labelledby="${headingId}">
        <div class="builder-card-heading"><h2 id="${headingId}"><span class="step-number">5</span> Pick a date &amp; time</h2><span>Loading availability…</span></div>
        <div class="skeleton-block" aria-hidden="true"></div>
      </section>`;
    if (calendar.status === "error")
      return `<section class="builder-card catalog-section" aria-labelledby="${headingId}">
        <div class="builder-card-heading"><h2 id="${headingId}"><span class="step-number">5</span> Pick a date &amp; time</h2><span>Unavailable</span></div>
        <p class="builder-warning">${escapeHtml(calendar.message)}</p>
        <p class="builder-help">You can request scheduling help from <a href="mailto:booking@underdaumbrella.com">booking@underdaumbrella.com</a>.</p>
        <button class="offer-button secondary" type="button" data-calendar-retry>Retry availability</button>
      </section>`;
    if (calendar.mode === "unavailable")
      return `<section class="builder-card catalog-section" aria-labelledby="${headingId}">
        <div class="builder-card-heading"><h2 id="${headingId}"><span class="step-number">5</span> Pick a date &amp; time</h2><span>Not published</span></div>
        <p class="builder-help">${escapeHtml(calendar.message || "Online availability is not published yet.")}</p>
        <p class="builder-help">Request scheduling help from <a href="mailto:booking@underdaumbrella.com">booking@underdaumbrella.com</a> and we will confirm a time in writing.</p>
      </section>`;

    const monthOffset = calendar.monthOffset;
    const start = adapter.monthStart(monthOffset);
    const end = adapter.monthEnd(monthOffset);
    const byDate = slotsByDate();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const maxOffset = Number(adapter.normalBookingMonths || 3);
    const monthLabel = start.toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
    });
    const weekdayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const blanks = Array.from({ length: start.getDay() }, () => null);
    const days = [];
    for (let cursor = new Date(start); cursor <= end; cursor.setDate(cursor.getDate() + 1)) {
      days.push(new Date(cursor));
    }
    const cells = [...blanks, ...days]
      .map((day) => {
        if (!day) return '<span class="cal-cell cal-cell--blank" aria-hidden="true"></span>';
        const dateKey = adapter.ymd(day);
        const daySlots = byDate.get(dateKey) || [];
        const status = adapter.statusForDay(daySlots);
        const isPast = day < today;
        const selectable = !isPast && status !== "unavailable";
        const selected = calendar.selectedDate === dateKey;
        const statusLabel =
          status === "available"
            ? "bookable"
            : status === "approval_required"
              ? "needs owner approval"
              : "unavailable";
        return `<button type="button" class="cal-cell cal-cell--${status}${selected ? " is-selected" : ""}" data-calendar-day="${escapeHtml(dateKey)}" ${selectable ? "" : "disabled"} aria-pressed="${selected}" aria-label="${escapeHtml(day.toLocaleDateString("en-US", { month: "long", day: "numeric" }))}: ${isPast ? "past" : statusLabel}">${day.getDate()}</button>`;
      })
      .join("");

    const selectedDateSlots = calendar.selectedDate
      ? byDate.get(calendar.selectedDate) || []
      : [];
    const slotList = calendar.selectedDate
      ? `<div class="cal-slot-list" role="group" aria-label="Times on ${escapeHtml(calendar.selectedDate)}">${selectedDateSlots
          .map((slot) => {
            const selectable = slot.status !== "unavailable";
            const selected = state.slot?.start === slot.start;
            const badge =
              slot.status === "approval_required"
                ? '<span class="catalog-badge catalog-badge--approval">Approval</span>'
                : slot.status === "available"
                  ? '<span class="catalog-badge catalog-badge--launch">Bookable</span>'
                  : "";
            return `<button type="button" class="cal-slot${selected ? " is-selected" : ""}" data-calendar-slot="${escapeHtml(slot.start)}" ${selectable ? "" : "disabled"} aria-pressed="${selected}">
              <span>${escapeHtml(slotTimeLabel(slot))}</span>${badge}
            </button>`;
          })
          .join("")}</div>${
          state.slot?.status === "approval_required"
            ? '<p class="catalog-manual-note">This time needs owner approval. Your booking stays a request until written approval and the booking retainer are completed.</p>'
            : ""
        }${
          state.slot?.noticeClass === "early_booking" || state.slot?.noticeClass === "same_day"
            ? '<p class="catalog-manual-note">Early booking inside 7 business days may require approval and an early-booking fee.</p>'
            : ""
        }`
      : '<p class="builder-help">Select a green or yellow day to see times.</p>';

    return `<section class="builder-card catalog-section" aria-labelledby="${headingId}">
      <div class="builder-card-heading"><h2 id="${headingId}"><span class="step-number">5</span> Pick a date &amp; time</h2><span>${escapeHtml(monthLabel)} · ${escapeHtml(state.calendar.mode === "mock" ? "prototype availability" : "live availability")}</span></div>
      <p class="builder-help">Green days are bookable. Yellow days need owner approval first. Red days are unavailable and cannot be selected. Times are shown in Central Time.</p>
      <div class="cal-legend" aria-label="Calendar legend">
        <span><i class="cal-dot cal-dot--available" aria-hidden="true"></i>Green — bookable</span>
        <span><i class="cal-dot cal-dot--approval" aria-hidden="true"></i>Yellow — owner approval</span>
        <span><i class="cal-dot cal-dot--unavailable" aria-hidden="true"></i>Red — unavailable</span>
      </div>
      <div class="cal-nav">
        <button class="offer-button secondary" type="button" data-calendar-prev ${monthOffset <= 0 ? "disabled" : ""} aria-label="Previous month">‹ Prev</button>
        <strong aria-live="polite">${escapeHtml(monthLabel)}</strong>
        <button class="offer-button secondary" type="button" data-calendar-next ${monthOffset >= maxOffset ? "disabled" : ""} aria-label="Next month">Next ›</button>
      </div>
      <div class="cal-grid" role="grid" aria-label="${escapeHtml(monthLabel)} availability">
        ${weekdayNames.map((name) => `<span class="cal-weekday" aria-hidden="true">${name}</span>`).join("")}
        ${cells}
      </div>
      ${calendar.message ? `<p class="builder-help">${escapeHtml(calendar.message)}</p>` : ""}
      ${slotList}
    </section>`;
  }

  /* ------------------------------------------------------------------ */
  /* Contact / account                                                   */
  /* ------------------------------------------------------------------ */

  function signedInSession() {
    try {
      const session = window.UdaApi?.getSession?.();
      return session?.user?.email ? session : null;
    } catch (_) {
      return null;
    }
  }

  function accountChoice() {
    return signedInSession() ? "free_portal" : "guest";
  }

  function contactEmail() {
    return signedInSession()?.user?.email || state.contact.email.trim();
  }

  function contactReady() {
    const email = contactEmail();
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    if (signedInSession()) return emailOk;
    return emailOk && state.contact.name.trim().length >= 2;
  }

  function renderContact() {
    const session = signedInSession();
    const signedInCard = session
      ? `<p class="builder-help">Booking as <strong>${escapeHtml(session.user.email)}</strong> with your free customer portal account. <a href="auth.html">Switch account</a></p>
         <label class="builder-field"><span>Contact name</span><input type="text" autocomplete="name" value="${escapeHtml(state.contact.name)}" data-contact-field="name" placeholder="Your name" /></label>`
      : `<p class="builder-help">Checkout runs as a guest with a secure, expiring delivery link — or <a href="auth.html?return=checkout">log in / create a free portal account</a> first.</p>
         <div class="catalog-select-grid catalog-select-grid--two">
           <label class="builder-field"><span>Full name</span><input type="text" autocomplete="name" required value="${escapeHtml(state.contact.name)}" data-contact-field="name" placeholder="Your name" /></label>
           <label class="builder-field"><span>Email</span><input type="email" autocomplete="email" required value="${escapeHtml(state.contact.email)}" data-contact-field="email" placeholder="email@example.com" /></label>
         </div>`;
    return `<section class="builder-card catalog-section" aria-labelledby="catalog-contact-title">
      <div class="builder-card-heading"><h2 id="catalog-contact-title"><span class="step-number">6</span> Your details</h2><span>${session ? "Portal account" : "Guest checkout"}</span></div>
      ${signedInCard}
      <p class="builder-help">Required booking emails come from booking@underdaumbrella.com. Marketing emails stay optional and separate.</p>
    </section>`;
  }

  /* ------------------------------------------------------------------ */
  /* Agreements                                                          */
  /* ------------------------------------------------------------------ */

  function renderAgreements() {
    const docs = applicableAgreements();
    const docRows = docs
      .map(
        (doc) => `<li>
          <span><strong>${escapeHtml(doc.title)}</strong><small>${escapeHtml(doc.note)}</small></span>
          <span class="agreement-links">
            <a href="${DOCS_BASE}${escapeHtml(doc.file)}" target="_blank" rel="noopener">Open</a>
            <a href="${DOCS_BASE}${escapeHtml(doc.file)}" download>Download</a>
          </span>
        </li>`,
      )
      .join("");
    return `<section class="builder-card catalog-section" aria-labelledby="catalog-agreements-title">
      <div class="builder-card-heading"><h2 id="catalog-agreements-title"><span class="step-number">7</span> Agreements</h2><span>Review before accepting</span></div>
      <p class="builder-help">The agreement tied to your accepted order controls. Service-specific terms supplement the General Terms of Service. These links open the current PDFs in a new tab.</p>
      <ul class="agreement-list">${docRows}</ul>
      <label class="agreement-accept"><input type="checkbox" data-agreements-accept ${state.agreementsAccepted ? "checked" : ""} />
        <span>I have opened and accept the ${docs.length} agreement${docs.length === 1 ? "" : "s"} listed above for this booking.</span>
      </label>
      <div class="release-card">
        <h3>Model &amp; Property Release <span class="catalog-badge">Optional</span></h3>
        <p class="builder-help">Normal full-price work does not include an identifiable advertising release. Any public use of a likeness or property needs this separate, affirmative permission. It is never preselected.
          <a href="${DOCS_BASE}10_EVS_Model_and_Property_Release.pdf" target="_blank" rel="noopener">Open release</a> ·
          <a href="${DOCS_BASE}10_EVS_Model_and_Property_Release.pdf" download>Download</a>
        </p>
        <label class="agreement-accept"><input type="checkbox" data-release-optin ${state.releaseOptIn ? "checked" : ""} />
          <span>I also agree to the optional Model &amp; Property Release.</span>
        </label>
      </div>
      <p class="builder-help">Questions before accepting? Email <a href="mailto:legal@underdaumbrella.com">legal@underdaumbrella.com</a>. More answers live in the <a href="evs-faq.html">EVS FAQ</a> and the <a href="evs-legal.html">EVS Legal Center</a>.</p>
    </section>`;
  }

  /* ------------------------------------------------------------------ */
  /* Section renderers (service path, offers, add-ons, prints)           */
  /* ------------------------------------------------------------------ */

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
      <div class="builder-card-heading"><h2 id="catalog-path-title"><span class="step-number">1</span> Choose a service</h2><span>Department → category → service → offer</span></div>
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
      <div class="builder-card-heading"><h2 id="catalog-offers-title"><span class="step-number">2</span> Offers</h2><span>${offers.length} workbook option${offers.length === 1 ? "" : "s"}</span></div>
      <div class="catalog-offer-grid">${offers
        .map((offer) => {
          const selected = offer.offer_key === state.offerKey;
          const price = priceLabel(offer, "base_price_cents");
          return `<label class="catalog-offer-card ${selected ? "is-selected" : ""}">
            <input type="radio" name="evs-offer" value="${escapeHtml(offer.offer_key)}" data-offer-choice ${selected ? "checked" : ""} />
            <span class="catalog-choice-heading"><strong>${escapeHtml(offer.offer_name)}</strong><span>${escapeHtml(price)}</span></span>
            <span class="catalog-badge-row">${pricingBadge(offer)}${approvalBadge(offer)}</span>
            <span class="catalog-detail"><b>${escapeHtml(offer.duration_unit)}</b> · ${escapeHtml(offer.included_deliverables)}</span>
            <span class="catalog-detail">Turnaround: ${escapeHtml(offer.turnaround)} · Retainer: ${escapeHtml(offer.retainer_rule)} · Revisions: ${escapeHtml(offer.non_member_revisions)} (${escapeHtml(offer.member_revisions)} for members)</span>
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
      <div class="builder-card-heading"><h2 id="catalog-addons-title"><span class="step-number">3</span> Relevant add-ons</h2><span>Scoped to this path</span></div>
      <p class="builder-help">Cross-service photo/design options stay in this booking path. Work already included in your package is never charged twice. Manual items stop automatic checkout and become quote requests.</p>
      <div class="catalog-choice-list">${addOns
        .map((addOn) => {
          const quantity = state.addOns[addOn.add_on_key] || 0;
          return `<div class="catalog-choice-row ${quantity ? "is-selected" : ""}">
            <label><input type="checkbox" value="${escapeHtml(addOn.add_on_key)}" data-addon-choice ${quantity ? "checked" : ""} /><span><strong>${escapeHtml(addOn.display_name)}</strong><small>${escapeHtml(addOnAmount(addOn))} · ${escapeHtml(addOn.pricing_mode)} · ${escapeHtml(addOn.eligibility)}</small><small>${escapeHtml(addOn.rule_text)}</small></span></label>
            <span class="catalog-badge-row">${approvalBadge(addOn)}${addOn.membership_discount_eligible ? '<span class="catalog-badge catalog-badge--launch">Member eligible</span>' : ""}</span>
            ${quantity ? `<label class="catalog-inline-quantity"><span>Qty</span><input type="number" min="1" max="100" step="1" value="${quantity}" data-addon-quantity="${escapeHtml(addOn.add_on_key)}" /></label>` : ""}
          </div>`;
        })
        .join("")}</div>
    </section>`;
  }

  function renderBundleSuggestions(prints) {
    const packages = prints.filter(
      (product) => product.product_type === "Print Package",
    );
    const individualSelected = Object.keys(state.printItems).some((key) =>
      key.startsWith("photo-print-"),
    );
    if (!packages.length || !individualSelected) return "";
    return `<div class="bundle-hint" role="note">
      <strong>Bundle suggestion:</strong> you selected individual prints. These workbook packages combine popular sizes for less:
      <ul>${packages
        .map(
          (pack) =>
            `<li><b>${escapeHtml(pack.size_or_package)}</b> — ${escapeHtml(formatCents(pack.customer_price_cents))} · ${escapeHtml(pack.production_note)}</li>`,
        )
        .join("")}</ul>
    </div>`;
  }

  function renderPrints() {
    const prints = relevantPrints();
    if (!prints.length)
      return `<section class="builder-card catalog-section" data-prints-section><div class="builder-card-heading"><h2><span class="step-number">4</span> Prints</h2><span>Not applicable</span></div><p class="builder-help">No workbook print products are shown for this service path. Videography services are delivered digitally.</p></section>`;
    const groups = unique(prints.map((product) => product.product_type));
    return `<section class="builder-card catalog-section" aria-labelledby="catalog-prints-title" data-prints-section>
      <div class="builder-card-heading"><h2 id="catalog-prints-title"><span class="step-number">4</span> Prints</h2><span>Optional workbook products</span></div>
      <p class="builder-help">Prices are the exact workbook amounts. Products marked manual approval or vendor check become quote requests instead of instant checkout. Prints are also reorderable later from your project portal.</p>
      ${renderBundleSuggestions(prints)}
      ${groups
        .map(
          (group) => `<details class="catalog-print-group" ${group === groups[0] ? "open" : ""}><summary>${escapeHtml(group)}</summary><div class="catalog-print-grid">${prints
            .filter((product) => product.product_type === group)
            .map((product) => {
              const quantity = state.printItems[product.product_key] || 0;
              return `<article class="catalog-print-card ${quantity ? "is-selected" : ""}">
                <label><input type="checkbox" value="${escapeHtml(product.product_key)}" data-print-choice ${quantity ? "checked" : ""} /><span><strong>${escapeHtml(product.size_or_package)}</strong><b>${escapeHtml(priceLabel(product, "customer_price_cents"))}</b></span></label>
                <span class="catalog-badge-row">${pricingBadge(product)}${product.manual_approval ? '<span class="catalog-badge catalog-badge--approval">Manual approval</span>' : '<span class="catalog-badge catalog-badge--launch">Auto</span>'}${product.membership_discount_eligible ? '<span class="catalog-badge catalog-badge--launch">Member 5%</span>' : ""}</span>
                <small>${escapeHtml(product.production_note)} · ${escapeHtml(product.checkout_mode)}</small>
                ${quantity ? `<label class="catalog-inline-quantity"><span>Qty</span><input type="number" min="1" max="100" step="1" value="${quantity}" data-print-quantity="${escapeHtml(product.product_key)}" /></label>` : ""}
              </article>`;
            })
            .join("")}</div></details>`,
        )
        .join("")}
      ${hasPrintSelection() ? `<p class="catalog-manual-note">Print orders are covered by the <a href="${DOCS_BASE}07_EVS_Print_and_Specialty_Production_Agreement.pdf" target="_blank" rel="noopener">EVS Print &amp; Specialty Production Agreement</a> — it is included in the acceptance list below.</p>` : ""}
    </section>`;
  }

  /* ------------------------------------------------------------------ */
  /* Server quote                                                        */
  /* ------------------------------------------------------------------ */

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
      return `<section class="builder-card catalog-quote-card" data-server-quote aria-live="polite"><div class="builder-card-heading"><h2>Server quote</h2><span>Calculating in integer cents</span></div><h3>${escapeHtml(heading)}</h3><div class="skeleton-block skeleton-block--tall" aria-hidden="true"></div><p class="builder-help">Requesting the canonical server quote…</p></section>`;
    if (state.quoteStatus === "error")
      return `<section class="builder-card catalog-quote-card" data-server-quote aria-live="polite"><div class="builder-card-heading"><h2>Server quote</h2><span>Unavailable</span></div><h3>${escapeHtml(heading)}</h3><p class="builder-warning">${escapeHtml(state.quoteMessage)}</p><button class="offer-button primary" type="button" data-refresh-quote>Retry server quote</button></section>`;
    if (!state.quote)
      return `<section class="builder-card catalog-quote-card" data-server-quote aria-live="polite"><div class="builder-card-heading"><h2>Server quote</h2><span>Required</span></div><h3>${escapeHtml(heading)}</h3><p class="builder-help">Choose an offer, then request a server quote. The browser never calculates totals.</p><button class="offer-button primary" type="button" data-refresh-quote>Request server quote</button></section>`;

    const quote = state.quote;
    const taxPending = quote.tax_status === "provider_required";
    const totalLabel = taxPending
      ? "Current server total (tax pending)"
      : "Server total";
    const retainerLabel = Number.isInteger(quote.retainer_bps)
      ? `Amount due today (${formatRate(quote.retainer_bps)} booking retainer)`
      : "Amount due today (booking retainer)";
    return `<section class="builder-card catalog-quote-card" data-server-quote aria-live="polite">
      <div class="builder-card-heading"><h2>Server quote</h2><span>${escapeHtml(quoteStatusLabel(quote))}</span></div>
      <h3>${escapeHtml(heading)}</h3>
      <div class="catalog-badge-row"><span class="catalog-badge">${escapeHtml(quote.catalog_version)}</span>${quote.requires_manual_quote ? '<span class="catalog-badge catalog-badge--approval">Manual approval</span>' : '<span class="catalog-badge catalog-badge--launch">Server calculated</span>'}${quote.membership_applied ? '<span class="catalog-badge catalog-badge--launch">Member discount applied</span>' : ""}</div>
      <div class="quote-lines" aria-label="Canonical server quote lines">${renderQuoteLines(quote)}
        <div><span>Subtotal</span><strong data-quote-subtotal>${formatCents(quote.subtotal_cents)}</strong></div>
        <div><span>Discount (highest eligible only — never stacked)</span><strong>−${formatCents(quote.discount_cents)}</strong></div>
        <div><span>Tax (estimate — finalized by the tax provider at checkout)</span><strong>${taxPending ? "Provider calculation required" : formatCents(quote.tax_cents)}</strong></div>
        <div class="quote-total"><span>${totalLabel}</span><strong data-quote-total>${formatCents(quote.total_cents)}</strong></div>
        <div><span>${retainerLabel}</span><strong data-quote-due>${formatCents(quote.amount_due_today_cents)}</strong></div>
        <div><span>Remaining balance (due before final delivery)</span><strong>${formatCents(quote.remaining_balance_cents)}</strong></div>
      </div>
      ${offer ? `<p class="builder-help">Turnaround: <strong>${escapeHtml(offer.turnaround)}</strong> · Retainer: ${escapeHtml(offer.retainer_rule)} of the total.</p>` : ""}
      ${quote.requires_manual_quote ? `<p class="catalog-manual-note">Automatic checkout is stopped for this selection. ${escapeHtml((quote.manual_reasons || []).join(" · ") || "This selection requires manual approval.")} Use “Request a manual quote” below — no payment is taken.</p>` : ""}
      ${taxPending ? '<p class="catalog-manual-note">Tax is not hard-coded in the browser or quote function. A trusted provider calculation is required before checkout.</p>' : ""}
      <p class="builder-help">Members save 10% on eligible service labor and 5% on eligible standard prints. Discounts never apply to taxes, shipping, travel, permits, rentals, outsourcing, third-party licensing, or past orders. <a href="membership.html">Membership details</a></p>
      <p class="builder-help">Quote version <code>${escapeHtml(quote.catalog_version)}</code> · hash <code>${escapeHtml(quote.quote_hash || "pending")}</code></p>
      <button class="offer-button secondary" type="button" data-refresh-quote>Refresh server quote</button>
    </section>`;
  }

  /* ------------------------------------------------------------------ */
  /* Submit / booking request                                            */
  /* ------------------------------------------------------------------ */

  function selectionSummaryText() {
    const offer = selectedOffer();
    const lines = [
      `Service path: ${state.department} > ${state.category} > ${state.serviceName}`,
      `Offer: ${offer ? `${offer.offer_name} (${offer.offer_key})` : state.offerKey}`,
      `Base quantity: ${state.baseQuantity}`,
    ];
    const addOns = Object.entries(state.addOns);
    if (addOns.length)
      lines.push(`Add-ons: ${addOns.map(([key, qty]) => `${key} x${qty}`).join(", ")}`);
    const prints = Object.entries(state.printItems);
    if (prints.length)
      lines.push(`Prints: ${prints.map(([key, qty]) => `${key} x${qty}`).join(", ")}`);
    if (state.slot) lines.push(`Requested time: ${state.slot.start} (${state.slot.status})`);
    if (state.quote)
      lines.push(
        `Server quote ${state.quote.catalog_version}: total ${formatCents(state.quote.total_cents)}, due today ${formatCents(state.quote.amount_due_today_cents)}, hash ${state.quote.quote_hash}`,
      );
    return lines.join("\n");
  }

  function manualQuoteMailto() {
    const offer = selectedOffer();
    const subject = `EVS manual quote request — ${state.serviceName} ${offer?.offer_name || ""}`.trim();
    const body = [
      "Hello EVS,",
      "",
      "Please prepare a manual quote for this selection:",
      "",
      selectionSummaryText(),
      "",
      `Name: ${state.contact.name || ""}`,
      `Email: ${contactEmail() || ""}`,
      "",
      "Sent from the EVS booking builder (staging preview).",
    ].join("\n");
    return `mailto:booking@underdaumbrella.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  function readinessItems() {
    const calendarUnavailable =
      state.calendar.status === "ready" && state.calendar.mode === "unavailable";
    return [
      {
        ok: state.quoteStatus === "ready" && Boolean(state.quote),
        label: "Server quote ready",
      },
      {
        ok: Boolean(state.slot),
        label: calendarUnavailable
          ? "Online calendar unavailable — email booking@underdaumbrella.com for scheduling"
          : state.slot
            ? `Time selected: ${slotTimeLabel(state.slot)} on ${state.slot.date}`
            : "Select a date and time",
      },
      {
        ok: contactReady(),
        label: signedInSession()
          ? "Signed-in portal account"
          : "Name and email entered",
      },
      {
        ok: state.agreementsAccepted,
        label: "Agreements reviewed and accepted",
      },
    ];
  }

  function bookingReady() {
    return readinessItems().every((item) => item.ok);
  }

  function renderSubmit() {
    const quote = state.quote;
    const submit = state.submit;
    const manualQuote =
      submit.status === "manual_quote" ||
      (state.quoteStatus === "ready" && quote?.requires_manual_quote);

    if (submit.status === "success") {
      const result = submit.result || {};
      return `<section class="builder-card catalog-quote-card catalog-submit-card" aria-live="polite">
        <div class="builder-card-heading"><h2>Booking request received</h2><span class="status-pill" data-status-color="green">Green — hold placed</span></div>
        <p>Booking <strong>${escapeHtml(result.bookingNumber || "pending")}</strong> · Order <strong>${escapeHtml(result.orderNumber || "pending")}</strong></p>
        <div class="quote-lines">
          <div><span>Amount due today (retainer)</span><strong>${formatCents(result.amountDueTodayCents)}</strong></div>
          <div><span>Slot hold expires</span><strong>${escapeHtml(result.bookingHoldExpiresAt ? new Date(result.bookingHoldExpiresAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "pending")}</strong></div>
          <div><span>Quote version</span><strong>${escapeHtml(result.pricingVersion || CATALOG_VERSION)}</strong></div>
        </div>
        <p class="builder-help">This staging preview uses the Stripe test sandbox — no live charge is made. Payment completion is confirmed server-side; the booking is confirmed only after the retainer clears.</p>
        ${result.guestPortalUrl ? `<p><a class="offer-button primary" href="${escapeHtml(result.guestPortalUrl)}">Open your guest delivery portal</a></p>` : `<p><a class="offer-button primary" href="portal.html">Open the customer portal</a></p>`}
        ${submit.statusCheck ? `<p class="builder-help" aria-live="polite">${escapeHtml(submit.statusCheck)}</p>` : ""}
        <div class="offer-actions">
          <button class="offer-button secondary" type="button" data-check-payment ${result.paymentIntentId ? "" : "disabled"}>Check payment status</button>
          <button class="offer-button secondary" type="button" data-new-booking>Start a new booking</button>
        </div>
      </section>`;
    }

    const items = readinessItems()
      .map(
        (item) =>
          `<li class="${item.ok ? "is-ok" : "is-missing"}"><span aria-hidden="true">${item.ok ? "✓" : "○"}</span> ${escapeHtml(item.label)}</li>`,
      )
      .join("");

    if (manualQuote) {
      const reasons =
        submit.status === "manual_quote"
          ? submit.reasons
          : quote?.manual_reasons || [];
      return `<section class="builder-card catalog-quote-card catalog-submit-card" aria-live="polite">
        <div class="builder-card-heading"><h2>Request a manual quote</h2><span class="status-pill" data-status-color="yellow">Yellow — approval path</span></div>
        <p class="builder-help">This selection stops automatic checkout — that is the intended safety behavior, not an error. EVS reviews it and replies with a written quote. No payment is taken.</p>
        ${reasons.length ? `<p class="catalog-manual-note">Reasons: ${escapeHtml(reasons.join(" · "))}</p>` : ""}
        ${submit.message && submit.status === "manual_quote" ? `<p class="builder-help">${escapeHtml(submit.message)}</p>` : ""}
        <ul class="readiness-list">${items}</ul>
        <div class="offer-actions">
          <a class="offer-button primary" href="${manualQuoteMailto()}">Email the quote request</a>
          <button class="offer-button secondary" type="button" data-submit-booking ${bookingReady() ? "" : "disabled"}>Submit quote request</button>
        </div>
        <p class="builder-help">Submitting sends the same request to the staging backend, which returns it as a manual quote. Emailing booking@underdaumbrella.com works even if the backend is offline.</p>
      </section>`;
    }

    const busy = submit.status === "loading";
    return `<section class="builder-card catalog-quote-card catalog-submit-card" aria-live="polite" aria-busy="${busy}">
      <div class="builder-card-heading"><h2>Submit booking request</h2><span>Stripe test sandbox</span></div>
      <ul class="readiness-list">${items}</ul>
      ${submit.status === "error" ? `<p class="builder-warning" role="alert">${escapeHtml(submit.message)}</p>` : ""}
      <button class="offer-button primary" type="button" data-submit-booking ${bookingReady() && !busy ? "" : "disabled"}>${busy ? "Submitting…" : "Submit booking request"}</button>
      <p class="builder-help">One submission per selection — the button locks while sending and the server deduplicates with an idempotency key. The booking is confirmed only after approval (when required) and the 50% retainer.</p>
    </section>`;
  }

  async function submitBooking() {
    if (state.submit.status === "loading") return;
    if (!bookingReady() && !state.quote?.requires_manual_quote) return;
    if (!state.idempotencyKey) state.idempotencyKey = newIdempotencyKey();
    state.submit = { status: "loading", message: "", result: null, reasons: [], statusCheck: "" };
    render();
    const session = signedInSession();
    const payload = {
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
      accountChoice: accountChoice(),
      checkoutIdempotencyKey: state.idempotencyKey,
      selectedSlot: state.slot
        ? {
            date: state.slot.date,
            start: state.slot.start,
            end: state.slot.end,
            status: state.slot.status,
            noticeClass: state.slot.noticeClass,
          }
        : {},
      ...(session
        ? {}
        : {
            guest: {
              name: state.contact.name.trim(),
              email: state.contact.email.trim(),
            },
          }),
      agreements: {
        accepted: applicableAgreements().map((doc) => doc.file),
        modelPropertyRelease: state.releaseOptIn,
        catalogVersion: CATALOG_VERSION,
      },
    };
    try {
      const result = await edgeRequest(CHECKOUT_FUNCTION, payload);
      if (result?.status !== "payment_intent_created")
        throw new Error(
          result?.publicMessage || "The booking service returned an unexpected response.",
        );
      state.submit = { status: "success", message: "", result, reasons: [], statusCheck: "" };
      state.idempotencyKey = newIdempotencyKey();
    } catch (error) {
      const body = error?.body || {};
      if (
        error?.status === 422 &&
        (body.requiresManualQuote || body.status === "manual_quote_required")
      ) {
        state.submit = {
          status: "manual_quote",
          message:
            body.publicMessage ||
            error.message ||
            "This selection requires a manual quote.",
          result: null,
          reasons: Array.isArray(body.manualReasons) ? body.manualReasons : [],
          statusCheck: "",
        };
      } else {
        state.submit = {
          status: "error",
          message:
            error?.message ||
            "The booking request could not be submitted. Please try again.",
          result: null,
          reasons: [],
          statusCheck: "",
        };
        if (error?.status === 409) loadAvailability(state.calendar.monthOffset);
      }
    }
    persistState();
    render();
  }

  async function checkPaymentStatus() {
    const paymentIntentId = state.submit.result?.paymentIntentId;
    if (!paymentIntentId || state.submit.statusCheck === "loading") return;
    state.submit.statusCheck = "loading";
    render();
    try {
      const result = await edgeRequest(CHECKOUT_FUNCTION, {
        action: "checkout_status",
        paymentIntentId,
        ...(state.submit.result?.guestToken
          ? { guestToken: state.submit.result.guestToken }
          : {}),
      });
      const paymentStatus =
        result?.payment?.status || result?.paymentStatus || result?.status || "unknown";
      const bookingStatus =
        result?.booking?.status || result?.bookingStatus || "";
      state.submit.statusCheck = `Payment: ${paymentStatus}${bookingStatus ? ` · Booking: ${bookingStatus}` : ""}${result?.receipt?.receipt_number ? ` · Receipt ${result.receipt.receipt_number}` : ""}`;
    } catch (error) {
      state.submit.statusCheck =
        error?.message || "Payment status could not be checked.";
    }
    render();
  }

  /* ------------------------------------------------------------------ */
  /* Quote plumbing                                                      */
  /* ------------------------------------------------------------------ */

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
    if (state.submit.status !== "success")
      state.submit = { status: "idle", message: "", result: null, reasons: [], statusCheck: "" };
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
        CATALOG_FUNCTION,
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
      const result = await edgeRequest(CATALOG_FUNCTION, {
        action: "catalog",
        catalogVersion: CATALOG_VERSION,
      });
      state.catalog = normalizeCatalog(result);
      clampSelectionsToCatalog();
      state.status = "ready";
      state.message = "";
      initializeSelection();
      render();
      scheduleQuote(0);
      if (state.calendar.status === "idle") loadAvailability(state.calendar.monthOffset);
    } catch (error) {
      state.catalog = null;
      state.status = "error";
      state.message =
        error?.message || "The EVS staging catalog could not be loaded.";
      render();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Top-level render                                                    */
  /* ------------------------------------------------------------------ */

  function renderLoading() {
    root.innerHTML = `<div class="evs-catalog-shell"><section class="builder-card catalog-status-card" aria-live="polite"><p class="assistant-panel-kicker">Eye Vision Studioz</p><h1>EVS services &amp; pricing</h1><div class="skeleton-block" aria-hidden="true"></div><div class="skeleton-block" aria-hidden="true"></div><p class="builder-help">${escapeHtml(state.message)}</p></section></div>`;
  }

  function renderError() {
    root.innerHTML = `<div class="evs-catalog-shell"><section class="builder-card catalog-status-card" aria-live="assertive"><p class="assistant-panel-kicker">Eye Vision Studioz</p><h1>EVS services &amp; pricing</h1><p class="builder-warning">${escapeHtml(state.message)}</p><button class="offer-button primary" type="button" data-reload-catalog>Retry catalog</button><p class="builder-help">If the problem continues, email <a href="mailto:support@underdaumbrella.com">support@underdaumbrella.com</a>.</p></section></div>`;
  }

  function render() {
    root.setAttribute("aria-busy", String(state.status === "loading"));
    if (state.status === "loading") return renderLoading();
    if (state.status === "error") return renderError();
    const catalog = state.catalog;
    root.innerHTML = `<div class="evs-catalog-shell">
      <section class="evs-catalog-hero">
        <div><p class="assistant-panel-kicker">Eye Vision Studioz · Under Da Umbrella</p><h1>Book from the workbook-backed EVS catalog.</h1><p>Explore every department, category, service, and offer. Prices shown here come from the active staging catalog; totals come only from the canonical server quote. Questions? Read the <a href="evs-faq.html">EVS FAQ</a>.</p></div>
        <div class="catalog-authority-card"><span>Catalog authority</span><strong>${escapeHtml(catalog.catalogVersion)}</strong><small>${escapeHtml(catalog.dataEnvironment)} · ${escapeHtml(catalog.publicationStatus.replaceAll("_", " "))}</small></div>
      </section>
      <p class="pricing-warning" data-pricing-warning>NON-PRODUCTION PREVIEW — owner review required. Workbook prices are displayed exactly; payments run in the Stripe test sandbox and no live charge is made.</p>
      <div class="evs-catalog-layout"><div class="evs-catalog-main">${renderHierarchy()}${renderOffers()}${renderAddOns()}${renderPrints()}${renderCalendar()}${renderContact()}${renderAgreements()}</div><aside class="evs-catalog-quote-column">${renderQuote()}${renderSubmit()}</aside></div>
    </div>`;
  }

  /* ------------------------------------------------------------------ */
  /* Events                                                              */
  /* ------------------------------------------------------------------ */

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
    state.agreementsAccepted = false;
    initializeSelection();
    persistState();
    render();
    scheduleQuote();
  }

  function selectionMutated() {
    invalidateQuote();
    state.agreementsAccepted = false;
    persistState();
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
        state.offerKey = target.value;
        state.baseQuantity = Number(selectedOffer()?.min_quantity || 1);
        selectionMutated();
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
        state.baseQuantity = value;
        selectionMutated();
        return;
      }
      if (target.matches("[data-addon-choice]")) {
        if (target.checked) state.addOns[target.value] = 1;
        else delete state.addOns[target.value];
        selectionMutated();
        return;
      }
      if (target.matches("[data-addon-quantity]")) {
        const key = target.dataset.addonQuantity;
        if (!setQuantity(target, state.addOns, key)) return;
        selectionMutated();
        return;
      }
      if (target.matches("[data-print-choice]")) {
        if (target.checked) state.printItems[target.value] = 1;
        else delete state.printItems[target.value];
        selectionMutated();
        return;
      }
      if (target.matches("[data-print-quantity]")) {
        const key = target.dataset.printQuantity;
        if (!setQuantity(target, state.printItems, key)) return;
        selectionMutated();
        return;
      }
      if (target.matches("[data-agreements-accept]")) {
        state.agreementsAccepted = target.checked;
        render();
        return;
      }
      if (target.matches("[data-release-optin]")) {
        state.releaseOptIn = target.checked;
        persistState();
        render();
      }
    });

    root.addEventListener("input", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement)) return;
      if (target.matches("[data-contact-field]")) {
        state.contact[target.dataset.contactField] = target.value;
        persistState();
        const submitCard = root.querySelector(".catalog-submit-card");
        if (submitCard && state.submit.status !== "success") {
          const list = submitCard.querySelector(".readiness-list");
          if (list) {
            list.innerHTML = readinessItems()
              .map(
                (item) =>
                  `<li class="${item.ok ? "is-ok" : "is-missing"}"><span aria-hidden="true">${item.ok ? "✓" : "○"}</span> ${escapeHtml(item.label)}</li>`,
              )
              .join("");
          }
          const button = submitCard.querySelector("[data-submit-booking]");
          if (button && state.submit.status !== "loading")
            button.disabled =
              !bookingReady() && !state.quote?.requires_manual_quote;
        }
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
        return;
      }
      if (target.closest("[data-calendar-retry]")) {
        loadAvailability(state.calendar.monthOffset);
        return;
      }
      if (target.closest("[data-calendar-prev]")) {
        loadAvailability(Math.max(0, state.calendar.monthOffset - 1));
        return;
      }
      if (target.closest("[data-calendar-next]")) {
        loadAvailability(state.calendar.monthOffset + 1);
        return;
      }
      const dayButton = target.closest("[data-calendar-day]");
      if (dayButton) {
        state.calendar.selectedDate = dayButton.dataset.calendarDay;
        if (state.slot && state.slot.date !== state.calendar.selectedDate)
          state.slot = null;
        persistState();
        render();
        return;
      }
      const slotButton = target.closest("[data-calendar-slot]");
      if (slotButton) {
        const slot = (state.calendar.slots || []).find(
          (item) => item.start === slotButton.dataset.calendarSlot,
        );
        if (slot) {
          state.slot = {
            date: slot.date,
            start: slot.start,
            end: slot.end,
            status: slot.status,
            noticeClass: slot.noticeClass,
          };
          persistState();
          render();
        }
        return;
      }
      if (target.closest("[data-submit-booking]")) {
        submitBooking();
        return;
      }
      if (target.closest("[data-check-payment]")) {
        checkPaymentStatus();
        return;
      }
      if (target.closest("[data-new-booking]")) {
        state.submit = { status: "idle", message: "", result: null, reasons: [], statusCheck: "" };
        state.agreementsAccepted = false;
        persistState();
        render();
      }
    });
  }

  function bindThemeToggle() {
    const toggle = document.querySelector("[data-theme-toggle]");
    if (!toggle || toggle.dataset.themeBound) return;
    toggle.dataset.themeBound = "true";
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
    reloadAvailability: loadAvailability,
    getState: () => clone(state),
    getQuote: () => clone(state.quote),
  });

  restoreState();
  bindEvents();
  bindThemeToggle();
  loadCatalog();
})();
