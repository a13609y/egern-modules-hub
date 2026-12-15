#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""通用增强（合一版）—— 绕过隧道 + 真实 IP + MITM 排除，一个模块搞定。

合并了原来三个模块：
  rules/lan-bypass            （bypass_tunnel_proxy + 一部分 real_ip + mitm 排除）
  rules/real-ip-domains       （real_ip_domains 核心）
  rules/real-ip-domains-extra （real_ip_domains 扩展）

几段各自怎么维护
  1.   bypass_tunnel_proxy  连接层豁免：绕过隧道 HTTP 代理、改走虚拟接口。组播 / 广播 /
                            本地域名只能走这一层。**静态**（不常变）。
  1.5  rules                私有网段：进入 Egern 的私有单播地址 REJECT-NO-DROP 快速失败；
                            IPv4 私有地址的 TCP 80/8080 端口、127.0.0.0/8、::1/128、
                            TAILSCALE_CIDR / TAILSCALE6_CIDR 直连。**静态**。
  2.   real_ip_domains      仍走隧道，但不用 Fake IP，Egern 会真的去上游解析并返回真实 IP。
                            **自动跟随上游**：每天从 GitHub 聚合并重生成。
  3.   mitm.excludes        只声明「别解密这些域名」，不会替任何域名开启 MITM。**静态**。

合并的代价：`real_ip_domains` 是纯字符串数组，没有 per-entry 的 disabled 开关，
所以原「核心 / 扩展」两档在这里并成一个列表。不想要音乐/游戏/工具那几段，
删掉 yaml 对应段落即可，但下次同步会加回来 —— 要长期去掉请改本文件里的 DROP_EXACT。

上游（只读 raw.githubusercontent，不调 API、不带 token）
  · Egern 配置的 real_ip_domains：fmz200、MeALiYeYe、lainbo、oceanxux、kanwox、Raphael689 等
  · Surge 的 always-real-ip：VirgilClyne/GetSomeFries、canff/surge

用法:
  python3 sync.py             # 拉上游 → 重写 general-enhanced.yaml
  python3 sync.py --check     # 有变化 exit 1（CI 用）
  python3 sync.py --dry-run   # 只打印，不落盘
