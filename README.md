# Capito, desktop

An Electron shell around the Capito web app (`../app-capito`, deployed at
`https://app.trycapito.com`). It is deliberately a shell: the app has server-side routes
(`/api/process-ai-content`, the billing endpoints) and a Supabase session, so the desktop build
loads the live deployment rather than bundling a copy that would go stale and could not hold the
server-only keys.

What it adds over a browser tab:

- its own window, remembered position, and no address bar to lose Capito behind
- **Google sign-in in the user's real browser**, not in the app window (see below)
- microphone granted to Capito's origin only; camera, USB, HID and serial always refused
- links to other sites open in the default browser, so the window can only ever be Capito
- a warning before closing while a recording or upload is still in flight
- an offline page that retries by itself when the connection comes back

## Running it

```bash
npm install
npm start            # against https://app.trycapito.com
npm run dev          # against http://localhost:3000 (run `npm run dev` in ../app-capito first)
npm run dev -- http://localhost:3005    # or any other origin
```

`CAPITO_URL` does the same thing as the `dev` argument if you would rather set an environment
variable.

## Building installers

```bash
npm run build:win     # NSIS installer  → dist/
npm run build:mac     # dmg (arm64 + x64)
npm run build:linux   # AppImage + deb
```

Nothing is code-signed yet. Windows will show a SmartScreen warning until the installer is signed;
macOS needs a Developer ID plus notarisation before the dmg will open on another machine, and the
microphone entitlement is already in `build/entitlements.mac.plist` for when that happens.

## How sign-in works

Google refuses OAuth inside an embedded web view, so consent happens in the user's own browser.
The complication is PKCE: `@supabase/ssr` writes the code verifier into the cookies of whichever
session *starts* the flow, and only that session can complete the exchange. So the flow runs in a
loop rather than a line:

1. the app window calls `signInWithOAuth({ skipBrowserRedirect: true })` — this writes the verifier
   into the shell's cookies and returns Google's URL without navigating
2. the shell opens that URL in the default browser (`capito:open-external`, allowlisted origins only)
3. Google returns to `https://app.trycapito.com/auth/desktop`, which hands the code to
   `capito://auth?code=…&nonce=…`. That page shows an **Open Capito** button and does not rely on
   redirecting by itself: Chromium browsers drop an external-scheme navigation that has no user
   gesture behind it, and they drop it silently
4. the shell checks the nonce against the sign-in it armed in step 1, then loads
   `/auth/oauth?code=…` **in the app window**, where the verifier cookie lives, and Supabase sets
   the session

The nonce (`lib/desktop-auth.js`) is a second lock, not the only one: any page in any browser can
fire a `capito://` link, but a code obtained elsewhere cannot be exchanged without this session's
verifier. It also stops a stale link from an abandoned attempt from yanking the window around.

This needs the two pieces in `../app-capito` to be deployed: the `/auth/desktop` page, and the
desktop branch in `src/hooks/useAuth.tsx`. Until then the shell falls back to signing in inside the
window, which works for now — `accounts.google.com` is still on the in-window allowlist — but is
the thing Google can withdraw at any time.

Supabase → Auth → URL Configuration must list `https://app.trycapito.com/auth/desktop` (and
`http://localhost:3000/auth/desktop` for development) as redirect URLs.

## Layout

| File | What it holds |
|---|---|
| `main.js` | window, session policy, navigation policy, lifecycle |
| `lib/urls.js` | which origins may stay in-window |
| `lib/desktop-auth.js` | the sign-in nonce and `capito://` link parsing |
| `lib/window-state.js` | remembering window geometry across launches |
| `lib/menu.js` | the application menu (Back/Forward/Home matter here — there is no address bar) |
| `preload.js` | the whole `window.capitoDesktop` bridge |
| `renderer/error.html` | the offline / crash page |

## Not done yet

- **Auto-update.** `electron-updater` plus a publish target; without it, an installed copy stays on
  whatever version it was installed at. Worth adding before this goes to real users.
- **Code signing**, per the note above.
- **A tray icon / global hotkey** to start a recording without focusing the window. The web app has
  no API for it yet, so it would need a small hook on the page side.
