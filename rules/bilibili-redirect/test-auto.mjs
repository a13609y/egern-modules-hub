import assert from 'node:assert/strict';
import select from './bilibili-redirect-auto.js';
const logs = [];
const originalLog = console.log;
console.log = (...args) => logs.push(args.join(' '));
const url = 'https://upos-sz-mirrorali.bilivideo.com/upgcxcode/01/a.m4s?test=%2F';
const cache = new Map();
const notices = [];
let calls = 0, failure = false;
const ctx = {
  env: { BiliAutoNotify: 'true' },
  device: { ipv4: { interface: 'en0' } },
  request: { method: 'GET', url, headers: new Headers({ Range: 'bytes=500-' }) },
  storage: { get: key => cache.get(key) || null, set: (key, value) => cache.set(key, value) },
  notify: async options => notices.push(options),
  http: { async get(target, options) {
    calls++;
    assert.equal(options.headers.Range, 'bytes=0-65535');
    if (failure) throw Error('offline');
    if (target.includes('mirrorali')) return { status: 403, headers: new Headers() };
    if (target.includes('mirrorhw')) await new Promise(resolve => setTimeout(resolve, 20));
    return { status: 206, headers: new Headers({'Content-Range':'bytes 0-65535/99999'}), arrayBuffer: async () => new ArrayBuffer(65536) };
  }}
};
assert.equal((await select(ctx)).url, url.replace('mirrorali','mirrorcos'));
assert.equal((await select(ctx)).headers.get('Range'), 'bytes=500-');
assert.equal(calls, 3);
assert.equal(notices.length, 1);
assert.match(notices[0].body, /已改写：.*mirrorali.*→.*mirrorcos/);
ctx.env.BiliAutoNotify = 'false';
await select(ctx);
assert.equal(notices.length, 1);
ctx.env.BiliAutoNotify = 'true';
ctx.device.ipv4.interface = 'pdp_ip0';
cache.set('bili.auto.notify.v1', '0');
failure = true;
assert.equal(await select(ctx), undefined);
assert.equal(await select(ctx), undefined);
assert.equal(calls, 6);
assert.equal(notices.length, 2);
assert.match(notices[1].body, /测速失败；保持源站/);
ctx.request.url = url.replace('a.m4s','b.m4s');
await select(ctx);
assert.equal(calls, 6);
ctx.request.url = 'https://example.org/upgcxcode/a.m4s';
await select(ctx);
assert.equal(calls, 6);
assert.ok(logs.some(line => line.includes('action=rewrite')));
assert.ok(logs.some(line => line.includes('action=direct reason=no-valid-probe')));
assert.ok(logs.some(line => line.includes('probe host=upos-sz-mirrorcos.bilivideo.com result=ok')));
console.log = originalLog;
console.log('OK: race, 403, Range, cache, network, failure, media isolation, scope, diagnostics');
