'use strict';

const path = require('node:path');
const { Notification } = require('electron');

/**
 * Native notifications on the page's behalf.
 *
 * The page could use the web Notification API, and in a browser tab it does.
 * In the shell, native ones do three things the web API cannot: they show
 * even when the window is closed to the tray (the web API checks visibility),
 * they carry Capito's icon, and a click can bring the window back and open
 * the note the notification is about.
 *
 * Every live notification is held here until it is clicked or closed. On
 * Windows a garbage-collected Notification loses its click handler, and a
 * toast clicked from the Action Center an hour later must still open the
 * right note.
 */

const ICON = path.join(__dirname, '..', 'renderer', 'logo.png');
const MAX_LIVE = 30;

/** tag → notification, so a newer alert about the same thing replaces the older. */
const byTag = new Map();
const live = new Set();

function forget(notification, tag) {
  live.delete(notification);
  if (tag && byTag.get(tag) === notification) byTag.delete(tag);
}

/** Only in-app paths may ride along; nothing may point the window elsewhere. */
function safePath(url) {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') ? url : null;
}

/**
 * @param {{ title: string, body: string, url?: string, tag?: string }} payload
 * @param {(path: string|null) => void} onClick
 */
function showNotification(payload, onClick) {
  if (!Notification.isSupported() || !payload || typeof payload.title !== 'string') return;
  const title = payload.title.slice(0, 120);
  const body = String(payload.body || '').slice(0, 400);
  const tag = typeof payload.tag === 'string' ? payload.tag.slice(0, 100) : null;
  const target = safePath(payload.url);

  if (tag && byTag.has(tag)) byTag.get(tag).close();

  const notification = new Notification({ title, body, icon: ICON });
  notification.on('click', () => {
    forget(notification, tag);
    onClick(target);
  });
  notification.on('close', () => forget(notification, tag));

  live.add(notification);
  if (tag) byTag.set(tag, notification);
  if (live.size > MAX_LIVE) forget(live.values().next().value, null);
  notification.show();
}

module.exports = { showNotification };
