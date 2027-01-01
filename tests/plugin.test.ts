// SPDX-FileCopyrightText: 2026 Kaede Akino
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { harness, pluginDirectory, present, song, songDetails } from "./harness.ts";

// QR confirmation keeps cookies, supplies them to account requests and restores the profile.
test("QR sign-in persists a session and logout clears it", async () => {
  let polls = 0;
  const h = await harness(
    ({ path, options }) => {
      if (path.endsWith("/unikey")) return { unikey: "qr-key" };
      if (path.endsWith("/client/login")) {
        if (++polls === 1) return { code: 802 };
        return Response.json(
          { code: 803 },
          { headers: { "set-cookie": "MUSIC_U=confirmed; Path=/; HttpOnly" } },
        );
      }
      if (path.endsWith("/account/get")) {
        assert.match(options.headers.Cookie, /MUSIC_U=confirmed/);
        return { profile: { userId: 7, nickname: "Person", avatarUrl: "http://image.example/a" } };
      }
      if (path === "/api/logout")
        return Response.json({ code: 200 }, { headers: { "set-cookie": "MUSIC_U=stale" } });
    },
    { fastLogin: true },
  );
  const account = await h.plugin.signIn();
  assert.equal(account.id, "7");
  assert.equal(account.page, "profile");
  assert.equal(present(await h.plugin.account()).page, "profile");
  assert.equal(h.prompts[0].qr, "https://music.163.com/login?codekey=qr-key");
  assert.equal(present(h.state.get("cookies")).MUSIC_U, "confirmed");
  await h.plugin.signOut();
  assert.equal(await h.plugin.account(), null);
  assert.equal(h.state.has("cookies"), false);
});

// A response still in flight at logout must not resurrect the old account.
test("late account response cannot restore a signed-out session", async () => {
  let release!: () => void, started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const h = await harness(
    async ({ path }) => {
      if (path.endsWith("/account/get")) {
        started();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return Response.json(
          { code: 200, profile: { userId: 7, nickname: "Old" } },
          { headers: { "set-cookie": "MUSIC_U=old" } },
        );
      }
      if (path === "/api/logout") return {};
    },
    { signedIn: true },
  );
  const pending = h.plugin.account();
  await ready;
  await h.plugin.signOut();
  release();
  assert.equal(await pending, null);
  assert.equal(h.state.has("cookies"), false);
});

// A temporary network failure does not delete a usable saved session.
test("account distinguishes network failures from expired authentication", async () => {
  const h = await harness(
    () => {
      throw new Error("offline");
    },
    { signedIn: true },
  );
  await assert.rejects(h.plugin.account(), /offline/);
  assert.equal(present(h.state.get("cookies")).MUSIC_U, "test-session");
  const expired = await harness(() => ({ code: 301 }), { signedIn: true });
  assert.equal(await expired.plugin.account(), null);
  assert.equal(expired.state.has("account"), false);
});

// Search must preserve result order and replace inaccurate web privileges with account-aware details.
test("search hydrates privileges, preserves order and computes pagination", async () => {
  const h = await harness(({ path, params }) => {
    if (path === "/api/cloudsearch/pc") {
      assert.equal(params.s, "a & b");
      assert.equal(params.offset, "50");
      return { result: { songs: [song(2), song(1)], songCount: 100 } };
    }
    if (path === "/api/v3/song/detail") return songDetails(params);
  });
  const result = await h.plugin.search({ query: "a & b", kind: "tracks", offset: 50 });
  assert.deepEqual(
    result.tracks.map((t) => t.id),
    ["2", "1"],
  );
  assert.equal(result.tracks[0].unavailable, false);
  assert.equal(result.tracks[0].album.imageUrl, "https://p.example/cover.jpg");
  assert.equal(result.more, true);
});

// A playlist longer than a detail response must not silently lose its remaining tracks.
test("playlist fetches every ID in bounded batches", async () => {
  const ids = Array.from({ length: 805 }, (_, i) => ({ id: i + 1 }));
  const h = await harness(({ path, params }) => {
    if (path === "/api/v6/playlist/detail")
      return { playlist: { id: 1, name: "Long", trackCount: 805, trackIds: ids } };
    if (path === "/api/v3/song/detail") return songDetails(params);
  });
  const result = await h.plugin.playlist({ id: "1" });
  assert.equal(result.tracks.length, 805);
  assert.equal(present(result.tracks.at(-1)).id, "805");
  assert.deepEqual(
    h.calls.filter((c) => c.params.c).map((c) => JSON.parse(String(c.params.c)).length),
    [400, 400, 5],
  );
});

