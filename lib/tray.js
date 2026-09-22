'use strict';

const path = require('node:path');
const { Menu, Tray, nativeImage } = require('electron');

/**
 * The tray icon is what makes closing the window safe to reinterpret.
 *
 * Capito closes to the background rather than quitting, because a scheduled
 * class has to be able to start recording with no window on screen. Something
 * has to say the app is still there and give a way back to it, and on Windows
 * and Linux that is the tray.
 *
 * `renderer/logo.png` rather than `build/icon.png` on purpose: only the paths
 * in electron-builder's `files` list exist in a packaged build, and `build/`
 * is not one of them.
 */
function createTray({ onOpen, onQuit }) {
  const image = nativeImage
    .createFromPath(path.join(__dirname, '..', 'renderer', 'logo.png'))
    .resize({ width: 16, height: 16 });

  const tray = new Tray(image);

  /**
   * Rebuilt whenever the updater has something new to say. A staged update is
   * the one thing the tray has to be able to report: the window is closed for
   * most of a lecture, so the tray menu is the only surface left.
   */
  const render = (update) => {
    const staged = update && update.status === 'ready';
    tray.setToolTip(staged ? `Capito — ${update.readyVersion} ready` : 'Capito');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Capito', click: onOpen },
      ...(staged
        ? [
            { type: 'separator' },
            // Quitting is what applies it, so this says what it does rather
            // than pretending to be a separate "install" action.
            { label: `Update to ${update.readyVersion} on quit`, enabled: false },
          ]
        : []),
      { type: 'separator' },
      { label: 'Quit Capito', click: onQuit },
    ]));
  };

  render(null);

  // A plain click is the obvious way back to the window; on macOS the menu
  // bar item opens its menu instead, which is the platform convention.
  tray.on('click', onOpen);

  tray.setUpdateState = render;
  return tray;
}

module.exports = { createTray };
