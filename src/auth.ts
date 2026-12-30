// SPDX-FileCopyrightText: 2026 Kaede Akino
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eapi, web } from "./api.js";
import { LEVELS, SITE, UA } from "./constants.js";
import type { ServiceUser } from "./service-types.js";
import {
  advanceSession,
  cookieHeader,
  load,
  resetSession,
  restoreSession,
  save,
  session,
  setSessionAside,
} from "./session.js";
import type { Cookies } from "./types.js";
import { fail, picture, signalOf, tr } from "./utils.js";

export async function account() {
  if (!load("cookies", {}).MUSIC_U) return null;
  const generation = session.epoch;
  let result;
  try {
    result = await web<{ profile?: ServiceUser }>("/api/nuser/account/get");
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "signIn") throw error;
    if (generation === session.epoch) resetSession();
    return null;
  }
  if (generation !== session.epoch) return null;
  const p = result.profile;
  if (!p?.userId) {
    resetSession();
    return null;
  }
  const me = {
    id: String(p.userId),
    name: p.nickname,
    imageUrl: picture(p.avatarUrl),
    page: "profile",
  };
  save("account", me);
  return me;
}

// Signing in goes on while someone waits for it: once the caller leaves,
// the QR code's polling stops, for the next sign-in to start afresh.
export function signIn(arg?: unknown) {
  if (!session.loginPending) {
    const pending = login().finally(() => {
      if (session.loginPending === pending) session.loginPending = null;
    });
    session.loginPending = pending;
  }
  const pending = session.loginPending,
    signal = signalOf(arg);
  signal?.addEventListener(
    "abort",
    () => {
      if (session.loginPending !== pending) return;
      advanceSession();
      restoreSession();
      session.loginPending = null;
    },
    { once: true },
  );
  return pending;
}

export async function login() {
  setSessionAside();
  const generation = session.epoch;
  try {
    return await newSession(generation);
  } catch (error) {
    if (generation === session.epoch) restoreSession();
    throw error;
  }
}

async function newSession(generation: number) {
  const active = () => {
    if (generation !== session.epoch) throw new Error(tr("Sign-in cancelled"));
  };
  if (host.setting("loginMethod") === "web") {
    const result = await host.webSignIn({
      url: `${SITE}/`,
      cookiesOf: `${SITE}/`,
      until: ["MUSIC_U"],
      userAgent: UA,
    });
    active();
    const cookies: Cookies = {};
    for (const part of result.cookie.split(";")) {
      const match = /^\s*(MUSIC_U|__csrf|NMTID)=(.*)$/.exec(part);
      if (match) cookies[match[1]] = match[2];
    }
    save("cookies", cookies);
  } else {
    const started = Date.now();
    const key = (await eapi<{ unikey?: string }>("/api/login/qrcode/unikey", { type: 3 })).unikey;
    if (!key) throw new Error(tr("NetEase did not return a sign-in QR code"));
    active();
    const qr = `${SITE}/login?codekey=${encodeURIComponent(key)}`;
    host.signInPrompt({ qr, text: tr("Scan with the NetEase Cloud Music app to sign in") });
    let confirmed = false;
    while (Date.now() - started < 240000) {
      await new Promise<void>((resolve) => setTimeout(resolve, 2000));
      active();
      const result = await eapi<{ nickname?: string; avatarUrl?: string }>(
        "/api/login/qrcode/client/login",
        { key, type: 3 },
        [800, 801, 802, 803],
      ).catch((e) => {
        if (e instanceof Error && "serviceCode" in e) throw e;
        return null;
      });
      if (!result) continue;
      active();
      if (result.code === 800) throw new Error(tr("The QR code expired. Please sign in again."));
      if (result.code === 802)
        host.signInPrompt({
          name: result.nickname,
          avatar: result.avatarUrl,
          qr,
          text: tr("Code scanned. Confirm sign-in on your phone."),
        });
      if (result.code === 803) {
        confirmed = true;
        break;
      }
    }
    if (!confirmed) throw new Error(tr("Sign-in timed out. Please try again."));
  }
  active();
  const me = await account();
  if (!me)
    throw new Error(
      tr("No valid session received. Try again or choose web sign-in in plugin settings."),
    );
  session.before = null;
  host.signInPrompt({ text: tr("Welcome back, {name}", { name: me.name }) });
  return me;
}

export async function signOut() {
  const cookie = cookieHeader();
  resetSession();
  // A late logout/QR response must never restore cookies after signing out.
  try {
    await web("/api/logout", {}, "POST", { cookie, generation: -1 });
  } catch {
    /* Local sign-out still succeeds while offline. */
  }
}

export function setSetting({ key, value }: { key: string; value: string }) {
  if (key === "quality" && value && !LEVELS.includes(value)) {
    throw fail(
      "setup",
      tr("Quality must be standard / higher / exhigh / lossless / hires / jymaster, or empty"),
    );
  }
  if (key === "loginMethod" && value && !["qr", "web"].includes(value)) {
    throw fail("setup", tr("Sign-in method must be qr / web, or empty"));
  }
}
