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
- **closing the window leaves Capito running**, in the tray, so a scheduled class
  still records with nothing on screen
- a warning before quitting while a recording or upload is still in flight
- **auto-update**, which waits for a class to finish before it downloads and never
  restarts on its own (see below)
- **native notifications** for everything Capito does on its own — a class starting in five
  minutes, a class recording and saved, a capture timer running out, notes ready — shown even
  with the window closed to the tray, and opening the right note when clicked (see below)
- **the tray carries the recording**: a red dot while a class records, and Start recording /
  Open capture / Finish and save in its menu, so a lecture can be run without the window
- **Ctrl+Alt+R** (⌘⌥R on a Mac) starts a capture from anywhere, or brings the running one forward
- **keeping the laptop awake** through a recording and in the minutes before a scheduled class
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

## Shipping an update

```bash
npm run release:patch    # 1.0.1 → 1.0.2, commits, tags v1.0.2, pushes
```

That is the whole thing. The tag fires `.github/workflows/release.yml`, which builds
Windows, macOS and Linux on their own runners, uploads each one to a **draft** release in
the public `vitthalg17/capito-releases` repo, and publishes the release once all three are
in. Installed copies pick it up within six hours; a draft is invisible to them, so nobody
is ever offered a version whose installer is still uploading.

The download link for the site is stable across releases, because the artifacts are named
without the version:

```
https://github.com/vitthalg17/capito-releases/releases/latest/download/Capito-Setup.exe
https://github.com/vitthalg17/capito-releases/releases/latest/download/Capito-arm64.dmg
```

### Setup, and the one step left

`vitthalg17/capito-releases` **exists and is public**, and 1.0.0 and 1.0.1 are published
in it. It has to be public: `electron-updater` reads the release feed from inside the
shipped app, and reading a private repo would mean putting a GitHub token in every copy
of Capito on every student's laptop.

Both of those releases were built and uploaded **from a laptop**, not by CI, to prove the
feed and the update path end to end. CI cannot publish yet, because it needs a credential
that only a human can mint:

1. Make a fine-grained PAT at <https://github.com/settings/personal-access-tokens/new>
   with **Contents: Read and write**, scoped to `capito-releases` **only**.
2. `gh secret set RELEASES_TOKEN --repo vitthalg17/desktop-capito`, and paste it.

Until that secret exists the workflow stops on its first step and says so, rather than
building for ten minutes and failing inside an upload with a bare 401. Once it is there,
`npm run release:patch` is the whole release process and the next version is 1.0.2.

### macOS signing and notarisation

The Mac job signs with a Developer ID Application certificate and notarises with an App Store
Connect API key, when these repo secrets exist: `MAC_CERT_P12_BASE64`, `MAC_CERT_PASSWORD`,
`APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`. Without them the Mac build still
runs and comes out unsigned, with a warning in the run. The files they come from are kept off
the repo, with the person who holds the Apple account.

### Building locally on a Smart App Control machine

`npm run build:win` fails intermittently here with `⨯ spawn UNKNOWN` — no code, no
message. That is Windows Smart App Control (enforced on this machine) refusing to execute
the freshly built, unsigned `Capito-Setup.__uninstaller.exe` that NSIS runs to generate
the uninstaller. It is intermittent rather than fatal: **run the build again**, and it
usually goes through on the second attempt.

The GitHub runners have no Smart App Control, so CI never sees this. Signing the binaries
is what actually fixes it. Same root cause as the note under Local transcription, and the
same reason that experiment cannot run here at all.

### How the update behaves

`lib/updater.js`, and every line of it follows from Capito living in the tray rather than
in the foreground:

- **It checks every six hours**, first check a minute after launch.
- **It will not download during a class.** The check is cheap, the 110 MB installer is not,
  and the same connection is busy shipping lecture audio part by part. If a recording or
  upload is in flight the download is deferred ten minutes and retried, as many times as
  it takes.
