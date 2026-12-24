#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 YouTube 增强（Egern 原生 YAML）—— rules/youtube/sync.py

每次运行都**自动跟随上游 main 的最新提交**（不再有手改的 PIN）：

  1. 先用 GitHub REST API（无认证）解析两个上游仓库 main 的 HEAD：
       GET https://api.github.com/repos/IBL3ND/module/commits/main
       GET https://api.github.com/repos/IBL3ND/js/commits/main
     环境里若有 GITHUB_TOKEN / GH_TOKEN，仅作为 `Authorization` 头提升速率限制，
     其值从不打印、不写盘。
  2. 同一个 run 内**每个仓库只锁定一个 commit SHA**，四个文件都从
       https://raw.githubusercontent.com/<repo>/<resolved_sha>/<path>
     读取，因此生成物不会出现「YAML 来自 A 提交、脚本来自 B 提交」的版本混合。
  3. 每个文件读取后计算 sha256，连同 repo / commit / path / bytes 写入可审计的
     `SOURCE.lock`（外加生成物自身的 sha256 与派生计数）。上游一变，lock 就变，
     因此每日 cron 的提交是可复核的「从 X 到 Y」的变更。
  4. 只做文本转换，**绝不执行**下载回来的 JS；静态扫描拒绝新增外联主机与危险 API。

任一环节失败（API / 下载 / YAML 结构 / schema / 静态扫描 / 自检断言）→ 非零退出，
且**不写任何文件**，上一版生成物原样保留。

用法：
  python3 rules/youtube/sync.py            # 解析上游 main → 重新生成（无变化则不写）
  python3 rules/youtube/sync.py --check    # 只校验不写盘（CI 与本地验收用）
  python3 rules/youtube/sync.py --rev IBL3ND/js=<40位sha> --rev IBL3ND/module=<40位sha>
                                           # 手工锁定某次 run 的 SHA（离线复现 / 排障）
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = "https://raw.githubusercontent.com/a13609y/egern-modules-hub/main/rules/youtube"
HUB = "https://github.com/a13609y/egern-modules-hub"
API = "https://api.github.com"
UA = "egern-modules-hub-sync/2.0"
SHA_RE = re.compile(r"^[0-9a-f]{40}$")

# key -> (仓库, 路径)。路径相对仓库根；脚本路径与上游 Egern-YouTube.yaml 的 script_url 同名。
SOURCES = {
    "module": ("IBL3ND/module", "Egern-YouTube.yaml"),
    "request": ("IBL3ND/js", "youtube-request.js"),
    "response": ("IBL3ND/js", "youtube-response.js"),
    "dual_subs": ("IBL3ND/js", "YT-CC-ASR-Auto.js"),
}
# 只允许从这两个仓库取源；出现别的仓库必须人工改白名单（防止被上游改成任意地址）
ALLOWED_REPOS = {"IBL3ND/module", "IBL3ND/js"}

# 上游新增、本仓库**明确不移植**的脚本：只做白名单跳过，未知脚本仍按原逻辑硬失败。
# 跳过原因要写清楚，输出里会列出（skip=...），README 同步记录。
SKIP_UPSTREAM_SCRIPTS = {
    # 2026-12-23 上游 IBL3ND/js 新增：YouTube 顶部标签自定义（隐藏/改文字），
    # 需要在 env_schema 里加 10 个新开关并另做适配，本仓库暂不移植（不影响去广告）。
    "youtube-chip.js": "顶部标签自定义（测试版），未移植",
}
BRANCH = "main"
MAX_BYTES = 4 * 1024 * 1024

# key, 默认, UI 名称, 说明（顺序即菜单顺序）
TOGGLES = [
    ("blockUpload", False,"隐藏「上传」入口", "隐藏导航栏中的「上传」入口"),
    ("blockShorts", False,"隐藏「Shorts」入口", "隐藏导航栏中的「Shorts」入口"),
    ("autoHd", False,"自动最高画质", "优先使用最高可用画质，并阻止自动降低画质"),
    ("blockGames", False,"隐藏小游戏推荐", "隐藏 YouTube Playables（小游戏）推荐"),
    ("blockVerticalLive", False,"隐藏竖屏直播推荐", "隐藏各界面中的竖屏直播推荐"),
    ("jumpAhead", False,"启用 Jump Ahead", "启用原生「Jump Ahead」跳转按钮，并去除其推广提示"),
    ("blockStore", False,"隐藏商店和购物板块", "隐藏视频下方和频道主页中的创作者商店、购物板块"),
    ("nativeDownload", False,"原生下载（实验性）", "实验性原生下载；未设置画质时使用 720p，服务器限制仍可能生效"),
    ("shortsAdFallback", False, "Shorts 广告兜底识别",
     "当竖屏广告卡不在已知字段（顶层 field 4）时，按 adClientParams 形状再找一遍；启发式，可能误伤，默认关闭"),
]
TOGGLE_KEYS = [t[0] for t in TOGGLES]
BUNDLE = {"youtube-request.js": ("request", "youtube-request.js"),
          "youtube-response.js": ("response", "youtube-response.js"),
          "YT-CC-ASR-Auto.js": ("dual_subs", "youtube-dual-subs.js")}
BUNDLE_SRC = {v[0]: v[1] for v in BUNDLE.values()}
# OAD 规则：上游那条 googlevideo 的 &oad 空体 respond 有且仅有一处特例变换。
# 用户真机反馈三种做法，各自取舍如下（如实记录）：
#   窄匹配 + http://reject-video/ 空 MP4：起播流畅，但**窄匹配会漏广告**
#     （排除 dclk_video_ads / videoplayback / initplayback 且强制 &oad 为参数边界，会放过部分 OAD 变体）；
#   纯宽匹配 + http://reject/ 空 404：广告拦得干净，但**起播会卡**
#     （起播握手 initplayback?...&oad 被一并砍掉）；
#   折中：宽匹配覆盖广告变体 + 只把 initplayback 起播握手排除在外 + 空 404。
# 用户对本地折中测试版 /var/minis/workspace/youtube-oad-hybrid-test.yaml 反馈「不错」，正式模块即落地
# 该文件的两行（逐字一致）：
#   match    ^https?:\/\/[\w-]+\.googlevideo\.com\/(?!(dclk_video_ads|videoplayback\?|initplayback\?)).+&oad
#   拒绝方式 http://reject/（空 404 响应）
# 上游那条 match 必须逐字等于 OAD_UPSTREAM_MATCHES 里的已知字面量才允许变换；
# 结构不符 / 条数不为 1 一律硬失败（写盘之前），未知形状不写盘。
# 上游这条 match 只认这几份**已知**字面量（都实测存在过或曾发布过）：
#   未排除 initplayback 一代（f1987457，本模块上一版输出）：200（6cb7c889）→ 404（f1987457）
#   排除 initplayback（无 \?）一代（bd717c54）：404（bd717c54）→ 200（更早版本）
#   排除 initplayback\? 的折中形状（本模块当前输出；上游若用同一写法也能直接接住）：200 / 404
# 输出与上游动作无关：恒为本模块维护者指定的折中版 match + http://reject/，动作在已知集合内即放行。
OAD_UPSTREAM_MATCHES = {
    r"^https?:\/\/[\w-]+\.googlevideo\.com\/(?!(dclk_video_ads|videoplayback\?)).+&oad": (200, 404),
    r"^https?:\/\/[\w-]+\.googlevideo\.com\/(?!(dclk_video_ads|videoplayback\?|initplayback)).+&oad": (404, 200),
    r"^https?:\/\/[\w-]+\.googlevideo\.com\/(?!(dclk_video_ads|videoplayback\?|initplayback\?)).+&oad": (200, 404),
}
OAD_UPSTREAM_MATCH = next(iter(OAD_UPSTREAM_MATCHES))  # 兼容旧引用：见 OAD_UPSTREAM_MATCHES
OAD_MATCH = r"^https?:\/\/[\w-]+\.googlevideo\.com\/(?!(dclk_video_ads|videoplayback\?|initplayback\?)).+&oad"
OAD_LOCATION = "http://reject/"  # 空 404：按用户认可的折中测试版，宽匹配 + 仅排除起播握手 + 空响应
# 上游允许的外联主机（字幕翻译是唯一的出站请求）；出现新主机即人工复核
ALLOWED_HOSTS = {"translate.googleapis.com"}

