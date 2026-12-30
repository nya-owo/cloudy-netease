// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import test from "node:test";
import { harness, song, songDetails } from "./harness.ts";

interface Tagged {
  name: string;
  genres?: string[];
  moods?: string[];
  language?: string;
}

// tagged serves songs by their tags, the same ones in every tag's list.
function tagged(songs: Record<number, Tagged>) {
  const names = (of: string[] = []) => of.map((title) => ({ uiElement: { mainTitle: { title } } }));
  return harness(({ path, params }) => {
    if (path === "/api/style-tag/home/song")
      return {
        data: { songs: Object.entries(songs).map(([id, t]) => ({ ...song(+id), name: t.name })) },
      };
    if (path === "/api/v3/song/detail") return songDetails(params);
    if (path === "/api/song/play/about/block/page") {
      const t = songs[Number(params.songId)];
      return {
        data: {
          blocks: [
            {
              code: "SONG_PLAY_ABOUT_SONG_BASIC",
              creatives: [
                { creativeType: "songTag", uiElement: {}, resources: names(t.genres) },
                { creativeType: "songBizTag", uiElement: {}, resources: names(t.moods) },
                {
                  creativeType: "language",
                  uiElement: { textLinks: [{ text: t.language || "国语" }] },
                },
              ],
            },
          ],
        },
      };
    }
  });
}

const ids = (tracks: { id: string }[]) => tracks.map((t) => t.id).sort();

// A list of sad songs held DJ remixes of them, and songs as much for a night club.
test("a mood keeps the songs whose other tags agree", async () => {
  const h = await tagged({
    1: { name: "Sad", moods: ["悲伤", "孤独"] },
    2: { name: "一首歌 (DJ版)", moods: ["悲伤", "孤独"] },
    3: { name: "Remixed, by its genre", genres: ["慢摇DJ"], moods: ["悲伤", "孤独"] },
    4: { name: "Club", moods: ["悲伤", "孤独", "夜店"] },
    5: { name: "Hardly sad", moods: ["悲伤"] },
  });
  assert.deepEqual(ids(await h.plugin.cloudy.radio.style({ style: "sad" })), ["1"]);
});

// 国语、英语 is a Chinese song, though it has English in it.
test("a style with a language goes by the language sung", async () => {
  const h = await tagged({
    1: { name: "A", genres: ["摇滚"], language: "国语、英语" },
    2: { name: "B", genres: ["摇滚"], language: "英语" },
    3: { name: "C", genres: ["民谣"], language: "英语" },
  });
  assert.deepEqual(ids(await h.plugin.cloudy.radio.style({ style: "rock", language: "western" })), [
    "2",
  ]);
});

// The host falls back to playlists on `unsupported`, and only then.
test("a style without a tag is unsupported, one that fails says why", async () => {
  const h = await tagged({ 1: { name: "A" } });
  await assert.rejects(h.plugin.cloudy.radio.style({ style: "shower" }), { code: "unsupported" });
  await assert.rejects(h.plugin.cloudy.radio.style({}), { code: "unsupported" });
  const down = await harness(() => ({ code: 500, message: "busy" }));
  await assert.rejects(down.plugin.cloudy.radio.style({ style: "rock" }), /busy/);
});
