'use strict';

const path = require('node:path');
const {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  nativeTheme,
  Notification,
  session,
  shell,
  systemPreferences,
} = require('electron');

const { APP_URL, isInAppUrl, isAppOrigin } = require('./lib/urls');
const { keepAwakeUntil, releaseKeepAwake } = require('./lib/power');
const { showNotification } = require('./lib/notifications');
const { applySystemAudio, SYSTEM_AUDIO_SUPPORTED, SYSTEM_AUDIO_ARG } = require('./lib/systemAudio');
const { restoreWindowState, trackWindowState } = require('./lib/window-state');
const { buildMenu } = require('./lib/menu');
const { createTray } = require('./lib/tray');
const { initUpdater, checkNow: checkForUpdates, disposeUpdater } = require('./lib/updater');
/* ------------------------------------------------------------------ */
/* Local transcription — PARKED                                        */
/*                                                                     */
/* The experiment is intact but unwired: nothing below reaches it, and */
/* electron-builder no longer packages it. Transcription stays with    */
/* gpt-4o-mini-transcribe in the Supabase edge function, untouched.    */
/*                                                                     */
/* It got as far as real numbers on a 10-minute lecture (see "Local    */
/* transcription" in the README) and stopped on one thing: Hindi is    */
/* required, and the model that won on speed and memory is English     */
/* only. Whisper large-v3-turbo does Hindi at 2 GB and 4.8x real time; */
/* whether that is good enough was never measured, because the Hindi   */
/* recordings' audio is gone from storage.                             */
/*                                                                     */
/* To revive: uncomment this require, the four blocks marked PARKED    */
/* below, the menu item in lib/menu.js, and the two experiment entries */
/* in electron-builder.json's `files`. Then `npm run fetch:local-asr`. */
/* ------------------------------------------------------------------ */
// const localAsr = require('./lib/local-asr');
const {
  beginAuth,
  consumeAuthNonce,
  parseAuthDeepLink,
  findDeepLinkArg,
} = require('./lib/desktop-auth');

const isMac = process.platform === 'darwin';
const isLinux = process.platform === 'linux';

/** The scheme the browser hands a finished sign-in back on. */
const PROTOCOL = 'capito';

/**
 * Windows attributes a notification to an AppUserModelID, and drops it
 * silently if no Start-menu shortcut carries that ID. The installer's
 * shortcut carries the appId from electron-builder.json, so the packaged app
 * must claim the same one; a dev run claims its own executable instead.
 */
const APP_USER_MODEL_ID = 'com.trycapito.desktop';

/** Start a capture from anywhere, or bring the running one forward. */
const RECORD_SHORTCUT = 'CommandOrControl+Alt+R';

/** Matches the themeColor pair the site declares, so first paint never flashes. */
const BACKGROUND = { light: '#fafafa', dark: '#1a1a1a' };

/** Permissions the app legitimately asks for. Recording needs the first one. */
const ALLOWED_PERMISSIONS = new Set([
  'media',
  'notifications',
  'clipboard-read',
  'clipboard-sanitized-write',
  'fullscreen',
]);

let mainWindow = null;
let tray = null;
// PARKED: /** The local-transcription experiment's window, when it is open. */
// let asrWindow = null;
/** True once a real quit is under way, so the window may actually close. */
let isQuitting = false;
/** Set once the quit guard is satisfied, so quit is not blocked a second time. */
let quitConfirmed = false;
/** The background hint is worth saying once, not every time the window closes. */
let announcedBackground = false;
/** The page's last report of what is recording; see capito:activity. */
let activity = null;

/* ------------------------------------------------------------------ */
/* Session policy                                                      */
/* ------------------------------------------------------------------ */

/**
 * Google refuses OAuth from anything whose user agent looks like an embedded
 * browser, and Electron's default advertises itself twice over ("Capito/1.0.0
 * ... Electron/44.0.0"). Dropping those two tokens leaves an ordinary Chrome
 * UA, which is also what the site's own feature detection expects.
 */
