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
npm run dev
```

Open the Vite local URL shown by the terminal.

## Production build

```bash
npm run build
npm run preview
```

Cloudflare Pages can build this site with:

```text
Build command: npm run build
Build output directory: dist
```

Do not deploy this repository until deployment is explicitly approved.

## Verification

Run the public-site browser verifier after starting either `npm run dev` or `npm run preview`:

```bash
BASE_URL=http://127.0.0.1:4173/ npm run verify
```

The verifier checks that the homepage loads, the original homepage cards remain intact, EVS navigation works through the full tree, Back works one level at a time, Home returns to the original homepage, and browser console/log errors are empty.
