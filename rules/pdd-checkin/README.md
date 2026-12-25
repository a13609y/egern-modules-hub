# 拼多多打卡（自动获取 CK）

拼多多百亿补贴会员打卡（积分签到）+ 百亿补贴消费券「点亮」浏览任务的 Egern 原生模块。打开过一次打卡页 / 消费券页后自动捕获登录 CK 与活动入口参数，之后每天定时自动打卡、自动点亮。除了抓请求头，还会捕获**响应 Set-Cookie** 和打卡接口响应里的 Set-Cookie 来给 CK 续期保活。

- 上游 QX 脚本：[ZenmoFeiShi/Qx · pdddk.snippet / pdddk.js v1.2.0](https://github.com/ZenmoFeiShi/Qx)（作者 TG@ZenMoFiShi）
- 本模块：把上游改成 Egern 原生写法（`export default async function (ctx)` + `ctx.request` / `ctx.http` / `ctx.storage` / `ctx.notify`，不再是 `$task.fetch` / `$prefs` / `$notify`），并把可调项做成模板参数（抓包脚本自身超时固定 10 秒）。
- 目标客户端：Egern 2.21.0 及以上（原生 `ctx` 脚本接口；不会使用 `rewrites` / 旧式脚本引擎）。

## 订阅地址

```text
https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/rules/pdd-checkin/pdd-checkin.yaml
```

## 安装

1. Egern → 工具 → 模块 → `+` → 粘贴上面的地址 → 保存并启用。
2. 模块带 `mitm.hostnames`（`m.pinduoduo.net`、`api.pinduoduo.com`、`mobile.yangkeduo.com`）。如果证书还没装过：Egern → 工具 → 证书 → 安装证书 → 到 iOS 设置 → 通用 → 关于本机 → 证书信任设置里打开对 Egern 的完全信任。
3. 打开拼多多（或微信里的拼多多小程序）→ 进「百亿补贴 → 会员 / 打卡页」一次，随便点几个页面。捕获成功会弹通知「拼多多打卡 · CK 获取成功」。
   想用「消费券点亮」的话，再进一次「百亿补贴 → 消费券页（xbrand_special_sale）/ 点亮活动页（brand_activity_subsidy）」，让抓包脚本把 `encrypt_access_from` / `access_from` / 活动页地址记下来（点亮接口需要这些入口参数；没抓到时会尝试从记录的活动页自动刷新，仍缺则会通知提示去打开消费券页）。
4. 之后每天按 `CRON`（默认 08:00）自动打卡 + 点亮；也可以到 Egern → 工具 → 脚本 → 找到「拼多多自动打卡」手动运行一次。

> 没弹「CK 获取成功」：确认模块已启用、MITM 证书已信任，然后重新进一次打卡页；如果之前抓到过旧 CK，之后 token 变化会弹「CK 已更新」（60 秒内最多弹一次，凭证照常更新）。

## 模板参数（模块设置页可改）

YAML 里所有可变项都通过 `compat_arguments` + `{{{参数名}}}` 占位做成模板参数：默认值写在 YAML，订阅时在模块引用里用 `compat_arguments` 覆盖，或在 Egern 的模块设置页里直接改（由 `compat_arguments_schema` 生成开关/输入框/数字框）。参数值会同时传给脚本 env。

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `CAPTURE_DISABLED` | `false` | 开启 = 停用 CK 捕获脚本（不再监听拼多多请求）；已保存的 CK 仍可用于打卡。 |
| `NOTIFY_CAPTURE` | `true` | 首次捕获 / 更新 CK 时是否通知。普通 token 变化 60 秒内只通知一次；补全成 token+uid 的「CK 获取成功」不受节流。 |
| `CHECKIN_DISABLED` | `false` | 开启 = 停用定时任务（打卡和点亮一起停用），只保留 CK 捕获。 |
| `LIGHT_DISABLED` | `false` | 开启 = 打卡后不执行消费券「点亮」浏览任务。 |
| `NOTIFY_LIGHT` | `true` | 点亮结果 / 缺少入口参数等点亮通知是否弹出。 |
| `LIGHT_MAX_WAIT` | `55` | 点亮浏览任务等待上限（秒，5–180）；实际还受任务剩余时间限制。 |
| `CRON` | `0 8 * * *` | 打卡 / 点亮定时（支持 5 段或 6 段 cron）。当天已成功打卡时后续触发会跳过打卡（仍会跑点亮）；当天失败/未确认时再触发会重试（想自动补跑可写 `0,30 8 * * *`）。 |
| `RUN_TIMEOUT` | `180` | 脚本内部运行预算（秒，5–600 自动 clamp）。打卡 + 点亮浏览（最多 55 秒）都要装在这段时间里；脚本会按它留 2 秒余量、收紧请求超时与等待时间。YAML 里 Egern 调度 `timeout` 固定写 600 兜底，不再用占位符填。 |
| `REQUEST_TIMEOUT` | `20` | 单次接口请求超时上限（秒，5–120）；实际生效值不会超过任务剩余时间。 |
| `NOTIFY_CHECKIN` | `true` | 打卡结果是否通知。 |
| `POLICY` | 空 | 打卡请求的出口策略 / 策略组名（如 `DIRECT`、`Proxy` 或你的策略组名）。留空 = 跟随默认。 |
| `DEFAULT_UA` | iPhone Safari UA | 还没抓到真实 UA 时的兜底 `User-Agent`。 |
| `PAGE_URL` | 打卡页地址 | 还没抓到真实 Referer 时的兜底 `Referer`。 |

示例：订阅时在模块引用里覆盖（`0 8 * * *` 改成每天 07:30、出口强制走 `DIRECT`）：

```yaml
modules:
  - url: https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/rules/pdd-checkin/pdd-checkin.yaml
    compat_arguments:
      CRON: "30 7 * * *"
      POLICY: "DIRECT"
```

> 注意：Egern 的占位替换是纯文本替换，字符串参数值里不要放英文双引号 `"`、反斜杠 `\` 或换行，否则会破坏 YAML 引号。

> 从旧版升级：`RUN_TIMEOUT` 默认值已从 120 提到 180。如果之前在设置页保存过 120，升级后可能仍保留 120（点亮最多等 55 秒时预算偏紧），建议到设置页确认改成 180。

## 工作原理

- **CK 捕获 + 保活**（`pdd-checkin-capture.js`，同时挂 `http_request` 和 `http_response`）：
  只读请求头 / 响应头，不改请求也不改响应（返回 `undefined` 原样放行）。只抓到 token 还没抓到 `pdd_user_id` 时通知「CK 已捕获（待补全）」，两者都齐了（或后续请求补全）才通知「CK 获取成功」。打开 App 时很多请求会同时刷新登录态，普通 token 变化通知有 60 秒节流（state `lastCapNotifyAt`），同一分钟内只弹一条「CK 已更新」，凭证仍照常写回；「CK 获取成功」不受节流。匹配以下三类 URL：

  ```text
  ^https://m.pinduoduo.net/
  ^https://api.pinduoduo.com/api/
  ^https://mobile.yangkeduo.com/
  ```

  从请求里合并保存：Cookie、`accesstoken` 请求头 / Cookie 里的 `PDDAccessToken`、`pdduid`（url 参数或 Cookie 的 `pdd_user_id`）、`pdd_user_uin`、`anti-token`（长度 ≥ 20 才收）、非 api 域名的手机 `User-Agent`、打卡页 `Referer`，以及上游 v1.2.0 新增的：`ETag`（请求头或 Cookie）、`access_from`（url 参数）、点亮活动页 `bsPageUrl`（`brand_activity_subsidy.html` 且带 `home_rec_goods`）、消费券页 `lightEncrypt` / `lightAccessFrom`（`xbrand_special_sale` 页面的 `encrypt_access_from` / `access_from`）与 `lightPageSeenAt`。全部存在 `ctx.storage` 的 `pdd_qx_state_v1`（JSON）。
  **Cookie 保活**：同脚本的 `http_response` 会读取拼多多响应的 `Set-Cookie`，把新值合并回 `cookies`（`PDDAccessToken` 变化时同步更新 `token`，`pdd_user_id` / `pdd_user_uin` 同步回 `uid` / `uin`；空值 / `Max-Age<=0` / `Expires` 过去时间都按删除处理，token 只删不设空）；`api.pinduoduo.com` 的响应只认 `PDDAccessToken`，其它 Cookie 不混进网页 Cookie 罐。吸收前会校验账号归属：请求 url 的 `pdduid` 或 Cookie 的 `pdd_user_id` 要和当前 `uid` 一致（没有 uid 时用 `accesstoken` 对当前 token），不一致整份跳过，避免旧账号延迟响应/分享页响应覆盖当前账号 token。登录凭证（`PDDAccessToken` / `pdd_user_id` / `pdd_user_uin`）还要求请求带 `accesstoken` 头且等于当前 token（或本地还没 token 的首次建立）才接受——**拼多多通知/落地页这种只有 Cookie、没有 `accesstoken` 头的响应只合并普通 Cookie，不会覆盖能用于点亮的 token**。另外 **`/api/.../message/`（例如 `api.pinduoduo.com/api/rainbow/message/sync`，拼多多消息/通知同步接口）和 `notification` / `notify` 路径不参与抓包**：请求头和响应 Set-Cookie 都跳过，消息/通知 Cookie 不会污染可用于点亮的 CK。定时打卡（`pdd-checkin.js`）每次请求的响应头也会做同样处理（要求状态里的 uid 未被切换、token 未被抓包期间更新，否则跳过），GET 活动页刷新 `encrypt_access_from` 的响应也会吸收；如果拼多多在打卡接口响应里续期登录 Cookie，cron 自己就能续上。`api.pinduoduo.com` 的请求 Cookie 不再合并进状态（打卡只读 `cookies`，`apiCookies` 已废弃；旧状态里的 `apiCookies` 会在下次抓包时清掉）。切换账号判定要有佐证：Cookie 的 `pdd_user_id` 变了，或 url 的 `pdduid` 变了且带新的 `accesstoken`（Cookie 里没有相反的 uid）；确认切号后会清空旧账号的 token / Cookie / uin / anti-token / 活动入口 / 上次打卡状态，再按本次请求重建（没有 accesstoken 头时也会从 Cookie 里的新 `PDDAccessToken` 补 token），避免新旧账号凭证混用；仅 url 带别人的 `pdduid`（分享/助力链接）不会误清。
- **定时打卡**（`pdd-checkin.js`，`schedule`）：
  1. 无 CK / CK 不完整 → 通知提醒去打开打卡页。
  2. `POST /brand-burberry/bybt_point/index` 查状态（`access_from=home`、`isPostRisk=true`）。
  3. 已打卡 / 今天是打卡抽奖日 / 暂不可打卡 → 只通知，不再发签到请求；抽奖日**不自动抽奖**。已打卡判定优先于抽奖日（抽奖日当天已签到会报「今日已打卡」而不是「抽奖日跳过」）。
  4. 可打卡 → `POST /brand-burberry/bybt_point/manual_sign`（`is_draw=false`），成功后等 1 秒复查 `index`，通知里带 toast、积分变化、本周已签天数（`signInStatus` 实测是本周已签、周一重置，不是跨周连续打卡）。复查状态不是 `signed`（例如仍显示可打卡）或复查请求没完成（网络失败 / 剩余时间不足）时不报成功、写 `lastResult=unconfirmed` 并通知「打卡结果待确认」；下一轮触发会继续复查，不会被当天静默跳过。
  5. 失效码（40001 / 40003 / 43058）→ 通知「CK 已失效」；风控码（54001 / 54002 / 54003 / 43042 / 10018）或文案含「风控/验证/拦截/频繁/异常/anti」→ 通知「打卡被风控」；响应只有非 0 `error_code`、没有 `success:false` 的失败也按失败处理（`error_code:0` 不算失败）。
  6. 当天已成功（`lastRunDate=今天` 且 `lastResult=signed`）时签到阶段静默跳过（仍会执行点亮）；`lastRunDate` / `lastResult` 写回前会重新读取状态，不会覆盖运行期间抓包脚本写入的新 CK。打卡阶段收到 CK 失效码时整轮结束、不再执行点亮。
- **消费券点亮**（同一 schedule 脚本，同步上游 v1.2.0）：
  1. 没有 CK 时静默跳过；`LIGHT_DISABLED` 开启也跳过。
  2. `POST /brand-sega/special-sale-coupon/index` 查点亮状态（`light_up_module.activity_status`）；缺 `encrypt_access_from` 而记录过活动页时会 GET 活动页自动提取；状态为设备限制（99）/需解锁（28）/未知（-1）时再刷新一次入口参数；设备限制（99）重试最多 2 次。
  3. 今日已点亮（22）静默；状态 20/23 且未集满 → `POST /brand-sega/light-up/start_task` 开始浏览任务（开始前要求剩余预算 ≥ 本次请求超时 + 12 秒，不够就不开始；开始后预算不够也会立即尝试 `end_task` 收尾，避免任务晾在半路）→ 若 `start_task` 未成功且记录过活动页 / 有入口参数，会刷新一次 `encrypt_access_from` 后重试一次（重试前也检查剩余预算，不够就不再开始） → 按其返回的 `taskDuration` 等待（默认上限 55 秒、且不超过任务剩余预算）→ `POST /brand-sega/light-up/end_task`（失败重试最多 3 次）→ 等 0.8 秒复查 `index`，通知里带 toast、本次浏览秒数、点亮进度 `current_num/target_num`，集满会提示去消费券页兑换。
  4. 状态表：20 可点亮 / 21 点亮中 / 22 今日已点亮 / 23 可点亮 / 24 已达标待兑换 / 25 点亮失败 / 26、27 已兑换 / 28、29 需解锁 / 30 版本不支持 / 40 待领券 / 41 补券中 / 99 设备限制。
  5. 状态 28/29 且没有入口参数 → 通知「缺少入口参数，请打开消费券页一次」；状态 99 无入口参数同理，有入口参数则提示设备限制；21 点亮中 / 25 点亮失败 / 28、29 需解锁 / 30 版本不支持等不可点亮状态也会在 `NOTIFY_LIGHT` 开启时通知；打卡阶段或点亮接口返回 CK 失效码（40001/40003/43058）会通知 CK 已失效（`NOTIFY_CHECKIN` 或启用点亮时的 `NOTIFY_LIGHT` 任一开着就发）。

## 已知限制

- 单账号：状态里只保存一套 CK（同一台设备上多个拼多多账号会互相覆盖）。
- CK 有效期由拼多多决定，失效后重新进一次打卡页即可自动捕获新的；旧版 QX 的 CK 笔记（`$prefs`）不会迁到 Egern，需要在 Egern 里重新抓一次。
- 打卡接口和字段随拼多多版本可能变化（上游就是逆向接口 + 启发式判断状态）；遇到「今日暂不可打卡 / 未知状态」先看通知里的字段，必要时对照上游更新。
- `signInStatus` 显示的是「本周已签天数」，不是跨周连续打卡总数：真机 12/19（六）1 天、12/20（日）2 天、12/21（一）又回到 1 天，与周重置一致。通知文案已按「本周已签」显示；如果要跨周连续天数，需要另抓 `index` 响应找对应字段。
- 抽奖日只跳过、不抽奖（与上游行为一致）。
- 点亮活动属于拼多多灰度/账号参与的玩法：账号没参与时接口可能不返回 `light_up_module`（通知「消费券点亮不可用」），设备限制（99）也只重试不走其它解法；这些判断都是上游 v1.2.0 的经验值，本仓库只做了离线模拟测试，真机行为以实际通知为准。
- 点亮会占任务时间（最多等待 `LIGHT_MAX_WAIT` 秒 + 请求重试）：默认 `RUN_TIMEOUT` 已从 120 提到 180；如果改小 `RUN_TIMEOUT`，脚本会按剩余预算缩短等待甚至跳过点亮。
- 凭证时效：Cookie 在请求侧仍是合并（只增不减，除非响应 `Set-Cookie` 明确删除或切换账号整份清空）；`antiToken` / `ETag` 没有保存时间戳也没有过期策略——这些是上游原样保留，缺少可靠的拼多多侧有效期数据，暂不瞎猜；`lightEncrypt` 增加了 `start_task` 失败后刷新重试一次，但整体仍依赖抓包/活动页刷新。
- **Cookie 3 天到期**：保活依赖拼多多服务端在响应里通过 `Set-Cookie` 续期。如果服务端不在打卡/点亮接口的响应里续期，只有打开拼多多 App / 打卡页时、带 `accesstoken` 头的请求响应才会把新 Cookie 抓回来——超过 3 天完全没打开过拼多多的话 CK 仍可能失效，需要重进一次打卡页。通知/落地页的 Cookie 只会更新普通 Cookie，不会覆盖登录 token（避免“通知 Cookie 点不了亮”把好 CK 顶掉）。这一点还没真机验证（需要跑到第 3-4 天看通知）。
- 打开拼多多 App 时页面会发出大量请求，匹配三个域名的每个请求/响应都会各跑一次抓包脚本，Egern 日志页刷屏是正常现象（右侧 0/1 是脚本 console.log 条数，不是错误）。短时间 token 在旧/新值间交替时，state 保留最后一个请求写入的 token；若下一轮定时打卡报 CK 失效，重新打开一次会员打卡页即可。
- 响应钩子匹配三个域名的响应（消息/通知路径除外；只看响应头、不读 body）；带 `Set-Cookie` 且值有变化时会整份写回 state。并发响应之间没有原子 CAS，极端情况下后写的同账号响应可能覆盖先写的值（通常是同一个账号的新值，风险低；切账号/换 token 已有归属校验兜底）。
- 日志已去掉 uid 明文和响应 body 截断，只记 uid 掩码与 body 长度；`lightPageSeenAt` 仍按上游记录但当前只写不读；`accessFrom` 仍会被任意页面的 `access_from` 参数覆盖（上游原样）。
- 21（点亮中）/ 25（点亮失败）等不可点亮状态在 `NOTIFY_LIGHT` 开启时每次 cron 触发都会通知；如果设了补跑 cron，同一天可能收到多次同类提示。
- 需要 MITM 才能读到 HTTPS 请求头；模块本身不写分流规则（不干扰你的策略 / DNS）。