function useBrowserLikeUserAgent() {
  app.userAgentFallback = app.userAgentFallback
    .replace(/\s?(Electron|Capito|capito-desktop)\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function applyPermissionPolicy(ses) {
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const origin = (details && details.requestingUrl) || contents.getURL();
    if (!isInAppUrl(origin) || !ALLOWED_PERMISSIONS.has(permission)) return callback(false);
    // Capito records audio only; a camera request would not be the app asking.
    if (permission === 'media' && details && (details.mediaTypes || []).includes('video')) {
      return callback(false);
    }
    return callback(true);
  });

  // Synchronous checks (navigator.permissions.query, and the device
  // enumeration the recorder does before it offers to start) come through here.
  ses.setPermissionCheckHandler((_contents, permission, requestingOrigin) => (
    ALLOWED_PERMISSIONS.has(permission) && isInAppUrl(requestingOrigin)
  ));

  // Microphones come through getUserMedia, not WebUSB/HID/Serial; nothing the
  // app does needs a raw device, so none is ever granted.
  ses.setDevicePermissionHandler(() => false);
}

/* ------------------------------------------------------------------ */
/* Navigation policy                                                   */
/* ------------------------------------------------------------------ */

function openExternally(url) {
  if (/^https?:/i.test(url) || /^mailto:/i.test(url)) shell.openExternal(url);
}

function applyNavigationPolicy(contents) {
  contents.on('will-navigate', (event, url) => {
    if (isInAppUrl(url) || url.startsWith('file://')) return;
    event.preventDefault();
    openExternally(url);
  });

  contents.setWindowOpenHandler(({ url, disposition }) => {
    // A real popup (window.open with features) is how OAuth consent and the
    // 3-D Secure step of a card payment hand off, so those get a window here.
    // A target=_blank link is just a link, and belongs in the real browser.
    if (disposition === 'new-window' || isInAppUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 720,
          autoHideMenuBar: true,
          backgroundColor: nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      };
    }
    openExternally(url);
    return { action: 'deny' };
  });
}

/* ------------------------------------------------------------------ */
/* The window                                                          */
/* ------------------------------------------------------------------ */

function showErrorPage(win, { code, description, url }) {
  const params = new URLSearchParams({
    code: String(code == null ? '' : code),
    description: description || '',
    url: url || APP_URL,
  });
  win.webContents.loadFile(path.join(__dirname, 'renderer', 'error.html'), {
    search: `?${params.toString()}`,
  });
}

function createWindow() {
  const { bounds, maximized } = restoreWindowState();

  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 480,
    minHeight: 520,
    show: false,
    title: 'Capito',
    backgroundColor: nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light,
    autoHideMenuBar: !isMac,
    // Linux alone needs the window icon set in code; Windows and macOS take it
    // from the executable. Spread rather than `icon: undefined`, which Electron
    // warns about on every launch, and `renderer/` rather than `build/` because
    // only the paths in electron-builder's `files` list survive packaging —
    // the same trap lib/tray.js documents.
    ...(isLinux ? { icon: path.join(__dirname, 'renderer', 'logo.png') } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      // A scheduled class starts while nobody is looking at the window, and
      // useAutoRecord only notices because its timer keeps firing. Chromium
      // would otherwise throttle it hard once the window is hidden.
      backgroundThrottling: false,
      // The recorder mixes the microphone and the computer's audio through
      // Web Audio, and a scheduled class starts with nobody clicking; an
      // AudioContext that waits for a gesture would record silence.
      autoplayPolicy: 'no-user-gesture-required',
      additionalArguments: SYSTEM_AUDIO_SUPPORTED ? [SYSTEM_AUDIO_ARG] : [],
    },
  });

  if (maximized) mainWindow.maximize();
  trackWindowState(mainWindow);
  applyNavigationPolicy(mainWindow.webContents);

  mainWindow.once('ready-to-show', () => mainWindow.show());

  // The site sets its own <title> per route; keep the OS window on the product.
  mainWindow.on('page-title-updated', (event) => event.preventDefault());

  mainWindow.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    // -3 is ERR_ABORTED, which every cancelled in-page navigation reports.
    if (!isMainFrame || code === -3) return;
    showErrorPage(mainWindow, { code, description, url });
  });

  mainWindow.webContents.on('render-process-gone', (_event, { reason }) => {
    if (reason === 'clean-exit') return;
    showErrorPage(mainWindow, {
      code: 'crash',
      description: `The page stopped responding (${reason}).`,
    });
  });

  mainWindow.on('close', handleClose);
  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.loadURL(APP_URL);
}

