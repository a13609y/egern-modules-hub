/*! YT Shorts 探针 v3.0.0
 *  只读诊断，不改响应：
 *   - reel_watch_sequence：按条目字段签名分组，只报少数派（广告往往是少数派）
 *   - reel_item_watch：深扫字符串与子消息，找出「赞助/Sponsored」所在字段路径、
 *     以及 isAd 这类「子消息只有 field1=varint1」的候选标记
 *  只在发现可疑标记时发通知。用完即删。
 */
export default async function (ctx) {
  var url = (ctx && ctx.request && ctx.request.url) || "";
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

  var isItem = /reel_item_watch/.test(url);
  var text = "";
  try {
    text = isItem ? reportItem(bytes) : reportFeed(bytes);
  } catch (e) {
    text = "解析失败: " + (e && e.message ? e.message : e);
  }
  if (text) {
    var name = url.split("?")[0].split("/youtubei/v1/")[1] || url.slice(0, 60);
    try {
      ctx.notify({ title: "YT Shorts 探针", subtitle: name + " · " + bytes.length + "B", body: String(text).slice(0, 1400) });
    } catch (e) {}
  }
  return { body: bytes };
}

/* ───────── reel_watch_sequence：条目签名分组 ───────── */
function reportFeed(bytes) {
  if (bytes[0] === 123) return feedJson(bytes);
  var top = fields(bytes);
  var entries = top.filter(function (f) { return f.no === 2 && f.wire === 2; }).map(function (f) { return f.data; });
  if (!entries.length) return "";
  var sigs = {}, order = [];
  var detail = {};
  entries.forEach(function (entry, i) {
    var ef = fields(entry).map(function (f) { return f.no; });
    var ep = null, acp = "", ov = "", tag = hitLabels(entry);
    var cmdField = fields(entry).filter(function (f) { return f.wire === 2; })[0];
    if (cmdField) {
      var cf = fields(cmdField.data);
      var rw = cf.filter(function (f) { return f.no === 139608561 && f.wire === 2; })[0];
      if (rw) {
        var rf = fields(rw.data);
        ep = rf.map(function (f) { return f.no; });
        var a = rf.filter(function (f) { return f.no === 16 && f.wire === 2; })[0];
        if (a) {
          var af = fields(a.data);
          acp = " acp[" + af.map(function (f) { return f.no + (f.wire === 0 ? "=" + f.num : ""); }).join(",") + "]";
        }
        var o = rf.filter(function (f) { return f.no === 6 && f.wire === 2; })[0];
        if (o) ov = " ov[" + fields(o.data).map(function (f) { return f.no; }).join(",") + "]";
      }
    }
    var sig = "e[" + ef.join(",") + "]" + (ep ? " ep[" + ep.join(",") + "]" : " noEP") + acp + ov + tag;
    if (!detail[sig]) {
      // 少数派解剖：command 字段号 + 条目里的文字路径
      var d = [];
      var cmdField2 = fields(entry).filter(function (f) { return f.no === 1 && f.wire === 2; })[0];
      if (cmdField2) d.push("cmd[" + fields(cmdField2.data).map(function (f) { return f.no + (f.wire === 0 ? "=" + f.num : ":" + f.wire); }).join(",") + "]");
      var hs = findAdText(entry, "");
      if (hs.length) d.push("str[" + hs.slice(0, 4).join(" | ") + "]");
      detail[sig] = d.join(" ");
    }
    sigs[sig] = sigs[sig] || { n: 0, idx: [] };
    sigs[sig].n++;
    if (sigs[sig].idx.length < 6) sigs[sig].idx.push(i);
    order.push(sig);
  });
  var names = Object.keys(sigs);
  if (names.length < 2) return "";   // 全部同签名 = 这批没广告，不打扰
  return format(entries.length, sigs, order, detail);
}

function feedJson(bytes) {
  var txt = "";
  for (var i = 0; i < bytes.length; i++) txt += String.fromCharCode(bytes[i]);
  var obj = JSON.parse(decodeURIComponent(escape(txt)));
  var entries = obj.entries || (obj.reelWatchSequence && obj.reelWatchSequence.entries);
  if (!Array.isArray(entries)) return "";
  var sigs = {}, order = [];
  entries.forEach(function (e, i) {
    var r = (e.command && e.command.reelWatchEndpoint) || e.reelWatchEndpoint || {};
    var sig = Object.keys(r).sort().join("+") + (r.adClientParams ? " acp=" + JSON.stringify(r.adClientParams).slice(0, 60) : "");
    sigs[sig] = sigs[sig] || { n: 0, idx: [] };
    sigs[sig].n++;
    if (sigs[sig].idx.length < 6) sigs[sig].idx.push(i);
    order.push(sig);
  });
  if (Object.keys(sigs).length < 2) return "";
  return format(entries.length, sigs, order);
}

function format(n, sigs, order, detail) {
  var names = Object.keys(sigs), label = {};
  names.forEach(function (s, i) { label[s] = String.fromCharCode(65 + i); });
  var lines = ["n=" + n + " 种类=" + names.length];
  names.forEach(function (s) {
    var extra = detail && detail[s] && sigs[s].n <= 2 ? "\n   ↳ " + detail[s] : "";
    lines.push(label[s] + "×" + sigs[s].n + " [" + s + "] idx=" + sigs[s].idx.join("/") + extra);
  });
  lines.push("顺序=" + order.map(function (s) { return label[s]; }).join(""));
  return lines.join("\n");
}