// EAPI additions returned success but disappeared later. Both normal writes and
// their 512 fallback must use authenticated WEAPI; reorder keeps its own contract.
test("playlist add/remove use WEAPI, retry 512 and preserve complete reorders", async () => {
  const attempts: Record<string, number> = { add: 0, del: 0 };
  const h = await harness(
    ({ path, params, url, options }) => {
      if (path === "/api/v6/playlist/detail")
        return { playlist: { id: 9, trackCount: 3, trackIds: [1, 2, 3].map((id) => ({ id })) } };
      if (path === "/api/playlist/manipulate/tracks") {
        if (params.op === "add" || params.op === "del") {
          assert.equal(url.origin, "https://music.163.com");
          assert.equal(url.pathname, "/weapi/playlist/manipulate/tracks");
          assert.equal(url.searchParams.get("csrf_token"), "test-csrf");
          assert.match(options.headers.Cookie, /MUSIC_U=test-session/);
          assert.equal(params.csrf_token, "test-csrf");
          assert.equal(params.pid, "9");
          assert.deepEqual(
            JSON.parse(String(params.trackIds)),
            attempts[params.op] ? [1, 2, 1, 2] : [1, 2],
          );
          return { code: ++attempts[params.op] === 1 ? 512 : 200 };
        }
        assert.equal(url.pathname, "/eapi/playlist/manipulate/tracks");
        assert.equal(params.op, "update");
        assert.deepEqual(JSON.parse(String(params.trackIds)), [2, 3, 1]);
        return {};
      }
    },
    { signedIn: true },
  );
  await h.plugin.addToPlaylist({ id: "9", trackIds: ["1", "2"] });
  await h.plugin.removeFromPlaylist({ id: "9", trackIds: ["1", "2"] });
  assert.deepEqual(attempts, { add: 2, del: 2 });
  await h.plugin.movePlaylistTrack({ id: "9", from: 0, to: 2 });
  await assert.rejects(
    h.plugin.movePlaylistTrack({ id: "9", from: 9, to: 0 }),
    /Invalid track position/,
  );
  await assert.rejects(
    h.plugin.addToPlaylist({ id: "9", trackIds: ["program:1:2"] }),
    /Invalid NetEase ID/,
  );
});

// A partial playlist must never be sent back as the complete new order.
test("reorder refuses incomplete track IDs", async () => {
  const h = await harness(() => ({ playlist: { id: 9, trackCount: 3, trackIds: [{ id: 1 }] } }), {
    signedIn: true,
  });
  await assert.rejects(h.plugin.movePlaylistTrack({ id: "9", from: 0, to: 0 }), /incomplete/);
  assert.equal(h.calls.length, 1);
});

// Podcast playback uses the audio ID, while hearts and comments use the program ID.
test("episodes keep distinct audio and program identities", async () => {
  const h = await harness(
    ({ path, params }) => {
      if (path === "/api/djradio/v2/get")
        return { data: { id: 30, name: "Show", dj: { nickname: "Host" } } };
      if (path === "/api/dj/program/byradio")
        return { programs: [{ id: 40, name: "Episode", mainSong: { id: 50 } }] };
      if (path === "/api/song/enhance/player/url/v1") {
        assert.equal(params.ids, "[50]");
        return {
          data: [{ id: 50, url: "http://audio.example/track.mp3", type: "mp3", level: "standard" }],
        };
      }
      if (path === "/api/resource/like") {
        assert.equal(params.threadId, "A_DJ_1_40");
        return {};
      }
      if (path === "/api/v1/resource/comments/A_DJ_1_40") return { comments: [], total: 0 };
      if (path === "/api/resource/commentInfo/list") {
        assert.equal(params.resourceIds, "[40]");
        return { data: [{ resourceId: 40, liked: true }] };
      }
    },
    { signedIn: true },
  );
  const episode = (await h.plugin.show({ id: "30" })).episodes[0];
  assert.equal(episode.id, "50");
  assert.equal(episode.showId, "30");
  assert.equal((await h.plugin.stream({ id: episode.id })).url, "https://audio.example/track.mp3");
  assert.equal(episode.episodeId, "40");
  await h.plugin.likeEpisode({ id: episode.episodeId, on: true });
  await h.plugin.cloudy.threads.comments({ thread: episode.thread, limit: 20, offset: 0 });
  assert.deepEqual(await h.plugin.cloudy.podcasts.liked({ episodes: [episode.episodeId] }), {
    "40": true,
  });
});

