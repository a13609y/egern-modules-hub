// 行为测试：模拟 Egern ctx（storage / http / notify / request），离线跑两个脚本。
// 运行：拷 test.mjs + pdd-checkin.js→pdd-checkin.mjs + pdd-checkin-capture.js→pdd-checkin-capture.mjs 到同一目录后 node test.mjs
import capture from './pdd-checkin-capture.mjs';
import checkin from './pdd-checkin.mjs';

let pass = 0;
let fail = 0;
const check = (name, cond, extra) => {
  if (cond) {
    pass++;
    console.log('✓', name);
  } else {
    fail++;
    console.log('✗', name, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300));
  }
};

function headersOf(obj) {
  const map = {};
  Object.keys(obj || {}).forEach((k) => { map[k.toLowerCase()] = obj[k]; });
  return {
    get(name) {
      const k = String(name).toLowerCase();
      if (!(k in map)) return null;
      return Array.isArray(map[k]) ? map[k].join(', ') : map[k];
    },
    getAll(name) {
      const k = String(name).toLowerCase();
      if (!(k in map)) return [];
      return Array.isArray(map[k]) ? map[k] : [map[k]];
    },
    has(name) { return String(name).toLowerCase() in map; },
    forEach(fn) { Object.keys(map).forEach((k) => fn(map[k], k)); }
  };
}

function memStorage(initial) {
  const m = new Map();
  if (initial) m.set('pdd_qx_state_v1', JSON.stringify(initial));
  return {
    _map: m,
    get(k) { return m.has(k) ? m.get(k) : null; },
    set(k, v) { m.set(k, String(v)); },
    getJSON(k) {
      if (!m.has(k)) return null;
      try { return JSON.parse(m.get(k)); } catch (e) { return null; }
    },
    setJSON(k, v) { m.set(k, JSON.stringify(v)); },
    delete(k) { m.delete(k); }
  };
}

function makeCaptureCtx(initial, env) {
  const notifications = [];
  const storage = memStorage(initial);
  return {
    ctx: {
      env: env || {},
      storage,
      notify(o) { notifications.push(o); }
    },
    notifications,
    storage
  };
}

async function runCapture(state, req, env) {
  const m = makeCaptureCtx(state, env);
  const ret = await capture({
    env: m.ctx.env,
    storage: m.storage,
    notify: m.ctx.notify,
    request: { method: 'GET', url: req.url, headers: req.headers }
  });
  return { ret, state: m.storage.getJSON('pdd_qx_state_v1') || {}, notifications: m.notifications };
}

async function runResponseCapture(state, req, respHeaders, env) {
  const m = makeCaptureCtx(state, env);
  const ret = await capture({
    env: m.ctx.env,
    storage: m.storage,
    notify: m.ctx.notify,
    request: { method: 'GET', url: req.url, headers: req.headers || headersOf({}) },
    response: { status: 200, headers: respHeaders }
  });
  return { ret, state: m.storage.getJSON('pdd_qx_state_v1') || {}, notifications: m.notifications };
}

function makeCheckinRig(state, env, responder, getResponder) {
  const calls = [];
  const notifications = [];
  const storage = memStorage(state);
  // 旧用例默认关掉点亮（不改它们原本对请求次数/通知的断言）；点亮用例显式传 PDD_LIGHT_DISABLED:'false'
  const mergedEnv = Object.assign({ PDD_LIGHT_DISABLED: 'true' }, env || {});
  const mkResp = (r) => {
    const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return {
      status: r.status === undefined ? 200 : r.status,
      headers: headersOf(r.headers || {}),
      text: async () => body,
      json: async () => JSON.parse(body)
    };
  };
  const ctx = {
    env: mergedEnv,
    storage,
    notify(o) { notifications.push(o); },
    http: {
      post: async (url, opts) => {
        const idx = calls.length;
        calls.push({ url, opts, method: 'POST' });
        return mkResp(await responder(url, opts, idx));
      },
      get: async (url, opts) => {
        const idx = calls.length;
        calls.push({ url, opts, method: 'GET' });
        if (!getResponder) throw new Error('no get responder');
        return mkResp(await getResponder(url, opts, idx));
      }
    }
  };
  return { ctx, calls, notifications, storage, env: mergedEnv };
}

const BASE_STATE = {
  token: 'tok-abc',
  uid: '123456',
  uin: 'uin-9',
  antiToken: 'anti-0123456789abcdefghijklmnop',
  ua: 'RealAppUA/1.0 iPhone',
  pageUrl: 'https://m.pinduoduo.net/tandy_vase.html?__rp_name=xbrand_points_landing',
  cookies: { foo: 'bar', PDDAccessToken: 'tok-abc' }
};

// ════════════════ 捕获脚本 ════════════════
{
  const state0 = { cookies: {} };
  const r = await runCapture(state0, {
    url: 'https://m.pinduoduo.net/tandy_vase.html?pdduid=123456&x=1',
    headers: headersOf({
      cookie: 'pdd_user_id=123456; pdd_user_uin=uin123; foo=bar',
      accesstoken: 'tok-header',
      'anti-token': 'anti-0123456789abcdefghijklmnop',
      'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) Mobile/15E148',
      referer: 'https://m.pinduoduo.net/tandy_vase.html?__rp_name=xbrand_points_landing'
    })
  });
  check('capture: 原样放行返回 undefined', r.ret === undefined, r.ret);
  check('capture: accesstoken 头写入 token', r.state.token === 'tok-header', r.state.token);
  check('capture: token 同步写入 cookies.PDDAccessToken', r.state.cookies.PDDAccessToken === 'tok-header', r.state.cookies);
  check('capture: url pdduid 写入 uid', r.state.uid === '123456', r.state.uid);
  check('capture: pdd_user_uin 写入 uin', r.state.uin === 'uin123', r.state.uin);
  check('capture: Cookie 合并进 cookies', r.state.cookies.foo === 'bar' && r.state.cookies.pdd_user_id === '123456', r.state.cookies);
  check('capture: anti-token 长度够就保存', r.state.antiToken === 'anti-0123456789abcdefghijklmnop', r.state.antiToken);
  check('capture: 手机 UA 保存', /iPhone/.test(r.state.ua || ''), r.state.ua);
  check('capture: 打卡页 Referer 保存', /xbrand_points_landing/.test(r.state.pageUrl || ''), r.state.pageUrl);
  check('capture: updatedAt 写入', typeof r.state.updatedAt === 'number' && r.state.updatedAt > 0, r.state.updatedAt);
  check('capture: 首次获取弹通知', r.notifications.length === 1 && r.notifications[0].title === '拼多多打卡' &&
    r.notifications[0].subtitle === 'CK 获取成功', r.notifications);
}
{
  // 同 token 再抓：不重复通知
  const r = await runCapture(BASE_STATE, {
    url: 'https://m.pinduoduo.net/foo',
    headers: headersOf({ cookie: 'foo=bar; PDDAccessToken=tok-abc', accesstoken: 'tok-abc' })
  });
  check('capture: token 未变不通知', r.notifications.length === 0, r.notifications);
  check('capture: 无新信息不重写 updatedAt', r.state.updatedAt === undefined, r.state.updatedAt);
}
{
  // token 更新 → 通知 CK 已更新
  const r = await runCapture(BASE_STATE, {
    url: 'https://m.pinduoduo.net/foo',
    headers: headersOf({ accesstoken: 'tok-new' })
  });
  check('capture: token 变化通知 CK 已更新', r.notifications.length === 1 && r.notifications[0].subtitle === 'CK 已更新', r.notifications);
  check('capture: token 更新为新值', r.state.token === 'tok-new' && r.state.cookies.PDDAccessToken === 'tok-new', r.state.token);
}
{
  // api 域名：Cookie 不再合并进 state，旧 apiCookies 清掉；不收 UA；Cookie 不补 token
  const st = { cookies: {}, apiCookies: { old_api: 'x' } };
  const r = await runCapture(st, {
    url: 'https://api.pinduoduo.com/api/foo?pdduid=0',
    headers: headersOf({
      cookie: 'api_c=1; PDDAccessToken=cookie-tok; pdd_user_id=777',
      'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2) Mobile/15E148'
    })
  });
  check('capture: api 域名 Cookie 不再进 state', r.state.apiCookies === undefined &&
    r.state.cookies.api_c === undefined && r.state.cookies.PDDAccessToken === undefined, r.state);
  check('capture: 旧 apiCookies 被清理', !('apiCookies' in r.state), r.state);
  check('capture: api 域名 Cookie 不补 token（与上游一致，只认网页 Cookie）', r.state.token === undefined, r.state.token);
  check('capture: api 域名不收 UA', r.state.ua === undefined, r.state.ua);
  check('capture: 无 token 变化不通知', r.notifications.length === 0, r.notifications);
}
{
  // 网页 Cookie 里的 PDDAccessToken 在没有 accesstoken 请求头时补 token
  const r = await runCapture({ cookies: {} }, {
    url: 'https://m.pinduoduo.net/tandy_vase.html',
    headers: headersOf({ cookie: 'PDDAccessToken=cookie-tok; pdd_user_id=777' })
  });
  check('capture: 无请求头 token 时从网页 Cookie 补 PDDAccessToken', r.state.token === 'cookie-tok', r.state.token);
  check('capture: Cookie 补 token 也通知获取成功', r.notifications.length === 1 && r.notifications[0].subtitle === 'CK 获取成功', r.notifications);
}
{
  // 边角：短 anti-token、无关 Referer、pdduid=0 忽略、NOTIFY_CAPTURE=false、普通对象 headers
  const r = await runCapture({ cookies: {} }, {
    url: 'https://mobile.yangkeduo.com/x?pdduid=0',
    headers: {
      Cookie: 'a=1',
      'Anti-Token': 'short',
      Referer: 'https://m.pinduoduo.net/other.html',
      'User-Agent': 'okhttp/3.0'
    }
  }, { PDD_NOTIFY_CAPTURE: 'false' });
  check('capture: 普通对象 headers 可读', r.state.cookies.a === '1', r.state.cookies);
  check('capture: 过短 anti-token 忽略', r.state.antiToken === undefined, r.state.antiToken);
  check('capture: 无关 Referer 忽略', r.state.pageUrl === undefined, r.state.pageUrl);
  check('capture: pdduid=0 不写入 uid', r.state.uid === undefined, r.state.uid);
  check('capture: 非 iPhone/Android UA 不保存', r.state.ua === undefined, r.state.ua);
  check('capture: NOTIFY_CAPTURE=false 不通知', r.notifications.length === 0, r.notifications);
}
{
  const r = await runCapture({ cookies: {} }, {
    url: 'https://m.pinduoduo.net/x?pdduid=888',
    headers: headersOf({ cookie: 'pdd_user_id=888', accesstoken: 'tok-x' })
  });
  check('capture: NOTIFY_CAPTURE 默认开（无 env 也通知）', r.notifications.length === 1, r.notifications);
}

