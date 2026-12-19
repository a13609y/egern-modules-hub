// Shorts 应用推广广告卡剥离回归测试（reel_item_watch 顶层 field 4）
// 运行：node rules/youtube/test-shorts-adcard.mjs
//
// 数据形状依据 diag/youtube-shorts-probe 真机探针（2026-12-17，YouTube iOS 官方 App）：
//   广告响应骨架 1[6,6,6,6,34] 3[1001] 4[1,2,4,9,10,11,15,21] 7:0 10[1,2,4,25] 12:0 21[2,174116574] 26[1,2,3,5] 777[1,2]
//   正常响应骨架 1[...] 3[...] 7:0 10[...] 12:0            —— 没有顶层 field 4
import assert from "node:assert";
import { readFileSync, copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "yt-adcard-"));
const dst = join(dir, "youtube-response.mjs");
copyFileSync(join(HERE, "youtube-response.js"), dst);
const script = (await import(pathToFileURL(dst).href)).default;

let pass = 0;
async function t(name, fn) {
  await fn();
  pass += 1;
  console.log(`  [ok] ${name}`);
}

/* ── 最小 protobuf 编码 / 结构读取 ── */
function varint(n) {
  const out = [];
  for (;;) {
    const b = n % 128;
    n = Math.floor(n / 128);
    out.push(n ? b | 0x80 : b);
    if (!n) return Uint8Array.from(out);
  }
}
function concatBytes(list) {
  let n = 0;
  for (const c of list) n += c.length;
  const u = new Uint8Array(n);
  let o = 0;
  for (const c of list) { u.set(c, o); o += c.length; }
  return u;
}
function fieldBytes(no, data) {
  const body = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return concatBytes([varint(no * 8 + 2), varint(body.length), body]);
}
function fieldVarint(no, v) { return concatBytes([varint(no * 8), varint(v)]); }

// 读顶层字段：返回 [{no, raw}]，用于「逐字节保留」断言
function topFields(buf) {
  const out = [];
  let i = 0;
  const rv = () => { let v = 0, s = 0, c; do { c = buf[i++]; v += (c & 0x7f) * 2 ** s; s += 7; } while (c & 0x80); return v; };
  while (i < buf.length) {
    const start = i;
    const tag = rv();
    const no = Math.floor(tag / 8), wire = tag & 7;
    if (wire === 0) rv();
    else if (wire === 2) { const len = rv(); i += len; }
    else if (wire === 5) i += 4;
    else if (wire === 1) i += 8;
    else break;
    out.push({ no, raw: buf.subarray(start, i) });
  }
  return out;
}

function makeCtx(url, body, env) {
  const ab = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  let consumed = false;
  const headers = { get: () => null, set: () => {}, delete: () => {} };
  globalThis.$argument = undefined;
  return {
    env: env || {},
    storage: { get: () => null, set: () => {}, delete: () => {} },
    notify: () => {},
    request: { url, method: "POST", headers, body: null },
    response: {
      status: 200,
      headers,
      body: {},  // 占位：Egern 运行时 body 是流对象，真正的字节走 arrayBuffer()
      async arrayBuffer() {
        if (consumed) throw new Error("body already consumed");
        consumed = true;
        return ab;
      },
    },
  };
}

const ITEM_URL = "https://youtubei.googleapis.com/youtubei/v1/reel/reel_item_watch?prettyPrint=false";
const SEQ_URL = "https://youtubei.googleapis.com/youtubei/v1/reel/reel_watch_sequence?prettyPrint=false";

// 广告子消息（adClientParams 形状：{... 3:{1=1}}）
const adSub = concatBytes([fieldBytes(1, fieldBytes(3, fieldVarint(3, 1))),
  fieldBytes(3, fieldBytes(3, fieldVarint(3, 1)))]);