- **It never restarts by itself.** `autoInstallOnAppQuit` stages the update and applies it
  the next time the user quits, which is the only moment nothing can be lost. "Restart
  Now" is offered — only when nothing is recording and the window is actually on screen —
  and the tray menu says a version is waiting for the long stretches when it isn't.
- **The install is silent** (`/S`), so applying a patch does not walk a student back
  through the directory picker. electron-updater falls back to the visible installer if
  the silent run fails.
- **It is quiet when nobody asked.** A background check that fails — offline, or an
  unsigned macOS build, which cannot self-update at all — is logged and dropped. Only
  Help → Check for Updates… answers back.

macOS auto-update needs a Developer ID signature; until the build is signed the check
fails there with "Could not get code signature", which is logged and otherwise ignored.
The `zip` target is already in `electron-builder.json` for when signing lands, because
`electron-updater` needs it on macOS. Windows NSIS updates work unsigned.

## Local transcription (experiment, PARKED)

**Parked, not deleted.** The code is intact but unwired — no menu item, no IPC, and excluded
from the packaged build. Transcription stays on `gpt-4o-mini-transcribe` in the Supabase edge
function, which is unchanged throughout. `main.js` has the blocks to uncomment to revive it.

It stopped on one thing. Hindi is a requirement, and the model that won on both speed and
memory is English-only. Whisper large-v3-turbo does Hindi at 2 GB and 4.8x real time; whether
that is good enough was never measured, because the audio for both Hindi recordings is gone
from storage (the rows are there, the objects 404). Worth knowing when this is picked up
again: the API's own transcript of that Hinglish lecture is itself rough, so the bar a local
model has to clear is lower than it looks.

An evaluation harness, not a feature. The question it exists to answer is whether an ASR model
run on the student's own machine is good enough to replace the transcription API, and what it
costs in RAM and wall time.

To revive: uncomment the blocks marked PARKED in `main.js` and `lib/menu.js`, drop the two
`!lib/local-asr.js` / `!renderer/local-asr-test.html` exclusions from `electron-builder.json`,
then

```bash
npm run fetch:local-asr    # ~520 MB down, 680 MB on disk, into .local-asr/ (gitignored)
npm run dev                # then Help → Local Transcription (experiment)…
```

Drop in a lecture (webm, m4a, mp3, wav) and it reports the transcript beside the numbers that
decide this: audio length, wall time, speed as a multiple of real time, and the child process's
**peak RAM**, read from Windows' own `PeakWorkingSet64` rather than estimated.

Three choices in `lib/local-asr.js` worth knowing:

- **The one-shot CLI**, not sherpa's Node addon or its websocket server. Capito transcribes in
  batches after a class, so it never needs a model resident the way a dictation app does —
  spawn, transcribe, exit, idle cost zero. A separate process is also the only way the memory
  figure means anything, uncontaminated by Electron's own footprint.
- **The renderer decodes the audio.** sherpa wants 16 kHz mono PCM and the recordings are
  webm/opus; Chromium already has every decoder, so the page resamples with an
  `OfflineAudioContext` and hands over a WAV. No ffmpeg to ship.
- **Its own preload.** `preload-local-asr.js` is attached only to this local page. Handing
  app.trycapito.com the ability to run a native binary over arbitrary bytes is not a trade
  worth making for an experiment, so the bridge never reaches the site's preload.

### What it measured

Ten minutes of real far-field lecture audio, 4 threads, 22-core desktop CPU, no GPU:

| Model | On disk | Wall time | Speed | Peak RAM | Hindi |
|---|---|---|---|---|---|
| Parakeet unified-en 0.6B | 663 MB | 36.6 s | 16.4× | 1374 MB | no |
| Whisper large-v3-turbo | 1036 MB | 125.8 s | 4.8× | 1965 MB | yes |
| Omnilingual ASR 300M CTC v2 | 349 MB | 65.7 s | 9.1× | 1176 MB | yes |