TOP_ALLOWED = {"name", "description", "author", "homepage", "icon", "open_url",
               "env_schema", "rules", "url_rewrites", "scriptings", "mitm"}

LOCK_NAME = "SOURCE.lock"

# ── Egern 适配层 / 修复（本仓库对上游的全部改动都集中在这一段，便于审计）────────────
# 1) 适配层：上游脚本是 Surge 风格（$request/$response/$done/$persistentStore/$httpClient），
#    Egern 官方 API 只有 ctx。bundle() 把上游正文包进一个闭包，闭包参数就是这几个 Surge 全局，
#    由 ctx 实现并把 $done(...) 转成 ctx 的返回值；外层 async 函数 await 到 $done 才返回。
# 2) 超时 / 体积：Egern 默认 timeout 10s、max_size 1MB；字幕翻译最坏要 30s+，故显式设置；
#    max_size 文档只写了「字节数」，没有 -1 的说明，改为明确的 20MiB。
# 3) 协议大小写：Egern 文档里 protocol 取值全是小写（udp/quic…），上游写的 UDP 统一转小写。
# 4) dual-subs 脚本的 8 处小补丁见 DUAL_SUBS_PATCHES：HTTPS 回退、固定简中目标、缓存上限。
MAX_SIZE_BYTES = 20 * 1024 * 1024
TIMEOUT_BY_KIND = {"http_request": 15, "http_response": 30}
TIMEOUT_BY_NAME = {"youtube.single.dual-subs": 90}
DUAL_SUBS_PATCHES = [
    # (说明, 旧文本, 新文本)
    ("字幕翻译改走 https",
     '"http://translate.googleapis.com/translate_a/single',
     '"https://translate.googleapis.com/translate_a/single'),
    ("https 失败时回退 http；一旦失败，本次翻译后续分片直接走 http（避免每片都先等一次 https 超时）",
     'try { res = await httpGet(url); } catch (_) { return null; }',
     'const __tryHttps = !__preferHttp;\n'
     '        try { res = await httpGet(__tryHttps ? url : url.replace(/^https:/, "http:")); } catch (_) { res = null; }\n'
     '        if ((!res || (res.status || 0) < 200 || (res.status || 0) >= 300 || !res.body) && __tryHttps) {\n'
     '          __preferHttp = true;\n'
     '          try { res = await httpGet(url.replace(/^https:/, "http:")); } catch (_) { res = null; }\n'
     '        }\n'
     '        if (!res) return null;'),
    ("声明 __preferHttp（每次翻译一份）",
     'function httpGet(url) {',
     'let __preferHttp = false;\n      function httpGet(url) {'),
    ("字幕翻译目标固定简体中文，不再读取 tlang 或记忆目标语言",
     '      const explicitTarget = queryParam(requestUrl, "tlang");\n\n      let targetLang = normalizeLang(explicitTarget || storeGet("ytdual:lastTarget") || "zh-CN", "zh-CN");',
     '      const targetLang = "zh-CN";'),
    ("移除固定目标语言下无效的同语言回退和持久化",
     '      if (!explicitTarget && sameBaseLang(sourceLang, targetLang)) targetLang = "zh-CN";\n\n      if (explicitTarget) storeSet("ytdual:lastTarget", targetLang);',
     ''),
    ("移除不再使用的语言比较函数",
     '    function sameBaseLang(a, b) {\n\n      a = String(a || "").toLowerCase().split(/[-_]/)[0];\n\n      b = String(b || "").toLowerCase().split(/[-_]/)[0];\n\n      return !!a && a !== "auto" && a === b;\n\n    }\n\n',
     ''),
    ("字幕缓存加索引并限量（最多 40 份，超出淘汰最旧）",
     'function storeSet(k, v) { try { $persistentStore.write(String(v), k); } catch (_) {} }',
     'function storeSet(k, v) { try { $persistentStore.write(String(v), k); } catch (_) {} }\n'
     '    function cachePut(k, v) {\n'
     '      try {\n'
     '        let idx = [];\n'
     '        try { idx = JSON.parse(storeGet("ytdual:idx") || "[]"); } catch (_) { idx = []; }\n'
     '        if (!Array.isArray(idx)) idx = [];\n'
     '        idx = idx.filter(function (x) { return x !== k; });\n'
     '        idx.push(k);\n'
     '        while (idx.length > 40) {\n'
     '          const old = idx.shift();\n'
     '          try { $persistentStore.write(null, old); } catch (_) {}\n'
     '        }\n'
     '        storeSet(k, v);\n'
     '        storeSet("ytdual:idx", JSON.stringify(idx));\n'
     '      } catch (_) {}\n'
     '    }'),
    ("翻译结果走 cachePut",
     'storeSet(bodyCacheKey, outText);',
     'cachePut(bodyCacheKey, outText);'),
]

