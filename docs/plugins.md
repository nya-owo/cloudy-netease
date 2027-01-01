# Plugins: the contract

How to write a source plugin for Cloudy 1.5.5 and later. This copy is kept
in step with `docs/plugins.md` in Cloudy; the paths below are Cloudy's.
This repository is the official plugin, and a working example of all of it.
中文版：[plugins.zh-CN.md](plugins.zh-CN.md)。

Cloudy installs a plugin from its folder, its zip, or a GitHub repository
with a release. To list one where everyone can find it, send a pull request
to the catalog: https://github.com/nya-owo/cloudy-plugins

Cloudy plays music from sources. Its own files are one (`local`), kept by
Cloudy itself; every other source is a plugin. A plugin of mygo-music
(egoist/mygo-music) works in Cloudy as it is, and a plugin written for
Cloudy works in mygo-music, which leaves Cloudy's extensions alone.

The Go side of this contract is `internal/music`: the types (`music.go`),
`Ref` (`ref.go`), what every source does (`source.go`) and Cloudy's
extensions (`ext.go`). The JSON of a plugin's answers is those types' JSON.
This file says what the Go doesn't: the files, the calls, the rules.

## The files

A plugin is a folder (or a zip of one) with `plugin.json` and the script
it names, one JavaScript file, run in moejs.

```json
{
  "id": "netease",
  "name": "网易云音乐",
  "version": "1.0.0",
  "main": "index.js",
  "playback": "stream",
  "minAppVersion": "0.1.20",
  "permissions": { "network": ["*.music.163.com", "*.126.net"] },
  "requestHeaders": [
    { "hosts": ["*.126.net"], "headers": { "Referer": "https://music.163.com/" } }
  ],
  "cloudy": {
    "api": 1,
    "minVersion": "1.5.5",
    "extensions": {
      "discover": 1,
      "radio": 1,
      "library": 1,
      "threads": 1,
      "songInfo": 1,
      "podcasts": 1,
      "social": 1,
      "cloud": 1,
      "scrobble": 1,
      "listening": 1,
      "download": 1,
      "membership": 1
    },
    "qualities": [
      { "id": "standard", "label": "标准" },
      { "id": "exhigh", "label": "极高" },
      { "id": "lossless", "label": "无损" }
    ],
    "services": ["secrets", "files", "playerState", "audioClip", "emit"],
    "claims": "netease"
  }
}
```

Everything but `cloudy` is mygo-music's manifest. In `cloudy`:

- `api` is this contract's version, 1. Cloudy loads a plugin whose `api` it
  knows; a newer one says the plugin wants a newer Cloudy.
- `minVersion` is the oldest Cloudy the plugin works with.
- `extensions` are the groups below the plugin does, each with the
  version of the group it was written to. Cloudy shows a group's pages and
  buttons only where the plugin has it, at a version it knows.
- `qualities` are the levels of audio the plugin offers, the lowest first.
  设置 › 播放 has a row of the plugin's own for them, `<name>音质`, showing
  their labels; `stream` gets the chosen one's `id` as `quality`, the middle
  one until the listener picks. The account source (NetEase) has 播放音质
  instead. Without `qualities`, mygo-music's `standard`, `high` and
  `lossless`.
- `services` are the host services below the plugin uses. Cloudy gives a
  plugin only those it names.