const adField4 = fieldBytes(4, concatBytes([
  fieldBytes(1, "x"), fieldBytes(2, "y"), fieldBytes(9, adSub),
  fieldBytes(10, "z"), fieldBytes(11, "w"), fieldBytes(15, "v"), fieldBytes(21, "u"),
]));
const sharedTail = [
  fieldBytes(3, fieldVarint(1001, 1)),
  fieldVarint(7, 0),
  fieldBytes(10, concatBytes([fieldBytes(1, "p"), fieldBytes(2, "q")])),
  fieldVarint(12, 0),
  fieldBytes(21, concatBytes([fieldBytes(2, "r"), fieldVarint(174116574, 1)])),
  fieldBytes(777, concatBytes([fieldBytes(1, "s"), fieldBytes(2, "t")])),
];
const head1 = fieldBytes(1, concatBytes([fieldBytes(6, "a"), fieldBytes(6, "b"), fieldBytes(34, "c")]));
const adBody = concatBytes([head1, ...sharedTail.slice(0, 1), adField4, ...sharedTail.slice(1)]);
const normalBody = concatBytes([head1, ...sharedTail]);

await t("广告 item_watch：顶层 field 4 被剥掉，其余字段逐字节保留", async () => {
  const out = await script(makeCtx(ITEM_URL, adBody));
  assert.ok(out && out.body instanceof Uint8Array, "应返回二进制响应");
  const got = out.body;
  const nos = topFields(got).map((f) => f.no);
  assert.deepStrictEqual(nos, [1, 3, 7, 10, 12, 21, 777], "字段集合不对：应只剩非 4 的字段");
  const before = topFields(adBody);
  for (const f of topFields(got)) {
    const same = before.filter((b) => b.no === f.no).map((b) => Buffer.from(b.raw).toString("hex"));
    assert.ok(same.includes(Buffer.from(f.raw).toString("hex")), `field ${f.no} 被改动`);
  }
  // 4.9 的广告子串必须消失
  assert.ok(!Buffer.from(got).includes(Buffer.from(adSub)), "广告子消息仍有残留");
});

await t("正常 item_watch（无 field 4）：body 原样返回", async () => {
  const out = await script(makeCtx(ITEM_URL, normalBody));
  const got = out && out.body instanceof Uint8Array ? out.body : normalBody;
  assert.deepStrictEqual(Array.from(got), Array.from(normalBody), "正常响应被改动");
});

await t("非 item_watch 路由（reel_watch_sequence）即便有 field 4 也不剥", async () => {
  const out = await script(makeCtx(SEQ_URL, adBody));
  const got = out && out.body instanceof Uint8Array ? out.body : adBody;
  assert.ok(topFields(got).some((f) => f.no === 4), "reel_watch_sequence 不应被剥 field 4");
});

await t("截断/畸形字节：不抛错、不返回空 body", async () => {
  const bad = adBody.subarray(0, adBody.length - 3);
  const out = await script(makeCtx(ITEM_URL, bad));
  const got = out && out.body instanceof Uint8Array ? out.body : bad;
  assert.ok(got.length > 0, "畸形输入不应把响应清空");
});

await t("JSON 响应（网页版客户端）原样放行，不被当成 protobuf 解析", async () => {
  const json = new TextEncoder().encode('{"entries":[{"command":{"reelWatchEndpoint":{"videoId":"AAA"}}}],"x":1}');
  const out = await script(makeCtx(ITEM_URL, json));
  const got = out && out.body instanceof Uint8Array ? out.body : json;
  assert.deepStrictEqual(Array.from(got), Array.from(json), "JSON 响应被改动");
});

await t("JSON 数组开头（[）同样放行", async () => {
  const arr = new TextEncoder().encode('[{"adSlots":[]}]');
  const out = await script(makeCtx(ITEM_URL, arr));
  const got = out && out.body instanceof Uint8Array ? out.body : arr;
  assert.deepStrictEqual(Array.from(got), Array.from(arr), "数组型 JSON 被改动");
});

/* ── 兜底识别（开关：shortsAdFallback，默认关） ── */
// 广告形状：4.9.{1,3,4,5,13,15}.3 = {1:1}，共 6 处；换成大体积顶层字段承载
const shapeInner = concatBytes([1, 3, 4, 5, 13, 15].map((n) => fieldBytes(n, fieldBytes(3, fieldVarint(1, 1)))));
const fallbackBody = concatBytes([
  fieldBytes(1, new Uint8Array(80000)),                                   // 正常内容
  fieldBytes(3, fieldVarint(1001, 1)),
  fieldBytes(77, concatBytes([fieldBytes(9, shapeInner), new Uint8Array(60000)])),  // 伪装成未知字段的广告载荷
  fieldVarint(7, 0),
  fieldBytes(10, fieldBytes(1, "p")),
]);
const fallbackBodyNoShape = concatBytes([
  fieldBytes(1, new Uint8Array(80000)),
  fieldBytes(3, fieldVarint(1001, 1)),
  fieldBytes(77, new Uint8Array(60000)),                                   // 大字段但没有广告形状
  fieldVarint(7, 0),
  fieldBytes(10, fieldBytes(1, "p")),
]);
const smallShapeBody = concatBytes([
  fieldBytes(1, new Uint8Array(20000)),
  fieldBytes(77, fieldBytes(9, shapeInner)),
  fieldVarint(7, 0),
]);