ADAPTER_PRE = r"""  // ==== YT_EGERN_ADAPTER begin：Surge 接口 → Egern ctx（由 sync.py 生成，勿手改）====
  const __lc = function (o) {
    const m = {};
    Object.keys(o || {}).forEach(function (k) { m[k.toLowerCase()] = o[k]; });
    return m;
  };
  const __plain = function (h) {
    const o = {};
    if (!h) return o;
    try { if (typeof h.forEach === "function") h.forEach(function (v, k) { o[k] = v; }); } catch (e) {}
    if (!Object.keys(o).length) {
      try { if (typeof h.entries === "function") for (const kv of h.entries()) o[kv[0]] = kv[1]; } catch (e) {}
    }
    if (!Object.keys(o).length) {
      try {
        Object.keys(h).forEach(function (k) {
          const v = h[k];
          if (typeof v !== "function") o[k] = Array.isArray(v) ? v.join(", ") : v;
        });
      } catch (e) {}
    }
    // Egern 的 Headers 只文档化了 get/getAll/has/set/append/delete 与属性访问，
    // 枚举接口（forEach/entries/Object.keys）不保证可用；枚举不出东西时按已知键回探。
    const __probe = ["cookie", "user-agent", "content-type", "content-length", "authorization",
      "range", "origin", "referer", "accept", "accept-encoding", "accept-language",
      "x-youtube-client-name", "x-youtube-client-version", "x-youtube-hot-hash-data",
      "x-goog-authuser", "x-goog-pageid"];
    __probe.forEach(function (n) {
      if (n in __lc(o)) return;
      try {
        const v = typeof h.get === "function" ? h.get(n) : undefined;
        if (v !== null && v !== undefined && v !== "") o[n] = v;
      } catch (e) {}
    });
    return o;
  };
  const __u8 = async function (part) {
    try {
      if (!part) return undefined;
      const b = part.body;
      if (b === null || b === undefined) return undefined;
      if (b instanceof Uint8Array) return b;
      if (b instanceof ArrayBuffer) return new Uint8Array(b);
      if (ArrayBuffer.isView(b)) return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
      if (typeof b === "string") return new TextEncoder().encode(b);
      if (typeof part.arrayBuffer === "function") return new Uint8Array(await part.arrayBuffer());
      return undefined;
    } catch (e) { return undefined; }
  };
  // Shorts 信息流广告条目剥离（本仓库补丁，非上游）：
  // 真机探针（diag/youtube-shorts-probe v6，2026-12-19）确认：竖屏信息流里的「赞助商广告」
  // 条目不用 reelWatchEndpoint，而是 entry.command 里带 field 394709859（wire 2），
  // 无 adClientParams、无 reelWatchEndpoint，上游只认 isAd 的 removeShortsAds 完全碰不到。
  // 这里在调用上游之前按字节过滤掉这些条目（只删命中的 field 2 entry，其余原样）。
  const __FEED_AD_CMD_FIELD = 394709859;
  const __pbFields = function (b) {
    const out = [];
    let i = 0;
    const rv = function () {
      let v = 0, sh = 0, c;
      do { c = b[i++]; if (c === undefined) return null; v += (c & 0x7f) * Math.pow(2, sh); sh += 7; } while (c & 0x80);
      return v;
    };
    while (i < b.length) {
      const tag = rv();
      if (tag === null) return out;
      const no = Math.floor(tag / 8), wire = tag & 7;
      if (wire === 0) { if (rv() === null) return out; out.push({ no: no, wire: 0 }); }
      else if (wire === 2) {
        const len = rv();
        if (len === null || i + len > b.length) return out;
        out.push({ no: no, wire: 2, data: b.subarray(i, i + len) });
        i += len;
      } else if (wire === 5) { i += 4; out.push({ no: no, wire: 5 }); }
      else if (wire === 1) { i += 8; out.push({ no: no, wire: 1 }); }
      else return out;
    }
    return out;
  };
  // 正常短片的 command 里必有 reelWatchEndpoint（139608561）；广告条目两样都没有：
  // 既没有 reelWatchEndpoint，又带「赞助/广告/Sponsored」文案。所以除了已知字段号
  // 394709859，再加一条**不依赖字段号**的结构兜底——YouTube 哪天把它改名也能删掉。
  const __REEL_WATCH_FIELD = 139608561;
  const __isFeedAdEntry = function (entry) {
    const ef = __pbFields(entry);
    let hasReelWatch = false, hasAdCmd = false;
    for (const f of ef) {
      if (f.no !== 1 || f.wire !== 2) continue;   // entry.command
      const cf = __pbFields(f.data);
      for (const c of cf) {
        if (c.no === __FEED_AD_CMD_FIELD && c.wire === 2) hasAdCmd = true;
        if (c.no === __REEL_WATCH_FIELD && c.wire === 2) hasReelWatch = true;
      }
    }
    if (hasAdCmd) return true;
    if (!hasReelWatch) {
      let t = "";
      try { t = new TextDecoder("utf-8", { fatal: false }).decode(entry); } catch (e) { t = ""; }
      if (/赞助|廣告|广告|ponsored|dvertis/i.test(t)) return true;
    }
    return false;
  };
  const __stripFeedAdEntries = function (bytes) {
    if (!bytes || bytes.length < 8) return bytes;
    if (bytes[0] === 0x7b || bytes[0] === 0x5b) return bytes;  // JSON 原样放行
    const out = [];
    let i = 0, changed = false;
    const rv = function (p) {
      let v = 0, s = 0, c;
      do { c = bytes[p.i++]; if (c === undefined) return null; v += (c & 0x7f) * Math.pow(2, s); s += 7; } while (c & 0x80);
      return v;
    };
    const pos = { i: 0 };
    while (pos.i < bytes.length) {
      const tagStart = pos.i;
      const tag = rv(pos);
      if (tag === null) return bytes;
      const no = Math.floor(tag / 8), wire = tag & 7;
      if (wire === 0) {
        if (rv(pos) === null) return bytes;
        out.push(bytes.subarray(tagStart, pos.i));
      } else if (wire === 2) {
        const len = rv(pos);
        if (len === null || pos.i + len > bytes.length) return bytes;
        if (no === 2 && __isFeedAdEntry(bytes.subarray(pos.i, pos.i + len))) {
          changed = true;
          pos.i += len;
          continue;
        }
        out.push(bytes.subarray(tagStart, pos.i + len));
        pos.i += len;
      } else if (wire === 5) {
        if (pos.i + 4 > bytes.length) return bytes;
        out.push(bytes.subarray(tagStart, pos.i + 4));
        pos.i += 4;
      } else if (wire === 1) {
        if (pos.i + 8 > bytes.length) return bytes;
        out.push(bytes.subarray(tagStart, pos.i + 8));
        pos.i += 8;
      } else return bytes;
    }
    return changed ? (out.length ? concatBytes(out) : new Uint8Array(0)) : bytes;
  };

  // 普通视频贴片广告（2026-12-20 探针 diag/youtube-player-probe v5）：
  // App 不请求 /v1/player，广告信息落在 /v1/next 响应顶层 field 37（~40KB）。
  // 真机对照：有广告的 next 多出 37(41916)，同秒同批另一个 next 没有 37。只丢顶层 field 37。
  const __NEXT_AD_FIELD = 37;
  const __stripNextAdField = function (bytes) {
    if (!bytes || bytes.length < 8) return bytes;
    if (bytes[0] === 0x7b || bytes[0] === 0x5b) return bytes;  // JSON 原样放行
    const out = [];
    const pos = { i: 0 };
    const rv = function () {
      let v = 0, s = 0, c;
      do { c = bytes[pos.i++]; if (c === undefined) return null; v += (c & 0x7f) * Math.pow(2, s); s += 7; } while (c & 0x80);
      return v;
    };
    let dropped = false;
    while (pos.i < bytes.length) {
      const start = pos.i;
      const tag = rv();
      if (tag === null) return bytes;
      const no = Math.floor(tag / 8), wire = tag & 7;
      if (wire === 0) {
        if (rv() === null) return bytes;
        out.push(bytes.subarray(start, pos.i));
      } else if (wire === 2) {
        const len = rv();
        if (len === null || pos.i + len > bytes.length) return bytes;
        if (no === __NEXT_AD_FIELD) { dropped = true; pos.i += len; continue; }
        out.push(bytes.subarray(start, pos.i + len));
        pos.i += len;
      } else if (wire === 5) {
        if (pos.i + 4 > bytes.length) return bytes;
        out.push(bytes.subarray(start, pos.i + 4));
        pos.i += 4;
      } else if (wire === 1) {
        if (pos.i + 8 > bytes.length) return bytes;
        out.push(bytes.subarray(start, pos.i + 8));
        pos.i += 8;
      } else return bytes;
    }
    return dropped ? (out.length ? concatBytes(out) : new Uint8Array(0)) : bytes;
  };

  const __isResp = !!ctx.response;
  const __req = { url: "", method: "GET", headers: {}, body: undefined };
  if (ctx.request) {
    __req.url = ctx.request.url;
    __req.method = ctx.request.method;
    __req.headers = __plain(ctx.request.headers);
    if (!__isResp) __req.body = await __u8(ctx.request);
  }
  const __res = __isResp
    ? { status: ctx.response.status, headers: __plain(ctx.response.headers), body: await __u8(ctx.response) }
    : undefined;
  if (__res && __res.body && /\/youtubei\/v1\/reel\/reel_watch_sequence(?:\?|$)/.test(__req.url || "")) {
    try {
      const __feedStripped = __stripFeedAdEntries(__res.body);
      if (__feedStripped !== __res.body) __res.body = __feedStripped;
    } catch (e) {}
  }
  if (__res && __res.body && /\/youtubei\/v1\/next(?:\?|$)/.test(__req.url || "")) {
    try {
      const __nextStripped = __stripNextAdField(__res.body);
      if (__nextStripped !== __res.body) __res.body = __nextStripped;
    } catch (e) {}
  }
  // 上面已经把 body 流读走（Egern：body 只能消费一次）；
  // 上游省略 body 的未修改或 headers/status-only 分支必须把原字节还回去。
  const __origReqBody = __req.body;
  const __origResBody = __res ? __res.body : undefined;
  // Shorts 应用推广广告剥离（本仓库补丁，非上游）：
  // 真机探针（diag/youtube-shorts-probe）确认：竖屏信息流的广告卡片（赞助商广告+下载按钮）
  // 不在 reel_watch_sequence 条目里，而在每条短片单独请求的 reel_item_watch 响应顶层
  // field 4 上（4.9.x.y{1=1} 等 adClientParams 形状）；正常短片的 item_watch 响应
  // 没有顶层 field 4（多次抓包一致），因此剥掉它是安全的：有 4 才剥，没有原样放行。
  const __stripShortsAdCard = function (bytes) {
    if (!bytes || !bytes.length) return bytes;
    // 只处理 protobuf：JSON 响应（网页版客户端）一律原样放行，避免把文本当 wire 格式解析
    if (bytes[0] === 0x7b || bytes[0] === 0x5b) return bytes;  // 开头是 { 或 [
    const __rv = function (pos) {
      let v = 0, s = 0, c;
      do { c = bytes[pos.i++]; if (c === undefined) return null; v += (c & 0x7f) * Math.pow(2, s); s += 7; } while (c & 0x80);
      return v;
    };
    const out = [];
    const pos = { i: 0 };
    let dropped = false;
    while (pos.i < bytes.length) {
      const tagStart = pos.i;
      const tag = __rv(pos);
      if (tag === null) return bytes;
      const no = Math.floor(tag / 8), wire = tag & 7;
      if (wire === 0) {
        if (__rv(pos) === null) return bytes;
        out.push(bytes.subarray(tagStart, pos.i));
      } else if (wire === 2) {
        const len = __rv(pos);
        if (len === null || pos.i + len > bytes.length) return bytes;
        if (no === 4) { dropped = true; pos.i += len; continue; }  // 丢弃：广告卡数据
        out.push(bytes.subarray(tagStart, pos.i + len));
        pos.i += len;
      } else if (wire === 5) {
        if (pos.i + 4 > bytes.length) return bytes;
        out.push(bytes.subarray(tagStart, pos.i + 4));
        pos.i += 4;
      } else if (wire === 1) {
        if (pos.i + 8 > bytes.length) return bytes;
        out.push(bytes.subarray(tagStart, pos.i + 8));
        pos.i += 8;
      } else return bytes;  // 未知 wire type：整包原样，宁可不剥也不碰坏
    }
    return dropped ? (out.length ? concatBytes(out) : new Uint8Array(0)) : bytes;
  };
  function concatBytes(list) {
    let n = 0;
    for (const c of list) n += c.length;
    const u = new Uint8Array(n);
    let o = 0;
    for (const c of list) { u.set(c, o); o += c.length; }
    return u;
  }
  // 兜底识别（启发式，默认关；模块设置里的「Shorts 广告兜底识别」）：
  // 统计子树里「子消息恰好是 {1: varint 1}」的个数——这是 AdClientParams{isAd=true} 的最小形状，
  // 真机广告响应里出现在 4.9.{1,3,4,5,13,15}.3 共 6 处。形状 + 体积双门槛，宁可漏也不误伤。
  const __AD_SHAPE_HITS = 3;          // 至少命中 3 处才算广告载荷
  const __AD_FIELD_MIN = 32768;       // 候选字段自身至少 32 KiB
  const __AD_BODY_MIN = 120000;       // 整个响应至少 120 KB（正常短片 86–96 KB 不进入兜底）
  const __adShapeHits = function (b, depth, budget) {
    if (depth > 6 || budget.n > 60000) return 0;
    let i = 0, hits = 0;
    while (i < b.length) {
      let tag = 0, s = 0, c;
      do { c = b[i++]; if (c === undefined) return hits; tag += (c & 0x7f) * Math.pow(2, s); s += 7; } while (c & 0x80);
      const no = Math.floor(tag / 8), wire = tag & 7;
      budget.n++;
      if (wire === 0) {
        let d;
        do { d = b[i++]; if (d === undefined) return hits; } while (d & 0x80);
      } else if (wire === 2) {
        let len = 0, s2 = 0, d2;
        do { d2 = b[i++]; if (d2 === undefined) return hits; len += (d2 & 0x7f) * Math.pow(2, s2); s2 += 7; } while (d2 & 0x80);
        if (i + len > b.length) return hits;
        const sub = b.subarray(i, i + len);
        if (len === 2 && sub[0] === 0x08 && sub[1] === 0x01) {
          hits++;
          if (hits >= __AD_SHAPE_HITS) return hits;
        } else if (len > 2) {
          hits += __adShapeHits(sub, depth + 1, budget);
          if (hits >= __AD_SHAPE_HITS) return hits;
        }
        i += len;
      } else if (wire === 5) { i += 4; }
      else if (wire === 1) { i += 8; }
      else return hits;
    }
    return hits;
  };
  const __adFallbackOn = function () {
    try {
      const a = JSON.parse(globalThis.$argument || "{}");
      return !!a.shortsAdFallback;
    } catch (e) { return false; }
  };
  const __tryShortsAdCard = function () {
    // 返回被剥离后的字节；不需要处理时返回 null（调用方直接走上游逻辑）
    if (!__isResp || !/\/youtubei\/v1\/reel\/reel_item_watch(?:\?|$)/.test(__req.url || "")) return null;
    const stripped = __stripShortsAdCard(__origResBody);
    return stripped === __origResBody ? null : stripped;
  };
  const __tryShortsAdCardFallback = function () {
    // 只有「已知字段 4 不存在」且开关打开时才走这里
    if (!__isResp || !__adFallbackOn()) return null;
    if (!/\/youtubei\/v1\/reel\/reel_item_watch(?:\?|$)/.test(__req.url || "")) return null;
    const body = __origResBody;
    if (!body || body.length < __AD_BODY_MIN) return null;
    if (body[0] === 0x7b || body[0] === 0x5b) return null;  // JSON 不碰
    // 找最大且形状命中的顶层字段，只剥这一个
    let best = null, bestLen = 0, start = 0, i = 0;
    while (i < body.length) {
      const tagStart = i;
      let tag = 0, sh = 0, c;
      do { c = body[i++]; if (c === undefined) return null; tag += (c & 0x7f) * Math.pow(2, sh); sh += 7; } while (c & 0x80);
      const no = Math.floor(tag / 8), wire = tag & 7;
      if (wire === 0) {
        let d;
        do { d = body[i++]; if (d === undefined) return null; } while (d & 0x80);
      } else if (wire === 2) {
        let len = 0, s2 = 0, d2;
        do { d2 = body[i++]; if (d2 === undefined) return null; len += (d2 & 0x7f) * Math.pow(2, s2); s2 += 7; } while (d2 & 0x80);
        if (i + len > body.length) return null;
        if (len >= __AD_FIELD_MIN && len > bestLen) {
          const hits = __adShapeHits(body.subarray(i, i + len), 0, { n: 0 });
          if (hits >= __AD_SHAPE_HITS) { best = { start: tagStart, end: i + len }; bestLen = len; }
        }
        i += len;
      } else if (wire === 5) { i += 4; }
      else if (wire === 1) { i += 8; }
      else return null;
      start = 0;
    }
    if (!best) return null;
    return concatBytes([body.subarray(0, best.start), body.subarray(best.end)]);
  };
  const __store = {
    read: function (k) {
      try { const v = ctx.storage.get(k); return v === null || v === undefined ? null : String(v); } catch (e) { return null; }
    },
    write: function (v, k) {
      try {
        if (v === null || v === undefined) ctx.storage.delete(k); else ctx.storage.set(k, String(v));
        return true;
      } catch (e) { return false; }
    }
  };
  const __httpReq = function (m, o, cb) {
    const init = { headers: o.headers || {} };
    if (o.timeout) init.timeout = o.timeout * 1000;
    if (o.body !== undefined) init.body = o.body;
    ctx.http[m](o.url, init).then(function (r) {
      return r.text().then(function (t) { return { status: r.status, headers: __plain(r.headers), body: t }; });
    }).then(function (x) {
      cb(null, { status: x.status, headers: x.headers }, x.body);
    }, function (e) {
      cb(String((e && e.message) || e), null, null);
    });
  };
  const __http = {};
  ["get", "post", "put", "delete", "head", "options", "patch"].forEach(function (m) {
    // 兼容 Surge 的两种写法：(url|opts, cb) 与 (url, body, cb)
    __http[m] = function () {
      const a = Array.prototype.slice.call(arguments);
      const cb = typeof a[a.length - 1] === "function" ? a.pop() : function () {};
      const head = a.shift();
      const o = typeof head === "string" ? { url: head } : Object.assign({}, head || {});
      if (a.length && o.body === undefined) o.body = a[0];
      if (!o.url) { cb("bad request", null, null); return; }
      try { __httpReq(m, o, cb); } catch (e) { cb(String((e && e.message) || e), null, null); }
    };
  });
  const __applyHeaders = function (target, orig, next) {
    if (!target || typeof target.set !== "function" || typeof target.delete !== "function") {
      return Object.assign({}, next);  // headers 不是 Headers 对象：直接整份返回
    }
    const o = __lc(orig), n = __lc(next);
    Object.keys(n).forEach(function (k) { if (String(o[k]) !== String(n[k])) target.set(k, n[k]); });
    Object.keys(o).forEach(function (k) { if (!(k in n)) target.delete(k); });
    return target;
  };
  const __passBody = function () {
    // 未做修改时也要把已经读走的 body 还回去。
    if (__isResp) return (__origResBody !== undefined) ? { body: __origResBody } : undefined;
    return (__origReqBody !== undefined) ? { body: __origReqBody } : undefined;
  };
  const __convert = function (r) {
    if (!r || typeof r !== "object") return __passBody();
    if (r.response && !__isResp) {
      const rp = r.response;
      return ctx.respond({ status: rp.status || 200, headers: rp.headers || {}, body: rp.body });
    }
    const out = {};
    let has = false;
    if (r.status !== undefined && __isResp) { out.status = r.status; has = true; }
    if (r.body !== undefined) { out.body = r.body; has = true; }
    if (r.headers !== undefined) {
      out.headers = __applyHeaders(__isResp ? ctx.response.headers : ctx.request.headers,
        __isResp ? __res.headers : __req.headers, r.headers);
      has = true;
    }
    if (has && out.body === undefined) {
      const originalBody = __isResp ? __origResBody : __origReqBody;
      if (originalBody !== undefined) out.body = originalBody;
    }
    return has ? out : __passBody();
  };
  return await new Promise(function (resolve) {
    let settled = false;
    const finish = function (r) {
      if (settled) return;
      settled = true;
      try { resolve(__convert(r)); } catch (e) { console.log("YouTube adapter: " + e); resolve(undefined); }
    };
    try {
      const __adCard = __tryShortsAdCard() || __tryShortsAdCardFallback();
      if (__adCard) return finish({ body: __adCard });
      (function ($request, $response, $done, $persistentStore, $httpClient, $argument) {
"""
ADAPTER_POST = r"""      })(__req, __res, finish, __store, __http, globalThis.$argument);
    } catch (e) {
      console.log("YouTube adapter: " + e);
      finish();
    }
  });
  // ==== YT_EGERN_ADAPTER end ====
}
"""


