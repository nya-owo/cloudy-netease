// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eapi } from "./api.js";
import { toTrack } from "./models.js";
import type { ServiceSong } from "./service-types.js";
import { hydrate } from "./tracks.js";
import type { Track } from "./types.js";
import { fail, tr } from "./utils.js";
import { songTags, type SongTags } from "./wiki.js";

// The songs of a style, by the tags NetEase itself gives songs. A tag lists about two
// thousand songs, best known first, and is loose: a song is 放松 and 夜店 at once. So the
// songs of a mood are looked up one by one, and kept when enough of their other tags agree.
interface Rule {
  // Tags whose lists hold the songs, for /api/style-tag/home/song. Moods aren't in the
  // directory of genres (/api/tag/list/get): their IDs are from the songs' own pages.
  from: number[];
  // A song has at least `need` of these moods (2 unless said), and none of `not`.
  moods?: string[];
  need?: number;
  not?: string[];
  // What one of its genres is, for a song found by its language, or always for a mood.
  genre?: RegExp;
  // Remixes belong.
  remixes?: boolean;
  // Pieces without a voice belong; elsewhere they are songs to sing along to.
  instrumental?: boolean;
}

const LOUD = ["狂欢", "夜店", "暴走", "极限运动"];
const SAD = ["悲伤", "苦情", "抑郁"];

const STYLES: Record<string, Rule> = {
  sad: {
    from: [215120, 197124, 195130],
    moods: [...SAD, "孤独", "思念"],
    not: [...LOUD, "活力", "欢快"],
  },
  relax: {
    from: [213123, 213122],
    moods: ["放松", "平静", "治愈", "冥想"],
    not: [...LOUD, "活力"],
  },
  happy: { from: [214121], moods: ["欢快", "活力", "甜蜜", "自信"], not: [...SAD, "夜店"] },
  lyrical: {
    from: [197123, 196123, 197124],
    moods: ["浪漫", "思念", "平静", "甜蜜", "苦情"],
    not: [...LOUD, "活力"],
  },
  healing: { from: [197131], moods: ["治愈", "平静", "放松"], not: LOUD },
  love: { from: [194121, 197123], moods: ["甜蜜", "浪漫", "思念"], not: LOUD },
  uplifting: { from: [288124], moods: ["热血励志", "自信", "活力"], not: [...SAD, "夜店"] },
  sport: {
    from: [225123, 223125, 224123],
    moods: ["有氧", "极限运动", "举铁", "暴走", "活力", "热血励志"],
    not: [...SAD, "平静", "助眠"],
  },
  sleep: {
    from: [198121, 200120],
    moods: ["助眠", "平静", "冥想", "放松"],
    not: [...LOUD, "活力", "欢快"],
    genre: /轻音乐|新世纪|古典|纯演奏|器|自然环境|氛围/,
    instrumental: true,
  },
  focus: {
    from: [1006, 1060683, 10126, 1298],
    moods: ["平静", "放松", "学习", "冥想"],
    not: [...LOUD, "活力"],
    genre: /轻音乐|新世纪|古典|纯演奏|低保真|器|氛围/,
    need: 1,
    instrumental: true,
  },
  travel: {
    from: [201123, 239123],
    moods: ["旅游", "通勤", "驾车", "活力", "放松", "欢快", "治愈"],
    not: [...SAD, "夜店"],
  },
  cafe: { from: [198125], moods: ["咖啡厅", "放松", "平静", "浪漫"], not: LOUD },
  dance: {
    from: [215122, 201121, 1033],
    moods: ["舞蹈", "舞会", "活力", "狂欢", "欢快"],
    not: [...SAD, "平静"],
    remixes: true,
  },
  screen: { from: [1126, 1031], genre: /电视剧原声|电影原声/ },
  rnb: { from: [1028], genre: /R&B/ },
  rap: { from: [1017], genre: /说唱|嘻哈/ },
  electronic: { from: [1015], genre: /电子/, remixes: true },
  rock: { from: [1008], genre: /摇滚/ },
  folk: { from: [1003], genre: /民谣/ },
  guofeng: { from: [10119], genre: /国风/ },
  light: { from: [1006], genre: /轻音乐/, instrumental: true },
  classical: { from: [1022], genre: /古典/, instrumental: true },
  jazz: { from: [1011], genre: /爵士/, instrumental: true },
  blues: { from: [1037], genre: /蓝调/, instrumental: true },
  dj: { from: [79088, 21080], genre: /慢摇/, remixes: true },
  anime: { from: [1252], genre: /二次元/ },
  latin: { from: [1071], genre: /拉丁/ },
  funk: { from: [1029], genre: /放克/, instrumental: true },
  country: { from: [1077], genre: /乡村/ },
  musical: { from: [1069], genre: /音乐剧/ },
};

