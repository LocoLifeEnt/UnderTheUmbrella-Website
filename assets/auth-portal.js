(() => {
  const api = () => window.UdaApi;
  const friendlyConnectionError = () => window.UdaApi?.FRIENDLY_CONNECTION_ERROR || "We’re having trouble connecting right now. Please try again.";
  function escapeHtml(value) { return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;"); }
  function formData(form) { return Object.fromEntries(new FormData(form).entries()); }
  function returnTarget() { return new URLSearchParams(window.location.search).get("return") || "portal"; }
  function authRedirectUrl() { return `${window.location.origin}${window.location.pathname}`; }
  function checkoutReturnHref() {
    const params = new URLSearchParams({
      mode: api()?.config?.mode || new URLSearchParams(window.location.search).get("mode") || "production",
      restore: "evs-checkout",
    });
    return `../index.html?${params.toString()}`;
  }
  function afterLoginHref() { return returnTarget() === "checkout" ? checkoutReturnHref() : "portal.html"; }
  function setStatus(form, message, tone = "yellow") {
    const old = form.querySelector("[data-form-status]");
    if (old) old.remove();
    const note = document.createElement("p");
    note.className = tone === "red" ? "builder-warning" : "builder-help";
    note.setAttribute("data-form-status", "");
    note.textContent = message;
    form.appendChild(note);
  }
  function setLoading(form, loading) {
    const button = form.querySelector('button[type="submit"]');
    if (button) { button.disabled = loading; button.dataset.loading = loading ? "true" : "false"; }
  }
  function tokenPanel(kind, token) {
    if (!token) return "";
    return `<article class="auth-card" data-token-panel="${escapeHtml(kind)}"><h2>${escapeHtml(kind)} token</h2><p class="builder-help">Development only. Production uses Supabase Auth email actions; no real customer email was sent.</p><code class="dev-token">${escapeHtml(token)}</code></article>`;
  }
  function renderConnection(root, message, tone = "yellow") {
    const slot = root.querySelector("[data-connection-status]");
    if (!slot) return;
    slot.className = tone === "red" ? "builder-warning" : "builder-help";
    slot.textContent = message;
  }
  async function renderSession(root) {
    const client = api();
    if (!client) return renderConnection(root, "API client is not loaded.", "red");
    if (client.config?.productionMissing) {
      return renderConnection(root, "Production backend is not configured yet. We’re having trouble connecting right now. Please try again.", "red");
    }
    const timeout = window.setTimeout(() => renderConnection(root, friendlyConnectionError(), "red"), 350);
    try {
      if (client.config?.mode === "production" && client.getSession()?.user) {
        const session = client.getSession();
        root.querySelector("[data-session-status]").innerHTML = `<strong>Signed in:</strong> ${escapeHtml(session.user.email || "Supabase customer")}`;
        const logout = root.querySelector("[data-auth-logout]");
        if (logout) logout.hidden = false;
        window.clearTimeout(timeout);
        return renderConnection(root, "Connected to Supabase Auth configuration.", "green");
      }
      const session = await client.get("/api/auth/me");
      const slot = root.querySelector("[data-session-status]");
      if (slot) slot.innerHTML = `<strong>Signed in:</strong> ${escapeHtml(session.user.email)}${session.user.username ? ` / ${escapeHtml(session.user.username)}` : ""}<br><strong>Customer ID:</strong> ${escapeHtml(session.customer?.id || "pending")}`;
      const logout = root.querySelector("[data-auth-logout]");
      if (logout) logout.hidden = false;
      renderConnection(root, "Account service connected.", "green");
      window.clearTimeout(timeout);
    } catch (error) {
      window.clearTimeout(timeout);
      const text = error.status === 401 ? "Not signed in." : friendlyConnectionError();
      renderConnection(root, text, error.status === 401 ? "yellow" : "red");
    }
  }
  function renderAuth() {
    const root = document.querySelector("[data-auth-root]");
    if (!root) return;
    const params = new URLSearchParams(window.location.search);
    const offer = params.get("offer") || "free-portal-intro-5";
    const returningToCheckout = returnTarget() === "checkout";
    const productionMode = api()?.config?.mode === "production";
    root.innerHTML = `
      <section class="auth-shell">
        <article class="auth-card">
          <p class="assistant-panel-kicker">Under Da Umbrella account</p>
          <h1>Log In / Sign Up</h1>
          <p class="builder-help">Use your verified email to sign in, or create an account to access your secure customer portal.</p>
          <p class="pricing-warning">${productionMode ? "Secure account access is provided by Under Da Umbrella. New accounts must verify their email." : "Local sandbox only. No real payment, subscription, calendar event, or production account is created."}</p>
          <p data-connection-status class="builder-help">Checking account service…</p>
          <p class="builder-help" data-session-status>Not signed in.</p>
          ${returningToCheckout ? `<a class="offer-button secondary" href="${checkoutReturnHref()}" data-cancel-auth>Cancel and return to checkout</a>` : ""}
          <button class="offer-button secondary" type="button" data-auth-logout hidden>Log Out</button>
          <a class="offer-button primary" href="portal.html">Open Customer Portal</a>
        </article>
        <section class="auth-grid">
          <article class="auth-card auth-card--combined" data-auth-combined>
            <div class="auth-combined-heading"><p class="assistant-panel-kicker">Account access</p><h2>Log In or Sign Up</h2></div>
            <div class="auth-entry-grid">
              <form class="auth-pane" data-auth-login>
                <h3>Log In</h3>
                <label class="builder-field"><span>Email</span><input name="identity" type="email" autocomplete="email" placeholder="email@example.com" required /></label>
                <label class="builder-field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required /></label>
                <button class="offer-button primary" type="submit">Log In</button>
                ${returningToCheckout ? `<p class="builder-help">After login, you’ll return to the saved EVS checkout instead of the homepage.</p>` : ""}
              </form>
              <form class="auth-pane" data-auth-signup>
                <h3>Sign Up</h3>
                <label class="builder-field"><span>Required email address</span><input name="email" type="email" autocomplete="email" required /></label>
                <label class="builder-field"><span>Optional username</span><input name="username" autocomplete="username" /></label>
                <label class="builder-field"><span>Password</span><input name="password" type="password" autocomplete="new-password" required /></label>
                <label class="builder-field"><span>Confirm password</span><input name="confirmPassword" type="password" autocomplete="new-password" required /></label>
                <label class="addon-choice"><input type="checkbox" data-marketing-opt-in name="marketingOptIn" value="1" /> <span>Optional marketing emails. Required service emails remain separate.</span></label>
                <button class="offer-button primary" type="submit">Create Account</button>
                <p class="builder-help">Email verification is required before login.${offer === "free-portal-intro-5" ? " The Free Customer Portal has no recurring charge." : ""}</p>
              </form>
            </div>
          </article>
          <form class="auth-card" data-auth-verify ${productionMode ? "hidden" : ""}>
            <h2>Verify Email</h2>
            <label class="builder-field"><span>Development verification token</span><input name="token" autocomplete="one-time-code" /></label>
            <button class="offer-button secondary" type="submit">Verify Email</button>
          </form>
          <form class="auth-card" data-auth-forgot>
            <h2>Forgot Password</h2>
            <label class="builder-field"><span>Email</span><input name="email" type="email" autocomplete="email" /></label>
            <button class="offer-button secondary" type="submit">Send Password Reset</button>
          </form>
          <form class="auth-card" data-auth-reset ${productionMode ? "hidden" : ""}>
            <h2>Reset Password</h2>
            <label class="builder-field"><span>Development reset token</span><input name="token" /></label>
            <label class="builder-field"><span>New password</span><input name="password" type="password" autocomplete="new-password" /></label>
            <label class="builder-field"><span>Confirm password</span><input name="confirmPassword" type="password" autocomplete="new-password" /></label>
            <button class="offer-button secondary" type="submit">Reset Password</button>
          </form>
          ${productionMode ? "" : `<article class="auth-card"><h2>Sandbox booking return</h2><ol><li>Booking state is saved before account-required choices.</li><li>Free Portal and paid memberships require login/signup.</li><li>Cancel returns to checkout and preserves selections.</li></ol></article>`}
        </section>
      </section>`;
    renderSession(root);
  }
  function bindAuth() {
    document.addEventListener("submit", async (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      if (!form.matches("[data-auth-login], [data-auth-signup], [data-auth-verify], [data-auth-forgot], [data-auth-reset]")) return;
      event.preventDefault();
      const client = api();
      if (!client) return setStatus(form, "API client is not loaded.", "red");
      const data = formData(form);
      setLoading(form, true);
      try {
        if (form.matches("[data-auth-signup]")) {
          if (data.password !== data.confirmPassword) throw new Error("Passwords do not match.");
          const result = client.auth ? await client.auth.signup({ ...data, marketingOptIn: Boolean(data.marketingOptIn), redirectTo: authRedirectUrl() }) : await client.post("/api/auth/signup", { ...data, marketingOptIn: Boolean(data.marketingOptIn) });
          setStatus(form, result.verificationToken ? `Account created. Copy the development token into Verify Email.` : "Account created. Check your email to verify your account.", "green");
          if (result.verificationToken) {
            form.insertAdjacentHTML("afterend", tokenPanel("Email verification", result.verificationToken));
            const verifyInput = document.querySelector('[data-auth-verify] input[name="token"]');
            if (verifyInput) verifyInput.value = result.verificationToken;
          }
        }
        if (form.matches("[data-auth-verify]")) { await client.post("/api/auth/verify-email", data); setStatus(form, "Email verified. You can log in now.", "green"); }
        if (form.matches("[data-auth-login]")) { await (client.auth ? client.auth.login(data) : client.post("/api/auth/login", data)); setStatus(form, "Logged in. Returning you to the right place…", "green"); window.setTimeout(() => { window.location.href = afterLoginHref(); }, 500); }
        if (form.matches("[data-auth-forgot]")) {
          const result = client.auth ? await client.auth.forgotPassword({ ...data, redirectTo: authRedirectUrl() }) : await client.post("/api/auth/forgot-password", data);
          setStatus(form, "If the account exists, a password reset message was generated.", "green");
          if (result.resetToken) {
            form.insertAdjacentHTML("afterend", tokenPanel("Password reset", result.resetToken));
            const resetInput = document.querySelector('[data-auth-reset] input[name="token"]');
            if (resetInput) resetInput.value = result.resetToken;
          }
        }
        if (form.matches("[data-auth-reset]")) { await client.post("/api/auth/reset-password", data); setStatus(form, "Password reset. Log in with the new password.", "green"); }
      } catch (error) { setStatus(form, error.message || friendlyConnectionError(), "red"); }
      finally { setLoading(form, false); }
    });
    document.addEventListener("click", async (event) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest("[data-auth-logout]")) return;
      try { await api()?.auth?.logout?.(); } finally { window.location.reload(); }
    });
  }
  function boot() { renderAuth(); bindAuth(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true }); else boot();
})();
