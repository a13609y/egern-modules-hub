#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
中国规则集生成器（Egern rule_set）
=================================

产出（与本脚本同目录，文件名与目录同名）：

    china.yaml   Egern 规则集：domain_suffix_set / domain_set / domain_regex_set
                 + ip_cidr_set（IPv4）+ ip_cidr6_set（IPv6）+ no_resolve: true
    china.txt    通用文本（Surge / Clash / Loon 的 RULESET 行格式）

上游（MIT / WTFPL，见 README）：
    v2fly/domain-list-community  data/cn（= include:tld-cn + include:geolocation-cn，本地递归展开）
                                  属性语义：@xxx 是条目属性，include:xxx @a @-b 是过滤（只收带 @a 且不带 @b 的条目）
    felixonmars/dnsmasq-china-list  accelerated-domains.china.conf（长尾国内域名，server=/域名/上游 格式）
    gaoyifan/china-operator-ip   ip-lists 分支 china.txt（IPv4）/ china6.txt（IPv6）

口径：
  * 中国大陆。v2fly 标了 @!cn 的域名（中国公司的海外站 / 海外区域）不进直连集——
    即使 felix 清单里也有，也一并剔除。
  * 裸 TLD 只收 cn 以及 v2fly tld-cn 列出的那些（中国 ccTLD / 中文 TLD / 品牌 TLD）；
    felix 里其余的裸 TLD（top / wang 等）不收。

设计要点：
  * 只 GET raw.githubusercontent.com / codeload（CDN），不调用 api.github.com、不带 token；
    一次 codeload tar 包拿全仓 data 文件，避免为几百个 include 发几百次请求。
  * 重试有限（默认 3 次，指数退避），总请求数约 4 个，且只跟随到这些主机（不跟随跨主机重定向）。
  * 先「抓取 → 解析 → 校验」全部通过，才写文件；任何一步失败都抛异常，
    磁盘上的旧产物保持原样（工作流据此不提交，订阅端继续用上一版）。
  * 与上一版产物比条数：任一类别单次变化超过阈值就失败，需人工确认（CHINA_ALLOW_BIG_CHANGE=1 放行）。
  * 输出完全确定（排序、无时间戳），同一上游重跑字节一致 → 工作流可以「无变化不提交」。
