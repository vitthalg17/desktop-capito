'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * The only bridge between the site and the shell.
 *
 * Two things use it: the offline page's Retry button, and `isDesktop`, which
 * lets the web app tell a desktop session apart from a browser tab if it ever
 * wants to (hiding an "install the app" prompt, say). Nothing here gives the
 * page filesystem, process, or network reach it would not have in a browser.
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
});
