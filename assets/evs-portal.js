(() => {
  const statusText = {
    green: "Green — Ready / Available",
    yellow: "Yellow — Pending / In Progress",
    red: "Red — Action Required",
  };
  function bookingStatusColor(status) {
    const value = String(status || "").toLowerCase();
    if (/confirm|complete|paid|ready|active|succeed/.test(value)) return "green";
    if (/cancel|fail|expired|action|overdue|error|declin/.test(value)) return "red";
    return "yellow";
  }
  function statusLabel(status) {
    return String(status || "pending")
      .replaceAll("_", " ")
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }
  const LOADING_SKELETON = `<div class="skeleton-block" aria-hidden="true"></div><div class="skeleton-block" aria-hidden="true"></div><div class="skeleton-block" aria-hidden="true"></div>`;
  const scenarioMap = {
    "new-guest": {
      headline: "New Guest",
      status: "yellow",
      detail:
        "Guest booking created; email confirmation and temporary link pending.",
    },
    "registered-free": {
      headline: "Registered Free Portal Customer",
      status: "green",
      detail:
        "Free registered portal active for 1 year after most recent purchase.",
    },
    "paid-member": {
      headline: "Paid Member",
      status: "green",
      detail:
        "Membership active in test mode; recurring billing disclosed but not charged.",
    },
    "proofs-locked": {
      headline: "Proofs Locked",
      status: "red",
      detail: "Red — Final Payment Required to Unlock Proofs.",
    },
    "proofs-ready": {
      headline: "Proofs Ready",
      status: "green",
      detail: "Green — Proof gallery ready after final balance is marked paid.",
    },
    "final-files-ready": {
      headline: "Final Files Ready",
      status: "green",
      detail: "Green — Final files ready for download.",
    },
    "print-order-pending": {
      headline: "Print Order Pending",
      status: "yellow",
      detail:
        "Yellow — Print production waits for selections and required print payment.",
    },
    "payment-required": {
      headline: "Payment Required",
      status: "red",
      detail: "Red — Action required before delivery unlocks.",
    },
    "portal-near-expiration": {
      headline: "Portal Near Expiration",
      status: "yellow",
      detail:
        "Portal expiration warning: purchase or membership can extend access.",
    },
  };
  const api = () => window.UdaApi;
  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }
  function formatMoney(value) {
    return `$${Number(value || 0).toFixed(2)}`;
  }
  function statusPill(color, text) {
    return `<span class="status-pill" data-status-color="${color}">${escapeHtml(text || statusText[color])}</span>`;
  }
  function section(id, title, color, body) {
    return `<article class="portal-card" data-portal-section="${escapeHtml(id)}"><div class="builder-card-heading"><h2>${escapeHtml(title)}</h2>${statusPill(color)}</div><div>${body}</div></article>`;
  }
  function list(items, empty, mapper) {
    return items?.length
      ? `<ul>${items.map(mapper).join("")}</ul>`
      : `<p>${escapeHtml(empty)}</p>`;
  }
  function renderMembershipList(memberships = []) {
    if (!memberships.length)
      return `<p>Free portal account. Paid memberships use Stripe Billing sandbox when selected at checkout.</p>`;
    return `<ul>${memberships
      .map((m) => {
        const renewal = m.renewalDate || m.currentPeriodEnd || "not available";
        const cancellation = m.cancelAtPeriodEnd
          ? `Cancels at period end${m.cancelAt ? ` (${escapeHtml(m.cancelAt)})` : ""}`
          : m.canceledAt
            ? `Canceled ${escapeHtml(m.canceledAt)}`
            : "Active cancellation state: not cancelling";
        const action = m.manageAction
          ? `<button class="offer-button secondary" type="button" data-manage-membership>Manage Membership</button>`
          : "";
        return `<li><strong>${escapeHtml(m.tier)}</strong> — status ${escapeHtml(m.status)} — renewal ${escapeHtml(renewal)} — ${Math.round(Number(m.discountPercent || 0) * 100)}% membership discount — ${cancellation} ${action}</li>`;
      })
      .join("")}</ul>`;
  }
  function renderPreviewPortal(root) {
    const preview =
      new URLSearchParams(window.location.search).get("preview") ||
      "registered-free";
    const scenario = scenarioMap[preview] || scenarioMap["registered-free"];
    root.innerHTML = `<section class="portal-shell"><article class="portal-card"><p class="assistant-panel-kicker">Under Da Umbrella Customer Portal</p><h1>${escapeHtml(scenario.headline)}</h1><p>${escapeHtml(scenario.detail)}</p><p><strong>Brand context:</strong> EVS projects display <strong>Eye Vision Studioz</strong>. Shared account/support areas display <strong>Under Da Umbrella</strong>.</p></article><section class="portal-grid">
      ${section("dashboard", "Dashboard", scenario.status, `<p>Active project EVS-2026-000045-Solo-Portraits. Current balance, upcoming appointment, latest files, promotions, and action-required notices appear here.</p>`)}
      ${section("bookings", "My Bookings", "yellow", `<p>Pending, confirmed, completed, canceled, and rescheduled bookings. Appointment: August 12, 2026, 10:00 AM CT.</p>`)}
      ${section("projects", "My Projects", "yellow", `<p>EVS project timeline, selected service, appointment, payment status, status history, messages, receipts, and agreements.</p>`)}
      ${section("proofs", "Proofs", preview === "proofs-locked" ? "red" : "green", `<p>${preview === "proofs-locked" ? "Red — Final Payment Required to Unlock Proofs" : "Green — proofs ready after final payment. Watermarked lower-resolution gallery, included photo count, extra photo selection, and customer selections."}</p>`)}
      ${section("final-downloads", "Final Downloads", preview === "final-files-ready" ? "green" : "yellow", `<p>Full-quality files, generated versions, ZIP download, download history, conversion choices, crop previews, and manual review requests.</p>`)}
      ${section("print-orders", "Print Orders", "yellow", `<p>Products, quantities, payment status, production status, shipping/pickup status, bundle discounts, deposit, and remaining print balance.</p>`)}
      ${section("payments", "Payments & Receipts", preview === "payment-required" ? "red" : "yellow", `<p>Booking retainer, final balance, print charges, membership charges, downloadable receipts, and agreement acceptance events.</p>`)}
      ${section("discounts", "Discounts & Rewards", "yellow", `<p>Available, claimed, redeemed, expired, and canceled promotions. Claimed is not redeemed until successful qualifying checkout.</p>`)}
      ${section("membership", "Membership", preview === "paid-member" ? "green" : "yellow", `<p>Current tier, monthly charge, discount percentage, renewal date, savings, and cancel/manage controls in mock mode.</p>`)}
      ${section("messages", "Messages & Updates", "yellow", `<p>Project messages, approval requests, reminders, proof notices, and final file updates.</p>`)}
      ${section("news", "News & Promotions", "green", `<p>Personalized business promotions, EVS-specific offers, and account announcements. Marketing email preference remains separate.</p>`)}
      ${section("settings", "Account Settings", "green", `<p>Email, optional username, password, contact details, email preferences, account security, and portal expiration notice.</p>`)}
    </section></section>`;
  }
  function renderPortalData(root, data) {
    const active = data.dashboard?.activeProject;
    root.innerHTML = `<section class="portal-shell">
      <article class="portal-card"><p class="assistant-panel-kicker">Under Da Umbrella Customer Portal</p><h1>${escapeHtml(data.customer.displayName || data.user.email)}</h1><p><strong>Brand context:</strong> EVS projects display <strong>Eye Vision Studioz</strong>. Shared account/support areas display <strong>Under Da Umbrella</strong>.</p><p><strong>Internal customer ID:</strong> ${escapeHtml(data.customer.internalCustomerNumber || data.customer.id)} · <strong>Portal expires:</strong> ${escapeHtml(data.customer.portalExpiresAt || "not set")}</p><button class="offer-button secondary" type="button" data-portal-logout>Log Out</button></article>
      <section class="portal-grid">
        ${section("dashboard", "Dashboard", active ? "green" : "yellow", `<p>Active project: <strong>${escapeHtml(active?.id || "No active EVS project yet")}</strong></p><p>Action required: ${data.dashboard?.actionRequired ? "Yes" : "No"}</p><p>Recent files: ${data.dashboard?.recentFiles?.length || 0}</p>`)}
        ${section(
          "bookings",
          "My Bookings",
          data.bookings.length ? "green" : "yellow",
          list(
            data.bookings,
            "No bookings yet.",
            (b) =>
              `<li><strong>${escapeHtml(b.selectedService)}</strong> — ${escapeHtml(b.approvalStatus)} / ${escapeHtml(b.paymentStatus)}${b.appointmentStart ? ` · ${escapeHtml(b.appointmentStart)}` : ""}</li>`,
          ),
        )}
        ${section(
          "projects",
          "My Projects",
          data.projects.length ? "green" : "yellow",
          list(
            data.projects,
            "No EVS projects yet.",
            (p) =>
              `<li>${escapeHtml(p.id)} — ${escapeHtml(p.brandContext)} — ${escapeHtml(p.status)} / ${escapeHtml(p.paymentStatus)}</li>`,
          ),
        )}
        ${section("proofs", "Proofs", data.bookings.some((b) => /paid|not_due/i.test(b.finalBalanceStatus)) ? "green" : "red", `<p>${data.bookings.length ? "Proof gallery status follows final balance and project publication locks." : "No proof galleries yet."}</p>`)}
        ${section(
          "final-downloads",
          "Final Downloads",
          data.files.length ? "green" : "yellow",
          list(
            data.files,
            "No published files yet.",
            (f) =>
              `<li>${escapeHtml(f.originalFilename)} — ${escapeHtml(f.kind)} — ${escapeHtml(f.publicationStatus)}</li>`,
          ),
        )}
        ${section("print-orders", "Print Orders", "yellow", `<p>Print order data is recorded through checkout selections and separate print payment state. Production is still development-only.</p>`)}
        ${section(
          "payments",
          "Payments & Receipts",
          data.receipts.length ? "green" : "yellow",
          list(
            data.receipts,
            "No receipts yet.",
            (r) =>
              `<li>${escapeHtml(r.receiptNumber)} — ${formatMoney(r.amount)} — Project ${escapeHtml(r.projectId)}</li>`,
          ),
        )}
        ${section(
          "discounts",
          "Discounts & Rewards",
          data.discounts.length ? "green" : "yellow",
          list(
            data.discounts,
            "No claimed discounts yet.",
            (d) =>
              `<li>${escapeHtml(d.promotionId)} — ${escapeHtml(d.status)} / ${escapeHtml(d.redemptionStatus)}</li>`,
          ),
        )}
        ${section("membership", "Membership", data.memberships.length ? "green" : "yellow", renderMembershipList(data.memberships))}
        ${section(
          "messages",
          "Messages & Updates",
          data.messages.length ? "green" : "yellow",
          list(
            data.messages,
            "No project messages yet.",
            (m) =>
              `<li>${escapeHtml(m.body)} <small>${escapeHtml(m.createdAt)}</small></li>`,
          ),
        )}
        ${section("news", "News & Promotions", "green", `<p>Customer-safe EVS offers and account announcements appear here. Marketing preference remains separate from required service emails.</p>`)}
        ${section("settings", "Account Settings", "green", `<p>Email: ${escapeHtml(data.user.email)}</p><p>Username: ${escapeHtml(data.user.username || "not set")}</p><p>Marketing: ${data.customer.marketingOptIn ? "on" : "off"}</p><a class="offer-button secondary" href="auth.html">Password reset / security</a>`)}
      </section></section>`;
  }
  async function renderPortal() {
    const root = document.querySelector("[data-portal-root]");
    if (!root) return;
    const params = new URLSearchParams(window.location.search);
    if (params.has("preview")) return renderPreviewPortal(root);
    root.innerHTML = `<section class="portal-shell"><article class="portal-card"><h1>Loading Customer Portal…</h1><p class="builder-help">Using the Under Da Umbrella Supabase backend when production/sandbox config is present.</p></article></section>`;
    try {
      const data =
        api()?.config?.mode === "production"
          ? await api().functionRequest("create-evs-checkout-intent", {
              action: "portal_me",
            })
          : await api().get("/api/portal/me");
      renderPortalData(root, data);
    } catch (error) {
      root.innerHTML = `<section class="portal-shell"><article class="portal-card"><p class="assistant-panel-kicker">Protected portal</p><h1>Log in required</h1><p>${escapeHtml(error.message || "Authentication required.")}</p><a class="offer-button primary" href="auth.html">Log In / Sign Up</a><p class="builder-help">Production/sandbox portal reads are server-side Supabase Function calls. Local development can still use <code>npm run backend:server</code>.</p></article></section>`;
    }
  }
  async function renderGuest() {
    const root = document.querySelector("[data-guest-root]");
    if (!root) return;
    const token =
      new URLSearchParams(window.location.search).get("token") ||
      "dev-guest-token";
    if (
      (token === "dev-guest-token" || !api()) &&
      api()?.config?.mode !== "production"
    ) {
      root.innerHTML = `<section class="portal-shell"><article class="portal-card"><p class="assistant-panel-kicker">Eye Vision Studioz</p><h1>Temporary Guest Delivery Portal</h1><p>Secure unguessable token preview: ${escapeHtml(token.slice(0, 16))}…</p><p>This guest portal expires, shows receipts, project status, payment links, proof/final delivery access when eligible, and lets the customer <strong>Activate Full Account</strong> later. Activation transfers the project into the full portal.</p>${statusPill("yellow", "Yellow — Guest access active, account activation optional")}</article></section>`;
      return;
    }
    try {
      const data =
        api()?.config?.mode === "production"
          ? await api().functionRequest("create-evs-checkout-intent", {
              action: "guest_status",
              token,
            })
          : await api().get(
              `/api/guests/project?token=${encodeURIComponent(token)}`,
            );
      root.innerHTML = `<section class="portal-shell"><article class="portal-card"><p class="assistant-panel-kicker">Eye Vision Studioz</p><h1>Temporary Guest Delivery Portal</h1><p>Guest project: <strong>${escapeHtml(data.project.id)}</strong></p><p>Expires: ${escapeHtml(data.expiresAt)}</p>${statusPill("green", "Green — Guest access active")}</article><section class="portal-grid">${section("projects", "Guest Project", "green", `<p>${escapeHtml(data.project.brandContext)} — ${escapeHtml(data.project.status)} / ${escapeHtml(data.project.paymentStatus || "")}</p>`)}${section(
        "bookings",
        "Booking",
        data.bookings.length ? "green" : "yellow",
        list(
          data.bookings,
          "No booking yet.",
          (b) =>
            `<li>${escapeHtml(b.selected_service_label || b.selected_service || "")} — ${escapeHtml(b.payment_status || "")}</li>`,
        ),
      )}${section(
        "payments",
        "Receipts",
        data.receipts.length ? "green" : "yellow",
        list(
          data.receipts,
          "No receipts yet.",
          (r) =>
            `<li>${escapeHtml(r.receiptNumber)} — ${formatMoney(r.amount)}</li>`,
        ),
      )}${section(
        "final-downloads",
        "Files",
        data.files.length ? "green" : "yellow",
        list(
          data.files,
          "No published files yet.",
          (f) =>
            `<li>${escapeHtml(f.original_filename || f.originalFilename)} — ${escapeHtml(f.publication_status || f.publicationStatus || "")}</li>`,
        ),
      )}<form class="portal-card" data-guest-convert><h2>Activate Full Account</h2><input name="token" type="hidden" value="${escapeHtml(token)}"><label class="builder-field"><span>Email</span><input name="email" type="email" value="${escapeHtml(data.customer.email || "")}" required></label><label class="builder-field"><span>Optional username</span><input name="username"></label><label class="builder-field"><span>Password</span><input name="password" type="password" required></label><label class="builder-field"><span>Confirm password</span><input name="confirmPassword" type="password" required></label><button class="offer-button primary" type="submit">Activate Full Account</button></form></section></section>`;
    } catch (error) {
      root.innerHTML = `<section class="portal-shell"><article class="portal-card"><h1>Guest link unavailable</h1><p>${escapeHtml(error.message || "Guest token expired or invalid.")}</p><a class="offer-button primary" href="auth.html">Create Account</a></article></section>`;
    }
  }
  function renderCustomerPreview() {
    const root = document.querySelector("[data-customer-preview-root]");
    if (!root) return;
    const scenarioKey =
      new URLSearchParams(window.location.search).get("scenario") ||
      "new-guest";
    const scenario = scenarioMap[scenarioKey] || scenarioMap["new-guest"];
    root.innerHTML = `<section class="preview-shell"><article class="preview-card"><p class="assistant-panel-kicker">Development-only</p><h1>Customer Preview Mode</h1><p>Scenario: <strong>${escapeHtml(scenarioKey.replaceAll("-", " "))}</strong></p><p>${escapeHtml(scenario.detail)}</p>${statusPill(scenario.status)}</article><section class="preview-grid">${Object.entries(
      scenarioMap,
    )
      .map(
        ([key, item]) =>
          `<a class="preview-card" href="customer-preview.html?scenario=${escapeHtml(key)}"><strong>${escapeHtml(item.headline)}</strong><p>${escapeHtml(item.detail)}</p></a>`,
      )
      .join("")}</section></section>`;
  }
  document.addEventListener("submit", async (event) => {
    const form = event.target;
    if (
      !(form instanceof HTMLFormElement) ||
      !form.matches("[data-guest-convert]")
    )
      return;
    event.preventDefault();
    try {
      const result = await api().post(
        "/api/guests/convert",
        Object.fromEntries(new FormData(form).entries()),
      );
      form.innerHTML = `<h2>Account activated</h2><p>Project ${escapeHtml(result.projectId)} is now linked to your portal account.</p><a class="offer-button primary" href="portal.html">Open Customer Portal</a>`;
    } catch (error) {
      form.insertAdjacentHTML(
        "beforeend",
        `<p class="builder-warning">${escapeHtml(error.message || "Conversion failed.")}</p>`,
      );
    }
  });
  document.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest("[data-manage-membership]")) {
      try {
        const result = await api().functionRequest("create-evs-checkout-intent", {
          action: "create_membership_portal_session",
          returnUrl: `${location.origin}${location.pathname}`,
        });
        if (result?.url) window.location.href = result.url;
      } catch (error) {
        const root = document.querySelector("[data-portal-root]");
        root?.insertAdjacentHTML(
          "afterbegin",
          `<section class="portal-card"><p class="builder-warning">${escapeHtml(error.message || "Unable to open membership management.")}</p></section>`,
        );
      }
      return;
    }
    if (target.closest("[data-portal-logout]")) {
      try {
        await api()?.auth?.logout?.();
      } finally {
        window.location.href = "auth.html";
      }
    }
  });
  document.addEventListener("DOMContentLoaded", () => {
    renderPortal();
    renderGuest();
    renderCustomerPreview();
  });
})();
