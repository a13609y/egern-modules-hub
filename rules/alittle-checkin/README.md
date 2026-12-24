# 一点点奶茶签到（自动获取 CK）

一点点奶茶（1点点 alittleTea+ 微信小程序）每日签到、自动补签、资料 100 积分、订阅保持 50 积分与分享积分任务的 Egern 原生模块。打开过一次小程序的「我的 / 签到」页面后自动捕获登录凭证，之后每天定时自动刷新 token 并执行任务。

- 上游 QX 脚本：[ZenmoFeiShi/Qx · alittle.snippet / alittle_sign.js v1.0.0](https://github.com/ZenmoFeiShi/Qx)（作者 TG@ZenMoFiShi）
- 本模块：把上游改成 Egern 原生写法（`export default async function (ctx)` + `ctx.request` / `ctx.http` / `ctx.storage` / `ctx.notify`，不再是 `$task.fetch` / `$prefs` / `$notify`），并把可调项做成 20 个模板参数。
- 目标客户端：Egern 2.21.0 及以上（原生 `ctx` 脚本接口；不使用 `rewrites` / 旧式脚本引擎）。

## 订阅地址

```text
https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/rules/alittle-checkin/alittle-checkin.yaml
```

## 安装

1. Egern → 工具 → 模块 → `+` → 粘贴上面的地址 → 保存并启用。
2. 模块带 `mitm.hostnames`（`crmapi.alittle-group.cn`）。如果证书还没装过：Egern → 工具 → 证书 → 安装证书 → 到 iOS 设置 → 通用 → 关于本机 → 证书信任设置里打开对 Egern 的完全信任。
3. 在微信里打开「1点点 alittleTea+」小程序 → 进「我的」或「签到」页一次。请求 URL 或请求体里带 `token` / `openid` / `unionid`，捕获成功会弹通知「一点点奶茶签到 · CK 已获取」。
4. 之后每天按 `CRON`（默认 08:38）自动执行；也可以到 Egern → 工具 → 脚本 → 找到「一点点奶茶自动签到」手动运行一次。

> 没弹「CK 已获取」：确认模块已启用、MITM 证书已信任，然后重新进一次小程序「我的」页；如果之前抓到过同一个 token，不会重复通知（同 token 只在变化时通知，且 60 秒内最多一次）。

## 抓取脚本（`alittle-checkin-capture.js`，`http_request`）

匹配 URL：`^https://crmapi[.]alittle-group[.]cn/`（`body_required: true`，需要读请求体）。只读请求，不修改、原样放行。

- 从 URL 查询参数取 `token` / `openid` / `unionid`；URL 没有 `token` 时再看请求体 JSON（POST 的 `token` / `openid` / `unionid`）。
- `token` 长度 ≥ 16 才收；`openid` / `unionid` 直接合并。
- `User-Agent`：Referer 含 `wxe87f500c8cef4c8a`（一点点奶茶小程序 appid）或 UA 含 `MicroMessenger` 才收。
- `Referer`：只收 `servicewechat.com` 的小程序页面地址。
- 凭证存在 `ctx.storage` 的 `alittle_qx_auth_v1`（JSON），只写本地、不发通知泄漏 token；日志只记 token 长度与 openid / unionid 有无。
- `token` 变化时通知（60 秒节流，时间戳记在 `alittle_qx_state_v1.lastCapNotify`）；`NOTIFY_CAPTURE=false` 时只写日志。

## 定时脚本（`alittle-checkin.js`，`schedule`）

全部是 `GET https://crmapi.alittle-group.cn/open?method=...&app_id=...&sign=MD5(...)`，签名算法与上游一致（参数按 key 排序拼接 + `&key=<上游内置 app key>` 做 MD5）。每次请求带 `Content-Type: application/json`、`User-Agent`、`Referer`（`credentials: "omit"`，不叠 Egern 的 cookie 罐），可选 `policy` 出口策略。

1. **刷新 CK**：有 `openid + unionid` 时先调 `crm.member.wechat.user.login` 换新 token；没有 `openid / unionid` 但有旧 token 时直接用旧 token。刷新失败且没有可用 token → 通知「CK 失效且刷新失败」。接口返回 `errCode=10004` 或 `errMsg=无效的token` 时自动刷新后重试一次。
2. **校验登录态**：`crm.member.detail` 查资料；失败 → 通知「登录态校验失败」；`is_member = 2` → 通知「非正式会员」并停止（先在小程序入会）。
3. **签到**：`crm.activity.sign.in.config` 查今日是否已签 → 已签只提示，否则调 `crm.activity.sign.in.sign` → 等 0.6 秒复查 `config`，汇总连签档位（`sign_3` / `sign_7` / `sign_10` / `sign_month`）是否新发放。
4. **自动补签**（`AUTO_RESIGN` 开）：`crm.activity.sign.in.list` 查本月月历，把本月早于今天且 `is_sgin=0` 的日子按「本周剩余补签次数 `week_count`」依次调 `sign`（带 `day`），只消耗已有次数、不自动下单；每次间隔 0.7 秒，最多补 `week_count` 天。
5. **资料 100 积分**（`AUTO_PROFILE` 开）：资料未完善（`is_perfect != 1` 且任务 `complete_data <= 0`）时调 `crm.member.perfect` 自动完善（昵称 / 性别 / 生日 / 省市区优先用账号已有资料，只有对应模板参数从默认值改成别的值才覆盖），再复查 `bonus` 是否 +100 / `is_bonus=1`。
6. **订阅保持 50 积分**：`crm.activity.msg.check50` → 返回 `is_sign=2` 时调 `crm.activity.msg.get50` 领取。
7. **分享积分**（`SHARE_TASK` 开）：`crm.activity.get.in.all` 拿活动 ID → 循环调 `crm.activity.share.integral`（`sn=pointlottery_<memberId>_<随机>`、`type=2`），每次后查 `detail` 看余额是否增加；余额不增或文案含「上限 / 最多 / 已达」就标记本周封顶；按周记录（ISO 周）在 `alittle_qx_state_v1.shareWeek`，每周上限 `SHARE_CAP` 默认 100，单次最多尝试 12 轮。
8. **收尾**：等 0.8 秒查最终 `detail`，算积分变动，发一条汇总通知（标题 `一点点奶茶签到 · 138****1111`，subtitle 是签到结果，body 每项一行），`lastRun / lastLines` 写入 state。

## 模板参数（20 个）

在模块引用里用 `compat_arguments` 覆盖，或直接在模块设置页（由 `compat_arguments_schema` 生成 UI）改。

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `CAPTURE_DISABLED` | `false` | 关闭 CK 捕获（`http_request` 条目 disabled） |
| `NOTIFY_CAPTURE` | `true` | CK 获取 / token 变化通知 |
| `CHECKIN_DISABLED` | `false` | 关闭定时任务（保留 CK 捕获） |
| `NOTIFY_CHECKIN` | `true` | 定时任务汇总通知（含 CK 失效、非会员等提示） |
| `CRON` | `38 8 * * *` | 定时 cron（5 段或 6 段） |
| `RUN_TIMEOUT` | `180` | 脚本内部运行预算秒数（5-600 clamp，留 2 秒余量） |
| `REQUEST_TIMEOUT` | `12` | 单次请求超时秒数（5-120 clamp，不超过剩余预算） |
| `AUTO_PROFILE` | `true` | 自动完善资料领 100 积分 |
| `AUTO_RESIGN` | `true` | 自动补签（只消耗已有次数，不下单） |
| `SHARE_TASK` | `true` | 自动分享积分任务 |
| `SHARE_CAP` | `100` | 分享积分周上限（0-1000 clamp） |
| `NICKNAME` | 空 | 资料昵称；留空 = 用账号已有昵称 / 随机茶友xxxx |
| `GENDER` | `3` | 资料性别；保持 `3` 不覆盖账号已有值 |
| `BIRTHDAY` | `2000-01-01` | 资料生日；保持默认不覆盖账号已有值 |
| `PROVINCE` / `CITY` / `AREA` | 上海市 / 上海市 / 徐汇区 | 资料省市区兜底 |
| `POLICY` | 空 | 定时请求出口策略（`direct`→`DIRECT` 等自动归一，空 = 跟随默认） |
| `DEFAULT_UA` | 小程序微信 UA | 没抓到 UA 时的兜底 |
| `DEFAULT_REFERER` | 小程序 page-frame 地址 | 没抓到 Referer 时的兜底 |

`NICKNAME` / `GENDER` / `BIRTHDAY` 的「显式指定」判定：`NICKNAME` 非空，`GENDER` 不等于 `3`，`BIRTHDAY` 不等于 `2000-01-01`——只有显式改过才覆盖账号已有资料（与上游 `$argument` 的 `_given` 语义一致）。

## 已知限制

- 单账号：状态里只保存一套凭证（同一台设备多个微信号会互相覆盖）。
- 上游只抓请求头里的凭证，不抓响应 `Set-Cookie`、也不解析响应里的新 token：token 靠 `openid + unionid` 在定时任务里自动刷新，所以**如果很久没打开小程序、openid / unionid 被服务端判失效，需要重新进一次小程序「我的」页**让抓包脚本刷新。
- 捕获脚本用 `body_required: true` 读取请求体来找 POST 里的 token；该主机下所有请求都会经过脚本（只读，不改写）。
- `crm.member.perfect` 等接口字段、状态含义（`is_perfect`、`complete_data`、`is_sign`、`week_count` 等）沿用上游经验值；接口随小程序版本变化时以上游更新为准。
- 资料性别 / 生日映射（`1`/`2` 各代表什么）上游没写，本模块不猜：`GENDER` 保持 `3`、`BIRTHDAY` 保持默认就不覆盖，改成别的值才提交。
- 分享积分按周记录在本地 state：换设备 / 清空 Egern 存储后会从 0 重新计数（服务端仍会按它自己的上限拦截，脚本遇到「上限 / 最多 / 已达」或余额不增也会提前封顶）。
- 订阅保持 50 积分只在 `check50` 返回 `is_sign=2` 时领取；其它状态沿用上游仅提示「50积分已领取 / 状态查询失败」。
- 通知里手机号只显示掩码（`138****1111`）；日志不打印 token 明文、不打印完整请求 URL（URL 里带 token / openid，日志只记方法名与结果）。
- 未做真机验证：离线行为测试 71 条全过（模拟 ctx，无网络），接口字段与返回语义按上游 v1.0.0 移植；实际账号能否签到 / 补签 / 领分以真机通知为准。第一次用建议先手动触发一次「一点点奶茶自动签到」看通知，确认成功后再等 cron。

## 与上游的差异

- QX 的 `$argument` → Egern `compat_arguments` 模板参数，并新增 `NOTIFY_CHECKIN` / `RUN_TIMEOUT` / `REQUEST_TIMEOUT` / `POLICY` / `DEFAULT_UA` / `DEFAULT_REFERER`。
- 全局 12 秒超时改为按 `RUN_TIMEOUT` 任务预算协调：每次请求超时 `min(REQUEST_TIMEOUT, 剩余预算 - 0.2s)`，预算不足 1.5 秒直接返回「运行时间不足」；补签 / 分享积分循环在剩余不足 2 秒时提前收尾，避免被 Egern 掐断前没发通知。
- 写回凭证 / state 时先重新读取再合并（抓包脚本运行期间可能更新 ua / referer / token），避免覆盖新值。
- 通知统一走 `NOTIFY_CHECKIN` 开关；`NOTIFY_CHECKIN=false` 时全部静默（上游固定 `$notify`）。
- 补签 / 分享积分 `Promise` 链改成 `async/await` 串行循环，逻辑顺序与上游一致。

## 测试

```sh
# 在临时目录跑（不污染模块目录）
T=$(mktemp -d)
cp rules/alittle-checkin/test.mjs "$T/test.mjs"
cp rules/alittle-checkin/alittle-checkin.js "$T/checkin.mjs"
cp rules/alittle-checkin/alittle-checkin-capture.js "$T/capture.mjs"
sed -i "s#./alittle-checkin.mjs#./checkin.mjs#; s#./alittle-checkin-capture.mjs#./capture.mjs#" "$T/test.mjs"
(cd "$T" && node test.mjs)
```

覆盖：捕获（query / body / token 长度 / UA / Referer / 通知开关与节流）、签名 MD5 与 Node `crypto` 对照、登录刷新与 10004 重试、已签到跳过、签到成功与连签档位、自动补签 / 关闭补签、资料完善（默认参数不覆盖 / 显式参数覆盖 / 关闭开关）、订阅保持领取、分享积分到上限与本周已封顶、非会员、无 openid/unionid 用旧 token、刷新失败提示、请求超时映射、模板参数（超时 / 策略 / 静默 / clamp）。
