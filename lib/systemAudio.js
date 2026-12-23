'use strict';

const { desktopCapturer } = require('electron');
const { isAppOrigin } = require('./urls');

/**
 * Recording what the computer plays, for online lectures.
 *
 * The page asks for it the only way a web page can — getDisplayMedia, the
 * screen-share prompt — and in a browser the student picks a tab and ticks
 * "Share audio". Here the shell answers that request itself: no picker, and
 * the audio is the whole system's loopback, so it hears the Zoom and Teams
 * apps too, not just a browser tab.
 *
 * Windows, and macOS 14.2 or later, where Electron records through Apple's
 * Core Audio taps. macOS asks the student once for "System Audio Recording",
 * with NSAudioCaptureUsageDescription from electron-builder.json as the
 * reason; without that key it records silence and reports nothing. If the
 * student refuses, the track arrives already ended, and the page falls back
 * to the microphone. Older Macs and Linux have no loopback, so the handler is
 * not installed, the page sees no `systemAudio` on the bridge, and it offers
 * the microphone only.
 */

const isMac = process.platform === 'darwin';

function macHasAudioTaps() {
  const [major = 0, minor = 0] = process.getSystemVersion().split('.').map(Number);
  return major > 14 || (major === 14 && minor >= 2);
}

const SUPPORTED = process.platform === 'win32' || (isMac && macHasAudioTaps());

/** How the window tells its sandboxed preload, which cannot require this file. */
const SYSTEM_AUDIO_ARG = '--capito-system-audio';

/**
 * getDisplayMedia insists on a video track; the page stops it the instant the
 * stream arrives and keeps only the audio. On Windows that is the primary
 * screen. On a Mac, capturing the screen would cost a second, scarier
 * permission prompt for pictures nobody keeps, so Capito's own page stands in.
 */
async function videoSource(request) {
  if (isMac) return request.frame;
  const [screen] = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 0, height: 0 },
  });
  return screen;
}

function applySystemAudio(ses) {
  if (!SUPPORTED) return;
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    const origin = request.securityOrigin || (request.frame && request.frame.url) || '';
    // Nothing but Capito's own pages may capture the computer's audio.
    if (!isAppOrigin(origin) || !request.audioRequested) {
      callback({});
      return;
    }
    try {
      const video = await videoSource(request);
      if (!video) {
        callback({});
        return;
      }
      callback({ video, audio: 'loopback' });
    } catch (error) {
      console.warn('[system-audio] capture refused:', error && error.message);
      callback({});
    }
  });
}

module.exports = { applySystemAudio, SYSTEM_AUDIO_SUPPORTED: SUPPORTED, SYSTEM_AUDIO_ARG };
