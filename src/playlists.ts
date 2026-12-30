// SPDX-FileCopyrightText: 2026 Kaede Akino
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eapi, web, weapi } from "./api.js";

import { toPlaylist, toTrack, trackIdentity } from "./models.js";
import type { Privilege, ServicePlaylist } from "./service-types.js";
import { requireAccount, session } from "./session.js";
import { details } from "./tracks.js";
import type { ByID, ID, Named, Toggle, TrackIDs } from "./types.js";
import { check, fail, id, offsetOf, refused, signalOf, tr } from "./utils.js";

export async function userPlaylists(uid: string) {
  const generation = session.epoch;
  const all: ServicePlaylist[] = [];
  const seen = new Set<string>();
  for (let offset = 0; ; offset += 200) {
    const result = await web<{ playlist?: ServicePlaylist[]; more?: boolean }>(
      "/api/user/playlist",
      { uid: id(uid), limit: 200, offset },
    ).catch((e) => {
      if (!offset) throw e;
      return { playlist: [], more: false };
    });
    if (generation !== session.epoch) throw new Error(tr("The account changed. Reload this page."));
    const page = result.playlist || [];
    for (const p of page)
      if (!seen.has(String(p.id))) {
        seen.add(String(p.id));
        all.push(p);
      }
    if (offset >= 4800 || !result.more || !page.length) return all;
  }
}

export async function playlists() {
  return (await userPlaylists(requireAccount().id))
    .sort((a, b) => Number(!!a.subscribed) - Number(!!b.subscribed))
    .map(toPlaylist);
}

export async function playlistRaw(pid: string) {
  const generation = session.epoch,
    target = id(pid);
  const result = await web<{ playlist?: ServicePlaylist; privileges?: Privilege[] }>(
    "/api/v6/playlist/detail",
    {
      id: target,
      n: 10000,
    },
  );
  if (generation !== session.epoch) throw new Error(tr("The account changed. Reload this page."));
  if (String(result.playlist?.id) !== target)
    throw fail("unavailable", tr("This playlist is missing or private"));
  const privileges = new Map(result.privileges?.map((p) => [String(p.id), p]));
  for (const t of result.playlist!.tracks || [])
    t.privilege = privileges.get(String(t.id)) || t.privilege;
  return result.playlist!;
}

export async function editablePlaylist(pid: string, saving = false) {
  const me = requireAccount();
  const generation = session.epoch;
  const p = await playlistRaw(pid);
  if (generation !== session.epoch) throw new Error(tr("The account changed. Reload this page."));
  // Protect source-managed lists even when a caller bypasses the host's fixed controls.
  // Saving someone else's changes nothing in it.
  if (p.specialType === 5 && !(saving && p.creator && String(p.creator.userId) !== me.id))
    throw fail("unsupported", tr("Use song hearts to change your liked songs"));
  return p;
}

export async function playlist({ id: pid }: ByID) {
  const generation = session.epoch;
  const p = await playlistRaw(pid);

  const raw = p.tracks || [],
    ids = (p.trackIds?.length ? p.trackIds : raw).slice(0, 10000).map((t) => String(t.id));
  const enriched = new Map((await details(ids, true).catch(() => [])).map((t) => [t.id, t]));
  if (generation !== session.epoch) throw new Error(tr("The account changed. Reload this page."));
  const original = new Map(raw.map((t) => [String(t.id), t]));
  const tracks = ids.flatMap((key) => {
    const t = original.get(key),
      d = enriched.get(key);
    return t ? [toTrack(t, d?.extra?.privilege)] : d ? [d] : [];
  });
  return { ...toPlaylist(p), tracks };
}

export async function likedIDs(refresh = false): Promise<string[]> {
  const me = requireAccount();
  if (
    !session.likedPending &&
    !refresh &&
    session.likedCache &&
    Date.now() - session.likedCache.time < 60000
  )
    return session.likedCache.ids;
  if (!session.likedPending) {
    const generation = session.epoch;
    const revision = session.likesRevision;
    const pending = eapi<{ ids?: ID[] }>("/api/song/like/get", { uid: me.id })
      .then((result) => {
        if (generation !== session.epoch)
          throw new Error(tr("The account changed. Reload this page."));
        const ids = (result.ids || []).map(String);
        if (revision === session.likesRevision) session.likedCache = { time: Date.now(), ids };
        return ids;
      })
      .finally(() => {
        if (session.likedPending === pending) session.likedPending = null;
      });
    session.likedPending = pending;
  }
  return session.likedPending;
}

export async function liked({ offset = 0 } = {}) {
  offsetOf(offset);
  const p = (await playlists()).find((p) => p.fixed && !p.saved);
  if (!p) throw fail("unsupported", "not supported by this source");
  const full = await playlist(p);
  return {
    tracks: full.tracks.slice(offset),
    more: false,
    total: offset < full.tracks.length ? full.trackCount : 0,
  };
}

export async function isLiked({ ids }: { ids: string[] }) {
  const result = Object.fromEntries(ids.map((n) => [n, false]));
  requireAccount();
  const songs = ids.filter((n) => !trackIdentity(n).program);
  if (songs.length) {
    const liked = new Set(await likedIDs(true));
    for (const n of songs) result[n] = liked.has(n);
  }
  const episodes = ids.filter((n) => trackIdentity(n).program);
  for (let i = 0; i < episodes.length; i += 100) {
    const batch = episodes.slice(i, i + 100);
    const response = await eapi<{ data?: { resourceId: ID; liked?: boolean }[] }>(
      "/api/resource/commentInfo/list",
      {
        resourceType: "1",
        resourceIds: "[" + batch.map((n) => trackIdentity(n).program).join(",") + "]",
      },
    );
    const likes = new Map((response.data || []).map((p) => [String(p.resourceId), !!p.liked]));
    for (const n of batch) result[n] = likes.get(trackIdentity(n).program!) || false;
  }
  return result;
}

