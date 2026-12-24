# YouTube 增强（Egern 原生版）

YouTube 去广告（播放器 ad_break / 广告计费 / 推广位）、后台播放与画中画、最高画质、
Shorts / 小游戏 / 竖屏直播 / 商店入口隐藏、Jump Ahead、实验性原生下载、字幕翻译。

订阅地址（固定 `main`）：

```
https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/rules/youtube/youtube.yaml
```

Egern → 工具 → 模块 → `+` → 粘贴上面的地址。模块需要 MITM：安装并信任 Egern 的 CA 证书
（模块已声明 `mitm.hostnames`：`*.googlevideo.com`、`www.youtube.com`、`m.youtube.com`、
`s.youtube.com`、`youtubei.googleapis.com`，排除 `redirector*.googlevideo.com`）。

## 参数（9 个原生开关）

全部由 YAML 的 `env_schema` 生成模块设置页的 Toggle，**默认全部关闭**（装好后模块只做去广告 / 后台播放等无开关的基础功能；8 个增强开关需在模块设置页手动打开才生效）：

| 开关（env 键） | 名称 | 关闭后的效果 |
| --- | --- | --- |
| `blockUpload` | 隐藏「上传」入口 | 恢复导航栏上传入口 |
| `blockShorts` | 隐藏「Shorts」入口 | 恢复 Shorts 入口 |
| `autoHd` | 自动最高画质 | 不锁定最高画质、不阻止降画质 |
| `blockGames` | 隐藏小游戏推荐 | 恢复 Playables 推荐 |
| `blockVerticalLive` | 隐藏竖屏直播推荐 | 恢复竖屏直播推荐 |
| `jumpAhead` | 启用 Jump Ahead | 不启用跳转按钮、保留推广提示 |
| `blockStore` | 隐藏商店和购物板块 | 恢复创作者商店 / 购物板块 |
| `nativeDownload` | 原生下载（实验性） | 关闭原生下载改写（脚本仍会加载，行为回到上游默认） |
| `shortsAdFallback` | Shorts 广告兜底识别 | 关闭兜底，只按已知字段 4 剥离 |

取值规则：只有合法真值 `true` / `1` / `on` / `yes`（大小写不敏感）会把开关打开；未设置、空值、`false` / `0` / `off` / `no` 以及任何非法值一律按**关闭**处理 —— 默认全关，不会因为上游配置残留或手误输入而误开。

- 官方文档依据（2026-11-23 抓取）：`/zh-CN/docs/configuration/modules` 的 `env_schema` 条目写明
  `options: ["true", "false"]` 会生成 **Toggle**、键名即环境变量名，且「用户未主动设置时不会写入 `env`」
  （即用户设置后会写入脚本 `env`）；`/zh-CN/docs/configuration/scriptings` 写明脚本里的 `env`
  **可通过 `ctx.env` 访问**。开关桥读 `ctx.env[<键名>]` 因此是文档化路径，不是猜测。
  未验证项：真机上「模块设置页改动 → 写入 env」的生效时机（无设备可测）。

### 默认值与实现路径（为什么默认关得住）

- `env_schema` 的 `options: ["true", "false"]` 保留不动（这是 Egern 渲染 Toggle 的必要条件，
  `sync.py` 的 `verify()` 现在把它当门禁校验）。
- 三个 `scriptings` 的 `env` 由 `sync.py` 按 `TOGGLES` 生成，8 个键一律写成 `'false'`，
  这是文档化的默认值载体（`env` 是脚本可见的初始环境）。
- 脚本前缀（开关桥）再做一次兜底：`ctx.env[键]` 缺失 / 空 / 非真值 → `false`，
  只有 `true|1|on|yes` → `true`；因此即使 Egern 版本差异导致 `env` 未下发，行为仍是全关。
