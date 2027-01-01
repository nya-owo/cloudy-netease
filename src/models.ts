// SPDX-FileCopyrightText: 2026 Kaede Akino
// SPDX-License-Identifier: AGPL-3.0-or-later

import { SITE } from "./constants.js";
import type {
  ServiceAlbum,
  ServiceUser,
  ServiceArtist,
  ServiceComment,
  ServiceChart,
  ServicePlaylist,
  ServiceProgram,
  ServiceShow,
  ServiceSong,
} from "./service-types.js";
import { accountNow } from "./session.js";

import { date, id, picture, route } from "./utils.js";

function position(v?: string | number) {
  const s = String(v).split("/")[0].trim();
  return /^\d+$/.test(s) ? Number(s) : 0;
}
const sid = (v?: string | number) => (v && v !== "0" ? String(v) : "");
export function userInfo(u: ServiceUser) {
  return {
    id: sid(u.userId),
    name: u.nickname || "",
    imageUrl: u.avatarUrl,
    signature: u.signature,
    followers: u.followeds,
    follows: u.follows,
  };
}
export function basic(a: ServiceArtist = {}) {
  return { id: sid(a.id), name: a.name || "" };
}
function record(a: ServiceAlbum = {}) {
  const key = sid(a.id);
  return {
    ...basic(a),
    tagArtist: a.tagArtist,
    imageUrl: picture(a.picUrl),
    explicit: !!(BigInt(a.mark || 0) & 1048576n),
    thread: key ? "R_AL_3_" + key : undefined,
  };
}
export function toArtist(a: ServiceArtist = {}) {
  return {
    id: sid(a.id),
    name: a.name || "",
    imageUrl: picture(a.img1v1Url || a.picUrl),
    following: !!a.followed,
    wideUrl: a.picUrl,
    alias: a.alias,
    trans: a.trans,
    brief: a.briefDesc,
    trackCount: a.musicSize,
    albumCount: a.albumSize,
    userId: sid(a.accountId),
  };
}

export function toAlbum(a: ServiceAlbum = {}) {
  return {
    artists: (a.artists || (a.artist ? [a.artist] : [])).map(basic),
    released: date(a.publishTime),
    ...record(a),
    releasedAt: a.publishTime,
    trackCount: a.size,
    description: a.description,
    savedAt: a.subTime,
    saved: !!a.subTime,
    url: sid(a.id) ? SITE + "/album?id=" + a.id : undefined,
  };
}

export function toTrack(t: ServiceSong, privilege = t.privilege) {
  const p = privilege
    ? {
        id: String(privilege.id ?? 0),
        st: privilege.st || 0,
        pl: privilege.pl || 0,
        cs: !!privilege.cs,
      }
    : undefined;
  const episodeId = sid(t.programId);
  const paid = t.fee === 1 || t.fee === 4,
    unavailable = episodeId ? false : p ? !p.cs && (p.st < 0 || p.pl <= 0) : paid;
  const badges = paid ? [t.fee === 1 ? "vip" : "paid"] : [];
  if (p?.cs) badges.push("cloud");
  else if (unavailable && paid && (!p || p.st >= 0)) badges.push("preview");
  const a = t.al || t.album,
    origin = sid(t.originSongSimpleData?.songId);
  const extra = {
    fee: t.fee || undefined,
    mark: t.mark || undefined,
    albumMark: a?.mark || undefined,
    privilege: p,
  };

  return {
    id: String(t.id),
    name: t.name || "",
    artists: (t.ar || t.artists || []).map(basic),
    album: record(a),
    duration: t.dt ?? t.duration ?? 0,
    url: episodeId ? SITE + "/program?id=" + episodeId : SITE + "/song?id=" + t.id,
    episodeId: episodeId || undefined,
    showId: episodeId ? sid(t.podcastId) : undefined,
    description: t.description,
    source: "netease",
    thread: episodeId ? "A_DJ_1_" + episodeId : "R_SO_4_" + t.id,
    explicit: !!(BigInt(t.mark || 0) & 1048576n),
    unavailable,
    takenDown: (p && p.st < 0) || undefined,
    badges,
    no: position(t.no),
    disc: position(t.cd),
    aliases: t.alia,
    reason: t.reason,
    coverOf: origin ? `netease:${origin}` : undefined,
    extra: Object.values(extra).some(Boolean) ? extra : undefined,
  };
}

