// SPDX-FileCopyrightText: 2026 Kaede Akino
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Account, Cookies, HeartState, StorageSchema } from "./types.js";
import { fail } from "./utils.js";

export const session: {
  epoch: number;
  likesRevision: number;
  likedCache: { time: number; ids: string[] } | null;
  likedPending: Promise<string[]> | null;
  heart: HeartState | null;
  loginPending: Promise<Account> | null;
  // The session a sign-in on its way takes the place of.
  before: { cookies: Cookies; account: Account | null } | null;
} = {
  epoch: 0,
  likesRevision: 0,
  likedCache: null,
  likedPending: null,
  heart: null,
  loginPending: null,
  before: null,
};

export const load = <K extends keyof StorageSchema>(
  key: K,
  fallback: StorageSchema[K],
): StorageSchema[K] => {
  if (key === "cookies" && host.secrets)
    return JSON.parse(host.secrets.get(key) || claimed() || "{}") as StorageSchema[K];
  return (host.storage.get(key) as StorageSchema[K] | undefined) ?? fallback;
};

// Cloudy hands an official plugin the built-in client's session once, as
// the Cookie header it kept ("MUSIC_U=…; __csrf=…") under "session". It
// becomes this plugin's own cookies, so nobody has to scan the QR code again.
function claimed() {
  const text = host.secrets?.get("session");
  if (!text) return undefined;
  const cookies: Record<string, string> = {};
  for (const part of text.split(";")) {
    const m = /^\s*(MUSIC_U|__csrf)=([^\s;]+)\s*$/.exec(part);
    if (m) cookies[m[1]] = m[2];
  }
  host.secrets?.remove("session");
  if (!cookies.MUSIC_U) return undefined;
  const json = JSON.stringify(cookies);
  host.secrets?.set("cookies", json);
  return json;
}

export const save = <K extends keyof StorageSchema>(key: K, value: StorageSchema[K]) => {
  if (key === "cookies" && host.secrets) {
    host.secrets.set(key, JSON.stringify(value));
    host.storage.remove(key);
  } else host.storage.set(key, value);
};

export function accountNow() {
  return load("account", null);
}

export function requireAccount() {
  const me = accountNow();
  if (!me || !load("cookies", {}).MUSIC_U) throw fail("signIn", "sign in first");
  return me;
}

const listeners = new Set<() => void>();

export function watchSession(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function advanceSession() {
  session.epoch++;
  for (const listener of listeners) listener();
}

export function resetSession() {
  advanceSession();
  session.before = null;
  host.secrets?.remove("cookies");
  session.likesRevision++;
  session.likedCache = null;
  session.likedPending = null;
  session.heart = null;
  for (const key of [
    "cookies",
    "account",
    "recent",
    "lastArtists",
    "stationCovers",
    "stationFallbacks",
    "discoveryCovers",
  ])
    host.storage.remove(key);
}

// A sign-in begins without the session there was, but only replaces it once
// it succeeds: offline, or closed, it leaves the listener signed in as before.
export function setSessionAside() {
  const cookies = load("cookies", {});
  const before = cookies.MUSIC_U ? { cookies, account: load("account", null) } : session.before;
  resetSession();
  session.before = before;
}

export function restoreSession() {
  const before = session.before;
  session.before = null;
  if (!before || load("cookies", {}).MUSIC_U) return;
  save("cookies", before.cookies);
  if (before.account) save("account", before.account);
}

export function cookieHeader(cookies = load("cookies", {})) {
  return Object.entries(cookies)
    .map(([key, value]) => `${key}=${value}`)
    .join("; ");
}

export function storeCookies(headers: Headers, generation: number) {
  if (generation !== session.epoch) return;
  const values =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : (headers.get("set-cookie") || "").split(/,(?=\s*[^;,\s]+=)/);
  const cookies = load("cookies", {});
  let changed = false;
  for (const line of values) {
    const match =
      /^\s*(MUSIC_U|__csrf|NMTID|WNMCID|JSESSIONID-WYYY|_ntes_nnid|_ntes_nuid)=([^;]*)/.exec(line);
    if (!match) continue;
    if (!match[2] || /;\s*max-age=0(?:;|$)/i.test(line)) delete cookies[match[1]];
    else cookies[match[1]] = match[2];
    changed = true;
  }
  if (changed) save("cookies", cookies);
}
