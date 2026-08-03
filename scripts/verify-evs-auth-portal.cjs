const { spawn } = require("child_process");
const path = require("path");

const backendPort = Number(process.env.UTU_AUTH_VERIFY_BACKEND_PORT || 8793);
const backendUrl = `http://127.0.0.1:${backendPort}`;

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function assert(condition, message) { if (!condition) throw new Error(message); }
async function waitForHealth(attempts = 80) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch(`${backendUrl}/api/health`);
      if (response.ok) return await response.json();
    } catch (_) {}
    await delay(150);
  }
  throw new Error("Timed out waiting for local backend health");
}
async function fetchJson(url, options = {}, expected = 200) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  assert(response.status === expected, `${url} expected ${expected}, got ${response.status}: ${JSON.stringify(body)}`);
  return { response, body };
}
function cookieFrom(response) {
  const setCookie = response.headers.get("set-cookie") || "";
  assert(/HttpOnly/i.test(setCookie), "session cookie must be HttpOnly");
  return setCookie.split(";")[0];
}
function json(method, body, cookie) {
  return {
    method,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}
async function signup(email, username, password = "TestPass!234") {
  const { body } = await fetchJson(`${backendUrl}/api/auth/signup`, json("POST", { email, username, password, confirmPassword: password, marketingOptIn: false }));
  assert(body.verificationToken && body.customerId && body.userId, "signup must return local dev verification token, userId, and customerId");
  return body;
}
async function verify(token) {
  const { body } = await fetchJson(`${backendUrl}/api/auth/verify-email`, json("POST", { token }));
  assert(body.status === "verified", "email verification must succeed");
  return body;
}
async function login(identity, password = "TestPass!234") {
  const { response, body } = await fetchJson(`${backendUrl}/api/auth/login`, json("POST", { identity, password }));
  assert(body.csrfToken && body.user && !JSON.stringify(body).includes("password_hash"), "login must return safe user and csrf token only");
  return { cookie: cookieFrom(response), body };
}
async function portal(cookie) {
  const { body } = await fetchJson(`${backendUrl}/api/portal/me`, { headers: { Cookie: cookie } });
  return body;
}
async function main() {
  const backend = spawn(process.execPath, [path.join(__dirname, "..", "server", "uda-local-backend.cjs")], {
    env: { ...process.env, UTU_BACKEND_PORT: String(backendPort), UTU_BACKEND_HOST: "127.0.0.1", UTU_BACKEND_RESET_DEV: "1", UTU_BACKEND_ENV: "test" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const health = await waitForHealth();
    assert(health.ok, "backend health must be ok");
    assert(health.architecture?.productionSourceOfTruth?.database === "supabase", "health must document Supabase as production source of truth");
    assert(health.architecture?.sqlite?.role === "development-test-only", "health must label SQLite development/test only");

    const a = await signup("customer.a@example.invalid", "customer-a");
    await fetchJson(`${backendUrl}/api/auth/signup`, json("POST", { email: "customer.a@example.invalid", username: "customer-a2", password: "TestPass!234", confirmPassword: "TestPass!234" }), 409);
    await fetchJson(`${backendUrl}/api/auth/login`, json("POST", { identity: "customer.a@example.invalid", password: "TestPass!234" }), 403);
    await verify(a.verificationToken);
    const aLogin = await login("customer.a@example.invalid");
    const aMe = await fetchJson(`${backendUrl}/api/auth/me`, { headers: { Cookie: aLogin.cookie } });
    assert(aMe.body.user.email === "customer.a@example.invalid" && aMe.body.customer.id === a.customerId, "me endpoint must return current user/customer");

    const forgot = await fetchJson(`${backendUrl}/api/auth/forgot-password`, json("POST", { email: "customer.a@example.invalid" }));
    assert(forgot.body.resetToken, "development forgot password must return local reset token");
    await fetchJson(`${backendUrl}/api/auth/reset-password`, json("POST", { token: forgot.body.resetToken, password: "ChangedPass!234", confirmPassword: "ChangedPass!234" }));
    const aLogin2 = await login("customer-a", "ChangedPass!234");
    await fetchJson(`${backendUrl}/api/auth/logout`, json("POST", {}, aLogin2.cookie));
    await fetchJson(`${backendUrl}/api/auth/me`, { headers: { Cookie: aLogin2.cookie } }, 401);

    const aSession = await login("customer.a@example.invalid", "ChangedPass!234");
    const checkoutPayload = {
      servicePath: ["Photography", "Portraits", "Solo"],
      selectedService: "Solo Portrait Session",
      selectedSlot: { date: "2026-08-12", start: "2026-08-12T10:00:00-05:00", end: "2026-08-12T11:00:00-05:00", status: "available" },
      package: { duration: "one_hour", numberOfPeople: "one_person", addOns: ["extra_finished_photo"], customRequests: "Development customer A" },
      printCart: { print_8x10: 2 },
      quote: { subtotal: 200, total: 200, retainerDueNow: 100, remainingSessionBalance: 100, printDepositDueNow: 12, membershipCharge: 0 },
      discountClaim: { promotionId: "free-portal-intro-5", status: "claimed" },
      membershipTier: "free_portal"
    };
    const aCheckout = await fetchJson(`${backendUrl}/api/evs/checkout`, json("POST", checkoutPayload, aSession.cookie));
    assert(aCheckout.body.projectId && aCheckout.body.receiptId && aCheckout.body.portalUrl, "registered checkout must create project, receipt, portal URL");
    const aPortal = await portal(aSession.cookie);
    assert(aPortal.projects.some((project) => project.id === aCheckout.body.projectId), "Customer A portal must show A checkout project");
    assert(aPortal.receipts.some((receipt) => receipt.projectId === aCheckout.body.projectId), "Customer A portal must show A receipt");

    const b = await signup("customer.b@example.invalid", "customer-b");
    await verify(b.verificationToken);
    const bSession = await login("customer.b@example.invalid");
    const bCheckout = await fetchJson(`${backendUrl}/api/evs/checkout`, json("POST", { ...checkoutPayload, servicePath: ["Photography", "Portraits", "Couples"], selectedService: "Couples Portrait Session", package: { duration: "two_hours", numberOfPeople: "two_people", addOns: [] }, membershipTier: "tier3" }, bSession.cookie));
    const bPortal = await portal(bSession.cookie);
    assert(bPortal.projects.some((project) => project.id === bCheckout.body.projectId), "Customer B portal must show B project");
    assert(!bPortal.projects.some((project) => project.id === aCheckout.body.projectId), "Customer B portal must not list A project");
    await fetchJson(`${backendUrl}/api/portal/projects/${encodeURIComponent(aCheckout.body.projectId)}`, { headers: { Cookie: bSession.cookie } }, 403);
    await fetchJson(`${backendUrl}/api/portal/projects/${encodeURIComponent(bCheckout.body.projectId)}`, { headers: { Cookie: bSession.cookie } });

    const guest = await fetchJson(`${backendUrl}/api/evs/checkout`, json("POST", { ...checkoutPayload, guest: { email: "guest.customer@example.invalid", name: "Guest Customer" } }));
    assert(guest.body.guestPortalUrl && guest.body.guestToken, "guest checkout must create secure guest portal link");
    const guestProject = await fetchJson(`${backendUrl}/api/guests/project?token=${guest.body.guestToken}`);
    assert(guestProject.body.project.id === guest.body.projectId && guestProject.body.customer.email === "guest.customer@example.invalid", "guest token must reveal only assigned guest project");
    const converted = await fetchJson(`${backendUrl}/api/guests/convert`, json("POST", { token: guest.body.guestToken, email: "guest.customer@example.invalid", username: "guest-converted", password: "GuestPass!234", confirmPassword: "GuestPass!234" }));
    assert(converted.body.userId && converted.body.projectId === guest.body.projectId && converted.body.guestTokenRevoked === true, "guest conversion must create/link account, preserve project, and revoke token");
    await fetchJson(`${backendUrl}/api/guests/project?token=${guest.body.guestToken}`, {}, 403);
    const convertedLogin = await login("guest-converted", "GuestPass!234");
    const convertedPortal = await portal(convertedLogin.cookie);
    assert(convertedPortal.projects.some((project) => project.id === guest.body.projectId), "converted guest account must own converted project");

    await fetchJson(`${backendUrl}/api/admin/projects/${encodeURIComponent(aCheckout.body.projectId)}`, { headers: { Cookie: aSession.cookie } }, 403);
    const seed = await fetchJson(`${backendUrl}/api/dev/seed-test-data`, json("POST", {}));
    assert(seed.body.admin?.email && seed.body.customerA?.email && seed.body.customerB?.email && seed.body.guest?.token, "dev seed must create admin/customer/guest fixtures");
    const adminLogin = await login(seed.body.admin.email, seed.body.admin.password);
    const adminProject = await fetchJson(`${backendUrl}/api/admin/projects/${encodeURIComponent(aCheckout.body.projectId)}`, { headers: { Cookie: adminLogin.cookie } });
    assert(adminProject.body.project.id === aCheckout.body.projectId, "admin/founder route must return authorized project data");

    const outbox = await fetchJson(`${backendUrl}/api/dev/outbox`);
    assert(outbox.body.emails.length >= 3 && outbox.body.emails.every((email) => email.status === "local_outbox"), "development outbox must capture local emails only");

    const report = { authPortal: "passed", customerAProject: aCheckout.body.projectId, customerBProject: bCheckout.body.projectId, convertedGuestProject: guest.body.projectId, safety: health.safety, architecture: health.architecture };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    backend.kill("SIGTERM");
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
