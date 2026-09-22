'use strict';

const { app, dialog, Notification } = require('electron');
const { autoUpdater } = require('electron-updater');

/**
 * Shipping a new version to an installed copy.
 *
 * The shell is thin — most of Capito is the web app, which updates itself the
 * moment it is deployed — so these updates are for the parts a deploy cannot
 * reach: the window, the sign-in handoff, the tray, this file. Rare, but
 * without a way to push them an installed copy is frozen at whatever version
 * it was installed at, and the `capito://` handoff in particular is the kind
 * of thing that has to be fixable after the fact.
 *
 * Everything here is shaped by one fact: Capito is not a foreground app. It
 * lives in the tray for hours at a time and it is usually recording. So
 *
 * - it never downloads while a recording or upload is in flight. The student's
 *   bandwidth is being used to ship lecture audio, and a 90 MB installer
 *   competing with that is the wrong trade.
 * - it never restarts on its own. `autoInstallOnAppQuit` means the update is
 *   applied when the user actually quits, which is the only moment we know
 *   nothing is being lost. "Restart now" is offered, never taken.
 * - it is quiet when nobody asked. A background check that fails (offline, or
 *   an unsigned macOS build, which cannot self-update at all) is logged and
 *   dropped. Only a check the user started from the menu answers back.
 */

/** Six hours. A tray app runs for days; a daily-ish check is plenty. */
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Let the window settle — and the student get signed in — before checking. */
const FIRST_CHECK_DELAY_MS = 60 * 1000;
/** How long to wait before retrying a download that was deferred by a class. */
const BUSY_RETRY_MS = 10 * 60 * 1000;

let deps = null;
/** 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error' */
let status = 'idle';
/** The version waiting to be installed, once one is. */
let readyVersion = null;
/** True while the user is watching a check they started from the menu. */
let userInitiated = false;
let pollTimer = null;
let busyRetryTimer = null;

function log(...args) {
  console.log('[updater]', ...args);
}

/** Only the main window is a sensible parent; a dialog needs one to attach to. */
function parentWindow() {
  const win = deps && deps.getWindow();
  return win && !win.isDestroyed() ? win : null;
}

/**
 * True while there is audio Capito has not finished with. Asking the page is
 * the only honest way to know: the recording lives in the renderer.
 */
async function isBusy() {
  if (!deps) return false;
  try {
    return await deps.isRecordingOrUploading();
  } catch {
    // If the page cannot answer, assume it is busy. Deferring an update costs
    // six hours; guessing wrong the other way costs a lecture.
    return true;
  }
}

function setStatus(next) {
  status = next;
  if (deps && deps.onStatusChange) deps.onStatusChange(getState());
}

function getState() {
  return { status, readyVersion, supported: app.isPackaged };
}

/* ------------------------------------------------------------------ */
/* The download, once one is on offer                                  */
/* ------------------------------------------------------------------ */

function clearBusyRetry() {
  if (busyRetryTimer) {
    clearTimeout(busyRetryTimer);
    busyRetryTimer = null;
  }
}

/**
 * Start the download, unless a recording is running — in which case try again
 * in ten minutes rather than giving up on this version entirely.
 */
