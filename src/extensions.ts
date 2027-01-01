// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { messages } from "./messages.js";
import { recognize } from "./recognize.js";
import { together } from "./together.js";
import { upload } from "./upload.js";

import { eapi, web } from "./api.js";
import { PHONE } from "./constants.js";
import { stream, cloudLyrics } from "./playback.js";
import { cookieHeader, load, requireAccount, resetSession, save, session } from "./session.js";
import { daily, pickedForYou } from "./discovery.js";
import { toAlbum, toPlaylist, toTrack, toShow, toComment, toReply, basic } from "./models.js";
import { userPlaylists, playlistEdit, writeSongs } from "./playlists.js";
import { artistAlbums, allFollowedArtists } from "./catalog.js";
import { show } from "./podcasts.js";
import { details, hydrate } from "./tracks.js";
import { id, refused } from "./utils.js";
import { social, listening, drive, scrobble } from "./activity.js";
import { styleSongs } from "./styles.js";
import { songInfo } from "./wiki.js";
import type { ByID, Cookies } from "./types.js";
import type {
  ServiceSong,
  ServiceComment,
  ServiceShow,
  ServicePlaylist,
  ServiceChart,
  ServiceArtist,
  ServiceAlbum,
  ServiceUser,
} from "./service-types.js";
type Limit = { limit: number };
type Page = Limit & { offset: number };
type User = { user: string };
type IDs = { ids: string[] };
type Plan = { expireTime: number; vipLevel: number };
type Vip = {
  data: {
    now: number;
    redVipLevel: number;
    redplus?: Plan;
    associator?: Plan;
    musicPackage?: Plan;
  };
};
const membership = {
  async importCookie({ text }: { text: string }) {
    const cookies: Cookies = {};
    text = text
      .trim()
      .replace(/^cookie\s*:\s*/i, "")
      .replace(/^["\x27]+|["\x27]+$/g, "");
    if (!text.includes("=") && !/\s|;/.test(text)) cookies.MUSIC_U = text;
    else
      for (const part of text.split(/[;\r\n]/)) {
        const m = /^\s*(MUSIC_U|__csrf)\s*=\s*"?([^"\s;]+)"?\s*$/.exec(part);
        if (m) cookies[m[1]] = m[2];
      }
    if (!cookies.MUSIC_U) throw Error("sign in first");
    const generation = session.epoch;
    const { profile: p } = await web<{ profile?: ServiceUser }>(
      "/api/nuser/account/get",
      {},
      "GET",
      {
        cookie: Object.entries(cookies)
          .map(([k, v]) => k + "=" + v)
          .join("; "),
        generation: -1,
      },
    );
    if (!p?.userId || generation !== session.epoch) throw Error("sign in first");
    resetSession();
    save("cookies", cookies);
    const me = { id: String(p.userId), name: p.nickname, imageUrl: p.avatarUrl };
    save("account", me);
    return me;
  },
  async memberships() {
    const userId = requireAccount().id;
    const { data: d } = await eapi<Vip>(
      "/api/music-vip-membership/client/vip/info",
      {
        userId,
      },
      [0, 200],
    ).catch(() => web<Vip>("/api/music-vip-membership/front/vip/info", { userId }));
    // The ids are what the qualities of plugin.json name in needs.plans.
    for (const [id, name, color, p] of [
      ["svip", "黑胶SVIP", "#ecca90", d.redplus],
      ["vip", "黑胶VIP", "#2b2622", d.associator],
      ["package", "音乐包", "#2b2622", d.musicPackage],
    ] as const)
      if (p && p.expireTime > (d.now || Date.now()))
        return [
          {
            id,
            name,
            color,
            level: p.vipLevel || (name === "音乐包" ? 0 : d.redVipLevel),
            expires: p.expireTime,
          },
        ];
    return [];
  },
};
type Category = {
  categoryId: string;
  categoryName: string;
  tagVOList?: { tagId: string; tagName: string; categoryId: string }[];
};
function style(c: Category) {
  return {
    id: c?.categoryId || "",
    name: c?.categoryName || "",
    tags: c?.tagVOList?.map((t) => ({ id: t.tagId, name: t.tagName, category: t.categoryId })),
  };
}
const discover = {
  daily,
  async dislike({ id }: ByID) {
    const { data } = await eapi<{ data?: ServiceSong }>("/api/v2/discovery/recommend/dislike", {
      resId: id,
      resType: 4,
      sceneType: 1,
    });
    return data?.id && data.id !== "0" ? (await hydrate([data]))[0] : null;
  },
  async historyDates() {
    const { data: d } = await web<{
      data: { dates?: string[]; description: string; noHistoryMessage: string };
    }>("/api/discovery/recommend/songs/history/recent", {}, "POST");
    const dates = (d.dates || []).sort().reverse();
    return { dates, note: dates.length ? d.description : d.noHistoryMessage };
  },
  async historyDaily({ date }: { date: string }) {
    return hydrate(
      (
        await web<{ data: { songs: ServiceSong[] } }>(
          "/api/discovery/recommend/songs/history/detail",
          { date },
          "POST",
        )
      ).data.songs,
    );
  },
  async styles() {
    return (
      (await eapi<{ data: { categorys: Category[] } }>("/api/homepage/daily/song/config/get")).data
        .categorys || []
    ).map(style);
  },
  async styleDaily() {
    const { data: d } = await eapi<{ data: { tags: Category; dailySongs: ServiceSong[] } }>(
      "/api/homepage/category/daily/song/list",
    );
    return { picked: style(d.tags), tracks: await hydrate(d.dailySongs) };
  },
  async saveStyleTags({ category, tags }: { category: string; tags: string[] }) {
    await eapi("/api/homepage/daily/song/tag/save", {
      tags: '{"categoryId":' + id(category) + ',"tagIds":[' + tags.map(id).join(",") + "]}",
    });
  },
  async featured({ limit }: Limit) {
    return (
      (await web<{ result: ServicePlaylist[] }>("/api/personalized/playlist", { limit })).result ||
      []
    ).map(toPlaylist);
  },
  async recommended() {
    return (await pickedForYou()).map((p) =>
      toPlaylist({ ...p, playCount: (p as { playcount?: number }).playcount ?? p.playCount }),
    );
  },
  async charts() {
    return ((await web<{ list: ServiceChart[] }>("/api/toplist/detail")).list || []).map((p) => ({
      ...toPlaylist(p),
      preview: p.tracks?.map(({ first, second }) => ({ first, second })),
    }));
  },
  async highQuality({ limit }: Limit) {
    return (
      (
        await web<{ playlists: ServicePlaylist[] }>("/api/playlist/highquality/list", {
          cat: "全部",
          limit,
          lasttime: 0,
        })
      ).playlists || []
    ).map(toPlaylist);
  },
  async category({ category, limit }: Limit & { category: string }) {
    return (
      (
        await web<{ playlists: ServicePlaylist[] }>("/api/playlist/list", {
          cat: category,
          order: "hot",
          limit,
          offset: 0,
          total: true,
        })
      ).playlists || []
    ).map(toPlaylist);
  },
  async suggestions({ query }: { query: string }) {
    const { result: r } = await web<{
      result: {
        songs?: ServiceSong[];
        albums?: ServiceAlbum[];
        artists?: ServiceArtist[];
        playlists?: ServicePlaylist[];
        order?: string[];
      };
    }>("/api/search/suggest/web", { s: query });

    const valid = (a: ServiceArtist) => a.id && String(a.id) !== "0" && a.name?.trim();
    const artists = (r?.artists || []).filter(valid);
    const order = (r?.order || []).map((k) => (k === "songs" ? "tracks" : k));
    if (!artists.length) {
      const found = await web<{ result: { artists: ServiceArtist[] } }>(
        "/api/cloudsearch/pc",
        {
          s: query,
          type: 100,
          limit: 3,
          offset: 0,
          total: true,
        },
        "GET",
        { timeout: 800 },
      ).catch(() => null);
      const candidate = found?.result?.artists?.find(valid);
      if (candidate) {
        artists.push(candidate);
        order.unshift("artists");
      }
    }
    return {
      tracks: r?.songs?.map(({ id, name, artists, album, duration }) =>
        toTrack({ id, name, artists, album, duration }),
      ),
      albums: r?.albums?.map(toAlbum),
      artists: artists.map(basic),
      playlists: r?.playlists?.map(toPlaylist),
      order,
    };
  },
};
export const radio = {
  async fm({ mode = "" }: { mode?: string } = {}) {
    return details(
      (
        (await eapi<{ data: ServiceSong[] }>("/api/v1/radio/get", { mode, limit: 3 })).data || []
      ).map((t) => t.id),
    );
  },
  // Songs of a style and a language, by Cloudy's names of them.
  style: styleSongs,
  async trash({ id }: ByID) {
    await eapi("/api/radio/trash/add", { songId: id, alg: "RT", time: "25" });
  },
  async heartMode({ song, start, playlist }: { song: string; start: string; playlist: string }) {
    const r = await eapi<{ data: { songInfo?: ServiceSong }[] }>(
      "/api/playmode/intelligence/list",
      { songId: song, startMusicId: start, playlistId: playlist, type: "fromPlayOne", count: 1 },
    );
    return hydrate((r.data || []).flatMap((d) => (d.songInfo ? [d.songInfo] : [])));
  },
};
async function summary(pid: string, fresh = false) {
  const r = await web<{ playlist: ServicePlaylist }>("/api/v6/playlist/detail", {
    id: id(pid),
    n: 0,
    ...(fresh ? { t: Date.now() } : {}),
  });
  if (String(r.playlist?.id) !== pid) throw Error("Playlist not found");
  return toPlaylist({ ...r.playlist, tracks: undefined });
}
const library = {
  async userPlaylists({ user }: User) {
    const ps = (await userPlaylists(user)).map(toPlaylist);
    return { made: ps.filter((p) => !p.saved), saved: ps.filter((p) => p.saved) };
  },
  summary: ({ id }: ByID) => summary(id),
  async moveTracks(args: IDs & { playlist: string; before: string }) {
    const { playlist, ids, before } = args;
    return playlistEdit(async () => {
      const epoch = session.epoch;
      requireAccount();
      const p = await summary(playlist, true),
        had = p.trackIds || [];
      if (p.trackCount > had.length || session.epoch !== epoch) throw Error("Incomplete playlist");
      const present = new Set(had),
        selected = new Set(ids.filter((k) => present.has(k))),
        moved = [...selected],
        want = had.filter((k) => !selected.has(k));
      const at = before === "-1" ? 0 : before ? want.indexOf(before) : want.length;
      if (at < 0) throw Error("Invalid destination");
      want.splice(at, 0, ...moved);
      if (had.join() === want.join()) return had;
      await eapi("/api/playlist/manipulate/tracks", {
        op: "update",
        pid: playlist,
        trackIds: "[" + want.map(id).join() + "]",
      });
      let got: string[] | undefined;
      for (let i = 0; i < 5; i++) {
        if (i) await new Promise((done) => setTimeout(done, 700));
        if (epoch !== session.epoch) break;

        const check = await summary(playlist, true).catch(() => undefined);
        got =
          check && check.trackCount <= (check.trackIds?.length || 0)
            ? check.trackIds || []
            : undefined;
        if (got?.join() === want.join()) return got;
      }
      // Restore songs only after a complete, same-account readback confirms their loss.
      if (got && epoch === session.epoch) {
        const retained = new Set(got),
          lost = want.filter((key) => !retained.has(key));
        if (lost.length) await writeSongs("add", playlist, lost);
      }
      throw Error("Playlist order could not be verified");
    });
  },
  async likedIds({ user }: User) {
    return ((await eapi<{ ids: string[] }>("/api/song/like/get", { uid: user })).ids || []).map(
      String,
    );
  },
  // A song whose privilege didn't come back had its access unchecked.
  details: async ({ ids }: IDs) =>
    (await details(ids)).map((t) => ({
      ...t,
      availabilityUnknown: t.extra?.privilege ? undefined : (true as const),
    })),

  async artistSongs({ id, limit, offset }: ByID & Page) {
    const r = await web<{ songs: ServiceSong[]; total: number; more: boolean }>(
        "/api/v1/artist/songs",
        { id, limit, offset, order: "time" },
        "POST",
      ),
      songs = r.songs || [];
    return {
      tracks: await details(songs.map((t) => t.id)),
      total: r.total,
      more: !!songs.length && (r.more || offset + songs.length < r.total),
    };
  },
  artistAlbums: ({ id, limit, offset }: ByID & Page) => artistAlbums(id, offset, limit),
  followedArtists: allFollowedArtists,
};
type Thread = { thread: string };
const threads = {
  async comments({ thread, offset, limit, fold }: Thread & Page & { fold?: boolean }) {
    const get = (options = {}) =>
      web<{
        comments: ServiceComment[];
        hotComments: ServiceComment[];
        total: number;
        more: boolean;
      }>(
        "/api/v1/resource/comments/" + encodeURIComponent(thread),
        { offset, limit },
        "GET",
        options,
      );
    // Turned away as a phone, the comments are still to be had flat.
    const r = await (fold
      ? get({ cookie: cookieHeader({ ...load("cookies", {}), ...PHONE }) }).catch(() => get())
      : get());
    return {
      comments: r.comments?.map(toComment),
      hot: offset ? undefined : r.hotComments?.map(toComment),
      more: r.more,
      total: r.total,
    };
  },
  async replies({ thread, id, cursor, limit }: Thread & ByID & Limit & { cursor: string }) {
    const { data } = await web<{
      data: { comments?: ServiceComment[]; totalCount?: number; hasMore?: boolean; time?: number };
    }>("/api/resource/comment/floor/get", {
      threadId: thread,
      parentCommentId: id,
      time: cursor || -1,
      limit,
    });
    return {
      comments: data.comments?.map(toReply),
      // The pages after the first say 0.
      total: cursor ? undefined : data.totalCount,
      more: !!data.hasMore,
      next: data.hasMore ? String(data.time) : undefined,
    };
  },
  async post({ thread, text, to }: Thread & { text: string; to?: string }) {
    text = text.trim();
    if (!text) throw Error("Comment cannot be empty");
    const { comment } = await eapi<{ comment: ServiceComment }>(
      "/api/resource/comments/" + (to ? "reply" : "add"),
      { threadId: thread, content: text, ...(to ? { commentId: to } : {}) },
    ).catch((e) => refused(e, true));
    if (!comment) throw Error("Comment not returned");
    return to ? toReply(comment) : toComment(comment);
  },
  async delete({ thread, id }: Thread & ByID) {
    await eapi("/api/resource/comments/delete", { threadId: thread, commentId: id }).catch((e) =>
      refused(e, true),
    );
  },
  async like({ thread, id, on }: Thread & ByID & { on: boolean }) {
    await eapi("/api/v1/comment/" + (on ? "like" : "unlike"), { threadId: thread, commentId: id });
  },
  async counts({ thread }: Thread) {
    if (!thread.startsWith("R_AL_3_")) throw Error("not supported by this source");
    const r = await web<{ subCount: number; commentCount: number; shareCount: number }>(
      "/api/album/detail/dynamic",
      { id: id(thread.slice(7)) },
    );
    return { saved: r.subCount, comments: r.commentCount, shares: r.shareCount };
  },
};
type Shows = { djRadios: ServiceShow[]; hasMore: boolean };
const podcasts = {
  async recommended() {
    return ((await web<Shows>("/api/djradio/recommend/v1")).djRadios || []).map(toShow);
  },
  async hot({ limit, offset }: Page) {
    const r = await web<Shows>("/api/djradio/hot/v1", { limit, offset });
    return { shows: (r.djRadios || []).map(toShow), more: !!r.hasMore };
  },
  async created({ user }: User) {
    return ((await web<Shows>("/api/djradio/get/byuser", { userId: user })).djRadios || []).map(
      toShow,
    );
  },
  async liked({ episodes }: { episodes: string[] }) {
    const r = await eapi<{ data: { resourceId: string; liked: boolean }[] }>(
      "/api/resource/commentInfo/list",
      { resourceType: "1", resourceIds: "[" + episodes.map(id).join() + "]" },
    );
    return Object.fromEntries((r.data || []).map((p) => [p.resourceId, !!p.liked]));
  },
  async episodes({ show: s, limit, offset }: Page & { show: string }) {
    const r = await show({ id: s, limit, offset });
    return { tracks: r.episodes, more: r.more, total: r.show.episodeCount };
  },
};
export const cloudy = {
  messages,
  together,
  recognize,
  membership,
  discover,
  radio,
  library,
  threads,
  songInfo,
  podcasts,
  social,
  cloud: { ...drive, lyrics: cloudLyrics, upload },
  scrobble,
  listening,
  download: { stream },
};
