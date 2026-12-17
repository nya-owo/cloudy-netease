// SPDX-FileCopyrightText: 2026 Kaede Akino
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eapi, web } from "./api.js";
import { LEVELS, SITE, UA } from "./constants.js";
import { trackIdentity } from "./models.js";
import type { ServiceLyrics, ServiceStream } from "./service-types.js";
import type { ByID, LyricLine, LyricWord } from "./types.js";
import { fail, https, tr } from "./utils.js";

import { unzlibSync, strFromU8 } from "fflate";
import { accountNow } from "./session.js";
export function timedTranslations(text: string) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const tags = [...raw.matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)];
    const last = tags.at(-1);
    if (!last) continue;
    const words = raw.slice(last.index! + last[0].length).trim();
    if (words)
      for (const tag of tags)
        out.push({
          start:
            Number(tag[1]) * 60000 +
            Number(tag[2]) * 1000 +
            Number(((tag[3] || "") + "000").slice(0, 3)),
          text: words,
        });
  }
  return out.sort((a, b) => a.start - b.start);
}

export function parseYRC(text: string, translation: string, lrc = "") {
  const lines: LyricLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const timing = /^\[(\d+),(\d+)\]/.exec(raw);
    if (!timing) continue;
    const words: LyricWord[] = [];
    for (const m of raw.slice(timing[0].length).matchAll(/\((\d+),(\d+),\d+\)([^(]*)/g)) {
      if (!m[3].trim()) {
        if (words.length) words[words.length - 1].text += " ";
      } else words.push({ start: Number(m[1]), end: Number(m[1]) + Number(m[2]), text: m[3] });
    }
    const lyric = words
      .map((w) => w.text)
      .join("")
      .trim();
    if (lyric)
      lines.push({
        start: Number(timing[1]),
        end: Number(timing[1]) + Number(timing[2]),
        text: lyric,
        words,
      });
  }
  lines.sort((a, b) => a.start - b.start);

  const plain = timedTranslations(lrc);
  if (!lines.length && text)
    plain.forEach((l, i) =>
      lines.push({
        ...l,
        end: Math.min(l.start + 6000, plain[i + 1]?.start ?? Infinity),
        words: [],
      }),
    );

  const trans = timedTranslations(translation),
    used = new Set<number>();
  function nearest(rows: typeof plain, at: number, reach = 1500, allow = (_i: number) => true) {
    let best = -1;
    rows.forEach((l, i) => {
      const gap = Math.abs(l.start - at);
      if (gap < reach && allow(i)) {
        best = i;
        reach = gap;
      }
    });
    return best;
  }
  const of = new Map<number, number>();
  trans.forEach((t, k) => {
    const j = nearest(lines, t.start);
    if (j >= 0 && !lines[j].translation) {
      lines[j].translation = t.text;
      used.add(k);
    }
    const i = nearest(plain, t.start);
    if (i >= 0 && !of.has(i)) of.set(i, k);
  });
  if (!trans.length || used.size === trans.length) return lines;
  // Align once-sung verses by their median offset, then repeated verses and unmatched lines.
  function key(l: { text: string }) {
    return l.text
      .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 65248))
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
  }
  const from = plain.map(key),
    to = lines.map(key),
    gaps: number[] = [];
  from.forEach((s, i) => {
    const j = to.indexOf(s);
    if (s && j >= 0 && j === to.lastIndexOf(s) && from.indexOf(s) === from.lastIndexOf(s))
      gaps.push(lines[j].start - plain[i].start);
  });
  const shift = gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)] || 0;
  const taken = new Set<number>(),
    pairs = new Map<number, number>();
  for (const exact of [true, false])
    from.forEach((s, i) => {
      if (pairs.has(i) || (exact && !s)) return;
      const j = nearest(
        lines,
        plain[i].start + shift,
        exact ? 5000 : 1500,
        (j) => !taken.has(j) && (!exact || to[j] === s),
      );
      if (j >= 0) {
        taken.add(j);
        pairs.set(i, j);
      }
    });
  for (const [i, j] of pairs) {
    const k = of.get(i);
    if (k !== undefined && !used.has(k) && !lines[j].translation)
      lines[j].translation = trans[k].text;
  }
  return lines;
}

export async function lyrics({ id: value }: ByID) {
  const identity = trackIdentity(value);
  if (identity.program) return build("");
  const base = await web<ServiceLyrics>("/api/song/lyric", {
    id: identity.audio,
    lv: 1,
    tv: -1,
    rv: -1,
  });
  let words: ServiceLyrics = {};
  try {
    words = await eapi<ServiceLyrics>("/api/song/lyric/v1", {
      id: identity.audio,
      cp: false,
      tv: 0,
      lv: 0,
      rv: 0,
      kv: 0,
      yv: 0,
      ytv: 0,
      yrv: 0,
    });
  } catch {
    /* Plain LRC remains usable when word timings are unavailable. */
  }

  const lrc = base.lrc?.lyric || words.lrc?.lyric || "",
    yrc = words.yrc?.lyric || "";
  if (!yrc && placeholder(lrc)) return cloudLyrics({ id: identity.audio }).catch(() => build(""));
  return build(
    lrc,
    yrc,
    (yrc && words.ytlrc?.lyric) || base.tlyric?.lyric || words.tlyric?.lyric || "",
    (yrc && words.yromlrc?.lyric) || base.romalrc?.lyric || words.romalrc?.lyric || "",
  );
}
function placeholder(lrc: string) {
  return !lrc
    .replace(/^(?:\s*\[[^\]\n]*\])+/gm, "")
    .trim()
    .replace(/^暂无歌词$/, "");
}
function build(lrc: string, yrc = "", translation = "", roman = "") {
  return { lrc, translation, roman, lines: yrc ? parseYRC(yrc, translation, lrc) : undefined };
}