// PARKED — the local-transcription experiment's window.
// /**
//  * The local-transcription experiment.
//  *
//  * Its own window, its own preload, and a local file:// page — none of the
//  * shell's ordinary session policy applies to it, and more to the point the
//  * `capitoAsr` bridge it gets is never handed to anything loaded from the web.
//  */
// function openLocalAsrWindow() {
//   if (asrWindow && !asrWindow.isDestroyed()) {
//     asrWindow.show();
//     asrWindow.focus();
//     return;
//   }
//
//   asrWindow = new BrowserWindow({
//     width: 840,
//     height: 860,
//     title: 'Local transcription',
//     autoHideMenuBar: true,
//     backgroundColor: nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light,
//     webPreferences: {
//       preload: path.join(__dirname, 'preload-local-asr.js'),
//       contextIsolation: true,
//       nodeIntegration: false,
//       sandbox: true,
//     },
//   });
//
//   applyNavigationPolicy(asrWindow.webContents);
//   asrWindow.on('closed', () => { asrWindow = null; });
//   asrWindow.loadFile(path.join(__dirname, 'renderer', 'local-asr-test.html'));
// }

/**
 * The site already guards a recording or upload in flight with a beforeunload
 * handler, but Electron cancels such an unload silently — the window would just
 * refuse to close, with nothing on screen to say why. So ask the page the same
 * question ourselves and turn its answer into a dialog the user can act on.
 */
async function isWorkInFlight(win) {
  try {
    return await win.webContents.executeJavaScript(`(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    })()`, true);
  } catch {
    return false;
  }
}

/**
 * Closing the window puts Capito in the background instead of quitting it.
 *
 * A schedule can only start a recording while the app is alive, so the window
 * going away must not take the process with it. The tray icon is the way back
 * in, and Quit there is the way out.
 */
function handleClose(event) {
  if (isQuitting || !mainWindow) return;
  event.preventDefault();
  mainWindow.hide();
  announceBackground();
}

/** Worth saying once — the first time the window vanishes without quitting. */
function announceBackground() {
  if (announcedBackground || !Notification.isSupported()) return;
  announcedBackground = true;
  new Notification({
    title: 'Capito is still running',
    body: 'Scheduled classes keep recording. Quit from the tray icon to stop.',
  }).show();
}

/**
 * The updater has already made sure nothing is recording before it offers to
 * restart, so the guard below must not ask a second time — and must not be
 * able to cancel the quit, which would leave the installer running over a
 * live app.
 */
function allowQuitForInstall() {
  quitConfirmed = true;
  isQuitting = true;
}

/**
 * The recording guard belongs to quitting now rather than closing: closing
 * leaves the recording running, so there is nothing to warn about until the
 * process is actually about to go.
 */
function handleBeforeQuit(event) {
  if (quitConfirmed || !mainWindow || mainWindow.isDestroyed()) {
    isQuitting = true;
    return;
  }
  event.preventDefault();

  const win = mainWindow;
  isWorkInFlight(win).then((busy) => {
    if (win.isDestroyed()) return;
    if (busy) {
      // The window is probably hidden by now, and a dialog parented to a
      // hidden window is no warning at all.
      if (!win.isVisible()) win.show();
      const choice = dialog.showMessageBoxSync(win, {
        type: 'warning',
        title: 'Recording in progress',
        message: 'A recording or upload is still running.',
        detail: 'Quitting now discards the audio that has not been uploaded yet.',
        buttons: ['Keep Recording', 'Quit Anyway'],
        defaultId: 0,
        cancelId: 0,
      });
      if (choice !== 1) return;
    }
    quitConfirmed = true;
    isQuitting = true;
    app.quit();
  });
}

/* ------------------------------------------------------------------ */
/* The page's recording, seen from the tray                            */
/* ------------------------------------------------------------------ */

/**
 * Ask the page to do something with the capture. Starting or opening one
 * brings the window forward, since the capture card is where it happens;
 * finishing does not, because the whole point of finishing from the tray is
 * not having to look.
 */
function sendCommand(type) {
  if (type !== 'finish-recording') focusMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('capito:command', { type });
}

/** A notification was clicked: back to the window, at the thing it was about. */
function openFromNotification(path) {
  focusMainWindow();
  if (!path || !mainWindow || mainWindow.isDestroyed()) return;
  const current = mainWindow.webContents.getURL();
  if (isAppOrigin(current)) {
    // Client-side navigation keeps a recording in progress alive; a page
    // load would not.
    mainWindow.webContents.send('capito:command', { type: 'navigate', path });
  } else {
    mainWindow.loadURL(`${APP_URL}${path}`);
  }
}

