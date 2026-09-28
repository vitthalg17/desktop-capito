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
 * It is also the recording's face while the window is closed: the icon grows
 * a red dot, the tooltip names the class, and the menu can open or finish the
 * capture without the window ever coming back.
 *
 * `renderer/` rather than `build/` on purpose: only the paths in
 * electron-builder's `files` list exist in a packaged build, and `build/`
 * is not one of them.
 */

function icon(name) {
  return nativeImage.createFromPath(path.join(__dirname, '..', 'renderer', name)).resize({ width: 16, height: 16 });
}

function clock(epochMs) {
  return new Date(epochMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * @param {object} handlers
 * @param {() => void} handlers.onOpen
 * @param {() => void} handlers.onQuit
 * @param {(type: 'start-recording'|'open-capture'|'finish-recording') => void} handlers.onCommand
 * @param {string} handlers.shortcutLabel  shown beside "Start recording"
 */
function createTray({ onOpen, onQuit, onCommand, shortcutLabel }) {
  const idleIcon = icon('logo.png');
  const recordingIcon = icon('tray-recording.png');
  const tray = new Tray(idleIcon);

  let update = null;
  let activity = null;
  let lastKey = '';

  /**
   * Rebuilt only when something it shows changes: the page reports every
   * 30 seconds, and rebuilding a native menu that often flickers on Windows.
   */
  const render = () => {
    const recording = Boolean(activity && activity.recording);
    const paused = Boolean(activity && activity.paused);
    const staged = update && update.status === 'ready';
    const next = !recording && activity && activity.nextClass;

    const key = JSON.stringify([
      recording,
      paused,
      activity && activity.label,
      activity && activity.startedAt,
      next && next.title,
      next && next.startsAt,
      staged && update.readyVersion,
    ]);
    if (key === lastKey) return;
    lastKey = key;

    tray.setImage(recording ? recordingIcon : idleIcon);
    tray.setToolTip(
      recording
        ? `Capito — ${paused ? 'paused' : 'recording'} ${activity.label || ''}`.trim()
        : staged
          ? `Capito — ${update.readyVersion} ready`
          : 'Capito'
    );

    const template = [];
    if (recording) {
      const since = activity.startedAt ? ` since ${clock(activity.startedAt)}` : '';
      template.push(
        { label: `${paused ? 'Paused' : 'Recording'}: ${activity.label || 'New capture'}${since}`, enabled: false },
        { label: 'Open capture', click: () => onCommand('open-capture') },
        { label: 'Finish and save', click: () => onCommand('finish-recording') },
        { type: 'separator' }
      );
    } else {
      template.push({
        label: 'Start recording',
        accelerator: shortcutLabel || undefined,
        click: () => onCommand('start-recording'),
      });
      if (next) {
        template.push({ label: `Next: ${next.title} at ${clock(next.startsAt)}`, enabled: false });
      }
      template.push({ type: 'separator' });
    }
    template.push({ label: 'Open Capito', click: onOpen });
    if (staged) {
      template.push(
        { type: 'separator' },
        // Quitting is what applies it, so this says what it does rather than
        // pretending to be a separate "install" action.
        { label: `Update to ${update.readyVersion} on quit`, enabled: false }
      );
    }
    template.push({ type: 'separator' }, { label: 'Quit Capito', click: onQuit });
    tray.setContextMenu(Menu.buildFromTemplate(template));
  };

  render();

  // A plain click is the obvious way back to the window; on macOS the menu
  // bar item opens its menu instead, which is the platform convention.
  tray.on('click', onOpen);

  tray.setUpdateState = (state) => {
    update = state;
    render();
  };
  tray.setActivity = (next) => {
    activity = next;
    render();
  };
  return tray;
}

module.exports = { createTray };