// The host must not play a VIP preview as if it were the complete song.
test("streams reject previews and map host quality to NetEase quality", async () => {
  const h = await harness(({ params }) => {
    assert.equal(params.level, "exhigh");
    return {
      data: [{ id: 1, url: "https://audio.example/a.mp3", freeTrialInfo: { start: 0, end: 30 } }],
    };
  });
  await assert.rejects(h.plugin.stream({ id: "1", quality: "high" }), { code: "unavailable" });
  const lossless = await harness(
    ({ params }) => {
      assert.equal(params.level, "hires");
      assert.equal(params.encodeType, "flac");
      return {
        data: [
          {
            id: 1,
            url: "http://audio.example/a.flac",
            type: "FLAC",
            level: "lossless",
            gain: -4.5,
            peak: 0.9,
          },
        ],
      };
    },
    { settings: { quality: "hires" } },
  );
  const result = await lossless.plugin.stream({ id: "1", quality: "standard" });
  assert.equal(result.type, "flac");
  assert.equal(result.quality, "lossless");
  assert.equal(result.gain, -4.5);
  assert.equal(Object.hasOwn(result.headers, "Cookie"), false);
});

test("streams accept the supported host formats without forwarding session cookies", async () => {
  for (const type of ["mp3", "flac", "wma", "wav", "m4a", "aac"]) {
    const h = await harness(
      ({ params }) => {
        assert.equal(params.encodeType, "mp3");
        return {
          data: [
            {
              id: 1,
              url: `http://audio.example/a.${type}`,
              type: type.toUpperCase(),
              level: "standard",
              br: 192000,
              size: 12345,
            },
          ],
        };
      },
      { signedIn: true },
    );
    const result = await h.plugin.stream({ id: "1" });
    assert.equal(result.type, type);
    assert.equal(result.url, `https://audio.example/a.${type}`);
    assert.ok(!("bitRate" in result));
    assert.equal(result.size, 12345);
    assert.deepEqual(Object.keys(result.headers).sort(), ["Referer", "User-Agent"]);
    assert.equal(result.headers.Referer, "https://music.163.com/");
  }
});

test("new stream formats still reject previews, unsafe URLs and unsupported types", async () => {
  for (const type of ["wav", "m4a", "aac"]) {
    for (const item of [
      { url: `https://audio.example/a.${type}`, freeTrialInfo: { start: 0, end: 30 } },
      { url: "file:///tmp/audio" },
      { url: "", code: -110 },
    ]) {
      const h = await harness(() => ({ data: [{ id: 1, type, ...item }] }));
      await assert.rejects(h.plugin.stream({ id: "1" }), { code: "unavailable" });
    }
  }
  const h = await harness(() => ({
    data: [{ id: 1, url: "https://audio.example/a.ogg", type: "ogg" }],
  }));
  await assert.rejects(h.plugin.stream({ id: "1" }), { code: "format", message: "ogg" });
});

// No address and no reason: the host asks again a few times, then goes on.
test("a song answered without an address or a reason has no stream", async () => {
  for (const code of [0, 200, undefined]) {
    const h = await harness(() => ({ data: [{ id: 1, url: "", code }] }));
    await assert.rejects(h.plugin.stream({ id: "1" }), { code: "noStream" });
  }
});

// -460 is NetEase refusing the request itself, not the song: the next one may do.
test("a stream request refused once is asked again and plays", async () => {
  let tries = 0;
  const h = await harness(({ path }) => {
    assert.equal(path, "/api/song/enhance/player/url/v1");
    if (++tries === 1) return { code: -460, message: "risky network" };
    return { data: [{ id: 1, url: "https://audio.example/a.mp3", type: "mp3" }] };
  });
  const result = await h.plugin.stream({ id: "1" });
  assert.equal(result.url, "https://audio.example/a.mp3");
  assert.equal(tries, 2);
});