async function downloadWhenIdle(version) {
  clearBusyRetry();

  if (await isBusy()) {
    log(`holding ${version} back: a recording or upload is in flight`);
    busyRetryTimer = setTimeout(() => downloadWhenIdle(version), BUSY_RETRY_MS);
    return;
  }

  setStatus('downloading');
  try {
    await autoUpdater.downloadUpdate();
  } catch (error) {
    // update-error reports it; this catch only stops an unhandled rejection.
    log('download failed:', error && error.message);
  }
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

function wireEvents() {
  autoUpdater.on('update-available', (info) => {
    log(`${info.version} is available (running ${app.getVersion()})`);
    setStatus('available');
    if (userInitiated) {
      userInitiated = false;
      const win = parentWindow();
      const message = `Capito ${info.version} is available.`;
      const detail = 'It downloads in the background and installs the next time you quit Capito — a recording is never interrupted.';
      if (win) dialog.showMessageBox(win, { type: 'info', title: 'Update available', message, detail, buttons: ['OK'] });
    }
    downloadWhenIdle(info.version);
  });

  autoUpdater.on('update-not-available', () => {
    log('already on the latest version');
    setStatus('idle');
    if (userInitiated) {
      userInitiated = false;
      const win = parentWindow();
      if (win) {
        dialog.showMessageBox(win, {
          type: 'info',
          title: 'No updates',
          message: `Capito ${app.getVersion()} is up to date.`,
          buttons: ['OK'],
        });
      }
    }
  });

  autoUpdater.on('update-downloaded', async (info) => {
    log(`${info.version} downloaded and staged for the next quit`);
    readyVersion = info.version;
    setStatus('ready');

    // Restarting now is only ever an offer, and only when there is nothing to
    // lose by taking it. Either way the update is already staged: quitting
    // normally, whenever that happens, applies it.
    if (await isBusy()) {
      announceReady(info.version);
      return;
    }

    const win = parentWindow();
    if (!win || !win.isVisible()) {
      announceReady(info.version);
      return;
    }

    const choice = dialog.showMessageBoxSync(win, {
      type: 'info',
      title: 'Update ready',
      message: `Capito ${info.version} is ready to install.`,
      detail: 'Restarting takes a few seconds. You can also leave it — the update installs by itself the next time you quit Capito.',
      buttons: ['Later', 'Restart Now'],
      defaultId: 1,
      cancelId: 0,
    });
    if (choice === 1) quitAndInstall();
  });

  autoUpdater.on('error', (error) => {
    const message = (error && error.message) || String(error);
    log('error:', message);
    setStatus('error');
    if (!userInitiated) return;
    userInitiated = false;
    const win = parentWindow();
    if (!win) return;
    dialog.showMessageBox(win, {
      type: 'error',
      title: 'Could not check for updates',
      message: 'Capito could not reach the update server.',
      detail: `${message}\n\nThe latest installer is always at trycapito.com.`,
      buttons: ['OK'],
    });
  });
}

/** A notification rather than a dialog: the window is usually not on screen. */
function announceReady(version) {
  if (!Notification.isSupported()) return;
  new Notification({
    title: `Capito ${version} is ready`,
    body: 'It installs the next time you quit Capito. Nothing is interrupted.',
  }).show();
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

function checkNow({ fromMenu = false } = {}) {
  if (!app.isPackaged) {
    log('not a packaged build, nothing to update');
    if (fromMenu) {
      const win = parentWindow();
      if (win) {
        dialog.showMessageBox(win, {
          type: 'info',
          title: 'Updates',
          message: 'This is a development build.',
          detail: 'Updates only apply to an installed copy of Capito.',
          buttons: ['OK'],
        });
      }
    }
    return;
  }

  // Already downloaded: there is nothing left to check, only to install.
  if (status === 'ready') {
    if (fromMenu) {
      const win = parentWindow();
      if (win) {
        const choice = dialog.showMessageBoxSync(win, {
          type: 'info',
          title: 'Update ready',
          message: `Capito ${readyVersion} is downloaded and ready.`,
          detail: 'It installs the next time you quit Capito.',
          buttons: ['Later', 'Restart Now'],
          defaultId: 1,
          cancelId: 0,
        });
        if (choice === 1) quitAndInstall();
      }
    }
    return;
  }

  if (status === 'downloading') return;

  if (fromMenu) userInitiated = true;
  setStatus('checking');
  autoUpdater.checkForUpdates().catch((error) => {
    // The 'error' event has already reported it to the user if they asked.
    log('check failed:', error && error.message);
  });
}

/**
 * Restart into the new version.
 *
 * Silent, and deliberately: this is the assisted NSIS installer, and walking
 * a student back through "choose an installation directory" to apply a patch
 * would be absurd. `/S` reuses the directory they picked the first time.
 * electron-updater falls back to the visible installer if the silent run
 * fails, so a locked file or a UAC prompt is not a dead end.
 */
function quitAndInstall() {
  if (status !== 'ready') return;
  // The quit guard would otherwise ask about a recording the updater has
  // already ruled out, and a cancelled quit here leaves the installer
  // rewriting the files of a still-running app.
  if (deps && deps.beforeInstall) deps.beforeInstall();
  autoUpdater.quitAndInstall(true, true);
}

/**
 * @param {object} options
 * @param {() => Electron.BrowserWindow|null} options.getWindow
 * @param {() => Promise<boolean>} options.isRecordingOrUploading
 * @param {() => void} [options.beforeInstall] release the quit guard
 * @param {(state: object) => void} [options.onStatusChange]
 */
function initUpdater(options) {
  deps = options;

  // Downloading is ours to time, not electron-updater's: see downloadWhenIdle.
  autoUpdater.autoDownload = false;
  // The point of the whole design. A staged update is applied on a real quit,
  // so the app never chooses the moment to disappear.
  autoUpdater.autoInstallOnAppQuit = true;

  wireEvents();

  if (!app.isPackaged) {
    log('development build: update checks are off');
    return;
  }

  setTimeout(() => checkNow(), FIRST_CHECK_DELAY_MS);
  pollTimer = setInterval(() => checkNow(), CHECK_INTERVAL_MS);
}

function disposeUpdater() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  clearBusyRetry();
}

module.exports = { initUpdater, checkNow, quitAndInstall, getState, disposeUpdater };