await t("兜底默认关闭：未知字段里的广告形状不动", async () => {
  const out = await script(makeCtx(ITEM_URL, fallbackBody));
  const got = out && out.body instanceof Uint8Array ? out.body : fallbackBody;
  assert.deepStrictEqual(Array.from(got), Array.from(fallbackBody), "开关关闭时不应剥离");
});

await t("兜底打开：未知字段里的广告形状被剥掉，其余字段保留", async () => {
  const out = await script(makeCtx(ITEM_URL, fallbackBody, { shortsAdFallback: "true" }));
  assert.ok(out && out.body instanceof Uint8Array, "兜底应返回二进制响应");
  const nos = topFields(out.body).map((f) => f.no);
  assert.deepStrictEqual(nos, [1, 3, 7, 10], "应只剥掉 field 77");
  assert.ok(!Buffer.from(out.body).includes(Buffer.from(shapeInner)), "广告形状仍残留");
});

await t("兜底打开但响应无广告形状：原样返回", async () => {
  const out = await script(makeCtx(ITEM_URL, fallbackBodyNoShape, { shortsAdFallback: "true" }));
  const got = out && out.body instanceof Uint8Array ? out.body : fallbackBodyNoShape;
  assert.deepStrictEqual(Array.from(got), Array.from(fallbackBodyNoShape), "无形状时不应剥离");
});

await t("兜底打开但响应小于体积门槛：原样返回", async () => {
  const out = await script(makeCtx(ITEM_URL, smallShapeBody, { shortsAdFallback: "true" }));
  const got = out && out.body instanceof Uint8Array ? out.body : smallShapeBody;
  assert.deepStrictEqual(Array.from(got), Array.from(smallShapeBody), "小响应不应进入兜底");
});

await t("兜底打开且已知字段 4 存在：仍按 field 4 剥，不叠加兜底", async () => {
  const mixed = concatBytes([adBody, fieldBytes(77, concatBytes([fieldBytes(9, shapeInner), new Uint8Array(40000)]))]);
  const out = await script(makeCtx(ITEM_URL, mixed, { shortsAdFallback: "true" }));
  const nos = topFields(out.body).map((f) => f.no);
  assert.deepStrictEqual(nos, [1, 3, 7, 10, 12, 21, 777, 77], "只应剥 field 4，field 77 保留");
});

/* ── 信息流条目（reel_watch_sequence）：command 带 field 394709859 的广告条目 ── */
const FEED_URL = "https://youtubei.googleapis.com/youtubei/v1/reel/reel_watch_sequence?prettyPrint=false";
function feedEntries(count, adIdx, adCmdField) {
  const parts = [];
  for (let i = 0; i < count; i++) {
    let cmd;
    if (adIdx.includes(i)) {
      cmd = fieldBytes(1, concatBytes([fieldBytes(2, "meta"), fieldBytes(adCmdField, concatBytes([fieldBytes(1, "x")]))]));
    } else {
      cmd = fieldBytes(1, fieldBytes(139608561, concatBytes([fieldBytes(2, "VID" + i), fieldBytes(4, "params")])));
    }
    parts.push(fieldBytes(2, concatBytes([cmd, fieldBytes(3, fieldVarint(8, 1))])));
  }
  return concatBytes(parts);
}

await t("信息流：command 带 394709859 的条目被删，正常条目逐字节保留", async () => {
  const input = feedEntries(6, [1, 4], 394709859);
  const out = await script(makeCtx(FEED_URL, input));
  assert.ok(out && out.body instanceof Uint8Array, "应返回二进制响应");
  const got = out.body;
  assert.ok(!Buffer.from(got).includes(Buffer.from("394709859")), "占位");
  // 解析顶层 entries 数量：6 - 2 = 4
  const entries = topFields(got).filter((f) => f.no === 2);
  assert.strictEqual(entries.length, 4, `应有 4 条（实得 ${entries.length}）`);
  // 保留下来的每条都应是正常条目（含 reelWatchEndpoint 字段号 139608561）
  const orig = topFields(input).filter((f) => f.no === 2).map((f) => f.raw);
  const kept = entries.map((f) => Buffer.from(f.raw).toString("hex"));
  for (const i of [0, 2, 3, 5]) {
    assert.ok(kept.includes(Buffer.from(orig[i]).toString("hex")), `正常条目 idx=${i} 应逐字节保留`);
  }
});

