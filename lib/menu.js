'use strict';

const { app, Menu, shell, dialog } = require('electron');
const { APP_URL } = require('./urls');

const SUPPORT_EMAIL = 'contact@vitthalgoel.com';
const isMac = process.platform === 'darwin';

/**
 * The menu is mostly standard roles. What it adds over the default is the
 * browser affordances a wrapped web app still needs — Back, Forward, Home and
 * Reload — because there is no address bar to fall back on when a page ends up
 * somewhere unexpected.
 */
function buildMenu({ getWindow, goHome, checkForUpdates }) {
  const withWindow = (fn) => () => {
    const win = getWindow();
    if (win && !win.isDestroyed()) fn(win);
  };

  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'Home',
          accelerator: 'CmdOrCtrl+Shift+H',
          click: withWindow(goHome),
        },
        {
          label: 'Open in Browser',
          click: withWindow((win) => shell.openExternal(win.webContents.getURL() || APP_URL)),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        {
          label: 'Back',
          accelerator: isMac ? 'Cmd+[' : 'Alt+Left',
          click: withWindow((win) => win.webContents.navigationHistory.goBack()),
        },
        {
          label: 'Forward',
          accelerator: isMac ? 'Cmd+]' : 'Alt+Right',
          click: withWindow((win) => win.webContents.navigationHistory.goForward()),
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        {
          label: 'Check for Updates…',
          click: () => checkForUpdates(),
        },
        // PARKED — the local-transcription experiment. See main.js.
        // {
        //   label: 'Local Transcription (experiment)…',
        //   click: () => openLocalAsr(),
        // },
        { type: 'separator' },
        {
          label: 'Capito on the Web',
          click: () => shell.openExternal(APP_URL),
        },
        {
          label: 'Contact Support',
          click: () => shell.openExternal(`mailto:${SUPPORT_EMAIL}`),
        },
        ...(isMac ? [] : [
          { type: 'separator' },
          {
            label: 'About Capito',
            click: withWindow((win) => {
              dialog.showMessageBox(win, {
                type: 'info',
                title: 'About Capito',
                message: `Capito ${app.getVersion()}`,
                detail: `Electron ${process.versions.electron} · Chromium ${process.versions.chrome}\n${APP_URL}`,
                buttons: ['OK'],
              });
            }),
          },
        ]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

module.exports = { buildMenu };