// The language sung is the first a song names: 国语、英语 is a Chinese song.
const LANGUAGES: Record<string, { from: number[]; is: RegExp; genre?: RegExp }> = {
  chinese: { from: [1020, 1332, 15088], is: /^(国语|华语)/ },
  western: { from: [1032], is: /^英语(?!.*(国语|华语|粤语))/ },
  cantonese: { from: [1009], is: /^粤语/ },
  japanese: { from: [1034, 7092, 1317], is: /^日语/ },
  kpop: { from: [1180, 4091], is: /^韩语/ },
  french: { from: [1122], is: /^法语/ },
  world: { from: [1012], is: /./, genre: /世界音乐/ },
};

const REMIX =
  /\bdj\b|dj版|[一-龥]dj|dj[一-龥]|remix|慢摇|车载|重低音|弹鼓|鼓版|phonk|hardstyle|加速版|降调|0\.\d+x|slowed|sped up|nightcore/i;
const BACKING = /伴奏|\bbeats?\b/i;
const VOICELESS = /instrumental|\binst\b/i;

// The tags of songs looked up, for those that come by again.
const known = new Map<string, SongTags>();
const KNOWN = 1000;

async function tagsOf(id: string) {
  const had = known.get(id);
  if (had) return had;
  const tags = await songTags(id);
  if (known.size >= KNOWN) known.delete(known.keys().next().value!);
  known.set(id, tags);
  return tags;
}

const PAGE = 60; // songs of a tag at a time
const REACH = 1900; // how far down a tag's list to begin
const LOOKUPS = 12; // at once
const ROUNDS = 5; // but no more after EMPTY that found nothing
const EMPTY = 3;

async function pageOf(tag: number): Promise<ServiceSong[]> {
  // More often near the top, among the better known.
  const at = Math.floor(Math.random() ** 3 * REACH);
  const get = async (cursor: number) =>
    (
      await eapi<{ data?: { songs?: ServiceSong[] } }>("/api/style-tag/home/song", {
        tagId: tag,
        cursor,
        size: PAGE,
        sort: 0,
      })
    ).data?.songs || [];
  const songs = await get(at);
  return songs.length || !at ? songs : get(0);
}

const any = <T>(of: T[]) => of[Math.floor(Math.random() * of.length)];

function shuffled<T>(of: T[]) {
  const out = [...of];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export async function styleSongs({
  style = "",
  language = "",
  limit = 8,
}: {
  style?: string;
  language?: string;
  limit?: number;
}): Promise<Track[]> {
  const rule = STYLES[style],
    tongue = LANGUAGES[language];
  if ((style && !rule) || (language && !tongue) || (!rule && !tongue))
    throw fail("unsupported", tr("NetEase has no tag for this style."));
  // A list of one genre, or one language, is what it says: only its songs' names are looked at.
  const lookUp = !!rule?.moods || (!!rule && !!tongue);
  const fits = ({ genres, moods, languages }: SongTags) => {
    const genre = genres.join(" ");
    if (!rule?.remixes && /慢摇DJ|Phonk/.test(genre)) return false;
    if (/伴奏/.test(genre)) return false;
    if (rule?.genre && !rule.genre.test(genre)) return false;
    if (rule?.not?.some((m) => moods.includes(m))) return false;
    if (rule?.moods && rule.moods.filter((m) => moods.includes(m)).length < (rule.need ?? 2))
      return false;
    if (tongue?.genre && !tongue.genre.test(genre)) return false;
    return !tongue || tongue.is.test(languages.join(" "));
  };
  // A mood is found among a language's songs far oftener than the other way round.
  const lists = [tongue && rule?.moods ? undefined : rule?.from, tongue?.from].filter(
    (l): l is number[] => !!l,
  );
  const seen = new Set<string>(),
    found: ServiceSong[] = [];
  let failure: unknown;
  for (let round = 0; round < (found.length ? ROUNDS : EMPTY) && found.length < limit; round++) {
    const pages = await Promise.allSettled(lists.map((l) => pageOf(any(l))));
    const songs = shuffled(
      pages.flatMap((p) => {
        if (p.status === "fulfilled") return p.value;
        failure = p.reason;
        return [];
      }),
    ).filter((t) => {
      const id = String(t.id),
        name = t.name || "";
      // Two versions of a song in one answer are the same song twice.
      if (seen.has(id) || seen.has(name) || toTrack(t).unavailable) return false;
      seen.add(id).add(name);
      return (
        !BACKING.test(name) &&
        (rule?.instrumental || !VOICELESS.test(name)) &&
        (rule?.remixes || !REMIX.test(name))
      );
    });
    if (!lookUp) {
      found.push(...songs);
      continue;
    }
    for (let i = 0; i < songs.length && i < 2 * LOOKUPS && found.length < limit; i += LOOKUPS) {
      const some = songs.slice(i, i + LOOKUPS);
      const tags = await Promise.allSettled(some.map((t) => tagsOf(String(t.id))));
      tags.forEach((t, k) => {
        if (t.status === "rejected") failure = t.reason;
        else if (fits(t.value)) found.push(some[k]);
      });
    }
  }
  if (!found.length && failure) throw failure;
  return (await hydrate(found.slice(0, limit))).filter((t) => !t.unavailable);
}