# ── 网络（只读、无凭据要求） ──────────────────────────────────────────────
def _headers(api: bool) -> dict:
    h = {"User-Agent": UA}
    if api:
        h["Accept"] = "application/vnd.github+json"
        tok = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""
        if tok:
            h["Authorization"] = "Bearer " + tok  # 仅提升速率，不打印
    return h


def fetch(url: str, api: bool = False) -> str:
    req = urllib.request.Request(url, headers=_headers(api))
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"[FAIL] {url} → HTTP {e.code}（不写文件，保留上一版）")
    except Exception as e:  # 网络错误/DNS/超时
        raise SystemExit(f"[FAIL] {url} → {type(e).__name__}: {e}（不写文件，保留上一版）")
    if len(raw) > MAX_BYTES:
        raise SystemExit(f"[FAIL] {url} 大小超过 {MAX_BYTES} 字节，拒绝处理")
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        raise SystemExit(f"[FAIL] {url} 不是合法 UTF-8，拒绝处理")


def _git_head_sha(repo: str) -> str:
    """API 被限流时的兜底：git ls-remote 走 git 协议，不占 REST 额度、不需要 token。"""
    try:
        out = subprocess.run(
            ["git", "ls-remote", f"https://github.com/{repo}.git", f"refs/heads/{BRANCH}"],
            capture_output=True, text=True, timeout=90, check=True).stdout
    except Exception as e:
        raise SystemExit(f"[FAIL] git ls-remote {repo} 失败: {type(e).__name__}: {e}（不写文件，保留上一版）")
    sha = out.split()[0].strip().lower() if out.strip() else ""
    if not SHA_RE.fullmatch(sha):
        raise SystemExit(f"[FAIL] git ls-remote {repo} 返回的 SHA 异常: {sha!r}")
    return sha


