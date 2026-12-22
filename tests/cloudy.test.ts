// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import { harness } from "./harness.ts";
import { encode } from "../src/ncbl.ts";
import { diff, normalize, replay, type Case } from "../scripts/parity.ts";

const fixture = (name: string) =>
  readFile(new URL("./fixtures/" + name + ".json", import.meta.url), "utf8");
const rows = JSON.parse(await fixture("parity")) as Case[];
for (const row of rows)
  test("offline contract " + row.call, async () => assert.deepEqual(await replay(row), []));
test("fixture inventory matches every callable in the built module", async () => {
  const { plugin } = await harness(() => undefined);
  const calls = Object.keys(plugin).filter((k) => k !== "cloudy");
  for (const [group, methods] of Object.entries(plugin.cloudy))
    for (const name of Object.keys(methods)) calls.push("cloudy." + group + "." + name);
  // Upload needs a host service and is exercised against the built bundle in p7.test.ts.
  assert.deepEqual(
    calls.sort(),
    [...new Set([...rows.map((r) => r.call), "cloudy.cloud.upload"])].sort(),
  );
  const manifest = JSON.parse(
    await readFile(new URL("../dist/plugin/plugin.json", import.meta.url), "utf8"),
  );
  assert.equal(manifest.id, "netease");
  // Each membership a quality needs is one memberships() answers.
  const needs = manifest.cloudy.qualities.flatMap(
    (q: { id: string; needs?: { plans: string[] } }) => (q.needs ? [[q.id, ...q.needs.plans]] : []),
  );
  assert.deepEqual(needs, [
    ["lossless", "vip", "svip"],
    ["hires", "vip", "svip"],
    ["jymaster", "svip"],
  ]);
  assert.deepEqual(
    Object.keys(manifest.cloudy.extensions).sort(),
    Object.keys(plugin.cloudy).sort(),
  );
});
test("parity reports field paths, preserves map false values and checks order", () => {
  assert.deepEqual(
    diff(normalize({ tracks: [{ id: "7" }], more: false }), normalize({ tracks: [{ id: "8" }] })),
    ['$.tracks[0].id Go="7" JS="8"'],
  );
  assert.equal(diff(normalize({ "1": false }), normalize({})).length, 1);
});
test("int64 IDs survive raw responses, request arrays, privilege joining and escaped text", async () => {
  const big = "9007199254740993";
  const h = await harness(({ path, params }) => {
    if (path === "/api/cloudsearch/pc")
      return new Response(
        '{"code":200,"result":{"songCount":3,"songs":[{"id":9007199254740993,"name":"数字 \\"123\\"","ar":[{"id":9007199254740995,"name":"B"}],"al":{"id":9007199254740997,"mark":1048576},"fee":1,"mark":1048576,"alia":["alias"],"cd":"02/3","no":"01","reason":"R","originSongSimpleData":{"songId":9007199254740999}},{"id":2,"fee":4},{"id":3,"fee":1}]}}',
      );
    assert.equal(params.c, '[{"id":9007199254740993},{"id":2},{"id":3}]');
    return new Response(
      '{"code":200,"songs":[{"id":3},{"id":2},{"id":9007199254740993}],"privileges":[{"id":2,"st":-1,"pl":0},{"id":3,"st":-1,"pl":0,"cs":true},{"id":9007199254740993,"st":0,"pl":0}]}',
    );
  });
  const result = await h.plugin.search({ query: "A" });
  const [t, b, c] = result.tracks;
  assert.equal(t.id, big);
  assert.equal(t.name, '数字 "123"');
  assert.equal(t.artists[0].id, "9007199254740995");
  assert.equal(t.album.id, "9007199254740997");
  assert.deepEqual(t, {
    id: big,
    name: '数字 "123"',
    source: "netease",
    artists: [{ id: "9007199254740995", name: "B" }],
    album: {
      id: "9007199254740997",
      tagArtist: undefined,
      name: "",
      thread: "R_AL_3_9007199254740997",
      imageUrl: "",
      explicit: true,
    },
    duration: 0,
    url: "https://music.163.com/song?id=" + big,
    episodeId: undefined,
    showId: undefined,
    description: undefined,
    thread: "R_SO_4_" + big,
    explicit: true,
    unavailable: true,
    takenDown: undefined,
    badges: ["vip", "preview"],
    no: 1,
    disc: 2,
    aliases: ["alias"],
    reason: "R",
    coverOf: "netease:9007199254740999", // a Ref string, as Cloudy reads it
    extra: {
      fee: 1,
      mark: 1048576,
      albumMark: 1048576,
      privilege: { id: big, st: 0, pl: 0, cs: false },
    },
  });
  assert.equal(b.unavailable, true);
  assert.equal(c.unavailable, false);
  assert.deepEqual(b.badges, ["paid"]);
  assert.deepEqual(c.badges, ["vip", "cloud"]);
  assert.equal(b.takenDown, true);
});
test("NCBL matches the Go client's ncbl-node sample a byte for byte", async () => {
  const v = JSON.parse(await fixture("ncbl"));
  const out = encode(
    Buffer.from(v.meta),
    Buffer.from("x"),
    Buffer.from(v.key, "hex"),
    Buffer.from(v.uuid, "hex"),
    v.seq,
  );
  assert.equal(Buffer.from(out).toString("hex"), v.file);
});
test("secrets take precedence and logout clears both stores", async () => {
  const h = await harness(({ path }) =>
    path.endsWith("get") ? { profile: { userId: 2, nickname: "N" } } : {},
  );
  const keys = new Map<string, string>();
  Object.assign(h.host, {
    secrets: {
      get: (k: string) => keys.get(k),
      set: (k: string, v: string) => keys.set(k, v),
      remove: (k: string) => keys.delete(k),
    },
  });
  await h.plugin.cloudy.membership.importCookie({ text: "Cookie: MUSIC_U=fake; __csrf=fixture" });
  assert.ok(keys.has("cookies"));
  assert.ok(!h.state.has("cookies"));
  assert.equal((await h.plugin.account())?.id, "2");
  await h.plugin.signOut();
  assert.equal(keys.size, 0);
});
test("the session Cloudy hands over becomes the plugin's cookies", async () => {
  const h = await harness(({ path }) =>
    path.endsWith("get") ? { profile: { userId: 3, nickname: "M" } } : {},
  );
  const keys = new Map<string, string>([["session", "MUSIC_U=fake; __csrf=fixture"]]);
  Object.assign(h.host, {
    secrets: {
      get: (k: string) => keys.get(k),
      set: (k: string, v: string) => keys.set(k, v),
      remove: (k: string) => keys.delete(k),
    },
  });
  assert.equal((await h.plugin.account())?.id, "3");
  assert.ok(!keys.has("session"));
  assert.deepEqual(JSON.parse(keys.get("cookies") || "{}"), { MUSIC_U: "fake", __csrf: "fixture" });
  keys.set("session", "__csrf=only");
  await h.plugin.signOut();
  assert.equal(await h.plugin.account(), null);
  assert.ok(!keys.has("cookies"));
});
test("QR waiting, scanned and expired states", async () => {
  const codes = [801, 802, 800];
  const h = await harness(
    ({ path }) =>
      path.endsWith("unikey")
        ? { unikey: "key" }
        : { code: codes.shift(), nickname: "N", avatarUrl: "a" },
    { fastLogin: true },
  );
  await assert.rejects(h.plugin.signIn(), /expired/);
  assert.equal(h.prompts[1].name, "N");
  assert.equal(h.prompts[1].avatar, "a");
});
test("placeholder catalog lyric falls back to a compressed cloud KRC", async () => {
  const key = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];
  const body = deflateSync("[3000,400]<30,200,0>音");
  body.forEach((v, i) => {
    body[i] = v ^ key[i % 16];
  });
  const krc = Buffer.concat([Buffer.from("krc1"), body]).toString("base64");
  const h = await harness(
    ({ path }) =>
      path.endsWith("get")
        ? { krc }
        : path.endsWith("lyric")
          ? { lrc: { lyric: "[00:00]暂无歌词" } }
          : {},
    { signedIn: true },
  );
  assert.deepEqual((await h.plugin.lyrics({ id: "3" })).lines?.[0].words, [
    { start: 3030, end: 3230, text: "音" },
  ]);
});
test("YRC alignment uses unique verses to establish an offset", async () => {
  const h = await harness(({ path }) =>
    path.endsWith("lyric")
      ? { lrc: { lyric: "[00:01]Ａ!" }, tlyric: { lyric: "[00:01]译" } }
      : { yrc: { lyric: "[7000,500](7000,500,0)a" } },
  );
  assert.equal((await h.plugin.lyrics({ id: "3" })).lines?.[0].translation, "译");
});