- **未采用 `env_schema` 的 `default_value: 'false'`**：本仓库抓取的官方 `env_schema` 文档片段
  只覆盖 `name` / `description` / `options`，未核到 `default_value` 字段；按 AGENTS.md
  「核过 schema 才可写」，不写入未核实字段，默认值改由上面两个已文档化的位置保证。
  若日后官方文档出现 `default_value`，在 `sync.py` 的 `env_schema` 生成处加一行即可。
- 回归测试：`node rules/youtube/test-toggles.mjs`（读生成物，校验 YAML 的 `env_schema` /
  `scriptings.env`，并真实执行开关桥验证「缺失 / false / true / 非法值」四种输入）。

### 与原版参数的差异

- 上游 IBL3ND 的 `compat_arguments` / `compat_arguments_schema` / `env._compat.$argument`
  已全部去掉，改成上面的原生 `env_schema`；脚本内由生成的前缀把 `ctx.env` 组装成上游读取的
  `$argument` JSON。上游 JavaScript 正文包在适配层闭包内，除 `dual-subs` 的 8 处补丁外逐字节保留
  （逐文件 sha256 见 `SOURCE.lock`）。
- 上游的 `屏蔽选段按钮`（`屏蔽选段按钮: 'true'`）是**死开关**：它没有传给任何脚本，
  `youtube-request.js` / `youtube-response.js` 里也搜不到 `blockSelection`/选段相关读取
  （证据：`rg 'blockSelection|选段' youtube-request.js youtube-response.js` 无输出）。
  因此本模块不发布这个开关，避免给用户一个按了没反应的 UI。
- 上游的 `dns: {}` 空字段不再输出（本仓库约定模块不写 `dns` / 路由规则）。
  上游的两条 `rules`（`googlevideo.com` / `youtubei.googleapis.com` 的 UDP REJECT）
  是功能的一部分（禁 QUIC 回落），**保留**。
- 上游统一 `rewrites`（9 条，redirect / respond）逐条转成官方文档化的 `url_rewrites`：
  `respond` 200 空体 → `http://reject-200/`，302 + `Location` → `location` + `status_code: 302`，
  `redirect` → `location` + `status_code`。语义等价、字段全部见于
  <https://egernapp.com/zh-CN/docs/configuration/url_rewrites>。
  之所以保留 `url_rewrites`、没有改写成统一 `rewrites`（这是本模块唯一一处偏离「新改动默认用统一
  `rewrites`」的地方，证据如下，不猜）：2026-11-23 复抓官方文档站，`env_schema` / `scriptings` /
  `url_rewrites` 页面均存在且可逐字段核对，但统一 `rewrites` 的 schema 页
  `https://egernapp.com/zh-CN/docs/configuration/rewrites`（以及 `/rewrite`）返回 **404**，
  没有可读 schema、也没有官方 YAML 示例。按本仓库 AGENTS.md 的「核过 schema + 官方示例才可写」，
  这里落到**已可核实**的 `url_rewrites`。若官方日后发布统一 `rewrites` 的 schema 页与示例，
  只需把 `sync.py` 的 `convert_rewrites()` 改成一对一映射（9 条上游改写已在该函数里逐条校验）。

### Egern 运行适配（脚本接口桥 + 字段修正）

上游脚本是 Surge 接口（`$request` / `$response` / `$done` / `$persistentStore` / `$httpClient`），
Egern 只提供 `ctx`。`sync.py` 在生成物里插入一段适配层（`ADAPTER_PRE` / `ADAPTER_POST`，约 150 行），
把上游正文包进闭包、用 `ctx` 实现那几个全局，并等 `$done` 被调用后才返回。
接口映射逐条对照 <https://egernapp.com/zh-CN/docs/javascript-api>（2026-12-10 抓取）：

