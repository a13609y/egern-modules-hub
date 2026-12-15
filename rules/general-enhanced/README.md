# 通用增强（合一版）

把一个模块该处理的「代理之外的基础设施」全放在一起，装一个顶三个：

| 段 | 作用 | 维护方式 |
| --- | --- | --- |
| `bypass_tunnel_proxy` | 连接层豁免：私有网段、链路本地、组播 / 广播、本地域名、门户检测域名、直连更稳的国内 App —— 绕过隧道 HTTP 代理、改走虚拟接口 | 静态 |
| `rules`（1.5 段） | 私有网段：进入 Egern 的私有单播地址 `REJECT-NO-DROP` 快速失败；IPv4 私有地址的 TCP `80/8080` 端口与 `127/8`、`TAILSCALE_CIDR` 直连；IP 规则均 `no_resolve: true` | 静态 |
| `real_ip_domains` | 仍走隧道，但**不用 Fake IP**，Egern 真的去上游解析并返回真实 IP —— 门户检测、STUN、主机联机、NTP、推送、NAS、音乐/影音版权 | **每天跟随 GitHub 上游自动聚合** |
| `mitm.hostnames.excludes` | 只声明「这些域名即使命中 MITM 也不解密」：证书钉扎的 App 与系统关键服务 | 静态 |

## 订阅

```
https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/rules/general-enhanced/general-enhanced.yaml
```

模块本身没有设置页开关。参数是模块级 `compat_arguments`：`TAILSCALE_CIDR` 默认 `0.0.0.0/32`（不绕过 CGNAT 段）、`TAILSCALE6_CIDR` 默认 `::/128`（不绕过 Tailscale IPv6 段）。需要 Tailscale / ZeroTier 整段直连时，在**主配置**引用本模块的地方传参：

```yaml
modules:
  - name: 通用增强
    url: https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/rules/general-enhanced/general-enhanced.yaml
    compat_arguments:
      TAILSCALE_CIDR: "100.64.0.0/10"
      TAILSCALE6_CIDR: "fd7a:115c:a1e0::/48"
```

> 前提：主配置**不要**同时开启 `include_all_networks` 和 `include_local_networks`。开了之后当前 Wi-Fi 的局域网流量也会进隧道，1.5 段会把它们一起 `REJECT-NO-DROP`，家里 NAS / 路由器面板就都连不上了。

## 合并了原来的三个模块

| 旧模块 | 现在的去处 |
| --- | --- |
| [rules/lan-bypass](../lan-bypass/) | 三段全部并入本模块（旧文件保留但不再更新） |
| [rules/real-ip-domains](../real-ip-domains/)（核心） | 并入本模块 `real_ip_domains` 段 |
| [rules/real-ip-domains-extra](../real-ip-domains/)（扩展） | 并入本模块 `real_ip_domains` 段 |

旧订阅地址还能用，但内容冻结在合并当天。**装这一个就够了，三个旧模块都要先停用**，否则重复命中（虽然 Egern 对数组是并集，不会报错，但没必要）。

合并的代价：`real_ip_domains` 是纯字符串数组，没有 per-entry 的 `disabled` 开关，所以原来「核心 / 扩展」两档在这里并成了一个列表。不想要音乐/游戏/工具那几段，删掉 yaml 对应段落即可 —— 下次同步会加回来，要长期去掉请改 `sync.py` 的 `DROP_EXACT`。

## 三段各自在干什么

### 1. bypass_tunnel_proxy（绕过隧道 HTTP 代理）

Fake IP 只解决「域名怎么解析」，管不了组播、广播、私有网段这些没有域名或域名不可靠的流量 —— 这些必须靠连接层豁免。另外运营商 App、银行 App 常主动探测代理，直连成功率更高。

命中这段的流量**绕过隧道 HTTP 代理、改走虚拟接口（VIF）**。注意它并不等于「DIRECT」—— 规则仍会继续匹配，1.5 段的策略照样生效。

**私有网段目前也写在这一段**：这是现状，不是单独验证过的必要条件。实测能确认的只有一件事——只有 bypass 还不够，真正让上级网关打开的是 1.5 段里 `80/8080` 的 `and` 例外。

### 1.5 rules（私有网段处理）

`bypass_tunnel_proxy` 只是绕过隧道 HTTP 代理、改走 VIF，流量随后照常进入规则层匹配。所以这一段的策略对私有地址真正生效，不需要靠 bypass「兜住」：

| 网段 | 策略 | 说明 |
| --- | --- | --- |
| `{{{TAILSCALE_CIDR}}}` | `DIRECT` | Tailscale / ZeroTier，默认 `0.0.0.0/32` 不匹配任何地址 |
| `127.0.0.0/8` | `DIRECT` | 本机回环 |
| 同上四段（`10/8`、`172.16/12`、`192.168/16`、`169.254/16`）**且 `protocol` 为 `tcp`、`dest_port` 为 `80/8080`** | `DIRECT` | 上级路由 / NAS / 打印机的网页管理页，用 `and` 规则单独放行（排在拒绝规则前面） |
| `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16` | `REJECT-NO-DROP` | 非当前局域网的私有单播，快速失败 |
| `::1/128` | `DIRECT` | 本机回环 |
| `{{{TAILSCALE6_CIDR}}}` | `DIRECT` | Tailscale IPv6，默认 `::/128` 不匹配任何地址 |
| `fc00::/7`、`fe80::/10` | `REJECT-NO-DROP` | ULA / 链路本地 |