{
  // token 变化通知 60 秒节流
  const r1 = await runCapture(BASE_STATE, {
    url: 'https://m.pinduoduo.net/foo',
    headers: headersOf({ accesstoken: 'tok-new-1' })
  });
  check('capture: token 变化通知并写 lastCapNotifyAt', r1.notifications.length === 1 &&
    typeof r1.state.lastCapNotifyAt === 'number', r1);
  const r2 = await runCapture(r1.state, {
    url: 'https://m.pinduoduo.net/foo',
    headers: headersOf({ accesstoken: 'tok-new-2' })
  });
  check('capture: 60 秒内再次变化只更新 token 不重复通知', r2.notifications.length === 0 && r2.state.token === 'tok-new-2', r2);
  const stOld = Object.assign({}, r2.state, { lastCapNotifyAt: Date.now() - 61000 });
  const r3 = await runCapture(stOld, {
    url: 'https://m.pinduoduo.net/foo',
    headers: headersOf({ accesstoken: 'tok-new-3' })
  });
  check('capture: 超过 60 秒后 token 变化恢复通知', r3.notifications.length === 1 &&
    r3.notifications[0].subtitle === 'CK 已更新', r3.notifications);
}
{
  // 补全成 token+uid 的「CK 获取成功」不受节流
  const st = { token: 'tok-old', cookies: { PDDAccessToken: 'tok-old' }, lastCapNotifyAt: Date.now() };
  const r = await runCapture(st, {
    url: 'https://m.pinduoduo.net/x?pdduid=888',
    headers: headersOf({ cookie: 'pdd_user_id=888', accesstoken: 'tok-ok' })
  });
  check('capture: 补全 CK 获取成功不受节流', r.notifications.length === 1 &&
    r.notifications[0].subtitle === 'CK 获取成功', r.notifications);
}

