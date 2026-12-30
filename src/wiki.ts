// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { web, eapi } from "./api.js";
import { id } from "./utils.js";
import type { ByID } from "./types.js";
type UI = {
  mainTitle?: { title: string };
  subTitles?: { title: string }[];
  textLinks?: { text: string }[];
  descriptions?: { description: string }[];
  buttons?: { text: string }[];
  images?: { imageUrl: string }[];
};
type Resource = {
  uiElement: UI;
  resourceId: string;
  resourceType: string;
  resourceExt?: {
    musicFirstListenDto?: { date: string; season: string; period: string };
    musicTotalPlayDto?: { playCount: number; text: string };
  };
};
type Creative = { creativeType: string; uiElement: UI; resources?: Resource[] };
type Page = { data: { blocks: { code: string; creatives: Creative[] }[] } };
type Element = {
  title: string;
  subTitle: string;
  content: string;
  wikiSubMetaVos?: { text: string; id: string }[];
};
type Detail = {
  albumId: string;
  albumName: string;
  coverImage: string;
  blocks?: { blockCode: string; blockInfo?: { desc: string; wikiSubElementVos: Element[] } }[];
  artists?: {
    artistId: string;
    artistName: string;
    artistCoverUrl: string;
    briefDesc: string;
    artistIdentifyDto?: { roleNames: string[] };
  }[];
  moreVersionSongs?: { id: string; name: string; artistNames: string[] }[];
  simPlaylist?: { playlistId: string; name: string; coverImgUrl: string }[];
  simSongs?: { id: string; name: string; artists: { name: string }[] }[];
};
type Info = { data: { blocks: { bizCode: string; rnData: Detail }[] } };
type Line = { title: string; detail?: string };
type Song = { id: string; name: string; artist?: string; imageUrl?: string };
type Fact = { label: string; values: string[] };
const title = (u?: UI) => u?.mainTitle?.title?.trim() || "";
const sub = (u?: UI) =>
  u?.subTitles
    ?.map((t) => t.title.trim())
    .filter(Boolean)
    .join(" ");
const desc = (u?: UI) =>
  u?.descriptions
    ?.map((t) => t.description.trim())
    .filter(Boolean)
    .join("\n");
