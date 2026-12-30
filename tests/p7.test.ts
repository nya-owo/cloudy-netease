// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { harness, present } from "./harness.ts";
import type { Host } from "../src/types.js";

// Promise.withResolvers, which the tools' TypeScript target lacks.
function resolvers<T>() {
  let resolve!: (value: T) => void, reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)));
  return { promise, resolve, reject };
}

const big = "9007199254740993";
const digest = "5d41402abc4b2a76b9719d911017c592";
const bucket = "jd-musicrep-privatecloud-audio-public";
const fileInfo = { name: " A . B.FLAC", size: 5, md5: digest };
const sticker = {
  id: big,
  group: "15",
  url: "https://p1.music.126.net/sticker.gif",
  alternateUrl: "",
  name: "Hi",
  width: 20,
  height: 30,
  format: "gif",
};
const fingerprint = { fingerprint: "fixture+/", duration: 17 };
const room = { room: "test-room" };
const file = { file: "opaque-handle", meta: { artist: "Artist" } };

test("message history preserves embedded int64 IDs and only claims usable coverage", async () => {
  const response = JSON.stringify({
    code: 200,
    more: false,
    msgs: [
      {
        id: 6,
        time: 30,
        msg: '{"msg":"share","song":{"id":9007199254740993,"name":"Song","ar":[{"name":"Artist"}],"al":{"picUrl":"http://p1.music.126.net/song.jpg?ignored=1"}}}',
      },
      {
        time: 30,
        msg: JSON.stringify({ msgType: 1 }),
        msgBody: JSON.stringify(sticker),
        body: JSON.stringify({ emojiId: big, emojiGroupId: 15, url: sticker.url }),
      },
    ],
  });
  const h = await harness(
    ({ wire }) => {
      assert.match(present(wire), /"userId":9007199254740993/);
      return new Response(response);
    },
    { signedIn: true },
  );
  const { messages } = h.plugin.cloudy;
  const first = await messages.history({ user: big });
  assert.equal(first.authoritative, true);
  assert.equal(first.exhausted, true);
  assert.equal(first.items[0].media?.id, big);
  assert.equal(first.items[0].media?.coverUrl, "https://p1.music.126.net/song.jpg");
  assert.equal(first.items[1].sticker?.id, big);
  assert.equal(first.items[1].id, "");
  assert.ok(first.items.every((item) => !("echoText" in item)));
  const second = await messages.history({ user: big, before: 30 });
  assert.equal(second.items[1].key, first.items[1].key);
  assert.equal(second.exhausted, false);
  assert.equal(second.authoritative, false);
  assert.equal(second.more, false);

  const uncertain = await harness(() => ({ msgs: [] }), { signedIn: true });
  assert.deepEqual(await uncertain.plugin.cloudy.messages.history({ user: big }), {
    items: [],
    more: false,
    before: 0,
    authoritative: false,
    exhausted: false,
  });
});

test("sticker sending uses JSONP data and the Go client's double-string envelope", async () => {
  const h = await harness(
    ({ path, url, params, options }) => {
      if (path === "/v3/b") {
        assert.equal(url.hostname, "ac.dun.163yun.com");
        assert.equal(params.pn, "YD00000558929251");
        assert.equal(options.credentials, "omit");
        assert.equal(options.redirect, "error");
        return new Response('null([200,"","check-fixture"]);', {
          headers: { "Set-Cookie": "MUSIC_U=bad" },
        });
      }
      assert.equal(path, "/api/communication/send/msg");
      assert.equal(params.checkToken, "check-fixture");
      const sent = JSON.parse(String(params.sendMsgBody));
      assert.equal(sent.channelId, big);
      assert.equal(sent.receiverUserIds, big);
      assert.equal(sent.msgBody.sender.user.userId, 7);
      assert.match(sent.msgBody.unikey, /^[\da-f-]{36}$/);
      assert.deepEqual(JSON.parse(sent.msgBody.body), {
        url: sticker.url,
        name: "Hi",
        emojiId: big,
        emojiGroupId: "15",
        width: 20,
        height: 30,
        format: "gif",
      });
      return new Response(
        '{"code":200,"data":{"success":true,"msgBody":{"msgId":9007199254740993,"status":1}}}',
      );
    },
    { signedIn: true },
  );
  assert.equal(
    await h.plugin.cloudy.messages.send({ user: big, message: { kind: "sticker", sticker } }),
    null,
  );
  assert.equal(h.state.get("cookies")?.MUSIC_U, "test-session");
});