def resolve_heads(overrides: dict) -> tuple[dict, dict]:
    """解析每个上游仓库 main 的 HEAD；返回 ({repo: sha}, {repo: 审计信息})。"""
    shas, meta = {}, {}
    for repo in sorted({v[0] for v in SOURCES.values()}):
        if repo not in ALLOWED_REPOS:
            raise SystemExit(f"[FAIL] 未登记的上游仓库 {repo}，需人工复核")
        if repo in overrides:
            sha = overrides[repo]
            info = {"branch": BRANCH, "commit": sha, "resolved_by": "cli:--rev",
                    "committed_at": None}
        else:
            url = f"{API}/repos/{repo}/commits/{BRANCH}"
            try:
                data = json.loads(fetch(url, api=True))
                sha = str(data.get("sha") or "").lower()
                committed = ((data.get("commit") or {}).get("committer") or {}).get("date")
                how = f"api:repos/{repo}/commits/{BRANCH}"
            except SystemExit as e:  # 403 rate limit 等：退回 git ls-remote
                print(f"[WARN] {e} → 改用 git ls-remote", flush=True)
                sha, committed, how = _git_head_sha(repo), None, f"git:ls-remote:{repo}"
            info = {"branch": BRANCH, "commit": sha,
                    "resolved_by": how,
                    "committed_at": committed}
        if not SHA_RE.fullmatch(sha):
            raise SystemExit(f"[FAIL] {repo} 的 commit 不是 40 位小写 hex: {sha!r}")
        shas[repo] = sha
        meta[repo] = info
    return shas, meta


def fetch_source(key: str, shas: dict) -> str:
    """按本 run 锁定的 SHA 读取上游文件（内容只做哈希/文本处理，绝不执行）。"""
    repo, path = SOURCES[key]
    url = f"https://raw.githubusercontent.com/{repo}/{shas[repo]}/{path}"
    text = fetch(url)
    if not text.strip():
        raise SystemExit(f"[FAIL] {repo}/{path} 内容为空，保留上一版")
    return text


# ── 转换 ────────────────────────────────────────────────────────────────
def convert_rewrites(entries: list) -> list:
    """上游统一 rewrites（redirect/respond）→ 官方文档化的 url_rewrites。

    唯一特例：恰好一条 OAD googlevideo rewrite（match 逐字等于 OAD_UPSTREAM_MATCHES 的已知字面量、
    动作为空体 respond 200/404）换成用户指定的宽匹配 + http://reject/ 空 404（OAD_MATCH + OAD_LOCATION）。
    条数不为 1、或那条动作结构不符 → 硬失败（调用点在写盘之前，故不写任何文件）。
    其余 respond 200 空体规则仍走通用映射 -> http://reject-200/，本特例不影响它们。
    """
    out, oad = [], 0
    for i, e in enumerate(entries):
        acts = e.get("actions") or []
        if len(acts) != 1:
            raise SystemExit(f"[FAIL] rewrites[{i}] 动作数不是 1，无法确定性转换")
        a = acts[0]
        if e.get("match") in OAD_UPSTREAM_MATCHES:
            r = a.get("respond") if isinstance(a.get("respond"), dict) else None
            # 上游这条 OAD 规则的动作形状随版本变过（200 空体 / 404 空体），逐字绑定到 match 字面量，
            # 两种都视为「上游 OAD 规则」基线，输出统一换成用户指定的宽匹配 + http://reject/ 空 404。
            allowed = OAD_UPSTREAM_MATCHES[e["match"]]
            if r is None or r.get("body") or r.get("headers") or r.get("status") not in allowed:
                raise SystemExit(
                    f"[FAIL] rewrites[{i}] 被识别为 OAD 规则但动作不是空体 respond {allowed}: {succinct(a)}")
            oad += 1
            out.append({"match": OAD_MATCH, "location": OAD_LOCATION})
            continue
        if "redirect" in a:
            r = a["redirect"]
            if r.get("status") not in (301, 302, 307, 308):
                raise SystemExit(f"[FAIL] rewrites[{i}] redirect status 异常: {r.get('status')}")
            out.append({"match": e["match"], "location": r["location"], "status_code": r["status"]})
        elif "respond" in a:
            r = a["respond"]
            if "body" in r:
                raise SystemExit(f"[FAIL] rewrites[{i}] respond 带 body，无法用 url_rewrites 表达")
            hdrs = r.get("headers") or {}
            if hdrs:
                if list(hdrs) != ["Location"] or r.get("status") not in (301, 302, 307, 308):
                    raise SystemExit(f"[FAIL] rewrites[{i}] respond 头/状态异常: {r}")
                out.append({"match": e["match"], "location": hdrs["Location"],
                            "status_code": r["status"]})
            else:
                if r.get("status") != 200:
                    raise SystemExit(f"[FAIL] rewrites[{i}] 空体 respond 非 200: {r.get('status')}")
                out.append({"match": e["match"], "location": "http://reject-200/"})
        else:
            raise SystemExit(f"[FAIL] rewrites[{i}] 未知动作: {succinct(a)}")
    if oad != 1:
        raise SystemExit(f"[FAIL] OAD googlevideo rewrite 条数为 {oad}，期望恰好 1（上游结构变化，需人工复核）")
    return out