test("batch failure retains later catalog privileges and original songs", async () => {
  const h = await harness(({ path, params }) => {
    if (path === "/api/v6/playlist/detail")
      return {
        playlist: {
          id: 1,
          tracks: [{ id: 1, name: "Original" }],
          trackIds: Array.from({ length: 401 }, (_, i) => ({ id: i + 1 })),
        },
      };
    if (params.c === '[{"id":401}]') return { songs: [{ id: 401, name: "End" }] };
    throw Error("offline");
  });
  assert.deepEqual(
    (await h.plugin.playlist({ id: "1" })).tracks.map((t) => t.id),
    ["1", "401"],
  );
});
test("playlist writes include cloud tracks beyond trackCount and serialize subsequent edits", async () => {
  let reads = 0;
  const h = await harness(
    ({ path, params }) => {
      if (path === "/api/v6/playlist/detail")
        return {
          playlist: {
            id: 3,
            trackCount: 1,
            trackIds: (reads++ ? [2, 1] : [1, 2]).map((id) => ({ id })),
          },
        };
      if (path === "/api/playlist/manipulate/tracks") {
        assert.equal(params.trackIds, "[2,1]");
        return {};
      }
      if (path === "/api/song/like") {
        assert.equal(reads, 2);
        return {};
      }
    },
    { signedIn: true },
  );
  const [order] = await Promise.all([
    h.plugin.cloudy.library.moveTracks({ playlist: "3", before: "1", ids: ["2", "2"] }),
    h.plugin.like({ id: "5", on: true }),
  ]);
  assert.deepEqual(order, ["2", "1"]);
});
test("web fallback accepts bare IP addresses and does not retry transport errors", async () => {
  const h = await harness(({ url }) =>
    url.pathname.startsWith("/eapi/")
      ? { code: -460 }
      : { data: [{ url: "http://192.0.2.1/song", type: "WMA" }] },
  );
  assert.equal((await h.plugin.stream({ id: "1" })).url, "http://192.0.2.1/song");
  const offline = await harness(() => {
    throw Error("offline");
  });
  await assert.rejects(offline.plugin.stream({ id: "1" }), /offline/);
  assert.equal(offline.calls.length, 1);
});
test("Wiki rich facts replace basic facts and reject bpm above 240", async () => {
  const h = await harness(({ path }) =>
    path.endsWith("/info")
      ? {
          data: {
            blocks: [
              {
                bizCode: "songDetailNewSongWiki",
                rnData: {
                  blocks: [
                    {
                      blockCode: "wikiSubBlockBaseInfoVo",
                      blockInfo: {
                        wikiSubElementVos: [
                          { title: "BPM", content: "241" },
                          { title: "语种", content: "国语" },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
        }
      : { code: 500 },
  );
  const w = await h.plugin.cloudy.songInfo.wiki({ id: "1" });
  assert.equal(w.features.bpm, undefined);
  assert.equal(w.features.instrumental, false);
  assert.deepEqual(w.features.languages, ["国语"]);
});

test("stream avoids corrupt NetEase mirrors without changing the signed path", async () => {
  const hosts = [701, 804, 802, 803, 702, 801].map((n) => "m" + n + ".music.126.net");
  const path = "/a%2Fb?x=%2f&v=+";
  const md5 = "FE37CCCD207D9C8803AF6E5B823B02CA";
  const h = await harness(() => ({ data: [{ url: "https://" + hosts[0] + path, md5 }] }));
  for (const n of [0, 1, 2, 6]) {
    const st = await h.plugin.stream({ id: "1", avoid: hosts.slice(0, n) });
    assert.equal(st.md5, md5.toLowerCase());
    assert.equal(st.url, "https://" + (hosts[n] ?? hosts[0]) + path);
  }
  const other = await harness(() => ({
    data: [{ url: "https://other.example/song", md5: "bad" }],
  }));
  const st = await other.plugin.stream({ id: "1", avoid: ["other.example"] });
  assert.equal(st.md5, undefined);
  assert.equal(st.url, "https://other.example/song");
});
