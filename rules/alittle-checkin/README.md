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

匹配 URL：`^https://crmapi[.]alittle-group[.]cn/`（`body_required: true`，需要读请求体）。只对 `POST` / `PUT` / `PATCH` 且 `Content-Type` 含 `json` 或 `text/plain` 的请求读 body（GET 和二进制体不碰）；读过 body 就返回 `{ body: 原文 }` 把原 body 交还给 Egern（文档说 body 流只能消费一次，不交还就可能发出空 body），没读则返回 `undefined` 原样放行。

- 从 URL 查询参数取 `token` / `openid` / `unionid`；缺字段或 query 里 `token` 不足 16 位时再读请求体 JSON，两边互补（query 短 token 不会挡住 body 里的真 token，body 里有 openid / unionid 也能补上）。
- `token` 长度 ≥ 16 才收（query 的 token 太短时用 body 里的）；`openid` / `unionid` 直接合并。
- `User-Agent`：Referer 含 `wxe87f500c8cef4c8a`（一点点奶茶小程序 appid）或 UA 含 `MicroMessenger` 才收。
- `Referer`：只收 `servicewechat.com` 的小程序页面地址。
- 凭证存在 `ctx.storage` 的 `alittle_qx_auth_v1`（JSON），只写本地、不发通知泄漏 token；日志只记 token 长度与 openid / unionid 有无。
- 通知分四种：`CK 已获取`（首次齐全）、`CK 已保存（待补全）`（只有 token / 缺 openid 或 unionid，会写明缺哪个、不能自动刷新）、`CK 已补全`（token 没变但补齐 openid / unionid）、`已切换账号并保存 CK`。普通 token 变化 60 秒节流（`alittle_qx_state_v1.lastCapNotify`）；补全与切号不受节流；`NOTIFY_CAPTURE=false` 时只写日志。
- 账号切换：请求里的 `openid` 或 `unionid` 与已存值不同 → 清空旧账号的 token / memberId / mobile / isMember 和旧 state（shareWeek、资料提交记录等）再写新值，避免新旧账号凭证混用。
- 所有 `await`（读 body）结束后才同步 load-modify-save，不会覆盖等待期间签到脚本刷新的 token / state。

## 定时脚本（`alittle-checkin.js`，`schedule`）

全部是 `GET https://crmapi.alittle-group.cn/open?method=...&app_id=...&sign=MD5(...)`，签名算法与上游一致（参数按 key 排序拼接 + `&key=<上游内置 app key>` 做 MD5）。每次请求带 `Content-Type: application/json`、`User-Agent`、`Referer`（`credentials: "omit"`，不叠 Egern 的 cookie 罐），可选 `policy` 出口策略。

1. **刷新 CK**：有 `openid + unionid` 时先调 `crm.member.wechat.user.login` 换新 token；没有 `openid / unionid` 但有旧 token 时直接用旧 token。刷新失败且没有可用 token → 通知「CK 失效且刷新失败」。接口返回 `errCode=10004` 或 `errMsg=无效的token` 时自动刷新后重试一次。
2. **校验登录态**：`crm.member.detail` 查资料；失败 → 通知「登录态校验失败」；`is_member = 2` → 通知「非正式会员」并停止（先在小程序入会）。
3. **签到**：`crm.activity.sign.in.config` 查今日是否已签 → 已签只提示，否则调 `crm.activity.sign.in.sign` → 等 0.6 秒复查 `config`，汇总连签档位（`sign_3` / `sign_7` / `sign_10` / `sign_month`）是否新发放。
4. **自动补签**（`AUTO_RESIGN` 开）：`crm.activity.sign.in.list` 查本月月历，把本月早于今天且 `is_sgin=0` 的日子按「本周剩余补签次数 `week_count`」依次调 `sign`（带 `day`），只消耗已有次数、不自动下单；每次间隔 0.7 秒，最多补 `week_count` 天。
5. **资料 100 积分**（`AUTO_PROFILE` 开）：资料未完善（`is_perfect != 1` 且任务 `complete_data <= 0`）时调 `crm.member.perfect` 自动完善（昵称 / 性别 / 生日 / 省市区优先用账号已有资料，只有对应模板参数从默认值改成别的值才覆盖），再复查 `bonus` 是否 +100 / `is_bonus=1`。
6. **订阅保持 50 积分**：`crm.activity.msg.check50` → 返回 `is_sign=2` 时调 `crm.activity.msg.get50` 领取。
7. **分享积分**（`SHARE_TASK` 开）：`crm.activity.get.in.all` 拿活动 ID（必须返回 `bonus_prize_info.id`，否则不分享，不拿写死的 106 硬跑）→ 起始余额不是数字就不发起分享 → 循环调 `crm.activity.share.integral`（`sn=pointlottery_<memberId>_<随机>`、`type=2`），每次后查 `detail` 看余额是否增加；只有服务端文案含「上限 / 最多 / 已达」或本地累计到 `SHARE_CAP` 才写本周封顶，单次余额没增加只停本轮（不封顶整周）；按周记录（ISO 周）在 `alittle_qx_state_v1.shareWeek`，每周上限 `SHARE_CAP` 默认 100，单次最多尝试 12 轮，每笔成功即时落盘。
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
| `NICKNAME` | 空 | 资料昵称；留空 = 用账号已有昵称 / 按账号字段固定生成的茶友xxxx |
| `GENDER` | `3` | 资料性别；保持 `3` 不覆盖账号已有值 |
| `BIRTHDAY` | `2000-01-01` | 资料生日；保持默认不覆盖账号已有值 |
| `PROVINCE` / `CITY` / `AREA` | 上海市 / 上海市 / 徐汇区 | 资料省市区兜底 |
| `POLICY` | 空 | 定时请求出口策略（`direct`→`DIRECT` 等自动归一，空 = 跟随默认） |
| `DEFAULT_UA` | 小程序微信 UA | 没抓到 UA 时的兜底 |
| `DEFAULT_REFERER` | 小程序 page-frame 地址 | 没抓到 Referer 时的兜底 |

