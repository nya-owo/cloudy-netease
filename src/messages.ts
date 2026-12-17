// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eapi, parseResponse, request, weapi } from "./api.js";
import { milliseconds, optionalID, uuid, withCall } from "./call.js";
import { userInfo } from "./models.js";
import type { ServiceUser } from "./service-types.js";
import { fail, id, offsetOf } from "./utils.js";
import { stickerPic, stickerURL, emoji } from "./message-images.js";

type Fields = Record<string, unknown>;
type UserArgs = { user: string };
type Sticker = {
  id: string;
  group: string;
  url: string;
  alternateUrl: string;
  name: string;
  width: number;
  height: number;
  format: string;
};
type Outgoing = { kind: string; text?: string; sticker?: Sticker };
const missingUser = { userId: 0, nickname: "" };
// person is someone of a conversation; NetEase's own notice accounts, IDs
// under 10000, are system users no one can listen with.
function person(u: ServiceUser) {
  const p = userInfo(u);
  return Number(u.userId || 0) < 10000 ? { ...p, system: true } : p;
}
type Message = Fields & { fromUser?: ServiceUser; toUser?: ServiceUser };

function object(value: unknown): Fields | undefined {
  if (typeof value === "string" && value.length <= 65536) {
    try {
      value = parseResponse(value);
    } catch {
      return;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
}

function string(value: unknown) {
  return typeof value === "string" ? value : "";
}

function display(value: unknown, limit: number, singleLine = true) {
  let text = string(value)
    .replace(/\r\n?/g, "\n")
    .replace(
      // eslint-disable-next-line no-control-regex -- rejects control characters
      /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
      "",
    )
    .trim();
  if (singleLine) text = text.replace(/\s+/g, " ");
  const points = Array.from(text);
  return points.length > limit ? points.slice(0, limit).join("") + "…" : text;
}

function sticker(item: Fields, url: string, group = "", alternateUrl = ""): Sticker {
  return {
    id: optionalID(item.emojiId),
    group: optionalID(item.emojiGroupId) || group,
    url,
    alternateUrl,
    name: display(item.emojiName || item.name, 80),
    width: milliseconds(item.width),
    height: milliseconds(item.height),
    format: string(item.format),
  };
}

function image(raw: unknown) {
  const item = object(raw);
  if (!item) return;
  for (const key of ["url", "picUrl", "imgUrl", "emojiImgUrl"]) {
    const url = stickerURL(string(item[key]));
    if (url) return sticker(item, url);
  }
}

function envelope(fields: Fields) {
  const nested = object(fields.msgBody);
  const data = { ...fields, ...nested };
  const body =
    data.msgType === 1 || data.msgType === "1" ? (data.body ?? fields.msgBody) : undefined;
  const wrapped = object(body);
  return (
    image(body) ?? image(wrapped?.picInfo ?? data.picInfo) ?? image(wrapped?.emoji ?? data.emoji)
  );
}

const labels = { song: "分享歌曲", playlist: "分享歌单", album: "分享专辑" };
function content(raw: unknown, outer?: Fields) {
  const payload = object(raw) ?? {};
  let text = display(payload.msg, 4000, false);
  const outerImage = outer && envelope({ ...outer, ...payload });
  if (outerImage) return { text: "[表情]", sticker: outerImage };
  for (const kind of ["song", "playlist", "album"] as const) {
    const obj = object(payload[kind]);
    if (!obj) continue;
    const artists = [obj.artists, obj.ar].find((a) => Array.isArray(a) && a.length) as
      Fields[] | undefined;
    const names =
      artists
        ?.map((a) => display(a?.name, 80))
        .filter(Boolean)
        .slice(0, 3) ?? [];
    const albums = kind === "song" ? [object(obj.al), object(obj.album)] : [];
    const subtitle = display(
      names.join(" / ") ||
        object(obj.artist)?.name ||
        (kind === "playlist" ? object(obj.creator)?.nickname : albums.find((a) => a?.name)?.name),
      160,
    );
    const urls = [
      kind === "playlist" ? obj.coverImgUrl : null,
      obj.picUrl,
      ...albums.map((a) => a?.picUrl),
    ];
    const coverUrl = urls.map((value) => stickerURL(string(value), true)).find(Boolean) ?? "";
    const title = display(obj.name, 120);
    const media = { kind, id: optionalID(obj.id), title, subtitle, coverUrl };
    const summary =
      "[" + labels[kind] + "]" + (title ? " " + title : "") + (text ? "\n" + text : "");
    return { text, media, summary };
  }
  const pic = envelope(payload);
  if (pic) return { text: "[表情]", sticker: pic };
  const kind = payload.msgType ?? outer?.msgType ?? 0;
  if (
    text &&
    typeof payload.msg === "string" &&
    String(kind) === "0" &&
    (payload.type == null || ["1", "6"].includes(String(payload.type))) &&
    !payload.resource
  )
    return { text, echoText: payload.msg };
  text ||= display(payload.title, 4000, false);
  return { text: text || "暂不支持的消息类型" };
}

function list<T>(items: T[] | undefined): T[] {
  if (!Array.isArray(items)) throw fail("", "NetEase message response is missing its list");
  return items;
}

function peer(value: string, self: string) {
  const user = id(value);
  if (user === self) throw fail("unavailable", "Invalid NetEase message recipient");
  return user;
}

function tokenFrom(raw: string) {
  const payload = raw.length <= 16384 && /^null\((.*)\);?$/s.exec(raw.trim());
  if (payload) {
    const result: unknown = parseResponse(payload[1]);
    if (Array.isArray(result) && result[0] === 200 && typeof result[2] === "string" && result[2])
      return result[2];
  }
  throw fail("", "NetEase sticker verification failed");
}

export const messages = {
  conversations(args: { offset?: number }) {
    return withCall(args, async (call, self) => {
      const offset = offsetOf(args.offset);
      const res = await weapi<{ msgs?: Message[]; more?: boolean }>(
        "/api/msg/private/users",
        { offset, limit: 30, total: "true" },
        [200],
        call,
      );
      const msgs = list(res.msgs);
      const items = msgs.flatMap((row) => {
        const user = person(
          (optionalID(row.fromUser?.userId) === self ? row.toUser : row.fromUser) ?? missingUser,
        );
        if (!optionalID(user.id) || user.id === self) return [];
        const preview = content(row.lastMsg);
        const count = row.newMsgCount;
        return [
          {
            user,
            summary: preview.summary ?? preview.text,
            time: milliseconds(row.lastMsgTime),
            ...(typeof count === "number" && Number.isSafeInteger(count) && count >= 0
              ? { unread: count }
              : {}),
          },
        ];
      });
      return {
        items,
        more: msgs.length > 0 && res.more === true,
        next: offsetOf(offset + msgs.length),
      };
    });
  },
  history(args: UserArgs & { before?: number }) {
    return withCall(args, async (call) => {
      const time = offsetOf(args.before);
      const res = await weapi<{ msgs?: Message[]; more?: boolean }>(
        "/api/msg/private/history",
        { userId: id(args.user), time, limit: 30, total: "true" },
        [200],
        call,
        ["userId"],
      );
      let before = 0,
        timed = true;
      const items = list(res.msgs).map((row) => {
        const time = milliseconds(row.time);
        if (time <= 0) timed = false;
        else if (before === 0 || time < before) before = time;
        const keyID = optionalID(row.id);
        const raw = typeof row.msg === "string" ? row.msg : JSON.stringify(row.msg ?? null);
        const key =
          keyID ||
          host.crypto.md5(
            JSON.stringify([raw, row.msgType, row.body, row.msgBody, row.picInfo, row.emoji]),
          );
        const decoded = content(row.msg, row);
        return {
          id: keyID,
          key,
          time,
          from: person(row.fromUser ?? missingUser),
          to: person(row.toUser ?? missingUser),
          text: decoded.text,
          ...(decoded.echoText && { echoText: decoded.echoText }),
          ...(decoded.media && { media: decoded.media }),
          ...(decoded.sticker && { sticker: decoded.sticker }),
        };
      });
      const progressed = before > 0 && (time === 0 || before < time);
      return {
        items,
        more: res.more === true && progressed,
        before,
        authoritative:
          time === 0 && typeof res.more === "boolean" && timed && (!res.more || before > 0),
        exhausted: res.more === false && timed && (time === 0 || progressed),
      };
    });
  },
  send(args: UserArgs & { message: Outgoing }) {
    return withCall(args, async (call, self) => {
      const user = peer(args.user, self);
      const { kind, text, sticker: pic } = args.message;
      if (kind === "text") {
        if (typeof text !== "string" || !text.trim() || Array.from(text).length > 1000)
          throw fail("unavailable", "Invalid NetEase message text");
        await eapi(
          "/api/msg/private/send",
          { type: "text", msg: text, userIds: "[" + user + "]" },
          [200],
          call,
        );
        return null;
      }
      if (kind !== "sticker")
        throw fail("unsupported", "NetEase supports sending text and stickers");
      const url = stickerURL(pic?.url ?? "");
      if (!pic || !url || !optionalID(pic.id) || !optionalID(pic.group))
        throw fail("unavailable", "Invalid NetEase sticker");
      const senderID = id(self);
      const checkToken = await request<string>(
        "https://ac.dun.163yun.com/v3/b?pn=YD00000558929251",
        { credentials: "omit" },
        undefined,
        undefined,
        call,
        tokenFrom,
      );
      const body = JSON.stringify({
        url,
        name: pic.name,
        emojiId: pic.id,
        emojiGroupId: pic.group,
        width: offsetOf(pic.width),
        height: offsetOf(pic.height),
        format: pic.format,
      });
      // The sender ID is a JSON integer in this nested string and may exceed Number precision.
      const msgBody = JSON.stringify({
        msgType: 1,
        body,
        unikey: uuid(),
        msgTime: Date.now(),
        status: 1,
        sendStatus: 0,
        text: { textBody: "", atBody: [] },
      });
      const sendMsgBody =
        JSON.stringify({
          scene: 1,
          receiverUserIds: user,
          channelId: user,
          symphonyId: "",
          refMsgBody: {},
        }).slice(0, -1) +
        ',"msgBody":' +
        msgBody.slice(0, -1) +
        ',"sender":{"user":{"userId":' +
        senderID +
        "}}}}";
      const reply = await eapi<{
        data?: { success?: boolean; msgBody?: { msgId?: string; status?: number } };
      }>("/api/communication/send/msg", { checkToken, sendMsgBody }, [200], call);
      if (
        reply.data?.success === false ||
        !optionalID(reply.data?.msgBody?.msgId) ||
        milliseconds(reply.data?.msgBody?.status) < 0
      )
        throw fail(
          "sendRejected",
          "NetEase did not confirm the sticker. Refresh the conversation.",
        );
      return null;
    });
  },
  read(args: UserArgs) {
    return withCall(args, async (call, self) => {
      const r = await eapi<{ data?: false | { success?: boolean } }>(
        "/api/communication/msg/unread/count/clean",
        { userId: peer(args.user, self) },
        [200],
        call,
        ["userId"],
      );
      if (r.data === false || r.data?.success === false)
        throw fail("", "NetEase did not confirm the read receipt");
      return null;
    });
  },
  stickerGroups(args?: object) {
    return withCall(args, async (call) => {
      const r = await eapi<{ data?: { emojiGroups?: Fields[] } }>(
        "/api/social/emoji/groups",
        { resourceType: 2 },
        [200],
        call,
      );
      return list(r.data?.emojiGroups).flatMap((row) => {
        const id = optionalID(row.id);
        return id && row.enable !== false && row.disabled !== true
          ? [{ id, name: display(row.name, 80) }]
          : [];
      });
    });
  },
  stickerPage(args: { group: string; cursor?: string }) {
    return withCall(args, async (call) => {
      const group = id(args.group),
        cursor = args.cursor ?? "";
      const r = await eapi<{
        data?: { emojis?: Fields[]; page?: { more?: boolean; cursor?: string } };
      }>(
        "/api/social/emoji/groups/detail/page",
        { emojiGroupId: group, cursor, size: 10 },
        [200],
        call,
      );
      const items = list(r.data?.emojis).flatMap((row) => {
        if (row.disabled === true || row.enable === false || !optionalID(row.emojiId)) return [];
        const url = stickerURL(string(row.emojiImgUrl)) || stickerURL(string(row.url));
        const fallback = stickerPic(optionalID(row.picId));
        return url || fallback
          ? [sticker(row, url || fallback, group, url && url !== fallback ? fallback : "")]
          : [];
      });
      const page = r.data?.page;
      return { items, cursor: page?.more && page.cursor !== cursor ? string(page.cursor) : "" };
    });
  },
  emoji(args?: object) {
    return withCall(args, emoji, false);
  },
};