function decodeKrc(text: string) {
  text = text.trim();
  if (!text || text.startsWith("[")) return text;
  try {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const raw: number[] = [];
    let bits = 0,
      pending = 0;
    for (const c of text.replace(/\s|=/g, "")) {
      const v = alphabet.indexOf(c);
      if (v < 0) return "";
      pending = (pending << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        raw.push((pending >>> bits) & 255);
      }
    }
    if (String.fromCharCode(...raw.slice(0, 4)) !== "krc1") return "";
    const key = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];
    return strFromU8(
      unzlibSync(
        Uint8Array.from(raw.slice(4), (x, i) => x ^ key[i % 16]),
        { out: new Uint8Array(4 << 20) },
      ),
    ).replace(/^\uFEFF/, "");
  } catch {
    return "";
  }
}
export async function cloudLyrics({ id }: ByID) {
  const me = accountNow();
  if (!me) return build("");
  const r = await eapi<{ lrc?: string; krc?: string }>(
    "/api/cloud/lyric/get",
    { userId: me.id, songId: trackIdentity(id).audio, lv: -1, kv: -1 },
    [0, 200],
  );
  const yrc = decodeKrc(r.krc || "")
    .split("\n")
    .filter((l) => /^\[\d+,\d+\].*<\d+,\d+,\d+>/.test(l.trim()))
    .map((line) => {
      const start = /^\[(\d+),/.exec(line.trim())?.[1];
      return line
        .trim()
        .replace(
          /<(\d+),(\d+),\d+>/g,
          (_, offset, duration) => "(" + (Number(start) + Number(offset)) + "," + duration + ",0)",
        );
    })
    .join("\n");
  return build(placeholder(r.lrc || "") ? "" : r.lrc!, yrc);
}
function lossless(level: string) {
  return ["lossless", "hires", "jymaster"].includes(level);
}
async function address(audio: string, level: string, avoid: string[] = []) {
  const path = "/api/song/enhance/player/url/v1",
    params = { ids: "[" + audio + "]", level, encodeType: lossless(level) ? "flac" : "mp3" };
  type Result = { data?: ServiceStream[] };
  let item: ServiceStream | undefined, refusal: unknown;
  try {
    item = (await eapi<Result>(path, params, [0, 200])).data?.[0];
  } catch (e) {
    if (!(e instanceof Error && "serviceCode" in e)) throw e;
    refusal = e;
  }
  if (!item?.url?.trim() && item?.freeTrialInfo == null && [0, 200].includes(item?.code || 0))
    try {
      item = (await web<Result>(path, params)).data?.[0];
    } catch (e) {
      throw refusal ?? e;
    }
  // A preview of a VIP song is no song. Without an address the song's own
  // code says why: 404, no rights to it; 0 or 200, no reason, so worth
  // asking again; anything else, the account may not play it.
  if (item?.freeTrialInfo != null) throw fail("unavailable", "");
  if (!item?.url?.trim()) {
    if (item?.code === 404) throw fail("noCopyright", tr("This song has no copyright"));
    if ([0, 200].includes(item?.code || 0)) throw fail("noStream", "");
    throw fail("unavailable", "");
  }
  const type = item.type?.trim().toLowerCase() || params.encodeType;
  if (
    !["mp3", "flac", "wav"].includes(type) &&
    (lossless(level) || !["m4a", "aac", "wma"].includes(type))
  )
    throw fail("format", type);
  const url = new URL(item.url);
  if (!/^https?:$/.test(url.protocol)) throw fail("unavailable", "not available");
  let target = item.url;
  if (/^m\d+\.music\.126\.net$/.test(url.hostname) && avoid.includes(url.hostname)) {
    const mirror = [804, 802, 803, 702, 801, 701]
      .map((n) => "m" + n + ".music.126.net")
      .find((host) => !avoid.includes(host));
    if (mirror) target = target.replace(/^(https?:\/\/)m\d+\.music\.126\.net/i, "$1" + mirror);
  }
  return {
    ...(typeof item.md5 === "string" && /^[a-f0-9]{32}$/i.test(item.md5)
      ? { md5: item.md5.toLowerCase() }
      : {}),
    url: /^(\d+\.){3}\d+$|^\[/.test(url.hostname) ? item.url : https(target),
    type,
    quality: item.level && LEVELS.includes(item.level) ? item.level : level,
    size: item.size || 0,
    gain: Number(item.gain) || 0,
    peak: Number(item.peak) || 0,
    headers: { "User-Agent": UA, Referer: SITE + "/" },
  };
}
export async function stream({
  id,
  quality = "standard",
  avoid,
}: ByID & { quality?: string; avoid?: string[] }) {
  const { audio } = trackIdentity(id),
    level = host.setting("quality") || (quality === "high" ? "exhigh" : quality);
  if (!LEVELS.includes(level)) throw fail("setup", tr("Invalid quality setting"));
  try {
    return await address(audio, level, avoid);
  } catch (e) {
    if (lossless(level) && e instanceof Error && "code" in e && e.code === "format")
      return address(audio, "exhigh", avoid).catch(() => {
        throw e;
      });
    throw e;
  }
}
