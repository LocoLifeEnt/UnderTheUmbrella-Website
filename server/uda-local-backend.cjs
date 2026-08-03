const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const initSqlJs = require("sql.js");

const HOST = process.env.UTU_BACKEND_HOST || "127.0.0.1";
const PORT = Number(process.env.UTU_BACKEND_PORT || 8790);
const ENV_MODE = process.env.UTU_BACKEND_ENV || process.env.NODE_ENV || "development";
const ROOT = path.join(__dirname, "..");
const DATA_ROOT = process.env.UTU_BACKEND_DATA_ROOT || path.join(__dirname, "dev-data");
const DB_PATH = path.join(DATA_ROOT, "uda-evs-local.sqlite");
const STORAGE_ROOT = path.join(DATA_ROOT, "protected-storage");
const WORKSPACE_ROOT = path.join(DATA_ROOT, "EVS Customers");
const OUTBOX_ROOT = path.join(DATA_ROOT, "outbox");
const MIGRATION_PATH = path.join(__dirname, "migrations", "001_evs_full_system.sql");
const WASM_DIR = path.join(ROOT, "node_modules", "sql.js", "dist");
const ALLOWED_ORIGIN = process.env.UTU_ALLOWED_ORIGIN || "http://127.0.0.1:4173";
const TERMS = {
  version: "0.1.0-placeholder",
  effectiveDate: "2026-07-11",
  documentId: "EVS-TERMS-PLACEHOLDER-2026-001",
  pdfPath: "assets/docs/evs-terms-placeholder-v0.1.pdf",
};
const ARCHITECTURE = Object.freeze({
  mode: "local-development-adapter",
  productionSourceOfTruth: {
    database: "supabase",
    repository: "UnderTheUmbrella",
    auth: "Supabase Auth + public.users profile",
    apiBoundary: "Supabase RLS for safe reads; internal APIs/functions for sensitive writes",
  },
  sqlite: {
    role: "development-test-only",
    allowedUses: ["automated tests", "offline fixtures", "local demo data"],
    forbiddenUses: ["production customer source of truth", "permanent auth database", "real payment records"],
  },
});

let SQL;
let db;
const rateBuckets = new Map();