test("messages maps request refusal and rate limit without echoing server text", async () => {
  const h = await harness(
    ({ path }) =>
      path.endsWith("/send")
        ? { code: 250, message: "private message fixture" }
        : new Response("private response", { status: 429 }),
    { signedIn: true },
  );
  await assert.rejects(
    h.plugin.cloudy.messages.send({
      user: big,
      message: { kind: "text", text: "private message fixture" },
    }),
    { code: "sendRejected", message: "NetEase request failed (250)" },
  );
  await assert.rejects(h.plugin.cloudy.messages.conversations({}), { code: "rateLimited" });
  await assert.rejects(h.plugin.cloudy.messages.send({ user: big, message: { kind: "song" } }), {
    code: "unsupported",
  });
  assert.equal(h.calls.length, 2);
});

test("together maps ended and multiplayer rooms and checks business success", async () => {
  for (const code of [301, 488, 200]) {
    const h = await harness(() => ({ code, data: { success: false } }), { signedIn: true });
    await assert.rejects(h.plugin.cloudy.together.sync(room), {
      code: code === 301 ? "roomSignIn" : code === 488 ? "roomEnded" : "",
    });
    await assert.rejects(
      h.plugin.cloudy.together.parse({
        text: "https://st.music.163.com/listen-together/multishare/?roomId=r&inviterId=7",
      }),
      { code: "multiRoom" },
    );
    await assert.rejects(h.plugin.cloudy.together.parse({ text: "https://unknown.example/r" }), {
      code: "unavailable",
    });
    assert.equal(h.calls.length, 1);
  }
});

test("accept tolerates missing room IDs and status omits an unidentified room", async () => {
  const h = await harness(() => ({ data: { inRoom: true, status: "PLAYING" } }), {
    signedIn: true,
  });
  const t = h.plugin.cloudy.together;
  assert.equal((await t.accept({ ...room, inviter: "7" })).id, "");
  assert.deepEqual(await t.status({}), { status: "PLAYING" });
  await assert.rejects(t.create({}), { code: "unavailable" });
});

test("replace sends empty arrays for null Go slices", async () => {
  const h = await harness(
    ({ params }) => {
      const list = JSON.parse(String(params.playlistParam));
      assert.deepEqual(list.displayList, []);
      assert.deepEqual(list.randomList, []);
      assert.deepEqual(list.version, []);
      return { data: { success: true } };
    },
    { signedIn: true },
  );
  await h.plugin.cloudy.together.replace({
    ...room,
    list: { mode: "RANDOM", display: null, random: null, versions: null },
  });
  assert.equal(h.calls.length, 1);
});

test("sync preserves unfamiliar playback commands", async () => {
  const h = await harness(
    () => ({
      data: { playCommand: { userId: 7, targetSongId: 9, serverSeq: 1, commandType: "RESUME" } },
    }),
    { signedIn: true },
  );
  const { command } = await h.plugin.cloudy.together.sync(room);
  assert.equal(command?.type, "RESUME");
  assert.equal(command?.song, "9");
});