每条 IP 规则都带 `no_resolve: true`：只匹配**已解析**的 IP，不会为了域名流量额外触发一次 DNS 解析（否则域名规则和 IP 规则互相拉扯，容易绕成环）。

**为什么要给 80/8080 开例外**：上级路由（`192.168.1.1` 但不在当前网段）用 HTTP 打开管理页时会落到规则层；整段放行的代价是广告 SDK 的探活又变成「等超时」，只开网页端口则两头都能兼顾。代价是 App 若专门用 HTTP 80 探活私有地址，仍会直连等待超时 —— 影响面比整段放行小得多。

代价：公司内网域名（`*.corp` → `10.x`）、另一处房子的 NAS（`192.168.x`）都会连不上 —— 它们本来也连不上，只是从「等 30 秒超时」变成「立刻失败」。

如果还有**非 80/8080 端口**的本地服务打不开（例如只走 HTTPS 443 的路由器面板），才考虑加 `ssid` / `bssid` 例外：只在自己家的 Wi-Fi 下放行私有地址。

已在真机复核：HTTP 80 命中 `protocol: tcp` → `DIRECT`（分析页可见该连接协议列为 TCP、策略 `DIRECT` 且命中 `AND (IP-CIDR …)+(DEST-PORT 80,8080)` 规则；`:443` 仍走 `REJECT-NO-DROP`）。

### 2. real_ip_domains（走隧道，但用真实 IP）

`real_ip_domains` 不是 Fake IP 列表，而是 **Fake IP 的白名单**。官方文档定义：`List of domains that use real IP (not Fake IP)`。

不放进来的后果很具体：

- 门户检测拿到假地址 → 系统误判「无网络」或反复弹认证页
- STUN 拿到假地址 → 语音/视频通话、Switch/PS 联机匹配失败
- NTP 拿到假地址 → 校时失败，时间漂移
- 版权/音质校验拿到假地址 → 网易云变灰、Netflix 起播失败
- NAS 域名拿到假地址 → 远程访问连不上

银行 / 运营商 / 支付类**不在这一段**：它们要的是真直连（绕过代理），已经放在第 1 段。

### 3. mitm.excludes（不解密）

证书钉扎的 App（Facebook / Instagram / Twitter / 抖音系）一解密就白屏或断连；`gateway.icloud.com`、`weather-data.apple.com` 解密后系统服务直接失效。

注意：这段只做「排除」，**不会替任何域名开启 MITM**。你自己的 MITM 名单照旧。

## 自动更新

`.github/workflows/sync-general.yml`：每天 05:23 UTC（北京时间 13:23）跑一次，`workflow_dispatch` 可手动触发；内容没变化不提交。

**刻意做成不容易触发 GitHub 风控**：

- 只 GET `raw.githubusercontent.com`（CDN），**完全不调用 `api.github.com`**
- **不带 token**，不消耗 REST 额度（60/5000 每小时），不碰 code search 的独立限流
- 一天一次、约 20 个请求；间隔 0.3s，失败只退避重试 1 次
- `concurrency` 锁组 + 无变化不提交，不会高频 commit

名单来源（全部可机读，无需抓包）：

- Egern 配置的 `real_ip_domains`：fmz200/wool_scripts、MeALiYeYe/ProxyConfigFiles、lainbo/gists-hub、oceanxux、kanwox、ifflagged/Romeo & Miami、Raphael689/RW、linchao10058、Jard1n、ZLam、Teakowa、JoySky、byyoshen、yssqtao、Matrix-CN、CaoXiaoMann、IvanSolis1989、axtyet/Luminous
- Surge 的 `always-real-ip`（语义等价）：VirgilClyne/GetSomeFries、canff/surge

同步要求至少 15 份有效来源，保留 CORE 中的 9 个域名。相对旧版删除超过 15%、新增超过 25% 或总变化超过 30% 时停止写入。最终名单须为 120–220 条。

自动剔除：银行/运营商/支付、`*.cn` `*.apple.com` 这类超宽泛条目、上游手滑拼出来的脏条目（`*.a.com*.b.net`）、纯 IP 与 CIDR、模板残留。

## 手工改吗

- `real_ip_domains` 段**不要手改**，下次同步会覆盖；要长期增删请改 `sync.py`
- `bypass_tunnel_proxy` / `rules` / `mitm` 段是脚本里的静态常量，同样改 `sync.py` 的 `BYPASS_GROUPS` / `PRIVATE_RULES` / `MITM_GROUPS`

## 本地运行

```bash
python3 -m pip install PyYAML==6.0.2
python3 test_sync.py
python3 sync.py             # 拉上游 → 重写 general-enhanced.yaml
python3 sync.py --check     # 有变化 exit 1（CI 用）
python3 sync.py --dry-run   # 只打印，不落盘
```

## 已知取舍

- `17.0.0.0/8`（Apple 自有段）整段绕过隧道代理，范围很大，但对部分 Apple 服务确实是必要的；介意就去掉 `sync.py` 的 `BYPASS_GROUPS` 里那一行（直接改 yaml 会被下次同步覆盖）。
- 真实 IP 段里的域名在代理端会以真实 IP 出现（域名仍会一起传），对隐私敏感的场景自行删减。
- 上游条目数会波动（有人整理、有人删库），别拿条数当稳定性指标。
