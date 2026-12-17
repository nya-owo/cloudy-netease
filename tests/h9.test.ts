// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./harness.ts";

test("details mark taken-down songs and songs whose access went unchecked", async () => {
  const h = await harness(() => ({
    code: 200,
    songs: [{ id: 1 }, { id: 2 }, { id: 3 }],
    privileges: [
      { id: 1, st: -200, pl: 0 },
      { id: 2, st: 0, pl: 320000 },
    ],
  }));
  const [gone, fine, unchecked] = await h.plugin.cloudy.library.details({ ids: ["1", "2", "3"] });
  assert.equal(gone.takenDown, true);
  assert.equal(gone.unavailable, true);
  assert.equal(gone.availabilityUnknown, undefined);
  assert.equal(fine.takenDown, undefined);
  assert.equal(fine.availabilityUnknown, undefined);
  assert.equal(unchecked.availabilityUnknown, true);
});

test("a stream without rights is noCopyright, apart from what membership withholds", async () => {
  const none = await harness(() => ({ data: [{ id: 1, url: "", code: 404 }] }));
  await assert.rejects(none.plugin.stream({ id: "1" }), { code: "noCopyright" });
  const vip = await harness(() => ({ data: [{ id: 1, url: "", code: -110 }] }));
  await assert.rejects(vip.plugin.stream({ id: "1" }), { code: "unavailable" });
});

test("NetEase's notice accounts are system users", async () => {
  const h = await harness(
    () => ({
      code: 200,
      msgs: [
        { fromUser: { userId: 9003, nickname: "云音乐小秘书" }, lastMsg: "{}", lastMsgTime: 1 },
        { fromUser: { userId: 1234567, nickname: "Friend" }, lastMsg: "{}", lastMsgTime: 2 },
      ],
    }),
    { signedIn: true },
  );
  const { items } = await h.plugin.cloudy.messages.conversations({});
  assert.deepEqual(
    items.map((c: { user: { id: string; system?: boolean } }) => [c.user.id, c.user.system]),
    [
      ["9003", true],
      ["1234567", undefined],
    ],
  );
});

test("refusals NetEase explains reach the listener as refused", async () => {
  const h = await harness(
    ({ path }) => {
      if (path === "/api/song/like") return { code: 502, msg: "喜欢的音乐已达上限" };
      if (path === "/api/resource/comments/add")
        return { code: 250, message: "评论内容包含敏感词，请修改后再发布，谢谢理解与配合。" };
      if (path === "/api/resource/comments/delete") return { code: -460, message: "网络繁忙" };
    },
    { signedIn: true },
  );
  await assert.rejects(h.plugin.like({ id: "5", on: true }), {
    code: "refused",
    message: "喜欢的音乐已达上限",
  });
  await assert.rejects(h.plugin.cloudy.threads.post({ thread: "R_SO_4_5", text: "hi" }), {
    code: "refused",
    message: "评论内容包含敏感词，请修改后再发布，谢谢理解与配合。",
  });
  // A refusal of the moment stays transient, for Cloudy to ask again.
  await assert.rejects(
    h.plugin.cloudy.threads.delete({ thread: "R_SO_4_5", id: "9" }),
    (e: { code: string; transient?: boolean }) => e.code === "" && e.transient === true,
  );
});