const page = (songId: string) => eapi<Page>("/api/song/play/about/block/page", { songId });
function features(facts: Fact[]) {
  const f = Object.fromEntries(facts.map((t) => [t.label, t.values])),
    n = Number(f.BPM?.[0]);
  return {
    genres: f["曲风"],
    moods: f["推荐标签"],
    languages: f["语种"],
    instrumental: f["语种"]?.[0] === "纯音乐",
    bpm: n >= 40 && n <= 240 ? n : undefined,
  };
}
function memory(r: Resource) {
  const f = r.resourceExt?.musicFirstListenDto,
    p = r.resourceExt?.musicTotalPlayDto;
  if (f?.date?.trim())
    return (
      f.date.trim() + (f.season || f.period ? " · " + (f.season || "") + (f.period || "") : "")
    );
  if (p && p.playCount > 0)
    return p.playCount + " 次" + (p.text?.trim() ? " · " + p.text.trim() : "");
  return sub(r.uiElement) || desc(r.uiElement);
}
async function wiki({ id: key }: ByID) {
  const [a, b] = await Promise.allSettled([
    page(id(key)),
    eapi<Info>("/api/link/page/parent/relation/construct/info", {
      extJson: '{"states":{"playingResource":{"current":' + id(key) + ',"scene":"songWiki"}}}',
      positionCode: "songWikiMainPosition",
    }),
  ]);
  if (a.status === "rejected" && b.status === "rejected") throw a.reason;
  const facts: Fact[] = [],
    awards: Line[] = [],
    shows: string[] = [],
    albumAwards: Line[] = [],
    moments: Line[] = [],
    similar: Song[] = [],
    playlists: Song[] = [],
    versions: Song[] = [],
    artists: (Song & { roles?: string[]; brief?: string })[] = [];
  const credits: { role: string; people: Song[] }[] = [];
  let album: Song | undefined,
    intro = "",
    sheets = 0,
    review: { by: string; text: string } | undefined;
  if (a.status === "fulfilled")
    for (const block of a.value.data?.blocks || [])
      for (const c of block.creatives || []) {
        const u = c.uiElement,
          label = title(u),
          rs = c.resources || [],
          names = rs.map((r) => title(r.uiElement)).filter(Boolean);
        switch (block.code) {
          case "SONG_PLAY_ABOUT_SONG_BASIC": {
            switch (c.creativeType) {
              case "songAward":
                for (const r of rs)
                  if (title(r.uiElement))
                    awards.push({ title: title(r.uiElement), detail: sub(r.uiElement) });
                break;
              case "entertainment":
                shows.push(...names);
                break;
              case "sheet":
                sheets = Math.max(
                  rs.length,
                  ...(u?.buttons || []).map((t) => Number(t.text.replace(/[个首份张]+$/, "")) || 0),
                );
                break;
              case "songComment":
                for (const r of rs) {
                  const text = desc(r.uiElement);
                  if (text) {
                    review = {
                      by: title(r.uiElement)
                        .replace(/^乐评来自/, "")
                        .trim(),
                      text,
                    };
                    break;
                  }
                }
                break;
              default: {
                const values = [
                  ...(u?.textLinks || []).map((t) => t.text.trim()).filter(Boolean),
                  ...names,
                ];
                if (label && values.length) facts.push({ label, values });
              }
            }
            break;
          }
          case "SONG_PLAY_ABOUT_MUSIC_MEMORY":
            if (label && !rs.length) moments.push({ title: label, detail: sub(u) });
            for (const r of rs) {
              const detail = memory(r);
              if (title(r.uiElement) && detail) moments.push({ title: title(r.uiElement), detail });
            }
            break;
          case "SONG_PLAY_ABOUT_SIMILAR_SONG":
          case "SONG_PLAY_ABOUT_RELATED_PLAYLIST":
            for (const r of rs) {
              const song = block.code.endsWith("_SONG");
              if (
                r.resourceType !== (song ? "SONG" : "PLAYLIST") ||
                !/^\d+$/.test(r.resourceId) ||
                r.resourceId === "0"
              )
                continue;
              (song ? similar : playlists).push({
                id: r.resourceId,
                name: title(r.uiElement),
                artist: song ? sub(r.uiElement) : undefined,
                imageUrl: r.uiElement?.images?.[0]?.imageUrl,
              });
            }
        }
      }
  if (b.status === "fulfilled")
    for (const { bizCode, rnData: d } of b.value.data?.blocks || []) {
      if (!d) continue;
      switch (bizCode) {
        case "songDetailNewSongWiki": {
          if (d.albumId && d.albumId !== "0" && d.albumName)
            album = { id: d.albumId, name: d.albumName, imageUrl: d.coverImage };
          const rich: Fact[] = [],
            prizes: Line[] = [],
            tv: string[] = [];
          for (const { blockCode, blockInfo: i } of d.blocks || []) {
            if (!i) continue;
            if (blockCode === "wikiSubBlockSongInfoVo") intro = i.desc?.trim();
            for (const e of i.wikiSubElementVos || []) {
              const label = e.title?.trim(),
                detail = e.subTitle?.trim();
              if (!label) continue;
              const people = (e.wikiSubMetaVos || [])
                .filter((m) => m.text?.trim())
                .map((m) => ({ name: m.text.trim(), id: m.id === "0" ? "" : m.id }));
              switch (blockCode) {
                case "wikiSubBlockSongInfoVo": {
                  if (!people.length) break;
                  let credit = credits.find((c) => c.role === label);
                  if (!credit) {
                    credit = { role: label, people: [] };
                    credits.push(credit);
                  }
                  for (const p of people)
                    if (!credit.people.some((q) => q.name === p.name && q.id === p.id))
                      credit.people.push(p);
                  break;
                }
                case "wikiSubBlockBaseInfoVo": {
                  const values = people.map((p) => p.name);
                  if (!values.length && e.content?.trim()) values.push(e.content.trim());
                  if (values.length) rich.push({ label, values });
                  break;
                }
                case "wikiSubBlockAwardRecordVo":
                  prizes.push({ title: label, detail });
                  break;
                case "wikiSubBlockAlbumAwardRecordVo":
                  albumAwards.push({ title: label, detail });
                  break;
                case "wikiSubBlockEntertainmentVo":
                  tv.push(label);
              }
            }
          }
          if (rich.length) facts.splice(0, facts.length, ...rich);
          if (prizes.length) awards.splice(0, awards.length, ...prizes);
          if (tv.length) shows.splice(0, shows.length, ...tv);
          break;
        }
        case "songWikiArtistInfo":
          for (const ar of d.artists || [])
            if (ar.artistName)
              artists.push({
                id: ar.artistId,
                name: ar.artistName,
                imageUrl: ar.artistCoverUrl,
                brief: ar.briefDesc?.trim(),
                roles: ar.artistIdentifyDto?.roleNames,
              });
          break;
        case "songWikiMoreVersions":
          for (const s of d.moreVersionSongs || [])
            if (s.id && s.id !== "0" && s.name)
              versions.push({ id: s.id, name: s.name, artist: s.artistNames?.join("/") });
          break;
        case "songWikiSimPlaylist":
          if (!playlists.length)
            for (const p of d.simPlaylist || [])
              if (p.playlistId && p.playlistId !== "0" && p.name)
                playlists.push({ id: p.playlistId, name: p.name, imageUrl: p.coverImgUrl });
          break;
        case "songWikiSimSongs":
          if (!similar.length)
            for (const s of d.simSongs || [])
              if (s.id && s.id !== "0" && s.name) {
                const names = (s.artists || []).map((a) => a.name);
                if (names.length > 3) names.splice(3, names.length, "等");
                similar.push({ id: s.id, name: s.name, artist: names.join("/") });
              }
      }
    }
  return {
    album,
    intro,
    credits,
    albumAwards,
    artists,
    versions,
    facts,
    awards,
    shows,
    sheets,
    review,
    memory: moments,
    similar,
    playlists,
    features: features(facts),
  };
}
export interface SongTags {
  genres: string[];
  moods: string[];
  languages: string[];
}
// songTags are the tags NetEase gives a song, on the page about it.
export async function songTags(id: string): Promise<SongTags> {
  const genres: string[] = [],
    moods: string[] = [],
    languages: string[] = [];
  for (const b of (await page(id)).data?.blocks || [])
    if (b.code === "SONG_PLAY_ABOUT_SONG_BASIC")
      for (const c of b.creatives || []) {
        const names = (c.resources || []).map((r) => title(r.uiElement)).filter(Boolean);
        if (c.creativeType === "songTag") genres.push(...names);
        if (c.creativeType === "songBizTag") moods.push(...names);
        if (c.creativeType === "language")
          languages.push(...(c.uiElement?.textLinks || []).map((t) => t.text.trim()));
      }
  return { genres, moods, languages };
}
export const songInfo = {
  wiki,
  async tags({ id }: ByID) {
    const { genres, moods } = await songTags(id);
    return { genres, moods };
  },
  async choruses({ ids }: { ids: string[] }) {
    const r = await web<{ chorus: { id: string; startTime: number; endTime: number }[] }>(
      "/api/song/chorus",
      { ids: "[" + ids.map(id).join() + "]" },
      "POST",
    );
    return Object.fromEntries(
      (r.chorus || [])
        .filter((x) => x.startTime >= 0 && x.endTime > x.startTime)
        .map((x) => [x.id, { start: x.startTime, end: x.endTime }]),
    );
  },
  async redCount({ id }: ByID) {
    const { data: d } = await web<{ data: { count: number; countDesc: string } }>(
      "/api/song/red/count",
      { songId: id },
    );
    return { count: d.count, description: d.countDesc };
  },
  async artistIntro({ id }: ByID) {
    const r = await eapi<{ briefDesc: string; introduction: { ti: string; txt: string }[] }>(
      "/api/artist/introduction",
      { id },
    );
    return {
      brief: r.briefDesc?.trim(),
      sections: (r.introduction || [])
        .filter((s) => s.txt?.trim())
        .map((s) => ({ title: s.ti?.trim() || "", text: s.txt.trim() })),
    };
  },
};