def succinct(a: object) -> str:
    return json.dumps(a, ensure_ascii=False)[:120]


def _assert_match(name: str, match: str) -> None:
    """响应规则的全部 API 路由都要命中，且主机/路径边界必须收紧。"""
    rx = re.compile(match)
    api = "https://youtubei.googleapis.com/youtubei/v1/"
    paths = ("navigation/resolve_url", "browse", "next", "player", "search",
             "reel/reel_watch_sequence", "reel/reel_item_watch", "guide",
             "account/get_setting", "get_watch", "log_event", "config")
    for path in paths:
        for suffix in ("", "?key=x"):
            url = api + path + suffix
            assert rx.match(url), f"{name} 未匹配 /{path}{suffix}"
    for url in ("https://example.com/youtubei/v1/next",
                "https://youtubei.googleapis.com.evil.example/youtubei/v1/next",
                api + "next_extra", api + "next/extra", api + "unrelated",
                "https://youtubei.googleapis.com/other/v1/next"):
        assert not rx.match(url), f"{name} 误匹配无关 URL: {url}"


def prelude(kind: str, commit: str) -> str:
    toggles = ",".join(f"{k}: {'true' if d else 'false'}" for k, d, _, _ in TOGGLES)
    return f'''/*! YouTube 增强 · Egern 原生开关桥（由 rules/youtube/sync.py 生成，勿手改）
 *  内容上游：IBL3ND/js @ {commit}（原始来源 Maasea/sgmodule, Apache-2.0）
 *  作用：把 env_schema 的 Toggle 读成 ctx.env → $argument JSON，并提供 Surge→Egern 适配层；
 *  上游代码整体包在适配层闭包内，除 dual-subs 的 DUAL_SUBS_PATCHES 外逐字节原样。
 *  本 run 锁定的 repo/commit/sha256 见 rules/youtube/SOURCE.lock（上游一变即自动变更）。
 */
export default async function (ctx) {{
  var __ytEnv = (ctx && ctx.env) || {{}};
  var __ytDef = {{{toggles}}};
  var __ytArg = {{}};
  for (var __k in __ytDef) {{
    var __v = __ytEnv[__k];
    var __raw = (__v === undefined || __v === null) ? "" : String(__v).trim();
    // 只有合法真值才开启；未设置 / 空 / false|0|off|no / 任意非法值一律关闭
    __ytArg[__k] = __raw === "" ? __ytDef[__k] : /^(true|1|on|yes)$/i.test(__raw);
  }}
  try {{ globalThis.$argument = JSON.stringify(__ytArg); }} catch (e) {{}}
'''


def bundled_body(body: str) -> str:
    """上游文件带行尾空白，CI 的 `git diff --check` 会判失败；这里只做格式化（无语义改动）。"""
    return "\n".join(line.rstrip() for line in body.splitlines()) + "\n"


def prepare_body(kind: str, body: str) -> str:
    """上游正文 → 发布正文。只有 dual_subs 有补丁；补丁找不到目标即硬失败（上游结构变了需人工复核）。"""
    if kind != "dual_subs":
        return body
    for why, old, new in DUAL_SUBS_PATCHES:
        if body.count(old) != 1:
            raise SystemExit(f"[FAIL] dual-subs 补丁「{why}」在上游正文里命中 {body.count(old)} 次，期望 1（不写文件，保留上一版）")
        body = body.replace(old, new)
    return body


def bundle(kind: str, body: str, shas: dict) -> str:
    head = prelude(kind, shas[SOURCES[kind][0]])
    return f"{head}{ADAPTER_PRE}{bundled_body(prepare_body(kind, body))}{ADAPTER_POST}"


def scan_js(name: str, text: str) -> None:
    if re.search(r"\beval\s*\(", text) or "new Function(" in text or "XMLHttpRequest" in text:
        raise SystemExit(f"[FAIL] {name} 含动态执行/自建请求 API，拒绝发布")
    hosts = {m.group(1).split("/")[0] for m in re.finditer(r"https?://([^\s\"'`)]+)", text)}
    extra = hosts - ALLOWED_HOSTS
    if extra:
        raise SystemExit(f"[FAIL] {name} 出现未登记外联主机 {sorted(extra)}，需人工复核后加入 ALLOWED_HOSTS")


def lower_protocol(rules: list) -> list:
    """Egern 文档里 protocol 取值全是小写（udp/quic…）；上游写 UDP，统一转小写。"""
    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k == "protocol" and isinstance(v, dict) and isinstance(v.get("match"), str):
                    v["match"] = v["match"].lower()
                else:
                    walk(v)
        elif isinstance(o, list):
            for x in o:
                walk(x)
    walk(rules)
    return rules


