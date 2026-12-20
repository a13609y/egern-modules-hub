// 普通视频贴片广告字段剥离回归（reel_item_watch 之外的 next 顶层 field 37）
// 运行：node rules/youtube/test-next-adfield.mjs
// 依据 diag/youtube-player-probe v5 真机对照（2026-12-20 12:12）：
//   带广告 next：… 37(41916)[253885845(41908)] … 15(48844) 777[1(334),2(18456)]
//   无广告 next：…（没有 37）… 15(16590) 777[1(335),2(5842)]
import assert from "node:assert";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "yt-next-"));
copyFileSync(join(HERE, "youtube-response.js"), join(dir, "youtube-response.mjs"));
const script = (await import(pathToFileURL(join(dir, "youtube-response.mjs")).href)).default;

let pass = 0;
async function t(name, fn) {
  await fn();
  pass += 1;
  process.stdout.write(`  [ok] ${name}\n`);
}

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

function makeCtx(url, body) {
  const ab = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  let consumed = false;
  const headers = { get: () => null, set: () => {}, set: () => {}, delete: () => {} };
  return {
    env: {},
    storage: { get: () => null, set: () => {}, delete: () => {} },
    notify: () => {},
    request: { url, method: "POST", headers, body: null },
    response: {
      status: 200,
      headers,
      body: {},
      async arrayBuffer() {
        if (consumed) throw new Error("body already consumed");
        consumed = true;
        return ab;
      },
    },
  };
}

const NEXT_URL = "https://youtubei.googleapis.com/youtubei/v1/next?prettyPrint=false";

const bodyWith37 = concatBytes([
  fieldBytes(1, new Uint8Array(40)),
  fieldBytes(13, new Uint8Array(4)),
  fieldBytes(15, concatBytes([fieldBytes(1, new Uint8Array(120))])),
  fieldBytes(37, concatBytes([fieldBytes(9, new Uint8Array(200))])),
  fieldBytes(42, new Uint8Array(90)),
  fieldVarint(47, 0),
  fieldBytes(777, concatBytes([fieldBytes(1, new Uint8Array(5)), fieldBytes(2, new Uint8Array(60))])),
]);
const bodyNo37 = concatBytes([
  fieldBytes(1, new Uint8Array(40)),
  fieldBytes(13, new Uint8Array(4)),
  fieldBytes(15, concatBytes([fieldBytes(1, new Uint8Array(50))])),
  fieldBytes(42, new Uint8Array(70)),
  fieldVarint(47, 0),
  fieldBytes(777, concatBytes([fieldBytes(1, new Uint8Array(5)), fieldBytes(2, new Uint8Array(20))])),
]);

await t("next：顶层 field 37 被剥掉，其余字段逐字节保留", async () => {
  const out = await script(makeCtx(NEXT_URL, bodyWith37));
  assert.ok(out && out.body instanceof Uint8Array, "应返回二进制响应");
  const got = topFields(out.body);
  assert.deepStrictEqual(got.map((f) => f.no), [1, 13, 15, 42, 47, 777], "字段集合不对：应只剩非 37 的字段");
  const before = topFields(bodyWith37);
  for (const f of got) {
    const raw = Buffer.from(f.raw).toString("hex");
    const same = before.filter((b) => b.no === f.no).map((b) => Buffer.from(b.raw).toString("hex"));
    assert.ok(same.includes(raw), `field ${f.no} 被改动`);
  }
});

await t("next：没有 field 37 时原样返回（不重编码）", async () => {
  const out = await script(makeCtx(NEXT_URL, bodyNo37));
  const got = out && out.body instanceof Uint8Array ? out.body : bodyNo37;
  assert.deepStrictEqual(Array.from(got), Array.from(bodyNo37), "无 37 的 next 不应被改动");
});

await t("next：JSON 响应原样返回", async () => {
  const json = new TextEncoder().encode('{"contents":{},"onResponseReceivedActions":[]}');
  const out = await script(makeCtx(NEXT_URL, json));
  const got = out && out.body instanceof Uint8Array ? out.body : json;
  assert.deepStrictEqual(Array.from(got), Array.from(json), "JSON next 被改动");
});

await t("next：截断/畸形字节不抛错", async () => {
  const bad = bodyWith37.subarray(0, bodyWith37.length - 3);
  const out = await script(makeCtx(NEXT_URL, bad));
  assert.ok(out === undefined || out.body === undefined || out.body.length > 0, "畸形输入不应抛错或清空");
});

await t("剥两次结果稳定（幂等）", async () => {
  const first = await script(makeCtx(NEXT_URL, bodyWith37));
  const second = await script(makeCtx(NEXT_URL, first.body));
  assert.deepStrictEqual(Array.from(second.body), Array.from(first.body), "二次处理结果不一致");
});

process.stdout.write(`\n[nextad] ok pass=${pass}\n`);
