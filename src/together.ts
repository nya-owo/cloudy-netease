// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eapi } from "./api.js";
import { milliseconds, optionalID, withCall } from "./call.js";
import type { CallContext } from "./call.js";
import { userInfo } from "./models.js";
import type { ServiceUser } from "./service-types.js";
import type { Params } from "./types.js";
import { fail, id, offsetOf } from "./utils.js";
import { encodeFields } from "./weapi.js";

type RoomArgs = { room: string };
type WireRoom = { roomId?: string; creatorId?: string; roomUsers?: ServiceUser[] };
type Version = { user: string; version: number };
type List = {
  display: string[] | null;
  random?: string[] | null;
  mode: string;
  versions: Version[] | null;
};
type Report = {
  type: string;
  former?: string;
  song: string;
  playing: boolean;
  progress: number;
  seq: number;
};
type WireList = {
  displayList?: unknown;
  randomList?: unknown;
  playMode?: string;
  version?: { userId: string; version: number }[];
};
type WireCommand = {
  userId?: string;
  commandType?: string;
  progress?: number;
  playStatus?: string;
  formerSongId?: string;
  targetSongId?: string;
  clientSeq?: number;
  serverSeq?: number;
};

const shareHost = "st.music.163.com";
const commands = ["GOTO", "NEXT", "PLAY", "PAUSE", "PROGRESS"];
const modes = ["ORDER_LOOP", "SINGLE_LOOP", "RANDOM"];
const playStatus = (playing: boolean) => (playing ? "PLAY" : "PAUSE");
const songID = (song: string) => (!song || song === "0" ? "0" : id(song));

function roomID(room: string) {
  if (typeof room !== "string" || !/^[\w-]+$/.test(room))
    throw fail("unavailable", "Invalid NetEase room");
  return room;
}

function toRoom(room?: WireRoom) {
  return {
    id: room?.roomId ? roomID(room.roomId) : "",
    creator: optionalID(room?.creatorId),
    users: (room?.roomUsers ?? []).map(userInfo).filter((user) => optionalID(user.id)),
  };
}

async function roomCall<T>(call: CallContext, path: string, params: Params = {}) {
  const result = await eapi<{ data?: T & { success?: boolean } }>(
    "/api/listen/together/" + path,
    params,
    [200, 301, 488],
    call,
  );
  if (result.code === 301) throw fail("roomSignIn", "NetEase session expired. Sign in again.");
  if (result.code === 488) throw fail("roomEnded", "NetEase room ended");
  if (result.data?.success === false) throw fail("", "NetEase room request rejected");
  return result.data;
}

const withRoom = <T>(args: RoomArgs, path: string, params?: Params) =>
  withCall(args, (call) => roomCall<T>(call, path, { roomId: roomID(args.room), ...params }));

function songList(value: unknown): string[] {
  const items = value && typeof value === "object" && "result" in value ? value.result : value;
  if (!Array.isArray(items)) return [];
  return items
    .map((item: unknown) => {
      if (!item || typeof item !== "object") return optionalID(item);
      const obj = item as { songId?: unknown; id?: unknown };
      const song = optionalID(obj.songId),
        other = optionalID(obj.id);
      return BigInt(song || "0") >= BigInt(other || "0") ? song : other;
    })
    .filter(Boolean);
}