"""

import ipaddress
import json
import os
import re
import sys
import tarfile
import io
import time
import urllib.parse
import urllib.request
from pathlib import Path

UA = "egern-modules-hub-china-sync/1.2 (+https://github.com/a13609y/egern-modules-hub)"
HERE = Path(__file__).resolve().parent
OUT_YAML = Path(os.environ.get("CHINA_OUT_YAML", HERE / "china.yaml"))
OUT_TXT = Path(os.environ.get("CHINA_OUT_TXT", HERE / "china.txt"))

# 上游地址（环境变量可覆盖，只为本地测试注入坏数据用；生产不设置）
V2FLY_TAR = os.environ.get(
    "CHINA_V2FLY_TAR",
    "https://codeload.github.com/v2fly/domain-list-community/tar.gz/refs/heads/master",
)
FELIX_URL = os.environ.get(
    "CHINA_FELIX_URL",
    "https://raw.githubusercontent.com/felixonmars/dnsmasq-china-list/master/accelerated-domains.china.conf",
)
IPV4_URL = os.environ.get(
    "CHINA_IPV4_URL",
    "https://raw.githubusercontent.com/gaoyifan/china-operator-ip/ip-lists/china.txt",
)
IPV6_URL = os.environ.get(
    "CHINA_IPV6_URL",
    "https://raw.githubusercontent.com/gaoyifan/china-operator-ip/ip-lists/china6.txt",
)
# 允许重定向到的主机（codeload 重定向到 objects.githubusercontent.com，raw 可能到 raw.githubusercontent.com）
ALLOWED_HOSTS = {"codeload.github.com", "raw.githubusercontent.com", "objects.githubusercontent.com"}

# v2fly 的入口清单：data/cn 现在只剩两行 include，这里仍然以 cn 为准，递归展开
V2FLY_ROOTS = ("cn",)

LABEL = re.compile(r"^[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?$")
DOMAIN_OK = re.compile(r"^[a-z0-9.][a-z0-9.\-]{1,251}$")

# —— 安全护栏 ——
# 裸 TLD 一律视为「过宽」：只允许 cn + v2fly tld-cn 里列出的 47 个中文/品牌 TLD。
# 显式白名单（与 verify.py 的 BARE_TLD_ALLOW 一致）：上游 tld-cn 新增 TLD 时需要人工确认并同步改两处。
BARE_TLD_ALLOW = {
    "cn", "alibaba", "alipay", "anquan", "baidu", "citic", "icbc", "shouji", "sina", "sohu",
    "taobao", "tmall", "unicom", "weibo", "yun",
    "xn--1qqw23a", "xn--3bst00m", "xn--3ds443g", "xn--55qw42g", "xn--55qx5d", "xn--5tzm5g",
    "xn--6frz82g", "xn--6qq986b3xl", "xn--8y0a063a", "xn--9et52u", "xn--9krt00a",
    "xn--czr694b", "xn--czrs0t", "xn--czru2d", "xn--fiq228c5hs", "xn--fiq64b", "xn--fiqs8s",
    "xn--fiqz9s", "xn--fjq720a", "xn--g2xx48c", "xn--hxt814e", "xn--imr513n", "xn--io0a7i",
    "xn--kput3i", "xn--nyqy26a", "xn--otu796d", "xn--rhqv96g", "xn--ses554g", "xn--unup4y",
    "xn--vhquv", "xn--vuq861b", "xn--xhq521b", "xn--zfr164b",
}
BARE_TLD_DENY = {               # 只要出现就报错（上游抽风/被投毒的第一信号）
    "com", "net", "org", "io", "co", "me", "cc", "tv", "info", "biz", "xyz",
    "top", "site", "online", "shop", "app", "dev", "cloud", "asia", "mobi",
    "pro", "vip", "club", "live", "link", "wang", "ren", "gov", "edu", "mil",
    "int", "arpa", "local", "localhost", "internal",
}
# 浮动 IP 段占比上限（当前实际：IPv4 6.7% / IPv6 0.001%）
MAX_V4_FRACTION = 0.12
MAX_V6_FRACTION = 0.01
V4_MIN_PREFIX = 8           # 拒绝比 /8 更宽的 IPv4 段
V6_MIN_PREFIX = 16          # 拒绝比 /16 更宽的 IPv6 段

# 这些明显属于「国外、需要代理」的域名（含共享 CDN / 托管后缀）不该被规则集覆盖（命中即失败）
FOREIGN_MUST_NOT = (
    "google.com", "youtube.com", "github.com", "gitlab.com", "openai.com",
    "facebook.com", "instagram.com", "twitter.com", "x.com", "netflix.com",
    "telegram.org", "wikipedia.org", "spotify.com", "reddit.com", "whatsapp.com",
    "cloudflare.com", "amazonaws.com", "googlevideo.com",
    "cloudfront.net", "akamaized.net", "fastly.net", "github.io",
    "googleusercontent.com", "azureedge.net", "cloudflare.net", "fbcdn.net",
)
# 总条数区间：低于下限说明上游残缺/改版，高于上限说明误展开了 !cn 之类的清单
LIMITS = {
    "suffix": (1500, 150000),
    "exact": (0, 3000),
    "keyword": (0, 200),
    "regex": (0, 400),
    "ipv4": (1000, 20000),
    "ipv6": (200, 40000),
}
# 各上游单独的下限（某一份清单塌了不会因为另一份还够数而被掩盖）
V2FLY_MIN = {"suffix": 6000, "exact": 20, "regex": 1}
FELIX_MIN_DOMAINS = 50000   # felix 清单现约 10.8 万条
# 与上一版产物比较条数（相对阈值, 绝对下限）；变化超过 max(相对×上版, 绝对) 就失败；
# 设 CHINA_ALLOW_BIG_CHANGE=1 可放行（人工确认后用）
MAX_DELTA = {
    "suffix": (0.05, 500),
    "exact": (0.30, 30),
    "keyword": (1.0, 20),
    "regex": (1.0, 10),
    "ipv4": (0.10, 100),
    "ipv6": (0.15, 100),
}
# 坏行 / 跳过行的容忍：超过 max(绝对下限, 比例×总行数) 即失败
BAD_RATIO_MAX = 0.005
BAD_ABS_MIN = 20


def log(msg: str):
    print(f"[warn] {msg}", file=sys.stderr)


# ---------------------------------------------------------------- 抓取

class _CheckedRedirect(urllib.request.HTTPRedirectHandler):
    """只允许重定向到白名单主机，避免被上游/中间人带去别的站点。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        host = urllib.parse.urlparse(newurl).hostname or ""
        if host not in ALLOWED_HOSTS:
            raise RuntimeError(f"重定向到非预期主机：{host}（{newurl[:80]}）")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_OPENER = urllib.request.build_opener(_CheckedRedirect)
