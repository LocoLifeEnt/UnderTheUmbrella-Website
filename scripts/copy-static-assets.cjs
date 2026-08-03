const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');

const copies = [
  ['assets', 'assets'],
  ['pages', 'pages']
];
// Local-only files that may exist in the source tree but must never ship.
// NOTE: assets/docs/evs-terms-draft-v0.2.html/.pdf are intentionally PUBLIC
// (referenced by the booking presentation and required by verify-public-build).
const localOnlyOutput = [
  'assets/admin-production.js',
  'assets/docs/evs-terms-placeholder-v0.1.pdf',
  'pages/admin.html',
  'pages/customer-preview.html',
  'pages/email-preview.html'
];

// Hard boundary: the public site must never ship these, even if a future
// copy rule accidentally includes them. The build FAILS when one is found.
const forbiddenFileNames = new Set([
  'admin.html',
  'customer-preview.html',
  'email-preview.html',
  'admin-production.js',
  'open-url-in-chrome.ps1',
  'AGENTS.md',
  '.share-token'
]);
const forbiddenTopLevel = new Set([
  'supabase',
  'server',
  'docs',
  'scripts',
  'verification',
  'node_modules'
]);

for (const [from, to] of copies) {
  const source = path.join(root, from);
  const target = path.join(dist, to);
  if (!fs.existsSync(source)) {
    throw new Error(`Missing source directory: ${source}`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(source, target, { recursive: true, force: true });
}

for (const relative of localOnlyOutput) {
  fs.rmSync(path.join(dist, relative), { force: true, recursive: true });
}

const leaks = [];
function sweep(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    const relative = path.relative(dist, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (entry.name === '__pycache__') leaks.push(`${relative}/ (python cache)`);
      else sweep(full);
      continue;
    }
    if (forbiddenFileNames.has(entry.name)) leaks.push(`${relative} (forbidden file)`);
    if (/^\.env(?:\.|$)/i.test(entry.name)) leaks.push(`${relative} (environment file)`);
    if (/\.pyc$/i.test(entry.name)) leaks.push(`${relative} (python bytecode)`);
    if (/\.(?:pem|key|p12|pfx|ppk|jks|keystore|kdbx)$/i.test(entry.name)) leaks.push(`${relative} (credential material)`);
    const topLevel = relative.split('/')[0];
    if (forbiddenTopLevel.has(topLevel)) leaks.push(`${relative} (private top-level directory)`);
  }
}
if (fs.existsSync(dist)) sweep(dist);

if (leaks.length) {
  console.error(`Refusing to ship dist/: public/private boundary violations found:\n - ${leaks.join('\n - ')}`);
  process.exit(1);
}

console.log('Copied public static assets/pages into dist/, removed local-only previews, and enforced the public/private boundary.');