`NICKNAME` / `GENDER` / `BIRTHDAY` 的「显式指定」判定：`NICKNAME` 非空，`GENDER` 不等于 `3`，`BIRTHDAY` 不等于 `2000-01-01`——只有显式改过才覆盖账号已有资料（与上游 `$argument` 的 `_given` 语义一致）。

## 已知限制

- 单账号：状态里只保存一套凭证。换号判定要有佐证：身份字段（openid / unionid）冲突 **且** 同时带新的有效 token 才清空旧凭证与 state；只有冲突字段、没有新 token 的请求当噪声忽略。旧凭证只有 token、没有身份字段而新请求带身份字段时会整份重绑（不把新身份直接贴到旧 token 上）。运行中途被切号时，签到脚本的凭证 / 资料进度 / shareWeek / lastRun 写回会检测身份变化并跳过，不会把旧账号数据写回新账号 storage。局限：只带新 token、不带任何身份字段的请求仍无法识别换号。
- 上游只抓请求头里的凭证，不抓响应 `Set-Cookie`、也不解析响应里的新 token：token 靠 `openid + unionid` 在定时任务里自动刷新，所以**如果很久没打开小程序、openid / unionid 被服务端判失效，需要重新进一次小程序「我的」页**让抓包脚本刷新。
- 捕获脚本用 `body_required: true` 读取请求体来找 POST 里的 token，只读 `POST/PUT/PATCH` 且 JSON/纯文本的 body；该主机下所有请求都会经过脚本（不改写内容，只有读过 body 时把原 body 原文交还）。`req.text()` 本身抛错时脚本无法还原 body，会按未改写放行（极端情况需真机确认）。
- `crm.member.perfect` 等接口字段、状态含义（`is_perfect`、`complete_data`、`is_sign`、`week_count` 等）沿用上游经验值；接口随小程序版本变化时以上游更新为准。
- 资料性别 / 生日映射（`1`/`2` 各代表什么）上游没写，本模块不猜：`GENDER` 保持 `3`、`BIRTHDAY` 保持默认就不覆盖，改成别的值才提交。
- 分享积分按周记录在本地 state：换设备 / 清空 Egern 存储后会从 0 重新计数（服务端仍会按它自己的上限拦截）。只有服务端明确提示「上限 / 最多 / 已达」或本地累计到 `SHARE_CAP` 才写本周封顶；单次查余额没涨只停本轮、不封顶整周（到账延迟 / 过期扣减不会把整周误封）。每笔成功即时落盘 `shareWeek`。
- 订阅保持 50 积分只在 `check50` 返回 `is_sign=2` 时领取；其它状态如实提示 `状态 is_sign=X，未执行领取`（上游原版会对所有非 2 状态都写「50积分已领取」）。
- 通知里手机号只显示掩码（`138****1111`）；日志不打印 token 明文、不打印完整请求 URL（URL 里带 token / openid，日志只记方法名与结果）。
- 资料任务同一天已提交但结果待确认（`lastProfilePending`）时，当天再次触发会跳过、避免重复提交；第二天仍会重试。账号没有昵称时用基于账号字段的固定「茶友xxxx」，不会每天换成新的随机昵称。detail 返回新的 `member_id` 时会覆盖旧 `memberId`（分享 sn 用新值）；旧 token 路径下 detail 也不给 member_id 时分享 sn 仍回退 `pointlottery_m_...`。
- 未做真机验证：离线行为测试 133 条全过（模拟 ctx，无网络），接口字段与返回语义按上游 v1.0.0 移植；实际账号能否签到 / 补签 / 领分以真机通知为准。第一次用建议先手动触发一次「一点点奶茶自动签到」看通知，确认成功后再等 cron。

