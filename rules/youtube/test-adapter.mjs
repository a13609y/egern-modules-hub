// 适配层回归测试：body 只能消费一次时，「未修改」分支必须回写原字节。
// 运行：node rules/youtube/test-adapter.mjs
import assert from "node:assert";
import { readFileSync, copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "yt-adapter-"));
async function load(name) {
  const dst = join(dir, name.replace(/\.js$/, ".mjs"));
  copyFileSync(join(HERE, name), dst);
  return (await import(pathToFileURL(dst).href)).default;
}

function headers(obj) {
  const h = { ...obj };
  h.get = (n) => obj[n.toLowerCase()] ?? obj[n] ?? null;
  h.set = (n, v) => { obj[n.toLowerCase()] = v; };
  h.delete = (n) => { delete obj[n.toLowerCase()]; };
  return h;
}
function streamOf(u8, consumed) {
  return {
    body: {},
    async arrayBuffer() {
      if (consumed.done) throw new Error("body already consumed");
      consumed.done = true;
      return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    },
  };
}
function makeCtx({ url, method = "GET", reqBody, resp }) {
  const ctx = {
    env: {},
    storage: (() => { const m = new Map(); return { get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => m.set(k, String(v)), delete: (k) => m.delete(k) }; })(),
    http: { get: async () => { throw new Error("no network in test"); } },
  };
  const reqConsumed = { done: false };
  ctx.request = { url, method, headers: headers({ "user-agent": "test", "content-type": "application/x-protobuf" }) };
  if (reqBody) ctx.request = { ...ctx.request, ...streamOf(reqBody, reqConsumed) };
  else ctx.request.body = null;
  if (resp) {
    const resConsumed = { done: false };
    ctx.response = { status: resp.status || 200, headers: headers({ "content-type": "application/x-protobuf" }), ...streamOf(resp.body, resConsumed) };
  }
  return ctx;
}

let pass = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log("  [ok] " + name); }
  catch (e) { console.log("  [FAIL] " + name + " → " + (e && e.message)); process.exitCode = 1; }
}

const bytes = new Uint8Array([8, 1, 18, 3, 97, 98, 99]);
function varint(n) {
  const out = [];
  while (n > 127) { out.push((n % 128) | 128); n = Math.floor(n / 128); }
  out.push(n);
  return Uint8Array.from(out);
}
function fieldBytes(no, payload) {
  const len = payload instanceof Uint8Array ? payload : Uint8Array.from(payload);
  return Uint8Array.from([...varint(no * 8 + 2), ...varint(len.length), ...len]);
}
function fieldBool(no, value) { return Uint8Array.from([...varint(no * 8), ...varint(value ? 1 : 0)]); }
function concatBytes(...parts) { return Uint8Array.from(parts.flatMap((p) => Array.from(p))); }
function utf8(text) { return new TextEncoder().encode(text); }

const request = await load("youtube-request.js");
const response = await load("youtube-response.js");

// YAML 的正式响应 match 回归：next 必须命中，其他 host/path 必须排除。
const yaml = readFileSync(join(HERE, "youtube.yaml"), "utf8");
const matchLine = yaml.match(/name: youtube\.single\.response\n\s+match: (.+)\n/);
assert.ok(matchLine, "缺 youtube.single.response match");
const responseMatch = new RegExp(matchLine[1]);
for (const url of [
  "https://youtubei.googleapis.com/youtubei/v1/navigation/resolve_url?key=x",
  "https://youtubei.googleapis.com/youtubei/v1/browse?key=x",
  "https://youtubei.googleapis.com/youtubei/v1/next?prettyPrint=false",
  "https://youtubei.googleapis.com/youtubei/v1/player?key=x",
  "https://youtubei.googleapis.com/youtubei/v1/search?key=x",
  "https://youtubei.googleapis.com/youtubei/v1/reel/reel_watch_sequence?key=x",
  "https://youtubei.googleapis.com/youtubei/v1/guide?key=x",
  "https://youtubei.googleapis.com/youtubei/v1/account/get_setting?key=x",
  "https://youtubei.googleapis.com/youtubei/v1/get_watch?key=x",
  "https://youtubei.googleapis.com/youtubei/v1/log_event?key=x",
  "https://youtubei.googleapis.com/youtubei/v1/config?key=x",
]) assert.ok(responseMatch.test(url), `response match 未命中正例: ${url}`);
for (const url of [
  "https://example.com/youtubei/v1/next",
  "https://youtubei.googleapis.com.evil.example/youtubei/v1/next",
  "https://youtubei.googleapis.com/youtubei/v1/next/extra",
  "https://youtubei.googleapis.com/youtubei/v1/reel/reel_watch_sequence/extra",
  "https://youtubei.googleapis.com/youtubei/v1/unrelated",
  "https://youtubei.googleapis.com/other/v1/next",
]) assert.ok(!responseMatch.test(url), `response match 误命中反例: ${url}`);

