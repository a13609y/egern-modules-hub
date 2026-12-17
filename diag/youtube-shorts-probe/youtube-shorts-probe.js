/*! YT Shorts 探针 v1.0.0
 *  只读诊断：把 /youtubei/v1/reel/* 响应里每条 entry 的 protobuf 字段签名
 *  汇总成一条通知发出来，响应原样返回，不改任何内容。
 *  用完即删，不要长期启用。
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
  var text = "";
  try { text = analyze(bytes); } catch (e) { text = "解析失败: " + (e && e.message ? e.message : e); }
  if (text) {
    var name = url.split("?")[0].split("/youtubei/v1/")[1] || url.slice(0, 60);
    try {
      ctx.notify({ title: "YT Shorts 探针", subtitle: name + " · " + bytes.length + "B", body: String(text).slice(0, 1200) });
    } catch (e) {}
  }
  return { body: bytes };
}

function analyze(bytes) {
  if (bytes[0] === 123 /* { */ || bytes[0] === 91 /* [ */) return analyzeJson(bytes);
  return analyzeProto(bytes);
}

function analyzeJson(bytes) {
  var txt = "";
  for (var i = 0; i < bytes.length; i++) txt += String.fromCharCode(bytes[i]);
  var obj = JSON.parse(decodeURIComponent(escape(txt)));
  var entries = obj.entries || (obj.reelWatchSequence && obj.reelWatchSequence.entries) || (obj.data && obj.data.entries);
  if (!Array.isArray(entries)) return "JSON keys=" + Object.keys(obj).slice(0, 12).join(",") + " (无 entries)";
  var sigs = {}, order = [];
  entries.forEach(function (e, i) {
    var r = (e.command && e.command.reelWatchEndpoint) || e.reelWatchEndpoint || {};
    var keys = Object.keys(r).sort();
    var acp = r.adClientParams ? " acp=" + JSON.stringify(r.adClientParams).slice(0, 80) : "";
    var sig = keys.join("+") + acp;
    sigs[sig] = sigs[sig] || { n: 0, idx: [] };
    sigs[sig].n++;
    if (sigs[sig].idx.length < 6) sigs[sig].idx.push(i);
    order.push(sig);
  });
  return format(entries.length, sigs, order);
}

function format(n, sigs, order) {
  var names = Object.keys(sigs);
  var label = {};
  names.forEach(function (s, i) { label[s] = String.fromCharCode(65 + i); });
  var lines = ["n=" + n + " 种类=" + names.length];
  names.forEach(function (s) {
    var v = sigs[s];
    lines.push(label[s] + "×" + v.n + " [" + s + "] idx=" + v.idx.join("/"));
  });
  if (names.length > 1) lines.push("顺序=" + order.map(function (s) { return label[s]; }).join(""));
  return lines.join("\n");
}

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

function hitLabels(bytes) {
  var text = "";
  try { text = new TextDecoder("utf-8").decode(bytes); } catch (e) {
    for (var i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  }
  var hits = [];
  if (/ponsored/i.test(text)) hits.push("SP");
  if (/ｒ?dvertisement|advertise/i.test(text)) hits.push("AD");
  if (/赞助|广告/.test(text)) hits.push("CN");
  if (/isAd/.test(text)) hits.push("isAd");
  return hits.length ? " !" + hits.join("+") : "";
}

function analyzeProto(bytes) {
  var top = fields(bytes);
  var entries = top.filter(function (f) { return f.no === 2 && f.wire === 2; }).map(function (f) { return f.data; });
  if (!entries.length) {
    return "顶层字段=" + top.map(function (f) { return f.no + ":" + f.wire; }).join(",") + " (无 field 2 entries)";
  }
  var sigs = {}, order = [];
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
        if (o) {
          var of2 = fields(o.data);
          ov = " ov[" + of2.map(function (f) { return f.no; }).join(",") + "]";
        }
      }
    }
    var sig = "e[" + ef.join(",") + "]" + (ep ? " ep[" + ep.join(",") + "]" : " noEP") + acp + ov + tag;
    sigs[sig] = sigs[sig] || { n: 0, idx: [] };
    sigs[sig].n++;
    if (sigs[sig].idx.length < 6) sigs[sig].idx.push(i);
    order.push(sig);
  });
  return format(entries.length, sigs, order);
}