## 与上游的差异

- QX 的 `$argument` → Egern `compat_arguments` 模板参数，并新增 `NOTIFY_CHECKIN` / `RUN_TIMEOUT` / `REQUEST_TIMEOUT` / `POLICY` / `DEFAULT_UA` / `DEFAULT_REFERER`。
- 全局 12 秒超时改为按 `RUN_TIMEOUT` 任务预算协调：每次请求超时 `min(REQUEST_TIMEOUT, 剩余预算 - 0.2s)`，预算不足 1.5 秒直接返回「运行时间不足」；补签 / 分享积分循环在剩余不足 2 秒时提前收尾，避免被 Egern 掐断前没发通知。
- 写回凭证 / state 时先重新读取再合并（抓包脚本运行期间可能更新 ua / referer / token），避免覆盖新值。
- 通知统一走 `NOTIFY_CHECKIN` 开关；`NOTIFY_CHECKIN=false` 时全部静默（上游固定 `$notify`）。
- v1.0.1 复审修正：签到结果用复查 config 的今日 `is_sgin` 核对（接口超时但复查已签到 / 接口成功但复查仍未签到都如实写）；补签单日失败不再中断后续日期；订阅保持按 `is_sign` 分支不再误报已领取；分享积分余额没涨只停本轮不封顶整周、`bonus` 与 `errCode` 统一 Number 解析、每笔成功即时落盘；`get.in.all` 失败不再拿写死 `106` 硬跑；非会员优先读本轮 detail 的 `is_member`；刷新失败沿用旧 token 时通知写明；请求 `redirect: manual`，被重定向按登录态异常刷新重试一次；签到 / 资料 / 任务三阶段异常隔离；缺昵称固定「茶友xxxx」，资料同日提交待确认不重复提交。
- v1.0.2 复审修正：今日签到判定做日期归一（`day` / `day2` 去横杠都能认）；补签日期标签统一 `alDayLabel`（yyyymmdd 不传 day2 也输出 MM-DD）；detail 的新 `member_id` 覆盖旧 `memberId`；运行中切号时凭证 / 资料进度 / shareWeek / lastRun 写回前校验身份，不一致就跳过；`get.in.all` 成功但缺 `bonus_prize_info.id` 不再回退 106、直接不分享；起始余额非数字不发起分享；捕获脚本只读 POST/PUT/PATCH 的 JSON / text body，换号需新 token 佐证，旧凭证只有 token 时遇到新身份整份重绑（保留设备级 UA/Referer 兜底）；yaml 两个脚本加 `update_interval: 3600`。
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

覆盖：捕获（query / body 互补、短 token 被 body 覆盖、读过 body 归还原文、GET / 二进制 / 缺 Content-Type 不读 body、通知四态与节流、换号清空、身份冲突无新 token 不换号、token-only 旧凭证重绑、读 body 期间并发写回不覆盖）、签名 MD5 与 Node `crypto` 对照、登录刷新与 10004 / 重定向刷新重试、已签到跳过与带横杠日期、签到成功与连签档位、签到复核（无 data / 超时但已签 / 成功但复查未签）、自动补签与单日失败不中断、yyyymmdd 补签标签、资料完善（默认参数不覆盖 / 显式参数覆盖 / 关闭开关 / 稳定昵称 / 同日不重复提交 / member_id 覆盖）、订阅保持分支（is_sign≠2 / get50 失败）、分享积分（到上限、余额未增不封顶、字符串 bonus 与 errCode、活动查询失败、缺 bonus_prize_info.id、起始余额异常）、非会员（login 与 detail 两种来源）、无 openid/unionid 用旧 token、刷新失败沿用旧 token 提示、运行中切号写回守卫、请求超时映射、模板参数（超时 / 策略 / 静默 / clamp）。