| Surge | Egern | 依据 |
| --- | --- | --- |
| `$request.body` / `$response.body` | `ctx.request/response.arrayBuffer()` → `Uint8Array` | 文档：body 是 `ReadableStream`，**只能消费一次** |
| `$done({body})` | 返回 `{ body }`（`Uint8Array` / `string` 均可） | 文档：返回值 `body: string \| Uint8Array \| Object` |
| `$done({response:{...}})` | `ctx.respond({status, headers, body})` | 文档：`ctx.respond(response)` |
| `$done({headers})` | 返回 `{ headers }`（`Headers` 对象，按差异 set/delete） | 文档：返回值 `headers: Headers \| Object` |
| `$persistentStore.read/write` | `ctx.storage.get/set/delete`（写 `null` = 删除） | 文档：`ctx.storage` 四个方法 |
| `$httpClient.get/post/…` | `ctx.http.*`，`timeout` 由秒换算成**毫秒** | 文档：`options.timeout` 单位毫秒 |

**关键处理：body 已读走就必须还回去。** 适配层在入口先把 body 读成 `Uint8Array`，而 Egern 的 body
**响应体回写兜底**：Egern 的 body 流只能消费一次。适配层读取原始字节后，若上游未修改 body（包括 `$done({})`、仅修改 headers 或仅修改 status），就显式回写原字节，避免遗漏返回字段时丢失正文。测试覆盖 `log_event` 请求的 headers-only 分支，以及原样响应和二进制改写响应。

YAML 侧的三处字段修正（全部以官方 `scriptings` / `rules` 文档为准）：

- `timeout`：请求脚本 15 秒、响应脚本 30 秒、`dual-subs` 90 秒（文档：单位秒，默认 10，上限 600）。
- `max_size`：读 body 的脚本显式写成 `20971520`（20 MiB）。文档只写了「字节数，默认 1 MiB」，
  未定义负值；上游的 `-1` 不再沿用。
- `protocol`：`UDP` → `udp`（文档取值只有 `tcp/udp/http/https/quic/stun`，全小写）。

`url_rewrites` 的 4 条 timedtext 规则保留 `subtype=Translate`，并从 URL 中移除 `tlang`。双语字幕脚本的目标语言固定为简体中文（`zh-CN`），不再按播放器传入语言或历史目标语言分支，因此重写无需额外添加 `tlx`。

**尚未真机验证（如实标注）**：`dual-subs` 在 `http_response` 中发起的 `https://translate.googleapis.com` 请求是否始终可用；Egern 的 `Headers` 枚举能力（适配层已按 `get/getAll/has` 回探常见头名兜底）。

### Shorts 应用推广广告卡：真机定位与剥离（本仓库补丁）

竖屏里「赞助商广告 + 下载按钮」那种应用推广卡，**不在** `reel_watch_sequence` 的 `adClientParams.isAd`
条目里——上游的 `removeShortsAds()` 只认 `isAd`，对这类广告完全无效（上游 `IBL3ND/js` 最新版同样如此）。

2026-12-17 用只读探针（`diag/youtube-shorts-probe/`）在 YouTube iOS 官方 App 上取到真样本：

| 响应 | 体量 | 顶层骨架 | 结论 |
| --- | --- | --- | --- |
| 广告那条 `reel/reel_item_watch` | 171 KB | `1[6,6,6,6,34] 3[1001] 4[1,2,4,9,10,11,15,21] 7:0 10[...] 12:0 21[...] 777[...]` | **有顶层 field 4**，其下 `4.9.{1,3,4,5,13,15}.3{1=1}` 是 adClientParams 形状 |
| 正常短片的 `reel_item_watch` | 86–96 KB | `1[...] 3[...] 7:0 10[...] 12:0` | **没有 field 4** |

因此修法是：接管 `reel/reel_item_watch`，**只丢顶层 field 4**，其余字段逐字节保留。
因为正常响应根本没有该字段（多次抓包一致），剥离不影响正常播放；有 4 才剥、没有就原样放行。

实现落在适配层（`ADAPTER_PRE`，不碰上游正文）：

