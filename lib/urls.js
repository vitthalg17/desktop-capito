'use strict';

/**
 * Which URLs are allowed to stay inside the app window.
 *
 * Paying leaves the app's own origin: Razorpay Checkout runs on its own domain
 * and hands off to a bank for 3-D Secure, and both have to come back to us.
 *
 * Google and Supabase are on this list for two reasons. They are the origins
 * `openExternal` will hand to the browser for a sign-in, and they are also the
 * fallback path: if a build ever runs against a deployment without the
 * /auth/desktop handoff page, consent in-window is better than a dead end.
 *
 * Anything not listed is somebody else's site and belongs in a real browser.
 */

/** The site this shell wraps. `npm run dev` points it at a local Next server. */
const APP_URL = process.env.CAPITO_URL || 'https://app.trycapito.com';
const APP_HOST = new URL(APP_URL).host;

const IN_APP_HOSTS = new Set([
  APP_HOST,
  'accounts.google.com',
  'accounts.youtube.com',
]);

const IN_APP_HOST_SUFFIXES = [
  '.supabase.co',   // the OAuth hop Supabase owns
  '.google.com',    // consent screens redirect around inside google.com
  '.razorpay.com',  // Checkout, and its 3-D Secure handoff
];

function isInAppUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (IN_APP_HOSTS.has(url.host)) return true;
  return IN_APP_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix));
}

/** True for the app's own pages, which is a stricter test than isInAppUrl. */
function isAppOrigin(value) {
  try {
    return new URL(value).host === APP_HOST;
  } catch {
    return false;
  }
}

module.exports = { APP_URL, APP_HOST, isInAppUrl, isAppOrigin };