// ════════════════ 打卡脚本 ════════════════
{
  const rig = makeCheckinRig({}, {}, async () => ({ body: {} }));
  await checkin(rig.ctx);
  check('checkin: 无 CK 不开请求', rig.calls.length === 0, rig.calls.length);
  check('checkin: 无 CK 通知未获取到 CK', rig.notifications.length === 1 && rig.notifications[0].subtitle === '未获取到 CK', rig.notifications);
}
{
  const rig = makeCheckinRig({ token: 'tok', cookies: {} }, {}, async () => ({ body: {} }));
  await checkin(rig.ctx);
  check('checkin: 缺 uid 通知 CK 不完整', rig.notifications.length === 1 && rig.notifications[0].subtitle === 'CK 不完整' &&
    /pdd_user_id/.test(rig.notifications[0].body), rig.notifications);
  check('checkin: 缺 uid 不发请求', rig.calls.length === 0, rig.calls.length);
}
{
  // 已打卡
  const rig = makeCheckinRig(BASE_STATE, {}, async () => ({
    body: { result: { signIn: { sevenSignItemList: [{ todayItem: true, status: 1 }], signInStatus: 5 }, point: 12.5 } }
  }));
  await checkin(rig.ctx);
  check('checkin: 已打卡只查一次 index', rig.calls.length === 1, rig.calls.length);
  check('checkin: 已打卡通知（本周已签不是连续打卡）', rig.notifications[0].subtitle === '今日已打卡' &&
    rig.notifications[0].body === '积分：12.5\n本周已签：5 天', rig.notifications[0]);
  const st = rig.storage.getJSON('pdd_qx_state_v1');
  check('checkin: 已打卡写入 lastResult/lastRunDate', st.lastResult === 'signed' && /^\d{4}-\d{2}-\d{2}$/.test(st.lastRunDate), st);
}
{
  // 抽奖日
  const rig = makeCheckinRig(BASE_STATE, {}, async () => ({
    body: { result: { signIn: { sevenSignItemList: [{ todayItem: true, isDraw: true, status: 0 }], signInStatus: 6 }, point: 9 } }
  }));
  await checkin(rig.ctx);
  check('checkin: 抽奖日不发签到', rig.calls.length === 1, rig.calls.length);
  check('checkin: 抽奖日通知且不自动抽奖', rig.notifications[0].subtitle === '今日为打卡抽奖日' &&
    /已跳过，不自动抽奖/.test(rig.notifications[0].body), rig.notifications[0]);
  check('checkin: 抽奖日 lastResult=draw', rig.storage.getJSON('pdd_qx_state_v1').lastResult === 'draw');
}
{
  // 页面没返回打卡模块
  const rig = makeCheckinRig(BASE_STATE, {}, async () => ({ body: { result: {} } }));
  await checkin(rig.ctx);
  check('checkin: 无打卡模块通知暂不可打卡', rig.notifications[0].subtitle === '今日暂不可打卡' &&
    /页面未返回打卡模块/.test(rig.notifications[0].body), rig.notifications[0]);
  check('checkin: 未知状态不发签到', rig.calls.length === 1);
}
{
  // btn 状态兜底：btn>0 → signed
  const rig = makeCheckinRig(BASE_STATE, {}, async () => ({ body: { result: { signIn: { signBtnStatus: 1 } } } }));
  await checkin(rig.ctx);
  check('checkin: btn>0 判为已打卡', rig.notifications[0].subtitle === '今日已打卡', rig.notifications[0]);
}
{
  // 可打卡 → 签到成功 → 复查
  const rig = makeCheckinRig(BASE_STATE, {}, async (url, opts, idx) => {
    if (/\/index/.test(url) && idx === 0) {
      return { body: { result: { signIn: { sevenSignItemList: [{ todayItem: true, status: 0 }], signInStatus: 6 }, point: 10 } } };
    }
    if (/manual_sign/.test(url)) return { body: { result: { toast: '打卡成功' } } };
    return { body: { result: { signIn: { sevenSignItemList: [{ todayItem: true, status: 1 }], signInStatus: 7 }, point: 10.5 } } };
  });
  await checkin(rig.ctx);
  check('checkin: 可打卡发起 3 次请求（index/sign/index）', rig.calls.length === 3, rig.calls.map((c) => c.url));
  const c0 = rig.calls[0];
  check('checkin: index URL 带 pdduid', c0.url === 'https://m.pinduoduo.net/proxy/api/api/brand-burberry/bybt_point/index?pdduid=123456', c0.url);
  check('checkin: index body', c0.opts.body === JSON.stringify({ access_from: 'home', isPostRisk: true }), c0.opts.body);
  check('checkin: Cookie 拼接 token/uid/uin/Cookie', c0.opts.headers.Cookie.includes('PDDAccessToken=tok-abc') &&
    c0.opts.headers.Cookie.includes('pdd_user_id=123456') && c0.opts.headers.Cookie.includes('pdd_user_uin=uin-9') &&
    c0.opts.headers.Cookie.includes('foo=bar'), c0.opts.headers.Cookie);
  check('checkin: anti-token 头带上', c0.opts.headers['anti-token'] === BASE_STATE.antiToken, c0.opts.headers['anti-token']);
  check('checkin v1.2.2: 请求带 accesstoken 头', c0.opts.headers.accesstoken === BASE_STATE.token, c0.opts.headers.accesstoken);
  check('checkin: UA/Referer 用已捕获值', c0.opts.headers['User-Agent'] === BASE_STATE.ua &&
    c0.opts.headers.Referer === BASE_STATE.pageUrl, c0.opts.headers);
  check('checkin: p-mode=1', c0.opts.headers['p-mode'] === '1');
  check('checkin: 默认请求超时 20000ms', c0.opts.timeout === 20000, c0.opts.timeout);
  check('checkin: 显式 credentials=omit', c0.opts.credentials === 'omit', c0.opts.credentials);
  check('checkin: 默认为空策略时不传 policy', !('policy' in c0.opts), c0.opts.policy);
  const c1 = rig.calls[1];
  check('checkin: manual_sign 路径与 body', /\/brand-burberry\/bybt_point\/manual_sign\?pdduid=123456$/.test(c1.url) &&
    c1.opts.body === JSON.stringify({ is_draw: false, isPostRisk: true }), { url: c1.url, body: c1.opts.body });
  check('checkin: 成功通知含 toast/积分变化/本周已签天数', rig.notifications.length === 1 &&
    rig.notifications[0].subtitle === '拼多多打卡成功' &&
    rig.notifications[0].body === '打卡成功\n积分：10 → 10.5（+0.5）\n本周已签：7 天', rig.notifications[0]);
  const st = rig.storage.getJSON('pdd_qx_state_v1');
  check('checkin: 成功后写入 lastResult=signed', st.lastResult === 'signed' && st.token === 'tok-abc', st);
}
{
  // sign 返回「已打卡」文案
  const rig = makeCheckinRig(BASE_STATE, {}, async (url) => {
    if (/\/index/.test(url)) return { body: { result: { signIn: { signBtnStatus: 0 }, point: 3 } } };
    return { body: { success: false, error_code: 10001, error_msg: '您今天已经打过卡了' } };
  });
  await checkin(rig.ctx);
  check('checkin: 签到返回已打卡文案按今日已打卡处理', rig.notifications[0].subtitle === '今日已打卡' &&
    /已经打过卡/.test(rig.notifications[0].body), rig.notifications[0]);
  check('checkin: 已打卡文案不再复查', rig.calls.length === 2, rig.calls.length);
  check('checkin: 已打卡文案也写 lastResult=signed', rig.storage.getJSON('pdd_qx_state_v1').lastResult === 'signed',
    rig.storage.getJSON('pdd_qx_state_v1'));
}
{
  // CK 失效码
  const rig = makeCheckinRig(BASE_STATE, {}, async () => ({ body: { success: false, error_code: 40001, error_msg: 'token expired' } }));
  await checkin(rig.ctx);
  check('checkin: 40001 通知 CK 已失效', rig.notifications[0].subtitle === '拼多多 CK 已失效', rig.notifications[0]);
}
{
  // 风控码
  const rig = makeCheckinRig(BASE_STATE, {}, async () => ({ body: { success: false, error_code: 54002, error_msg: '操作频繁' } }));
  await checkin(rig.ctx);
  check('checkin: 54002 通知打卡被风控', rig.notifications[0].subtitle === '打卡被风控' &&
    rig.notifications[0].body.includes('错误码：54002') && rig.notifications[0].body.includes('操作频繁'), rig.notifications[0]);
}
{
  // 普通失败（带 HTTP 状态兜底）
  const rig = makeCheckinRig(BASE_STATE, {}, async () => ({ status: 502, body: 'bad gateway' }));
  await checkin(rig.ctx);
  check('checkin: 非 JSON 失败用 HTTP 状态兜底', rig.notifications[0].subtitle === '打卡失败' &&
    rig.notifications[0].body === 'HTTP 502', rig.notifications[0]);
}
{
  // 网络异常 / 超时
  const rig = makeCheckinRig(BASE_STATE, {}, async () => { throw new Error('The request timed out.'); });
  await checkin(rig.ctx);
  check('checkin: 超时映射为网络请求失败：请求超时', rig.notifications[0].subtitle === '打卡失败' &&
    rig.notifications[0].body === '网络请求失败：请求超时', rig.notifications[0]);
}
{
  // 策略 + 自定义超时 + 自定义 UA/Referer
  const st = { token: 'tok', uid: '42', cookies: { PDDAccessToken: 'tok' } };
  const rig = makeCheckinRig(st, {
    PDD_POLICY: 'DIRECT',
    PDD_REQUEST_TIMEOUT: '12',
    PDD_DEFAULT_UA: 'UA-CUSTOM',
    PDD_PAGE_URL: 'https://m.example/page'
  }, async () => ({ body: { result: { signIn: { signBtnStatus: 1 } } } }));
  await checkin(rig.ctx);
  const o = rig.calls[0].opts;
  check('checkin: POLICY 透传到 http 选项', o.policy === 'DIRECT', o.policy);
  check('checkin: REQUEST_TIMEOUT 秒→毫秒', o.timeout === 12000, o.timeout);
  check('checkin: 缺 UA/Referer 用环境变量兜底', o.headers['User-Agent'] === 'UA-CUSTOM' &&
    o.headers.Referer === 'https://m.example/page', o.headers);
}
{
  // REQUEST_TIMEOUT clamp 5-120
  const rig = makeCheckinRig(BASE_STATE, { PDD_REQUEST_TIMEOUT: '999', PDD_RUN_TIMEOUT: '600' }, async () => ({ body: { result: {} } }));
  await checkin(rig.ctx);
  check('checkin: 请求超时上限 clamp 120 秒', rig.calls[0].opts.timeout === 120000, rig.calls[0].opts.timeout);
  const rig2 = makeCheckinRig(BASE_STATE, { PDD_REQUEST_TIMEOUT: '1' }, async () => ({ body: { result: {} } }));
  await checkin(rig2.ctx);
  check('checkin: 请求超时下限 clamp 5 秒', rig2.calls[0].opts.timeout === 5000, rig2.calls[0].opts.timeout);
}
{
  // NOTIFY_CHECKIN=false 静默
  const rig = makeCheckinRig(BASE_STATE, { PDD_NOTIFY_CHECKIN: 'false' }, async () => ({
    body: { result: { signIn: { signBtnStatus: 1 } } }
  }));
  await checkin(rig.ctx);
  check('checkin: NOTIFY_CHECKIN=false 不通知', rig.notifications.length === 0, rig.notifications);
  check('checkin: NOTIFY_CHECKIN=false 仍执行查询', rig.calls.length === 1);
}
{
  // 复审3：sign 成功但复查失败 → 不再报成功，写 unconfirmed 留给下一轮
  const rig = makeCheckinRig(BASE_STATE, {}, async (url, opts, idx) => {
    if (idx === 0) return { body: { result: { signIn: { sevenSignItemList: [{ todayItem: true, status: 0 }] }, point: 1 } } };
    if (idx === 1) return { body: { result: { toast: '打卡成功' } } };
    throw new Error('network down');
  });
  await checkin(rig.ctx);
  const st = rig.storage.getJSON('pdd_qx_state_v1');
  check('checkin: 复查失败报结果待确认', rig.notifications[0].subtitle === '打卡结果待确认' &&
    rig.notifications[0].body === '打卡成功\n签到接口返回成功，但复查未完成（网络失败或剩余时间不足），结果待确认\n积分：1', rig.notifications[0]);
  check('checkin: 复查失败写 unconfirmed 不写 signed', st.lastResult === 'unconfirmed', st.lastResult);
}
{
  // 复审3：unconfirmed 状态下一次触发仍会复查，不能被静默跳过
  const today = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();
  const rig = makeCheckinRig({ ...BASE_STATE, lastRunDate: today, lastResult: 'unconfirmed' }, {}, async () => ({
    body: { result: { signIn: { sevenBtnStatus: 1, signBtnStatus: 1 }, point: 2 } }
  }));
  await checkin(rig.ctx);
  const st = rig.storage.getJSON('pdd_qx_state_v1');
  check('checkin: unconfirmed 状态不被静默跳过', rig.calls.length === 1 &&
    rig.notifications[0].subtitle === '今日已打卡' && st.lastResult === 'signed',
    { calls: rig.calls.length, n: rig.notifications, st });
}