- `__stripShortsAdCard(bytes)`：wire 级解析，丢掉 `no === 4` 的 length-delimited 字段；
  遇到未知 wire type、长度越界、非 protobuf（JSON 以 `{` / `[` 开头）一律**整包原样返回**，宁可不剥也不碰坏。
- `__tryShortsAdCard()`：仅在 `reel_item_watch` 响应上生效，命中即 `finish({ body })` 并跳过上游（上游没有该路由）。
- `youtube.single.response` 的 `match` 追加 `reel\/reel_item_watch`；`_assert_match()` 把它列进必检路由，
  上游哪天改结构会直接失败而不是静默失效。
- 回归：`node rules/youtube/test-shorts-adcard.mjs`（7 例：剥离、正常不碰、别的路由不碰、畸形输入、
  JSON 放行 ×2、幂等），已接入 `scripts/check_all.sh`。
- 性能：700 KB 响应剥离约 11–18 ms（预热后），实际广告响应 171 KB 约 4 ms。

**真机反馈（2026-12-17）**：用户确认启用后竖屏广告卡消失。

#### 2026-12-19 追加：信息流里的「广告条目」（command field 394709859）

12-19 起竖屏又出广告，探针（v6）抓到新载体：广告在 `reel_watch_sequence` 的条目里，
但**不用 `reelWatchEndpoint`**（`noEP`），而是 `entry.command` 里带 **field 394709859**（wire 2）：

```
n=13 种类=2
A×10 [e[1,3] ep[1,4,5,8,11,23,24,26,31,39,48,51,53,55,58,79857908]]  ← 正常
B×3  [e[1,3] noEP !CN] idx=1/4/7
   ↳ cmd[2:2,394709859:2]                                            ← 广告位（均匀插播）
B 组不含 adClientParams.isAd，上游 removeShortsAds 完全碰不到。
```

修法：适配层在调用上游之前按字节过滤 `reel_watch_sequence`——**只删 command 里带
`394709859` 的顶层 field 2 条目**，其余条目逐字节保留（不过滤时原样放行、绝不重编码）。
过滤后的 body 再交给上游（`isAd` 条目仍由 `removeShortsAds` 删）。

**结构兜底**：不依赖字段号——凡是没有 `reelWatchEndpoint`（139608561）且含「赞助 / 广告 /
Sponsored」文案的条目也删（正常条目必有 `reelWatchEndpoint`，无该字段又带广告文案的只可能是
广告位）。YouTube 下次把 `394709859` 改名，这条仍能接住。

回归：`test-shorts-adcard.mjs` 新增 7 例（删该条目且正常条目逐字节保留 / 换字段号但带文案也被删 /
无文案的未知条目保留 / 无广告条目原样返回 / isAd 旧载体仍被删 / 两种同时出现都被删 / JSON 不动）。

#### 兜底识别（开关 `shortsAdFallback`，默认关闭）

已知字段 4 依赖一个观测；YouTube 若把广告载荷挪到别的字段号，主规则会**静默失效**（广告回来但不报错）。
打开该开关后，`reel_item_watch` 响应里若**没有**顶层 field 4，会再按「形状」找一次：

- 形状：子树里出现 ≥3 处「子消息恰好是 `{1: varint 1}`」的结构
  （真机广告响应里是 `4.9.{1,3,4,5,13,15}.3` 共 6 处，正常短片为 0）；
- 体积：整包 ≥120 KB 且候选字段 ≥32 KiB（正常短片响应 86–96 KB，天然不进入兜底）；
- 只剥**命中且最大的那一个**顶层字段，其余原样；已有 field 4 时不叠加兜底。

这是启发式，宁可漏也不误伤，所以默认关闭、失败也不影响主规则。回归见 `test-shorts-adcard.mjs`
（12 例，含「默认关不动 / 打开才剥 / 无形状不剥 / 未达体积门槛不剥 / 有 field 4 不叠加」）。

### 普通视频贴片广告：next 顶层 field 37（2026-12-20）

