// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eapi, request, web } from "./api.js";
import { type CallContext, serviceStatus, wait, withCall } from "./call.js";
import { fail, id } from "./utils.js";
import type { Failure } from "./utils.js";

const bucket = "jd-musicrep-privatecloud-audio-public";
const nosHost = "nosup-hz1.127.net";
const bitrate = "999000";
const extensions = ["mp3", "flac", "m4a", "ogg", "wav", "ape", "aac", "wma"];

function uploadOrigin(hosts?: string[]) {
  for (const candidate of hosts ?? []) {
    if (
      candidate === "https://" + nosHost ||
      candidate === "https://" + nosHost + "/" ||
      candidate === "https://" + nosHost + ":443" ||
      candidate === "https://" + nosHost + ":443/"
    )
      return "https://" + nosHost;
  }
  throw fail("unsupported", "NetEase did not offer an approved HTTPS upload host");
}

function nosKey(key: string) {
  // eslint-disable-next-line no-control-regex -- rejects control characters
  if (typeof key !== "string" || /[\\%\x00\r\n]/.test(key))
    throw fail("", "Invalid NetEase upload object");
  const parts = key.split("/");
  if (parts.some((p) => !p || p === "." || p === ".."))
    throw fail("", "Invalid NetEase upload object");
  const escaped = parts.map((p) =>
    encodeURIComponent(p)
      .replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
      .replace(/%(24|26|2B|3A|3D|40)/g, (_m, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)),
      ),
  );
  return escaped.length === 1 ? escaped[0] : escaped[0] + "%2F" + escaped.slice(1).join("/");
}

// The check answers with "0", a song's ID or, for a file NetEase does not have
// yet, a hexadecimal token: whichever it is goes back as it came.
function checkedSong(value: unknown) {
  if (typeof value !== "string" || !/^[0-9A-Za-z]{1,128}$/.test(value))
    throw fail("", "Invalid NetEase upload check");
  return value;
}

async function hostOperation<T>(call: CallContext, run: () => Promise<T>) {
  call.assertCurrent();
  try {
    const value = await run();
    call.assertCurrent();
    return value;
  } catch {
    call.assertCurrent();
    throw fail("", "NetEase upload service failed");
  }
}

export function upload(args: {
  file: string;
  meta?: { title?: string; artist?: string; album?: string };
}) {
  return withCall(args, async (call) => {
    const service = host.upload;
    if (!service) throw fail("unsupported", "Cloudy upload service is required");
    const { file, meta } = args;
    const { name, size, md5 } = await hostOperation(call, () => service.info(file));
    const dot = name.lastIndexOf(".");
    const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
    if (
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      !/^[a-f0-9]{32}$/.test(md5) ||
      // eslint-disable-next-line no-control-regex -- rejects control characters
      /[\\/\x00]/.test(name) ||
      !extensions.includes(ext)
    )
      throw fail("unavailable", "Invalid NetEase upload file");
    const filename = name.slice(0, dot).replace(/\s/g, "").replaceAll(".", "_") || "song";
    const checked = await eapi<{ needUpload?: boolean; songId?: string }>(
      "/api/cloud/upload/check",
      { bitrate, ext: "", length: size, md5, songId: "0", version: 1 },
      [],
      call,
      [],
      true,
    );
    if (
      Number(checked?.code) !== 200 &&
      /空间/.test((checked?.message ?? "") + (checked?.msg ?? ""))
    )
      throw fail("cloudFull", "NetEase cloud storage is full");
    serviceStatus(checked?.code);
    const checkSong = checkedSong(checked.songId);
    const alloc = await eapi<{ result?: { objectKey: string; token: string; resourceId: string } }>(
      "/api/nos/token/alloc",
      { bucket, ext, filename, local: false, nos_product: 3, type: "audio", md5 },
      [200],
      call,
    );
    const resourceId = id(alloc.result?.resourceId);
    if (checked.needUpload === true) {
      const key = nosKey(alloc.result?.objectKey ?? ""),
        token = alloc.result?.token;
      // eslint-disable-next-line no-control-regex -- rejects control characters
      if (!token?.trim() || token.length > 8192 || /[\x00\r\n]/.test(token))
        throw fail("", "Invalid NetEase upload token");
      const lbs = await request<{ upload?: string[] }>(
        "https://wanproxy.127.net/lbs?version=1.0&bucketname=" + bucket,
        { credentials: "omit" },
        undefined,
        undefined,
        call,
      );
      const origin = uploadOrigin(lbs?.upload);
      const url = `${origin}/${bucket}/${key}?offset=0&complete=true&version=1.0`;
      const reply = await hostOperation(call, () =>
        service.post(file, {
          url,
          headers: {
            "x-nos-token": token,
            "Content-MD5": md5,
            "Content-Type": "audio/mpeg",
          },
        }),
      );
      if (reply?.status !== 200) throw fail("", "NetEase file transfer failed");
    }

    const data = {
      md5,
      songid: checkSong,
      filename: name,
      song: meta?.title || filename,
      artist: meta?.artist || "未知艺术家",
      album: meta?.album || "未知专辑",
      bitrate,
      resourceId,
    };
    let song = "";
    for (let attempt = 1; attempt <= 6; attempt++) {
      try {
        const info = await eapi<{ songId?: string }>(
          "/api/upload/cloud/info/v2",
          data,
          [200],
          call,
          ["resourceId"],
        );
        song = id(info.songId);
        break;
      } catch (error) {
        const e = error as Failure;
        if (attempt === 6 || (e.serviceCode !== 409 && e.code !== "timeout")) throw error;
        await wait(5000, call);
      }
    }
    try {
      await eapi("/api/cloud/pub/v2", { songid: song }, [200, 201], call);
    } catch (error) {
      call.assertCurrent();
      const e = error as Failure;
      if (
        e.code === "cloudFull" ||
        (e.serviceCode !== undefined && e.serviceCode !== 408 && e.serviceCode < 500)
      )
        throw error;
      // A lost reply may still have published the song. Only read back, never publish twice.
      const page = await web<{ data?: { songId: string }[] }>(
        "/api/v1/cloud/get",
        { limit: 200, offset: 0 },
        "GET",
        { call },
      ).catch(() => undefined);
      if (!page?.data?.some((item) => String(item.songId) === song))
        throw fail("publishPending", "发布结果待确认，请先查看云盘");
    }
    return song;
  });
}
