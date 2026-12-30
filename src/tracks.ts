// SPDX-FileCopyrightText: 2026 Kaede Akino
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eapi } from "./api.js";
import { toTrack } from "./models.js";
import type { Privilege, ServiceSong } from "./service-types.js";
import { session } from "./session.js";
import type { ID, Track } from "./types.js";
import { id, tr } from "./utils.js";

export async function details(ids: ID[], partial = false) {
  const generation = session.epoch;
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += 400) batches.push(ids.slice(i, i + 400).map(id));
  const found: Track[][] = [];
  const load = async (i: number) => {
    const batch = batches[i];
    const result = await eapi<{ songs?: ServiceSong[]; privileges?: Privilege[] }>(
      "/api/v3/song/detail",
      { c: "[" + batch.map((n) => '{"id":' + n + "}").join(",") + "]" },
    ).catch((e) => {
      if (!partial || session.epoch !== generation) throw e;
      return null;
    });
    if (!result) return;
    if (generation !== session.epoch) throw new Error(tr("The account changed. Reload this page."));
    const privileges = new Map((result.privileges || []).map((p) => [String(p.id), p]));
    const tracks = new Map(
      (result.songs || []).map((t) => [String(t.id), toTrack(t, privileges.get(String(t.id)))]),
    );
    found[i] = batch.flatMap((n) => tracks.get(n) || []);
  };
  // Four batches at a time, in the order asked for. After a failure no more are begun.
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, batches.length) }, async () => {
      while (next < batches.length)
        await load(next++).catch((e) => {
          next = batches.length;
          throw e;
        });
    }),
  );
  return found.flat();
}

export async function hydrate(songs: ServiceSong[]) {
  if (!songs?.length) return [];
  // Keep unavailable entries visible, but prefer the eapi's account-aware privileges.
  const generation = session.epoch;
  const tracks = await details(
    songs.map((t) => t.id),
    true,
  ).catch((e) => {
    if (generation !== session.epoch) throw e;
    return [];
  });
  const byID = new Map(tracks.map((t) => [t.id, t]));
  return songs.map((t) => toTrack(t, byID.get(String(t.id))?.extra?.privilege));
}
