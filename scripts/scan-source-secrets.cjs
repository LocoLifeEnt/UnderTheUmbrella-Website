#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');

const root = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
const failures = [];
const scanned = [];
const secretPattern = /(sk_(?:test|live)_[A-Za-z0-9]{12,}|whsec_[A-Za-z0-9]{12,}|service_role[^\n]{0,40}["'=:\s][A-Za-z0-9._-]{40,})/gi;
const ignored = new Set([
  'node_modules', '.git', 'dist', 'build', 'backups', '.hermes',
  'verification', 'dev-data', '.wrangler', '.cloudflare', '.netlify',
  '.vite', '.cache', '__pycache__'
]);
const ignoredFiles = new Set(['uda-public-env.local.js', '.share-token']);

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ignored.has(entry.name)) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (!ignoredFiles.has(entry.name) && /\.(?:js|cjs|mjs|ts|tsx|html|css|json|sql|toml|md)$/i.test(entry.name)) scanned.push(full);
  }
}
walk(root);
for (const file of scanned) {
  const text = fs.readFileSync(file, 'utf8');
  if (secretPattern.test(text)) failures.push(path.relative(root, file));
  secretPattern.lastIndex = 0;
}
console.log(JSON.stringify({ status: failures.length ? 'fail' : 'pass', scannedFiles: scanned.length, filesWithPotentialSecrets: failures }, null, 2));
process.exit(failures.length ? 1 : 0);