MAX_BODY = 40 * 1024 * 1024      # 单次响应上限 40 MB（tar 包现在约 350 KB）


def fetch(url: str, binary: bool = False, attempts: int = 3):
    """GET + 有限重试（3 次，退避 2s/5s）；只跟随到白名单主机；限制响应体积。"""
    last = None
    for i in range(attempts):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "identity"})
            with _OPENER.open(req, timeout=60) as r:
                if getattr(r, "status", 200) not in (None, 200):
                    raise RuntimeError(f"HTTP {r.status}")
                data = r.read(MAX_BODY + 1)
            if not data:
                raise RuntimeError("空响应")
            if len(data) > MAX_BODY:
                raise RuntimeError(f"响应超过 {MAX_BODY // 1024 // 1024} MB 上限")
            return data if binary else data.decode("utf-8", "replace")
        except Exception as exc:                                  # noqa: BLE001
            last = exc
            if i + 1 < attempts:
                time.sleep(2 + 3 * i)
    raise RuntimeError(f"抓取失败（已重试 {attempts} 次）：{url} → {last}")


# ---------------------------------------------------------------- 解析

def norm_domain(raw: str, bare_allow=frozenset()):
    d = raw.strip().lower()
    for p in ("+.", "*.", "*.", "."):
        if d.startswith(p):
            d = d[len(p):]
            break
    d = d.strip("'\"").rstrip(".")
    if not d or len(d) > 253 or ("." not in d and d not in bare_allow):
        return None
    if not DOMAIN_OK.match(d):
        return None
    for lbl in d.split("."):
        if not LABEL.match(lbl):
            return None
    return d


class TarDLC:
    """直接从 tar 里读 v2fly data/，递归展开 include，并保留条目属性。

    v2fly 语义（domain-list-community README）：
      * 域名行后面的 @xxx 是该条目的属性（如 @cn / @!cn / @ads）；
      * include:xxx @a @-b 是过滤，不是标记：只收带 @a 且不带 @b 的条目；
        过滤属性不会留在最终列表里。
    """

    def __init__(self, tf, files):
        self.tf = tf
        self.files = files
        self.cache = {}
        self.missing = []

    def read(self, name: str):
        m = self.files.get(name)
        if m is None:
            return None
        return self.tf.extractfile(m).read().decode("utf-8", "replace")

    def entries(self, name: str, apply_filters: bool = True, _stack=()):
        """返回 [(kind, value, frozenset(attrs))]：include 已展开、过滤已应用。"""
        key = (name, apply_filters)
        if key in self.cache:
            return self.cache[key]
        self.cache[key] = []                     # 先占位，防止循环 include
        if name in _stack:
            return []
        text = self.read(name)
        if text is None:
            self.missing.append(name)
            return []
        out = []
        for line in text.splitlines():
            line = line.split("#", 1)[0].strip()
            if not line:
                continue
            toks = line.split()
            head, raw_attrs = toks[0], toks[1:]
            attrs = frozenset(a[1:] for a in raw_attrs if a.startswith("@"))
            if head.startswith("include:"):
                sub = self.entries(head[len("include:"):].strip(), apply_filters, _stack + (name,))
                if apply_filters and attrs:
                    req = [a[1:] for a in raw_attrs if a.startswith("@") and not a.startswith("@-")]
                    exc = [a[2:] for a in raw_attrs if a.startswith("@-")]
                    out.extend(e for e in sub
                               if all(r in e[2] for r in req) and not any(x in e[2] for x in exc))
                else:
                    out.extend(sub)
            elif head.startswith("domain:"):
                out.append(("suffix", head[7:], attrs))
            elif head.startswith("full:"):
                out.append(("exact", head[5:], attrs))
            elif head.startswith("keyword:"):
                out.append(("keyword", head[8:], attrs))
            elif head.startswith("regexp:"):
                out.append(("regex", head[7:], attrs))
            elif ":" not in head:
                out.append(("suffix", head, attrs))
        self.cache[key] = out
        return out


