'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, screen } = require('electron');

/**
 * Remembers where the window was, so reopening the app puts it back rather
 * than dealing a fresh 1280x840 in the middle of whichever display is primary.
 *
 * Saved bounds are validated against the displays that exist *now*: unplugging
 * the monitor a window was on would otherwise restore it off-screen, where it
 * cannot be dragged back.
 */

const DEFAULTS = { width: 1280, height: 840 };
const SAVE_DEBOUNCE_MS = 400;

function stateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function isVisibleOnSomeDisplay(bounds) {
  return screen.getAllDisplays().some(({ workArea }) => {
    // Enough of the title bar has to land inside a work area to grab it.
    const overlapX = Math.min(bounds.x + bounds.width, workArea.x + workArea.width)
      - Math.max(bounds.x, workArea.x);
    const overlapY = Math.min(bounds.y + bounds.height, workArea.y + workArea.height)
      - Math.max(bounds.y, workArea.y);
    return overlapX > 120 && overlapY > 60;
  });
}

function restoreWindowState() {
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch {
    return { bounds: { ...DEFAULTS }, maximized: false };
  }

  const { x, y, width, height, maximized } = saved ?? {};
  const bounds = {
    width: Number.isFinite(width) ? width : DEFAULTS.width,
    height: Number.isFinite(height) ? height : DEFAULTS.height,
  };
  if (Number.isFinite(x) && Number.isFinite(y) && isVisibleOnSomeDisplay({ x, y, ...bounds })) {
    bounds.x = x;
    bounds.y = y;
  }
  return { bounds, maximized: maximized === true };
}

function trackWindowState(win) {
  let timer = null;

  const save = () => {
    if (win.isDestroyed()) return;
    // getNormalBounds() is the un-maximized geometry, which is what should be
    // restored when the user un-maximizes later.
    const bounds = win.getNormalBounds();
    const state = { ...bounds, maximized: win.isMaximized() };
    try {
      fs.writeFileSync(stateFile(), JSON.stringify(state, null, 2));
    } catch {
      // A window that cannot remember its position is not worth an error.
    }
  };

  const scheduleSave = () => {
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_DEBOUNCE_MS);
  };

  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);
  win.on('maximize', scheduleSave);
  win.on('unmaximize', scheduleSave);
  win.on('close', () => {
    clearTimeout(timer);
    save();
  });
}

module.exports = { restoreWindowState, trackWindowState };
