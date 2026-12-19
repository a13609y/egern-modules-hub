# 中国规则集

**这是规则集，不是模块。** 面向「中国大陆」口径：大陆域名 + 大陆 IPv4 / IPv6 段，
配套使用：命中 → `DIRECT`。不含任何策略、不含脚本、不需要 MITM。口径细节与取舍见下文「口径与取舍」。

## 地址

```yaml
# Egern rule_set
https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/rules/china/china.yaml

# 通用文本（Surge / Clash / Loon 的 RULE-SET 行格式）
https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/rules/china/china.txt
```

文本版是 YAML 的**子集**：不含 `domain_regex_set` 的 3 条正则（`DOMAIN-REGEX` 只有 Clash / mihomo 认，
Surge / Loon 的域名规则只有 `DOMAIN` / `DOMAIN-SUFFIX` / `DOMAIN-KEYWORD` / `DOMAIN-WILDCARD`）。
需要那 3 条 `awsdns-cn-*` / `mihayo` 正则的请用 `china.yaml`。

## 怎么用（Egern）

规则按顺序匹配、命中即停。建议顺序：**拒绝 / 私有网段等安全规则 → 本规则集 → 国外规则集 → 兜底**。
不要把本规则集放到最前面——它里面有 `@ads` / `@telemetry` 条目，放到广告 REJECT 规则前面会让广告域名先直连。

```yaml
rules:
  # 0. 需要优先拒绝的（广告、STUN、私有网段等）放这里，先于本规则集
  # - domain_suffix: {match: "ads.example.com", policy: REJECT}

  # 1. 中国大陆域名 + IP 段 → 直连
  - rule_set:
      match: "https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/rules/china/china.yaml"
      policy: DIRECT
      update_interval: 86400

  # 2. 国外域名 → 代理（可选，配合 rulesets/foreign-domains 用）
  - rule_set:
      match: "https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/rulesets/foreign-domains/foreign-domains.yaml"
      policy: Proxy          # ← 改成你的策略组名
      update_interval: 86400

  # 3. 其余兜底（geoip CN 等通用规则也放这里；no_resolve: true 下，规则集外的域名不靠 IP 段兜底）
  - default:
      policy: Proxy
```

本规则集要在国外规则集**之前**：两套集有约 110 条重叠（`c.mi.com`、`cnbetacdn.com`、
`apple.xn--czr694b` 这类 CDN / 中国公司域名），放前面才能让它们走直连。只用本规则集 + `default: Proxy` 也能跑。

## 里面有什么

| 字段 | 条数 | 含义 |
|---|---|---|
| `domain_suffix_set` | 108,268 | 后缀匹配（`qq.com` 同时覆盖其全部子域；含 `cn` 等 48 个裸 TLD） |
| `domain_set` | 6 | 精确匹配（只匹配域名本身，如 `time.xtracloud.net`；已被后缀覆盖或落在 `@!cn` 海外站下的已剪掉） |
| `domain_regex_set` | 3 | 正则匹配（`awsdns-cn-xx` 这类机器生成的域名） |
| `ip_cidr_set` | 4,106 | IPv4 段，覆盖 285,099,775 个地址（IPv4 空间的 6.64%） |
| `ip_cidr6_set` | 1,346 | IPv6 段（占 IPv6 空间的 0.001%，以 `240e::/…`、`2408::/…` 为主） |
| `no_resolve` | `true` | IP 规则只用「已知目的 IP」判断，不为了匹配而额外做一次 DNS 解析 |

合计 **108,277 条域名 + 5,452 段 IP**，YAML 约 1.9 MB，文本版约 3.0 MB。

## 口径与取舍

- **中国大陆**：v2fly 里标了 `@!cn` 的域名（中国公司的海外站 / 海外区域，如 `jd.hk`、
  `bilibili.tv`、`biliintl.com`、`alicloud.com`）不进直连集——即使 felix 清单里也有、或出现它们的子域，也按后缀覆盖一并剔除。
- **`@ads` / `@telemetry`**：v2fly 的 `geosite:cn` 本身包含这些带属性的国内广告 / 埋点域名，本集照收；
  主配置的广告 REJECT 规则请放在本集之前。
- **felix 清单是 DNS 加速名单**，不是「只在大陆」名单：入选标准是「NS 在大陆」或「用大陆 DNS 能解析到大陆 IP 的 CDN 站」，
  里面包含大量长尾小站、随机串域名、过期域名、灰产站——命中也直接连。这是拿它补长尾的代价（换来约 10 万条小站直连）。
- **裸 TLD**：只收 `cn` 以及 v2fly `tld-cn` 列出的 47 个（`.中国` `.公司` `.网络` `.政务` `.公益`
  以及 `taobao`/`baidu`/`alipay` 等中国品牌 TLD）；felix 里的 `top` / `wang` 等裸 TLD 不收。
  白名单在 `sync.py` 与 `verify.py` 里**各自硬编码同一份 48 个**；上游 `tld-cn` 新增裸 TLD 时同步会直接失败并提示更新两处，
  不会出现「生成能过、验收必挂」的静默错位。