"""
import argparse
import yaml
import re
import sys
import time
import urllib.request
from pathlib import Path
from urllib.parse import quote

HERE = Path(__file__).resolve().parent
OUT = HERE / "general-enhanced.yaml"
RAW = "https://raw.githubusercontent.com/%s/%s"

# ── 上游：Egern 配置里的 real_ip_domains ───────────────────────
EGERN_SOURCES = [
    ("fmz200/wool_scripts", "main", "Egern/config/Egern_iOS.yaml"),
    ("MeALiYeYe/ProxyConfigFiles", "main", "Egern/module/skipproxy.yaml"),
    ("lainbo/gists-hub", "master", "src/Egern/egern.local.yaml"),
    ("oceanxux/Rule_configuration", "main", "Egern.yaml"),
    ("kanwox/Proxy-Rule", "main", "Egern/Egern.yaml"),
    ("ifflagged/Romeo", "main", "Modules/Egern/fmz200/Egern_iOS.yaml"),
    ("ifflagged/Miami", "main", "Modules/Egern/fmz200/Egern_iOS.yaml"),
    ("Raphael689/RW", "main", "Egern/Raphael.yaml"),
    ("linchao10058/iOS-PROXY", "main", "Egern/Profile/Egern_linchao10058.yaml"),
    ("Jard1n/VPN_Tool", "main", "Egern/Egern.yaml"),
    ("ZLam/VPN", "main", "egern/config.yaml"),
    ("397552789/SR-Self-use-conf-module", "main", "egern.yaml"),
    ("Teakowa/Rules", "master", "templates/egern-lazy.yaml"),
    ("JoySky/proxy-rules", "main", "Egern/Egern-config.yaml"),
    ("byyoshen/Blink", "main", "Profiles/Egern.yaml"),
    ("yssqtao/plugins", "main", "conf/egern.conf"),
    ("anybodyiskiller-cpu/Profile", "main", "Egern/Egern.yaml"),
    ("Matrix-CN/IOS-Rules", "main", "Egern/Egern.yaml"),
    ("CaoXiaoMann/XiaoMan", "main", "Egern/XiaoManEgern3.0.yaml"),
    ("IvanSolis1989/Smart-Config-Kit", "main", "独立内核系/Egern/Egern.yaml"),
    ("axtyet/Luminous", "main", "wool_scripts/Egern/config/Egern_iOS.yaml"),
]

# ── 上游：Surge 的 always-real-ip（等价语义）───────────────────
SURGE_SOURCES = [
    ("VirgilClyne/GetSomeFries", "main", "sgmodule/General.sgmodule"),
    ("canff/surge", "main", "modules/skip-proxy.sgmodule"),
]

# ── 永不收录进 real_ip_domains：银行 / 运营商 / 支付 ───────────
# 这类域名要「真直连」，已经由上面的 bypass_tunnel_proxy + 直连 rules 处理。
DROP_PATTERNS = re.compile(
    r"(bank|abchina|psbc|cmb|ccb\b|icbc|unionpay|alipay|antgroup|aliyunpay|"
    r"tenpay|pingan|spdb|ecitic|\bcib\b|hxb|cgb|cbhb|cebbank|bankcomm|chinatelecom|"
    r"chinaunicom|cmcc|10086|10010|10099|189\.cn|wo\.cn|wosms|microdone|jegotrip|"
    r"icitymobile|nishub|enrichgw|id6\.me|id\.mail|opencloud|mdn\.open|hmrz|"
    r"cmpassport|weixin|ptlogin2|passport|boc\.)", re.I)

# 超宽泛 / 官方示例占位，收进来只会误伤
DROP_EXACT = {
    "*.cn", "*.direct", "*.test", "*.example", "*.invalid", "*.microsoft.com",
    "*", "*.com", "*.net", "*.org", "*.apple.com", "*.icloud.com", "*.qq.com",
    "*.myqcloud.com", "*.nvidia.com",
    "*.ea.com", "*.home", "*.jjvip8.com",
}

# 合法条目：字母数字连字符组成的标签，允许 * 与 ? 通配
LABEL = r"(\*|\*[a-z0-9?\-]+|[a-z0-9?\-]+)"
DOMAIN_RE = re.compile(r"^" + LABEL + r"(\." + LABEL + r"){0,7}$", re.I)

# ── 分类（决定输出里的分段与注释，不影响是否收录）─────────────
GROUPS = [
    ("lan", "局域网 / 本地 / 内网命名",
     r"\.lan$|\.local$|localhost|home\.arpa|localdomain|ipv6\.microsoft|routerlogin|\.direct$"),
    ("portal", "门户检测 · STUN · 主机联机（Nintendo / PlayStation / Xbox / Battle.net）",
     r"stun|turn\.|msftncsi|msftconnecttest|detectportal|connectivitycheck|captive|"
     r"network-test|resolver\d*\.opendns|nintendo|playstation|xbox|battle\.net|battlenet|"
     r"blzstatic|blizzard|syncthing"),
    ("ntp", "NTP / 时间同步",
     r"\bntp[0-9?]*\.|^ntp|\.ntp|time[0-9?]*\.|time\.(com|gov|edu|apple|android|windows)|"
     r"pool\.ntp|timezone"),
    ("push", "Apple 推送 / iCloud / iTunes",
     r"push\.apple|gateway\.icloud|weather-data|itunes|apple\.com|icloud|apple-dns"),
    ("nas", "NAS / 远程访问 / 内网穿透",
     r"synology|unifi|plex|qnap|rustdesk|tailscale|gl-inet|ddns|myds\.me|zerotier|wireguard"),
    ("media", "音乐 / 影音版权校验",
     r"music|163\.com|126\.net|kugou|kuwo|migu|joox|xiami|qqmusic|y\.qq|stream\.qq|"
     r"bilivideo|bilibili|bilicdn|netflix|appboot|spotify|youtube|soundcloud|deezer|tidal|"
     r"huya|douyu"),
    ("games", "第三方游戏平台（Steam / EA / Epic / Riot / Wargaming）",
     r"steam|ea\.com|epicgames|riotgames|origin\.com|wargaming|wotgame|wowsgame|wggames|"
     r"bnetshop|bnet\.cn|pscdn|psnprofiles|ubisoft|garena|supercell|mihoyo|hoyoverse|pvp\.net"),
    ("misc", "工具 / 免登录 / 其他",
     r"sslip|nip\.io|golang|xoyocdn|lancache|no-ip|dyndns|adguard|yinxiang|digicert|"
     r"letsencrypt|lencr\.org|doh\.|ocsp|safebrowsing|nvidia|myqcloud|asus\.com|"
     r"cable\.auth|auth\.com|jjvip|teredo|bing\.com|douyu"),
]


def classify(domain: str):
    d = domain.lower()
    for key, _title, pat in GROUPS:
        if re.search(pat, d):
            return key
    return "misc"


def clean(domain: str) -> str:
    d = domain.strip()
    d = re.split(r"\s#", d)[0]             # 行尾注释
    d = d.strip().strip("\"',").strip()    # 引号 / 逗号（可能叠着）
    d = re.sub(r"^\$\{?[A-Za-z_]+\}?$", "", d)  # 变量占位
    return d.lower()


def acceptable(d: str) -> bool:
    if not d or len(d) > 120:
        return False
    if any(c in d for c in " \t:()"):
        return False
    if "*" in d[2:] if d.startswith("*.") else "*" in d:
        return False                       # *.stun.* / stun.*.* 这类中间带星的写法文档没说支持

    if d.lower() in DROP_EXACT:
        return False
    if re.fullmatch(r"[\d./:]+", d):       # 纯 IP / CIDR
        return False
    if DROP_PATTERNS.search(d):
        return False
    if not DOMAIN_RE.match(d):             # 上游手滑拼出来的脏条目
        return False
    return True


CORE = {
    "*.local", "*.lan", "*.home.arpa", "*.localhost", "captive.apple.com",
    "time.apple.com", "*.push.apple.com", "stun.l.google.com", "*.pool.ntp.org",
}


def parse_blocks(text: str):
    try:
        document = yaml.load(text, Loader=getattr(yaml, "CSafeLoader", yaml.SafeLoader))
    except (yaml.YAMLError, RecursionError):
        document = None
    if isinstance(document, dict):
        domains = document.get("real_ip_domains")
        if isinstance(domains, list):
            return [clean(item) for item in domains if isinstance(item, str)]
    return parse_text(text)


def parse_text(text: str):
    """抓 real_ip_domains / always-real-ip 的取值（YAML 列表 / 行内 flow / '=' 赋值）。"""
    out = []
    lines = text.splitlines()
    key_re = re.compile(
        r"^(\s*)[\"'#\[\]]?[\s]*(real[_-]ip[_-]domains|always[_-]real[_-]ip)[\"']?\s*([:=])\s*(.*)$",
        re.I)
    for i, line in enumerate(lines):
        if line.lstrip().startswith("#"):
            continue
        m = key_re.match(line)
        if not m:
            continue
        indent = len(m.group(1))
        rest = re.split(r"(?:^|\s)#", m.group(4).strip())[0].strip()
        if rest.startswith("["):           # 行内 flow 列表
            body, j = rest, i + 1
            while "]" not in body and j < len(lines):
                body += " " + lines[j].strip()
                j += 1
            if "]" in body:
                out += [clean(x) for x in body[1:body.rfind("]")].split(",")]
            continue
        if rest:                           # Surge: always-real-ip = %INSERT% a, b
            out += [clean(x) for x in rest.replace("%INSERT%", "").split(",")]
            continue
        j = i + 1
        while j < len(lines):
            ln = lines[j]
            if not ln.strip() or ln.lstrip().startswith("#"):
                j += 1
                continue
            ind = len(ln) - len(ln.lstrip())
            s = ln.strip()
            if ind < indent:
                break
            if ind == indent and not s.startswith("- "):
                break
            if s.startswith("- "):
                out.append(clean(s[2:].strip()))
            elif not s.startswith("#"):
                break
            j += 1
    return out


def fetch(url: str, retries: int = 1) -> str:
    """被动拉取 raw.githubusercontent，不碰 API、不带 token。

    每天只跑一次、二十来个请求，属于 GitHub 完全不关注的量级；
    这里仍然加 0.3s 间隔与一次退避重试，纯粹是为了不把上游打疼。
    """
    req = urllib.request.Request(url, headers={"User-Agent": "egern-general-enhanced-sync/1.0"})
    for attempt in range(retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=25) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as e:
            if attempt == retries:
                print(f"   ! {url.split('/')[4]}: {e}", file=sys.stderr)
                return ""
            time.sleep(2)


def collect():
    found = {}
    downloaded = ok_sources = 0
    sources = EGERN_SOURCES + SURGE_SOURCES
    for repo, branch, path in sources:
        url = (RAW % (repo, branch)) + "/" + quote(path, safe="/")
        text = fetch(url)
        time.sleep(0.3)
        if not text:
            continue
        downloaded += 1
        got = {domain for domain in parse_blocks(text) if acceptable(domain)}
        if got:
            ok_sources += 1
        for d in got:
            found.setdefault(d, set()).add(repo)
        print(f"   {repo}: {len(got)}")
    print(f"下载 {downloaded}/{len(sources)}，有效 {ok_sources}/{len(sources)}")
    for domain in CORE:
        found.setdefault(domain, set()).add("core")
    return found, ok_sources, len(sources)


def validate(found, ok_sources, total_sources):
    """写入前的护栏：上游集体挂掉 / 上游被放毒时不落盘。"""
    broad = [d for d in found if d.startswith("*.") and len(d[2:].split(".")) <= 2]
    problems = []
    if ok_sources < 15:
        problems.append(f"有效上游只有 {ok_sources}/{total_sources}")
    if not 120 <= len(found) <= 220:
        problems.append(f"real_ip_domains 条数异常：{len(found)}")
    if len(broad) > 52:
        problems.append(f"宽泛通配条目异常：{len(broad)}")
    if OUT.exists():
        previous = yaml.safe_load(OUT.read_text(encoding="utf-8"))["real_ip_domains"]
        if not isinstance(previous, list) or not previous:
            raise SystemExit("旧名单异常，停止同步")
        old = set(previous)
        added = set(found) - old
        removed = old - set(found)
        print("新增：", sorted(added), "删除：", sorted(removed))
        if (len(removed) > len(old) * 0.15 or len(added) > len(old) * 0.25
                or len(added | removed) > len(old) * 0.30):
            problems.append("域名变化超限，请人工检查")
    if problems:
        raise SystemExit("拒绝写入：" + "；".join(problems))

# ── 静态段 1：绕过隧道（连接层豁免）────────────────────────────
BYPASS_GROUPS = [
    ("本地与内网名字", [
        "localhost", "*.localhost", "*.local", "*.lan", "*.direct", "*.home.arpa",
    ]),
    ("本机 / 私有网段", [
        "127.0.0.0/8",
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "169.254.0.0/16",
    ]),
    ("CGNAT / Apple 自有段", [
        "{{{TAILSCALE_CIDR}}}",  # 由主配置引用时的 compat_arguments 传入，默认 0.0.0.0/32 = 不绕过
        "17.0.0.0/8",            # Apple 部分服务对代理敏感
    ]),
    ("IPv4 组播 / 广播（mDNS、SSDP、DHCP、NetBIOS）", [
        "224.0.0.0/4", "255.255.255.255/32",
    ]),
    ("IPv6 本机 / 私有 / 组播", [
        "::1/128",
        "{{{TAILSCALE6_CIDR}}}",
        "fc00::/7",
        "fe80::/10",
        "ff00::/8",
    ]),
    ("连通性检测与崩溃上报（被劫持会误判「无网络」）", [
        "captive.apple.com", "*.captive.apple.com", "e.crashlytics.com", "*.crashlytics.com",
    ]),
    ("会主动检测代理、直连成功率更高的国内 App（不需要可整段删）", [
        "www.baidu.com", "www.163.com", "passenger.t3go.cn", "gate.lagou.com",
        "www.shanbay.com", "www.boc.com", "www.abchina.com.cn", "*.abchina.com.cn",
        "www.ccb.com", "*.ccb.com", "yunbusiness.ccb.com", "*.psbc.com",
        "login-service.mobile-bank.psbc.com", "mobile-bank.psbc.com",
        "wxh.wo.cn", "emm.deltaww.com.cn", "id6.me",
    ]),
]

# ── 静态段 1.5：私有网段处理 ───────────────────────────────────
PRIVATE_RULES = """# ============================================================
# 1.5 私有网段处理
# 私有单播地址进入规则层后 REJECT-NO-DROP 快速失败，避免 App 探活时等连接超时。
# bypass_tunnel_proxy 只是绕过隧道 HTTP 代理、改走 VIF，规则仍会匹配；
# 上级网关是下面 80/8080 的 and 例外打开的（实测）。
# 前提：主配置不要同时开启 include_all_networks + include_local_networks。
# no_resolve: true 表示只匹配已解析 IP，不为域名流量触发 DNS 解析。
# 私有网段同时在 bypass_tunnel_proxy 里，但仍会进入这里匹配规则。
# IPv4 私有地址的 TCP 80 / 8080 单独放行，其余端口快速拒绝（SDK 探活多为 HTTPS/UDP）。
# ============================================================
rules:
  - ip_cidr:
      match: "{{{TAILSCALE_CIDR}}}"
      policy: DIRECT
      no_resolve: true
  - ip_cidr:
      match: 127.0.0.0/8
      policy: DIRECT
      no_resolve: true
  # 私有地址的网页端口放行：上级路由 / NAS / 打印机面板走 HTTP 常落在别的网段，
  # 不放行的话浏览器打不开管理页。只开 80 / 8080，HTTPS 与 UDP 探活仍快速拒绝。
  - and:
      match:
        - ip_cidr:
            match: 10.0.0.0/8
            no_resolve: true
        - dest_port:
            match: "80,8080"
        - protocol:
            match: tcp
      policy: DIRECT
  - and:
      match:
        - ip_cidr:
            match: 172.16.0.0/12
            no_resolve: true
        - dest_port:
            match: "80,8080"
        - protocol:
            match: tcp
      policy: DIRECT
  - and:
      match:
        - ip_cidr:
            match: 192.168.0.0/16
            no_resolve: true
        - dest_port:
            match: "80,8080"
        - protocol:
            match: tcp
      policy: DIRECT
  - and:
      match:
        - ip_cidr:
            match: 169.254.0.0/16
            no_resolve: true
        - dest_port:
            match: "80,8080"
        - protocol:
            match: tcp
      policy: DIRECT
  - ip_cidr:
      match: 10.0.0.0/8
      policy: REJECT-NO-DROP
      no_resolve: true
  - ip_cidr:
      match: 172.16.0.0/12
      policy: REJECT-NO-DROP
      no_resolve: true
  - ip_cidr:
      match: 192.168.0.0/16
      policy: REJECT-NO-DROP
      no_resolve: true
  - ip_cidr:
      match: 169.254.0.0/16
      policy: REJECT-NO-DROP
      no_resolve: true
  - ip_cidr6:
      match: "::1/128"
      policy: DIRECT
      no_resolve: true
  - ip_cidr6:
      match: "{{{TAILSCALE6_CIDR}}}"
      policy: DIRECT
      no_resolve: true
  - ip_cidr6:
      match: "fc00::/7"
      policy: REJECT-NO-DROP
      no_resolve: true
  - ip_cidr6:
      match: "fe80::/10"
      policy: REJECT-NO-DROP
      no_resolve: true"""

# ── 静态段 3：MITM 排除 ───────────────────────────────────────
MITM_GROUPS = [
    ("证书钉扎，解密即断连", [
        "*.facebook.com", "*.instagram.com", "*.twitter.com",
        "*.snssdk.com", "*.pstatp.com",
    ]),
    ("系统关键服务，不能碰", [
        "gateway.icloud.com", "gateway.icloud.com.cn", "weather-data.apple.com",
        "buy.itunes.apple.com", "play.itunes.apple.com",
        "play-edge.itunes.apple.com", "ios.chat.openai.com",
    ]),
]


def render_real_ip(found) -> str:
    groups = {}
    for d in found:
        groups.setdefault(classify(d), []).append(d)
    lines = []
    for key, title, _pat in GROUPS:
        items = sorted(groups.get(key, []), key=str.lower)
        if not items:
            continue
        lines.append(f"  # ── {title}：{len(items)} 条")
        lines += [f'  - "{d}"' for d in items]
        lines.append("")
    while lines and not lines[-1].strip():
        lines.pop()
    return "\n".join(lines)


def render_static(groups, indent: int = 2) -> str:
    pad = " " * indent
    lines = []
    for title, items in groups:
        lines.append(f"{pad}# —— {title} ——")
        lines += [f'{pad}- "{x}"' for x in items]
        lines.append("")
    while lines and not lines[-1].strip():
        lines.pop()
    return "\n".join(lines)


def build(found) -> str:
    total = len(found)
    bypass_n = sum(len(v) for _t, v in BYPASS_GROUPS)
    mitm_n = sum(len(v) for _t, v in MITM_GROUPS)
    return f"""name: 通用增强（合一版 · General Enhanced）
