# Under the Umbrella Website

Public-facing website repository for `underdaumbrella.com`.

This project contains only the customer/public website experience:

- Homepage
- Welcome animation
- Umbrella/person animation
- EVS button path foundation
- Back/Home navigation
- Placeholder public paths for LL3 and XL Studioz to be expanded later

This repository must stay public-only. Keep internal platform/admin code, backend bootstrap or verification tooling, backup/restore tooling, private environment files, privileged keys, and private dashboards out of this repo.

## Local development

```bash
npm install
npm run dev -- --host 0.0.0.0
```

Open the Vite local URL shown by the terminal.

## Production build

```bash
npm run build
npm run preview -- --host 0.0.0.0
```

Netlify can build this multi-page Vite site with:

```text
Build command: npm run build
Publish directory: dist
Production branch: main
```

The HTML pages have real `.html` paths, so this project intentionally does not
use a blanket SPA rewrite. Draft deploys must be tested before any production
deploy. Do not connect a custom domain or run `netlify deploy --prod` without
separate owner approval.

## Verification

Run the public-safe verifiers after starting either `npm run dev` or `npm run preview`:

```bash
BASE_URL=http://127.0.0.1:4173/ npm run verify:public
BASE_URL=http://127.0.0.1:4173/ npm run verify:evs
npm run security:scan
npm run build
npm run verify:build
```

The browser verifiers check that the homepage loads, the original homepage cards remain intact, EVS navigation works through the full tree, Back works one level at a time, Home returns to the original homepage, checkout remains side-effect free, and browser console/log errors are empty. The build gates reject local/admin output and secret-looking public artifacts.
