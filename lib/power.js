'use strict';

const { powerSaveBlocker } = require('electron');

/**
 * Keeping the laptop awake for a class.
 *
 * The page says how long, as an absolute time: through a recording, and from
 * a few minutes before a scheduled class until just after it should have
 * started. A laptop that goes to sleep on its idle timer at 9:58 misses the
 * 10:00 lecture entirely, and nothing short of an OS wake timer can bring it
 * back — so the only fix is not letting it sleep in the first place.
 *
 * `prevent-app-suspension` rather than `prevent-display-sleep`: the screen is
 * free to turn off, which is most of the battery, while the system stays up.
 * Closing the lid is the student's explicit choice and still sleeps the
 * machine on most power settings; that is not ours to override.
 */

let blockerId = null;
let releaseTimer = null;

function log(...args) {
  console.log('[power]', ...args);
}

function release() {
  clearTimeout(releaseTimer);
  releaseTimer = null;
  if (blockerId !== null && powerSaveBlocker.isStarted(blockerId)) {
    powerSaveBlocker.stop(blockerId);
    log('letting the machine sleep again');
  }
  blockerId = null;
}

/** Stay awake until `until` (epoch ms); null or a past time lets go. */
function keepAwakeUntil(until) {
  const now = Date.now();
  if (!Number.isFinite(until) || until <= now) {
    release();
    return;
  }
  if (blockerId === null || !powerSaveBlocker.isStarted(blockerId)) {
    blockerId = powerSaveBlocker.start('prevent-app-suspension');
    log(`keeping the machine awake until ${new Date(until).toLocaleTimeString()}`);
  }
  clearTimeout(releaseTimer);
  // A ceiling, so a page that stops reporting cannot hold the machine awake
  // forever; the page re-asserts every 30 seconds while it still wants it.
  releaseTimer = setTimeout(release, Math.min(until - now, 12 * 60 * 60 * 1000));
}

module.exports = { keepAwakeUntil, releaseKeepAwake: release };
