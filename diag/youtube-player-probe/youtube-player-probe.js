/*! YT Player 探针 v1.0.0
 *  只读诊断：把 /youtubei/v1/player 响应（和 /player/ad_break 响应）的字段结构
 *  汇总成通知，用来定位「横屏/普通视频」贴片广告这次的载体。
 *  只在发现广告迹象（adPlacements / adSlots / paidPromotion 非空或含广告文案）时通知。
 *  不改响应内容。用完即删。
 */
export default async function (ctx) {
  var url = (ctx && ctx.request && ctx.request.url) || "";
  // v4：请求侧探针 —— 看 googlevideo 媒体请求有没有 &oad（广告分片）以及起播握手写法
  if (ctx && ctx.request && !ctx.response) {
    try {
      var p0 = url.split("?")[0];
      var q = url.split("?")[1] || "";
      var keys = q.split("&").map(function (kv) { return kv.split("=")[0]; }).filter(Boolean);
      var tail = p0.slice(-24);
      var sig = tail.slice(-12) + "|oad=" + (keys.indexOf("oad") >= 0 ? 1 : 0);
      var ck = "ytpp_gv_" + sig;
      if (!ctx.storage.get(ck)) {
        ctx.storage.set(ck, "1");
        var keep = {};
        q.split("&").forEach(function (kv) {
          var i = kv.indexOf("=");
          var k = i < 0 ? kv : kv.slice(0, i), v = i < 0 ? "" : kv.slice(i + 1);
          if (/^(oad|itag|mime|dur|len|type|file|clen|range|begin|end|s|expire|oi|oid|adformat|adtc|source)$/.test(k)) keep[k] = String(v).slice(0, 16);
        });
        ctx.notify({
          title: "YT Player 探针",
          subtitle: "googlevideo " + tail,
          body: "keys=" + keys.slice(0, 24).join(",") + "\nkeep=" + JSON.stringify(keep),
        });
      }
    } catch (e) {}
    return {};
  }
  var bytes = null;
  try {
    var r = ctx && ctx.response;
    if (r) {
      if (typeof r.arrayBuffer === "function") {
        var ab = await r.arrayBuffer();
        if (ab) bytes = new Uint8Array(ab);
      } else if (r.body != null) {
        var b = r.body;
        if (b instanceof Uint8Array) bytes = b;
        else if (b instanceof ArrayBuffer) bytes = new Uint8Array(b);
        else if (b.buffer) bytes = new Uint8Array(b.buffer);
      }
    }
  } catch (e) {}
  if (!bytes || !bytes.length) return {};
  var text = "";
  try {
    var __p = url.split("?")[0];
    text = /\/player\/ad_break$/.test(__p) ? reportAdBreak(bytes)
      : /\/youtubei\/v1\/player$/.test(__p) ? reportPlayer(bytes)
      : /\/youtubei\/v1\/next$/.test(__p) ? reportNext(bytes) : "";
  } catch (e) {
    text = "解析失败: " + (e && e.message ? e.message : e);
  }
  if (text) {
    var name = url.split("?")[0].split("/youtubei/v1/")[1] || url.slice(0, 60);
    try {
      ctx.notify({ title: "YT Player 探针", subtitle: name + " · " + bytes.length + "B", body: String(text).slice(0, 1200) });
    } catch (e) {}
  } else {
    // 心跳：非 player 路由，每个路由名只报一次，确认拦截链路在工作
    try {
      var k = "ytpp_hb_" + (url.split("?")[0].slice(-40));
      if (!ctx.storage.get(k)) {
        ctx.storage.set(k, "1");
        var nm = url.split("?")[0].split("/youtubei/v1/")[1] || url.slice(0, 40);
        ctx.notify({ title: "YT Player 探针", subtitle: "心跳 " + nm, body: "拦截链路正常 · " + bytes.length + "B" });
      }
    } catch (e) {}
  }
  return { body: bytes };
}

function reportNext(bytes) {
  if (bytes[0] === 0x7b) {
    return "next JSON 长度 " + bytes.length + "（网页版）";
  }
  var fs = fields(bytes);
  var top = [];
  for (var i = 0; i < fs.length && i < 50; i++) {
    var f = fs[i];
    top.push(f.no + (f.wire === 2 ? "(" + f.data.length + ")" : ":" + f.wire));
  }
  var strs = adTextPaths(bytes, "", 0);
  var lines = ["next " + bytes.length + "B 顶层字段数=" + fs.length];
  if (strs.length) lines.push("STR: " + strs.slice(0, 6).join(" | "));
  // 专项探测：常见广告结构关键字（adSlot / adLayout / promoted / sponsored）出现次数
  var t = asText(bytes);
  var cnt = {};
  ["adSlot", "AdSlot", "adLayout", "AdLayout", "promoted", "sponsored", "Sponsored"].forEach(function (k) {
    var n = t.split(k).length - 1;
    if (n > 0) cnt[k] = n;
  });
  if (Object.keys(cnt).length) lines.push("KEY: " + JSON.stringify(cnt));
  lines.push("tf: " + top.join(" "));
  // v5：大字段（>=200B）展开一层子字段：no(len)[子字段号(长度?)]
  var sk = [];
  for (var j = 0; j < fs.length; j++) {
    var g = fs[j];
    if (g.wire !== 2 || g.data.length < 200) continue;
    var sub = fields(g.data).slice(0, 12).map(function (h) {
      return h.no + (h.wire === 2 ? "(" + h.data.length + ")" : ":" + h.wire);
    });
    sk.push(g.no + ">[" + sub.join(",") + "]");
  }
  if (sk.length) lines.push("SK: " + sk.join(" "));
  return lines.join("\n").slice(0, 1400);
}