test("recognition omits absent starts, credentials and cookies and rejects PCM-only calls", async () => {
  const h = await harness(
    ({ url, options, params }) => {
      assert.equal(url.hostname, "interface.music.163.com");
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Cookie, undefined);
      assert.match(String(params.sessionId), /^[\da-f-]{36}$/);
      return { data: { result: [{ song: { id: 8 } }, { song: { id: 9 }, startTime: 0 }] } };
    },
    { signedIn: true },
  );
  const found = await h.plugin.cloudy.recognize.match(fingerprint);
  assert.equal(Object.hasOwn(found[0], "start"), false);
  assert.equal(found[1].start, 0);
  await assert.rejects(h.plugin.cloudy.recognize.match({} as typeof fingerprint), {
    code: "unavailable",
  });
  assert.equal(h.calls.length, 1);
  const refused = await harness(() => ({ code: 429, message: "secret fingerprint" }));
  await assert.rejects(refused.plugin.cloudy.recognize.match(fingerprint), { code: "rateLimited" });
});

test("cloud uploads through the opaque host handle, retries info and publishes once", async () => {
  // A file NetEase does not have yet is checked in under a token, not a song's ID.
  for (const [needUpload, checked, songid] of [
    [true, '"75952B5B0BE1689B7CFE0123456789AB"', "75952B5B0BE1689B7CFE0123456789AB"],
    [true, "0", "0"],
    [false, "0", "0"],
    [false, big, big],
  ] as const) {
    let posts = 0,
      infos = 0,
      publications = 0;
    const upload: NonNullable<Host["upload"]> = {
      async info(handle) {
        assert.equal(handle, file.file);
        return fileInfo;
      },
      async post(handle, { url, headers }) {
        posts++;
        assert.equal(handle, file.file);
        assert.equal(
          url,
          `https://nosup-hz1.127.net/${bucket}/folder%2Fspace%20here/song?offset=0&complete=true&version=1.0`,
        );
        assert.deepEqual(headers, {
          "x-nos-token": "temporary",
          "Content-MD5": digest,
          "Content-Type": "audio/mpeg",
        });
        return { status: 200 };
      },
    };
    const h = await harness(
      ({ path, params, url, options, wire }) => {
        switch (path) {
          case "/api/cloud/upload/check":
            assert.equal(params.length, 5);
            assert.equal(params.ext, "");
            assert.equal(params.version, 1);
            assert.equal(params.md5, digest);
            return new Response(
              `{"code":200,"songId":${checked},"needUpload":${String(needUpload)}}`,
            );
          case "/api/nos/token/alloc":
            assert.equal(params.filename, "A_B");
            assert.equal(params.ext, "flac");
            assert.equal(params.bucket, bucket);
            assert.equal(params.nos_product, 3);
            return new Response(
              '{"code":200,"result":{"resourceId":9007199254740993,"token":"temporary","objectKey":"folder/space here/song"}}',
            );
          case "/lbs":
            assert.equal(url.hostname, "wanproxy.127.net");
            assert.equal(options.credentials, "omit");
            assert.deepEqual(params, { version: "1.0", bucketname: bucket });
            return {
              upload: [
                "http://nosup-hz1.127.net",
                "https://unlisted.example",
                "https://nosup-hz1.127.net",
              ],
            };
          case "/api/upload/cloud/info/v2":
            assert.match(present(wire), /"resourceId":9007199254740993/);
            assert.equal(params.songid, songid);
            assert.equal(params.filename, fileInfo.name);
            assert.equal(params.song, "A_B");
            assert.equal(params.artist, "Artist");
            assert.equal(params.album, "未知专辑");
            return ++infos === 1 ? { code: 409 } : { songId: big };
          case "/api/cloud/pub/v2":
            publications++;
            assert.equal(params.songid, big);
            return { code: 201 };
        }
      },
      { signedIn: true, upload, fastUploadRetry: true },
    );
    assert.equal(await h.plugin.cloudy.cloud.upload(file), big);
    assert.equal(posts, Number(needUpload));
    assert.equal(infos, 2);
    assert.equal(publications, 1);
  }
});

