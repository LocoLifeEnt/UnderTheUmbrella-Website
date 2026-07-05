const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');

const copies = [
  ['assets', 'assets'],
  ['pages', 'pages']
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

console.log('Copied static assets and public placeholder pages into dist/.');