description: >-
  三合一：①私有网段/组播/本地域名在连接层绕过隧道 HTTP 代理，仍进入 Egern 的
  私有单播地址快速拒绝 ②门户检测、STUN、主机联机、NTP、推送、NAS、
  音乐版权等用真实 IP 解析（不用 Fake IP）③证书钉扎与系统关键服务不做 MITM。
author: a13609y
homepage: https://github.com/a13609y/egern-modules-hub/tree/main/rules/general-enhanced
manual: https://github.com/a13609y/egern-modules-hub/blob/main/rules/general-enhanced/README.md
icon: network

compat_arguments:
  TAILSCALE_CIDR: "0.0.0.0/32"
  TAILSCALE6_CIDR: "::/128"
compat_arguments_desc: >-
  TAILSCALE_CIDR：默认 0.0.0.0/32 不绕过。需要整段直连时，
  在主配置引用本模块处写 compat_arguments: {{TAILSCALE_CIDR: "100.64.0.0/10"}}。
  TAILSCALE6_CIDR：默认 ::/128 不绕过。需要 Tailscale IPv6 直连时，
  写 compat_arguments: {{TAILSCALE6_CIDR: "fd7a:115c:a1e0::/48"}}。

# ============================================================
# 本文件的 real_ip_domains 段由 sync.py 自动生成，请勿手改
# （改了下次同步会被覆盖）。bypass_tunnel_proxy / rules / mitm 段是静态的，
# 要改请改 sync.py 里的 BYPASS_GROUPS / PRIVATE_RULES / MITM_GROUPS。
# 当前：绕过 {bypass_n} 条 · 真实 IP {total} 条 · MITM 排除 {mitm_n} 条
# ============================================================

