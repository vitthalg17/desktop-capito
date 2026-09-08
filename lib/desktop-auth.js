'use strict';

const crypto = require('node:crypto');

/**
 * The desktop half of Google sign-in.
 *
 * Consent happens in the user's real browser (Google refuses embedded web
 * views), so the authorization code has to come back over a `capito://` link.
 * Any page in any browser can fire one of those, which is why a sign-in is
 * armed first: `beginAuth()` mints a nonce that the app puts in its redirect
 * URL, and a link that does not echo it back is dropped.
 *
 * PKCE already makes a stolen code useless — the exchange needs the verifier
 * cookie that only this session holds — so the nonce is a second lock, not the
 * only one. It also means a stale link from an abandoned attempt cannot yank
 * the window off whatever the user is doing.
 */

const NONCE_TTL_MS = 5 * 60 * 1000;

/** The one sign-in currently in flight, if any. */
let pending = null;

function beginAuth() {
  pending = { nonce: crypto.randomUUID(), startedAt: Date.now() };
  return pending.nonce;
}

/**
 * Judges an incoming link's nonce, once. Three outcomes, because they deserve
 * different treatment:
 *
 * - `ok`       this app started this sign-in; finish it
 * - `stale`    nothing is in flight — the app was restarted mid-sign-in, or the
 *              attempt timed out. Nobody is being attacked, they are just stuck
 * - `mismatch` a link naming a different sign-in than the one in flight. Drop it
 */
function consumeAuthNonce(nonce) {
  if (!pending) return 'stale';
  if (!nonce || nonce !== pending.nonce) return 'mismatch';
  const fresh = Date.now() - pending.startedAt < NONCE_TTL_MS;
  pending = null;
  return fresh ? 'ok' : 'stale';
}

/**
 * Reads a `capito://auth?...` link into what the shell should do about it, or
 * null if the link is not one of ours. `next` is forced to a same-site path so
 * a crafted link cannot use the app as an open redirect.
 */
function parseAuthDeepLink(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'capito:' || url.hostname !== 'auth') return null;

  const next = url.searchParams.get('next') || '/dashboard';
  return {
    code: url.searchParams.get('code'),
    error: url.searchParams.get('error'),
    nonce: url.searchParams.get('nonce'),
    next: next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard',
  };
}

/** The first `capito://` argument in a process argv, if there is one. */
function findDeepLinkArg(argv) {
  return (argv || []).find((arg) => typeof arg === 'string' && arg.startsWith('capito://')) || null;
}

module.exports = { beginAuth, consumeAuthNonce, parseAuthDeepLink, findDeepLinkArg };