function registerRecordShortcut() {
  try {
    const ok = globalShortcut.register(RECORD_SHORTCUT, () => {
      sendCommand(activity && activity.recording ? 'open-capture' : 'start-recording');
    });
    // Another app owns it: the tray still works, and saying nothing is
    // better than stealing a shortcut someone relies on.
    if (!ok) console.warn(`${RECORD_SHORTCUT} is taken by another app; the recording shortcut is off.`);
  } catch (error) {
    console.warn('Could not register the recording shortcut:', error && error.message);
  }
}

/** The IPC is only honoured from Capito's own pages, never from a popup or an error page. */
function fromApp(event) {
  const frame = event.senderFrame;
  return Boolean(frame && isAppOrigin(frame.url));
}

function sanitiseActivity(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const time = (value) => (Number.isFinite(value) ? value : null);
  const next = raw.nextClass && typeof raw.nextClass.title === 'string'
    ? { title: raw.nextClass.title.slice(0, 80), startsAt: time(raw.nextClass.startsAt) }
    : null;
  return {
    recording: raw.recording === true,
    paused: raw.paused === true,
    label: typeof raw.label === 'string' ? raw.label.slice(0, 80) : null,
    startedAt: time(raw.startedAt),
    nextClass: next && next.startsAt ? next : null,
    keepAwakeUntil: time(raw.keepAwakeUntil),
  };
}

/* ------------------------------------------------------------------ */
/* Sign-in handoff                                                     */
/* ------------------------------------------------------------------ */

/**
 * Claims `capito://`. In a packaged app that is a one-liner; running from
 * source, Windows needs the whole command line spelled out, because the thing
 * to launch is `electron.exe <project>` rather than the app itself.
 */
function registerProtocolClient() {
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
    }
    return;
  }
  app.setAsDefaultProtocolClient(PROTOCOL);
}

function focusMainWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/**
 * The browser has finished with Google and bounced the result back to us.
 * Loading /auth/oauth here rather than exchanging the code ourselves is the
 * whole point: the request carries this session's PKCE verifier cookie, which
 * is the only place the exchange can succeed.
 */
function handleAuthDeepLink(rawUrl) {
  const link = parseAuthDeepLink(rawUrl);
  if (!link) return;

  const verdict = consumeAuthNonce(link.nonce);

  if (verdict === 'mismatch') {
    console.warn('Ignoring a capito:// link that names a different sign-in.');
    return;
  }

  // Nothing was in flight: the app restarted, or the attempt timed out. The
  // code is unusable now (its verifier went with the old session), so the
  // useful thing is a login page rather than a window still saying "finish in
  // your browser". Done without stealing focus, since an unsolicited link
  // should never be able to yank the window forward.
  if (verdict === 'stale') {
    console.warn('A capito:// link arrived with no sign-in in flight; showing the login page.');
    const current = mainWindow ? mainWindow.webContents.getURL() : '';
    if (mainWindow && current.startsWith(`${APP_URL}/auth`)) {
      mainWindow.loadURL(`${APP_URL}/auth/login`);
    }
    return;
  }

  focusMainWindow();
  if (!mainWindow) return;

  if (link.error || !link.code) {
    const reason = link.error || 'No authorization code came back from Google.';
    mainWindow.loadURL(`${APP_URL}/auth/error?error=${encodeURIComponent(reason)}`);
    return;
  }

  const params = new URLSearchParams({ code: link.code, next: link.next });
  mainWindow.loadURL(`${APP_URL}/auth/oauth?${params.toString()}`);
}