def is_covered(domain: str, suffixes) -> bool:
    """域名本身或任意一级父后缀在 suffixes 里（cn 覆盖 example.cn）。"""
    parts = domain.split(".")
    return any(".".join(parts[i:]) in suffixes for i in range(len(parts)))


def prune_subsumed(items):
    """父后缀已存在时丢弃其子域（包括一级父后缀，如 cn 覆盖 example.cn）。"""
    items = sorted(items, key=lambda x: (x.count("."), len(x), x))
    kept, kept_set = [], set()
    for d in items:
        parts = d.split(".")
        if any(".".join(parts[i:]) in kept_set for i in range(1, len(parts))):
            continue
        kept.append(d)
        kept_set.add(d)
    return sorted(kept)


def parse_cidr_list(text: str, version: int):
    """解析纯 CIDR 行列表；返回 (networks_sorted, 坏行, 过宽段, 重复数)。"""
    nets, bad, broad, dup = set(), [], [], 0
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        try:
            net = ipaddress.ip_network(line, strict=False)
        except ValueError:
            bad.append(line[:40])
            continue
        if net.version != version:
            bad.append(f"v{net.version}:{line}"[:40])
            continue
        if net.prefixlen < (V4_MIN_PREFIX if version == 4 else V6_MIN_PREFIX):
            broad.append(line[:40])
            continue
        if str(net) in nets:
            dup += 1
        nets.add(str(net))
    return sorted(nets, key=lambda s: (int(s.split("/")[1]), ipaddress.ip_network(s).network_address)), bad, broad, dup


DNSMASQ_SERVER = re.compile(r"^server=/([^/]+)/")


def parse_dnsmasq_domains(text: str, bare_allow=frozenset()):
    """解析 felixonmars/dnsmasq-china-list 的 server=/域名/上游 行。

    返回 (域名集合, 跳过行数)。跳过非 server= 行和过不了 norm_domain 的条目
    （felix 里除 cn/中文/品牌 TLD 之外的裸 TLD：top / wang 等，裸后缀太宽，不收）。
    """
    doms, skipped = set(), 0
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        m = DNSMASQ_SERVER.match(line)
        if not m:
            skipped += 1
            continue
        d = norm_domain(m.group(1), bare_allow)
        if d:
            doms.add(d)
        else:
            skipped += 1
    return doms, skipped


# ---------------------------------------------------------------- 组装