test("service refusals switch to web v1 exactly once", async () => {
  for (const code of [-460, 400]) {
    const h = await harness(() => ({ code }));
    await assert.rejects(h.plugin.stream({ id: "1" }), new RegExp(String(code)));
    assert.deepEqual(
      h.calls.map((c) => c.url.pathname),
      ["/eapi/song/enhance/player/url/v1", "/api/song/enhance/player/url/v1"],
    );
  }
});
test("a song without rights is not asked again", async () => {
  for (const code of [404, -110, -10]) {
    const h = await harness(() => ({ data: [{ code, url: "" }] }));
    await assert.rejects(h.plugin.stream({ id: "1" }), {
      code: code === 404 ? "noCopyright" : "unavailable",
    });
    assert.equal(h.calls.length, 1);
  }
});
// Word timestamps are absolute milliseconds; translation alignment tolerates small timing differences.
test("YRC retains word timing, stops at parentheses and preserves nearby translations", async () => {
  const h = await harness(({ path }) =>
    path.endsWith("/lyric")
      ? {
          lrc: { lyric: "[00:13.00]Hello world" },
          tlyric: { lyric: "[00:13.00]Translated" },
        }
      : {
          yrc: {
            lyric:
              '{"credits":"ignored"}\n[13010,2000](13010,500,0)Hello(13510,100,0) (13610,1400,0)world (live)',
          },
        },
  );
  const result = await h.plugin.lyrics({ id: "1" });
  assert.equal(present(result.lines)[0].start, 13010);
  assert.equal(present(result.lines)[0].words[0].text, "Hello ");
  assert.equal(present(result.lines)[0].words[1].text, "world ");
  assert.equal(present(result.lines)[0].words[1].end, 15010);
  assert.equal(present(result.lines)[0].translation, "Translated");
});

// Failure of optional word lyrics must leave the plain timed lyrics available.
test("lyrics fall back to LRC", async () => {
  const h = await harness(({ path }) => {
    if (path.endsWith("/lyric")) return { lrc: { lyric: "[00:01]Line" } };
    throw new Error("word lyrics unavailable");
  });
  assert.deepEqual(await h.plugin.lyrics({ id: "1" }), {
    lrc: "[00:01]Line",
    translation: "",
    roman: "",
    lines: undefined,
  });
});

// Phones show the replies to a comment apart from the thread: NetEase folds and
// counts them for its phone clients alone, and pages them by time.
test("replies are folded under their comment and paged on their own", async () => {
  const reply = (commentId: number, to: number) => ({
    commentId,
    parentCommentId: 1,
    content: "Reply",
    user: { userId: 8, nickname: "Listener" },
    beReplied: [{ beRepliedCommentId: to, content: "Quoted", user: { nickname: "Other" } }],
  });
  const h = await harness(
    ({ path, params }) => {
      if (path === "/api/v1/resource/comments/R_SO_4_1")
        return {
          comments: [
            { commentId: 1, content: "A", showFloorComment: { replyCount: 3 } },
            { commentId: 2, content: "B", showFloorComment: { replyCount: 0 } },
          ],
          total: 5,
        };
      if (path === "/api/resource/comment/floor/get")
        return params.time === "-1"
          ? { data: { comments: [reply(3, 1)], totalCount: 3, hasMore: true, time: 99 } }
          : { data: { comments: [reply(4, 3)], totalCount: 0, hasMore: false, time: 120 } };
      if (path === "/api/resource/comments/reply") return { comment: reply(5, 3) };
    },
    { signedIn: true },
  );
  const { threads } = h.plugin.cloudy,
    page = { thread: "R_SO_4_1", limit: 20 };
  await threads.comments({ ...page, offset: 0 });
  const { comments } = await threads.comments({ ...page, offset: 0, fold: true });
  assert.deepEqual(
    comments.map((c) => c.replies),
    [3, undefined],
  );
  const [flat, folded] = h.calls.map((c) => c.options.headers.Cookie);
  assert.doesNotMatch(flat, /os=/);
  assert.match(folded, /MUSIC_U=test-session.*os=android; appver=/);

  const first = await threads.replies({ ...page, id: "1", cursor: "" });
  assert.deepEqual([first.total, first.more, first.next], [3, true, "99"]);
  assert.deepEqual(first.comments?.[0].replied, []);
  const last = await threads.replies({ ...page, id: "1", cursor: "99" });
  assert.deepEqual([last.total, last.more, last.next], [undefined, false, undefined]);
  assert.deepEqual(last.comments?.[0].replied, [{ author: "Other", text: "Quoted" }]);

  const posted = await threads.post({ thread: "R_SO_4_1", text: " Hi ", to: "3" });
  assert.equal(posted.id, "5");
  const { params } = h.calls.at(-1)!;
  assert.deepEqual([params.threadId, params.commentId, params.content], ["R_SO_4_1", "3", "Hi"]);
});