探针（`diag/youtube-player-probe` v5）确认：iOS App 播放普通视频时**不请求 `/v1/player`**，
广告信息落在 `/v1/next` 响应**顶层 field 37**（约 40 KB）。真机对照（同秒、同一界面）：

```
带广告 next：tf 1(5987) 13(33) 14(9802) 15(48844) 26(67) 37(41916) 42(97497) 47:0 777(18797)
             SK 37>[253885845(41908)]
无广告 next：tf 1(5987) 13(33) 14(6972) 15(16590) 26(67) 42(114771) 47:0 777(6183)   ← 没有 37
```

处理：适配层在调用上游之前，对 `next` 响应**只丢顶层 field 37**，其余字段逐字节保留；
没有 37 就原样放行（不重编码），JSON 响应一律不动。
回归：`node rules/youtube/test-next-adfield.mjs`（5 例，已接入 `check_all.sh`）。

「OAD 规则」一条：同日实测 `videoplayback` 无 `oad`、`oad=5500` 只出现在被放行的
`initplayback` 起播握手上——**没有**加宽 OAD 规则。

### OAD 规则：唯一一处生成期特例（宽匹配 + 排除 initplayback 起播握手 + 空 404）

上游 9 条改写里的第二条是针对 `googlevideo.com` 的 OAD 广告请求（上游 `f1987457` 一代为
`(?!(dclk_video_ads|videoplayback\?)).+&oad` + 空体 `respond` 404；更早的 `bd717c54` 一代为
`(?!(dclk_video_ads|videoplayback\?|initplayback)).+&oad` + 空体 `respond` 404，`6cb7c889` 一代
为 `.+&oad` + 空体 `respond` 200；这几份已知字面量都认，见 `sync.py` 的 `OAD_UPSTREAM_MATCHES`）。

它**不走**通用映射，由 `sync.py` 的 `convert_rewrites()` 做**唯一一处**特例变换，落地成用户认可的
折中测试版（本地 `/var/minis/workspace/youtube-oad-hybrid-test.yaml`）里那两行，生成物现在就是：

```yaml
- match: ^https?:\/\/[\w-]+\.googlevideo\.com\/(?!(dclk_video_ads|videoplayback\?|initplayback\?)).+&oad
  location: http://reject/
```

即**宽匹配 + 只排除 `initplayback` 起播握手 + `http://reject/` 空 404 响应**：

1. 匹配沿用上游宽写法：不要求参数边界（`&oad` 子串即可，因此 `&oadd=` 也命中），只排除
   `dclk_video_ads` 探针、纯 `videoplayback?` 分片，以及 **`initplayback?...` 起播握手**；
2. 拒绝方式用 `http://reject/`（空 404 响应），不再用 `http://reject-video/`（空 MP4）、也不用
   `http://reject-200/`（200 空体）。

**为什么是这个折中（如实记录用户真机反馈的三种做法与各自取舍）**：

| 做法 | 用户真机反馈 |
| --- | --- |
| 窄匹配（排除 `videoplayback`/`initplayback`、要求参数边界 `[?&]oad(?:=|&|$)`）+ `http://reject-video/` 空 MP4 | 起播流畅，但**窄匹配会漏广告**（排除项与参数边界放过一部分 OAD 变体） |
| 纯宽匹配（`(?!(dclk_video_ads|videoplayback\?)).+&oad`）+ `http://reject/` 空 404 | 广告拦得干净，但**起播会卡**（起播握手的 `initplayback?...&oad` 被一并砍掉） |
| 本组合：宽匹配 + 仅排除 `initplayback?...` 起播握手 + 空 404 | 用户对折中测试版反馈「不错」，广告不漏、起播不卡，故正式模块即此写法 |