Parakeet at 1, 2 and 4 threads took 68.8 s, 44.3 s and 33.5 s — and peaked at 1373, 1374 and
1374 MB. **Memory does not move with thread count.** It is model weights plus onnxruntime's
fixed arenas, so each model has a floor and threads buy only speed. Even single-threaded
Parakeet runs 8.7× faster than real time, which is the shape that matters: this happens in the
background after a class, not while anyone waits.

On quality, Parakeet was clearly best on English — punctuation, casing and technical vocabulary
(ICT, 5G core, IoT, 6G) intact. Whisper was close but dropped patches into nonsense. Omnilingual
is a CTC model with no casing or punctuation at all and made real word errors, so despite winning
on RAM it is not a candidate for primary use.

Two flaws that apply to all of them:

- **Generation names break**: "2G, 3G, 4G, 5G" came out as "the 2, G3, G4, G, 5G".
- **Sentence boundaries follow the VAD, not the grammar.** Each utterance is transcribed
  independently, so a sentence split across a pause starts lowercase and ends with a stray full
  stop. Longer `--silero-vad-min-silence-duration`, or sherpa's `sherpa-onnx-offline-punctuation`
  as a second pass, is where to look.

### Which models can do Hindi

Decided by the vocabulary, not the marketing:

| Model | Vocab | Devanagari |
|---|---|---|
| Parakeet unified-en 0.6B | 1025 tokens | none — English only, as the name says |
| Whisper large-v3-turbo | 50257 tokens | base64 byte-level BPE, so yes |
| Omnilingual ASR 300M | 10288 tokens | 93 characters |

Whisper's `tokens.txt` is worth a note: it holds base64-encoded byte pairs (`IQ==`, `Ig==`), so
grepping it for Devanagari finds nothing and means nothing. Hindi is one of its 99 languages.

**None of this has been tested on Hindi audio yet** — the two Hindi recordings in the database
have rows but their storage objects are gone (404). The test window takes a model and a language,
so any Hindi file dropped into it answers this.

### Smart App Control

**This will not run on a machine with Windows Smart App Control enabled**, which includes most
clean-installed Windows 11. SAC refuses to execute any unsigned binary, and the sherpa-onnx
release binaries are unsigned. It blocks the `.exe` and the `.node` addon alike, and neither
`Unblock-File` nor moving the file helps — there is no mark-of-the-web to clear, the refusal is
on the signature.

`status()` reads `HKLM\SYSTEM\CurrentControlSet\Control\CI\Policy\VerifiedAndReputablePolicyState`
and the test window says so before you pick a file, because Windows reports the refusal to Node
as a bare `spawn UNKNOWN` — no code, no message.

Turning SAC off is **irreversible without reinstalling Windows**, so it is not a step to take
casually for an experiment. The alternatives are a machine that has it off (any upgraded rather
than clean-installed Windows 11, and all of Windows 10), or WSL with the Linux binaries.

This matters beyond the experiment: it is a harder blocker than the SmartScreen warning noted
above. SmartScreen warns and lets the user through; SAC blocks outright. **Shipping local
transcription means signing the native binaries, not just the installer.**

## Building installers

```bash
npm run build:win     # NSIS installer  → dist/
npm run build:mac     # dmg (arm64 + x64)
npm run build:linux   # AppImage + deb
```

Nothing is code-signed yet. Windows will show a SmartScreen warning until the installer is signed;
macOS needs a Developer ID plus notarisation before the dmg will open on another machine, and the
microphone entitlement is already in `build/entitlements.mac.plist` for when that happens.

