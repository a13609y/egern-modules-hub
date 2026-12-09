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

const request = await load("youtube-request.js");
const response = await load("youtube-response.js");

console.log("== request 脚本：未命中任何改写分支");
await t("player 请求（nativeDownload 关）$done({}) 不能清空 POST body", async () => {
  const ctx = makeCtx({ url: "https://youtubei.googleapis.com/youtubei/v1/player", method: "POST", reqBody: bytes });
  const out = await request(ctx);
  assert.deepStrictEqual(Array.from(out.body), Array.from(bytes), "body 丢失");
  assert.strictEqual(out.headers, undefined, "不应顺带改头");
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
await t("下一跳(next)响应不在 match 内，但同类未处理路由也不许清空", async () => {
  const ctx = makeCtx({ url: "https://youtubei.googleapis.com/youtubei/v1/next?prettyPrint=false", resp: { body: bytes } });
  const out = await response(ctx);
  assert.ok(out && out.body && out.body.length === bytes.length, "响应体被清空");
});

console.log(`\n[adapter] ok pass=${pass}`);