def collect():
    report = []

    raw = fetch(V2FLY_TAR, binary=True)
    report.append(f"v2fly tar {len(raw) / 1024:.0f} KB")
    tf = tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz")
    data_root = None
    for m in tf.getmembers():
        if m.name.endswith("/data") and m.isdir():
            data_root = m.name
            break
    if data_root is None:
        raise RuntimeError("v2fly tar 包里找不到 data/ 目录")
    # 直接从 tar 读，不落盘
    files = {}
    for m in tf.getmembers():
        if m.isfile() and m.name.startswith(data_root + "/"):
            files[m.name[len(data_root) + 1:]] = m
    report.append(f"v2fly data 文件 {len(files)} 个")

    tree = TarDLC(tf, files)

    # 裸 TLD 白名单：显式 48 个（cn + tld-cn 的 47 个）；tld-cn 新增条目需人工确认后同步改 sync.py / verify.py
    tld_text = tree.read("tld-cn")
    if tld_text is None:
        raise RuntimeError("v2fly tar 里缺少 data/tld-cn")
    tld_bare = {l.split("#", 1)[0].strip().lower()
                for l in tld_text.splitlines() if l.split("#", 1)[0].strip() and "." not in l.split("#", 1)[0].strip()}
    new_tlds = sorted(tld_bare - BARE_TLD_ALLOW)
    if new_tlds:
        raise RuntimeError(
            f"v2fly tld-cn 出现白名单外的新裸 TLD：{new_tlds}；确认后同步更新 sync.py / verify.py 的 BARE_TLD_ALLOW"
        )
    clash = sorted(BARE_TLD_ALLOW & BARE_TLD_DENY)
    if clash:
        raise RuntimeError(f"BARE_TLD_ALLOW 与黑名单冲突：{clash}")
    bare_allow = frozenset(BARE_TLD_ALLOW)
    report.append(f"裸 TLD 白名单（显式）：{len(bare_allow)} 个（tld-cn 里 {len(tld_bare)} 个）")

    suffix, exact, keyword, regex = set(), set(), set(), set()
    for root in V2FLY_ROOTS:
        for kind, value, _attrs in tree.entries(root):
            if kind == "regex":
                r = value.strip()
                if 3 < len(r) <= 120:
                    regex.add(r)
            elif kind == "keyword":
                k = value.strip().lower()
                if 1 < len(k) <= 60:
                    keyword.add(k)
            else:
                d = norm_domain(value, bare_allow)
                if d:
                    (suffix if kind == "suffix" else exact).add(d)
    if tree.missing:
        raise RuntimeError(
            f"v2fly data 缺少被 include 的文件：{sorted(set(tree.missing))[:10]}（上游改名/删除，需人工确认）"
        )
    report.append(
        f"v2fly cn 展开（属性过滤后）：后缀 {len(suffix)} / 精确 {len(exact)} / 关键词 {len(keyword)} / 正则 {len(regex)}"
    )
    # v2fly 单独的下限（在合并 felix、prune 之前检查——prune 后精确只剩 10 条，所以必须卡在这里）
    if len(suffix) < V2FLY_MIN["suffix"] or len(exact) < V2FLY_MIN["exact"] or len(regex) < V2FLY_MIN["regex"]:
        raise RuntimeError(
            f"v2fly cn 展开结果低于下限 {V2FLY_MIN}：实际 后缀 {len(suffix)} / 精确 {len(exact)} / 正则 {len(regex)}，"
            "疑似 v2fly 上游残缺或属性过滤逻辑失效"
        )

    # 口径：v2fly 标了 @!cn 的域名（中国公司的海外站/海外区域）不进直连集；felix 里出现也剔除
    unfiltered = tree.entries("geolocation-cn", apply_filters=False) + tree.entries("tld-cn", apply_filters=False)
    overseas = {v.strip().lower().rstrip(".")
                for k, v, a in unfiltered if "!cn" in a and k in ("suffix", "exact")}
    report.append(f"v2fly @!cn 海外站排除名单：{len(overseas)} 条")
    dropped_v2 = [d for d in (suffix | exact) if is_covered(d, overseas)]
    suffix = {d for d in suffix if not is_covered(d, overseas)}
    exact = {d for d in exact if not is_covered(d, overseas)}
    if dropped_v2:
        report.append(f"v2fly 集合里剔除 @!cn：{len(dropped_v2)} 条（例：{sorted(dropped_v2)[:5]}）")

    felix_text = fetch(FELIX_URL)
    felix, badf = parse_dnsmasq_domains(felix_text, bare_allow)
    report.append(f"felix dnsmasq-china-list 域名 {len(felix)} 条（跳过行 {badf}）")
    if len(felix) < FELIX_MIN_DOMAINS:
        raise RuntimeError(
            f"felix 域名 {len(felix)} 条 < 下限 {FELIX_MIN_DOMAINS}（跳过行 {badf}），疑似上游残缺/改版/格式变了"
        )
    if badf > max(BAD_ABS_MIN, len(felix_text.splitlines()) * BAD_RATIO_MAX):
        raise RuntimeError(f"felix 跳过行 {badf} 过多，疑似上游格式变化")
    hit_overseas = {d for d in felix if is_covered(d, overseas)}
    felix -= hit_overseas
    if hit_overseas:
        report.append(
            f"felix 剔除 v2fly @!cn 海外站：{len(hit_overseas)} 条（例：{sorted(hit_overseas)[:6]}）"
        )
    suffix_before = len(suffix)
    suffix |= felix
    report.append(
        f"合并后缀：{suffix_before} + {len(felix)} → 去重 {len(suffix)}"
        f"（交集 {suffix_before + len(felix) - len(suffix)}）"
    )

    suffix = set(prune_subsumed(suffix))
    exact = {d for d in exact if not is_covered(d, suffix)}
    report.append(f"prune 后：后缀 {len(suffix)} / 精确 {len(exact)}")

    v4_text = fetch(IPV4_URL)
    v6_text = fetch(IPV6_URL)
    v4, bad4, broad4, dup4 = parse_cidr_list(v4_text, 4)
    v6, bad6, broad6, dup6 = parse_cidr_list(v6_text, 6)
    for label, bad, broad, text in (("IPv4", bad4, broad4, v4_text), ("IPv6", bad6, broad6, v6_text)):
        if broad:
            raise RuntimeError(f"{label} 出现过宽段（前缀短于 /8 或 /16）：{broad[:5]}")
        if len(bad) > max(BAD_ABS_MIN, len(text.splitlines()) * BAD_RATIO_MAX):
            raise RuntimeError(f"{label} 坏行 {len(bad)} 过多：{bad[:5]}")
        if bad:
            log(f"{label} 坏行（已忽略）：{bad[:5]}")
    report.append(f"gaoyifan IPv4 {len(v4)} 条（坏行 {len(bad4)} / 重复 {dup4}）")
    report.append(f"gaoyifan IPv6 {len(v6)} 条（坏行 {len(bad6)} / 重复 {dup6}）")
    return suffix, exact, keyword, regex, v4, v6, report, bare_allow