def build(module_yaml: str, js: dict, shas: dict) -> tuple[str, dict, dict, int, list]:
    try:
        data = yaml.safe_load(module_yaml)
    except yaml.YAMLError as e:
        raise SystemExit(f"[FAIL] 上游 YAML 无法解析: {e}")
    if not isinstance(data, dict):
        raise SystemExit("[FAIL] 上游 YAML 顶层不是映射")
    for k in ("name", "description", "scriptings", "mitm", "rewrites", "rules"):
        if not data.get(k):
            raise SystemExit(f"[FAIL] 上游缺少 {k}，保留上一版")
    if "compat_arguments" not in data:
        raise SystemExit("[FAIL] 上游已无 compat_arguments，结构变化需人工核对")

    rules = lower_protocol(data["rules"])
    rewrites = convert_rewrites(data["rewrites"])
    n_rw = len(rewrites)
    scripts, seen_js = [], set()
    skipped = []
    for s in data["scriptings"]:
        if len(s) != 1:
            raise SystemExit(f"[FAIL] scriptings 条目异常: {s}")
        kind, cfg = next(iter(s.items()))
        src = os.path.basename(cfg["script_url"].split("?")[0])
        if src in SKIP_UPSTREAM_SCRIPTS:
            skipped.append({"name": cfg.get("name"), "script": src,
                            "why": SKIP_UPSTREAM_SCRIPTS[src]})
            continue
        if src not in BUNDLE:
            raise SystemExit(f"[FAIL] 未登记的上游脚本 {src}，需人工复核")
        pkey, outfile = BUNDLE[src]
        env_old = cfg.get("env") or {}
        if set(env_old) - {"_compat.$argument"}:
            raise SystemExit(f"[FAIL] 脚本 {cfg['name']} 出现未处理的环境变量 {sorted(env_old)}")
        cfg = {k: v for k, v in cfg.items() if k != "env"}
        cfg["script_url"] = f"{RAW}/{outfile}"
        cfg["env"] = {k: ("true" if d else "false") for k, d, _, _ in TOGGLES}
        if cfg.get("body_required") or (cfg.get("max_size") is not None and int(cfg["max_size"]) < 0):
            cfg["max_size"] = max(int(cfg.get("max_size") or 0), MAX_SIZE_BYTES)
        want = TIMEOUT_BY_NAME.get(cfg["name"], TIMEOUT_BY_KIND[kind])
        cfg["timeout"] = max(int(cfg.get("timeout") or 0), want)
        if cfg["name"] == "youtube.single.response":
            # 本仓库补丁：Shorts 广告卡片在 reel_item_watch 响应里（上游 match 未覆盖该路径），
            # 追加该路由；上游其余路由与锚点保持不变。
            old = "reel\\/reel_watch_sequence"
            if old not in cfg["match"]:
                raise SystemExit("[FAIL] 上游 response match 结构变化，找不到 reel/reel_watch_sequence 路由")
            cfg["match"] = cfg["match"].replace(old, "reel\\/reel_item_watch|" + old, 1)
        scripts.append({kind: cfg})
        seen_js.add(pkey)
    if seen_js != {v[0] for v in BUNDLE.values()}:
        raise SystemExit("[FAIL] 上游脚本清单与本仓库登记的三份不一致，需人工核对")

    out = {
        "name": "📺 YouTube: ✨ 增强",
        "description": ("YouTube 去广告、后台播放、画中画、最高画质与原生下载。\n"
                        "9 个开关是本仓库生成的 Egern 原生 env_schema（不再是 compat_arguments 占位符）。\n"
                        "9 个开关默认全部关闭，只有在模块设置页手动打开后才生效。\n"
                        "去广告重写、QUIC 屏蔽、双语字幕不在开关范围内，启用模块即生效。\n"
                        "上游：IBL3ND/module@%s · IBL3ND/js@%s · 原始来源 Maasea（Apache-2.0）→ gholts。"
                        % (shas["IBL3ND/module"][:8], shas["IBL3ND/js"][:8])),
        "author": "Maasea, gholts, IBL3ND（Egern 原生化与整合：a13609y/egern-modules-hub）",
        "homepage": HUB + "/tree/main/rules/youtube",
        "icon": "play.rectangle.fill",
        "open_url": HUB + "/tree/main/rules/youtube",
        "env_schema": {k: {"name": n, "description": d, "options": ["true", "false"]}
                       for k, _default, n, d in TOGGLES},
        "rules": rules,
        "url_rewrites": rewrites,
        "scriptings": scripts,
        "mitm": data["mitm"],
    }
    for k in out:
        if k not in TOP_ALLOWED:
            raise SystemExit(f"[FAIL] 生成物出现未登记顶层字段 {k}")

    text = ("# 自动生成：python3 rules/youtube/sync.py；上游按本 run 解析到的最新 main 提交取快照\n"
            "#   IBL3ND/module @ {m}（{m8}）\n"
            "#   IBL3ND/js     @ {j}（{j8}）\n"
            "# 精确锁定的 repo/commit/path/sha256 见同目录 {lock}（每次上游一变就自动变更）。\n"
            "# 请勿手改本文件；改生成逻辑请改 sync.py，每日 GitHub Actions 会重新解析上游 main 并覆盖本文件。\n"
            "# 许可：含源自 Apache-2.0 项目的内容（Maasea/sgmodule → gholts）；IBL3ND/* 两仓均无 LICENSE，\n"
            "#   本模块整体再分发许可状态待权利人确认，详见同目录 NOTICE（LICENSE 为 Maasea 原文，非整体授权）。\n"
            "# 上游统一 rewrites 的 {n} 条已逐条转成官方文档化的 url_rewrites（reject-200 / 重定向）。\n"
            "# youtube.single.response 保留上游 match（含 youtubei/v1/next），next 响应进入脚本处理。\n"
            "# OAD 规则（上游 Googlevideo 的 &oad 空体 respond，状态码 200/404 均见过）有且仅有一处特例：\n"
            "#   换成宽匹配 ^https?:\\/\\/[\\w-]+\\.googlevideo\\.com\\/(?!(dclk_video_ads|videoplayback\\?|initplayback\\?)).+&oad\n"
            "#   + http://reject/ 空 404：宽匹配覆盖广告变体，仅排除 initplayback 起播握手（窄匹配漏广告、纯宽匹配起播卡）。\n"
            "#   其余 respond 200 规则不变；三种做法的取舍见 README 的 OAD 章节。\n"
            "# Egern 适配改动（见 sync.py 的 MAX_SIZE_BYTES/TIMEOUT_*/DUAL_SUBS_PATCHES/ADAPTER_*）：\n"
            "#   脚本加 Surge→Egern 适配层、显式 timeout 与 20MiB max_size、protocol 小写、\n"
            "#   dual-subs https 回退与限量字幕缓存。\n"
            .format(m=shas["IBL3ND/module"], m8=shas["IBL3ND/module"][:8],
                    j=shas["IBL3ND/js"], j8=shas["IBL3ND/js"][:8],
                    lock=LOCK_NAME, n=n_rw)
            + yaml.safe_dump(out, allow_unicode=True, sort_keys=False, width=10000))

    bundles = {BUNDLE_SRC[pkey]: bundle(pkey, js[pkey], shas)
               for pkey in ("request", "response", "dual_subs")}
    return text, bundles, out, n_rw, [x["script"] for x in skipped]


def _assert_oad(d: dict) -> None:
    """OAD 规则不漂移：输出正则/location 与用户认可的折中测试版逐字一致，正负样本都对。

    折中版语义（对应三种真机反馈）：窄匹配 + 空 MP4 起播流畅但漏广告；纯宽匹配 + 空 404
    广告拦净但起播卡（initplayback 起播握手上的 oad 被砍）；本组合宽匹配 + 仅排除
    initplayback? + 空 404，两者都保住。
    """
    rws = [r for r in d["url_rewrites"] if "googlevideo" in r["match"] and "oad" in r["match"]]
    assert len(rws) == 1, f"OAD url_rewrites 条数为 {len(rws)}，期望 1"
    r = rws[0]
    assert r["match"] == OAD_MATCH, f"OAD match 漂移: {r['match']!r}"
    assert r["location"] == OAD_LOCATION, f"OAD location 漂移: {r['location']!r}"
    assert "status_code" not in r, "OAD 规则不应带 status_code（http://reject/ 本身即空 404）"
    assert r["location"] == "http://reject/", f"OAD location 不是空 404 reject/: {r['location']!r}"
    rx = re.compile(r["match"])
    g = "https://rr1---sn-abc.googlevideo.com/"
    # 必须命中：普通 &oad（各位置）与 &oadd=（与上游宽匹配一致，不要求参数边界）
    pos = [g + "abc?x=1&oad=1", g + "abc?x=1&oad", g + "abc?x=1&oad&y=2", g + "abc?x=1&yt=1&oad=9",
           g + "abc?x=1&oadd=2", g + "videoplaybackx?oad=0&oad=1"]
    # 必须不命中：initplayback 起播握手上的 oad（本组合唯一排除项）、dclk_video_ads 探针、
    # 纯 videoplayback 分片（即使带 oad）、非 googlevideo 主机、非 oad 参数
    neg = [g + "initplayback?x=1&oad=1", g + "initplayback?x=1&oadd=2", g + "initplayback?oad=1",
           g + "dclk_video_ads?oad=1", g + "dclk_video_ads?x=1&oad=1",
           g + "videoplayback?id=1&oad=1", g + "videoplayback?x=1&oad=1",
           "https://www.youtube.com/abc?x=1&oad=1", g + "abc?x=1&load=1"]
    for u in pos:
        assert rx.match(u), f"OAD 正则漏匹配应命中的 oad 请求: {u}"
    for u in neg:
        assert not rx.match(u), (
            "OAD 正则误匹配（应排除 initplayback 起播握手 / dclk_video_ads / 纯 videoplayback / 非 googlevideo）: " + u)
    # 折中版两侧回归：纯宽匹配（上一版）会砍 initplayback 上的 oad（起播卡点），
    # 必须被本组合排除；而 &oadd=/普通 &oad 这类宽样本必须仍命中（窄匹配会漏广告）。
    pure_wide = re.compile(r"^https?:\/\/[\w-]+\.googlevideo\.com\/(?!(?:dclk_video_ads|videoplayback\?)).+&oad")
    assert pure_wide.match(neg[0]), "样本自检异常：纯宽匹配应命中 initplayback 上的 oad（起播卡点）"
    assert not rx.match(neg[0]), "折中版必须排除 initplayback 起播握手上的 oad（否则起播会卡）"
    assert rx.match(pos[4]), "折中版必须命中 &oadd=（否则会漏广告变体）"
    assert rx.match(pos[0]), "折中版必须命中普通 &oad（基线样本）"