- `claims` names what Cloudy kept before the plugin that the plugin takes
  over: `netease`, the NetEase session Cloudy 1.x kept in the system's
  keyring, or in its private session file where it kept it there. Only an official plugin (signed by Cloudy's key, `cloudy.sig`)
  may claim. Cloudy ignores unsigned claims and still loads the plugin. A release puts `cloudy.sig` beside the zip, containing the
  base64 Ed25519 signature of the complete zip bytes. Folder installs
  are unsigned. The host ignores any manifest field called `official`.

Settings the listener fills in go in the top-level `settings` (mygo-music's
field). Cloudy shows them under 插件设置 on the plugin's page in 设置 › 插件,
or, with `page`, on that page of Cloudy's settings, below Cloudy's own,
under the plugin's name:

```json
"settings": [
  { "key": "region", "label": "Region", "help": "Where your account is", "type": "select",
    "options": [{ "value": "cn", "label": "China" }, { "value": "intl", "label": "Elsewhere" }] },
  { "key": "token", "label": "API token", "type": "password", "link": "https://example.com/token" },
  { "key": "lossless", "label": "Prefer lossless", "type": "boolean", "page": "playback" }
]
```

- `type` is `text` (the default), `password`, `boolean`, `select`, `file` or
  `action`. An unknown type shows as text. Values are strings: a boolean is
  `"true"` or `"false"`, a select is the chosen option's `value`.
- `file` has the listener pick a file, of the endings in `accept` if given
  (`[".js", ".json"]`). The plugin has to export `setSetting`, which gets
  `{key, value, file: {name, content}}`: the content is UTF-8 text of up to
  4 MB, a byte order mark left out. Keep what you need of it (the `files`
  service), as Cloudy keeps only the name, as the setting's value. Throw to
  refuse the file. Taking it out again calls `setSetting` with an empty
  `value` and no `file`.
- `action` is a button, saying `button` (执行 without it), for what isn't a
  value, such as a speed test. It calls the plugin's export `action({key,
signal})`; a string it answers is shown to the listener, and so is the
  message of what it throws. It has 2 minutes, and holds up no other call.
- `label`, `help`, `button` and options' `label` go through the plugin's
  locales.
- `link`, if any, adds a button that opens where to get the value.
- `page` is one of `playback` (播放), `nowPlaying` (播放页), `lyrics` (歌词),
  `appearance` (外观), `home` (首页与侧栏), `storage` (下载与缓存) and
  `shortcuts` (快捷键与窗口). Any other value, or none, keeps it on the
  plugin's page. Settings search finds it either way.
- Text is written when the listener presses Enter or leaves the field.
  A plugin that exports `setSetting({key, value})` sees each value first and
  refuses it by throwing; the message is shown to the listener.
  `host.setting(key)` reads a value, empty until the listener sets one, so
  have a default.
- Cloudy's own settings follow the plugin rather than being replaced: a
  plugin changes them by what it declares (`qualities` above). Don't
  declare what Cloudy already has (audio quality, sign-in, downloads):
  read those from the calls instead.

Data belongs to the plugin ID and its origin. A change in signature
status affects claims only. Changing the main script, the process list
or a matched helper requires a fresh grant. Reinstalling a local package
keeps settings but starts with fresh credentials and no process grant.
Helpers start in the data directory.

### Hosts only the listener knows

`permissions.network` takes `{setting:key}` beside hosts: those named by the
plugin's own `text` setting of that key, such as the listener's server, or
where a script they brought goes.

```json
"settings": [{ "key": "server", "label": "服务器地址" }],
"permissions": { "network": ["{setting:server}"] },
"requestHeaders": [{ "hosts": ["{setting:server}"], "headers": { "Cookie": "token={storage:token}" } }]
```

The value is an address or a host, or several with commas, spaces or lines
between them; `*` in it counts for nothing. A change works from the next
request. Only the listener writes settings, so a plugin can't widen its own
permission. The install dialog says 「你在“服务器地址”里填写的地址」 in place
of a host. Ask for this rather than for `*`.

### Signing in

A plugin that exports `signIn` has an account on its page in 设置 › 插件: who
is signed in, as `account` says, with 登录 or (with `signOut`) 退出登录. Don't
make settings for these. Cloudy asks `account` again after either, when the
page opens, and when the plugin calls `host.emit("accountChanged")` (with
`emit` in `services`), as when a session expired.

`signIn({signal})` runs for up to 10 minutes while a dialog shows what
`host.signInPrompt` was given last:

- `qr` is text Cloudy makes a QR code of; `qrImage`, for a service that
  answers a picture of one, is a PNG or JPEG in base64, or a `data:` URL of
  it, up to 512 KB and from 21 to 1024 pixels a side.
- `text` says what to do, or how it's going.
- `scanned: true`, with `name` and `avatar` if known, once someone scanned
  it. A new `qr` or `qrImage` starts over.

Answer the `Account`. Throw `setup` with a message when a setting is missing:
the message shows in the dialog. Closing the dialog aborts `signal`: pass it
to `fetch` and stop polling.

`host.webSignIn({url, cookiesOf, until, userAgent})` shows a page in a window
with nobody signed in, and forgets the page's cookies and storage after, so
the listener can pick another account each time.

`fetch(url, {redirect: "manual"})` answers a redirect as it is: read
`headers.get("location")` and `headers.getSetCookie()`. Every hop has to be a
host of the network permission.

## The calls

Cloudy calls a plugin's exports by name with one argument, an object of
named parameters, and takes the answer's JSON. An async function is waited
for. Calls interleave on one event loop. Module globals live until that
runtime stops. A restart after a hang, a stopped loop or a change in
process permission loses module state. Persist what must survive it.

Identical concurrent reads share one answer. Writes run one at a time
in a separate queue. A new sign-in cancels the previous attempt.
Each argument has a non-enumerable `signal` (an AbortSignal). Pass it
to `fetch(url, {signal})` to abort the request when the last caller
cancels. Otherwise the request can finish and Cloudy drops the answer.

### What every source does

These are mygo-music's, with the same names and parameters.

| Export                                                       | Parameters                                                                                                                | Answer                                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `signIn`                                                     |                                                                                                                           | `Account`                                                                               |
| `signOut`                                                    |                                                                                                                           |                                                                                         |
| `account`                                                    |                                                                                                                           | `Account` or null                                                                       |
| `search`                                                     | `query`, `kind` (`tracks`, `albums`, `artists`, `playlists`, `shows`; Cloudy also `users`), `offset`; Cloudy adds `limit` | `SearchResult`                                                                          |
| `suggest`                                                    | `query`                                                                                                                   | `string[]`                                                                              |
| `playlists`                                                  |                                                                                                                           | `Playlist[]`, made and saved                                                            |
| `playlist`                                                   | `id`                                                                                                                      | `Playlist` with its tracks                                                              |
| `album`                                                      | `id`                                                                                                                      | `AlbumPage`                                                                             |
| `artist`                                                     | `id`                                                                                                                      | `ArtistPage`                                                                            |
| `liked`                                                      | `offset`                                                                                                                  | `Page`                                                                                  |
| `recent`                                                     |                                                                                                                           | `Track[]`                                                                               |
| `isLiked`                                                    | `ids`                                                                                                                     | `{ [id]: boolean }`                                                                     |
| `like`, `likeEpisode`                                        | `id`, `on`                                                                                                                |                                                                                         |
| `createPlaylist`                                             | `name`                                                                                                                    | `Playlist`                                                                              |
| `renamePlaylist`                                             | `id`, `name`                                                                                                              |                                                                                         |
| `deletePlaylist`                                             | `id`                                                                                                                      |                                                                                         |
| `addToPlaylist`, `removeFromPlaylist`                        | `id`, `trackIds`                                                                                                          |                                                                                         |
| `movePlaylistTrack`                                          | `id`, `from`, `to`                                                                                                        |                                                                                         |
| `savePlaylist`, `saveAlbum`, `followArtist`, `subscribeShow` | `id`, `on`                                                                                                                |                                                                                         |
| `savedAlbums`                                                | `offset`                                                                                                                  | `AlbumList`                                                                             |
| `shows`                                                      |                                                                                                                           | `Show[]`                                                                                |
| `show`                                                       | `id`, `offset`                                                                                                            | `ShowPage`                                                                              |
| `stations`                                                   |                                                                                                                           | `Station[]`                                                                             |
| `stationNext`                                                | `id`                                                                                                                      | `Track[]`                                                                               |
| `comments`                                                   | `trackId`, `offset`                                                                                                       | `CommentPage`                                                                           |
| `likeComment`                                                | `trackId`, `commentId`, `on`                                                                                              |                                                                                         |
| `postComment`                                                | `trackId`, `text`                                                                                                         | `Comment`                                                                               |
| `lyrics`                                                     | `id`                                                                                                                      | `Lyrics`                                                                                |
| `played`                                                     | `id`                                                                                                                      |                                                                                         |
| `stream`                                                     | `id`, `quality`, optional `avoid` (array of hostnames that served corrupt copies)                                         | `Stream`, optionally with `md5` (MD5 of the entire audio file as 32 hexadecimal digits) |
| `home`, `browse`                                             | `page` for browse only                                                                                                    | `Browse` (mygo-music's; Cloudy shows its own pages for a plugin of `discover`)          |

Cloudy doesn't play remote sources (`playback: "remote"`, the `remote*`
exports): such a plugin installs, and says it can't play.

### What a source must do, and what it may

The exports above come in two layers.

**Must**: `search` and `stream`. Without both, the source's songs can't be found or played. A lyrics-only plugin (kept only for matching) is the exception: it needs `search` and `lyrics`.

**May**: everything else, the account (`signIn`, `account`, `signOut`), playlists, liked songs, comments and stations included. Cloudy tells what a plugin does by what it exports: what it doesn't, Cloudy shows no button or page for, without an error. So leave out a function rather than export one that only throws "unsupported".

### Being the main source

In the login window, the listener may make a source they are signed in to the main source. Its account is Cloudy's: the sidebar's playlists, the hearts, the home page and search start there. There is one main source at a time, NetEase's unless chosen otherwise.

To be one, a plugin must export:

| Export              | For                                                        |
| ------------------- | ---------------------------------------------------------- |
| `signIn`, `account` | signing in, and saying who is                              |
| `playlists`         | the sidebar's playlists                                    |
| `liked`             | the hearts: Cloudy reads it page by page, up to 5000 songs |

It should also export:

- `signOut`: without it, the login window has no way to sign out.
- `isLiked`, `like`: hearts in the lists, and giving them.
- `createPlaylist`, `addToPlaylist`, `removeFromPlaylist`: 添加到歌单.

With the `cloudy.library` extension, Cloudy uses its `userPlaylists` and `likedIds` first.

Daily picks, personal FM, messages, listening together, the cloud drive and song recognition are there only where the plugin has their Cloudy extensions; a main source without them hides them.

As the main source changes, Cloudy asks the new one's `account` and loads its playlists and hearts. The old one stays signed in, its account still in the login window. A main source turned off or removed leaves NetEase's.

### Cloudy's extensions

Under one export, an object of groups of functions:

```js
export const cloudy = {
  discover: { async daily() { … }, async charts() { … } },
  threads: { async comments({ thread, offset, limit }) { … } },
}
```

Cloudy calls `cloudy.<group>.<function>` with one object, as above. The
groups, at version 1, and what each function takes and answers, the Go
interface of the same name in `internal/music/ext.go` saying what they
mean:

| Group        | Function                      | Parameters                                                                                                                       | Answer                                                                     |
| ------------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `membership` | `importCookie`                | `text`                                                                                                                           | `Account`                                                                  |
|              | `memberships`                 |                                                                                                                                  | `MemberPlan[]`                                                             |
| `discover`   | `daily`                       |                                                                                                                                  | `Track[]`                                                                  |
|              | `dislike`                     | `id`                                                                                                                             | `Track` or null, the song in its place                                     |
|              | `historyDates`                |                                                                                                                                  | `HistoryDays`                                                              |
|              | `historyDaily`                | `date` (YYYY-MM-DD)                                                                                                              | `Track[]`                                                                  |
|              | `styles`                      |                                                                                                                                  | `StyleCategory[]`                                                          |
|              | `styleDaily`                  |                                                                                                                                  | `StyleSongs`                                                               |
|              | `saveStyleTags`               | `category`, `tags`                                                                                                               |                                                                            |
|              | `featured`, `highQuality`     | `limit`                                                                                                                          | `Playlist[]`                                                               |
|              | `recommended`, `charts`       |                                                                                                                                  | `Playlist[]`                                                               |
|              | `category`                    | `category`, `limit`                                                                                                              | `Playlist[]`                                                               |
|              | `suggestions`                 | `query`                                                                                                                          | `Suggestions`                                                              |
| `radio`      | `fm`                          | `mode`                                                                                                                           | `Track[]`                                                                  |
|              | `trash`                       | `id`                                                                                                                             |                                                                            |
|              | `heartMode`                   | `song`, `start`, `playlist`                                                                                                      | `Track[]`                                                                  |
|              | `style`                       | `style`, `language`, `limit`                                                                                                     | `Track[]`                                                                  |
| `library`    | `userPlaylists`               | `user`                                                                                                                           | `{ made: Playlist[], saved: Playlist[] }`                                  |
|              | `summary`                     | `id`                                                                                                                             | `Playlist` without tracks                                                  |
|              | `moveTracks`                  | `playlist`, `ids`, `before` ("" for the end)                                                                                     | `string[]`, the new order                                                  |
|              | `likedIds`                    | `user`                                                                                                                           | `string[]`                                                                 |
|              | `details`                     | `ids`                                                                                                                            | `Track[]`, in that order                                                   |
|              | `artistSongs`, `artistAlbums` | `id`, `limit`, `offset`                                                                                                          | `Page`, `AlbumList`                                                        |
|              | `followedArtists`             |                                                                                                                                  | `Artist[]`                                                                 |
| `threads`    | `comments`                    | `thread`, `offset`, `limit`, optional `fold`                                                                                     | `CommentPage` (with `hot` on the first page)                               |
|              | `replies` (optional)          | `thread`, `id`, `cursor` ("" for the first page), `limit`                                                                        | `CommentPage` (with `total` on the first page, and `next`)                 |
|              | `post`                        | `thread`, `text`, optional `to`                                                                                                  | `Comment`                                                                  |
|              | `delete`                      | `thread`, `id`                                                                                                                   |                                                                            |
|              | `like`                        | `thread`, `id`, `on`                                                                                                             |                                                                            |
|              | `counts`                      | `thread`                                                                                                                         | `Counts`                                                                   |
| `songInfo`   | `choruses`                    | `ids`                                                                                                                            | `{ [id]: Chorus }`                                                         |
|              | `wiki`                        | `id`                                                                                                                             | `SongWiki`, with `features`                                                |
|              | `tags`                        | `id`                                                                                                                             | `{ genres: string[], moods: string[] }`                                    |
|              | `redCount`                    | `id`                                                                                                                             | `RedCount`                                                                 |
|              | `artistIntro`                 | `id`                                                                                                                             | `ArtistIntro`                                                              |
| `podcasts`   | `recommended`                 |                                                                                                                                  | `Show[]`                                                                   |
|              | `hot`                         | `limit`, `offset`                                                                                                                | `{ shows: Show[], more: boolean }`                                         |
|              | `created`                     | `user`                                                                                                                           | `Show[]`                                                                   |
|              | `liked`                       | `episodes`                                                                                                                       | `{ [id]: boolean }`                                                        |
|              | `episodes`                    | `show`, `limit`, `offset`                                                                                                        | `Page`                                                                     |
| `social`     | `user`                        | `id`                                                                                                                             | `User`                                                                     |
|              | `events`                      | `user`, `limit`, `before`                                                                                                        | `EventPage`                                                                |
|              | `ranking`                     | `user`                                                                                                                           | `Ranked[]`                                                                 |
|              | `listenTotal`                 | `user`                                                                                                                           | `ListenTotal`                                                              |
|              | `plays`                       | `limit`                                                                                                                          | `Play[]`                                                                   |
| `cloud`      | `list`                        |                                                                                                                                  | `CloudDrive` (`files`, one per track, where a file's id is not its song's) |
|              | `delete`                      | `ids` (file ids)                                                                                                                 | `string[]`, those deleted                                                  |
|              | `upload`                      | `file` (opaque handle for this call), `meta` (`UploadMeta`)                                                                      | `string`, the song's id                                                    |
|              | `lyrics`                      | `id`                                                                                                                             | `Lyrics`                                                                   |
| `scrobble`   | `start`                       | `play` (`ScrobblePlay`)                                                                                                          |                                                                            |
|              | `end`                         | `play`, `seconds`, `ended`                                                                                                       |                                                                            |
| `listening`  | `weekMinutes`                 | `start` (Unix ms of the week's Sunday, Beijing), `current`                                                                       | `{ days: number[7], ok: boolean }`                                         |
|              | `listens`                     | `cursor`, `size`                                                                                                                 | `{ listens: Listen[], next: string }`                                      |
| `download`   | `stream`                      | `id`, `quality`                                                                                                                  | `Stream`                                                                   |
| `recognize`  | `match`                       | `pcm` (base64 little-endian float32 mono samples), `rate` (Hz), or `fingerprint` and `duration` (seconds) with `fingerprintNCM1` | `Recognized[]`                                                             |
| `messages`   | `conversations`               | `offset`                                                                                                                         | `ConversationsPage`                                                        |
|              | `history`                     | `user`, `before`                                                                                                                 | `HistoryPage`                                                              |
|              | `send`                        | `user`, `message` (`Outgoing`)                                                                                                   | `null`                                                                     |
|              | `read`                        | `user`                                                                                                                           | `null`                                                                     |
|              | `stickerGroups`               |                                                                                                                                  | `StickerGroup[]`                                                           |
|              | `stickerPage`                 | `group`, `cursor`                                                                                                                | `StickerPage`                                                              |
|              | `emoji`                       |                                                                                                                                  | `SmallEmoji[]`                                                             |
| `together`   | `status`                      |                                                                                                                                  | `RoomState`                                                                |
|              | `create`                      |                                                                                                                                  | `Room`                                                                     |
|              | `parse`                       | `text`                                                                                                                           | `Invitation`                                                               |
|              | `link`                        | `room`, `inviter`, `song`                                                                                                        | `string`                                                                   |
|              | `check`                       | `room`                                                                                                                           | `RoomCheck`                                                                |
|              | `accept`                      | `room`, `inviter`                                                                                                                | `Room`                                                                     |
|              | `invite`                      | `room`, `user`                                                                                                                   | `null`                                                                     |
|              | `sync`                        | `room`                                                                                                                           | `RoomSnapshot`                                                             |
|              | `heartbeat`                   | `room`, `song`, `playing`, `progress`                                                                                            | `RoomBeat`                                                                 |
|              | `send`                        | `room`, `report`                                                                                                                 | `null`                                                                     |
|              | `replace`                     | `room`, `list`                                                                                                                   | `null`                                                                     |
|              | `end`                         | `room`                                                                                                                           | `RoomTotals`                                                               |

Set `system: true` on a `User` representing a service account, especially
in `messages.conversations`. Cloudy skips these users when suggesting
people to invite to a listening room. Omitted means false.

`threads.replies` are the replies to the comment `id`, for where Cloudy shows
them apart from the thread (on phones). There it asks `comments` with
`fold: true`: leave the replies out of that list, and of `hot`, and give each
comment how many it has as `replies`. Cloudy shows a way to them only under a
comment with `replies`, so a plugin without the function leaves that out and
ignores `fold`, and everything is as before. A page's `next` is the `cursor` of
the one after it. `replied` of a reply is whom it answers among the replies:
leave it out where that is the comment itself. `like` and `delete` take a
reply's `id` as any comment's. `post` gets `to`, the `id` of the comment or
reply answered, only from there.

`radio.fm` takes `DEFAULT` (the usual mix), `FAMILIAR` or `EXPLORE`.
An empty mode also selects the usual mix.

`radio.style` answers a few songs (`limit`) of a style to roam, different ones
each time. `style` is one of `sad` `relax` `happy` `lyrical` `healing` `love`
`uplifting` `classic` `sport` `sleep` `focus` `rainy` `gaming` `travel`
`shower` `cafe` `dance` `screen` `rnb` `rap` `electronic` `rock` `folk`
`guofeng` `light` `classical` `jazz` `blues` `dj` `anime` `latin` `funk`
`country` `musical` `original`; `language` is one of `chinese` `western`
`cantonese` `japanese` `kpop` `french` `world`. Either may be empty, not both.
Answer only songs that are of it, or none. Throw `unsupported` for a style the
source can't tell: Cloudy then goes by the playlists its search finds, as for
a source without the function.

`messages.send` accepts `message.kind` of `text` or `sticker`. Text messages
carry `text`. History returns the original plain message body as
`echoText` for matching local sends. Omit it for cards, stickers and fallback text.
Emoji entries may set `classic` for the square classic set.
Sticker messages carry `sticker` with its source ID and group.
Incoming sticker messages carry `sticker` and use `"[表情]"` as their fallback
`text`. Incoming messages can also carry a song, album or playlist card. A history
cursor of zero starts at the newest messages. Use `authoritative` and
`exhausted` to distinguish coverage from pagination.

Together progress, heartbeat intervals and server timestamps are in
milliseconds. Room totals count songs and seconds. An empty song in
`link` or `heartbeat` means no current song. `parse` and `check` are for
preview and `accept` joins the room. A list's `mode` is `ORDER_LOOP`,
`SINGLE_LOOP` or `RANDOM`; a command's and a report's `type` is `GOTO`,
`NEXT`, `PLAY`, `PAUSE` or `PROGRESS`. A command's `serverSeq` is when the
room took it, in the room's milliseconds, 0 on the command a room starts
with.

## The rules

- **IDs are strings**, the source's own, which mean nothing outside it. A
  thing is told apart by its source and ID (`Ref`): two sources may each
  have a song 186016. Never a JavaScript number for an ID: NetEase's pass
  2^53.
- **A plugin's tracks are its own.** Cloudy fills in `source` of every
  track a plugin answers, whatever it said, and drops any path: a plugin
  can't pass its songs off as another's, or have Cloudy open a file.
- **Pictures** say where their size goes with `{size}` in their URL
  (`?param={size}y{size}`); Cloudy fills it in for each place it shows them.
- **`extra`** of a track or playlist is the plugin's own JSON, which Cloudy
  keeps with it and gives back as it was. What only the plugin needs
  (prices, rights, flags) goes there, not into fields of its own.
- **Playing a song isn't leave to save it.** Cloudy downloads only a
  plugin's tracks of `download`, by what `download.stream` answers. Without
  the group, a plugin's songs play and aren't saved.
- **`unavailable`, `badges` and `downloadable` are hints** for the views.
  Set `takenDown` when the source lacks a license. For `library.details`,
  return current hints and the full `extra` for each song. Set
  `availabilityUnknown` if access was not checked, so a partial reply
  leaves a grey song unchanged.
  What `stream` and `download.stream` answer has the last word.
- **Errors** are thrown with a `code` and a `message`. Codes are
  `signIn`, `setup`, `unavailable`, `unsupported`, `noStream` and `format`.
  Use `signIn` for a missing session and `setup` for missing settings.
  Use `noCopyright` for an unlicensed song. It also matches
  `unavailable`, but downloads show a separate reason.
  Use `unavailable` to skip a song and `unsupported` for an operation the
  plugin does not implement. An empty stream address means `noStream`
  and Cloudy can retry. For `format`, put the audio type in `message`.
  Use `refused` when the service turned a request down and said why
  (a full liked list, a comment it won't take): `message` is that reason,
  shown to the listener as it is.
  Use `rateLimited` for throttling, `sendRejected` for a rejected message,
  `roomEnded` for a closed room, `roomSignIn` when the room ended because
  the session expired (matches both `music.ErrRoomEnded` and
  `music.ErrSignIn`), `multiRoom` for an invitation to a larger
  room, and `cloudFull` when storage is full. These codes return fixed host
  errors. Other messages should explain the problem to the listener.
- **Scrobbling** uses paired `start` and `end` calls, including short skips.
- **Quality IDs** `lossless`, `hires` and `jymaster` denote lossless audio.
- **Streams** don't keep: Cloudy never saves a stream's `url` or
  `headers`, and asks again when it needs the song again.

## Host services

The global `crypto.getRandomValues` fills integer typed arrays.

What `host` gives every plugin is mygo-music's: `platform`, `arch`, `dir`,
`dataDir`, `storage`, `setting`, `t`, `language`, `removeDataDir`,
`crypto.md5`, `crypto.aesEcbEncrypt`, `openURL`, `signInPrompt`,
`waitForRedirect`, `webSignIn`, `spawn`, and the `network`,
`requestHeaders` and `process` permissions.

Cloudy adds these, each only to a plugin that names it in `services`:

| Service           | What it does                                                                                                                                                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `secrets`         | `host.secrets.get(key)`, `set(key, value)`, `remove(key)` for strings in the plugin's keyring namespace. Where Cloudy keeps no secrets in the keyring (a Linux desktop without one, development and ad-hoc signed macOS builds) they are private files under `plugins/secrets`. A missing key returns `undefined`. |
| `files`           | `host.files.read(name)` and `write(name, text)` for UTF-8 files under the plugin's data folder in `files/`. Use relative names with forward slashes.                                                                                                                                                               |
| `playerState`     | `host.playerState()` returns `{track, positionMs, playing}`. The track is a Ref string such as `netease:123`.                                                                                                                                                                                                      |
| `audioClip`       | `host.audioClip()` throws unsupported. Recognition input is supplied through `match`.                                                                                                                                                                                                                              |
| `fingerprintNCM1` | Cloudy computes the fingerprint for `recognize.match` and supplies it with the duration. There is no callable host method.                                                                                                                                                                                         |
| `upload`          | `host.upload.info(file)` returns a Promise for `{name, size, md5}`: the base name, bytes and lowercase hex digest.                                                                                                                                                                                                 |
| `upload`          | `host.upload.post(file, {url, method, headers})` returns a Promise for `{status}`. After `info`, it streams the selected file once with progress. The method defaults to POST and also accepts PUT.                                                                                                                |
| `emit`            | `host.emit(topic, data)` queues a topic and JSON value for ordered delivery. A full queue drops new events.                                                                                                                                                                                                        |

Declare `minVersion` for the first Cloudy release supporting any new service
the plugin requires. `file` and `action` settings, `{setting:key}` in
`permissions.network`, `qrImage`, `scanned` and the account on the plugin's
page came after 1.5.5-preview.4. The fingerprint service accepts at most 16 seconds of
finite mono samples at 8 to 192 kHz and computes one clip at a time per plugin.

The upload handle is revoked when the call ends. It refers to a regular
audio file of up to 1 GiB. The host checks the file and its digest before
accepting a successful transfer. The only destination is HTTPS on port 443
at `nosup-hz1.127.net`, which the manifest's network list must name exactly,
in the private-cloud audio bucket with the NOS `offset`, `complete` and
`version` parameters. The allowed headers are `x-nos-token`, `Content-MD5`
(matching `info`) and `Content-Type: audio/mpeg`. A request follows no
redirect, sends no cookies and uses no proxy, and JS sees only its status.
Uploads use a slot of their own. A successful call without a transfer
reports full progress, the service having the file already.

During `cloud.upload`, plugins declaring `files` without `upload` can use
`host.files.readUpload(file, offset)` to read up to 256 KiB from the
selected song at a byte offset as base64, or an empty string at EOF. The
handle is valid only for that call.
