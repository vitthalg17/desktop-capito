'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * The only bridge between the site and the shell.
 *
 * The offline page's Retry button, Google sign-in in the real browser, and
 * the tray: notifications, the recording state, and the tray's commands back
 * to the page. Nothing here gives the page filesystem, process, or network
 * reach it would not have in a browser.
 */
contextBridge.exposeInMainWorld('capitoDesktop', {
  isDesktop: true,
  platform: process.platform,
  /** Reload the app's home URL — used by the offline page. */
  retry: () => ipcRenderer.send('capito:retry'),
  /** Hand the current session off to the user's real browser. */
  openInBrowser: () => ipcRenderer.send('capito:open-app-in-browser'),
  /** { version, platform, appUrl } */
  getAppInfo: () => ipcRenderer.invoke('capito:app-info'),
  /**
   * Arms the shell for one sign-in and returns a single-use nonce; the app
   * puts it in the OAuth redirect URL so the capito:// link that comes back
   * can be tied to a flow this app actually started.
   */
  beginAuth: () => ipcRenderer.invoke('capito:begin-auth'),
  /** Open a URL in the default browser. Only auth origins are accepted. */
  openExternal: (url) => ipcRenderer.invoke('capito:open-external', url),
  /**
   * A native notification. `url` is an in-app path opened when it is clicked;
   * `tag` replaces an earlier notification about the same thing.
   */
  notify: (payload) => ipcRenderer.send('capito:notify', payload),
  /**
   * What is recording and what is coming up: drives the tray, and how long
   * the shell keeps the machine from sleeping.
   */
  setActivity: (activity) => ipcRenderer.send('capito:activity', activity),
  /**
   * The shell captures the computer's own audio when the page asks for a
   * screen share: no picker, and it hears other apps. Windows, and macOS
   * 14.2 or later; lib/systemAudio.js decides, and passes the answer in.
   */
  systemAudio: process.argv.includes('--capito-system-audio'),
  /** Lend the page a user gesture, for a class that starts unattended. */
  activate: () => ipcRenderer.invoke('capito:activate'),
  /**
   * The tray menu and the global shortcut, asking the page to start, open or
   * finish a capture. Returns the unsubscribe.
   */
  onCommand: (listener) => {
    const handler = (_event, command) => listener(command);
    ipcRenderer.on('capito:command', handler);
    return () => ipcRenderer.removeListener('capito:command', handler);
  },
});