- **`no_resolve: true`**：不在域名表里、又没解析出 IP 的请求不会因为 IP 段命中而直连，会落到默认策略；
  要兜底可以在后面加 `geoip: {match: CN, policy: DIRECT}` 之类的规则。

### `no_resolve` 为什么写在顶层

Egern 官方文档 [规则](https://egernapp.com/zh-CN/docs/configuration/rules/) 的「规则集合」小节：

- 规则集字段表里，IPv4 用 **`ip_cidr_set`**、IPv6 用 **`ip_cidr6_set`**（是两张表，不是把 v6 塞进 v4）；
- `no_resolve:` 是**整个规则集的一个开关**（"(可选) 是否跳过 DNS 解析，影响所有 IP 相关规则"），
  官方示例就是 `no_resolve: true` 和 `domain_suffix_set:` 平级；
- 单条规则的 `no_resolve` 只存在于 `rules:` 里的 IP 类规则（`geoip` / `ip_cidr` / `ip_cidr6` / `asn`），
  **规则集内部的元素只能是字符串**，写成 `- {value: 1.2.3.0/24, no_resolve: true}` 会被静默忽略。

所以本集把 `no_resolve: true` 放在顶层一次，就覆盖了全部 5,452 段 IP（`verify.py` 会断言这一点）；
文本版没有顶层字段，于是逐行写成 `IP-CIDR,1.0.0.0/24,no-resolve` / `IP-CIDR6,240e::/20,no-resolve`。

`no_resolve: true` 的实际含义：请求只有域名、IP 还没解析出来时，**不为了匹配 IP 规则而多做一次 DNS 解析**。
它只对「App 直接连 IP」或「已经解析过」的流量生效，不会拖慢域名请求，也不会泄漏 DNS。

## 数据从哪来（MIT / WTFPL 许可）

| 上游 | 许可 | 取什么 |
|---|---|---|
| [v2fly/domain-list-community](https://github.com/v2fly/domain-list-community) | MIT | `data/cn` = `include:tld-cn` + `include:geolocation-cn`，本地递归展开几百个 include 后的域名表（过滤后约 8.6 千条，大站为主）。**属性是过滤器**：`include:jd @-!cn` 只收 jd 里不带 `@!cn` 的条目，`@!cn` 条目（海外站）不进集合；`tld-cn` 的 47 个裸 TLD 一并纳入 |
| [felixonmars/dnsmasq-china-list](https://github.com/felixonmars/dnsmasq-china-list) | WTFPL | `accelerated-domains.china.conf`（`server=/域名/上游` 行），约 10.8 万条长尾国内域名（国内企业站、地方站、CDN 站）；随后再剔除 v2fly 标了 `@!cn` 的约 77 条；裸 TLD 只收 `cn` 与 tld-cn 里的，`top` / `wang` 等跳过 |
| [gaoyifan/china-operator-ip](https://github.com/gaoyifan/china-operator-ip) | MIT | `ip-lists` 分支 `china.txt`（IPv4）/ `china6.txt`（IPv6），按 BGP/ASN 归到中国运营商的段，每天自动重建 |

只靠 v2fly 的话域名只有 8 千多条；Loyalsoldier `direct.txt` 那 10 万条的主体正是 felix 这份清单（dnsmasq-china-list），
所以直接引上游本身：体量够大、每天更新、且是 WTFPL（不引入 copyleft）。两份域名合并去重后，
被父后缀（含 `cn`）覆盖的子域、被后缀覆盖的精确条目会再 prune 一次。

**没有用什么、为什么：**

- `Loyalsoldier/clash-rules`（`direct.txt`，10 万+ 条）是 **GPL-3.0**：数据是自由软件，
  混进本仓库会让整份产物背上 copyleft；本仓库其余文件也没有 LICENSE 声明，不引入更省事。
- `17mon/china_ip_list`：仓库**没有 licence 字段**，等于未授权，只用 IPv4，弃用。
- 不硬编码任何域名或 IP：全部由 `sync.py` 从上面三个上游现算，上游变了产物就变（裸 TLD 白名单也来自上游 `tld-cn`）。

## 自动更新（每天一次，有变化才提交）

`.github/workflows/sync-china.yml`，每天 04:47 UTC（北京时间 12:47），与仓库其他同步任务错开；
`workflow_dispatch` 可手动触发。设计上刻意「稳」：

- 只 GET `codeload.github.com`（1 次 tar 包，约 350 KB 含全仓 1,500+ 个 data 文件）+ 3 次
  `raw.githubusercontent.com`（felix 域名清单 + IPv4 + IPv6，CDN），**完全不调用 `api.github.com`**，**不带任何 PAT**；
  重定向只允许到 `codeload.github.com` / `raw.githubusercontent.com` / `objects.githubusercontent.com`，单次响应上限 40 MB；
- 每天约 4 个请求，每个请求最多重试 3 次（退避 2s / 5s），job `timeout-minutes: 10`、生成步骤 5 分钟；
- `permissions:` 只有 `contents: write`（默认 GITHUB_TOKEN，不新增 secret）；
- `concurrency: sync-china` + `cancel-in-progress: false` → 串行排队，不会两个任务互相踩；
- **先校验后落盘**：`sync.py` 抓取 → 解析 → 校验全部通过才写文件，任何一步失败进程非零退出，
  工作流随即中止，仓库里保留上一版产物，订阅端继续用旧数据（不会出现「上游挂了 → 空规则集」）；
- **与上一版比对**：读上一版 `china.yaml` 头部条数，任一类别变化超过阈值（后缀 ±5%、IPv4 ±10%、
  IPv6 ±15%、精确 ±30% 或 ±30 条、正则/关键词 ±10/±20 条）直接失败，需人工确认后
  `CHINA_ALLOW_BIG_CHANGE=1` 重跑；
- 生成结果是确定的（排序、无时间戳），内容没变 → `git status` 干净 → **不提交**，不产生空 commit；
- 提交前再跑一次独立验收 `verify.py`；提交信息带 `[skip ci]`，不会自触发形成连环 run（`validate.yml` 因此跳过 bot 提交，靠 job 内的 `verify.py` 兜底）。

校验拦得住什么（除注明外都是硬失败，不是告警）：

| 风险 | 拦截 |
|---|---|
| 上游残缺 / 改版 | 总条数下限（域名 ≥1500、IPv4 ≥1000、IPv6 ≥200）+ 各源单独下限：v2fly 后缀 ≥6000 / 精确 ≥20 / 正则 ≥1；felix 清单域名 ≥50000 |
| 上游悄悄变差 | 与上一版产物比对条数，变化超过阈值即失败（见上节），需 `CHINA_ALLOW_BIG_CHANGE=1` 人工放行 |
| include 目标被删 / 改名 | v2fly `data/` 缺少任何被 include 的文件 → 硬失败（以前是 warn） |
| 上游格式变化 | 坏行 / 跳过行超过 max(20 条, 0.5%) → 硬失败（IP 列表、felix 清单都查） |
| 误展开成「全世界」 | 条数上限（域名 ≤150000、IPv4 ≤20000）+ IPv4 覆盖 ≤12% / IPv6 ≤1% |
| 裸 TLD 让规则集失效 | 只允许固定 48 个白名单（`cn` + `tld-cn` 的 47 个，`sync.py` / `verify.py` 两份一致）；`com`/`net`/`top`/`wang` 等直接失败；`tld-cn` 新增白名单外的裸 TLD 也会失败 |
| 国外大站 / 共享 CDN 被收进来 | `google.com`、`github.com`、`openai.com`、`cloudfront.net`、`akamaized.net`、`fastly.net`、`github.io` 等 26 个：**后缀/精确覆盖、关键词子串、正则匹配**三种途径都会检查，命中即失败 |
| 过宽 / 私有 IP 段 | IPv4 前缀 < /8、IPv6 < /16 → 硬失败；私有 / 回环 / 链路本地 / 组播 / 保留段 → 硬失败；跨族条目（v6 混进 v4 表）计入坏行 |
| 覆盖度掉到 0 | 必须有 `qq.com` / `baidu.com` / `bilibili.com` / `taobao.com` / `alipay.com` / `cn` 锚点 |

## 本地运行 / 复跑验收

```sh
git clone https://github.com/a13609y/egern-modules-hub && cd egern-modules-hub

python3 rules/china/sync.py        # 拉上游 → 生成 china.yaml + china.txt（无变化不写）
python3 rules/china/verify.py      # 独立静态验收：schema / 样本 / 文本对账 / 每个 IP no_resolve / 格式 / 幂等
sh rules/china/accept.sh           # 全量验收：幂等、上游 404、格式错乱、过宽段硬失败、条数骤变、手改产物
```

`accept.sh` 是刻意「反着测」的：注入 404、注入 HTML 假数据、注入 `0.0.0.0/0`、
把上一版条数改成 999999、手工删掉 `no_resolve`、手工删掉一行的 `no-resolve`——每一种都必须被抓到。
本地手工改了生成口径（例如第一次引入新上游）导致条数大幅变化时，用 `CHINA_ALLOW_BIG_CHANGE=1 python3 rules/china/sync.py` 重跑一次。

依赖只有 Python 3 + PyYAML（`apk add py3-yaml` / `pip install pyyaml`）。

## 手工改吗

不要改 `china.yaml` / `china.txt`——生成物，下次同步直接覆盖。要增删条目请改 `sync.py` 的
`FOREIGN_MUST_NOT` / `BARE_TLD_*` / `LIMITS` 等护栏，或者直接提 issue。