async function parseLink(text: string, call: CallContext) {
  const invalid = () => fail("unavailable", "Invalid NetEase invitation");
  const candidate = text.match(/https?:\/\/[^\s"'<>]+/)?.[0];
  if (!candidate) throw invalid();
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw invalid();
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 10000);
  call.signal.addEventListener("abort", abort);
  try {
    for (let hops = 0; ; hops++) {
      if (url.protocol !== "https:" || url.username || url.password || url.port) throw invalid();
      if (url.hostname === shareHost) break;
      if (url.hostname !== "163cn.tv" || !/^\/[\w-]+\/?$/.test(url.pathname) || hops >= 3)
        throw invalid();
      const response = await fetch(url.href, {
        credentials: "omit",
        redirect: "manual",
        signal: controller.signal,
      });
      const next = response.headers.get("location");
      if (![301, 302, 303, 307, 308].includes(response.status) || !next) throw invalid();
      url = new URL(next, url);
    }
    if (/^\/listen-together\/multishare\/?$/.test(url.pathname))
      throw fail("multiRoom", "NetEase multiplayer room");
    if (!/^\/listen-together\/share\/?$/.test(url.pathname)) throw invalid();
    return {
      room: roomID(url.searchParams.get("roomId") ?? ""),
      inviter: id(url.searchParams.get("inviterId")),
    };
  } finally {
    clearTimeout(timer);
    call.signal.removeEventListener("abort", abort);
  }
}

export const together = {
  status(args?: object) {
    return withCall(args, async (call) => {
      const result = await roomCall<{ inRoom?: boolean; roomInfo?: WireRoom; status?: string }>(
        call,
        "status/get",
      );
      return {
        status: result?.status ?? "",
        ...(result?.inRoom && result.roomInfo?.roomId ? { room: toRoom(result.roomInfo) } : {}),
      };
    });
  },
  create(args?: object) {
    return withCall(args, async (call) => {
      const result = await roomCall<{ roomInfo?: WireRoom }>(call, "room/create", {
        refer: "songplay_more",
      });
      if (!result?.roomInfo?.roomId) throw fail("unavailable", "Invalid NetEase room");
      return toRoom(result.roomInfo);
    });
  },
  parse(args: { text: string }) {
    return withCall(args, (call) => parseLink(args.text, call), false);
  },
  link(args: RoomArgs & { inviter: string; song?: string }) {
    return withCall(
      args,
      () => {
        const q = new URLSearchParams({ inviterId: id(args.inviter), roomId: roomID(args.room) });
        const song = songID(args.song ?? "");
        if (song !== "0") q.set("songId", song);
        return `https://${shareHost}/listen-together/share/?${q}`;
      },
      false,
    );
  },
  async check(args: RoomArgs) {
    const result = await withRoom<{
      joinable?: boolean;
      type?: string;
      status?: string;
      copywriting?: string;
    }>(args, "room/check");
    return {
      joinable: result?.joinable === true,
      type: result?.type ?? "",
      status: result?.status ?? "",
      text: result?.copywriting ?? "",
    };
  },
  async accept(args: RoomArgs & { inviter: string }) {
    return toRoom(
      (
        await withRoom<{ roomInfo?: WireRoom }>(args, "play/invitation/accept", {
          inviterId: id(args.inviter),
          refer: "inbox_invite",
        })
      )?.roomInfo,
    );
  },
  async invite(args: RoomArgs & { user: string }) {
    if (
      (
        await withRoom<{ result?: boolean }>(args, "invite/message/send", {
          acceptorId: id(args.user),
        })
      )?.result !== true
    )
      throw fail("sendRejected", "NetEase invitation was rejected");
    return null;
  },
  async sync(args: RoomArgs) {
    const result = await withRoom<{ playCommand?: WireCommand; playlist?: WireList }>(
      args,
      "sync/playlist/get",
    );
    const c = result?.playCommand,
      l = result?.playlist;
    const user = optionalID(c?.userId),
      song = optionalID(c?.targetSongId),
      serverSeq = milliseconds(c?.serverSeq);
    const command =
      c && user && song && serverSeq > 0
        ? {
            user,
            song,
            serverSeq,
            type: c.commandType,
            progress: milliseconds(c.progress),
            playing: c.playStatus === "PLAY",
            former: optionalID(c.formerSongId),
            clientSeq: milliseconds(c.clientSeq),
          }
        : undefined;
    const list = l
      ? {
          display: songList(l.displayList),
          random: songList(l.randomList),
          mode: l.playMode ?? "",
          versions: (l.version ?? []).flatMap((v) =>
            optionalID(v.userId) ? [{ user: id(v.userId), version: milliseconds(v.version) }] : [],
          ),
        }
      : undefined;
    return { ...(command && { command }), ...(list && { list }) };
  },
  async heartbeat(args: RoomArgs & { song: string; playing: boolean; progress: number }) {
    const result = await withRoom<{ timeSpan?: number; time?: number }>(args, "heartbeat", {
      songId: songID(args.song),
      playStatus: playStatus(args.playing),
      progress: String(offsetOf(args.progress)),
    });
    return {
      next: milliseconds(Math.trunc((result?.timeSpan ?? 0) * 1000)),
      server: milliseconds(result?.time),
    };
  },
  async send(args: RoomArgs & { report: Report }) {
    const r = args.report;
    if (!commands.includes(r.type)) throw fail("unavailable", "Invalid NetEase room command");
    await withRoom(args, "play/command/report", {
      commandInfo: JSON.stringify({
        commandType: r.type,
        progress: offsetOf(r.progress),
        playStatus: playStatus(r.playing),
        formerSongId: r.former && r.former !== "0" ? id(r.former) : "-1",
        targetSongId: songID(r.song),
        clientSeq: offsetOf(r.seq),
      }),
    });
    return null;
  },
  async replace(args: RoomArgs & { list: List }) {
    const l = args.list;
    if (!modes.includes(l.mode)) throw fail("unavailable", "Invalid NetEase room mode");
    const display = (l.display ?? []).map(id);
    const lists = JSON.stringify({
      commandType: "REPLACE",
      anchorSongId: "",
      anchorPosition: -1,
      playMode: l.mode,
      displayList: display,
      randomList: l.mode === "RANDOM" && l.random ? l.random.map(id) : display,
    });
    const versions = (l.versions ?? []).map((v) =>
      encodeFields({ userId: id(v.user), version: offsetOf(v.version) }, ["userId"]),
    );
    await withRoom(args, "sync/list/command/report", {
      playlistParam: lists.slice(0, -1) + ',"version":[' + versions.join(",") + "]}",
    });
    return null;
  },
  async end(args: RoomArgs) {
    const share = (
      await withRoom<{
        shareInfo?: {
          thisListenCount?: number;
          thisDuration?: number;
          totalListenCount?: number;
          totalDuration?: number;
        };
      }>(args, "end/v2")
    )?.shareInfo;
    return {
      songs: milliseconds(share?.thisListenCount),
      seconds: milliseconds(share?.thisDuration),
      allSongs: milliseconds(share?.totalListenCount),
      allSeconds: milliseconds(share?.totalDuration),
    };
  },
};