def validate(suffix, exact, keyword, regex, v4, v6, bare_allow):
    for name, items in (("suffix", suffix), ("exact", exact), ("keyword", keyword),
                        ("regex", regex), ("ipv4", v4), ("ipv6", v6)):
        lo, hi = LIMITS[name]
        if not lo <= len(items) <= hi:
            raise ValueError(f"{name} 条数 {len(items)} 越界（允许 {lo}..{hi}），疑似上游残缺或误展开")

    if len(suffix) != len(set(suffix)) or len(v4) != len(set(v4)) or len(v6) != len(set(v6)):
        raise ValueError("存在重复条目")

    # 裸 TLD：只允许 cn + tld-cn 里列出的那些
    for d in list(suffix) + list(exact):
        if "." not in d and d not in bare_allow:
            raise ValueError(f"出现未授权的裸 TLD：{d}")
    if suffix & BARE_TLD_DENY or exact & BARE_TLD_DENY:
        raise ValueError(f"黑名单裸 TLD 混入：{sorted((suffix | exact) & BARE_TLD_DENY)}")

    joined = set(suffix) | set(exact)

    def covered(d):
        return d in joined or is_covered(d, suffix)

    # 覆盖度锚点：允许被子域/父后缀覆盖（qq.com 已覆盖 weixin.qq.com）
    for must in ("qq.com", "baidu.com", "bilibili.com", "taobao.com", "weixin.qq.com", "alipay.com", "cn"):
        if not covered(must):
            raise ValueError(f"缺少必备条目：{must}")

    # 国外域名 / 共享 CDN 后缀不得被覆盖（等于把代理域名送进直连）
    leaked = [d for d in FOREIGN_MUST_NOT if covered(d)]
    if leaked:
        raise ValueError(f"国外域名泄漏进中国规则集（本身或被父后缀覆盖）：{leaked}")
    # 关键词 / 正则同样会命中国外域名
    kw_leaked = [(k, d) for k in keyword for d in FOREIGN_MUST_NOT if k in d]
    if kw_leaked:
        raise ValueError(f"国外域名会被 domain_keyword_set 命中：{kw_leaked[:5]}")
    rx_leaked = []
    for r in regex:
        try:
            cre = re.compile(r)
        except re.error:
            continue
        hits = [d for d in FOREIGN_MUST_NOT if cre.search(d)]
        if hits:
            rx_leaked.append((r, hits[:3]))
    if rx_leaked:
        raise ValueError(f"国外域名会被 domain_regex_set 命中：{rx_leaked}")

    # IP 全部可解析 + 同族 + 不含过宽/私有/保留段
    v4_total = 0
    for s in v4:
        net = ipaddress.ip_network(s)
        if net.version != 4:
            raise ValueError(f"ip_cidr_set 里出现 IPv6：{s}")
        if (net.is_private or net.is_loopback or net.is_link_local
                or net.is_multicast or net.is_reserved or net.is_unspecified):
            raise ValueError(f"ip_cidr_set 含私有/保留/组播/未指定段：{s}")
        v4_total += net.num_addresses
    v6_total = 0
    for s in v6:
        net = ipaddress.ip_network(s)
        if net.version != 6:
            raise ValueError(f"ip_cidr6_set 里出现 IPv4：{s}")
        if (net.is_private or net.is_loopback or net.is_link_local
                or net.is_multicast or net.is_reserved or net.is_unspecified):
            raise ValueError(f"ip_cidr6_set 含私有/保留/组播/未指定段：{s}")
        v6_total += net.num_addresses
    if v4_total / 2 ** 32 > MAX_V4_FRACTION:
        raise ValueError(f"IPv4 覆盖 {v4_total / 2 ** 32:.1%} 超过上限 {MAX_V4_FRACTION:.0%}，疑似误收超大段")
    if v6_total / 2 ** 128 > MAX_V6_FRACTION:
        raise ValueError(f"IPv6 覆盖 {v6_total / 2 ** 128:.2%} 超过上限 {MAX_V6_FRACTION:.0%}，疑似误收超大段")

    for r in regex:
        re.compile(r)


