// SPDX-FileCopyrightText: 2026 Cloudy contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

const stickerDomains = [
  "music.126.net",
  "nos.netease.com",
  "nosdn.127.net",
  "nos-hz.163yun.com",
  "nos-jd.163yun.com",
  "nos-hz.netease.com",
];

export function stickerURL(raw: string, cover = false) {
  if (raw.length > 2048 || /[\r\n\t]/.test(raw)) return "";
  try {
    const url = new URL(raw);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname === "/"
    )
      return "";
    if (cover) {
      if (!/^p[1-4]\.music\.126\.net$/.test(url.hostname) || url.hash) return "";
      url.search = "";
    } else if (
      !stickerDomains.some(
        (domain) => url.hostname === domain || url.hostname.endsWith("." + domain),
      )
    ) {
      return "";
    }
    url.protocol = "https:";
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

export function stickerPic(id: string) {
  if (!id) return "";
  const key = "3go8&$8*3*3h0k(2)2";
  const input = Array.from(id, (c, i) =>
    String.fromCharCode(c.charCodeAt(0) ^ key.charCodeAt(i % key.length)),
  ).join("");
  const hex = host.crypto.md5(input);
  const bytes = String.fromCharCode(...(hex.match(/../g) ?? []).map((byte) => parseInt(byte, 16)));
  const hash = btoa(bytes).replaceAll("+", "-").replaceAll("/", "_");
  return `https://p1.music.126.net/${hash}/${id}.jpg`;
}

// The Go client's DuoduoXixi and Classic marker tables.
const derived = [
  ["[多多大笑]", "109951163626285326"],
  ["[多多耍酷]", "109951163626286808"],
  ["[多多比耶]", "109951163626291112"],
  ["[多多大哭]", "109951163626288209"],
  ["[多多瞌睡]", "109951163626285332"],
  ["[多多难过]", "109951163626282475"],
  ["[多多笑哭]", "109951163626295026"],
  ["[多多可怜]", "109951163626289680"],
  ["[多多无语]", "109951163626291589"],
  ["[多多捂脸]", "109951163626287335"],
  ["[多多亲吻]", "109951163626285824"],
  ["[多多调皮]", "109951163626288207"],
  ["[西西心动]", "109951163626284860"],
  ["[西西发怒]", "109951163626291586"],
  ["[西西惊讶]", "109951163626290613"],
  ["[西西奸笑]", "109951163626285329"],
  ["[西西晕了]", "109951163626294527"],
  ["[西西机智]", "109951163626295022"],
  ["[西西惊吓]", "109951163626292571"],
  ["[西西流汗]", "109951163626281959"],
  ["[西西呕吐]", "109951163626287760"],
  ["[西西再见]", "109951163626290116"],
  ["[西西疑问]", "109951163626285827"],
];
const classic = [
  ["[大笑]", "86"],
  ["[可爱]", "85"],
  ["[憨笑]", "359"],
  ["[色]", "95"],
  ["[亲亲]", "363"],
  ["[惊恐]", "96"],
  ["[流泪]", "356"],
  ["[亲]", "362"],
  ["[呆]", "352"],
  ["[哀伤]", "342"],
  ["[呲牙]", "343"],
  ["[吐舌]", "348"],
  ["[撇嘴]", "353"],
  ["[怒]", "361"],
  ["[奸笑]", "341"],
  ["[汗]", "97"],
  ["[痛苦]", "346"],
  ["[惶恐]", "354"],
  ["[生病]", "350"],
  ["[口罩]", "351"],
  ["[大哭]", "357"],
  ["[晕]", "355"],
  ["[发怒]", "115"],
  ["[开心]", "360"],
  ["[鬼脸]", "94"],
  ["[皱眉]", "87"],
  ["[流感]", "358"],
  ["[爱心]", "33"],
  ["[心碎]", "34"],
  ["[钟情]", "303"],
  ["[星星]", "309"],
  ["[生气]", "314"],
  ["[便便]", "89"],
  ["[强]", "13"],
  ["[弱]", "372"],
  ["[拜]", "14"],
  ["[牵手]", "379"],
  ["[跳舞]", "380"],
  ["[禁止]", "374"],
  ["[这边]", "262"],
  ["[爱意]", "106"],
  ["[示爱]", "376"],
  ["[嘴唇]", "367"],
  ["[狗]", "81"],
  ["[猫]", "78"],
  ["[猪]", "100"],
  ["[兔子]", "459"],
  ["[小鸡]", "450"],
  ["[公鸡]", "461"],
  ["[幽灵]", "116"],
  ["[圣诞]", "411"],
  ["[外星]", "101"],
  ["[钻石]", "52"],
  ["[礼物]", "107"],
  ["[男孩]", "0"],
  ["[女孩]", "1"],
  ["[蛋糕]", "337"],
  ["[18]", "186"],
  ["[圈]", "312"],
  ["[叉]", "313"],
];
export function emoji() {
  return [
    ...derived.map(([marker, id]) => ({ marker, url: stickerPic(id) })),
    ...classic.map(([marker, id]) => ({
      marker,
      classic: true,
      url: "https://s1.music.126.net/style/web2/emt/emoji_" + id + ".png",
    })),
  ];
}