test("a thread NetEase won't fold for the version is had flat", async () => {
  const h = await harness(({ options }) =>
    /os=android/.test(options.headers.Cookie)
      ? { code: -462, message: "升级最新版本" }
      : { comments: [{ commentId: 1, content: "A" }], total: 1 },
  );
  const page = { thread: "R_SO_4_1", offset: 0, limit: 20, fold: true };
  assert.equal((await h.plugin.cloudy.threads.comments(page)).comments[0].id, "1");
  assert.equal(h.calls.length, 2);
});

// Mixing hot comments into the paginated list used to skip later latest comments.
test("hot comments do not alter the host comment offset", async () => {
  const h = await harness(() => ({
    hotComments: [{ commentId: 9, content: "Hot", user: {} }],
    comments: [{ commentId: 1, content: "Latest", user: {} }],
    total: 51,
    more: true,
  }));
  const result = await h.plugin.comments({ trackId: "1", offset: 0 });
  assert.deepEqual(
    result.comments.map((c) => c.id),
    ["1"],
  );
  assert.equal(result.more, true);
});

// Both heart states must use the authenticated browser protocol and correct JSON types.
test("song hearts use authenticated WEAPI and refresh cached state", async () => {
  let liked = false;
  const h = await harness(
    ({ path, params, url, options }) => {
      if (path === "/api/song/like/get") return { ids: liked ? [1] : [] };
      assert.equal(path, "/api/song/like");
      assert.equal(url.origin, "https://music.163.com");
      assert.equal(url.pathname, "/weapi/song/like");
      assert.equal(url.searchParams.get("csrf_token"), "test-csrf");
      assert.equal(options.method, "POST");
      assert.deepEqual(params, {
        trackId: "1",
        like: String(!liked),
        time: "3",
        csrf_token: "test-csrf",
      });
      assert.equal(options.headers.Origin, "https://music.163.com");
      assert.match(options.headers.Cookie, /MUSIC_U=test-session/);
      assert.match(options.headers.Cookie, /__csrf=test-csrf/);
      assert.match(options.headers["User-Agent"], /Macintosh/);
      assert.equal(options.headers.Referer, "https://music.163.com/");
      liked = params.like === "true";
      return {};
    },
    { signedIn: true },
  );
  assert.deepEqual(await h.plugin.isLiked({ ids: ["1"] }), { 1: false });
  for (const on of [true, false]) {
    await h.plugin.like({ id: "1", on });
    assert.equal(liked, on);
    assert.deepEqual(await h.plugin.isLiked({ ids: ["1"] }), { 1: on });
  }
  assert.equal(h.calls.filter((c) => c.path === "/api/song/like/get").length, 3);
});

// An in-flight old like list must not overwrite the cache after a successful like.
test("like invalidates an older in-flight liked list", async () => {
  let release!: () => void, started!: () => void;
  let reads = 0;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const h = await harness(
    async ({ path }) => {
      if (path === "/api/song/like") return {};
      if (++reads === 1) {
        started();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { ids: [] };
      }
      return { ids: [1] };
    },
    { signedIn: true },
  );
  const old = h.plugin.isLiked({ ids: ["1"] });
  await ready;
  await h.plugin.like({ id: "1", on: true });
  release();
  await old;
  assert.deepEqual(await h.plugin.isLiked({ ids: ["1"] }), { 1: true });
});

