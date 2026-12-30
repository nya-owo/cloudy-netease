// SPDX-FileCopyrightText: 2026 Kaede Akino
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { harness, song, songDetails } from "./harness.ts";

// Every kind of ID reaches the host as text, and nothing else of the response changes.
test("long IDs survive however the response is written", async () => {
  const picture = "109951163626285326";
  const tricky = [
    "plain",
    `a,${picture},b`,
    `[${picture}]`,
    `{\\"id\\":${picture}}`,
    `quote \\" id: ${picture}`,
    "slash \\\\",
  ];
  for (const name of tricky) {
    const h = await harness(({ path }) => {
      if (path === "/api/v6/playlist/detail")
        return new Response(
          `{"code":200,"playlist":{"id":3,"name":"${name}","trackCount":2,"creator":{"userId":8},` +
            `"trackIds":[{"id": 5},{"id":9007199254740993}],"tracks":[]}}`,
        );
      if (path === "/api/v3/song/detail")
        return new Response(
          `{"code":200,"songs":[{"id":9007199254740993,"name":"B","dt":1000,"ar":[{"id":12,"name":"X"}],` +
            `"al":{"id":-1,"name":"A","pic":${picture}}},{"id":5,"name":"${name}","dt":1e3,"ar":[],"al":{"id":6}}],` +
            `"privileges":[]}`,
        );
    });
    const list = await h.plugin.playlist({ id: "3" });
    const text = JSON.parse(`"${name}"`) as string;
    assert.equal(list.name, text);
    assert.deepEqual(
      list.tracks.map((t) => [t.id, t.name, t.duration]),
      [
        ["5", text, 1000],
        ["9007199254740993", "B", 1000],
      ],
    );
    assert.equal(list.tracks[1].artists[0].id, "12");
  }
});

// A long playlist asks for its songs four batches at a time and keeps their order.
test("song details load in parallel, in order", async () => {
  const ids = Array.from({ length: 3000 }, (_, i) => i + 1);
  let running = 0,
    most = 0,
    asked = 0;
  const h = await harness(async ({ path, params }) => {
    if (path === "/api/v6/playlist/detail")
      return { playlist: { id: 3, trackIds: ids.map((id) => ({ id })), tracks: [song(1)] } };
    if (path !== "/api/v3/song/detail") return;
    most = Math.max(most, ++running);
    // The first batches answer last; the third fails, and only its songs are missing.
    const n = ++asked;
    await new Promise((done) => setTimeout(done, 60 - n * 7));
    running--;
    if (n === 3) throw new Error("offline");
    return songDetails(params);
  });
  const { tracks } = await h.plugin.playlist({ id: "3" });
  assert.equal(asked, 8);
  assert.equal(most, 4);
  assert.deepEqual(
    tracks.map((t) => Number(t.id)),
    ids.filter((id) => id <= 800 || id > 1200),
  );
});