test("cloud refuses a check without a usable song before any transfer", async () => {
  for (const songId of [undefined, null, "", "a/b"]) {
    const h = await harness(() => ({ songId, needUpload: true }), {
      signedIn: true,
      upload: { info: async () => fileInfo, post: async () => assert.fail("unexpected post") },
    });
    await assert.rejects(h.plugin.cloudy.cloud.upload(file), /Invalid NetEase upload check/);
    assert.equal(h.calls.length, 1);
  }
});

test("cloud rejects exhausted quota and an unapproved NOS destination", async () => {
  const upload = {
    info: async () => fileInfo,
    post: async () => {
      assert.fail("unexpected post");
    },
  };
  for (const reply of [{ code: 507 }, { code: 400, msg: "空间不足" }]) {
    const h = await harness(() => reply, { signedIn: true, upload });
    await assert.rejects(h.plugin.cloudy.cloud.upload(file), { code: "cloudFull" });
    assert.equal(h.calls.length, 1);
  }
  const h = await harness(
    ({ path }) => {
      switch (path) {
        case "/api/cloud/upload/check":
          return { songId: "0", needUpload: true };
        case "/api/nos/token/alloc":
          return { result: { resourceId: 4, objectKey: "key", token: "fixture" } };
        case "/lbs":
          return {
            upload: ["http://nosup-hz1.127.net", "https://nosup-hz1.127.net@unlisted.example"],
          };
      }
    },
    { signedIn: true, upload },
  );
  await assert.rejects(h.plugin.cloudy.cloud.upload(file), { code: "unsupported" });
});

const calls = {
  messages: (p: Awaited<ReturnType<typeof harness>>["plugin"], signal: AbortSignal) =>
    p.cloudy.messages.send(
      Object.assign({ user: big, message: { kind: "sticker", sticker } }, { signal }),
    ),
  together: (p: Awaited<ReturnType<typeof harness>>["plugin"], signal: AbortSignal) =>
    p.cloudy.together.sync(Object.assign({}, room, { signal })),
  recognize: (p: Awaited<ReturnType<typeof harness>>["plugin"], signal: AbortSignal) =>
    p.cloudy.recognize.match(Object.assign({}, fingerprint, { signal })),
  cloud: (p: Awaited<ReturnType<typeof harness>>["plugin"], signal: AbortSignal) =>
    p.cloudy.cloud.upload(Object.assign({}, file, { signal })),
};

for (const [group, invoke] of Object.entries(calls)) {
  for (const mode of ["cancel", "account change"] as const) {
    test(`${group} stops after ${mode} during its first request`, async () => {
      const entered = resolvers<AbortSignal>();
      const late = resolvers<Response>();
      const h = await harness(
        ({ path, options }) => {
          if (path === "/api/logout") return {};
          const signal = present(options.signal);
          entered.resolve(signal);
          // Model a response already in flight when the transport is aborted.
          return late.promise;
        },
        {
          signedIn: true,
          upload: { info: async () => fileInfo, post: async () => assert.fail("unexpected post") },
        },
      );
      const controller = new AbortController();
      const pending = invoke(h.plugin, controller.signal);
      const rejected = assert.rejects(pending, {
        code: mode === "cancel" ? "cancelled" : "signIn",
      });
      const signal = await entered.promise;
      if (mode === "cancel") controller.abort();
      else {
        await h.plugin.signOut();
        h.state.set("account", { id: "19", name: "Other" });
        h.state.set("cookies", { MUSIC_U: "other-account" });
      }
      assert.equal(signal.aborted, true);
      late.resolve(
        new Response('{"code":200,"songId":"0","data":{}}', {
          headers: { "Set-Cookie": "MUSIC_U=stale" },
        }),
      );
      await rejected;
      assert.equal(h.calls.filter((c) => c.path !== "/api/logout").length, 1);
      assert.equal(
        h.state.get("cookies")?.MUSIC_U,
        mode === "cancel" ? "test-session" : "other-account",
      );
    });
  }
}