console.log("== response match：next 拦截范围");
await t("next URL 命中正式响应 match", async () => {
  assert.ok(responseMatch.test("https://youtubei.googleapis.com/youtubei/v1/next?prettyPrint=false"));
});
await t("无关 host/path 不命中正式响应 match", async () => {
  assert.ok(!responseMatch.test("https://example.com/youtubei/v1/next"));
  assert.ok(!responseMatch.test("https://youtubei.googleapis.com/youtubei/v1/next/extra"));
});

console.log("== request 脚本：未命中任何改写分支");
await t("player 请求（nativeDownload 关）$done({}) 不能清空 POST body", async () => {
  const ctx = makeCtx({ url: "https://youtubei.googleapis.com/youtubei/v1/player", method: "POST", reqBody: bytes });
  const out = await request(ctx);
  assert.deepStrictEqual(Array.from(out.body), Array.from(bytes), "body 丢失");
  assert.strictEqual(out.headers, undefined, "不应顺带改头");
});
await t("log_event 仅改 headers 时仍回写原 POST body", async () => {
  const ctx = makeCtx({ url: "https://youtubei.googleapis.com/youtubei/v1/log_event", method: "POST", reqBody: bytes });
  const out = await request(ctx);
  assert.ok(out.headers, "预期 log_event 改写请求头");
  assert.deepStrictEqual(Array.from(out.body), Array.from(bytes), "headers-only 分支丢失原 body");
});
await t("GET 无 body 时不应凭空造 body", async () => {
  const ctx = makeCtx({ url: "https://r1.googlevideo.com/videoplayback?x=1" });
  const out = await request(ctx);
  assert.ok(!out || out.body === undefined, "无 body 却返回了 body");
});
await t("ad_break 仍走 ctx.respond（拦截语义不变）", async () => {
  const ctx = makeCtx({ url: "https://youtubei.googleapis.com/youtubei/v1/player/ad_break", method: "POST", reqBody: bytes });
  let responded = null;
  ctx.respond = (r) => { responded = r; return undefined; };
  await request(ctx);
  assert.ok(responded && responded.status === 200, "没有 respond");
});

console.log("== response 脚本：未处理路由");
await t("未知 route 的响应体必须原样回写", async () => {
  const ctx = makeCtx({ url: "https://youtubei.googleapis.com/youtubei/v1/config?prettyPrint=false", resp: { body: bytes } });
  const out = await response(ctx);
  assert.ok(out && out.body, "响应体被清空");
  assert.deepStrictEqual(Array.from(out.body), Array.from(bytes), "字节不一致");
});
await t("next 含推广项时删除推广、保留普通内容并可重新解码", async () => {
  const normal = utf8("ordinary-video");
  const ad = utf8("/pagead/sponsored");
  const section = concatBytes(fieldBytes(32, normal), fieldBytes(32, ad));
  const browse = fieldBytes(49399797, section);
  const next = fieldBytes(7, fieldBytes(51779735, fieldBytes(1, browse)));
  const input = concatBytes(next, Uint8Array.from([...varint(99 * 8), ...varint(7)]));
  const run = async (body) => response(makeCtx({
    url: "https://youtubei.googleapis.com/youtubei/v1/next?key=x",
    resp: { body },
  }));
  const out = await run(input);
  assert.ok(out && out.body instanceof Uint8Array, "next 改写没有返回二进制响应");
  assert.ok(out.body.length < input.length, "推广条目没有被删除");
  const expected = concatBytes(fieldBytes(7, fieldBytes(51779735, fieldBytes(1,
    fieldBytes(49399797, fieldBytes(32, normal))))), Uint8Array.from([...varint(99 * 8), ...varint(7)]));
  assert.deepStrictEqual(Array.from(out.body), Array.from(expected), "普通推荐或未知 protobuf 字段被误删");
  const second = await run(out.body);
  assert.deepStrictEqual(Array.from(second.body), Array.from(out.body), "重编码的 next 无法稳定重新解码");
});
await t("Shorts 只删除 isAd=true，保留 false 和缺失字段项", async () => {
  const endpoint = (params) => fieldBytes(139608561, fieldBytes(16, params));
  const entry = (command) => fieldBytes(1, command);
  const yes = entry(endpoint(fieldBool(1, true)));
  const no = entry(endpoint(fieldBool(1, false)));
  const absent = entry(endpoint(new Uint8Array()));
  const input = concatBytes(fieldBytes(2, yes), fieldBytes(2, no), fieldBytes(2, absent));
  const url = "https://youtubei.googleapis.com/youtubei/v1/reel/reel_watch_sequence?key=x";
  const run = async (body) => response(makeCtx({ url, resp: { body } }));
  const out = await run(input);
  assert.ok(out && out.body instanceof Uint8Array, "Shorts 改写没有返回二进制响应");
  assert.ok(out.body.length < input.length, "isAd=true 条目没有被删除");
  const expected = concatBytes(fieldBytes(2, no), fieldBytes(2, absent));
  assert.deepStrictEqual(Array.from(out.body), Array.from(expected), "isAd=false 或缺字段 Shorts 被误删");
  const second = await run(out.body);
  assert.deepStrictEqual(Array.from(second.body), Array.from(out.body), "Shorts 输出无法重新解码或仍有 isAd=true 项");
});

console.log(`\n[adapter] ok pass=${pass}`);