**仍存在的取舍（如实标注，可回退）**：排除项只认 `initplayback?` 这一种起播握手写法，若 YouTube 日后
换起播路径名（或把 oad 挂到 `videoplayback?` 上的广告变体），宽匹配仍可能各自漏/误伤。回退办法：改
`sync.py` 的 `OAD_MATCH` / `OAD_LOCATION`（窄匹配写法见本文件 git 历史 `3e940d7`，纯宽匹配见 `9e6b46b`），
并同步改 `_assert_oad()` 的正负样本、本节文字与 `youtube.yaml` 头部注释，然后重新生成。
其它 3 条空体 `respond` 200 规则（`api/stats/ads`、`pagead|ptracking`、`api/stats/qoe?adcontext` 等）
仍是 `http://reject-200/`，本特例不影响它们。

**防漂移**：上游那条规则必须逐字等于 `OAD_UPSTREAM_MATCHES` 里的**已知字面量**、动作是对应的空体
`respond` 200/404，且条数恰好 1；否则 `sync.py` 非零退出、**不写任何文件**（未知形状绝不写盘）。
生成后 `_assert_oad()` 断言输出正则/location 与上面逐字一致（`location` 必须是 `http://reject/`、不带
`status_code`），并按折中版语义回归正负样本：普通 `&oad`（`?x=1&oad=1` / `&oad` / `&oad&` / `&yt=1&oad=9`）、
`&oadd=` 必须命中；`initplayback?...&oad`（起播握手）、`dclk_video_ads?`、纯 `videoplayback?`（即使带 oad）、
非 `googlevideo` 主机、`&load=` 必须不命中；并额外断言「纯宽匹配确实会命中 `initplayback` 上的 oad」——
那正是起播卡的点，折中版必须排除它。

## 自动跟随上游（不需要手改任何 SHA）

每日 GitHub Actions（`sync-youtube`，cron `47 5 * * *` UTC）执行 `rules/youtube/sync.py`：

1. 无认证 REST 读取 `IBL3ND/module` 与 `IBL3ND/js` 的 `commits/main`，解析各自 **main 的最新提交**；
   `GITHUB_TOKEN` 只用于提升 API 速率上限，不落盘、不打印。
2. **同一个 run 每个仓库只锁定一个提交**，四个文件都从
   `https://raw.githubusercontent.com/<repo>/<resolved_sha>/<path>` 读取，
   因此不会出现「YAML 来自 A 提交、脚本来自 B 提交」的版本混合。
3. 逐文件算 sha256，写入 `rules/youtube/SOURCE.lock`（repo / commit / path / sha256 / bytes，
   外加生成物自身的 sha256 与派生计数）。上游一变，锁文件与生成物在同一提交里一起变，
   `git log -p rules/youtube/SOURCE.lock` 就是完整的升级审计记录。
4. 全部门禁（API / 下载 / YAML 结构 / schema / 静态扫描 / 自检断言）通过才写盘；
   任一失败即非零退出、**不覆盖**上一版生成物。下载回来的上游 JS 只做哈希与文本拼装，**从不执行**。
5. 上游 `main` 没有新提交时，生成物与 `SOURCE.lock` 都不变，工作流不提交。有新提交时锁**一定会变**
   （`SOURCE.lock` 记录最新 commit 与 `committed_at`），所以即使该提交**没有改动这四个目标文件**，
   也会触发一次审计提交；此时四个目标文件的 sha256 均不变，`sync.py` 的转换结果与模块配置
   （开关 / 规则 / 改写 / 脚本正文）**完全不变**，唯一差异是生成物注释里记录的 commit 短 SHA 跟着刷新。
   判断「上游行为是否真的变了」看 `SOURCE.lock` 的 `files[].sha256`，不要看 commit 号。

需要复现某一次同步（离线排障）时可显式锁 SHA：
`python3 rules/youtube/sync.py --rev IBL3ND/module=<40位sha> --rev IBL3ND/js=<40位sha>`
—— 这是唯一的手工入口，日常与 CI 都不需要它。

## 来源证据（区分直接上游与原始来源）