{
  // 复审：只有 error_code 没有 success 字段的风控响应也要识别成风控
  const rig = makeCheckinRig(BASE_STATE, {}, async () => ({ body: { error_code: 54001, error_msg: '风控拦截' } }));
  await checkin(rig.ctx);
  check('checkin: 只有 error_code 的风控响应识别为被风控', rig.notifications[0].subtitle === '打卡被风控' &&
    rig.notifications[0].body.includes('错误码：54001'), rig.notifications[0]);
}
{
  // 复审：只有 error_code 的普通失败也按失败通知（不是「暂不可打卡」）
  const rig = makeCheckinRig(BASE_STATE, {}, async () => ({ body: { error_code: 10001, error_msg: '活动未开始' } }));
  await checkin(rig.ctx);
  check('checkin: 只有 error_code 的普通失败按失败处理', rig.notifications[0].subtitle === '打卡失败' &&
    rig.notifications[0].body === '错误码：10001\n活动未开始', rig.notifications[0]);
}
{
  // 复审：error_code=0 的正常响应不算失败
  const rig = makeCheckinRig(BASE_STATE, {}, async () => ({
    body: { error_code: 0, result: { signIn: { signBtnStatus: 1 }, point: 2 } }
  }));
  await checkin(rig.ctx);
  check('checkin: error_code=0 不误判为失败', rig.notifications[0].subtitle === '今日已打卡', rig.notifications[0]);
}
{
  // 复审：POLICY 小写 direct 归一成 DIRECT；自定义策略名原样保留
  const rig = makeCheckinRig(BASE_STATE, { PDD_POLICY: ' direct ' }, async () => ({ body: { result: {} } }));
  await checkin(rig.ctx);
  check('checkin: POLICY 小写 direct 归一为 DIRECT', rig.calls[0].opts.policy === 'DIRECT', rig.calls[0].opts.policy);
  const rig2 = makeCheckinRig(BASE_STATE, { PDD_POLICY: '我的节点组' }, async () => ({ body: { result: {} } }));
  await checkin(rig2.ctx);
  check('checkin: 自定义策略名原样透传', rig2.calls[0].opts.policy === '我的节点组', rig2.calls[0].opts.policy);
}
{
  // 复审：运行期间抓包脚本写入新 CK，打卡收尾写状态不能覆盖掉
  let rig;
  rig = makeCheckinRig(BASE_STATE, {}, async () => {
    const cur = rig.storage.getJSON('pdd_qx_state_v1');
    cur.token = 'tok-race-new';
    cur.cookies.PDDAccessToken = 'tok-race-new';
    cur.cookies.race_flag = 'yes';
    rig.storage.setJSON('pdd_qx_state_v1', cur);
    return { body: { result: { signIn: { signBtnStatus: 1 } } } };
  });
  await checkin(rig.ctx);
  const st = rig.storage.getJSON('pdd_qx_state_v1');
  check('checkin: 收尾写状态不覆盖运行期间新 CK', st.token === 'tok-race-new' &&
    st.cookies.race_flag === 'yes' && st.lastResult === 'signed' &&
    /^\d{4}-\d{2}-\d{2}$/.test(st.lastRunDate), st);
}

{
  // 复审2：任务超时与单次请求超时协调（剩余预算 < REQUEST_TIMEOUT 时收紧）
  const rig = makeCheckinRig(BASE_STATE, { PDD_RUN_TIMEOUT: '8', PDD_REQUEST_TIMEOUT: '20' }, async () => ({ body: { result: {} } }));
  await checkin(rig.ctx);
  const t = rig.calls[0].opts.timeout;
  check('checkin: 单次请求超时被任务剩余时间收紧', t >= 1000 && t <= 6000 && t < 20000, t);
}
{
  // 复审2：当天已成功打卡，重复触发静默跳过
  const today = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();
  const rig = makeCheckinRig({ ...BASE_STATE, lastRunDate: today, lastResult: 'signed' }, {}, async () => ({ body: { result: {} } }));
  await checkin(rig.ctx);
  check('checkin: 当天已成功打卡静默跳过（0 请求 0 通知）', rig.calls.length === 0 && rig.notifications.length === 0,
    { calls: rig.calls.length, notifications: rig.notifications });
}
{
  // 复审2：复查仍显示可打卡 → 报待确认，不写 signed
  const rig = makeCheckinRig(BASE_STATE, {}, async (url, opts, idx) => {
    if (idx === 0) return { body: { result: { signIn: { sevenSignItemList: [{ todayItem: true, status: 0 }] }, point: 5 } } };
    if (idx === 1) return { body: { result: { toast: '打卡成功' } } };
    return { body: { result: { signIn: { sevenSignItemList: [{ todayItem: true, status: 0 }] }, point: 5 } } };
  });
  await checkin(rig.ctx);
  const st = rig.storage.getJSON('pdd_qx_state_v1');
  check('checkin: 复查仍可打卡报结果待确认', rig.notifications.length === 1 &&
    rig.notifications[0].subtitle === '打卡结果待确认' &&
    /复查状态为「can」/.test(rig.notifications[0].body) &&
    rig.notifications[0].body.includes('打卡成功'), rig.notifications[0]);
  check('checkin: 复查仍可打卡不写 signed', st.lastResult === 'unconfirmed', st.lastResult);
}
{
  // 复审2：抓到 token 但还没 uid → 不报获取成功；补全 uid 后报成功
  const r1 = await runCapture({ cookies: {} }, {
    url: 'https://m.pinduoduo.net/x',
    headers: headersOf({ accesstoken: 'tok-only' })
  });
  check('capture: 只有 token 没 uid 时报待补全', r1.notifications.length === 1 &&
    r1.notifications[0].subtitle === 'CK 已捕获（待补全）' &&
    r1.state.token === 'tok-only' && r1.state.uid === undefined,
    { n: r1.notifications, st: r1.state });
  const r2 = await runCapture(r1.state, {
    url: 'https://m.pinduoduo.net/x?pdduid=555',
    headers: headersOf({ cookie: 'pdd_user_id=555', accesstoken: 'tok-only' })
  });
  check('capture: 补全 uid 后报 CK 获取成功', r2.notifications.length === 1 &&
    r2.notifications[0].subtitle === 'CK 获取成功' && r2.state.uid === '555', r2.notifications);
}