/* ------------------------------------------------------------------ */
/* Lifecycle                                                           */
/* ------------------------------------------------------------------ */

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Windows and Linux deliver a capito:// link by launching the app again;
  // the single-instance lock turns that into this event on the running copy.
  app.on('second-instance', (_event, argv) => {
    focusMainWindow();
    const link = findDeepLinkArg(argv);
    if (link) handleAuthDeepLink(link);
  });

  // macOS delivers it as an event instead, and can do so before the app is ready.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    if (app.isReady()) handleAuthDeepLink(url);
    else app.whenReady().then(() => handleAuthDeepLink(url));
  });

  if (process.platform === 'win32') {
    app.setAppUserModelId(app.isPackaged ? APP_USER_MODEL_ID : process.execPath);
  }

  app.whenReady().then(async () => {
    useBrowserLikeUserAgent();
    registerProtocolClient();
    applyPermissionPolicy(session.defaultSession);
    applySystemAudio(session.defaultSession);

    // macOS gates the microphone at the OS level; asking here means the first
    // recording does not fail on a permission the app never requested.
    if (isMac) {
      try {
        await systemPreferences.askForMediaAccess('microphone');
      } catch {
        // Denied is a valid answer; the page surfaces it when recording starts.
      }
    }

    buildMenu({
      getWindow: () => mainWindow,
      goHome: (win) => win.loadURL(APP_URL),
      checkForUpdates: () => checkForUpdates({ fromMenu: true }),
      // PARKED: openLocalAsr: openLocalAsrWindow,
    });

    createWindow();
    tray = createTray({
      onOpen: () => focusMainWindow(),
      onQuit: () => app.quit(),
      onCommand: sendCommand,
      shortcutLabel: RECORD_SHORTCUT,
    });
    registerRecordShortcut();

    initUpdater({
      getWindow: () => mainWindow,
      // The recording lives in the page, so the page is the only thing that
      // can answer this. Same question the quit guard asks.
      isRecordingOrUploading: () =>
        (mainWindow && !mainWindow.isDestroyed() ? isWorkInFlight(mainWindow) : Promise.resolve(false)),
      beforeInstall: allowQuitForInstall,
      // A staged update gets a second way in, for the long stretches when the
      // window is closed and the tray is all there is.
      onStatusChange: (state) => tray && tray.setUpdateState(state),
    });

    // The window is hidden rather than gone now, so the old
    // "no windows left" check would never fire and a dock click would do
    // nothing. focusMainWindow re-creates it only if it really is missing.
    app.on('activate', () => focusMainWindow());
  });

  app.on('before-quit', handleBeforeQuit);
  app.on('will-quit', () => {
    disposeUpdater();
    globalShortcut.unregisterAll();
    releaseKeepAwake();
  });

  // Not a reason to quit any more: the window hides rather than closes, and
  // the tray keeps Capito reachable. Quitting is always deliberate now.
  app.on('window-all-closed', () => {});

  ipcMain.on('capito:retry', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.loadURL(APP_URL);
  });

  ipcMain.on('capito:open-app-in-browser', () => shell.openExternal(APP_URL));

  ipcMain.handle('capito:begin-auth', () => beginAuth());

  // The page asks for exactly one thing here: Google's consent URL. Anything
  // else it wants opened goes through the link handling above, which is why
  // this is an allowlist and not a pass-through to shell.openExternal.
  ipcMain.handle('capito:open-external', async (_event, url) => {
    if (typeof url !== 'string' || !url.startsWith('https://') || !isInAppUrl(url)) {
      console.warn(`Refused to open ${String(url).slice(0, 120)} externally.`);
      return false;
    }
    await shell.openExternal(url);
    return true;
  });

  // PARKED — the experiment's two calls.
  // ipcMain.handle('capito-asr:status', () => localAsr.status());
  // ipcMain.handle('capito-asr:transcribe', (_event, wav, options) =>
  //   localAsr.transcribeWavBuffer(wav, options || {}));

  ipcMain.on('capito:notify', (event, payload) => {
    if (!fromApp(event)) return;
    showNotification(payload, openFromNotification);
  });

  ipcMain.on('capito:activity', (event, raw) => {
    if (!fromApp(event)) return;
    activity = sanitiseActivity(raw);
    if (!activity) return;
    keepAwakeUntil(activity.keepAwakeUntil);
    if (tray) tray.setActivity(activity);
  });

  // The share prompt refuses to open without a user gesture, and a scheduled
  // online class starts with nobody at the keyboard. Running a no-op with
  // `userGesture` gives the page the same few seconds of activation a click
  // would, and nothing else.
  ipcMain.handle('capito:activate', async (event) => {
    if (!fromApp(event)) return false;
    await event.sender.executeJavaScript('0', true);
    return true;
  });

  ipcMain.handle('capito:app-info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    appUrl: APP_URL,
  }));

  // Refuse a bad certificate rather than prompting: the app talks to a handful
  // of origins and none of them should ever present one.
  app.on('certificate-error', (event, _contents, url, error, _cert, callback) => {
    console.error(`Certificate error for ${url}: ${error}`);
    callback(false);
  });
}

