const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');

const copies = [
  ['assets', 'assets'],
  ['pages', 'pages']
];
const localOnlyOutput = [
  'assets/admin-production.js',
  'assets/docs/evs-terms-draft-v0.2.pdf',
  'assets/docs/evs-terms-placeholder-v0.1.pdf',
  'pages/admin.html',
  'pages/customer-preview.html',
  'pages/email-preview.html'
];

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

console.log('Copied public static assets/pages into dist/ and removed local-only admin/development previews.');