// ════════════════ 上游 v1.2.0 点亮 / 抓包新字段 ════════════════
{
  // capture 新字段：ETag 请求头优先；access_from；点亮入口参数
  const r = await runCapture({ cookies: {} }, {
    url: 'https://m.pinduoduo.net/brand_activity_subsidy.html?__rp_name=xbrand_special_sale&home_rec_goods=1&access_from=fromA&encrypt_access_from=ENC%2B1',
    headers: headersOf({
      cookie: 'ETag=cookie-etag',
      etag: 'header-etag'
    })
  });
  check('capture v1.2: ETag 请求头优先于 Cookie', r.state.etag === 'header-etag', r.state.etag);
  check('capture v1.2: access_from 写入', r.state.accessFrom === 'fromA', r.state.accessFrom);
  check('capture v1.2: bsPageUrl 记录点亮入口页', /brand_activity_subsidy\.html/.test(r.state.bsPageUrl || '') &&
    /home_rec_goods=1/.test(r.state.bsPageUrl || ''), r.state.bsPageUrl);
  check('capture v1.2: lightEncrypt 解码写入', r.state.lightEncrypt === 'ENC+1', r.state.lightEncrypt);
  check('capture v1.2: lightAccessFrom 写入', r.state.lightAccessFrom === 'fromA', r.state.lightAccessFrom);
  check('capture v1.2: lightPageSeenAt 时间戳写入', typeof r.state.lightPageSeenAt === 'number' && r.state.lightPageSeenAt > 0, r.state.lightPageSeenAt);
}
{
  // Cookie 里 ETag 兜底 + Referer 上的点亮入口参数
  const r = await runCapture({ cookies: {} }, {
    url: 'https://m.pinduoduo.net/other.html',
    headers: headersOf({
      cookie: 'ETag=cookie-etag',
      referer: 'https://m.pinduoduo.net/xbrand_special_sale.html?encrypt_access_from=REFENC&access_from=refAF'
    })
  });
  check('capture v1.2: Cookie ETag 兜底', r.state.etag === 'cookie-etag', r.state.etag);
  check('capture v1.2: Referer 上的 lightEncrypt 写入', r.state.lightEncrypt === 'REFENC', r.state.lightEncrypt);
  check('capture v1.2: Referer 上的 lightAccessFrom 写入', r.state.lightAccessFrom === 'refAF', r.state.lightAccessFrom);
}

const LIGHT_ON = { PDD_LIGHT_DISABLED: 'false' };
const todayStr = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();
const SIGNED_INDEX = { result: { signIn: { signBtnStatus: 1 }, point: 5 } };
const lightMod = (status, cur, target) => ({ result: { light_up_module: { activity_status: status, current_num: cur, target_num: target } } });

{
  // 复审：LIGHT_DISABLED=true 时不请求点亮接口
  const rig = makeCheckinRig(BASE_STATE, { PDD_LIGHT_DISABLED: 'true' }, async (url) => {
    if (/bybt_point\/index/.test(url)) return { body: SIGNED_INDEX };
    throw new Error('unexpected ' + url);
  });
  await checkin(rig.ctx);
  check('light: LIGHT_DISABLED=true 不请求点亮接口', rig.calls.length === 1 &&
    !/special-sale/.test(rig.calls[0].url), rig.calls.map((c) => c.url));
}
{
  // 今日已点亮（22）→ 静默不通知
  const rig = makeCheckinRig(BASE_STATE, LIGHT_ON, async (url) => {
    if (/bybt_point\/index/.test(url)) return { body: SIGNED_INDEX };
    if (/special-sale-coupon\/index/.test(url)) return { body: lightMod(22, 1, 3) };
    throw new Error('unexpected ' + url);
  });
  await checkin(rig.ctx);
  check('light: 今日已点亮静默跳过', rig.calls.length === 2 &&
    rig.notifications.length === 1 && rig.notifications[0].subtitle === '今日已打卡', rig.notifications);
}
{
  // 可点亮（20）→ start → 等 0 秒 → end 成功 → 复查 2/3 → 成功通知
  const rig = makeCheckinRig(BASE_STATE, LIGHT_ON, async (url, opts) => {
    if (/bybt_point\/index/.test(url)) return { body: SIGNED_INDEX };
    if (/special-sale-coupon\/index/.test(url)) {
      const body = JSON.parse(opts.body);
      if (!rig.calls.some((c) => /light-up\/start_task/.test(c.url))) return { body: lightMod(20, 1, 3) };
      return { body: lightMod(20, 2, 3) };
    }
    if (/light-up\/start_task/.test(url)) {
      return { body: { result: { code: 0, data: { status: 0, taskId: 'task-1', taskDuration: 0, toast: '开始点亮' } } } };
    }
    if (/light-up\/end_task/.test(url)) {
      return { body: { result: { code: 0, data: { status: 0, toast: '点亮成功', allSuccess: false } } } };
    }
    throw new Error('unexpected ' + url);
  });
  await checkin(rig.ctx);
  const urls = rig.calls.map((c) => c.url);
  check('light: 可点亮按 index→start→end→index 调用', urls.length === 5 &&
    /bybt_point\/index/.test(urls[0]) && /special-sale-coupon\/index/.test(urls[1]) &&
    /light-up\/start_task/.test(urls[2]) && /light-up\/end_task/.test(urls[3]) &&
    /special-sale-coupon\/index/.test(urls[4]), urls);
  const idxBody = JSON.parse(rig.calls[1].opts.body);
  const startBody = JSON.parse(rig.calls[2].opts.body);
  const endBody = JSON.parse(rig.calls[3].opts.body);
  check('light: index payload access_from 默认 home', idxBody.isPostRisk === true && idxBody.access_from === 'home' &&
    !('encrypt_access_from' in idxBody), idxBody);
  check('light: start_task payload', startBody.isPostRisk === true, startBody);
  check('light: end_task 带 task_id', endBody.task_id === 'task-1' && endBody.isPostRisk === true, endBody);
  const lightNotif = rig.notifications.find((n) => n.subtitle === '消费券点亮成功');
  check('light: 点亮成功通知含浏览时长/进度', lightNotif &&
    lightNotif.body === '点亮成功\n本次浏览：0 秒\n点亮进度：2/3', lightNotif);
  check('light: 点亮请求也带 credentials=omit', rig.calls[2].opts.credentials === 'omit', rig.calls[2].opts.credentials);
}
{
  // 缺入口参数 28 且无 encrypt → 刷新页面抓 encrypt_access_from 后重查，状态仍不可点亮则静默
  const st = { ...BASE_STATE, lightEncrypt: 'OLD', bsPageUrl: 'https://m.pinduoduo.net/brand_activity_subsidy.html?home_rec_goods=1', etag: 'page-etag' };
  let getCount = 0;
  const rig = makeCheckinRig(st, LIGHT_ON, async (url, opts) => {
    if (/bybt_point\/index/.test(url)) return { body: SIGNED_INDEX };
    if (/special-sale-coupon\/index/.test(url)) return { body: lightMod(28, 0, 3) };
    throw new Error('unexpected ' + url);
  }, async (url, opts) => {
    getCount++;
    check('light: 刷新页面走 GET 带 ETag', url === st.bsPageUrl && opts.headers.ETag === 'page-etag' &&
      opts.credentials === 'omit', opts.headers);
    return { body: 'xxx "encrypt_access_from":"ENC+9" yyy' };
  });
  await checkin(rig.ctx);
  check('light: 缺入口参数自动抓 encrypt', getCount === 1, getCount);
  const lightCalls = rig.calls.filter((c) => /special-sale-coupon\/index/.test(c.url));
  check('light: 状态 28 先带旧 encrypt 再刷新重查', lightCalls.length === 2 &&
    JSON.parse(lightCalls[0].opts.body).encrypt_access_from === 'OLD' &&
    JSON.parse(lightCalls[1].opts.body).encrypt_access_from === 'ENC+9', lightCalls.map((c) => c.opts.body));
  const saved = rig.storage.getJSON('pdd_qx_state_v1');
  check('light: encrypt 存回状态且不丢原 CK', saved.lightEncrypt === 'ENC+9' && saved.token === BASE_STATE.token &&
    saved.cookie === undefined && saved.cookies.foo === 'bar', saved);
}
{
  // 状态 28 且没有入口参数 → 通知缺少入口参数
  const rig = makeCheckinRig(BASE_STATE, LIGHT_ON, async (url) => {
    if (/bybt_point\/index/.test(url)) return { body: SIGNED_INDEX };
    if (/special-sale-coupon\/index/.test(url)) return { body: lightMod(28, 0, 3) };
    throw new Error('unexpected ' + url);
  });
  await checkin(rig.ctx);
  const n = rig.notifications.find((x) => x.subtitle === '消费券点亮缺少入口参数');
  check('light: 缺入口参数时通知提示打开消费券页', !!n &&
    /消费券页/.test(n.body), rig.notifications);
}
{
  // 当天已签到跳过打卡，但点亮仍会跑；点亮接口 40001 → 提示 CK 失效
  const st = { ...BASE_STATE, lastRunDate: todayStr, lastResult: 'signed' };
  const rig = makeCheckinRig(st, LIGHT_ON, async (url) => {
    if (/special-sale-coupon\/index/.test(url)) return { body: { success: false, error_code: 40001, error_msg: 'token expired' } };
    throw new Error('unexpected ' + url);
  });
  await checkin(rig.ctx);
  check('light: 当天静默跳过打卡但仍跑点亮', rig.calls.length === 1 &&
    /special-sale-coupon\/index/.test(rig.calls[0].url), rig.calls.map((c) => c.url));
  check('light: 点亮遇 40001 通知 CK 已失效', rig.notifications.length === 1 &&
    rig.notifications[0].subtitle === '拼多多 CK 已失效', rig.notifications);
}
{
  // 打卡阶段 40001 → 整轮跳过点亮
  const rig = makeCheckinRig(BASE_STATE, LIGHT_ON, async (url) => {
    if (/bybt_point\/index/.test(url)) return { body: { success: false, error_code: 40001, error_msg: 'token expired' } };
    throw new Error('unexpected ' + url);
  });
  await checkin(rig.ctx);
  check('light: 打卡 CK 失效时跳过点亮', rig.calls.length === 1, rig.calls.map((c) => c.url));
}
{
  // NOTIFY_LIGHT=false：点亮提示不通知
  const rig = makeCheckinRig(BASE_STATE, { PDD_LIGHT_DISABLED: 'false', PDD_NOTIFY_LIGHT: 'false' }, async (url) => {
    if (/bybt_point\/index/.test(url)) return { body: SIGNED_INDEX };
    if (/special-sale-coupon\/index/.test(url)) return { body: lightMod(28, 0, 3) };
    throw new Error('unexpected ' + url);
  });
  await checkin(rig.ctx);
  check('light: NOTIFY_LIGHT=false 不弹点亮通知', rig.notifications.length === 1 &&
    rig.notifications[0].subtitle === '今日已打卡', rig.notifications);
}

