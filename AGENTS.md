# Under Da Umbrella Website — Project Agent Instructions

These instructions apply to all developer, Hermes, deployment, authentication, and owner-interaction work performed in this repository.

## Chrome-only owner-interaction URLs

For every owner-interaction URL related to this website—including Netlify, GitHub, Supabase, Stripe, Google authorization, preview links, dashboards, and OAuth approval pages—follow these rules:

1. Never rely on the Windows default browser.
2. Never intentionally launch Firefox.
3. Explicitly open the URL with Google Chrome through `scripts/open-url-in-chrome.ps1`.
4. Keep the originating CLI or authorization process running while browser approval occurs.
5. Do not create another authorization ticket unless the original ticket has definitely failed, expired, or been rejected by the provider.
6. Do not change the Windows system default browser.
7. Do not print, echo, persist, or include authorization URLs in reports or logs when they may contain tokens, authorization codes, state values, or secret query parameters.

Use the helper from the repository root:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\open-url-in-chrome.ps1 -Url $ownerInteractionUrl
```

Pass the URL through a variable without echoing it. The helper accepts exactly one URL, permits only absolute `http://` or `https://` URLs, chooses the first supported Chrome installation, and opens a new Chrome window without printing the URL.

## Authorization workflow

When a CLI requires browser approval:

1. Start the CLI in a foreground or tracked interactive/background process that remains alive while waiting for authorization.
2. If the CLI supports suppressing its automatic browser launch, suppress it and open the generated authorization URL with the Chrome helper.
3. If the CLI automatically opens Firefox or the Windows default browser anyway, do not cancel or restart the waiting CLI merely because the wrong browser opened.
4. Capture or reuse the exact authorization URL from that same authorization attempt without printing it into logs or reports.
5. Open that exact URL through `scripts/open-url-in-chrome.ps1`.
6. Leave the original CLI process running so it can receive the callback or poll the provider and retrieve its token.
7. Reuse the original ticket until the CLI or provider explicitly reports failure or expiration. Only then may a new login request be started.

## Public deployment boundary

`scripts/open-url-in-chrome.ps1` and this instruction file are development/owner-operation files. They must remain outside the public `dist/` output and must never be copied into public website assets or pages.
