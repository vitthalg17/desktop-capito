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
 * Windows only. Electron's loopback capture is not supported on macOS or
 * Linux, so there the handler is not installed, the page sees no
 * `systemAudio` on the bridge, and it offers the microphone only (a Mac
 * student can record a lecture tab's audio from Chrome instead).
 *
 * The prompt insists on a video track, so the primary screen is attached; the
 * page stops it the instant the stream arrives and keeps only the audio.
 */

const SUPPORTED = process.platform === 'win32';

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
      const [screen] = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 0, height: 0 },
      });
      if (!screen) {
        callback({});
        return;
      }
      callback({ video: screen, audio: 'loopback' });
    } catch (error) {
      console.warn('[system-audio] capture refused:', error && error.message);
      callback({});
    }
  });
}

module.exports = { applySystemAudio, SYSTEM_AUDIO_SUPPORTED: SUPPORTED };
