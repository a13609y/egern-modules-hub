const mirrors = ['ali', 'cos', 'hw'].map(name => `upos-sz-mirror${name}.bilivideo.com`);
const bytes = 65536;

function log(message) {
  try {
    console.log(`[Bili.Auto] ${message}`);
  } catch {}
}

async function notifyDecision(ctx, body) {
  if (String(ctx.env?.BiliAutoNotify).trim().toLowerCase() !== 'true') return;
  try {
    const key = 'bili.auto.notify.v1';
    const now = Date.now();
    const last = Number(ctx.storage.get(key));
    if (last > 0 && now >= last && now - last < 60000) return;
    ctx.storage.set(key, String(now));
    await ctx.notify({ title: 'BiliBili 自动选线 · 诊断', body, sound: false });
  } catch {
    log('notification result=error');
  }
}

async function probe(ctx, host, path) {
  const started = Date.now();
  const headers = { Range: `bytes=0-${bytes - 1}`, 'Accept-Encoding': 'identity' };
  for (const key of ['User-Agent', 'Referer']) {
    const value = ctx.request.headers.get(key);
    if (value) headers[key] = value;
  }
  try {
    const response = await ctx.http.get(`https://${host}${path}`, {
      headers, timeout: 1100, redirect: 'manual', credentials: 'omit'
    });
    const range = response.headers.get('Content-Range') || '';
    if (response.status !== 206 || !/^bytes 0-65535\/\d+$/i.test(range) ||
        /text|json|html/i.test(response.headers.get('Content-Type') || '')) {
      log(`probe host=${host} result=reject status=${response.status} ms=${Date.now() - started}`);
      throw Error('range');
    }
    if ((await response.arrayBuffer()).byteLength !== bytes) {
      log(`probe host=${host} result=reject size ms=${Date.now() - started}`);
      throw Error('size');
    }
    log(`probe host=${host} result=ok ms=${Date.now() - started}`);
    return host;
  } catch (error) {
    if (error.message !== 'range' && error.message !== 'size') {
      log(`probe host=${host} result=error ms=${Date.now() - started}`);
    }
    throw error;
  }
}

export default async function(ctx) {
  try {
    const request = ctx.request;
    if (request.method !== 'GET') {
      log(`skip method=${request.method}`);
      return;
    }
    if (request.headers.has('Authorization') || request.headers.has('Cookie')) {
      log('skip sensitive-headers');
      return;
    }
    const parts = /^https?:\/\/((?:upos-sz-mirror[\w-]+|cn-hk-eq-[\d-]+)\.bilivideo\.com|upos-(?:sz|hz|bstar1)-mirrorakam\.akamaized\.net)(?::(?:80|443|4483))?(\/upgcxcode\/[^?#]+\.m4s(?:\?[^#]*)?)$/i.exec(request.url);
    if (!parts) return;
    if (request.headers.get('Range') === 'bytes=0-65535' && request.headers.get('Accept-Encoding') === 'identity') {
      log('skip probe-request');
      return;
    }
    const [, source, path] = parts;
    const device = ctx.device || {};
    const network = [device.ipv4?.interface, device.ipv6?.interface, device.wifi?.ssid, device.cellular?.radio].join('|');
    let hash = 0;
    for (const char of network) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    const key = `bili.auto.v1.${source}`;
    let cached;
    try {
      const value = ctx.storage.get(key);
      cached = value ? JSON.parse(value) : null;
    } catch {
      cached = null;
    }
    const now = Date.now();
    let host;
    if (cached?.network === hash && cached.until > now && cached.until <= now + 120000) {
      host = cached.host;
      if (!cached.reported) {
        log(`cache source=${source} selected=${host || 'original'}`);
        cached.reported = true;
        ctx.storage.set(key, JSON.stringify(cached));
      }
    } else {
      log(`cache source=${source} result=miss`);
      ctx.storage.set(key, JSON.stringify({ network: hash, until: now + 2000 }));
      const pool = [...new Set([source, ...mirrors])];
      try {
        host = await Promise.any(pool.map(candidate => probe(ctx, candidate, path)));
      } catch {
        host = null;
      }
      ctx.storage.set(key, JSON.stringify({ network: hash, host, until: Date.now() + (host ? 120000 : 15000) }));
    }
    if (!host) {
      const message = `测速失败；保持源站 ${source}`;
      log(`selected source=${source} target=original action=direct reason=no-valid-probe`);
      await notifyDecision(ctx, message);
      return;
    }
    if (host === source) {
      const message = `源站最快；保持 ${source}`;
      log(`selected source=${source} target=original action=direct reason=fastest`);
      await notifyDecision(ctx, message);
      return;
    }
    if (!mirrors.includes(host)) {
      const message = `选中 ${host}，当前不支持改写；保持 ${source}`;
      log(`selected source=${source} action=direct reason=unsupported-target`);
      await notifyDecision(ctx, message);
      return;
    }
    const headers = request.headers;
    if (headers.has('Host')) headers.set('Host', host);
    log(`selected source=${source} target=${host} action=rewrite`);
    await notifyDecision(ctx, `已改写：${source} → ${host}`);
    return { url: `https://${host}${path}`, headers };
  } catch {
    log('handler result=error');
    await notifyDecision(ctx, '脚本执行异常；请求保持原样');
    return;
  }
}