{
  // 复审4：状态 25 点亮失败 / 21 点亮中不再静默
  const rig = makeCheckinRig(BASE_STATE, LIGHT_ON, async (url) => {
    if (/bybt_point\/index/.test(url)) return { body: SIGNED_INDEX };
    if (/special-sale-coupon\/index/.test(url)) return { body: lightMod(25, 0, 3) };
    throw new Error('unexpected ' + url);
  });
  await checkin(rig.ctx);
  const n25 = rig.notifications.find((x) => x.subtitle === '消费券点亮失败');
  check('light v1.1.1: 状态 25 通知点亮失败', !!n25 && n25.body === '当前状态：点亮失败（25）', rig.notifications);
  const rig2 = makeCheckinRig(BASE_STATE, LIGHT_ON, async (url) => {
    if (/bybt_point\/index/.test(url)) return { body: SIGNED_INDEX };
    if (/special-sale-coupon\/index/.test(url)) return { body: lightMod(21, 0, 3) };
    throw new Error('unexpected ' + url);
  });
  await checkin(rig2.ctx);
  const n21 = rig2.notifications.find((x) => x.subtitle === '消费券点亮进行中');
  check('light v1.1.1: 状态 21 通知点亮进行中', !!n21 && /点亮中（21）/.test(n21.body), rig2.notifications);
}
{
  // 复审4：NOTIFY_CHECKIN=false + NOTIFY_LIGHT=true 时 CK 失效仍要通知
  const rig = makeCheckinRig(BASE_STATE, { PDD_LIGHT_DISABLED: 'false', PDD_NOTIFY_CHECKIN: 'false', PDD_NOTIFY_LIGHT: 'true' }, async (url) => {
    if (/bybt_point\/index/.test(url)) return { body: { success: false, error_code: 40001, error_msg: 'token expired' } };
    throw new Error('unexpected ' + url);
  });
  await checkin(rig.ctx);
  check('light v1.1.1: 仅 NOTIFY_LIGHT 开也通知 CK 失效', rig.notifications.length === 1 &&
    rig.notifications[0].subtitle === '拼多多 CK 已失效', rig.notifications);
}
{
  // 复审4：预算不足时不在 start_task 留下半截任务
  const rig = makeCheckinRig(BASE_STATE, { PDD_LIGHT_DISABLED: 'false', PDD_RUN_TIMEOUT: '20' }, async (url) => {
    if (/bybt_point\/index/.test(url)) return { body: SIGNED_INDEX };
    if (/special-sale-coupon\/index/.test(url)) return { body: lightMod(20, 0, 3) };
    throw new Error('unexpected ' + url);
  });
  await checkin(rig.ctx);
  const urls = rig.calls.map((c) => c.url);
  check('light v1.1.1: 预算不够不开始浏览任务', urls.length === 2 &&
    !urls.some((u) => /start_task|end_task/.test(u)), urls);
  const nSkip = rig.notifications.find((x) => x.subtitle === '消费券点亮未完成');
  check('light v1.1.1: 预算不够通知未开始浏览任务', !!nSkip && /剩余时间不足，未开始浏览任务/.test(nSkip.body), rig.notifications);
}

{
  // 老残余清理：切换账号（pdduid 变化）清空旧账号凭证与打卡状态
  const prev = { ...BASE_STATE, lightEncrypt: 'OLDENC', lightAccessFrom: 'oldAF',
    bsPageUrl: 'https://m.pinduoduo.net/brand_activity_subsidy.html?home_rec_goods=1',
    accessFrom: 'oldFrom', lastRunDate: '2026-12-20', lastResult: 'signed' };
  const r = await runCapture(prev, {
    url: 'https://m.pinduoduo.net/tandy_vase.html?pdduid=999888&access_from=newAF',
    headers: headersOf({
      cookie: 'pdd_user_id=999888; pdd_user_uin=newUin; PDDAccessToken=newtok; other=2',
      accesstoken: 'newtok',
      'anti-token': 'anti-new-0123456789abcdefghij',
      referer: 'https://m.pinduoduo.net/tandy_vase.html?__rp_name=xbrand_points_landing'
    })
  });
  const st = r.state;
  check('capture v1.0.3: 切账号清空旧 Cookie/Token 并换新', st.uid === '999888' && st.token === 'newtok' &&
    st.cookies.other === '2' && st.cookies.foo === undefined && st.uin === 'newUin' &&
    st.antiToken === 'anti-new-0123456789abcdefghij', st);
  check('capture v1.0.3: 切账号清空旧点亮入口/打卡状态', st.lightEncrypt === undefined && st.lightAccessFrom === undefined &&
    st.bsPageUrl === undefined && st.lastRunDate === undefined && st.lastResult === undefined &&
    st.accessFrom === 'newAF', st);
  check('capture v1.0.3: 切账号通知 CK 获取成功', r.notifications.length === 1 &&
    r.notifications[0].subtitle === 'CK 获取成功', r.notifications);
}
{
  // 老残余清理：抽奖日当天已签到 → 判为今日已打卡（不是抽奖日跳过）
  const rig = makeCheckinRig(BASE_STATE, {}, async () => ({
    body: { result: { signIn: { sevenSignItemList: [{ todayItem: true, isDraw: true, status: 1 }], signInStatus: 3 }, point: 9 } }
  }));
  await checkin(rig.ctx);
  check('checkin v1.1.2: 抽奖日已签到判为今日已打卡', rig.notifications[0].subtitle === '今日已打卡' &&
    rig.storage.getJSON('pdd_qx_state_v1').lastResult === 'signed', rig.notifications[0]);
}
{
  // 老残余清理：start_task 失败 → 刷新 encrypt 后重试一次成功
  const st = { ...BASE_STATE, lightEncrypt: 'OLDENC', bsPageUrl: 'https://m.pinduoduo.net/brand_activity_subsidy.html?home_rec_goods=1' };
  let startCount = 0;
  let getCount = 0;
  const rig = makeCheckinRig(st, LIGHT_ON, async (url, opts) => {
    if (/bybt_point\/index/.test(url)) return { body: SIGNED_INDEX };
    if (/special-sale-coupon\/index/.test(url)) {
      const seenStart = rig.calls.some((c) => /light-up\/start_task/.test(c.url));
      return { body: seenStart ? lightMod(20, 2, 3) : lightMod(20, 1, 3) };
    }
    if (/light-up\/start_task/.test(url)) {
      startCount++;
      if (startCount === 1) return { body: { result: { code: 123, data: { status: -1, toast: '入口失效' } } } };
      return { body: { result: { code: 0, data: { status: 0, taskId: 't2', taskDuration: 0, toast: 'ok' } } } };
    }
    if (/light-up\/end_task/.test(url)) {
      return { body: { result: { code: 0, data: { status: 0, toast: '盘点完成', allSuccess: false } } } };
    }
    throw new Error('unexpected ' + url);
  }, async () => {
    getCount++;
    return { body: 'xx "encrypt_access_from":"NEWENC" yy', headers: { 'set-cookie': 'cookie_from_get=1; Path=/' } };
  });
  await checkin(rig.ctx);
  const starts = rig.calls.filter((c) => /light-up\/start_task/.test(c.url));
  check('checkin v1.1.2: start 失败后刷新 encrypt 重试一次', getCount === 1 && starts.length === 2 &&
    JSON.parse(starts[0].opts.body).encrypt_access_from === 'OLDENC' &&
    JSON.parse(starts[1].opts.body).encrypt_access_from === 'NEWENC', { getCount, starts: starts.map((c) => c.opts.body) });
  const succ = rig.notifications.find((n) => n.subtitle === '消费券点亮成功');
  check('checkin v1.1.2: 重试成功后点亮通知', !!succ && /点亮进度：2\/3/.test(succ.body), rig.notifications);
  check('checkin v1.2.1: GET 活动页响应 Set-Cookie 也被吸收', rig.storage.getJSON('pdd_qx_state_v1').cookies.cookie_from_get === '1',
    rig.storage.getJSON('pdd_qx_state_v1').cookies);
}