# ---------------------------------------------------------------- 生成

HEADER = """\
# 中国规则集（Egern rule_set）
# 自动生成，请勿手改。生成器：rules/china/sync.py
# 上游：v2fly/domain-list-community · felixonmars/dnsmasq-china-list · gaoyifan/china-operator-ip
# 口径：中国大陆；v2fly 标 @!cn 的海外站（felix 同名的也剔除）不进直连
# 后缀 {ns} / 精确 {ne} / 关键词 {nk} / 正则 {nr}
# IPv4 {n4} 段 / IPv6 {n6} 段

# IP 类规则只用「已知目的 IP」判断，不为了匹配而额外做一次 DNS 解析
no_resolve: true
"""

_SAFE_SCALAR = re.compile(r"^[a-z0-9.][a-z0-9.\-]*$")


def yaml_scalar(s: str) -> str:
    """安全输出 YAML 标量：纯域名不加引号；正则/关键词等含特殊字符的一律加双引号（JSON 字符串是合法 YAML）。"""
    return s if _SAFE_SCALAR.match(s) else json.dumps(s, ensure_ascii=False)


def build(suffix, exact, keyword, regex, v4, v6):
    out = [HEADER.format(ns=len(suffix), ne=len(exact), nk=len(keyword), nr=len(regex),
                         n4=len(v4), n6=len(v6))]
    if suffix:
        out.append("domain_suffix_set:\n" + "\n".join(f"  - {yaml_scalar(d)}" for d in sorted(suffix)) + "\n")
    if exact:
        out.append("domain_set:\n" + "\n".join(f"  - {yaml_scalar(d)}" for d in sorted(exact)) + "\n")
    if keyword:
        out.append("domain_keyword_set:\n" + "\n".join(f"  - {yaml_scalar(k)}" for k in sorted(keyword)) + "\n")
    if regex:
        out.append("domain_regex_set:\n" + "\n".join(f"  - {yaml_scalar(r)}" for r in sorted(regex)) + "\n")
    out.append("ip_cidr_set:\n" + "\n".join(f"  - {s}" for s in v4) + "\n")
    out.append("ip_cidr6_set:\n" + "\n".join(f"  - {s}" for s in v6) + "\n")
    return "\n".join(out)


def build_txt(suffix, exact, keyword, regex, v4, v6):
    """通用文本版：Surge / Clash / Loon 的 RULESET 行；IP 行逐条带 no-resolve。

    文本版是 YAML 的子集：不含 domain_regex_set 的正则——
    DOMAIN-REGEX 只有 Clash/mihomo 认，Surge / Loon 的域名规则只有 DOMAIN / DOMAIN-SUFFIX /
    DOMAIN-KEYWORD / DOMAIN-WILDCARD，遇到未知规则类型会忽略或报错，所以不写进通用文本版。
    """
    L = [
        "# 中国规则集（通用文本：DOMAIN-SUFFIX / DOMAIN / DOMAIN-KEYWORD / IP-CIDR / IP-CIDR6）",
        "# 自动生成，请勿手改。生成器：rules/china/sync.py",
        f"# 后缀 {len(suffix)} / 精确 {len(exact)} / 关键词 {len(keyword)} / 正则 {len(regex)}"
        f" / IPv4 {len(v4)} / IPv6 {len(v6)}",
        f"# 文本版是 YAML 的子集：不含 domain_regex_set 的 {len(regex)} 条正则"
        "（DOMAIN-REGEX 仅 Clash/mihomo 语法，Surge/Loon 不支持；需要正则请用 china.yaml）",
        "",
    ]
    L += [f"DOMAIN-SUFFIX,{d}" for d in sorted(suffix)]
    L += [f"DOMAIN,{d}" for d in sorted(exact)]
    L += [f"DOMAIN-KEYWORD,{k}" for k in sorted(keyword)]
    L += [f"IP-CIDR,{s},no-resolve" for s in v4]
    L += [f"IP-CIDR6,{s},no-resolve" for s in v6]
    return "\n".join(L) + "\n"