| 层 | 仓库 | 证据 |
| --- | --- | --- |
| 直接上游 | `IBL3ND/module` · `Egern-YouTube.yaml` | 本模块的结构、规则、改写、脚本清单、MITM 均出自此文件；仓库无 LICENSE 文件。每次同步解析其 `main` 最新提交，**当前 commit 与 sha256 见 `SOURCE.lock`** |
| 脚本上游 | `IBL3ND/js` · `youtube-request.js` / `youtube-response.js` / `YT-CC-ASR-Auto.js` | 上游 YAML 的 `script_url` 指向该仓库 `main`；本模块每次同步解析 `IBL3ND/js` 的 `main` 最新提交，与 YAML 在**同一个 run 内锁定同两个 commit**，逐文件哈希见 `SOURCE.lock` |
| 原始来源（声明的） | `gholts/surge` `modules/youtube-enhance.sgmodule` | 该文件头写明 `#!desc=... Based on Maasea's code (Apache-2.0).`；脚本路径 `scripts/youtube/{request,response,ump,key}.js`。IBL3ND 的脚本名/URL 匹配/`$argument` 键名（`blockUpload`、`blockShorts`、`blockGames`…）与 gholts 版同名同构，属同一血脉的重打包+扩展（未逐行 diff，脚本体量 12.9K vs 5.9K、130K vs 77K） |
| 原始来源（许可） | `Maasea/sgmodule`（`LICENSE` = Apache-2.0） | gholts 自述基于 Maasea 代码；Maasea 仓库根 `LICENSE` 为 Apache License 2.0 原文 |

结论（只写可从现有证据核实的事实）：

- `IBL3ND/module` 的 `Egern-YouTube.yaml` **不是**独立原创：它与 gholts/Surge 版 YouTube Enhance
  同名同构（脚本名、URL 匹配、`$argument` 键名一致），属同一血脉上的重打包 + 扩展（未逐行 diff）。
- `Maasea/sgmodule` 仓库根有 Apache-2.0 `LICENSE` 原文；`gholts/surge` 该模块文件头自述
  `Based on Maasea's code (Apache-2.0)`；`IBL3ND/module` 与 `IBL3ND/js` **两仓均无 LICENSE 文件**。

不可从上述证据推出的结论：IBL3ND 对其增量 / 重打包代码是否取得 Apache-2.0 授权、或另行选择了其它条款，
**本仓库无法独立确认**（照抄上游 LICENSE 文本 ≠ 上游已授权该再分发）。因此**本模块的整体再分发许可
状态待权利人确认**，本目录不整体声明为 Apache-2.0：

- 同目录 `LICENSE` 保留为链条上可核实的 **Maasea Apache-2.0 原文**，作为原始许可文本与署名依据，
  不代表本目录整体已获 Apache-2.0 授权；
- 同目录 `NOTICE` 保留分层署名、来源 repo / commit / 逐文件 sha256（见 `SOURCE.lock`）与改动说明，
  供审计与权利人核对；
- 风险：若 IBL3ND 的增量部分未获 Apache-2.0 授权或另附条件，本目录的再分发可能超出上游许可范围。
  IBL3ND / gholts / Maasea 任一权利人提出异议，删除 `rules/youtube/` 即可，不影响仓库其他模块
  （已发布的文件不擅自删除，等权利人表态或逐案处理）。

## 安全核查

- 三个脚本的静态扫描（`sync.py` 每次生成都跑）：无 `eval` / `new Function` /
  `XMLHttpRequest`；唯一出站主机是 `translate.googleapis.com`（字幕翻译功能本身），
  没有新增外联、没有上传凭据的代码路径。这里的「去广告 / 隐藏入口」是用户本机的个人过滤，
  不属于攻击或漏洞利用，可以迁移。
- 同步工作流**不执行**下载回来的上游 JS：只做哈希校验 + 文本拼装 + 静态扫描（纯 Python），
  生成物才进入仓库；任何校验失败即非零退出、不写文件，上一版保留。

## 上游新脚本的处置（skip 白名单）