test("liked uses the fixed playlist, returns its remaining tracks and recovers after errors", async () => {
  let failed = false;
  const h = await harness(
    ({ path, params }) => {
      if (path === "/api/user/playlist") {
        if (!failed) {
          failed = true;
          throw Error("offline");
        }
        return { playlist: [{ id: 5, specialType: 5, trackCount: 51 }] };
      }
      if (path === "/api/v6/playlist/detail")
        return {
          playlist: { id: 5, trackIds: Array.from({ length: 51 }, (_, i) => ({ id: i + 1 })) },
        };
      if (path === "/api/v3/song/detail") return songDetails(params);
    },
    { signedIn: true },
  );
  await assert.rejects(h.plugin.liked(), /offline/);
  assert.equal((await h.plugin.liked()).tracks.length, 51);
  assert.deepEqual(
    (await h.plugin.liked({ offset: 50 })).tracks.map((t) => t.id),
    ["51"],
  );
  assert.deepEqual(await h.plugin.liked({ offset: 51 }), { tracks: [], total: 0, more: false });
});
test("concurrent heart checks share one request and reject stale results after logout", async () => {
  let release!: () => void;
  const h = await harness(
    async ({ path }) => {
      if (path === "/api/logout") return {};
      await new Promise<void>((done) => {
        release = done;
      });
      return { ids: [1] };
    },
    { signedIn: true },
  );
  const a = h.plugin.isLiked({ ids: ["1"] }),
    b = h.plugin.isLiked({ ids: ["2"] });
  assert.equal(h.calls.length, 1);
  await h.plugin.signOut();
  release();
  await Promise.all([assert.rejects(a, /account changed/), assert.rejects(b, /account changed/)]);
});
// Guest actions need the host's sign-in flow, not a misleading successful mutation.
test("signed-out mutations report the signIn error code without requesting the API", async () => {
  const h = await harness(() => assert.fail("Unexpected network request"));
  for (const action of [
    () => h.plugin.like({ id: "1", on: true }),
    () => h.plugin.createPlaylist({ name: "New" }),
    () => h.plugin.stationNext({ id: "heart" }),
    () => h.plugin.subscribeShow({ id: "1", on: true }),
  ])
    await assert.rejects(action(), { code: "signIn" });
});

// Manifest permissions stay limited to the API hosts and never request process access.
test("manifest loads a portable entry with only required network permissions", async () => {
  const manifest = JSON.parse(await readFile(`${pluginDirectory}/plugin.json`, "utf8"));
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.version, pkg.version);
  assert.match(manifest.minAppVersion, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.deepEqual(manifest.permissions.network, [
    "music.163.com",
    "163cn.tv",
    "interfacepc.music.163.com",
    "clientlog3.music.163.com",
    "ac.dun.163yun.com",
    "interface.music.163.com",
    "nosup-hz1.127.net",
  ]);
  assert.equal(manifest.permissions.process, undefined);
  assert.equal(manifest.main, "index.js");
  assert.equal(manifest.imageSizes, undefined);
  assert.equal(manifest.requestHeaders, undefined);
});

// Covers on the image CDN must leave their size to the app, which fills in
// {size} for each place it shows them, replacing any size the API gave.
test("CDN covers ask the app for their size", async () => {
  const cdn = (id: number, picUrl: string) =>
    song(id, { al: { id: 20 + id, name: "Album", picUrl } });
  const h = await harness(({ path }) => {
    if (path === "/api/cloudsearch/pc")
      return {
        result: {
          songs: [
            cdn(1, "http://p1.music.126.net/abc==/109951.jpg"),
            cdn(2, "https://p2.music.126.net/def==/109952.jpg?param=130y130"),
            song(3),
          ],
          songCount: 3,
        },
      };
    if (path === "/api/v3/song/detail") {
      return {
        songs: [
          cdn(1, "http://p1.music.126.net/abc==/109951.jpg"),
          cdn(2, "https://p2.music.126.net/def==/109952.jpg?param=130y130"),
          cdn(3, "http://p.example/cover.jpg"),
        ],
        privileges: [],
      };
    }
  });
  const result = await h.plugin.search({ query: "a", kind: "tracks", offset: 0 });
  assert.deepEqual(
    result.tracks.map((t) => t.album.imageUrl),
    [
      "https://p1.music.126.net/abc==/109951.jpg?param={size}y{size}",
      "https://p2.music.126.net/def==/109952.jpg?param={size}y{size}",
      "https://p.example/cover.jpg",
    ],
  );
});