test("cloud cancellation while the host is streaming prevents info and publication", async () => {
  const entered = resolvers<void>();
  const transfer = resolvers<{ status: number }>();
  const h = await harness(
    ({ path }) => {
      switch (path) {
        case "/api/cloud/upload/check":
          return { songId: "0", needUpload: true };
        case "/api/nos/token/alloc":
          return { result: { resourceId: 4, objectKey: "key", token: "fixture" } };
        case "/lbs":
          return { upload: ["https://nosup-hz1.127.net"] };
      }
    },
    {
      signedIn: true,
      upload: {
        info: async () => fileInfo,
        post: () => {
          entered.resolve();
          return transfer.promise;
        },
      },
    },
  );
  const abort = new AbortController();
  const pending = h.plugin.cloudy.cloud.upload(Object.assign({}, file, { signal: abort.signal }));
  const rejected = assert.rejects(pending, { code: "cancelled" });
  await entered.promise;
  abort.abort();
  transfer.resolve({ status: 200 });
  await rejected;
  assert.equal(h.calls.length, 3);
});

test("only plain history echoes the original send body", async () => {
  const msgs = [{ type: 6, msg: "  hello " }, { type: 99, msg: "hello" }, { title: "hello" }];
  const h = await harness(() => ({ msgs: msgs.map((msg) => ({ msg, time: 10 })) }), {
    signedIn: true,
  });
  const page = await h.plugin.cloudy.messages.history({ user: big });
  assert.deepEqual(
    page.items.map((m) => m.echoText),
    ["  hello ", undefined, undefined],
  );
});

test("emoji groups are explicit on classic markers", async () => {
  const h = await harness(() => assert.fail("emoji lookup should be local"));
  const items = await h.plugin.cloudy.messages.emoji();
  assert.ok(items.some((item) => item.marker === "[大笑]" && "classic" in item));
  assert.ok(items.some((item) => item.marker === "[多多大笑]" && !("classic" in item)));
});

test("short invitations follow only approved anonymous hops", async () => {
  const text = "https://163cn.tv/a";
  const link = "https://st.music.163.com/listen-together/share/?roomId=r&inviterId=7";
  for (const target of [link, text, "http://163cn.tv/b", "https://evil.example/x"]) {
    const h = await harness(({ options }) => {
      assert.equal(options.redirect, "manual");
      assert.equal(options.credentials, "omit");
      return new Response(null, { status: 302, headers: { location: target } });
    });
    const result = h.plugin.cloudy.together.parse({ text });
    if (target === link) assert.deepEqual(await result, { room: "r", inviter: "7" });
    else await assert.rejects(result, { code: "unavailable" });
    assert.equal(h.calls.length, target === text ? 3 : 1);
  }
});

test("a lost publish response triggers one cloud read and no second publish", async () => {
  for (const found of [true, false]) {
    const h = await harness(
      ({ path }) => {
        switch (path) {
          case "/api/cloud/upload/check":
            return { songId: "0", needUpload: false };
          case "/api/nos/token/alloc":
            return { result: { resourceId: big } };
          case "/api/upload/cloud/info/v2":
            return { songId: big };
          case "/api/cloud/pub/v2":
            throw Error("lost response");
          case "/api/v1/cloud/get":
            return { data: [{ songId: found ? big : "8" }] };
        }
      },
      {
        signedIn: true,
        upload: { info: async () => fileInfo, post: async () => assert.fail("unexpected post") },
      },
    );
    const result = h.plugin.cloudy.cloud.upload(file);
    if (found) assert.equal(await result, big);
    else await assert.rejects(result, { code: "publishPending" });
    assert.equal(h.calls.filter((c) => c.path === "/api/cloud/pub/v2").length, 1);
    assert.equal(h.calls.at(-1)?.path, "/api/v1/cloud/get");
  }
});