上游偶尔会新增脚本。`sync.py` 对**未登记**的上游脚本一律硬失败（不写盘、CI 报警），避免静默漏功能或写入未知内容。
要"不移植但放行"，只能显式加进 `SKIP_UPSTREAM_SCRIPTS`（附原因），同步输出里的 `skip=[...]` 会列出被跳过的脚本：

| 脚本 | 加入时间 | 原因 |
| --- | --- | --- |
| `youtube-chip.js` | 2026-12-23 | 上游新增「顶部标签自定义」（隐藏/改文字，10 个新开关），本仓库暂不移植；不影响去广告 |

## 已知限制

- 依赖 YouTube 内部 protobuf 接口（`youtubei/v1/*`），YouTube 改协议后上游需跟进；
  本仓库只做「解析 main → 按锁定的 SHA 拉取 → 原生化」，上游不更新则生成物不变（幂等）。
- `nativeDownload` 仍是实验性的：未设置画质时按 720p，服务器端限制可能仍生效。
- Shorts 广告剥离依赖「广告卡数据在 `reel_item_watch` 顶层 field 4、正常响应没有 4」这一观测；
  YouTube 若把广告卡挪到别的字段或改由信息流下发，需要按 `diag/youtube-shorts-probe` 重新取样本再改。
  另：`reel_watch_sequence` 里偶见 `noEP + 含「赞助」字样`的少数派条目，目前**不处理**（未证实是广告）。
- 字幕翻译会把字幕文本发给 `translate.googleapis.com`（上游行为，未改动）。
- 静态校验通过 ≠ 真机可用；本模块未做整模块真机回归（无设备）。已获得的真机反馈只有 OAD 规则这一项：
  「窄匹配 + 空 MP4」起播流畅但漏广告、「纯宽匹配 + 空 404」广告干净但起播卡，最终落地用户认可的折中
  组合（宽匹配 + 仅排除 `initplayback` 起播握手 + 空 404）。其余开关/脚本仍未真机验证。
- `youtube.single.response` 保留上游 `match`，包含 `youtubei/v1/next`，恢复 `next` 响应进入去广告/UI 处理脚本；
  `player`、`browse`、`guide`、`log_event` 等其他路径保持不变。生成器对 `next` 正例及无关主机/路径反例做断言，
  防止每日同步再次裁掉该路径；上游脚本正文未改，实际处理效果与开关仍取决于上游实现，尚未真机验证。

## 复跑与验收

```sh
python3 rules/youtube/sync.py --check   # 只校验不写盘：上游哈希、转换、静态扫描
python3 rules/youtube/sync.py           # 重新生成 youtube.yaml + 3 个 bundle（无变化则不写）
sh scripts/check_all.sh                 # 全仓门禁（含 YAML/字段/链接校验）
node rules/youtube/test-toggles.mjs     # 开关默认关 + 开关桥行为（离线，无网络）
```

`--check` 输出示例（本文件生成时的真实输出）：

```
{"upstream": {"IBL3ND/js": "aa76cd9b", "IBL3ND/module": "6cb7c889"},
 "upstream_full": {"IBL3ND/js": "aa76cd9b4a323b55efa51b8cfe94d92a3dd20126",
                   "IBL3ND/module": "6cb7c889ed43e83adea8e33310ebf3c13f9d7c46"},
 "toggles": 8, "url_rewrites": 9, "scriptings": 9,
 "bundles": ["youtube-dual-subs.js", "youtube-request.js", "youtube-response.js"],
 "changed": [], "check": true}
```

上游升级：**不需要手改任何 SHA** —— 每日 cron 解析两条 `main` 的最新提交，`SOURCE.lock` 与生成物
在同一提交里一起更新。若 `--check` 报 `changed` 非空而你没改 `sync.py`，说明上游确实动了：
看 `git diff rules/youtube/SOURCE.lock` 里的 commit 从 X 到 Y 即可；不要手改生成物。