// A sign-in the listener closed stops polling: the next one shows its own code.
test("an abandoned sign-in stops and the next one starts afresh", async () => {
  let confirm = false,
    keys = 0;
  const h = await harness(
    ({ path }) => {
      if (path.endsWith("/unikey")) return { unikey: `qr-${++keys}` };
      if (path.endsWith("/client/login")) {
        if (!confirm) return { code: 801 };
        return Response.json({ code: 803 }, { headers: { "set-cookie": "MUSIC_U=ok; Path=/" } });
      }
      if (path.endsWith("/account/get")) return { profile: { userId: 7, nickname: "Person" } };
    },
    { fastLogin: true },
  );
  const withSignal = (signal: AbortSignal) =>
    Object.defineProperty({}, "signal", { value: signal, enumerable: false });
  const first = new AbortController();
  const abandoned = h.plugin.signIn(withSignal(first.signal));
  while (!h.prompts.length) await new Promise((resolve) => setTimeout(resolve, 1));
  first.abort();
  await assert.rejects(abandoned, /Sign-in cancelled/);
  confirm = true;
  const account = await h.plugin.signIn(withSignal(new AbortController().signal));
  assert.equal(account.id, "7");
  assert.deepEqual(
    h.prompts.filter((p) => p.qr).map((p) => p.qr),
    ["https://music.163.com/login?codekey=qr-1", "https://music.163.com/login?codekey=qr-2"],
  );
});

// A sign-in that comes to nothing, offline or closed, leaves the session there was.
test("a sign-in that fails keeps the session before it", async () => {
  let answer: "offline" | "wait" | "expired" | "confirm" = "offline";
  const cookies: string[] = [];
  const h = await harness(
    ({ path, options }) => {
      if (path.endsWith("/unikey")) {
        cookies.push(options.headers.Cookie);
        if (answer === "offline") throw new Error("offline");
        return { unikey: "qr" };
      }
      if (path.endsWith("/client/login")) {
        if (answer !== "confirm") return { code: answer === "wait" ? 801 : 800 };
        return Response.json({ code: 803 }, { headers: { "set-cookie": "MUSIC_U=new; Path=/" } });
      }
      if (path.endsWith("/account/get")) return { profile: { userId: 8, nickname: "Other" } };
      if (path === "/api/logout") return {};
    },
    { signedIn: true, fastLogin: true },
  );
  const kept = () => present(h.state.get("cookies")).MUSIC_U;
  const account = h.state.get("account");
  await assert.rejects(h.plugin.signIn(), /offline/);
  assert.equal(kept(), "test-session");
  assert.deepEqual(h.state.get("account"), account);
  answer = "expired";
  await assert.rejects(h.plugin.signIn(), /expired/);
  assert.equal(kept(), "test-session");
  // The one it would replace is no part of asking for a new one.
  for (const cookie of cookies) assert.doesNotMatch(cookie, /MUSIC_U/);

  answer = "wait";
  const waiting = () => {
    const closing = new AbortController();
    const shown = h.prompts.length;
    const pending = h.plugin.signIn(
      Object.defineProperty({}, "signal", { value: closing.signal, enumerable: false }),
    );
    return { closing, pending, shown };
  };
  const closed = waiting();
  while (h.prompts.length === closed.shown) await new Promise((resolve) => setTimeout(resolve, 1));
  closed.closing.abort();
  assert.equal(kept(), "test-session");
  await assert.rejects(closed.pending, /Sign-in cancelled/);
  assert.equal(kept(), "test-session");

  // Signed out meanwhile, it stays so.
  const left = waiting();
  while (h.prompts.length === left.shown) await new Promise((resolve) => setTimeout(resolve, 1));
  await h.plugin.signOut();
  await assert.rejects(left.pending, /Sign-in cancelled/);
  assert.equal(h.state.has("cookies"), false);

  answer = "confirm";
  h.state.set("cookies", { MUSIC_U: "test-session" });
  assert.equal((await h.plugin.signIn()).id, "8");
  assert.equal(kept(), "new");
});

// An edit waiting behind another is dropped once its caller leaves.
test("a queued playlist edit whose caller left is not made", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const ops: string[] = [];
  const h = await harness(
    async ({ path, params }) => {
      if (path === "/api/v6/playlist/detail")
        return { playlist: { id: 9, trackCount: 0, trackIds: [] } };
      if (path === "/api/playlist/manipulate/tracks") {
        ops.push(String(params.op));
        if (ops.length === 1) await held;
        return { code: 200 };
      }
    },
    { signedIn: true },
  );
  const leaving = new AbortController();
  const arg = Object.defineProperty({ id: "9", trackIds: ["2"] }, "signal", {
    value: leaving.signal,
  });
  const first = h.plugin.addToPlaylist({ id: "9", trackIds: ["1"] });
  const second = h.plugin.addToPlaylist(arg);
  leaving.abort();
  release();
  await first;
  await assert.rejects(second, /Cancelled/);
  assert.deepEqual(ops, ["add"]);
});