def previous_counts(path: Path):
    """从已有产物的头部注释读回上一版条数（不解析 YAML，毫秒级）；没有或读不出返回 None。"""
    if not path.exists():
        return None
    try:
        head = path.read_text(encoding="utf-8", errors="replace")[:1024]
    except OSError:
        return None
    m = re.search(r"# 后缀 (\d+) / 精确 (\d+) / 关键词 (\d+) / 正则 (\d+)", head)
    m4 = re.search(r"# IPv4 (\d+) 段 / IPv6 (\d+) 段", head)
    if not (m and m4):
        return None
    return {"suffix": int(m.group(1)), "exact": int(m.group(2)), "keyword": int(m.group(3)),
            "regex": int(m.group(4)), "ipv4": int(m4.group(1)), "ipv6": int(m4.group(2))}


def check_delta(old, suffix, exact, keyword, regex, v4, v6):
    """与上一版产物比较条数；任一类别变化超过阈值就失败（CHINA_ALLOW_BIG_CHANGE=1 可放行）。"""
    if old is None:
        return []
    now = {"suffix": len(suffix), "exact": len(exact), "keyword": len(keyword),
           "regex": len(regex), "ipv4": len(v4), "ipv6": len(v6)}
    bad = []
    for k, n in now.items():
        o = old.get(k, 0)
        ratio, floor = MAX_DELTA[k]
        if abs(n - o) > max(floor, ratio * max(o, 1)):
            bad.append(f"{k}: {o} → {n}（{n - o:+d}，超过阈值 ±{ratio:.0%}/±{floor}）")
    if bad and os.environ.get("CHINA_ALLOW_BIG_CHANGE") != "1":
        raise RuntimeError(
            "与上一版产物条数变化过大，需人工确认（无误则加 CHINA_ALLOW_BIG_CHANGE=1 重跑）：\n    "
            + "\n    ".join(bad)
        )
    return bad


def write_if_changed(path: Path, text: str) -> bool:
    data = text.encode("utf-8")
    if path.exists() and path.read_bytes() == data:
        return False
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_bytes(data)                 # 先写临时文件，再原子替换
    os.replace(tmp, path)
    return True


def main():
    suffix, exact, keyword, regex, v4, v6, report, bare_allow = collect()
    validate(suffix, exact, keyword, regex, v4, v6, bare_allow)   # 校验不过 → 抛异常，旧产物不动
    delta_notes = check_delta(previous_counts(OUT_YAML), suffix, exact, keyword, regex, v4, v6)
    y, t = build(suffix, exact, keyword, regex, v4, v6), build_txt(suffix, exact, keyword, regex, v4, v6)
    cy = write_if_changed(OUT_YAML, y)
    ct = write_if_changed(OUT_TXT, t)
    for line in report:
        print("  " + line)
    for line in delta_notes:
        print("  [delta] " + line)
    print(f"  产出：后缀 {len(suffix)} / 精确 {len(exact)} / 关键词 {len(keyword)} / 正则 {len(regex)}"
          f" / IPv4 {len(v4)} / IPv6 {len(v6)}")
    print(f"  写入：china.yaml {'已更新' if cy else '无变化'}"
          f"（{len(y.encode()) / 1024:.0f} KB） / china.txt {'已更新' if ct else '无变化'}"
          f"（{len(t.encode()) / 1024:.0f} KB）")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:                                 # noqa: BLE001
        print(f"[FAIL] {exc}", file=sys.stderr)
        sys.exit(1)
