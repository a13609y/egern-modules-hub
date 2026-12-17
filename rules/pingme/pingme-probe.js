/*
@Name：PingMe videoBonus 请求探针
@Author：a13609y
@date 2026-12-17

排错用：由 PingMe.yaml 的 http_request 调用（默认关闭），匹配 api.pingmeapp.net/app/videoBonus，
把 App 真实看视频领奖励时的查询参数原样打印到通知（并存进 pingme_video_probe_v1），用来对比脚本构造的参数
（我们是拿 queryBalanceAndBonus 的抓包参数 + 固定伪设备号拼出来的，字段和真实请求可能不同）。
请求原样放行（$done({}) 不改）。
*/
const SCRIPT_VER = 'probe-v1.0.0';
const NAME = 'PingMe探针';
const PROBE_KEY = 'pingme_video_probe_v1';

const $ = {
  setdata(v, k) { try { return $persistentStore.write(v, k); } catch (e) { return false; } },
  log(...a) { try { console.log(`[${NAME}] ` + a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); } catch (e) {} },
  msg(title, subtitle, body) { try { $notification.post(title, subtitle || '', body || ''); } catch (e) {} },
  done(v) { try { $done(v || {}); } catch (e) {} }
};

(function main() {
  if (typeof $request === 'undefined' || !$request) {
    $.log('非抓包环境，跳过');
    return $.done({});
  }
  const url = String($request.url || '');
  const method = String($request.method || 'GET');
  const query = (url.split('?')[1] || '').split('#')[0];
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

  const lines = pairs.map(([k, v]) => `${k}=${String(v).length > 80 ? String(v).slice(0, 80) + '…' : v}`);
  const hdrKeys = Object.keys($request.headers || {});
  const summary = `${method} ${url.split('?')[0]}\n参数 ${pairs.length} 个：\n${lines.join('\n')}\n头：${hdrKeys.join(', ')}`;
  $.setdata(JSON.stringify({ at: Date.now(), method, url, params: pairs, headerKeys: hdrKeys }), PROBE_KEY);
  $.msg(`${NAME} · videoBonus`, `抓到真实请求（${pairs.length} 个参数，${hdrKeys.length} 个头）`, summary.slice(0, 900));
  $.log(`${SCRIPT_VER} captured ${pairs.length} params`);
  return $.done({});
})();