export function toPlaylist(p: ServicePlaylist | ServiceChart) {
  const tracks = p.tracks?.filter((t): t is ServiceSong => "id" in t);
  return {
    id: String(p.id),
    name: p.name || "",
    imageUrl: picture(p.coverImgUrl || p.picUrl),
    description: p.description || "",
    owner: p.creator?.nickname || "",
    trackCount: p.trackCount || 0,
    mine: !!accountNow() && String(p.creator?.userId) === accountNow()!.id,
    fixed: p.specialType === 5,
    saved: !!p.subscribed,
    ownerId: sid(p.creator?.userId),
    private: p.privacy === 10,
    playCount: p.playCount,
    savedCount: p.subscribedCount,
    commentCount: p.commentCount,
    shareCount: p.shareCount,
    updates: p.updateFrequency,
    thread: "A_PL_0_" + p.id,
    url: SITE + "/playlist?id=" + p.id,
    ...(tracks?.length ? { tracks: tracks.map((t) => toTrack(t)) } : {}),
    trackIds: p.trackIds?.map((t) => sid(t.id)),
    extra:
      p.specialType || p.picUrl
        ? { specialType: p.specialType || undefined, picUrl: p.picUrl || undefined }
        : undefined,
  };
}

export function toShow(s: ServiceShow) {
  let publisherPage = "";
  try {
    publisherPage = route("user", { id: id(s.dj?.userId) });
  } catch {
    /* A missing or invalid publisher ID must not hide the podcast. */
  }
  return {
    id: String(s.id),
    name: s.name || "",
    imageUrl: picture(s.picUrl),
    description: s.desc || "",
    publisher: s.dj?.nickname || "",
    publisherPage,
    episodeCount: s.programCount || 0,
    subscribed: !!s.subed,
    publisherId: sid(s.dj?.userId),
    category: s.category,
    subscribers: s.subCount,
    playCount: s.playCount,
    commentCount: s.commentCount,
    shareCount: s.shareCount,
    note: s.rcmdtext,
    lastEpisode: s.lastProgramName,
    thread: "A_DR_14_" + s.id,
    url: SITE + "/djradio?id=" + s.id,
  };
}

export function toEpisode(p: ServiceProgram, show: ServiceShow) {
  return {
    id: id(p.mainSong.id),
    source: "netease",
    episodeId: id(p.id),
    thread: "A_DJ_1_" + p.id,
    publishedAt: p.createTime,
    name: p.name,
    artists: show.dj?.nickname ? [{ id: "", name: show.dj.nickname }] : [],
    album: { id: "", name: show.name, imageUrl: picture(p.coverUrl || show.picUrl) },
    duration: p.duration || 0,
    showId: String(show.id),
    description: p.description || "",
    published: date(p.createTime),
    url: `${SITE}/program?id=${p.id}`,
  };
}

export function trackIdentity(value: unknown) {
  const match = /^program:(\d+):(\d+)$/.exec(String(value));
  if (match)
    return { program: id(match[1]), audio: id(match[2]), thread: `A_DJ_1_${id(match[1])}` };
  const song = id(value);
  return { audio: song, thread: `R_SO_4_${song}` };
}

export function toComment(c: ServiceComment) {
  return {
    id: String(c.commentId),
    author: c.user?.nickname || "",
    avatarUrl: picture(c.user?.avatarUrl),
    text: c.content || "",
    authorId: sid(c.user?.userId),
    location: c.ipLocation?.location,
    replied: c.beReplied?.map((r) => ({ author: r.user?.nickname || "", text: r.content || "" })),
    time: c.time || 0,
    likes: c.likedCount || 0,
    liked: !!c.liked,
    replies: c.showFloorComment?.replyCount || undefined,
  };
}

// toReply is a comment under another, which it doesn't quote.
export function toReply(c: ServiceComment) {
  return toComment({
    ...c,
    beReplied: c.beReplied?.filter(
      (r) => String(r.beRepliedCommentId) !== String(c.parentCommentId),
    ),
  });
}