// NetEase replaces the entire order. A concurrent heart or addition would be lost.
let writes = Promise.resolve();
// An edit whose caller left while it waited its turn isn't made.
export function playlistEdit<T>(edit: () => Promise<T>, signal?: AbortSignal) {
  const epoch = session.epoch;
  const result = writes.then(() => {
    if (epoch !== session.epoch) throw Error(tr("The account changed. Reload this page."));
    if (signal?.aborted) throw Error(tr("Cancelled"));
    return edit();
  });
  writes = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
export function like(args: Toggle) {
  return playlistEdit(() => likeSong(args), signalOf(args));
}
async function likeSong({ id: song, on }: Toggle) {
  requireAccount();
  if (trackIdentity(song).program) return likeEpisode({ id: song, on });
  // Song hearts use the browser's authenticated WEAPI contract, including JSON types.
  await weapi("/api/song/like", { trackId: id(song), like: String(on), time: "3" }).catch((e) =>
    refused(e),
  );
  session.likesRevision++;
  session.likedCache = null;
  session.likedPending = null;
}

export async function likeEpisode({ id: episode, on }: Toggle) {
  requireAccount();
  const identity = trackIdentity(episode);

  await eapi(`/api/resource/${on ? "like" : "unlike"}`, {
    threadId: identity.program ? identity.thread : "A_DJ_1_" + identity.audio,
  });
}

export async function createPlaylist({ name }: Named) {
  requireAccount();
  if (!name.trim()) throw new Error(tr("Playlist name cannot be empty"));
  const result = await eapi<{ playlist?: ServicePlaylist; id: ID }>("/api/playlist/create", {
    name: name.trim(),
    privacy: "0",
    type: "NORMAL",
  });
  const p = {
    ...result.playlist,
    id: result.playlist?.id && result.playlist.id !== "0" ? result.playlist.id : result.id,
    name: result.playlist?.name || name.trim(),
  };
  return { ...toPlaylist(p), mine: true, tracks: [] };
}

export async function renamePlaylist({ id: pid, name }: ByID & Named) {
  requireAccount();
  if (!name.trim()) throw new Error(tr("Playlist name cannot be empty"));
  await editablePlaylist(pid);
  await eapi("/api/playlist/update/name", { id: id(pid), name: name.trim() });
}

export async function deletePlaylist({ id: pid }: ByID) {
  await editablePlaylist(pid);
  await eapi("/api/playlist/remove", { ids: "[" + id(pid) + "]" });
}

async function manipulate(op: string, pid: string, trackIds: string[]) {
  requireAccount();
  const ids = trackIds.map((n) => id(n));
  if (!ids.length) return;
  await editablePlaylist(pid);
  return writeSongs(op, pid, ids);
}
export async function writeSongs(op: string, pid: string, ids: string[]) {
  const epoch = session.epoch;
  ids = ids.map(id);
  // Use the browser write operation: EAPI additions returned 200 but could
  // disappear from the remote playlist after a later refresh.
  const send = (items: string[]) =>
    weapi(
      "/api/playlist/manipulate/tracks",
      { op, pid: id(pid), trackIds: "[" + items.join(",") + "]", imme: "true" },
      [200, 502, 512],
    );
  let result = await send(ids);
  if (epoch !== session.epoch) throw Error(tr("The account changed. Reload this page."));
  if (result.code === 512) result = await send([...ids, ...ids]);
  if (result.code === 502) throw new Error(tr("This song is already in the playlist"));
  check(result, "playlist/manipulate/tracks");
}

export function addToPlaylist(args: TrackIDs) {
  return playlistEdit(() => manipulate("add", args.id, args.trackIds), signalOf(args));
}

export function removeFromPlaylist(args: TrackIDs) {
  return playlistEdit(() => manipulate("del", args.id, args.trackIds), signalOf(args));
}

export function movePlaylistTrack(args: ByID & { from: number; to: number }) {
  return playlistEdit(() => moveAt(args), signalOf(args));
}
async function moveAt({ id: pid, from, to }: ByID & { from: number; to: number }) {
  const p = await editablePlaylist(pid);
  // Never reorder a partial playlist: missing IDs could discard unseen tracks.
  const ids = (p.trackIds || []).map((t) => id(t.id));
  if (ids.length < (p.trackCount ?? 0))
    throw new Error(tr("The track list is incomplete. Reordering was cancelled."));
  if (![from, to].every((n) => Number.isSafeInteger(n) && n >= 0 && n < ids.length))
    throw new Error(tr("Invalid track position"));
  if (from === to) return;
  ids.splice(to, 0, ids.splice(from, 1)[0]);
  await eapi("/api/playlist/manipulate/tracks", {
    pid: id(pid),
    trackIds: "[" + ids.join(",") + "]",
    op: "update",
  });
}

export async function savePlaylist({ id: pid, on }: Toggle) {
  await editablePlaylist(pid, true);
  // EAPI answered every save with 405 「操作过于频繁」, even the first one of
  // a session (cloudy#601); the browser's WEAPI write is what the site uses.
  await weapi(`/api/playlist/${on ? "subscribe" : "unsubscribe"}`, { id: id(pid) }).catch((e) =>
    refused(e),
  );
}