function reportAdBreak(bytes) {
  var lines = ["ad_break 响应 " + bytes.length + "B"];
  if (bytes[0] === 0x7b || bytes[0] === 0x5b) {
    var t = asText(bytes);
    lines.push("JSON: " + t.slice(0, 200));
  } else {
    lines.push("tf: " + fields(bytes).slice(0, 20).map(function (f) { return f.no + ":" + f.wire; }).join(" "));
  }
  return lines.join("\n");
}

function reportPlayer(bytes) {
  if (bytes[0] === 0x7b) {  // JSON（网页版）
    var obj = JSON.parse(asText(bytes));
    var keys = Object.keys(obj);
    var adKeys = keys.filter(function (k) { return /^(adPlacements|adSlots|playerAds|adBreak|serverAd|paidPromotion)$/i.test(k); });
    var hasText = /ponsored|赞助|广告/i.test(asText(bytes));
    if (!adKeys.length && !hasText) return "";
    return ["JSON keys=" + keys.length, "adKeys=" + adKeys.join(","), "text=" + hasText].join("\n");
  }
  var fs = fields(bytes);
  var hits = [];
  var top = [];
  for (var i = 0; i < fs.length && i < 60; i++) {
    var f = fs[i];
    var len = f.wire === 2 ? f.data.length : -1;
    top.push(f.no + (len >= 0 ? "(" + len + ")" : ":" + f.wire));
    if ((f.no === 7 || f.no === 68 || f.no === 61) && f.wire === 2 && f.data.length > 0) {
      hits.push(f.no + "=" + f.data.length);
    }
  }
  var strs = adTextPaths(bytes, "", 0);
  // 不设门槛：每条 player 响应都报（用户只开一个视频，便于对比正常/广告两种结构）
  var lines = ["player " + bytes.length + "B 字段数=" + fs.length];
  if (hits.length) lines.push("AD字段(7=adPlacements 68=adSlots 61=paidPromotion): " + hits.join(" "));
  if (strs.length) lines.push("STR: " + strs.slice(0, 5).join(" | "));
  lines.push("tf: " + top.join(" "));
  return lines.join("\n");
}

var AD_RE = /ponsored|赞助|廣告|广告|dvertis/i;

function adTextPaths(bytes, path, depth) {
  if (depth > 5) return [];
  var out = [], fs = fields(bytes);
  for (var i = 0; i < fs.length && out.length < 8; i++) {
    var f = fs[i];
    if (f.wire !== 2) continue;
    var p = path ? path + "." + f.no : String(f.no);
    if (f.data.length >= 4 && f.data.length <= 400) {
      var t = asText(f.data);
      if (AD_RE.test(t)) { out.push(p + '="' + t.slice(0, 24) + '"'); continue; }
    }
    if (f.data.length > 4 && f.data.length < 4096) out = out.concat(adTextPaths(f.data, p, depth + 1));
  }
  return out;
}

function asText(b) {
  try { return new TextDecoder("utf-8", { fatal: false }).decode(b); } catch (e) { return ""; }
}

function fields(b) {
  var out = [], i = 0;
  while (i < b.length) {
    var tag = 0, s = 0, c;
    do { c = b[i++]; if (c === undefined) return out; tag += (c & 0x7f) * Math.pow(2, s); s += 7; } while (c & 0x80);
    var no = Math.floor(tag / 8), wire = tag & 7;
    if (wire === 0) {
      var v = 0, s2 = 0, d;
      do { d = b[i++]; if (d === undefined) return out; v += (d & 0x7f) * Math.pow(2, s2); s2 += 7; } while (d & 0x80);
      out.push({ no: no, wire: 0, num: v });
    } else if (wire === 2) {
      var len = 0, s3 = 0, d2;
      do { d2 = b[i++]; if (d2 === undefined) return out; len += (d2 & 0x7f) * Math.pow(2, s3); s3 += 7; } while (d2 & 0x80);
      out.push({ no: no, wire: 2, data: b.subarray(i, i + len) });
      i += len;
    } else if (wire === 5) { i += 4; out.push({ no: no, wire: 5 }); }
    else if (wire === 1) { i += 8; out.push({ no: no, wire: 1 }); }
    else return out;
  }
  return out;
}
