# 拼多多打卡（自动获取 CK）

拼多多百亿补贴会员打卡（积分签到）的 Egern 原生模块。打开过一次打卡页后自动捕获登录 CK，之后每天定时自动打卡。

- 上游 QX 脚本：[ZenmoFeiShi/Qx · pdddk.snippet / pdddk.js v1.0.0](https://github.com/ZenmoFeiShi/Qx)（作者 TG@ZenMoFiShi）
- 本模块：把上游改成 Egern 原生写法（`export default async function (ctx)` + `ctx.request` / `ctx.http` / `ctx.storage` / `ctx.notify`，不再是 `$task.fetch` / `$prefs` / `$notify`），并把可调项做成模板参数（抓包脚本自身超时固定 10 秒）。
- 目标客户端：Egern 2.21.0 及以上（原生 `ctx` 脚本接口；不会使用 `rewrites` / 旧式脚本引擎）。

## 订阅地址

```text
https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/rules/pdd-checkin/pdd-checkin.yaml
```

## 安装

1. Egern → 工具 → 模块 → `+` → 粘贴上面的地址 → 保存并启用。
2. 模块带 `mitm.hostnames`（`m.pinduoduo.net`、`api.pinduoduo.com`、`mobile.yangkeduo.com`）。如果证书还没装过：Egern → 工具 → 证书 → 安装证书 → 到 iOS 设置 → 通用 → 关于本机 → 证书信任设置里打开对 Egern 的完全信任。
3. 打开拼多多（或微信里的拼多多小程序）→ 进「百亿补贴 → 会员 / 打卡页」一次，随便点几个页面。
   捕获成功会弹通知「拼多多打卡 · CK 获取成功」。看到这条通知就说明 CK 已经存好了。
4. 之后每天按 `CRON`（默认 08:00）自动打卡；也可以到 Egern → 工具 → 脚本 → 找到「拼多多自动打卡」手动运行一次。

> 没弹「CK 获取成功」：确认模块已启用、MITM 证书已信任，然后重新进一次打卡页；如果之前抓到过旧 CK，之后每次 token 变化会弹「CK 已更新」。

## 模板参数（模块设置页可改）

YAML 里所有可变项都通过 `compat_arguments` + `{{{参数名}}}` 占位做成模板参数：默认值写在 YAML，订阅时在模块引用里用 `compat_arguments` 覆盖，或在 Egern 的模块设置页里直接改（由 `compat_arguments_schema` 生成开关/输入框/数字框）。参数值会同时传给脚本 env。

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `CAPTURE_DISABLED` | `false` | 开启 = 停用 CK 捕获脚本（不再监听拼多多请求）；已保存的 CK 仍可用于打卡。 |
| `NOTIFY_CAPTURE` | `true` | 首次捕获 / 更新 CK 时是否通知。 |
| `CHECKIN_DISABLED` | `false` | 开启 = 停用定时打卡任务，只保留 CK 捕获。 |
| `CRON` | `0 8 * * *` | 打卡定时（支持 5 段或 6 段 cron）。当天已成功打卡时后续触发静默跳过；当天失败/未确认时再触发会重试（想自动补跑可写 `0,30 8 * * *`）。 |
| `RUN_TIMEOUT` | `120` | 打卡脚本单次运行超时（秒，上限 600）。脚本会按它留 2 秒余量、把每次请求超时收紧到剩余时间以内，避免在复查前被掐断。 |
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

## 工作原理

- **CK 捕获**（`pdd-checkin-capture.js`，`http_request`）：
  只读请求头、不改请求（返回 `undefined` 原样放行）。只抓到 token 还没抓到 `pdd_user_id` 时通知「CK 已捕获（待补全）」，两者都齐了（或后续请求补全）才通知「CK 获取成功」。匹配以下三类 URL：

  ```text
  ^https://m.pinduoduo.net/
  ^https://api.pinduoduo.com/api/
  ^https://mobile.yangkeduo.com/
  ```

  从请求里合并保存：Cookie（`api.pinduoduo.com` 的单独存 `apiCookies`）、`accesstoken` 请求头 / Cookie 里的 `PDDAccessToken`、`pdduid`（url 参数或 Cookie 的 `pdd_user_id`）、`pdd_user_uin`、`anti-token`（长度 ≥ 20 才收）、非 api 域名的手机 `User-Agent`、打卡页 `Referer`。全部存在 `ctx.storage` 的 `pdd_qx_state_v1`（JSON）。
- **定时打卡**（`pdd-checkin.js`，`schedule`）：
  1. 无 CK / CK 不完整 → 通知提醒去打开打卡页。
  2. `POST /brand-burberry/bybt_point/index` 查状态（`access_from=home`、`isPostRisk=true`）。
  3. 已打卡 / 今天是打卡抽奖日 / 暂不可打卡 → 只通知，不再发签到请求；抽奖日**不自动抽奖**。
  4. 可打卡 → `POST /brand-burberry/bybt_point/manual_sign`（`is_draw=false`），成功后等 1 秒复查 `index`，通知里带 toast、积分变化、本周已签天数（`signInStatus` 实测是本周已签、周一重置，不是跨周连续打卡）。复查状态不是 `signed`（例如仍显示可打卡）或复查请求没完成（网络失败 / 剩余时间不足）时不报成功、写 `lastResult=unconfirmed` 并通知「打卡结果待确认」；下一轮触发会继续复查，不会被当天静默跳过。
  5. 失效码（40001 / 40003 / 43058）→ 通知「CK 已失效」；风控码（54001 / 54002 / 54003 / 43042 / 10018）或文案含「风控/验证/拦截/频繁/异常/anti」→ 通知「打卡被风控」；响应只有非 0 `error_code`、没有 `success:false` 的失败也按失败处理（`error_code:0` 不算失败）。
  6. 当天已成功（`lastRunDate=今天` 且 `lastResult=signed`）时再次触发会静默跳过；`lastRunDate` / `lastResult` 写回前会重新读取状态，不会覆盖运行期间抓包脚本写入的新 CK。

## 已知限制

- 单账号：状态里只保存一套 CK（同一台设备上多个拼多多账号会互相覆盖）。
- CK 有效期由拼多多决定，失效后重新进一次打卡页即可自动捕获新的；旧版 QX 的 CK 笔记（`$prefs`）不会迁到 Egern，需要在 Egern 里重新抓一次。
- 打卡接口和字段随拼多多版本可能变化（上游就是逆向接口 + 启发式判断状态）；遇到「今日暂不可打卡 / 未知状态」先看通知里的字段，必要时对照上游更新。
- `signInStatus` 显示的是「本周已签天数」，不是跨周连续打卡总数：真机 12/19（六）1 天、12/20（日）2 天、12/21（一）又回到 1 天，与周重置一致。通知文案已按「本周已签」显示；如果要跨周连续天数，需要另抓 `index` 响应找对应字段。
- 抽奖日只跳过、不抽奖（与上游行为一致）。
- 需要 MITM 才能读到 HTTPS 请求头；模块本身不写分流规则（不干扰你的策略 / DNS）。