function nowIso() { return new Date().toISOString(); }
function addMinutes(minutes) { return new Date(Date.now() + minutes * 60_000).toISOString(); }
function addDays(days) { return new Date(Date.now() + days * 86_400_000).toISOString(); }
function randomToken(bytes = 32) { return crypto.randomBytes(bytes).toString("hex"); }
function id(prefix) { return `${prefix}-${crypto.randomUUID()}`; }
function sha256(value) { return crypto.createHash("sha256").update(String(value)).digest("hex"); }
function cents(amount) { return Math.round(Number(amount || 0) * 100); }
function fromCents(value) { return Math.round(Number(value || 0)) / 100; }
function roundMoney(value) { return Math.round((Number(value) + Number.EPSILON) * 100) / 100; }
function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }
function persist() { ensureDir(DATA_ROOT); fs.writeFileSync(DB_PATH, Buffer.from(db.export())); }
function isDevelopmentMode() { return !["production", "prod"].includes(String(ENV_MODE).toLowerCase()); }
function jsonParse(value, fallback = null) { try { return value ? JSON.parse(value) : fallback; } catch (_) { return fallback; } }
function slug(value) { return String(value || "Project").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "Project"; }
function customerNumber() { return String(Math.floor(100000 + Math.random() * 899999)); }
function safeUser(row) {
  if (!row) return null;
  return { id: row.id, email: row.email, username: row.username || null, role: row.role || "customer", emailVerified: Boolean(row.email_verified), marketingOptIn: Boolean(row.marketing_opt_in), createdAt: row.created_at };
}
function sendHeaders(extra = {}) {
  return {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, X-CSRF-Token",
    "Cache-Control": "no-store",
    ...extra,
  };
}
function sendJson(res, status, body, headers = {}) { res.writeHead(status, sendHeaders(headers)); res.end(JSON.stringify(body, null, 2)); }
function sendError(res, status, message, extra = {}) { sendJson(res, status, { status: "error", publicMessage: message, ...extra }); }
function run(sql, params = []) { const stmt = db.prepare(sql); try { stmt.run(params); } finally { stmt.free(); } }
function query(sql, params = []) { const stmt = db.prepare(sql); const rows = []; try { stmt.bind(params); while (stmt.step()) rows.push(stmt.getAsObject()); } finally { stmt.free(); } return rows; }
function one(sql, params = []) { return query(sql, params)[0] || null; }
function tableNames() { return query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((row) => row.name); }
function columnExists(table, column) { return query(`PRAGMA table_info(${table})`).some((row) => row.name === column); }
function ensureColumn(table, column, definition) { if (!columnExists(table, column)) run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`); }
function ensureRuntimeSchema() {
  ensureColumn("users", "role", "TEXT NOT NULL DEFAULT 'customer'");
  ensureColumn("users", "verified_at", "TEXT");
  ensureColumn("sessions", "revoked_at", "TEXT");
  ensureColumn("customer_profiles", "internal_customer_number", "TEXT");
  ensureColumn("customer_profiles", "marketing_opt_in", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("customer_profiles", "source", "TEXT NOT NULL DEFAULT 'registered'");
  ensureColumn("projects", "source", "TEXT NOT NULL DEFAULT 'registered'");
  ensureColumn("projects", "guest_link_id", "TEXT");
  ensureColumn("bookings", "selected_options_json", "TEXT NOT NULL DEFAULT '{}' ");
  ensureColumn("bookings", "totals_json", "TEXT NOT NULL DEFAULT '{}' ");
  ensureColumn("bookings", "updated_at", "TEXT");
  ensureColumn("orders", "customer_id", "TEXT");
  ensureColumn("receipts", "customer_id", "TEXT");
  ensureColumn("receipts", "project_id", "TEXT");
  ensureColumn("guest_access_links", "revoked_at", "TEXT");
}
function passwordHash(password, salt = randomToken(16)) { return { salt, hash: crypto.scryptSync(String(password), salt, 64).toString("hex") }; }
function verifyPassword(password, salt, expectedHash) { const actual = crypto.scryptSync(String(password), salt, 64); const expected = Buffer.from(String(expectedHash), "hex"); return expected.length === actual.length && crypto.timingSafeEqual(actual, expected); }
function validateEmail(email) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email || "")); }
function validatePassword(password) { return String(password || "").length >= 10; }
function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || "").split(";").map((item) => item.trim()).filter(Boolean).map((item) => {
    const index = item.indexOf("=");
    if (index < 0) return [decodeURIComponent(item), ""];
    return [decodeURIComponent(item.slice(0, index)), decodeURIComponent(item.slice(index + 1))];
  }));
}
function clearCookie() { return "utu_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"; }
function rateLimit(req, key, limit = 20, windowMs = 60_000) {
  const ip = req.socket.remoteAddress || "local";
  const bucketKey = `${key}:${ip}`;
  const now = Date.now();
  const bucket = rateBuckets.get(bucketKey) || { count: 0, reset: now + windowMs };
  if (now > bucket.reset) { bucket.count = 0; bucket.reset = now + windowMs; }
  bucket.count += 1;
  rateBuckets.set(bucketKey, bucket);
  return bucket.count <= limit;
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; if (body.length > 2_000_000) reject(new Error("Request body too large")); });
    req.on("end", () => { if (!body) return resolve({}); try { resolve(JSON.parse(body)); } catch (_) { reject(new Error("Invalid JSON body")); } });
  });
}
function writeOutbox(emailType, senderIdentity, recipientEmail, subject, bodyText, marketing = false) {
  ensureDir(OUTBOX_ROOT);
  const emailId = id("EMAIL");
  const outboxPath = path.join(OUTBOX_ROOT, `${emailId}.json`);
  const payload = { id: emailId, emailType, senderIdentity, recipientEmail, subject, bodyText, marketing, requiredServiceEmail: !marketing, status: "local_outbox", createdAt: nowIso() };
  fs.writeFileSync(outboxPath, JSON.stringify(payload, null, 2));
  run("INSERT INTO email_jobs (id,email_type,sender_identity,recipient_email,subject,body_text,marketing,required_service_email,status,outbox_path,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", [emailId, emailType, senderIdentity, recipientEmail, subject, bodyText, marketing ? 1 : 0, marketing ? 0 : 1, "local_outbox", outboxPath, nowIso()]);
  return payload;
}
function logActivity(eventType, entityType, entityId, metadata = {}, actorType = "system", actorId = null) { run("INSERT INTO activity_logs (id,actor_type,actor_id,event_type,entity_type,entity_id,metadata_json,created_at) VALUES (?,?,?,?,?,?,?,?)", [id("ACT"), actorType, actorId, eventType, entityType, entityId, JSON.stringify(metadata), nowIso()]); }
function snapshot(snapshotType, entityType, entityId, state) { run("INSERT INTO snapshots (id,snapshot_type,entity_type,entity_id,state_json,created_at) VALUES (?,?,?,?,?,?)", [id("SNAP"), snapshotType, entityType, entityId, JSON.stringify(state), nowIso()]); }
function safeJoin(root, ...segments) { const full = path.resolve(root, ...segments); if (!full.startsWith(path.resolve(root))) throw new Error("Path traversal blocked"); return full; }
function projectWorkspace(customerNum, projectId) { const project = safeJoin(WORKSPACE_ROOT, `Customer-${customerNum}`, "Projects", projectId); ["01 Internal Masters", "02 Proofs Pending", "03 Proofs Publish", "04 Customer Selections", "05 Finals Pending", "06 Finals Publish", "07 Prints", "08 Agreements and Receipts", "09 Archive"].forEach((dir) => ensureDir(path.join(project, dir))); return project; }
function nextProjectId(servicePath = []) { const leaf = servicePath.slice(-1)[0] || "Project"; return `EVS-2026-${customerNumber()}-${slug(leaf)}`; }
function findUserByIdentity(identity) { const raw = String(identity || "").trim(); return one("SELECT * FROM users WHERE lower(email)=lower(?) OR lower(coalesce(username,''))=lower(?)", [raw, raw]); }
function getCustomerByUserId(userId) { return one("SELECT * FROM customer_profiles WHERE user_id=? ORDER BY created_at LIMIT 1", [userId]); }
function isPrivileged(user) { return ["admin", "founder", "owner"].includes(String(user?.role || "customer")); }
function getSession(req) {
  const token = parseCookies(req).utu_session;
  if (!token) return null;
  const session = one("SELECT * FROM sessions WHERE token_hash=? AND revoked_at IS NULL", [sha256(token)]);
  if (!session || Date.parse(session.expires_at) < Date.now()) return null;
  run("UPDATE sessions SET last_seen_at=? WHERE id=?", [nowIso(), session.id]);
  const user = one("SELECT * FROM users WHERE id=?", [session.user_id]);
  if (!user) return null;
  const customer = getCustomerByUserId(user.id);
  return { session, user, customer };
}
function requireSession(req, res) { const auth = getSession(req); if (!auth) { sendError(res, 401, "Authentication required."); return null; } return auth; }
function requireAdmin(req, res) { const auth = requireSession(req, res); if (!auth) return null; if (!isPrivileged(auth.user)) { sendError(res, 403, "Admin or Founder access required."); return null; } return auth; }
function projectForAuthorizedCustomer(projectId, auth) {
  const project = one("SELECT * FROM projects WHERE id=?", [projectId]);
  if (!project) return { status: 404 };
  if (!isPrivileged(auth.user) && project.customer_id !== auth.customer?.id) return { status: 403 };
  return { status: 200, project };
}
function seedStaticData() {
  if (!one("SELECT id FROM agreements WHERE document_id=?", [TERMS.documentId])) run("INSERT INTO agreements (id,brand,version,effective_date,document_id,pdf_path,placeholder_legal_text,created_at) VALUES (?,?,?,?,?,?,?,?)", [id("AGR"), "EVS / Under Da Umbrella", TERMS.version, TERMS.effectiveDate, TERMS.documentId, TERMS.pdfPath, 1, nowIso()]);
  if (!one("SELECT id FROM discounts WHERE promotion_id=?", ["free-portal-intro-5"])) run("INSERT INTO discounts (id,promotion_id,label,percent,status,exclusions_json) VALUES (?,?,?,?,?,?)", [id("DISC"), "free-portal-intro-5", "Free verified portal account introductory discount", 0.05, "available", JSON.stringify(["taxes", "shipping", "travel", "rush fees", "third-party expenses", "already-discounted packages", "selected print products", "custom expenses"])]);
  const products = [["print_4x6", "4×6 Print", 400, 0, "5–10 business days"], ["print_8x10", "8×10 Print", 1200, 0, "5–10 business days"], ["print_11x14", "11×14 Print", 2400, 0.5, "7–14 business days"], ["canvas_16x20", "16×20 Canvas", 8500, 0.5, "10–20 business days"]];
  for (const product of products) if (!one("SELECT id FROM print_products WHERE id=?", [product[0]])) run("INSERT INTO print_products (id,label,amount_cents,deposit_rate,production_period) VALUES (?,?,?,?,?)", product);
  const bundles = [["prints-2-plus", "Bundle auto-applied: 2+ prints", 2, 0.05], ["prints-5-plus", "Bundle auto-applied: 5+ prints", 5, 0.12]];
  for (const bundle of bundles) if (!one("SELECT id FROM print_bundle_rules WHERE id=?", [bundle[0]])) run("INSERT INTO print_bundle_rules (id,label,minimum_quantity,discount_percent,active) VALUES (?,?,?,?,1)", bundle);
  if (!one("SELECT id FROM pricing_configuration WHERE id='evs-prototype-pricing'")) run("INSERT INTO pricing_configuration (id,version,config_json,prototype_only,created_at) VALUES (?,?,?,?,?)", ["evs-prototype-pricing", "0.2.0-local", JSON.stringify({ prototype: true, notice: "Prototype pricing — final prices are subject to change." }), 1, nowIso()]);
}
async function initDatabase() {
  if (process.env.UTU_BACKEND_RESET_DEV === "1" && fs.existsSync(DB_PATH)) fs.rmSync(DB_PATH, { force: true });
  ensureDir(DATA_ROOT); ensureDir(STORAGE_ROOT); ensureDir(WORKSPACE_ROOT); ensureDir(OUTBOX_ROOT);
  SQL = await initSqlJs({ locateFile: (file) => path.join(WASM_DIR, file) });
  db = fs.existsSync(DB_PATH) ? new SQL.Database(fs.readFileSync(DB_PATH)) : new SQL.Database();
  db.run(fs.readFileSync(MIGRATION_PATH, "utf8"));
  ensureRuntimeSchema();
  seedStaticData();
  persist();
}
function createUser({ email, username = null, password, marketingOptIn = false, role = "customer", verified = false, displayName = null, source = "registered" }) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanUsername = username ? String(username).trim().toLowerCase() : null;
  if (!validateEmail(cleanEmail)) throw Object.assign(new Error("Valid email is required."), { statusCode: 400, publicMessage: "Valid email is required." });
  if (cleanUsername && one("SELECT id FROM users WHERE lower(username)=lower(?)", [cleanUsername])) throw Object.assign(new Error("Username already exists."), { statusCode: 409, publicMessage: "Username already exists." });
  if (one("SELECT id FROM users WHERE email=?", [cleanEmail])) throw Object.assign(new Error("Email already exists."), { statusCode: 409, publicMessage: "Email already exists." });
  const userId = id("USR");
  const hash = passwordHash(password);
  run("INSERT INTO users (id,email,username,password_hash,password_salt,email_verified,marketing_opt_in,role,verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", [userId, cleanEmail, cleanUsername, hash.hash, hash.salt, verified ? 1 : 0, marketingOptIn ? 1 : 0, role, verified ? nowIso() : null, nowIso(), nowIso()]);
  const customerId = id("CUST");
  run("INSERT INTO customer_profiles (id,user_id,display_name,email,portal_expires_at,internal_customer_number,marketing_opt_in,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)", [customerId, userId, displayName || cleanUsername || cleanEmail, cleanEmail, addDays(365), customerNumber(), marketingOptIn ? 1 : 0, source, nowIso(), nowIso()]);
  logActivity("account_created", "user", userId, { email: cleanEmail }, "user", userId);
  snapshot("account_created", "user", userId, { email: cleanEmail, username: cleanUsername, emailVerified: verified });
  return { userId, customerId, email: cleanEmail, username: cleanUsername };
}
async function signup(req, res) {
  if (!rateLimit(req, "signup", 10)) return sendError(res, 429, "Too many signup attempts.");
  const body = await readBody(req);
  if (body.password !== body.confirmPassword) return sendError(res, 400, "Password confirmation does not match.");
  if (!validatePassword(body.password)) return sendError(res, 400, "Password must be at least 10 characters.");
  const created = createUser({ email: body.email, username: body.username, password: body.password, marketingOptIn: Boolean(body.marketingOptIn), verified: false });
  const verificationToken = randomToken(24);
  run("INSERT INTO email_verification_tokens (id,user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,?)", [id("VERIFY"), created.userId, sha256(verificationToken), addDays(2), nowIso()]);
  writeOutbox("email verification", "Under Da Umbrella <admin@underdaumbrella.com>", created.email, "Verify your Under Da Umbrella portal account", `Use this local development verification token: ${verificationToken}`);
  persist();
  sendJson(res, 200, { status: "created", userId: created.userId, customerId: created.customerId, verificationToken, note: "Local development token only; production source is Supabase Auth." });
}
async function verifyEmail(req, res) {
  const body = await readBody(req);
  const token = one("SELECT * FROM email_verification_tokens WHERE token_hash=? AND consumed_at IS NULL", [sha256(body.token || "")]);
  if (!token) return sendError(res, 400, "Invalid or consumed verification token.");
  if (Date.parse(token.expires_at) < Date.now()) return sendError(res, 400, "Verification token expired.");
  run("UPDATE users SET email_verified=1, verified_at=?, updated_at=? WHERE id=?", [nowIso(), nowIso(), token.user_id]);
  run("UPDATE email_verification_tokens SET consumed_at=? WHERE id=?", [nowIso(), token.id]);
  logActivity("email_verified", "user", token.user_id, {});
  persist();
  sendJson(res, 200, { status: "verified", userId: token.user_id });
}
async function login(req, res) {
  if (!rateLimit(req, "login", 20)) return sendError(res, 429, "Too many login attempts.");
  const body = await readBody(req);
  const user = findUserByIdentity(body.identity);
  if (!user) return sendError(res, 401, "Invalid login.");
  if (user.locked_until && Date.parse(user.locked_until) > Date.now()) return sendError(res, 423, "Account temporarily locked.");
  if (!verifyPassword(body.password || "", user.password_salt, user.password_hash)) {
    const failed = Number(user.failed_login_count || 0) + 1;
    run("UPDATE users SET failed_login_count=?, locked_until=?, updated_at=? WHERE id=?", [failed, failed >= 5 ? addMinutes(15) : null, nowIso(), user.id]);
    persist();
    return sendError(res, 401, "Invalid login.");
  }
  if (!user.email_verified) return sendError(res, 403, "Email verification required before login.");
  const sessionToken = randomToken(32);
  const csrfToken = randomToken(24);
  const sessionId = id("SESS");
  run("INSERT INTO sessions (id,user_id,token_hash,csrf_token_hash,expires_at,created_at,last_seen_at) VALUES (?,?,?,?,?,?,?)", [sessionId, user.id, sha256(sessionToken), sha256(csrfToken), addDays(7), nowIso(), nowIso()]);
  run("UPDATE users SET failed_login_count=0, locked_until=NULL, updated_at=? WHERE id=?", [nowIso(), user.id]);
  logActivity("login", "user", user.id, {}, "user", user.id);
  persist();
  sendJson(res, 200, { status: "logged_in", user: safeUser(user), csrfToken }, { "Set-Cookie": `utu_session=${encodeURIComponent(sessionToken)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 86400}` });
}
async function me(req, res) { const auth = requireSession(req, res); if (!auth) return; sendJson(res, 200, { status: "authenticated", user: safeUser(auth.user), customer: auth.customer ? { id: auth.customer.id, displayName: auth.customer.display_name, email: auth.customer.email, portalExpiresAt: auth.customer.portal_expires_at, internalCustomerNumber: auth.customer.internal_customer_number } : null }); }
async function logout(req, res) { const token = parseCookies(req).utu_session; if (token) run("UPDATE sessions SET revoked_at=? WHERE token_hash=?", [nowIso(), sha256(token)]); persist(); sendJson(res, 200, { status: "logged_out" }, { "Set-Cookie": clearCookie() }); }
async function forgotPassword(req, res) {
  const body = await readBody(req);
  const email = String(body.email || "").trim().toLowerCase();
  const user = one("SELECT * FROM users WHERE email=?", [email]);
  let resetToken = null;
  if (user) { resetToken = randomToken(24); run("INSERT INTO password_reset_tokens (id,user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,?)", [id("RESET"), user.id, sha256(resetToken), addMinutes(60), nowIso()]); writeOutbox("password reset", "Customer Support <support@underdaumbrella.com>", email, "Reset your Under Da Umbrella password", `Local development reset token: ${resetToken}`); persist(); }
  sendJson(res, 200, { status: "if_found_email_written_to_local_outbox", ...(isDevelopmentMode() && resetToken ? { resetToken } : {}) });
}
async function resetPassword(req, res) {
  const body = await readBody(req);
  if (body.password !== body.confirmPassword) return sendError(res, 400, "Password confirmation does not match.");
  if (!validatePassword(body.password)) return sendError(res, 400, "Password must be at least 10 characters.");
  const token = one("SELECT * FROM password_reset_tokens WHERE token_hash=? AND consumed_at IS NULL", [sha256(body.token || "")]);
  if (!token) return sendError(res, 400, "Invalid or consumed reset token.");
  if (Date.parse(token.expires_at) < Date.now()) return sendError(res, 400, "Reset token expired.");
  const hash = passwordHash(body.password);
  run("UPDATE users SET password_hash=?, password_salt=?, failed_login_count=0, locked_until=NULL, updated_at=? WHERE id=?", [hash.hash, hash.salt, nowIso(), token.user_id]);
  run("UPDATE password_reset_tokens SET consumed_at=? WHERE id=?", [nowIso(), token.id]);
  logActivity("password_reset", "user", token.user_id, {});
  persist();
  sendJson(res, 200, { status: "password_reset" });
}
function createOrderPaymentReceipt({ projectId, customerId, quote = {}, orderType = "booking", purpose = "booking_retainer" }) {
  const orderId = id("ORDER");
  const subtotal = cents(quote.subtotal ?? quote.sessionSubtotal ?? quote.total ?? 0);
  const discount = cents(quote.discount ?? 0);
  const tax = cents(quote.tax ?? 0);
  const total = cents(quote.total ?? fromCents(subtotal - discount + tax));
  run("INSERT INTO orders (id,project_id,customer_id,order_type,status,subtotal_cents,discount_cents,tax_cents,total_cents,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)", [orderId, projectId, customerId, orderType, "mock_completed", subtotal, discount, tax, total, nowIso()]);
  const paymentId = id("PAY");
  run("INSERT INTO payments (id,order_id,purpose,provider,mode,status,amount_cents,created_at) VALUES (?,?,?,?,?,?,?,?)", [paymentId, orderId, purpose, "mock-adapter", "mock", "succeeded_test", cents(quote.retainerDueNow ?? quote.total ?? 0), nowIso()]);
  const receiptId = id("RCT");
  run("INSERT INTO receipts (id,order_id,customer_id,project_id,receipt_number,amount_cents,created_at) VALUES (?,?,?,?,?,?,?)", [receiptId, orderId, customerId, projectId, `DEV-${Date.now()}-${Math.floor(Math.random() * 999)}`, cents(quote.retainerDueNow ?? quote.total ?? 0), nowIso()]);
  return { orderId, paymentId, receiptId };
}
function attachDemoFile(customerId, projectId, status = "published") {
  const fileId = id("FILE");
  const storedFilename = `${fileId}-EVS-final-demo-srgb.txt`;
  ensureDir(STORAGE_ROOT);
  const content = "Protected portal file fixture. Not a real customer image.\n";
  fs.writeFileSync(path.join(STORAGE_ROOT, storedFilename), content);
  const checksum = sha256(content);
  run("INSERT INTO files (id,customer_id,project_id,original_filename,stored_filename,category,file_kind,dimensions,resolution_metadata,format,color_profile,file_size,checksum,publication_status,payment_lock_status,download_permissions,upload_date) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [fileId, customerId, projectId, "EVS_9999_FE_v01.jpg", storedFilename, "final", "final", "6000x4000", "300 PPI metadata placeholder", "txt", "sRGB", Buffer.byteLength(content), checksum, status, "unlocked", "customer_download", nowIso()]);
  run("INSERT INTO file_versions (id,file_id,version_number,stored_filename,checksum,created_at) VALUES (?,?,?,?,?,?)", [id("FV"), fileId, 1, storedFilename, checksum, nowIso()]);
  return fileId;
}
function createProjectBundle({ customerId, servicePath = [], selectedService = null, selectedSlot = null, packageData = {}, printCart = {}, quote = {}, discountClaim = null, membershipTier = "free_portal", source = "registered", guestLinkId = null, customerNum = null }) {
  const projectId = nextProjectId(servicePath);
  const workspace = projectWorkspace(customerNum || customerNumber(), projectId);
  run("INSERT INTO projects (id,customer_id,brand_context,selected_path,status,workspace_path,portal_access_level,source,guest_link_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", [projectId, customerId, "EVS / Eye Vision Studioz", JSON.stringify(servicePath), selectedSlot?.status === "approval_required" ? "approval_pending" : "pending", workspace, source === "guest" ? "guest_temporary" : "registered", source, guestLinkId, nowIso(), nowIso()]);
  const bookingId = id("BOOK");
  run("INSERT INTO bookings (id,project_id,selected_service,appointment_start,appointment_end,availability_status,approval_status,payment_status,final_balance_status,selected_options_json,totals_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", [bookingId, projectId, selectedService || servicePath.join(" > "), selectedSlot?.start || null, selectedSlot?.end || null, selectedSlot?.status || null, selectedSlot?.status === "approval_required" ? "pending" : "confirmed", "retainer_paid_mock", "not_due", JSON.stringify({ package: packageData, printCart, selectedSlot }), JSON.stringify(quote), nowIso(), nowIso()]);
  run("INSERT INTO calendar_requests (id,booking_id,mode,request_status,public_status,private_details_exposed,created_at) VALUES (?,?,?,?,?,?,?)", [id("CALREQ"), bookingId, "mock", selectedSlot?.status === "approval_required" ? "approval_required" : "normal", selectedSlot?.status || "available", 0, nowIso()]);
  run("INSERT INTO selections (id,project_id,selection_type,payload_json,created_at) VALUES (?,?,?,?,?)", [id("SEL"), projectId, "booking_options", JSON.stringify({ servicePath, package: packageData, printCart }), nowIso()]);
  for (const addOnKey of packageData.addOns || []) {
    run("INSERT INTO add_ons (id,order_id,add_on_key,label,amount_cents,created_at) VALUES (?,?,?,?,?,?)", [id("ADDON"), null, addOnKey, addOnKey.replaceAll("_", " "), 0, nowIso()]);
  }
  const order = createOrderPaymentReceipt({ projectId, customerId, quote });
  const agreement = one("SELECT id FROM agreements WHERE document_id=?", [TERMS.documentId]);
  if (agreement) run("INSERT INTO agreement_acceptance (id,agreement_id,customer_id,order_id,ip_metadata,device_metadata,accepted_at) VALUES (?,?,?,?,?,?,?)", [id("AGRA"), agreement.id, customerId, order.orderId, "local-development", "local-development", nowIso()]);
  if (discountClaim?.promotionId) run("INSERT INTO promotion_claims (id,promotion_id,customer_id,status,redemption_status,associated_order_id,expires_at,claimed_at,redeemed_at) VALUES (?,?,?,?,?,?,?,?,?)", [id("CLAIM"), discountClaim.promotionId, customerId, "redeemed", "redeemed", order.orderId, addDays(30), nowIso(), nowIso()]);
  if (membershipTier && membershipTier !== "free_portal") run("INSERT INTO memberships (id,customer_id,tier,monthly_amount_cents,discount_percent,status,renewal_date,created_at) VALUES (?,?,?,?,?,?,?,?)", [id("MEM"), customerId, membershipTier, membershipTier === "tier3" ? 2900 : membershipTier === "tier2" ? 1900 : 900, membershipTier === "tier3" ? 0.2 : membershipTier === "tier2" ? 0.14 : 0.08, "active_test", addDays(30), nowIso()]);
  run("INSERT INTO messages (id,project_id,sender_type,message_body,status,created_at) VALUES (?,?,?,?,?,?)", [id("MSG"), projectId, "system", "Development booking received. No real payment, email, or calendar event was created.", "visible", nowIso()]);
  attachDemoFile(customerId, projectId, "published");
  logActivity("booking_submitted", "project", projectId, { source, servicePath }, source === "guest" ? "guest" : "user", customerId);
  snapshot("booking_submitted", "project", projectId, { customerId, servicePath, source, quote });
  return { projectId, bookingId, workspace, ...order };
}
async function evsCheckout(req, res) {
  const body = await readBody(req);
  const auth = getSession(req);
  let customer = auth?.customer;
  let guestToken = null;
  let guestLinkId = null;
  let source = "registered";
  if (!customer) {
    const guestEmail = String((body.guest?.email || body.email || "")).trim().toLowerCase();
    const guestName = body.guest?.name || body.customerName || "Guest Customer";
    if (!guestEmail) return sendError(res, 401, "Registered session or guest email is required.");
    if (!validateEmail(guestEmail)) return sendError(res, 400, "Guest email is required.");
    const customerId = id("CUST-GUEST");
    const custNum = customerNumber();
    run("INSERT INTO customer_profiles (id,display_name,email,portal_expires_at,internal_customer_number,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)", [customerId, guestName, guestEmail, addDays(90), custNum, "guest", nowIso(), nowIso()]);
    customer = one("SELECT * FROM customer_profiles WHERE id=?", [customerId]);
    source = "guest";
    guestToken = randomToken(32);
    guestLinkId = id("GUEST");
  }
  const bundle = createProjectBundle({ customerId: customer.id, servicePath: body.servicePath || [], selectedService: body.selectedService, selectedSlot: body.selectedSlot, packageData: body.package || {}, printCart: body.printCart || {}, quote: body.quote || {}, discountClaim: body.discountClaim, membershipTier: body.membershipTier || "free_portal", source, guestLinkId, customerNum: customer.internal_customer_number });
  if (source === "guest") {
    run("INSERT INTO guest_access_links (id,guest_email,customer_name,token_hash,project_id,expires_at,created_at) VALUES (?,?,?,?,?,?,?)", [guestLinkId, customer.email, customer.display_name, sha256(guestToken), bundle.projectId, addDays(90), nowIso()]);
    run("UPDATE projects SET guest_link_id=? WHERE id=?", [guestLinkId, bundle.projectId]);
    writeOutbox("booking submitted", "Eye Vision Studioz <evs@underdaumbrella.com>", customer.email, "EVS booking request received", `Your local guest portal link: /pages/guest.html?token=${guestToken}`);
  } else {
    writeOutbox("booking confirmation", "Eye Vision Studioz <booking@underdaumbrella.com>", customer.email, "EVS development booking confirmation", `Your local portal project is ${bundle.projectId}.`);
  }
  persist();
  sendJson(res, 200, { status: source === "guest" ? "guest_checkout_created" : "registered_checkout_created", projectId: bundle.projectId, bookingId: bundle.bookingId, orderId: bundle.orderId, receiptId: bundle.receiptId, portalUrl: "/pages/portal.html", ...(guestToken ? { token: guestToken, guestToken, guestPortalUrl: `/pages/guest.html?token=${guestToken}` } : {}) });
}
async function guestBook(req, res) {
  const body = await readBody(req);
  return evsCheckout({ ...req, _bodyOverride: body }, res);
}
function portalPayload(auth) {
  const customerId = auth.customer?.id;
  const projects = query("SELECT * FROM projects WHERE customer_id=? ORDER BY created_at DESC", [customerId]).map((p) => ({ id: p.id, brandContext: p.brand_context, selectedPath: jsonParse(p.selected_path, []), status: p.status, portalAccessLevel: p.portal_access_level, createdAt: p.created_at }));
  const projectIds = projects.map((p) => p.id);
  const bookings = projectIds.length ? query(`SELECT b.* FROM bookings b JOIN projects p ON p.id=b.project_id WHERE p.customer_id=? ORDER BY b.created_at DESC`, [customerId]).map((b) => ({ id: b.id, projectId: b.project_id, selectedService: b.selected_service, appointmentStart: b.appointment_start, appointmentEnd: b.appointment_end, approvalStatus: b.approval_status, paymentStatus: b.payment_status, finalBalanceStatus: b.final_balance_status, selectedOptions: jsonParse(b.selected_options_json, {}), totals: jsonParse(b.totals_json, {}) })) : [];
  const receipts = query("SELECT * FROM receipts WHERE customer_id=? ORDER BY created_at DESC", [customerId]).map((r) => ({ id: r.id, orderId: r.order_id, projectId: r.project_id, receiptNumber: r.receipt_number, amount: fromCents(r.amount_cents), createdAt: r.created_at }));
  const files = query("SELECT id,project_id,original_filename,category,file_kind,publication_status,payment_lock_status,download_permissions,upload_date FROM files WHERE customer_id=? AND publication_status IN ('published','ready_test') ORDER BY upload_date DESC", [customerId]).map((f) => ({ id: f.id, projectId: f.project_id, originalFilename: f.original_filename, category: f.category, kind: f.file_kind, publicationStatus: f.publication_status, paymentLockStatus: f.payment_lock_status, permissions: f.download_permissions, uploadedAt: f.upload_date }));
  const discounts = query("SELECT * FROM promotion_claims WHERE customer_id=? ORDER BY claimed_at DESC", [customerId]).map((d) => ({ id: d.id, promotionId: d.promotion_id, status: d.status, redemptionStatus: d.redemption_status, membershipTier: d.membership_tier, associatedOrderId: d.associated_order_id, claimedAt: d.claimed_at, redeemedAt: d.redeemed_at }));
  const memberships = query("SELECT * FROM memberships WHERE customer_id=? ORDER BY created_at DESC", [customerId]).map((m) => ({ id: m.id, tier: m.tier, monthlyAmount: fromCents(m.monthly_amount_cents), discountPercent: m.discount_percent, status: m.status, renewalDate: m.renewal_date }));
  const messages = projectIds.length ? query(`SELECT m.* FROM messages m JOIN projects p ON p.id=m.project_id WHERE p.customer_id=? AND m.status='visible' ORDER BY m.created_at DESC`, [customerId]).map((m) => ({ id: m.id, projectId: m.project_id, senderType: m.sender_type, body: m.message_body, createdAt: m.created_at })) : [];
  return { user: safeUser(auth.user), customer: { id: auth.customer.id, displayName: auth.customer.display_name, email: auth.customer.email, portalExpiresAt: auth.customer.portal_expires_at, internalCustomerNumber: auth.customer.internal_customer_number, marketingOptIn: Boolean(auth.customer.marketing_opt_in) }, dashboard: { activeProject: projects[0] || null, nextAppointment: bookings.find((b) => b.appointmentStart) || null, actionRequired: bookings.some((b) => /required|due|pending/i.test(`${b.paymentStatus} ${b.finalBalanceStatus} ${b.approvalStatus}`)), balanceStatus: bookings[0]?.totals || {}, recentFiles: files.slice(0, 4), promotions: discounts.slice(0, 4) }, projects, bookings, receipts, files, discounts, memberships, messages, printOrders: [], securityActivity: query("SELECT event_type,entity_type,created_at FROM activity_logs WHERE actor_id=? OR entity_id=? ORDER BY created_at DESC LIMIT 20", [auth.user.id, auth.user.id]) };
}
async function portalMe(req, res) { const auth = requireSession(req, res); if (!auth) return; sendJson(res, 200, portalPayload(auth)); }
async function portalProject(req, res, projectId) { const auth = requireSession(req, res); if (!auth) return; const result = projectForAuthorizedCustomer(projectId, auth); if (result.status !== 200) return sendError(res, result.status, result.status === 403 ? "Project does not belong to this account." : "Project not found."); const payload = portalPayload(auth); sendJson(res, 200, { project: payload.projects.find((p) => p.id === projectId) || result.project, bookings: payload.bookings.filter((b) => b.projectId === projectId), receipts: payload.receipts.filter((r) => r.projectId === projectId), files: payload.files.filter((f) => f.projectId === projectId), messages: payload.messages.filter((m) => m.projectId === projectId) }); }
async function guestProject(req, res, token) {
  const link = one("SELECT * FROM guest_access_links WHERE token_hash=?", [sha256(token || "")]);
  if (!link || link.revoked_at) return sendError(res, 403, "Guest link is invalid or retired.");
  if (Date.parse(link.expires_at) < Date.now()) return sendError(res, 403, "Guest link expired.");
  const project = one("SELECT * FROM projects WHERE id=?", [link.project_id]);
  if (!project) return sendError(res, 404, "Guest project not found.");
  const customer = one("SELECT * FROM customer_profiles WHERE id=?", [project.customer_id]);
  const bookings = query("SELECT * FROM bookings WHERE project_id=?", [project.id]);
  const receipts = query("SELECT * FROM receipts WHERE project_id=?", [project.id]);
  const files = query("SELECT id,original_filename,category,file_kind,publication_status,payment_lock_status,download_permissions FROM files WHERE project_id=? AND publication_status IN ('published','ready_test')", [project.id]);
  sendJson(res, 200, { status: "guest_active", expiresAt: link.expires_at, customer: { name: customer.display_name, email: customer.email }, project: { id: project.id, brandContext: project.brand_context, selectedPath: jsonParse(project.selected_path, []), status: project.status }, bookings, receipts: receipts.map((r) => ({ id: r.id, receiptNumber: r.receipt_number, amount: fromCents(r.amount_cents) })), files });
}
async function convertGuest(req, res) {
  const body = await readBody(req);
  const link = one("SELECT * FROM guest_access_links WHERE token_hash=?", [sha256(body.token || "")]);
  if (!link || link.revoked_at) return sendError(res, 403, "Guest link is invalid or retired.");
  if (Date.parse(link.expires_at) < Date.now()) return sendError(res, 403, "Guest link expired.");
  const email = String(body.email || "").trim().toLowerCase();
  if (email !== String(link.guest_email).toLowerCase()) return sendError(res, 403, "Guest email must match the project link.");
  if (body.password !== body.confirmPassword) return sendError(res, 400, "Password confirmation does not match.");
  if (!validatePassword(body.password)) return sendError(res, 400, "Password must be at least 10 characters.");
  let user = one("SELECT * FROM users WHERE email=?", [email]);
  let userId;
  if (!user) {
    const hash = passwordHash(body.password);
    userId = id("USR");
    run("INSERT INTO users (id,email,username,password_hash,password_salt,email_verified,marketing_opt_in,role,verified_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", [userId, email, body.username ? String(body.username).trim().toLowerCase() : null, hash.hash, hash.salt, 1, body.marketingOptIn ? 1 : 0, "customer", nowIso(), nowIso(), nowIso()]);
  } else {
    userId = user.id;
    if (!user.email_verified) run("UPDATE users SET email_verified=1, verified_at=?, updated_at=? WHERE id=?", [nowIso(), nowIso(), userId]);
  }
  const project = one("SELECT * FROM projects WHERE id=?", [link.project_id]);
  run("UPDATE customer_profiles SET user_id=?, portal_expires_at=?, source='converted_guest', updated_at=? WHERE id=?", [userId, addDays(365), nowIso(), project.customer_id]);
  run("UPDATE guest_access_links SET converted_user_id=?, revoked_at=? WHERE id=?", [userId, nowIso(), link.id]);
  logActivity("guest_converted", "project", link.project_id, { email }, "user", userId);
  writeOutbox("welcome", "Under Da Umbrella <admin@underdaumbrella.com>", email, "Welcome to Under Da Umbrella", `Your guest project ${link.project_id} has been connected to your portal account.`);
  persist();
  sendJson(res, 200, { status: "converted", userId, projectId: link.project_id, guestTokenRevoked: true });
}
async function createHold(req, res) { const body = await readBody(req); const holdId = id("HOLD"); const now = nowIso(); run("DELETE FROM booking_holds WHERE grace_expires_at < ?", [now]); run("INSERT INTO booking_holds (id,project_id,slot_start,slot_end,status,expires_at,grace_expires_at,created_at) VALUES (?,?,?,?,?,?,?,?)", [holdId, body.projectId || "EVS-DEV", body.start, body.end, "active", addMinutes(15), addMinutes(20), now]); logActivity("booking_hold_created", "booking_hold", holdId, { projectId: body.projectId }); persist(); sendJson(res, 200, { status: "held_local_only", hold: { id: holdId, expiresAt: addMinutes(15), graceExpiresAt: addMinutes(20), maxTotalMinutes: 20 } }); }
async function validateDiscount(req, res) { const body = await readBody(req); const discount = one("SELECT * FROM discounts WHERE promotion_id=?", [body.promotionId || "free-portal-intro-5"]); if (!discount) return sendError(res, 404, "Promotion not found."); const existingRedeemed = body.customerId ? one("SELECT id FROM promotion_claims WHERE customer_id=? AND promotion_id=? AND redemption_status='redeemed'", [body.customerId, discount.promotion_id]) : null; const subtotal = Number(body.subtotal || 0); const discountAmount = existingRedeemed ? 0 : roundMoney(subtotal * Number(discount.percent || 0)); const claimId = id("CLAIM"); run("INSERT INTO promotion_claims (id,promotion_id,customer_id,status,redemption_status,expires_at,claimed_at) VALUES (?,?,?,?,?,?,?)", [claimId, discount.promotion_id, body.customerId || null, "claimed", "not_redeemed", addDays(30), nowIso()]); logActivity("discount_claim", "promotion_claim", claimId, { promotionId: discount.promotion_id }); snapshot("discount_claimed", "promotion_claim", claimId, { subtotal, discountAmount }); persist(); sendJson(res, 200, { status: "claimed", promotionId: discount.promotion_id, claimId, discountAmount, redemptionStatus: "not_redeemed", exclusions: JSON.parse(discount.exclusions_json), alreadyRedeemed: Boolean(existingRedeemed) }); }
async function mockPayment(req, res) { if (!isDevelopmentMode()) return sendError(res, 404, "Mock payment endpoint disabled outside development."); const body = await readBody(req); const paymentId = id("PAY"); run("INSERT INTO payments (id,order_id,purpose,provider,mode,status,amount_cents,created_at) VALUES (?,?,?,?,?,?,?,?)", [paymentId, body.orderId || "ORDER-DEV", body.purpose || "booking_retainer", "mock-adapter", "mock", "succeeded_test", cents(body.amount), nowIso()]); run("INSERT OR IGNORE INTO receipts (id,order_id,receipt_number,amount_cents,created_at) VALUES (?,?,?,?,?)", [id("RCT"), body.orderId || "ORDER-DEV", `DEV-${Date.now()}`, cents(body.amount), nowIso()]); logActivity("payment_attempt", "payment", paymentId, { mode: "mock", purpose: body.purpose }); snapshot("payment_completed", "payment", paymentId, { mock: true, amount: body.amount }); persist(); sendJson(res, 200, { status: "succeeded_test", mode: "mock", provider: "mock-adapter", paymentId, noRealMoneyProcessed: true }); }
async function syncDemo(req, res) { if (!isDevelopmentMode()) return sendError(res, 404, "Sync demo disabled outside development."); const body = await readBody(req); const projectId = body.projectId || "EVS-2026-000045-Solo-Portraits"; const project = one("SELECT * FROM projects WHERE id=?", [projectId]); const customerId = project?.customer_id || "CUST-DEV"; const workspace = project?.workspace_path || projectWorkspace("000123", projectId); const publishDir = path.join(workspace, "03 Proofs Publish"); ensureDir(publishDir); const original = path.join(publishDir, "EVS-proof-demo-master-rgb.txt"); fs.writeFileSync(original, "Protected high-quality RGB master placeholder. Public derivative required before delivery.\n"); const fileBuffer = fs.readFileSync(original); const checksum = sha256(fileBuffer); const fileId = id("FILE"); const storedFilename = `${fileId}-EVS-proof-demo-master-rgb.txt`; fs.copyFileSync(original, path.join(STORAGE_ROOT, storedFilename)); run("INSERT INTO files (id,customer_id,project_id,original_filename,stored_filename,category,file_kind,dimensions,resolution_metadata,format,color_profile,file_size,checksum,publication_status,payment_lock_status,download_permissions,upload_date) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [fileId, customerId, projectId, path.basename(original), storedFilename, "proof", "proof", "6000x4000", "300 PPI metadata placeholder", "txt", "sRGB", fileBuffer.length, checksum, "pending_review", "locked_until_final_payment", "proof_view_only", nowIso()]); run("INSERT INTO file_versions (id,file_id,version_number,stored_filename,checksum,created_at) VALUES (?,?,?,?,?,?)", [id("FV"), fileId, 1, storedFilename, checksum, nowIso()]); run("INSERT INTO production_tasks (id,project_id,task_type,status,checklist_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)", [id("TASK"), projectId, "file_publication_review", "pending", JSON.stringify(["Review proof", "Confirm payment lock", "Publish manually"]), nowIso(), nowIso()]); logActivity("file_detected", "file", fileId, { projectId, publicationStatus: "pending_review" }); persist(); sendJson(res, 200, { status: "synced_pending_review", projectId, fileId, pendingPublicationCount: 1, internalMastersPublished: 0, workspace }); }
async function conversionRequest(req, res) { const body = await readBody(req); const preset = String(body.preset || ""); const manual = /cmyk|professional|billboard|large-format/i.test(preset) && !body.printerSpecs; const decision = manual ? "manual_review_required" : (/poster|large/i.test(preset) ? "auto_upscale" : "automatic"); const derivativeId = id("DERIV"); run("INSERT INTO derivatives (id,source_file_id,preset_key,status,decision,generated_from_master,metadata_json,created_at) VALUES (?,?,?,?,?,?,?,?)", [derivativeId, body.fileId || "FILE-DEV", preset, decision === "automatic" ? "ready_test" : "pending_review", decision, 1, JSON.stringify({ use: body.use, printerSpecsRequired: manual, masterUnchanged: true }), nowIso()]); run("INSERT INTO download_requests (id,file_id,use_case,preset_key,status,created_at) VALUES (?,?,?,?,?,?)", [id("DL"), body.fileId || "FILE-DEV", body.use || "Download", preset, decision === "manual_review_required" ? "manual_review_required" : "ready_test", nowIso()]); logActivity("download_request", "file", body.fileId || "FILE-DEV", { preset, decision }); persist(); sendJson(res, 200, { derivativeId, decision, status: decision === "manual_review_required" ? "manual_review_required" : "ready_test", generatedFromMaster: true, masterUnchanged: true, rgbMasterPreserved: true, cmykRequiresIccProfile: /cmyk|professional/i.test(preset) }); }
async function adminProject(req, res, projectId) { const auth = requireAdmin(req, res); if (!auth) return; const project = one("SELECT * FROM projects WHERE id=?", [projectId]); if (!project) return sendError(res, 404, "Project not found."); const customer = one("SELECT * FROM customer_profiles WHERE id=?", [project.customer_id]); const bookings = query("SELECT * FROM bookings WHERE project_id=?", [projectId]); const files = query("SELECT * FROM files WHERE project_id=?", [projectId]); const receipts = query("SELECT * FROM receipts WHERE project_id=?", [projectId]); const tasks = query("SELECT * FROM production_tasks WHERE project_id=?", [projectId]); sendJson(res, 200, { project: { id: project.id, brandContext: project.brand_context, selectedPath: jsonParse(project.selected_path, []), status: project.status, source: project.source }, customer: { id: customer?.id, displayName: customer?.display_name, email: customer?.email }, bookings, files, receipts, tasks, productionCheatSheet: ["verify selected EVS path", "confirm payment lock", "publish approved files only", "generate derivatives from protected master"] }); }
async function seedTestData(req, res) { if (!isDevelopmentMode()) return sendError(res, 404, "Development seed disabled outside development."); const adminPassword = "AdminPass!234"; let admin = one("SELECT * FROM users WHERE email='admin.dev@example.invalid'"); if (!admin) { const created = createUser({ email: "admin.dev@example.invalid", username: "founder-dev", password: adminPassword, role: "founder", verified: true, displayName: "Development Founder" }); admin = one("SELECT * FROM users WHERE id=?", [created.userId]); }
  const makeFixture = async (email, username, servicePath, membershipTier) => { let user = one("SELECT * FROM users WHERE email=?", [email]); let customer; if (!user) { const created = createUser({ email, username, password: "TestPass!234", verified: true, displayName: username }); user = one("SELECT * FROM users WHERE id=?", [created.userId]); customer = one("SELECT * FROM customer_profiles WHERE id=?", [created.customerId]); } else customer = getCustomerByUserId(user.id); const existing = one("SELECT id FROM projects WHERE customer_id=?", [customer.id]); let projectId = existing?.id; if (!projectId) projectId = createProjectBundle({ customerId: customer.id, servicePath, selectedService: `${servicePath.slice(-1)[0]} Portrait Session`, selectedSlot: { date: "2026-08-12", start: "2026-08-12T10:00:00-05:00", end: "2026-08-12T11:00:00-05:00", status: "available" }, packageData: { duration: "one_hour", numberOfPeople: servicePath.includes("Couples") ? "two_people" : "one_person", addOns: [] }, quote: { subtotal: 200, total: 200, retainerDueNow: 100, remainingSessionBalance: 100 }, membershipTier }).projectId; return { email, username, password: "TestPass!234", projectId, customerId: customer.id }; };
  const customerA = await makeFixture("fixture.a@example.invalid", "fixture-a", ["Photography", "Portraits", "Solo"], "free_portal");
  const customerB = await makeFixture("fixture.b@example.invalid", "fixture-b", ["Photography", "Portraits", "Couples"], "tier3");
  const guestPayload = { servicePath: ["Photography", "Portraits", "Solo"], selectedService: "Solo Portrait Session", selectedSlot: { date: "2026-08-13", start: "2026-08-13T11:00:00-05:00", end: "2026-08-13T12:00:00-05:00", status: "available" }, package: { duration: "one_hour", numberOfPeople: "one_person", addOns: [] }, quote: { subtotal: 150, total: 150, retainerDueNow: 75, remainingSessionBalance: 75 }, guest: { email: `fixture.guest.${Date.now()}@example.invalid`, name: "Fixture Guest" } };
  const fakeReq = { ...req, headers: req.headers, socket: req.socket };
  let guestResponse;
  const fakeRes = { writeHead() {}, end(payload) { guestResponse = JSON.parse(payload); } };
  const originalReadBody = readBody;
  createProjectBundle;
  // Avoid monkey-patching readBody: create guest directly.
  const guestCustomerId = id("CUST-GUEST");
  const guestNum = customerNumber();
  run("INSERT INTO customer_profiles (id,display_name,email,portal_expires_at,internal_customer_number,source,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)", [guestCustomerId, "Fixture Guest", guestPayload.guest.email, addDays(90), guestNum, "guest", nowIso(), nowIso()]);
  const guestToken = randomToken(32);
  const guestLinkId = id("GUEST");
  const guestBundle = createProjectBundle({ customerId: guestCustomerId, servicePath: guestPayload.servicePath, selectedService: guestPayload.selectedService, selectedSlot: guestPayload.selectedSlot, packageData: guestPayload.package, quote: guestPayload.quote, source: "guest", guestLinkId, customerNum: guestNum });
  run("INSERT INTO guest_access_links (id,guest_email,customer_name,token_hash,project_id,expires_at,created_at) VALUES (?,?,?,?,?,?,?)", [guestLinkId, guestPayload.guest.email, "Fixture Guest", sha256(guestToken), guestBundle.projectId, addDays(90), nowIso()]);
  persist();
  sendJson(res, 200, { status: "seeded", admin: { email: admin.email, username: admin.username, password: adminPassword }, customerA, customerB, guest: { email: guestPayload.guest.email, token: guestToken, projectId: guestBundle.projectId } }); }
function devUsers(req, res) { if (!isDevelopmentMode()) return sendError(res, 404, "Development users disabled outside development."); sendJson(res, 200, { users: query("SELECT id,email,username,role,email_verified,marketing_opt_in,created_at FROM users ORDER BY created_at") }); }
function devOutbox(req, res) { if (!isDevelopmentMode()) return sendError(res, 404, "Development outbox disabled outside development."); sendJson(res, 200, { emails: query("SELECT id,email_type,sender_identity,recipient_email,subject,body_text,marketing,required_service_email,status,created_at FROM email_jobs ORDER BY created_at DESC") }); }
function health() { return { ok: true, mode: "local-only", environment: ENV_MODE, database: "sqlite", dbPath: DB_PATH, tables: tableNames(), architecture: ARCHITECTURE, safety: { noRealPayments: true, noRealSubscriptions: true, noCalendarEventCreation: true, noCredentialExposure: true, sqliteDevelopmentOnly: true, productionSourceOfTruth: "internal UnderTheUmbrella Supabase backend" } }; }
async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
  if (req.method === "OPTIONS") return sendJson(res, 204, {});
  try {
    if (req.method === "GET" && url.pathname === "/api/health") return sendJson(res, 200, health());
    if (req.method === "POST" && url.pathname === "/api/auth/signup") return await signup(req, res);
    if (req.method === "POST" && url.pathname === "/api/auth/verify-email") return await verifyEmail(req, res);
    if (req.method === "POST" && url.pathname === "/api/auth/login") return await login(req, res);
    if (req.method === "GET" && url.pathname === "/api/auth/me") return await me(req, res);
    if (req.method === "POST" && url.pathname === "/api/auth/logout") return await logout(req, res);
    if (req.method === "POST" && url.pathname === "/api/auth/forgot-password") return await forgotPassword(req, res);
    if (req.method === "POST" && url.pathname === "/api/auth/reset-password") return await resetPassword(req, res);
    if (req.method === "POST" && url.pathname === "/api/evs/checkout") return await evsCheckout(req, res);
    if (req.method === "GET" && url.pathname === "/api/portal/me") return await portalMe(req, res);
    if (req.method === "GET" && url.pathname.startsWith("/api/portal/projects/")) return await portalProject(req, res, decodeURIComponent(url.pathname.replace("/api/portal/projects/", "")));
    if (req.method === "GET" && url.pathname === "/api/guests/project") return await guestProject(req, res, url.searchParams.get("token"));
    if (req.method === "POST" && url.pathname === "/api/guests/convert") return await convertGuest(req, res);
    if (req.method === "POST" && url.pathname === "/api/guests/book") return await evsCheckout(req, res);
    if (req.method === "POST" && url.pathname === "/api/booking-holds") return await createHold(req, res);
    if (req.method === "POST" && url.pathname === "/api/discounts/validate") return await validateDiscount(req, res);
    if (req.method === "POST" && url.pathname === "/api/payments/mock") return await mockPayment(req, res);
    if (req.method === "POST" && url.pathname === "/api/dev/sync-demo") return await syncDemo(req, res);
    if (req.method === "POST" && url.pathname === "/api/conversions/request") return await conversionRequest(req, res);
    if (req.method === "GET" && url.pathname.startsWith("/api/admin/projects/")) return await adminProject(req, res, decodeURIComponent(url.pathname.replace("/api/admin/projects/", "")));
    if (req.method === "POST" && url.pathname === "/api/dev/seed-test-data") return await seedTestData(req, res);
    if (req.method === "GET" && url.pathname === "/api/dev/users") return devUsers(req, res);
    if (req.method === "GET" && url.pathname === "/api/dev/outbox") return devOutbox(req, res);
    return sendError(res, 404, "Not found.");
  } catch (error) {
    return sendError(res, error.statusCode || 500, error.publicMessage || error.message || "Local backend error.");
  }
}

initDatabase().then(() => {
  if (process.argv.includes("--check")) { console.log(JSON.stringify(health(), null, 2)); return; }
  http.createServer(handler).listen(PORT, HOST, () => {
    console.log(`UDA local EVS backend listening at http://${HOST}:${PORT}`);
    console.log("Development/test adapter only: production source of truth is the internal UnderTheUmbrella Supabase backend.");
    console.log("No real payments, subscriptions, email sends, or calendar event creation.");
  });
}).catch((error) => { console.error(error.stack || error.message); process.exit(1); });
