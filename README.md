# Cloudy 网易云音乐插件

本仓库从 [AkinoKaede 的 MyGo Music 插件](https://github.com/AkinoKaede/mygo-music-netease-cloud-music) v0.1.15 派生，保留标准入口，增加 Cloudy v1 扩展。插件 ID 为 `netease`。安装时使用 `dist/plugin/` 或本地打包得到的 ZIP。发布工作流用 Cloudy 的发布密钥给 ZIP 签名，生成 `cloudy.sig`；清单的 `claims` 只有经这个签名验证后才具备旧会话迁移资格，本地打包的 ZIP 没有签名。

默认使用网易云音乐 App 扫码登录。MyGo 的网页登录设置仍可用。宿主提供 `host.secrets` 时，Cookie 存入系统密钥环，否则存入宿主的明文插件存储。网络权限覆盖 `music.163.com`、`interfacepc.music.163.com`、`interface.music.163.com`、播放记录上报用的 `clientlog3.music.163.com`、听歌识曲用的 `ac.dun.163yun.com`，以及云盘上传用的 `wanproxy.127.net` 和 `nosup-hz1.127.net`（上传由宿主的上传服务执行，插件拿不到文件本身）。流地址的请求头不含会话。音质从标准到超清母带共六档，实际可用性取决于版权和账号权限。

## 构建和测试

仓库保留 Node 22 和 pnpm 锁文件。也可用 Node 24 和 npm 在仓库内运行以下命令。

```sh
npm install --package-lock=false --ignore-scripts
npm run build
npm run typecheck
npm run lint
npm test
npm run package
```

测试和对拍使用本地模拟宿主，直接加载构建后的单文件模块。改动源码后先重新构建。接口映射、差异和签名要求见 [CLOUDY-REPORT.md](CLOUDY-REPORT.md)。

## 离线对拍

```sh
npm run build
node --import tsx scripts/parity.ts tests/fixtures/parity.json
node --import tsx scripts/parity.ts answers.json recordings.json
```

第一个参数是 UTF-8 JSON 文件，顶层为非空数组，每条必须有 `call`、`args`、`answer`。标准导出直接写名字，扩展写完整路径，如 `cloudy.library.details`。无参数写 `{}`，无返回值写 `null`。所有 ID 使用十进制字符串。把 Go 多返回值按协议组装成对象，例如 `{ "made": [], "saved": [] }`。示例可直接用内置录制数据运行。

```json
[
  {
    "call": "search",
    "args": { "query": "N", "kind": "users", "offset": 0, "limit": 2 },
    "answer": { "users": [{ "id": "7", "name": "N" }], "total": 1 }
  },
  {
    "call": "stations",
    "args": {},
    "answer": [{ "id": "fm", "name": "私人 FM" }]
  }
]
```

网络接口必须让双方读取同一组响应。可以在每条记录中内嵌 `responses`，也可以在第二个文件中按 `call` 和 `args` 完全匹配，参数对象的键顺序不限。未指定第二个文件时，默认使用 [内置样例](tests/fixtures/parity.json)。相同输入有多种响应时请内嵌，独立录制文件只取第一条匹配记录。每条调用都有独立宿主，默认未登录。可选的 `me` 指定模拟账号 ID。请只使用脱敏数据。

```json
[
  {
    "call": "cloudy.library.likedIds",
    "args": { "user": "7" },
    "me": "7",
    "responses": [
      {
        "path": "/api/song/like/get",
        "params": { "uid": "7" },
        "body": "{\"code\":200,\"ids\":[9007199254740993]}"
      }
    ],
    "answer": ["9007199254740993"]
  }
]
```

- `path` 只含路径，解密后的 EAPI、WEAPI 均以 `/api/` 开头。按路径取出下一个响应，同路径按数组顺序消费。并行请求可按不同路径交错。
- `body` 可写对象，默认补上 `code: 200`。要保留超大数字的原始 JSON 词法，写包含完整响应的字符串。可选 `status` 和 `headers` 模拟 HTTP 状态、扫码 Set-Cookie 等。可选 `params` 逐个校验指定的解密参数。NCBL 上传用特殊值 `"$accepted"` 校验文件标记并回显动态文件名。
- 对拍只使用模拟网络，未匹配请求、未消费响应、抛错和差异都导致退出码 1。禁止将真实 Cookie 或账号记录放进仓库。
- 比较忽略对象键顺序，保留数组顺序、重复项以及布尔映射的 false。脚本按可选字段名归一化空值、零值和空数组，单独把 `extra.privilege.id` 归一为字符串。其他值逐字段比较，不屏蔽时间戳、图片地址和流地址。差异带零基用例序号、调用名和字段路径。全部一致时退出码为 0。
- 仓库样例按 Cloudy 1.x 内置网易云（Go）的代码和测试结构整理，作为接口与回归的基线。Cloudy 1.5.5 起网易云只由本插件提供，Go 端实现已删除。

## 做其他音源

Cloudy 能接入任何音源插件。插件的写法、清单字段、要实现的调用和宿主服务都在 [插件制作规范](docs/plugins.zh-CN.md)（[English](docs/plugins.md)），本仓库就是完整的例子。欢迎来做其他平台的音源。

## 许可

[AGPL-3.0-or-later](LICENSE)。本项目与网易公司无隶属关系。网易云音乐的接口可能变化。