def _assert_egern_fixes(d: dict) -> None:
    for s in d["scriptings"]:
        kind, cfg = next(iter(s.items()))
        assert cfg.get("timeout", 0) >= TIMEOUT_BY_NAME.get(cfg["name"], TIMEOUT_BY_KIND[kind]), f"{cfg['name']} 缺 timeout"
        if cfg.get("body_required"):
            assert cfg.get("max_size", 0) >= MAX_SIZE_BYTES, f"{cfg['name']} 读 body 的脚本必须显式设置 max_size"
        assert cfg.get("max_size", 1) > 0, f"{cfg['name']} max_size 不应为负"
    assert next(iter(d["scriptings"][-1].values()))["name"] == "youtube.single.dual-subs" or any(
        next(iter(s.values()))["name"] == "youtube.single.dual-subs" for s in d["scriptings"]), "缺 dual-subs"
    dual = [next(iter(s.values())) for s in d["scriptings"] if next(iter(s.values()))["name"] == "youtube.single.dual-subs"][0]
    assert dual["timeout"] >= 90, "dual-subs timeout 应 ≥ 90"
    def protos(o, acc):
        if isinstance(o, dict):
            for k, v in o.items():
                if k == "protocol" and isinstance(v, dict):
                    acc.append(v.get("match"))
                else:
                    protos(v, acc)
        elif isinstance(o, list):
            for x in o:
                protos(x, acc)
        return acc
    ps = protos(d["rules"], [])
    assert ps and all(p == p.lower() for p in ps), f"protocol 必须小写: {ps}"
    timedtext = [r for r in d["url_rewrites"] if "timedtext" in r["match"]]
    assert len(timedtext) == 4, f"timedtext 重写数量异常: {len(timedtext)}"
    assert all("tlx=" not in r["location"] and "subtype=Translate" in r["location"] for r in timedtext), "timedtext 重写应仅保留 Translate 参数，不附加 tlx"


def verify(text: str, bundles: dict, out: dict, js: dict, n_rw: int) -> None:
    d = yaml.safe_load(text)
    assert set(d["env_schema"]) == set(TOGGLE_KEYS), "env_schema 与开关表不一致"
    assert "compat_arguments" not in d and "rewrites" not in d, "仍有兼容字段残留"
    assert not any(dflt for _k, dflt, _n, _d in TOGGLES), "TOGGLES 默认必须全关"
    for k, v in d["env_schema"].items():
        assert v.get("options") == ["true", "false"], f"env_schema[{k}] 必须保留 options 才能渲染 Toggle"
    assert len(d["scriptings"]) >= 8, "脚本条目少于上游"
    for s in d["scriptings"]:
        cfg = next(iter(s.values()))
        assert cfg["script_url"].startswith(RAW + "/"), "script_url 未指向本仓库"
        assert set(cfg["env"]) == set(TOGGLE_KEYS), f"{cfg['name']} env 不完整"
        assert set(cfg["env"].values()) == {"false"}, f"{cfg['name']} 开关默认必须全关"
        assert "{{{" not in json.dumps(cfg), f"{cfg['name']} 残留占位符"
        if cfg["name"] == "youtube.single.response":
            _assert_match(cfg["name"], cfg["match"])
    assert any(next(iter(s.values()))["name"] == "youtube.single.response"
               for s in d["scriptings"]), "缺 youtube.single.response"
    for name, b in bundles.items():
        assert "_compat" not in b, f"{name} 残留兼容字段"
        assert "export default async function" in b and "$argument" in b, f"{name} 前缀异常"
        # 上游正文逐字节保留（只允许行尾空白被裁掉）
        pkey = next(k for k, v in BUNDLE.items() if v[1] == name)
        assert bundled_body(prepare_body(BUNDLE[pkey][0], js[BUNDLE[pkey][0]])) in b, f"{name} 未逐字节保留上游正文"
        assert "YT_EGERN_ADAPTER begin" in b and "YT_EGERN_ADAPTER end" in b, f"{name} 缺适配层"
        # 适配层读走了 body（Egern 只能消费一次），必须能在「未修改」时回写原字节，
        # 否则 player/browse 这类走 $done({}) 的分支会把请求/响应体清空。
        assert "__passBody" in b and "__origResBody" in b, f"{name} 缺 body 回写兜底"
        assert "__httpReq" in b and "Array.prototype.slice.call(arguments)" in b, f"{name} 缺 $httpClient 参数归一"
        assert b.rstrip().endswith("}"), f"{name} 末尾异常"
        scan_js(name, b)
    hosts = d["mitm"]["hostnames"]
    inc = hosts["includes"] if isinstance(hosts, dict) else hosts
    for must in ("youtubei.googleapis.com", "www.youtube.com", "*.googlevideo.com"):
        assert must in inc, f"mitm 缺少 {must}"
    assert len(d["url_rewrites"]) == n_rw, "url_rewrites 条数与上游 rewrites 不一致"
    _assert_oad(d)
    _assert_egern_fixes(d)


def main() -> None:
    check = "--check" in sys.argv
    argv = sys.argv[1:]
    overrides = {}
    for i, a in enumerate(argv):
        if a == "--rev":
            if i + 1 >= len(argv):
                raise SystemExit("[FAIL] --rev 需要 REPO=SHA")
            repo, _, sha = argv[i + 1].partition("=")
            sha = sha.strip().lower()
            if repo not in ALLOWED_REPOS or not SHA_RE.fullmatch(sha):
                raise SystemExit(f"[FAIL] --rev 参数非法: {argv[i + 1]!r}")
            overrides[repo] = sha

    shas, meta = resolve_heads(overrides)

    up, records = {}, {}
    for key in SOURCES:
        text = fetch_source(key, shas)
        up[key] = text
        records[key] = {"repo": SOURCES[key][0], "path": SOURCES[key][1],
                        "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
                        "bytes": len(text.encode("utf-8"))}

    text, bundles, out, n_rw, skipped_names = build(up["module"], up, shas)
    verify(text, bundles, out, up, n_rw)

    files = {"youtube.yaml": text, **bundles}
    outputs = {n: {"sha256": hashlib.sha256(b.encode("utf-8")).hexdigest(),
                   "bytes": len(b.encode("utf-8"))} for n, b in files.items()}

    lock = {
        "schema": "egern-modules-hub/source-lock/v1",
        "module": "rules/youtube",
        "generated_by": "rules/youtube/sync.py",
        "upstream": {
            repo: {"branch": meta[repo]["branch"], "commit": shas[repo],
                   "resolved_by": meta[repo]["resolved_by"],
                   "committed_at": meta[repo].get("committed_at"),
                   "files": [{"path": v["path"], "bytes": v["bytes"], "sha256": v["sha256"]}
                             for k, v in sorted(records.items()) if v["repo"] == repo]}
            for repo in sorted(shas)
        },
        "derived": {"toggles": len(TOGGLE_KEYS), "url_rewrites": n_rw,
                    "scriptings": len(out["scriptings"])},
        "outputs": dict(sorted(outputs.items())),
    }
    files[LOCK_NAME] = json.dumps(lock, ensure_ascii=False, indent=2) + "\n"

    changed = []
    for name, body in files.items():
        path = os.path.join(HERE, name)
        old = open(path, encoding="utf-8").read() if os.path.exists(path) else None
        if old != body:
            changed.append(name)
            if not check:
                open(path, "w", encoding="utf-8").write(body)
    if not check and changed and LOCK_NAME not in changed:
        raise SystemExit("[FAIL] 生成物有变化但 SOURCE.lock 未变，锁文件逻辑异常")

    print(json.dumps({"upstream": {r: s[:8] for r, s in shas.items()},
                      "upstream_full": shas, "toggles": len(TOGGLE_KEYS),
                      "url_rewrites": n_rw, "scriptings": len(out["scriptings"]),
                      "bundles": sorted(bundles), "changed": sorted(changed),
                      "skip": sorted(skipped_names), "check": check}, ensure_ascii=False))


if __name__ == "__main__":
    main()