/* ───────── reel_item_watch：深扫字符串 + 候选标记 ───────── */
function reportItem(bytes) {
  var hits = [], cands = [], budget = { n: 0 }, skel = [];
  walkItem(bytes, "", hits, cands, 0, budget, skel);
  // v5：没有任何命中但体积异常大（正常短片 86–96KB）也要报，防备字段号漂移后静默
  if (!hits.length && !cands.length && bytes.length < 120000) return "";
  var lines = [];
  if (!hits.length && !cands.length) lines.push("SZ big=" + bytes.length + "（无已知标记）");
  if (hits.length) {
    lines.push("STR: " + hits.slice(0, 5).map(function (h) { return h.path + '="' + h.text.slice(0, 24) + '"'; }).join(" | "));
  }
  if (cands.length) {
    lines.push("AD? " + cands.slice(0, 6).map(function (p) { return p; }).join(" | "));
  }
  lines.push("SK: " + skel.slice(0, 40).join(" "));
  return lines.join("\n");
}

var STR_RE = /ponsor|dvertis|赞助|广告|isAd/i;

function walkItem(bytes, path, hits, cands, depth, budget, skel) {
  if (depth > 7 || budget.n > 40000) return;
  var fs = fields(bytes);
  budget.n += fs.length;
  // 候选：子消息只有 field 1 = varint 1（AdClientParams{isAd:true} 的形状）
  if (depth > 0 && fs.length === 1 && fs[0].no === 1 && fs[0].wire === 0 && fs[0].num === 1) {
    cands.push(path + "{1=1}");
  }
  // 候选：子消息含 field 16 且其下只有 field1=varint（adClientParams 嵌套）
  for (var k = 0; k < fs.length; k++) {
    var f = fs[k];
    if (f.wire !== 2) continue;
    var p = path ? path + "." + f.no : String(f.no);
    if (f.data.length >= 4 && f.data.length <= 200) {
      var t = printable(f.data);
      if (t && STR_RE.test(t)) { hits.push({ path: p, text: t }); continue; }
    }
    if (f.data.length > 0) walkItem(f.data, p, hits, cands, depth + 1, budget, skel);
  }
  if (depth === 0) {
    for (var j = 0; j < fs.length; j++) {
      var g = fs[j];
      if (g.wire !== 2) { skel.push(g.no + ":" + g.wire); continue; }
      var sub = fields(g.data).map(function (h) { return h.no; }).slice(0, 8);
      skel.push(g.no + "(" + g.data.length + ")[" + sub.join(",") + "]");
    }
  }
}

function printable(b) {
  var s = "";
  for (var i = 0; i < b.length; i++) {
    var c = b[i];
    if (c === 0) return s.length >= 4 ? s : null;
    if (c < 32 || c > 126) return s.length >= 4 ? s : null;
    s += String.fromCharCode(c);
  }
  return s.length >= 4 ? s : null;
}

function asText(b) {
  try { return new TextDecoder("utf-8", { fatal: false }).decode(b); } catch (e) { return printable(b) || ""; }
}

function findAdText(bytes, path) {
  var out = [], fs = fields(bytes);
  for (var i = 0; i < fs.length; i++) {
    var f = fs[i];
    if (f.wire !== 2) continue;
    var p = path ? path + "." + f.no : String(f.no);
    if (f.data.length >= 2 && f.data.length <= 300) {
      var t = asText(f.data);
      if (t && STR_RE.test(t)) { out.push(p + '="' + t.slice(0, 28) + '"'); continue; }
    }
    if (f.data.length > 1 && f.data.length < 4096) out = out.concat(findAdText(f.data, p));
    if (out.length > 6) break;
  }
  return out;
}

function hitLabels(bytes) {
  var text = "";
  try { text = new TextDecoder("utf-8").decode(bytes); } catch (e) {
    for (var i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  }
  var hits = [];
  if (/ponsored/i.test(text)) hits.push("SP");
  if (/赞助|广告/.test(text)) hits.push("CN");
  if (/isAd/.test(text)) hits.push("isAd");
  return hits.length ? " !" + hits.join("+") : "";
}

/* ───────── wire 解析 ───────── */
function fields(b) {
  var out = [], i = 0;
  while (i < b.length) {
    var tag = 0, shift = 0, c;
    do { c = b[i++]; if (c === undefined) return out; tag += (c & 0x7f) * Math.pow(2, shift); shift += 7; } while (c & 0x80);
    var no = Math.floor(tag / 8), wire = tag & 7;
    if (wire === 0) {
      var v = 0, s = 0, d;
      do { d = b[i++]; if (d === undefined) return out; v += (d & 0x7f) * Math.pow(2, s); s += 7; } while (d & 0x80);
      out.push({ no: no, wire: 0, num: v });
    } else if (wire === 2) {
      var len = 0, s2 = 0, d2;
      do { d2 = b[i++]; if (d2 === undefined) return out; len += (d2 & 0x7f) * Math.pow(2, s2); s2 += 7; } while (d2 & 0x80);
      out.push({ no: no, wire: 2, data: b.subarray(i, i + len) });
      i += len;
    } else if (wire === 5) { i += 4; }
    else if (wire === 1) { i += 8; }
    else return out;
  }
  return out;
}
