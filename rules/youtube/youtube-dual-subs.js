/*! YouTube 增强 · Egern 原生开关桥（由 rules/youtube/sync.py 生成，勿手改）
 *  内容上游：IBL3ND/js @ 208579f86987a3de276e9af39019cb36d591f67b（原始来源 Maasea/sgmodule, Apache-2.0）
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

(() => {
  const hostResponse = typeof $response !== "undefined" ? $response : undefined;
  const hostDone = typeof $done !== "undefined" ? $done : undefined;

  function runSubtitle(hostResponse, hostDone) {
    const rawBody = hostResponse ? hostResponse.body : undefined;
    let textBody = "";
    if (rawBody instanceof Uint8Array) {
      textBody = new TextDecoder().decode(rawBody);
    } else if (typeof rawBody === "string") {
      textBody = rawBody;
    } else if (rawBody) {
      textBody = String(rawBody);
    }
    const $response = hostResponse
      ? Object.assign(Object.create(Object.getPrototypeOf(hostResponse) || null), hostResponse, { body: textBody })
      : { body: textBody };
    const __origDone = hostDone;
    const $done = (result) => {
      if (result && typeof result.body === "string") {
        __origDone({ ...result, body: new TextEncoder().encode(result.body) });
      } else {
        __origDone(result);
      }
    };








    const $ = {

      request: typeof $request !== "undefined" ? $request : {},

      response: typeof $response !== "undefined" ? $response : {},

      argument: typeof $argument !== "undefined" ? $argument : "",

      done: (o) => $done(o)

    };


    if (!$response || !$response.body) {

      $.done({});

    } else {

      main().catch((e) => {

        console.log("[YT DualSubs] " + e);

        $.done({});

      });

    }


    async function main() {

      const params = parseArgument($.argument);

      const subtitleType = String(params.subtitle_type || "Translate").toLowerCase();

      if (subtitleType === "official" || subtitleType === "offical") {

        $.done({});

        return;

      }


      const showOnly = toBool(params.show_only_auto_translation, false);

      const requestUrl = $.request.url || "";

      const targetLang = "zh-CN";

      const sourceLang = normalizeLang(queryParam(requestUrl, "lang"), "auto");

      const fmt = (queryParam(requestUrl, "fmt") || queryParam(requestUrl, "format") || "").toLowerCase();


      if (/^zh(?:-|$)/i.test(sourceLang)) {

        $.done({});

        return;

      }




      let body = $.response.body;

      if (typeof body !== "string") body = String(body || "");

      if (!body) {

        $.done({});

        return;

      }


      const headers = $.response.headers || {};

      const contentType = (headers["Content-Type"] || headers["content-type"] || "").split(";")[0].toLowerCase();

      const trimmed = body.trim();

      const bodyCacheKey = responseCacheKey(body, sourceLang, targetLang, fmt, showOnly, requestUrl);

      const cached = storeGet(bodyCacheKey);

      if (cached) {

        $.done({ body: cached });

        return;

      }


      let outText = "";

      if (contentType.indexOf("json") >= 0 || fmt.indexOf("json") >= 0 || trimmed.charAt(0) === "{") {

        outText = await translateJson(body, sourceLang, targetLang, showOnly);

      } else if (contentType.indexOf("vtt") >= 0 || fmt.indexOf("vtt") >= 0 || /^WEBVTT/i.test(trimmed)) {

        outText = await translateVtt(body, sourceLang, targetLang, showOnly);

      } else if (contentType.indexOf("xml") >= 0 || fmt === "srv3" || fmt === "ttml" || trimmed.charAt(0) === "<") {

        outText = await translateXml(body, sourceLang, targetLang, fmt, showOnly);

      }


      if (!outText) {

        $.done({});

        return;

      }

      cachePut(bodyCacheKey, outText);

      $.done({ body: outText });

    }




    function parseArgument(arg) {

      const result = {};

      if (!arg) return result;

      String(arg).split("&").forEach((pair) => {

        const eq = pair.indexOf("=");

        if (eq < 0) return;

        const key = decodeURIComponent(pair.slice(0, eq).trim());

        const value = decodeURIComponent(pair.slice(eq + 1).trim());

        if (key) result[key] = value;

      });

      return result;

    }

    function toBool(v, fb) {

      if (v === undefined || v === null || v === "") return fb;

      const s = String(v).toLowerCase();

      return s === "1" || s === "true" || s === "on" || s === "yes";

    }

    function queryParam(url, name) {

      const query = String(url || "").split("#")[0].split("?")[1] || "";

      for (const part of query.split("&")) {

        const eq = part.indexOf("=");

        const key = decode(eq >= 0 ? part.slice(0, eq) : part);

        if (key === name) return decode(eq >= 0 ? part.slice(eq + 1) : "");

      }

      return "";

    }

    function decode(v) {

      v = String(v == null ? "" : v).replace(/\+/g, " ");

      try { return decodeURIComponent(v); } catch (_) { return v; }

    }

    function encodeQuery(v) { return encodeURIComponent(String(v == null ? "" : v)); }

    function normalizeLang(value, fallback) {

      value = String(value || fallback || "").trim();

      if (!value || value.toLowerCase() === "und") return fallback || "auto";

      const lower = value.toLowerCase();

      if (lower === "zh" || lower === "zh-hans" || lower === "zh-cn") return "zh-CN";

      if (lower === "zh-hant" || lower === "zh-tw" || lower === "zh-hk") return "zh-TW";

      return value;

    }

    function storeGet(k) { try { return $persistentStore.read(k) || ""; } catch (_) { return ""; } }

    function storeSet(k, v) { try { $persistentStore.write(String(v), k); } catch (_) {} }
    function cachePut(k, v) {
      try {
        let idx = [];
        try { idx = JSON.parse(storeGet("ytdual:idx") || "[]"); } catch (_) { idx = []; }
        if (!Array.isArray(idx)) idx = [];
        idx = idx.filter(function (x) { return x !== k; });
        idx.push(k);
        while (idx.length > 40) {
          const old = idx.shift();
          try { $persistentStore.write(null, old); } catch (_) {}
        }
        storeSet(k, v);
        storeSet("ytdual:idx", JSON.stringify(idx));
      } catch (_) {}
    }

    function hashText(value) {

      value = String(value == null ? "" : value);

      let h = 2166136261;

      for (let i = 0; i < value.length; i++) {

        h ^= value.charCodeAt(i);

        h = Math.imul(h, 16777619);

      }

      return (h >>> 0).toString(36);

    }

    function responseCacheKey(text, sl, tl, fmt, showOnly, url) {

      return "ytdualproxy:rowfix1:body:" + (queryParam(url, "v") || "-") + ":" + (sl || "auto") + ":" + (tl || "zh-CN") + ":" + (fmt || "-") + ":" + showOnly + ":"
    + text.length + ":" + hashText(text);

    }

    function htmlDecode(value) {

      const entities = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };

      return String(value == null ? "" : value).replace(/(&(?:lt|gt|amp|apos|quot|#(?:\d{1,7}|x[0-9a-fA-F]{1,6}));)/g, (entity) => {

        if (entity.charAt(1) === "#") {

          const code = entity.charAt(2) === "x" ? parseInt(entity.slice(3), 16) : parseInt(entity.slice(2), 10);

          if (code >= 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) return String.fromCodePoint(code);

        }

        return entities[entity] || entity;

      });

    }

    function htmlEncode(value) {

      return String(value == null ? "" : value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

    }

    function cleanCueText(value) {

      return String(value == null ? "" : value).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

    }

    function combine(source, translated, showOnly, xmlMode) {

      translated = xmlMode ? String(translated == null ? "" : translated).replace(/\s+/g, " ").trim() : cleanCueText(translated);

      if (!translated) return source;

      source = String(source == null ? "" : source);

      if (showOnly) return translated || source;

      return source ? source + "\n" + translated : translated;

    }

    function googleText(data) {

      const out = [];

      if (Array.isArray(data) && Array.isArray(data[0])) {

        for (let i = 0; i < data[0].length; i++) if (Array.isArray(data[0][i]) && data[0][i][0]) out.push(data[0][i][0]);

      }

      return out.join("");

    }


    async function translateRows(rows, sourceLang, targetLang) {

      const out = new Array(rows.length);

      const sep = "\r";

      const sepCost = encodeQuery(sep).length;

      const maxChunks = 16, maxEncoded = 14000;

      const chunks = [];

      let current = [], currentEncoded = 0;

      const costs = rows.map((r) => encodeQuery(String(r == null ? "" : r)).length);

      if (costs.some((c) => c > maxEncoded)) return null;


      function pushChunk() {

        if (!current.length) return;

        chunks.push({ offset: 0, rows: current, encoded: currentEncoded });

        current = []; currentEncoded = 0;

      }

      for (let ri = 0; ri < rows.length; ri++) {

        const row = String(rows[ri] == null ? "" : rows[ri]);

        let cost = costs[ri] + (current.length ? sepCost : 0);

        if (current.length && currentEncoded + cost > maxEncoded) { pushChunk(); cost = costs[ri]; }

        current.push(row); currentEncoded += cost;

      }

      pushChunk();

      if (chunks.length > maxChunks) return null;


      let offset = 0;

      for (const c of chunks) { c.offset = offset; offset += c.rows.length; }


      let __preferHttp = false;
      function httpGet(url) {

        return new Promise((resolve, reject) => {

          $httpClient.get({ url, headers: { Accept: "application/json", "Accept-Encoding": "identity" }, timeout: 8 }, (err, resp, data) => {

            if (err) reject(err);

            else resolve({ status: resp.status, body: data });

          });

        });

      }


      async function translateChunk(chunk) {

        const url = "https://translate.googleapis.com/translate_a/single?client=gtx&dt=t"

          + "&sl=" + encodeQuery(sourceLang || "auto")

          + "&tl=" + encodeQuery(targetLang || "zh-CN")

          + "&q=" + encodeQuery(chunk.rows.join(sep));

        let res;

        const __tryHttps = !__preferHttp;
        try { res = await httpGet(__tryHttps ? url : url.replace(/^https:/, "http:")); } catch (_) { res = null; }
        if ((!res || (res.status || 0) < 200 || (res.status || 0) >= 300 || !res.body) && __tryHttps) {
          __preferHttp = true;
          try { res = await httpGet(url.replace(/^https:/, "http:")); } catch (_) { res = null; }
        }
        if (!res) return null;

        if ((res.status || 0) < 200 || (res.status || 0) >= 300 || !res.body) return null;

        let translated;

        try { translated = googleText(JSON.parse(res.body)); } catch (_) { return null; }

        let parts = translated.split(/\r\n?|\n/);

        if (parts.length !== chunk.rows.length) parts = chunk.rows.length === 1 ? [translated] : translated.split(/\n+/);

        return chunk.rows.map((_, j) => (parts[j] || "").trim());

      }


      for (let ci = 0; ci < chunks.length; ci += 4) {

        const batch = chunks.slice(ci, ci + 4);

        const results = await Promise.all(batch.map(translateChunk));

        for (let bi = 0; bi < results.length; bi++) {

          if (!results[bi]) return null;

          const chunk = batch[bi];

          for (let rj = 0; rj < chunk.rows.length; rj++) out[chunk.offset + rj] = results[bi][rj] || "";

        }

      }

      return out;

    }


    async function translateJson(text, sl, tl, showOnly) {

      let data; try { data = JSON.parse(text); } catch (_) { return ""; }

      const slots = [];

      (data.events || []).forEach((event) => {

        const segs = Array.isArray(event && event.segs) ? event.segs : [];

        const source = segs.map((s) => (s && s.utf8 ? s.utf8 : "")).join("").trim();

        if (source) slots.push({ event, source });

      });

      if (!slots.length) return "";

      const translated = await translateRows(slots.map((i) => i.source), sl, tl);

      if (!translated) return "";

      slots.forEach((item, i) => {

        item.event.segs = [{ utf8: combine(item.source, translated[i], showOnly, false) }];

        delete item.event.wWinId;

      });

      return JSON.stringify(data);

    }


    async function translateVtt(text, sl, tl, showOnly) {

      const blocks = text.replace(/\r\n/g, "\n").split(/\n\n+/);

      const cueSlots = [];

      blocks.forEach((block, blockIndex) => {

        const lines = block.split("\n");

        let timeIndex = -1;

        for (let i = 0; i < lines.length; i++) if (lines[i].indexOf("-->") >= 0) { timeIndex = i; break; }

        if (timeIndex < 0) return;

        const cueText = cleanCueText(lines.slice(timeIndex + 1).join(" "));

        if (cueText) cueSlots.push({ blockIndex, lines, timeIndex, source: cueText });

      });

      if (!cueSlots.length) return "";

      const translated = await translateRows(cueSlots.map((i) => i.source), sl, tl);

      if (!translated) return "";

      cueSlots.forEach((item, i) => {

        item.lines.splice(item.timeIndex + 1, item.lines.length - item.timeIndex - 1, combine(item.source, translated[i], showOnly, false));

        blocks[item.blockIndex] = item.lines.join("\n");

      });

      return blocks.join("\n\n");

    }


    function normalizeTimedtextHead(xml) {

      let seen = 0;

      return xml.replace(/<wp\b([^>]*)>/g, (full, attrs) => {

        seen++;

        if (seen === 2 && /\brc="[^"]*"/.test(attrs)) return "<wp" + attrs.replace(/\brc="[^"]*"/, 'rc="1"') + ">";

        return full;

      });

    }


    async function translateXml(text, sl, tl, fmt, showOnly) {

      let re = /<(text|p)\b([^>]*)>([\s\S]*?)<\/\1>/g;

      const matches = [];

      let match;

      while ((match = re.exec(text))) {

        const cleanSource = htmlDecode(cleanCueText(match[3]));

        if (cleanSource) matches.push({ tag: match[1], attrs: match[2], source: cleanSource });

      }

      if (!matches.length && (fmt === "srv3" || /<s\b/i.test(text))) {

        re = /<(s)\b([^>]*)>([\s\S]*?)<\/\1>/g;

        while ((match = re.exec(text))) {

          const cleanSegment = htmlDecode(cleanCueText(match[3]));

          if (cleanSegment) matches.push({ tag: match[1], attrs: match[2], source: cleanSegment });

        }

      }

      if (!matches.length) return "";

      const translated = await translateRows(matches.map((i) => i.source), sl, tl);

      if (!translated) return "";

      let idx = 0;

      return normalizeTimedtextHead(text).replace(re, (full, tag, attrs, body) => {

        const displaySource = htmlDecode(cleanCueText(body));

        if (!displaySource) return full;

        const translatedText = String(translated[idx++] || "").replace(/\s+/g, " ").trim();

        const newline = tag === "text" ? "&#10;" : "&#x000A;";

        return "<" + tag + attrs + ">" + htmlEncode(combine(displaySource, translatedText, showOnly, true)).replace(/\n/g, newline) + "</" + tag + ">";

      });

    }

  }


  runSubtitle(hostResponse, hostDone);
})();
      })(__req, __res, finish, __store, __http, globalThis.$argument);
    } catch (e) {
      console.log("YouTube adapter: " + e);
      finish();
    }
  });
  // ==== YT_EGERN_ADAPTER end ====
}