{
  // 切账号复审：没有 accesstoken 头、只靠 Cookie 的新 PDDAccessToken 也能补上 token
  const r = await runCapture({ ...BASE_STATE, lastRunDate: '2026-12-20', lastResult: 'signed' }, {
    url: 'https://m.pinduoduo.net/tandy_vase.html?pdduid=555444',
    headers: headersOf({
      cookie: 'pdd_user_id=555444; PDDAccessToken=cookie-new-tok; pdd_user_uin=uin-new'
    })
  });
  check('capture v1.0.4: 切账号 Cookie 新 token 被采纳', r.state.uid === '555444' &&
    r.state.token === 'cookie-new-tok' && r.state.cookies.PDDAccessToken === 'cookie-new-tok' &&
    r.state.uin === 'uin-new', r.state);
  check('capture v1.0.4: 切账号 Cookie token 也通知获取成功', r.notifications.length === 1 &&
    r.notifications[0].subtitle === 'CK 获取成功', r.notifications);
}
{
  // 切账号复审：URL 带别人的 pdduid 但 Cookie  uid 还是自己 → 不误切、不清凭证
  const prev = { ...BASE_STATE, lastRunDate: '2026-12-20', lastResult: 'signed' };
  const r = await runCapture(prev, {
    url: 'https://m.pinduoduo.net/shared.html?pdduid=777777',
    headers: headersOf({
      cookie: 'pdd_user_id=123456; PDDAccessToken=tok-abc; extra=1'
    })
  });
  check('capture v1.0.4: 分享链接 pdduid 不误判切账号', r.state.uid === '123456' &&
    r.state.token === 'tok-abc' && r.state.cookies.foo === 'bar' && r.state.cookies.extra === '1' &&
    r.state.lastResult === 'signed', r.state);
  check('capture v1.0.4: 误切保护时不发通知', r.notifications.length === 0, r.notifications);
}
{
  // 切账号复审：URL pdduid 变化 + 带新 accesstoken（Cookie 无相反 uid）→ 仍然切账号
  const r = await runCapture(BASE_STATE, {
    url: 'https://m.pinduoduo.net/tandy_vase.html?pdduid=777777',
    headers: headersOf({
      cookie: 'foo=bar2',
      accesstoken: 'tok-new'
    })
  });
  check('capture v1.0.4: pdduid 变化 + 新 token 仍能切账号', r.state.uid === '777777' &&
    r.state.token === 'tok-new' && r.state.cookies.foo === 'bar2' && r.state.cookies.old === undefined, r.state);
  check('capture v1.0.4: 新 token 切账号通知获取成功', r.notifications.length === 1 &&
    r.notifications[0].subtitle === 'CK 获取成功', r.notifications);
}
{
  // 复审5：刷新入口参数后剩余预算不足，不再重试 start_task
  const st = { ...BASE_STATE, lightEncrypt: 'OLD', bsPageUrl: 'https://m.pinduoduo.net/brand_activity_subsidy.html?home_rec_goods=1' };
  const realNow = Date.now;
  let fakeNow = realNow();
  Date.now = () => fakeNow;
  try {
    let startCount = 0;
    let getCount = 0;
    const rig = makeCheckinRig(st, { PDD_LIGHT_DISABLED: 'false', PDD_REQUEST_TIMEOUT: '5', PDD_RUN_TIMEOUT: '22' }, async (url) => {
      if (/bybt_point\/index/.test(url)) return { body: SIGNED_INDEX };
      if (/special-sale-coupon\/index/.test(url)) return { body: lightMod(20, 1, 3) };
      if (/light-up\/start_task/.test(url)) {
        startCount++;
        return { body: { result: { code: 123, data: { status: -1, toast: '入口失效' } } } };
      }
      throw new Error('unexpected ' + url);
    }, async () => {
      getCount++;
      fakeNow += 3500;
      return { body: 'xx "encrypt_access_from":"NEWENC" yy' };
    });
    await checkin(rig.ctx);
    const endCalled = rig.calls.some((c) => /light-up\/end_task/.test(c.url));
    check('checkin v1.1.3: 刷新后预算不足不重试 start', startCount === 1 && getCount === 1 && !endCalled,
      { startCount, getCount, endCalled });
    const fail = rig.notifications.find((n) => n.subtitle === '消费券点亮失败');
    check('checkin v1.1.3: 预算不足重试放弃后通知失败', !!fail && /开始任务未成功（123）/.test(fail.body), rig.notifications);
  } finally {
    Date.now = realNow;
  }
}

{
  // Cookie 保活：响应 Set-Cookie 合并回 state（PDDAccessToken 同步 token）
  const r = await runResponseCapture(BASE_STATE, {
    url: 'https://m.pinduoduo.net/tandy_vase.html?pdduid=123456',
    headers: headersOf({ accesstoken: 'tok-abc' })
  }, headersOf({
    'set-cookie': [
      'PDDAccessToken=tok-refreshed; Path=/; Max-Age=259200; HttpOnly',
      'new_cookie=hello; Path=/'
    ]
  }));
  check('capture v1.1.0: 响应 Set-Cookie 刷新 token', r.state.token === 'tok-refreshed' &&
    r.state.cookies.PDDAccessToken === 'tok-refreshed', r.state);
  check('capture v1.1.0: 响应 Set-Cookie 合并其它 Cookie', r.state.cookies.new_cookie === 'hello' &&
    r.state.cookies.foo === 'bar', r.state.cookies);
  check('capture v1.1.0: 响应刷新不弹通知', r.notifications.length === 0, r.notifications);
}
{
  // Cookie 保活：Max-Age=0 删除对应 Cookie；api 域名只认 PDDAccessToken
  const r = await runResponseCapture(BASE_STATE, {
    url: 'https://m.pinduoduo.net/x?pdduid=123456'
  }, headersOf({ 'set-cookie': 'foo=; Path=/; Max-Age=0' }));
  check('capture v1.1.0: 过期 Set-Cookie 删除旧 Cookie', !('foo' in r.state.cookies) &&
    r.state.cookies.PDDAccessToken === 'tok-abc', r.state.cookies);
  const r2 = await runResponseCapture({ cookies: {} }, {
    url: 'https://api.pinduoduo.com/api/x'
  }, headersOf({ 'set-cookie': ['api_x=1; Path=/', 'PDDAccessToken=tok-api; Path=/'] }));
  check('capture v1.1.0: api 响应只认 PDDAccessToken', r2.state.cookies.api_x === undefined &&
    r2.state.token === 'tok-api' && r2.state.cookies.PDDAccessToken === 'tok-api', r2.state);
}
{
  // Cookie 保活：打卡接口响应刷新 token 后，同一轮后续请求用新 token
  const rig = makeCheckinRig(BASE_STATE, {}, async (url, opts, idx) => {
    if (/bybt_point\/index/.test(url) && idx === 0) {
      return {
        body: { result: { signIn: { sevenSignItemList: [{ todayItem: true, status: 0 }] }, point: 10 } },
        headers: { 'set-cookie': ['PDDAccessToken=tok-resp-refreshed; Path=/; Max-Age=259200', 'foo=; Path=/; Max-Age=0'] }
      };
    }
    if (/manual_sign/.test(url)) return { body: { result: { toast: '打卡成功' } } };
    return { body: { result: { signIn: { sevenSignItemList: [{ todayItem: true, status: 1 }] }, point: 11 } } };
  });
  await checkin(rig.ctx);
  const signCookie = rig.calls[1].opts.headers.Cookie;
  const st = rig.storage.getJSON('pdd_qx_state_v1');
  check('checkin v1.2.0: 响应 Set-Cookie 刷新后同轮用新 token', /PDDAccessToken=tok-resp-refreshed/.test(signCookie) &&
    st.token === 'tok-resp-refreshed' && st.cookies.PDDAccessToken === 'tok-resp-refreshed', { signCookie, token: st.token });
  check('checkin v1.2.0: 响应过期 Cookie 从 state 删除', !('foo' in st.cookies), st.cookies);
}