`nsis.runAfterFinish` is **off**, and that is deliberate. With it on, the finish page's "Run Capito"
checkbox calls `StdUtils::ExecShellAsUser` on the installer's UI thread, so the window stops
pumping messages until Windows has cold-started a 235 MB unsigned binary past Defender and
SmartScreen. Windows paints it as "not responding" and the installer looks hung at the last step.
Traced it: the window went unresponsive for ten seconds the instant the launch fired, and longer on
a cold cache. Signing the binary is what actually fixes the underlying delay; until then the
checkbox is simply not worth the way it makes a working install look broken. Launch from the
shortcut instead.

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
| `lib/tray.js` | the tray icon: the way back to a window that closed into the background, and the recording's controls |
| `lib/notifications.js` | native notifications on the page's behalf, click-to-open |
| `lib/power.js` | keeping the machine awake through a class |
| `lib/updater.js` | checking for, downloading and staging a new version |
| `lib/local-asr.js` | the local-transcription experiment (parked): sherpa-onnx, timing, peak RAM |
| `preload-local-asr.js` | its bridge, attached only to the test window |
| `renderer/local-asr-test.html` | the test window itself |
| `preload.js` | the whole `window.capitoDesktop` bridge: sign-in, notifications, activity, commands |
| `renderer/error.html` | the offline / crash page |

## Notifications, the tray, and keeping awake

These are a conversation between the shell and the page, over the bridge in `preload.js`. The
page decides *what* to say and *when* — it owns the schedule and the recorder — and the shell
decides *how*:

| Bridge call | Direction | What the shell does |
|---|---|---|
| `notify({ title, body, url, tag })` | page → shell | A native notification (`lib/notifications.js`). A click brings the window back and navigates to `url` client-side, so a recording in progress survives it. A newer notification with the same `tag` replaces the older. |
| `setActivity({ recording, paused, label, startedAt, nextClass, keepAwakeUntil })` | page → shell | Re-renders the tray (`lib/tray.js`) and holds a `prevent-app-suspension` power blocker until `keepAwakeUntil` (`lib/power.js`). The page re-reports every 30 seconds. |
| `onCommand(listener)` | shell → page | The tray's Start / Open capture / Finish and the global shortcut, plus `navigate` for notification clicks. |

On the page side (`../app-capito`): `src/lib/notify.ts` (`alertUser` — a native notification in
the shell, a toast plus a background-tab notification in a browser), `src/components/DesktopBridge.tsx`,
and `src/components/NotesReadyWatcher.tsx`, which announces notes the moment they are written,
however they got written. The 5-minute class reminder is in `src/hooks/useAutoRecord.ts`.

Three details worth knowing:

- **Windows needs an AppUserModelID** or it drops notifications silently. The packaged app claims
  `com.trycapito.desktop`, the appId the installer puts on its Start-menu shortcut; a dev run
  claims its own executable, which is why dev notifications say "Electron".
- **Keep-awake is `prevent-app-suspension`**, not display sleep: the screen may turn off, the
  system may not. Closing the lid still sleeps most laptops, and that is not ours to override —
  it is the student's explicit choice. The page asks from 15 minutes before a class until just
  after it should have started, and through every recording.
- **Every bridge member added after 1.0 is optional** in the page's types, so the live site keeps
  working in a 1.0.x shell that has not updated yet — it just falls back to toasts.

The page half ships with the web app and the shell half with a desktop release; neither breaks
without the other.

## Not done yet

- **Code signing**, per the note above. It is also what unblocks auto-update on macOS.
- **CI can publish** once `RELEASES_TOKEN` is set on this repository (see Shipping an update).
  Until then releases are built and uploaded from a laptop, as 1.0.0 and 1.0.1 were.
- **Waking a sleeping laptop** for a class. Keep-awake stops idle sleep; a laptop that is already
  asleep, or has its lid shut, cannot be woken by Electron — that needs an OS wake timer.

## Closing versus quitting

Closing the window hides it; the process stays up with a tray icon, and Capito only exits through
Quit in that tray menu (or File → Exit). This is what makes the schedule useful — `useAutoRecord`
in the web app ticks every 15 seconds and can only start a recording while the app is alive, so
closing the window had to stop meaning "quit".

Two details that follow from it:

- `webPreferences.backgroundThrottling` is **false**. Chromium throttles timers hard in a hidden
  window, which is exactly the state the app now spends most of its time in.
- the recording-in-flight warning moved from `close` to `before-quit`. Closing no longer interrupts
  a recording, so there is nothing to warn about until the process is really going away.
