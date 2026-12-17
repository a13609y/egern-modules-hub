/*
@Name：PingMe 接口探针（排错用）
@Author：a13609y
@date 2026-12-17

由 PingMe.yaml 的 http_request / http_response 调用（默认关闭，设置「关闭接口探针」）。
匹配 api.pingmeapp.net/app/ 下的全部请求，把 URL 路径、查询参数、请求头名 和 响应体打印到通知
（并存进 pingme_probe_req_v1 / pingme_probe_resp_v1），用来观察 App 在看视频/签到时到底调了哪些接口、
带了哪些参数（之前只匹配 videoBonus 抓不到，说明 App 用的路径可能不是它）。
请求/响应原样放行（$done({}) 不改）。
*/
const SCRIPT_VER = 'probe-v1.1.0';
const NAME = 'PingMe探针';
const REQ_KEY = 'pingme_probe_req_v1';
const RESP_KEY = 'pingme_probe_resp_v1';

const $ = {
  getdata(k) { try { return $persistentStore.read(k); } catch (e) { return null; } },
  setdata(v, k) { try { return $persistentStore.write(v, k); } catch (e) { return false; } },
  log(...a) { try { console.log(`[${NAME}] ` + a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); } catch (e) {} },
  msg(title, subtitle, body) { try { $notification.post(title, subtitle || '', body || ''); } catch (e) {} },
  done(v) { try { $done(v || {}); } catch (e) {} }
};

function parseQuery(url) {
  const query = (String(url || '').split('?')[1] || '').split('#')[0];
  const pairs = [];
  query.split('&').forEach(pair => {
    if (!pair) return;
    const idx = pair.indexOf('=');
    const k = idx < 0 ? pair : pair.slice(0, idx);
    const raw = idx < 0 ? '' : pair.slice(idx + 1);
    let v = raw;
    try { v = decodeURIComponent(raw.replace(/\+/g, '%20')); } catch (e) {}
    pairs.push([k, v]);
  });
  return pairs;
}
function pathOf(url) {
  const m = String(url || '').match(/^https?:\/\/[^/]+(\/[^?]*)/);
  return m ? m[1] : String(url || '').split('?')[0];
}

(function main() {
  // 响应脚本里 $request 与 $response 都有，先判 $response
  if (typeof $response !== 'undefined' && $response) {
    const url = String((typeof $request !== 'undefined' && $request && $request.url) || '');
    const path = pathOf(url);
    let body = '';
    try { body = typeof $response.body === 'string' ? $response.body : String($response.body || ''); } catch (e) { body = ''; }
    const rec = { at: Date.now(), path, status: $response.status || $response.statusCode || 0, body: body.slice(0, 800) };
    let list = [];
    try { list = JSON.parse($.getdata(RESP_KEY) || '[]') || []; } catch (e) { list = []; }
    list.push(rec);
    if (list.length > 8) list = list.slice(list.length - 8);
    $.setdata(JSON.stringify(list), RESP_KEY);
    const line = body.replace(/\s+/g, ' ').slice(0, 400);
    $.msg(`${NAME} · 响应 ${path}`, `HTTP ${rec.status} · ${body.length} 字`, `${path}\n${line}`);
    $.log(`${SCRIPT_VER} resp ${path} ${rec.status}`);
    return $.done({});
  }

  if (typeof $request === 'undefined' || !$request) {
    $.log('非抓包环境，跳过');
    return $.done({});
  }
  const url = String($request.url || '');
  const path = pathOf(url);
  const pairs = parseQuery(url);
  const lines = pairs.map(([k, v]) => `${k}=${String(v).length > 60 ? String(v).slice(0, 60) + '…' : v}`);
  const hdrKeys = Object.keys($request.headers || {});
  let bodyText = '';
  try { if (typeof $request.body === 'string') bodyText = $request.body; } catch (e) {}
  $.setdata(JSON.stringify({ at: Date.now(), method: $request.method || 'GET', path, params: pairs, headerKeys: hdrKeys, body: String(bodyText || '').slice(0, 300) }), REQ_KEY);
  let summary = `${$request.method || 'GET'} ${path}\n参数 ${pairs.length} 个：${lines.join(' ').slice(0, 500) || '（无）'}`;
  if (bodyText) summary += `\n画面外 body：${String(bodyText).replace(/\s+/g, ' ').slice(0, 200)}`;
  summary += `\n头名：${hdrKeys.join(', ').slice(0, 200)}`;
  $.msg(`${NAME} · 请求 ${path}`, `${pairs.length} 参数 · ${hdrKeys.length} 头`, summary);
  $.log(`${SCRIPT_VER} req ${path} ${pairs.length} params`);
  return $.done({});
})();
