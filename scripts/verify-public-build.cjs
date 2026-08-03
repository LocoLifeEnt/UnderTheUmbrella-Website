#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const failures = [];
const passes = [];

function check(condition, name, detail = '') {
  (condition ? passes : failures).push({ name, detail });
}
function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8');
}
function readDist(relative) {
  return fs.readFileSync(path.join(dist, relative), 'utf8');
}

const required = [
  'index.html',
  'pages/auth.html',
  'pages/portal.html',
  'pages/store.html',
  'pages/membership.html',
  'assets/docs/evs-terms-draft-v0.2.html',
  'assets/docs/evs-terms-draft-v0.2.pdf'
];
for (const relative of required) {
  check(fs.existsSync(path.join(dist, relative)), `dist:${relative}`);
}

const forbiddenOutput = [
  'assets/admin-production.js',
  'pages/admin.html',
  'pages/customer-preview.html',
  'pages/email-preview.html'
];
for (const relative of forbiddenOutput) {
  check(!fs.existsSync(path.join(dist, relative)), `dist:forbidden:${relative}`);
}

const home = readDist('index.html');
const store = readDist('pages/store.html');
const membership = readDist('pages/membership.html');
const theme = read('assets/theme-init.js');
const runtime = read('assets/config/uda-api.config.js');
const availability = read('assets/evs-availability-adapter.js');
const checkout = read('assets/evs-booking-builder.js');
const pricing = read('assets/config/evs-pricing.config.js');

check(home.includes('Under Da Umbrella'), 'brand:home');
check(!/Under the Umbrella/i.test([home, store, membership, theme].join('\n')), 'brand:no-old-public-name');
// Book Now must link directly to the EVS booking page (current public contract:
// theme-init.js maps ["Book Now", `${root}pages/evs.html`, ...]).
check(
  theme.includes('["Book Now", `${root}pages/evs.html`'),
  'navigation:book-now-direct-evs'
);
for (const label of ['Dashboard', 'Store', 'Membership', 'Log in']) {
  check(theme.toLowerCase().includes(label.toLowerCase()), `navigation:${label.toLowerCase().replaceAll(' ', '-')}`);
}
check(
  store.includes('there is no separate public store checkout yet') &&
    store.includes('not sold from a standalone store page'),
  'commerce:store-fails-closed'
);
check(
  membership.includes('Paid enrollment is not open yet.') &&
    membership.includes('Recurring billing is not live'),
  'commerce:membership-paid-fails-closed'
);
check(membership.includes('5%'), 'membership:free-portal-five-percent');
check(
  membership.includes('$9.99 / month or $99 / year') &&
    membership.includes('10% off') &&
    membership.includes('5% off') &&
    !membership.includes('15% off') &&
    !membership.includes('20% off'),
  'membership:approved-launch-plan'
);
check(runtime.includes('publicCommerceReady = false') && runtime.includes('mode !== "production" && !checkoutMissing'), 'runtime:public-checkout-disabled');
check(runtime.includes('stripeMode !== "test"'), 'runtime:test-stripe-gate');
check(availability.includes(': "unavailable"') && availability.includes('if (!isLocalHost) return activeMode'), 'availability:no-public-mock');
check(
  checkout.includes('owner review required') &&
    checkout.includes('Stripe test sandbox') &&
    checkout.includes('create-evs-checkout-intent') &&
    checkout.includes('checkoutIdempotencyKey') &&
    checkout.includes('payment_intent_created'),
  'checkout:owner-gated-test-preview'
);
check(
  checkout.includes('CATALOG_FUNCTION = "evs-catalog-preview"') &&
    checkout.includes('action: "quote"') &&
    checkout.includes('The browser never calculates totals.') &&
    checkout.includes('CHECKOUT_FUNCTION = "create-evs-checkout-intent"'),
  'checkout:server-quote-and-test-checkout'
);
check(pricing.includes('EVS-TERMS-DRAFT-V0.2') && pricing.includes('status: "draft_not_approved"'), 'terms:draft-version-configured');

const pdfPath = path.join(dist, 'assets/docs/evs-terms-draft-v0.2.pdf');
if (fs.existsSync(pdfPath)) {
  const signature = fs.readFileSync(pdfPath).subarray(0, 5).toString('ascii');
  check(signature === '%PDF-', 'terms:pdf-signature');
}

const secretPattern = /(sk_(?:test|live)_[A-Za-z0-9]{12,}|whsec_[A-Za-z0-9]{12,}|SUPABASE_SERVICE_ROLE_KEY\s*[:=]\s*['"][^'"]+)/g;
const files = [];
function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else files.push(full);
  }
}
walk(dist);
const secretHits = [];
const absolutePcPathHits = [];
const privateLanHits = [];
for (const file of files) {
  if (!/\.(?:html|js|css|json|txt)$/i.test(file)) continue;
  const text = fs.readFileSync(file, 'utf8');
  if (secretPattern.test(text)) secretHits.push(path.relative(dist, file));
  secretPattern.lastIndex = 0;
  if (/(?:[A-Za-z]:\\Users\\|\/c\/Users\/|HermesWorkspace)/i.test(text)) {
    absolutePcPathHits.push(path.relative(dist, file));
  }
  if (/https?:\/\/(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(text)) {
    privateLanHits.push(path.relative(dist, file));
  }
}
check(secretHits.length === 0, 'security:no-provider-secrets-in-dist', secretHits.join(', '));
check(absolutePcPathHits.length === 0, 'security:no-absolute-pc-paths-in-dist', absolutePcPathHits.join(', '));
check(privateLanHits.length === 0, 'security:no-private-lan-dependencies-in-dist', privateLanHits.join(', '));

console.log(JSON.stringify({ status: failures.length ? 'fail' : 'pass', passes: passes.length, failures }, null, 2));
process.exit(failures.length ? 1 : 0);