{
  // 响应复审：异账号响应 Set-Cookie 不吸收（url pdduid / Cookie uid 任一不同）
  const r = await runResponseCapture(BASE_STATE, {
    url: 'https://m.pinduoduo.net/x?pdduid=999999'
  }, headersOf({ 'set-cookie': 'PDDAccessToken=other-tok; Path=/; Max-Age=259200' }));
  check('capture v1.1.1: 异账号 URL pdduid 响应不吸收', r.state.token === 'tok-abc' &&
    r.state.cookies.PDDAccessToken === 'tok-abc', r.state);
  const r2 = await runResponseCapture(BASE_STATE, {
    url: 'https://m.pinduoduo.net/x',
    headers: headersOf({ cookie: 'pdd_user_id=999999; PDDAccessToken=tok-abc' })
  }, headersOf({ 'set-cookie': 'PDDAccessToken=other-tok; Path=/' }));
  check('capture v1.1.1: 异账号 Cookie uid 响应不吸收', r2.state.token === 'tok-abc' &&
    r2.state.cookies.PDDAccessToken === 'tok-abc', r2.state);
  const r3 = await runResponseCapture(BASE_STATE, {
    url: 'https://m.pinduoduo.net/x',
    headers: headersOf({ cookie: 'pdd_user_id=123456', accesstoken: 'tok-abc' })
  }, headersOf({ 'set-cookie': 'pdd_user_uin=uin-new; Path=/; Max-Age=86400' }));
  check('capture v1.1.1: 同账号 Cookie uid 可吸收并同步 uin', r3.state.uin === 'uin-new' &&
    r3.state.cookies.pdd_user_uin === 'uin-new', r3.state);
}
{
  // 响应复审：空值 / 负 Max-Age / 任意过去 Expires 都按删除；过期 token 只删不设空
  const st = { ...BASE_STATE, cookies: { foo: 'bar', bar: 'x', PDDAccessToken: 'tok-abc' } };
  const r = await runResponseCapture(st, {
    url: 'https://m.pinduoduo.net/x?pdduid=123456',
    headers: headersOf({ accesstoken: 'tok-abc' })
  }, headersOf({
    'set-cookie': [
      'PDDAccessToken=; Expires=Wed, 21 Oct 2015 07:28:00 GMT',
      'foo=; Max-Age=-1',
      'bar=; Path=/',
      'keep=ok; Expires=Wed, 21 Oct 2099 07:28:00 GMT'
    ]
  }));
  check('capture v1.1.1: 空值/负 Max-Age/过去 Expires 都删除 Cookie',
    !('foo' in r.state.cookies) && !('bar' in r.state.cookies) && r.state.cookies.keep === 'ok', r.state.cookies);
  check('capture v1.1.1: 过期删除 PDDAccessToken 不会设成空串', !('token' in r.state) &&
    !('PDDAccessToken' in r.state.cookies), r.state);
}
{
  // 响应复审：运行期间切了账号，旧账号响应的 Set-Cookie 不污染新 state
  let rig;
  rig = makeCheckinRig(BASE_STATE, {}, async (url, opts, idx) => {
    if (idx === 0) {
      const cur = rig.storage.getJSON('pdd_qx_state_v1');
      cur.uid = '999999';
      rig.storage.setJSON('pdd_qx_state_v1', cur);
      return {
        body: SIGNED_INDEX,
        headers: { 'set-cookie': 'PDDAccessToken=tok-old-account; Path=/' }
      };
    }
    throw new Error('unexpected ' + url);
  });
  await checkin(rig.ctx);
  const st = rig.storage.getJSON('pdd_qx_state_v1');
  check('checkin v1.2.1: 运行期间切账号后不吸收旧账号响应', st.uid === '999999' &&
    st.token === 'tok-abc' && st.cookies.PDDAccessToken === 'tok-abc', st);
}
{
  // 响应复审：打卡接口响应过期删除 token/foo（空值/过去日期）→ 删除而不是设空
  const rig = makeCheckinRig(BASE_STATE, {}, async () => ({
    body: SIGNED_INDEX,
    headers: { 'set-cookie': ['PDDAccessToken=; Expires=Wed, 21 Oct 2015 07:28:00 GMT', 'foo=; Max-Age=-3'] }
  }));
  await checkin(rig.ctx);
  const st = rig.storage.getJSON('pdd_qx_state_v1');
  check('checkin v1.2.1: 过期 token 从 state 删除且不为空串', !('token' in st) &&
    !('PDDAccessToken' in st.cookies) && !('foo' in st.cookies), st);
}

{
  // 通知/落地页 Cookie：只有 Cookie 没有 accesstoken 头，不能覆盖登录凭证
  const r = await runResponseCapture(BASE_STATE, {
    url: 'https://m.pinduoduo.net/notification/landing?pdduid=123456',
    headers: headersOf({ cookie: 'pdd_user_id=123456; PDDAccessToken=tok-abc' })
  }, headersOf({ 'set-cookie': ['PDDAccessToken=notification-token; Path=/', 'notice_cookie=1; Path=/'] }));
  check('capture v1.1.2: 通知页无 accesstoken 不覆盖 token', r.state.token === 'tok-abc' &&
    r.state.cookies.PDDAccessToken === 'tok-abc', r.state);
  check('capture v1.1.3: 通知页 Cookie 整份不吸收', r.state.cookies.notice_cookie === undefined, r.state.cookies);
}
{
  // 带当前 accesstoken 的接口响应仍能刷新 token（保活主路径）
  const r = await runResponseCapture(BASE_STATE, {
    url: 'https://m.pinduoduo.net/proxy/api/api/brand-burberry/bybt_point/index?pdduid=123456',
    headers: headersOf({ accesstoken: 'tok-abc' })
  }, headersOf({ 'set-cookie': 'PDDAccessToken=tok-from-api; Path=/; Max-Age=259200' }));
  check('capture v1.1.2: 带 accesstoken 的接口响应仍能刷新 token', r.state.token === 'tok-from-api' &&
    r.state.cookies.PDDAccessToken === 'tok-from-api', r.state);
}

{
  // 消息/通知接口（如 api.pinduoduo.com/api/rainbow/message/sync）不参与抓包
  const r = await runCapture(BASE_STATE, {
    url: 'https://api.pinduoduo.com/api/rainbow/message/sync',
    headers: headersOf({
      cookie: 'pdd_user_id=123456; PDDAccessToken=notice-token',
      accesstoken: 'notice-token',
      'anti-token': 'anti-notice-0123456789abcdef'
    })
  });
  check('capture v1.1.3: 消息接口请求不写 state', r.state.token === 'tok-abc' &&
    r.state.cookies.PDDAccessToken === 'tok-abc' && r.state.antiToken === BASE_STATE.antiToken, r.state);
  check('capture v1.1.3: 消息接口请求不通知', r.notifications.length === 0, r.notifications);
}
{
  const r = await runResponseCapture(BASE_STATE, {
    url: 'https://api.pinduoduo.com/api/rainbow/message/sync',
    headers: headersOf({ accesstoken: 'tok-abc' })
  }, headersOf({ 'set-cookie': ['PDDAccessToken=notice-token; Path=/', 'notice_cookie=1; Path=/'] }));
  check('capture v1.1.3: 消息接口响应 Set-Cookie 不吸收', r.state.token === 'tok-abc' &&
    r.state.cookies.PDDAccessToken === 'tok-abc' && r.state.cookies.notice_cookie === undefined, r.state);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