# ============================================================
# 1. 绕过隧道（连接层豁免）
# 命中这里的目标绕过隧道 HTTP 代理、改走虚拟接口，规则仍会继续匹配。
# 私有网段 / 链路本地 / 组播 / 广播放在这一层：绕过隧道 HTTP 代理、改走 VIF。
# 注意这并不等于 DIRECT —— 规则仍会匹配；网关能打开靠的是 1.5 段 80/8080 的例外。
# ============================================================
bypass_tunnel_proxy:
{render_static(BYPASS_GROUPS)}

{PRIVATE_RULES}
# ============================================================
# 2. 真实 IP 解析（仍走隧道，但不用 Fake IP）
# Fake IP 会让这些服务拿到虚假地址：联机匹配失败、CDN 调度错、版权/音质校验失败、
# 免流自服务认不出手机号、NTP 校时错乱、推送注册失败。
# 名单每天从上游聚合；银行 / 运营商 / 支付不在这里（它们要的是上面第 1 段）。
# ============================================================
real_ip_domains:
{render_real_ip(found)}

# ============================================================
# 3. MITM 排除
# 这些域名即使被主配置的 MITM 命中也不解密：证书钉扎的 App 一解密就白屏/断连。
# 只声明排除，不会替你把任何域名放进 MITM。
# ============================================================
mitm:
  hostnames:
    excludes:
{render_static(MITM_GROUPS, 6)}
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    print("拉上游:")
    found, ok_sources, total_sources = collect()
    validate(found, ok_sources, total_sources)
    content = build(found)
    print(f"有效来源 {ok_sources}/{total_sources}；去重后 real_ip_domains {len(found)} 条")

    if args.dry_run:
        print(content)
        return

    old = OUT.read_text(encoding="utf-8") if OUT.exists() else ""
    if args.check:
        print(f"{OUT.name} {'有变化' if old != content else '无变化'}")
        sys.exit(1 if old != content else 0)

    if old == content:
        print(f"{OUT.name} 无变化")
        return
    tmp = OUT.with_suffix(".tmp")
    tmp.write_text(content, encoding="utf-8")
    tmp.replace(OUT)
    print(f"写入 {OUT.name}")


if __name__ == "__main__":
    main()
