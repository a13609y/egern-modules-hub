/*! YouTube 增强 · Egern 原生开关桥（由 rules/youtube/sync.py 生成，勿手改）
 *  内容上游：IBL3ND/js @ cea2137820ff238ab79a26936c1e84fc4dea1946（原始来源 Maasea/sgmodule, Apache-2.0）
 *  作用：把 env_schema 的 Toggle 读成 ctx.env → $argument JSON，并提供 Surge→Egern 适配层；
 *  上游代码整体包在适配层闭包内，除 dual-subs 的 DUAL_SUBS_PATCHES 外逐字节原样。
 *  本 run 锁定的 repo/commit/sha256 见 rules/youtube/SOURCE.lock（上游一变即自动变更）。
 */
export default async function (ctx) {
  var __ytEnv = (ctx && ctx.env) || {};
  var __ytDef = {blockUpload: false,blockShorts: false,autoHd: false,blockGames: false,blockVerticalLive: false,jumpAhead: false,blockStore: false,nativeDownload: false,shortsAdFallback: false};
  var __ytArg = {};
  for (var __k in __ytDef) {
    var __v = __ytEnv[__k];
    var __raw = (__v === undefined || __v === null) ? "" : String(__v).trim();
    // 只有合法真值才开启；未设置 / 空 / false|0|off|no / 任意非法值一律关闭
    __ytArg[__k] = __raw === "" ? __ytDef[__k] : /^(true|1|on|yes)$/i.test(__raw);
  }
  try { globalThis.$argument = JSON.stringify(__ytArg); } catch (e) {}
  // ==== YT_EGERN_ADAPTER begin：Surge 接口 → Egern ctx（由 sync.py 生成，勿手改）====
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
        const CONFIG_KEY = "YouTubeConfig";

        const QUALITY_KEY = "YouTubeQuality";




        function main() {

            const path = $request.url.split("?")[0],

                platform = platformKey($request);

            try {

                let result = {};

                if (path.endsWith("/player/ad_break")) result = emptyPlayback();

                else if (path.endsWith("/log_event"))

                    result = prepareLogEvent($request.headers, platform);

                else if (path.endsWith("/initplayback"))

                    result = preparePlayback($request.body, platform);

                else if (

                    path.endsWith("/youtubei/v1/player") &&

                    readOptions().nativeDownload === true

                )

                    result = prepareOfflineDownload($request.body);

                else if (path.endsWith("/videoplayback")) {

                    const options = readOptions();

                    if (

                        options.autoHd !== false &&

                        $request.body instanceof Uint8Array &&

                        $request.body.length

                    )

                        result = {

                            body: forceHighestQuality($request.body, $request.url),

                        };

                }

                $done(result);

            } catch (error) {

                console.log("YouTube request: " + error);

                $done({});

            }

        }

        function emptyPlayback() {

            return {

                response: {

                    status: 200,

                    headers: { "Content-Type": "application/x-protobuf" },

                    body: new Uint8Array(),

                },

            };

        }

        function prepareLogEvent(requestHeaders, platform) {

            const headers = { ...requestHeaders };

            if (!readConfig()[platform]?.clientKey)

                for (const name of Object.keys(headers))

                    if (name.toLowerCase() === "x-youtube-hot-hash-data")

                        delete headers[name];

            return { headers };

        }

        function preparePlayback(body, platform) {

            const key = readConfig()[platform]?.encryptKey;

            const encrypted = body instanceof Uint8Array && bytesField(body, 3);

            const clientKey = encrypted && bytesField(encrypted, 5);

            if (key && clientKey && sameBytes(clientKey, decodeBase64(key)))

                return {};

            return {};

        }


        function prepareOfflineDownload(body) {

            if (!(body instanceof Uint8Array) || !body.length) return {};

            const fields = wireFields(body),

                offline = fields.filter((field) => field.no === 8),

                params = fields.filter((field) => field.no === 12);

            if (

                offline.length !== 1 ||

                offline[0].wire !== 0 ||

                offline[0].data.length !== 1 ||

                offline[0].data[0] !== 1 ||

                params.length !== 1 ||

                params[0].wire !== 2 ||

                params[0].data.length !== 0

            )

                return {};





            return {

                body: concatBytes(

                    fields

                        .filter((field) => field !== params[0])

                        .map((field) => field.raw),

                ),

            };

        }




        function setQuality(bytes, quality) {





            const values = new Map(

                    quality

                        ? [

                              [13, 0],

                              [14, 2],

                              [16, quality.height],

                              [21, quality.height],

                              [26, 3],

                              [30, 0],

                          ]

                        : [

                              [16, 4320],

                              [26, 1],

                          ],

                ),

                seen = new Set(),

                chunks = [];

            for (const field of wireFields(bytes)) {

                if (field.wire === 0 && values.has(field.no)) {

                    chunks.push(varint(field.no * 8), varint(values.get(field.no)));

                    seen.add(field.no);

                } else chunks.push(field.raw);

            }

            for (const [no, value] of values)

                if (!seen.has(no)) chunks.push(varint(no * 8), varint(value));

            return concatBytes(chunks);

        }

        function selectQuality(fields, url) {

            try {

                const match = /[?&]id=([^&]+)/.exec(url);

                if (!match) return;

                const quality =

                    readConfig(QUALITY_KEY)?.[decodeURIComponent(match[1])];

                if (

                    !Number.isInteger(quality?.height) ||

                    quality.height <= 0 ||

                    quality.height > 0x7fffffff ||

                    !Array.isArray(quality.itags)

                )

                    return;

                const config = fields.find(

                    (field) => field.no === 5 && field.wire === 2,

                );

                const signed = config && bytesField(config.data, 1);

                if (!signed) return;





                const formats = wireFields(signed)

                    .filter((field) => {

                        if (field.no !== 6 || field.wire !== 2) return false;

                        const itag = wireFields(field.data).find(

                            (field) => field.no === 1 && field.wire === 0,

                        );

                        if (!itag) return false;

                        let value = 0,

                            scale = 1;

                        for (const byte of itag.data) {

                            value += (byte & 127) * scale;

                            scale *= 128;

                        }

                        return quality.itags.includes(value);

                    })

                    .map((field) => field.data);

                return formats.length

                    ? { height: quality.height, formats }

                    : undefined;

            } catch {

                return undefined;

            }

        }

        function forceHighestQuality(bytes, url) {

            const fields = wireFields(bytes),

                quality = selectQuality(fields, url);

            const chunks = [];

            let found = false;

            for (const field of fields) {

                if (field.no === 1 && field.wire === 2) {

                    const state = setQuality(field.data, quality);

                    chunks.push(varint(10), varint(state.length), state);

                    found = true;

                } else if (quality && field.no === 17 && field.wire === 2) {

                    continue;

                } else chunks.push(field.raw);

            }

            if (!found) {

                const state = setQuality(new Uint8Array(), quality);

                chunks.push(varint(10), varint(state.length), state);

            }

            if (quality)

                for (const format of quality.formats)

                    chunks.push(varint(17 * 8 + 2), varint(format.length), format);

            return concatBytes(chunks);

        }




        function readOptions(defaults = {}) {

            return typeof $argument === "string" && !$argument.includes("{{{")

                ? { ...defaults, ...JSON.parse($argument) }

                : defaults;

        }

        function platformKey(request) {

            return Object.entries(request.headers ?? {}).some(

                ([name, value]) =>

                    name.toLowerCase() === "user-agent" && /music/i.test(value),

            )

                ? "youtubeMusic"

                : "youtube";

        }

        function readConfig(key = CONFIG_KEY) {

            try {

                return JSON.parse($persistentStore.read(key) || "{}");

            } catch {

                return {};

            }

        }

        function writeConfig(config) {

            $persistentStore.write(JSON.stringify(config), CONFIG_KEY);

        }

        function clearKeys(platform) {

            const config = readConfig();

            if (config[platform]) {

                delete config[platform];

                writeConfig(config);

            }

        }




        function bytesField(bytes, number) {

            return wireFields(bytes).find(

                (field) => field.no === number && field.wire === 2,

            )?.data;

        }

        function concatBytes(chunks) {

            const result = new Uint8Array(chunks.reduce((n, b) => n + b.length, 0));

            let offset = 0;

            for (const bytes of chunks) {

                result.set(bytes, offset);

                offset += bytes.length;

            }

            return result;

        }

        function sameBytes(a, b) {

            return (

                a === b ||

                (a.length === b.length && a.every((value, i) => value === b[i]))

            );

        }

        function varint(value) {

            const bytes = [];

            do {

                bytes.push(value % 128 | (value > 127 ? 128 : 0));

                value = Math.floor(value / 128);

            } while (value);

            return new Uint8Array(bytes);

        }

        function wireFields(bytes) {

            const fields = [];

            let offset = 0;

            function read() {

                let value = 0,

                    scale = 1;

                for (let i = 0; i < 5; i++) {

                    if (offset >= bytes.length)

                        throw new Error("Truncated protobuf varint");

                    const byte = bytes[offset++];

                    value += (byte & 127) * scale;

                    if (!(byte & 128)) {

                        if (value > 0xffffffff)

                            throw new Error("Protobuf length/tag overflow");

                        return value;

                    }

                    scale *= 128;

                }

                throw new Error("Invalid protobuf varint");

            }

            while (offset < bytes.length) {

                const start = offset,

                    tag = read(),

                    no = Math.floor(tag / 8),

                    wire = tag % 8;

                if (!no) throw new Error("Invalid protobuf field");

                let payloadStart = offset;

                if (wire === 2) {

                    const length = read();

                    payloadStart = offset;

                    offset += length;

                } else if (wire === 1) offset += 8;

                else if (wire === 5) offset += 4;

                else if (wire === 0) {

                    let count = 0,

                        byte;

                    do {

                        if (offset >= bytes.length || count++ === 10)

                            throw new Error("Invalid protobuf integer");

                        byte = bytes[offset++];

                        if (count === 10 && byte > 1)

                            throw new Error("Protobuf integer overflow");

                    } while (byte & 128);

                } else throw new Error("Unsupported protobuf wire type " + wire);

                if (offset > bytes.length)

                    throw new Error("Truncated protobuf field");

                fields.push({

                    no,

                    wire,

                    data: bytes.subarray(payloadStart, offset),

                    raw: bytes.subarray(start, offset),

                });

            }

            return fields;

        }

        function decodeBase64(value) {

            const alphabet =

                "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

            let buffer = 0,

                bits = 0;

            const output = [];

            for (const character of value.replace(/-/g, "+").replace(/_/g, "/")) {

                if (/\s|=/.test(character)) continue;

                const index = alphabet.indexOf(character);

                if (index < 0) throw new Error("Invalid base64 key");

                buffer = (buffer << 6) | index;

                bits += 6;

                if (bits >= 8) {

                    bits -= 8;

                    output.push((buffer >>> bits) & 255);

                }

            }

            return new Uint8Array(output);

        }


        main();

      })(__req, __res, finish, __store, __http, globalThis.$argument);
    } catch (e) {
      console.log("YouTube adapter: " + e);
      finish();
    }
  });
  // ==== YT_EGERN_ADAPTER end ====
}