await t("信息流：广告条目换了命令字段号（无 reelWatchEndpoint + 广告文案）也被删", async () => {
  const unknownAd = fieldBytes(2, concatBytes([
    fieldBytes(1, fieldBytes(123456789, "x")),               // 换过号的广告 command
    fieldBytes(3, new TextEncoder().encode("赞助商广告")),    // 文案在条目里
  ]));
  const input = concatBytes([feedEntries(4, [], 394709859), unknownAd]);
  const out = await script(makeCtx(FEED_URL, input));
  const entries = topFields(out.body).filter((f) => f.no === 2);
  assert.strictEqual(entries.length, 4, `应剩 4 条（实得 ${entries.length}）`);
});

await t("信息流：无 reelWatchEndpoint 但无广告文案的条目保留（不误删）", async () => {
  const weird = fieldBytes(2, concatBytes([fieldBytes(1, fieldBytes(2, "meta")), fieldBytes(3, "z")]));
  const input = concatBytes([feedEntries(2, [], 394709859), weird]);
  const out = await script(makeCtx(FEED_URL, input));
  const entries = topFields(out.body).filter((f) => f.no === 2);
  assert.strictEqual(entries.length, 3, "无广告文案的未知条目不应被删");
});

await t("信息流：没有广告条目时原样返回（不重编码）", async () => {
  const input = feedEntries(4, [], 394709859);
  const out = await script(makeCtx(FEED_URL, input));
  const got = out && out.body instanceof Uint8Array ? out.body : input;
  assert.deepStrictEqual(Array.from(got), Array.from(input), "无广告条目不应改动");
});

await t("信息流：isAd 条目（旧载体）仍被上游 removeShortsAds 删掉", async () => {
  const adEntry = fieldBytes(2, fieldBytes(1, fieldBytes(139608561, concatBytes([
    fieldBytes(2, "ADV"), fieldBytes(16, fieldVarint(1, 1)),
  ]))));
  const normEntry = fieldBytes(2, fieldBytes(1, fieldBytes(139608561, fieldBytes(2, "VID"))));
  const input = concatBytes([normEntry, adEntry, normEntry]);
  const out = await script(makeCtx(FEED_URL, input));
  const got = out.body;
  const entries = topFields(got).filter((f) => f.no === 2);
  assert.strictEqual(entries.length, 2, "isAd 条目应被删掉，剩 2 条");
});

await t("信息流：两种广告条目同时出现都被删", async () => {
  const withAdCmd = feedEntries(5, [1], 394709859);
  const isAdEntry = fieldBytes(2, fieldBytes(1, fieldBytes(139608561, concatBytes([
    fieldBytes(2, "ADV"), fieldBytes(16, fieldVarint(1, 1)),
  ]))));
  const input = concatBytes([withAdCmd, isAdEntry]);
  const out = await script(makeCtx(FEED_URL, input));
  const entries = topFields(out.body).filter((f) => f.no === 2);
  assert.strictEqual(entries.length, 4, "应剩 4 条（5-1 广告命令条目，isAd 条目也被删）");
});

await t("信息流：JSON 响应不动", async () => {
  const json = new TextEncoder().encode('{"entries":[{"command":{"reelWatchEndpoint":{"videoId":"AAA"}}}]}');
  const out = await script(makeCtx(FEED_URL, json));
  const got = out && out.body instanceof Uint8Array ? out.body : json;
  assert.deepStrictEqual(Array.from(got), Array.from(json), "JSON 信息流被改动");
});

await t("剥两次结果稳定（幂等）", async () => {
  const first = await script(makeCtx(ITEM_URL, adBody));
  const second = await script(makeCtx(ITEM_URL, first.body));
  assert.deepStrictEqual(Array.from(second.body), Array.from(first.body), "二次处理结果不一致");
});

console.log(`\n[adcard] ok pass=${pass}`);
