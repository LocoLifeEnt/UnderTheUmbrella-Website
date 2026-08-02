const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const envPath = path.join(root, '.env.local');
const outputPath = path.join(root, 'assets', 'config', 'uda-public-env.local.js');

function parseEnv(text) {
  const data = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const index = line.indexOf('=');
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim().replace(/^['"]|['"]$/g, '');
    data[key] = value;
  }
  return data;
}

const allowed = [
  'VITE_SUPABASE_URL',
  'VITE_SUPABASE_ANON_KEY',
  'VITE_SUPABASE_PROJECT_REF',
  'VITE_STRIPE_PUBLISHABLE_KEY'
];
const env = fs.existsSync(envPath) ? parseEnv(fs.readFileSync(envPath, 'utf8')) : {};
const publicEnv = {
  supabaseUrl: env.VITE_SUPABASE_URL || '',
  supabaseAnonKey: env.VITE_SUPABASE_ANON_KEY || '',
  supabaseProjectRef: env.VITE_SUPABASE_PROJECT_REF || '',
  stripePublishableKey: env.VITE_STRIPE_PUBLISHABLE_KEY || ''
};

for (const key of Object.keys(env)) {
  if (!allowed.includes(key) && /SECRET|TOKEN|PASSWORD|PRIVATE|SERVICE_ROLE/i.test(key)) {
    throw new Error(`Refusing to expose non-public env key in browser config: ${key}`);
  }
}

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(
  outputPath,
  `// Generated from .env.local. Browser-safe public values only; do not commit this file.\n` +
    `window.UdaPublicEnv = Object.freeze(${JSON.stringify(publicEnv, null, 2)});\n`,
  'utf8'
);
console.log(JSON.stringify({ generated: path.relative(root, outputPath), keys: Object.keys(publicEnv).filter((key) => publicEnv[key]), printedValues: false }));
