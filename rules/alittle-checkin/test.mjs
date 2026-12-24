// 行为测试：模拟 Egern ctx（storage / http / notify / request），离线跑两个脚本。
// 运行：拷 test.mjs + alittle-checkin.js→alittle-checkin.mjs + alittle-checkin-capture.js→alittle-checkin-capture.mjs 到同一目录后 node test.mjs
import { createHash } from 'node:crypto';
import capture from './alittle-checkin-capture.mjs';
import checkin from './alittle-checkin.mjs';

let pass = 0;
let fail = 0;
const check = (name, cond, extra) => {
  if (cond) {
    pass++;
    console.log('✓', name);
  } else {
    fail++;
    console.log('✗', name, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400));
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
  if (initial) {
    Object.keys(initial).forEach((k) => m.set(k, JSON.stringify(initial[k])));
  }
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
  const request = {
    method: req.method || 'GET',
    url: req.url,
    headers: req.headers || headersOf({}),
    body: req.body === undefined ? null : req.body
  };
  const ret = await capture({
    env: m.ctx.env,
    storage: m.storage,
    notify: m.ctx.notify,
    request
  });
  return {
    ret,
    auth: m.storage.getJSON('alittle_qx_auth_v1') || {},
    state: m.storage.getJSON('alittle_qx_state_v1') || {},
    notifications: m.notifications
  };
}

function makeRig(initialState, env, responder) {
  const calls = [];
  const notifications = [];
  const storage = memStorage(initialState);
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
    env: env || {},
    storage,
    notify(o) { notifications.push(o); },
    http: {
      get: async (url, opts) => {
        const idx = calls.length;
        calls.push({ url, opts, params: new URL(url).searchParams });
        const r = await responder(new URL(url).searchParams, opts, idx);
        if (r && r.__throw) throw new Error(r.__throw);
        return mkResp(r);
      },
      post: async (url) => { throw new Error('不应使用 POST: ' + url); }
    }
  };
  return { ctx, calls, notifications, storage };
}

async function runMain(initialState, env, responder) {
  const rig = makeRig(initialState, env, responder);
  await checkin(rig.ctx);
  return {
    calls: rig.calls,
    notifications: rig.notifications,
    auth: rig.storage.getJSON('alittle_qx_auth_v1') || {},
    state: rig.storage.getJSON('alittle_qx_state_v1') || {}
  };
}

const UA_WX = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2_1 like Mac OS X) Mobile/15E148 MicroMessenger/8.0.81(0x18005131) NetType/WIFI Language/zh_CN';
const REF_WX = 'https://servicewechat.com/wxe87f500c8cef4c8a/342/page-frame.html';
const APP_KEY = '4645f747025858aa92bdf966eb3d3abc';

function ok(data) { return { status: 200, body: { errCode: 10000, data } }; }

// 基础 responder：可覆盖某些 method 的返回值
function baseResponder(overrides, state) {
  const s = state || {};
  return (params) => {
    const method = params.get('method');
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, method)) {
      const v = overrides[method];
      return typeof v === 'function' ? v(params) : v;
    }
    if (method === 'crm.member.wechat.user.login') {
      return ok({ token: 'tok-login-1234567890', member_id: 'm-001', account: '13800001111', is_member: 1 });
    }
    if (method === 'crm.member.detail') {
      return ok({
        bonus: s.bonus === undefined ? 100 : s.bonus,
        mobile: '13800001111',
        is_perfect: 1,
        nickname: '小茶',
        gender: '2',
        birthday: '1990-01-01'
      });
    }
    if (method === 'crm.activity.sign.in.config') {
      return ok({
        sign_d: 5,
        week_count: 0,
        task: { sign_3: 1, sign_7: 0, sign_10: 0, sign_month: 0, complete_data: 1 },
        list: [{ day: '20991231', is_sgin: 0 }]
      });
    }
    if (method === 'crm.activity.sign.in.sign') return ok({ type: 1, bonus: 5 });
    if (method === 'crm.activity.sign.in.list') return ok({ list: [] });
    if (method === 'crm.member.perfect') return ok({ is_bonus: 0 });
    if (method === 'crm.activity.msg.check50') return ok({ is_sign: '1', integral: 50 });
    if (method === 'crm.activity.msg.get50') return ok({ integral: 50 });
    if (method === 'crm.activity.get.in.all') return ok({ bonus_prize_info: { id: '106', name: '积分抽奖' } });
    if (method === 'crm.activity.share.integral') return ok({});
    return { status: 200, body: { errCode: 99999, errMsg: 'unknown method ' + method } };
  };
}

const GOOD_AUTH = { token: 'tok-old-1234567890', openid: 'open-1', unionid: 'union-1', mobile: '13800001111' };

// ════════════════ 捕获脚本 ════════════════
{
  const r = await runCapture({}, {
    url: 'https://crmapi.alittle-group.cn/open?method=crm.member.detail&token=tok-capture-1234567890&openid=open-1&unionid=union-1',
    headers: headersOf({ 'User-Agent': UA_WX, Referer: REF_WX })
  });
  check('capture: 原样放行返回 undefined', r.ret === undefined, r.ret);
  check('capture: query token 写入', r.auth.token === 'tok-capture-1234567890', r.auth.token);
  check('capture: openid/unionid 写入', r.auth.openid === 'open-1' && r.auth.unionid === 'union-1', r.auth);
  check('capture: 小程序 UA 与 Referer 写入', r.auth.ua === UA_WX && r.auth.referer === REF_WX, r.auth);
  check('capture: token 获取发通知', r.notifications.length === 1 && r.notifications[0].subtitle === 'CK 已获取', r.notifications);
  check('capture: 通知内容不泄露 token', !JSON.stringify(r.notifications).includes('tok-capture'), r.notifications);
  check('capture: 节流时间戳写入 state', typeof r.state.lastCapNotify === 'number', r.state);
}

{
  const body = { token: 'tok-body-1234567890', openid: 'open-2', unionid: 'union-2' };
  const r = await runCapture({}, {
    method: 'POST',
    url: 'https://crmapi.alittle-group.cn/open?method=crm.member.detail',
    headers: headersOf({ 'User-Agent': 'SomeOtherUA', Referer: 'https://example.com/page' }),
    body: { text: async () => JSON.stringify(body) }
  });
  check('capture: POST body 里的 token 写入', r.auth.token === 'tok-body-1234567890', r.auth);
  check('capture: POST body 里的 openid/unionid 写入', r.auth.openid === 'open-2' && r.auth.unionid === 'union-2', r.auth);
  check('capture: 非小程序 UA/Referer 不收', r.auth.ua === undefined && r.auth.referer === undefined, r.auth);
}

{
  const r = await runCapture({ alittle_qx_auth_v1: { token: 'tok-keep-1234567890' } }, {
    url: 'https://crmapi.alittle-group.cn/open?token=short&openid=open-9',
    headers: headersOf({ 'User-Agent': 'MicroMessenger/8.0', Referer: 'https://servicewechat.com/wxe87f500c8cef4c8a/1/page-frame.html' })
  });
  check('capture: token 长度 < 16 不收（保留旧 token）', r.auth.token === 'tok-keep-1234567890', r.auth.token);
  check('capture: openid 仍然更新', r.auth.openid === 'open-9', r.auth.openid);
  check('capture: 仅 MicroMessenger 的 UA 也收', r.auth.ua === 'MicroMessenger/8.0', r.auth.ua);
  check('capture: token 未变化不通知', r.notifications.length === 0, r.notifications);
}

{
  const recent = { lastCapNotify: Date.now() - 1000 };
  const r = await runCapture({ alittle_qx_state_v1: recent }, {
    url: 'https://crmapi.alittle-group.cn/open?token=tok-throttle-1234567890',
    headers: headersOf({})
  }, { AL_NOTIFY_CAPTURE: 'false' });
  check('capture: NOTIFY_CAPTURE=false 不通知', r.notifications.length === 0, r.notifications);
  check('capture: 关闭通知仍保存 token', r.auth.token === 'tok-throttle-1234567890', r.auth.token);
}

{
  const r = await runCapture({}, {
    url: 'https://crmapi.alittle-group.cn/open?token=tok-notify-1234567890',
    headers: headersOf({})
  }, { AL_NOTIFY_CAPTURE: 'true' });
  check('capture: NOTIFY_CAPTURE=true 通知', r.notifications.length === 1, r.notifications);
  const r2 = await runCapture({ alittle_qx_auth_v1: { token: 'tok-notify-1234567890' } }, {
    url: 'https://crmapi.alittle-group.cn/open?token=tok-notify-1234567890',
    headers: headersOf({})
  }, {});
  check('capture: 同一 token 第二次不重复通知', r2.notifications.length === 0, r2.notifications);
}

// ════════════════ 定时脚本 ════════════════
{
  const r = await runMain({}, {}, baseResponder());
  check('main: 无 CK 通知且不发请求', r.calls.length === 0 && r.notifications.length === 1 &&
    r.notifications[0].subtitle === '未获取到 CK', r.notifications);
}

{
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, {}, baseResponder());
  const login = r.calls[0];
  check('main: 第一条请求是 openid+unionid 刷新 token',
    login && login.params.get('method') === 'crm.member.wechat.user.login' &&
    login.params.get('openid') === 'open-1' && login.params.get('unionid') === 'union-1', login && login.url);
  // 校验 MD5 签名移植正确
  const p = {};
  login.params.forEach((v, k) => { p[k] = v; });
  const sign = p.sign;
  delete p.sign;
  const raw = Object.keys(p).sort().map((k) => k + '=' + p[k]).join('&') + '&key=' + APP_KEY;
  const expect = createHash('md5').update(raw, 'utf8').digest('hex');
  check('main: sign = sorted params + &key= 的 md5', sign === expect, { sign, expect, raw });
  check('main: 请求是 GET + credentials omit + headers', login.opts.credentials === 'omit' &&
    login.opts.headers['Referer'] === 'https://servicewechat.com/wxe87f500c8cef4c8a/342/page-frame.html' &&
    /MicroMessenger/.test(login.opts.headers['User-Agent']), login.opts);
  check('main: 默认请求超时 12s', login.opts.timeout === 12000, login.opts.timeout);
  check('main: 未配置 policy 不传 policy', !('policy' in login.opts), login.opts);
  check('main: 刷新到的新 token 写回 storage', r.auth.token === 'tok-login-1234567890', r.auth.token);
  check('main: 会员资料 mobile 写回 storage', r.auth.mobile === '13800001111', r.auth.mobile);
  const titles = r.notifications.map((n) => n.title);
  check('main: 最终通知标题带手机号掩码', titles.some((t) => t === '一点点奶茶签到 · 138****1111'), titles);
  const last = r.notifications[r.notifications.length - 1];
  check('main: 通知 body 含连签奖励行', /连签奖励：已达成 1\/4 档/.test(last.body), last.body);
  check('main: 通知 body 含当前积分行', /当前积分：100/.test(last.body), last.body);
  check('main: lastRun / lastLines 写入 state', typeof r.state.lastRun === 'number' && Array.isArray(r.state.lastLines), r.state);
  check('main: 已完善资料不提交 perfect', !r.calls.some((c) => c.params.get('method') === 'crm.member.perfect'),
    r.calls.map((c) => c.params.get('method')));
}

{
  // 未签到 → 签到成功 → config 复查
  let cfgCount = 0;
  const responder = baseResponder({
    'crm.activity.sign.in.config': () => {
      cfgCount++;
      if (cfgCount === 1) {
        return ok({
          sign_d: 2, week_count: 0,
          task: { sign_3: 0, sign_7: 0, sign_10: 0, sign_month: 0, complete_data: 1 },
          list: [{ day: '20261224', is_sgin: 0 }]
        });
      }
      const day = new Date();
      const ymd = '' + day.getFullYear() + String(day.getMonth() + 1).padStart(2, '0') + String(day.getDate()).padStart(2, '0');
      return ok({
        sign_d: 3, week_count: 0,
        task: { sign_3: 1, sign_7: 0, sign_10: 0, sign_month: 0, complete_data: 1 },
        list: [{ day: ymd, is_sgin: 1 }]
      });
    }
  });
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, { AL_SHARE_TASK: 'false' }, responder);
  const signCalls = r.calls.filter((c) => c.params.get('method') === 'crm.activity.sign.in.sign');
  check('main: 未签到会发签到请求', signCalls.length === 1, signCalls.length);
  const last = r.notifications[r.notifications.length - 1];
  check('main: 签到成功文案', /签到：签到成功 \+5积分/.test(last.body), last.body);
  check('main: 连签 3 天发放', /连签奖励：已随签到发放 连签3天/.test(last.body), last.body);
  check('main: 通知 subtitle 去掉「签到：」前缀', last.subtitle === '签到成功 +5积分', last.subtitle);
}

{
  // 已签到 → 不重复签到
  let called = 0;
  const responder = baseResponder({
    'crm.activity.sign.in.config': () => {
      const d = new Date();
      const ymd = '' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
      return ok({
        sign_d: 6, week_count: 0,
        task: { sign_3: 1, sign_7: 0, sign_10: 0, sign_month: 0, complete_data: 1 },
        list: [{ day: ymd, is_sgin: 1 }]
      });
    },
    'crm.activity.sign.in.sign': () => { called++; return ok({}); }
  });
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, { AL_SHARE_TASK: 'false' }, responder);
  const last = r.notifications[r.notifications.length - 1];
  check('main: 今日已签到不再发签到请求', called === 0, called);
  check('main: 已签到文案', /签到：今日已签到（连续 6 天）/.test(last.body), last.body);
}

{
  // 自动补签：week_count 1，月历有漏签
  const signDays = [];
  const cfgCall = { n: 0 };
  const responder = baseResponder({
    'crm.activity.sign.in.config': () => {
      cfgCall.n++;
      return ok({
        sign_d: 3, week_count: 1,
        task: { sign_3: 1, sign_7: 0, sign_10: 0, sign_month: 0, complete_data: 1 },
        list: [{ day: '20991231', is_sgin: 0 }]
      });
    },
    'crm.activity.sign.in.list': () => {
      const d = new Date();
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const earlier = new Date(y, d.getMonth(), d.getDate() - 2);
      const day = earlier.getFullYear() + '-' + String(earlier.getMonth() + 1).padStart(2, '0') + '-' + String(earlier.getDate()).padStart(2, '0');
      return ok({ list: [{ day: day, day2: day, is_sgin: 0 }, { day: y + '-' + m + '-01', is_sgin: 1 }] });
    },
    'crm.activity.sign.in.sign': (params) => {
      if (params.get('day')) signDays.push(params.get('day'));
      return ok({ type: 1, bonus: 5 });
    }
  });
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, { AL_SHARE_TASK: 'false' }, responder);
  const last = r.notifications[r.notifications.length - 1];
  check('main: 自动补签发了带 day 的签到请求', signDays.length === 1 && /^\d{8}$/.test(signDays[0]), signDays);
  check('main: 补签结果文案', /补签：成功补 1 天/.test(last.body), last.body);
}

{
  // 关闭自动补签
  const responder = baseResponder({
    'crm.activity.sign.in.config': () => ok({
      sign_d: 3, week_count: 2,
      task: { sign_3: 1, sign_7: 0, sign_10: 0, sign_month: 0, complete_data: 1 },
      list: [{ day: '20991231', is_sgin: 0 }]
    })
  });
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, { AL_AUTO_RESIGN: 'false', AL_SHARE_TASK: 'false' }, responder);
  const last = r.notifications[r.notifications.length - 1];
  check('main: AUTO_RESIGN=false 不查月历', !r.calls.some((c) => c.params.get('method') === 'crm.activity.sign.in.list'),
    r.calls.map((c) => c.params.get('method')));
  check('main: AUTO_RESIGN=false 通知里没有补签行', !/补签：/.test(last.body), last.body);
}

{
  // 资料：默认参数用账号已有昵称/性别/生日，不覆盖
  let perfectParams = null;
  let detailN = 0;
  const responder = (params) => {
    const method = params.get('method');
    if (method === 'crm.member.wechat.user.login') return ok({ token: 'tok-login-1234567890', member_id: 'm-001', is_member: 1 });
    if (method === 'crm.member.detail') {
      detailN++;
      if (detailN <= 2) {
        return ok({ bonus: 100, is_perfect: 0, nickname: '小茶', gender: '2', birthday: '1990-01-01', province: '浙江省', city: '杭州市', area: '西湖区' });
      }
      return ok({ bonus: 200, is_perfect: 1 });
    }
    if (method === 'crm.member.perfect') {
      perfectParams = params;
      return ok({ is_bonus: 1 });
    }
    if (method === 'crm.activity.sign.in.config') {
      return ok({ sign_d: 5, week_count: 0, task: { sign_3: 1, sign_7: 1, sign_10: 0, sign_month: 0, complete_data: 0 }, list: [{ day: '20991231', is_sgin: 0 }] });
    }
    if (method === 'crm.activity.msg.check50') return ok({ is_sign: '1' });
    if (method === 'crm.activity.get.in.all') return ok({ bonus_prize_info: {} });
    if (method === 'crm.activity.share.integral') return ok({});
    return ok({});
  };
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, { AL_SHARE_TASK: 'false' }, responder);
  check('main: 资料未完善会提交 perfect', !!perfectParams, perfectParams && perfectParams.toString());
  check('main: 默认参数不覆盖账号已有资料',
    perfectParams && perfectParams.get('gender') === '2' && perfectParams.get('birthday') === '1990-01-01' &&
    perfectParams.get('nickname') === '小茶' && perfectParams.get('province') === '浙江省', perfectParams && Object.fromEntries(perfectParams));
  check('main: thirdparty_id 用 unionid', perfectParams && perfectParams.get('thirdparty_type') === 'unionid' &&
    perfectParams.get('thirdparty_id') === 'union-1', perfectParams && perfectParams.get('thirdparty_id'));
  const last = r.notifications[r.notifications.length - 1];
  check('main: 资料完善领 +100 积分文案', /资料100积分：已自动完善资料并领取 \+100积分/.test(last.body), last.body);
}

{
  // 资料：用户显式改参数 → 覆盖账号资料
  let perfectParams = null;
  const responder = (params) => {
    const method = params.get('method');
    if (method === 'crm.member.wechat.user.login') return ok({ token: 'tok-login-1234567890', member_id: 'm-001', is_member: 1 });
    if (method === 'crm.member.detail') return ok({ bonus: 100, is_perfect: 0, nickname: '小茶', gender: '2', birthday: '1990-01-01' });
    if (method === 'crm.member.perfect') { perfectParams = params; return ok({ is_bonus: 1 }); }
    if (method === 'crm.activity.sign.in.config') {
      return ok({ sign_d: 5, week_count: 0, task: { complete_data: 0 }, list: [{ day: '20991231', is_sgin: 0 }] });
    }
    return ok({});
  };
  await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, {
    AL_SHARE_TASK: 'false',
    AL_NICKNAME: '阿茶',
    AL_GENDER: '1',
    AL_BIRTHDAY: '1999-09-09'
  }, responder);
  check('main: 显式参数覆盖昵称/性别/生日',
    perfectParams && perfectParams.get('nickname') === '阿茶' && perfectParams.get('gender') === '1' &&
    perfectParams.get('birthday') === '1999-09-09', perfectParams && Object.fromEntries(perfectParams));
}

{
  // 资料开关关闭
  const responder = baseResponder({
    'crm.activity.sign.in.config': () => ok({
      sign_d: 5, week_count: 0,
      task: { sign_3: 1, sign_7: 1, sign_10: 1, sign_month: 1, complete_data: 1 },
      list: [{ day: '20991231', is_sgin: 0 }]
    })
  });
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, { AL_AUTO_PROFILE: 'false', AL_SHARE_TASK: 'false' }, responder);
  const last = r.notifications[r.notifications.length - 1];
  check('main: AUTO_PROFILE=false 不提交 perfect', !r.calls.some((c) => c.params.get('method') === 'crm.member.perfect'),
    r.calls.map((c) => c.params.get('method')));
  check('main: AUTO_PROFILE=false 文案', /资料任务：开关已关闭/.test(last.body), last.body);
}

{
  // 订阅保持奖励：is_sign=2 → 领取 get50
  const responder = baseResponder({
    'crm.activity.msg.check50': ok({ is_sign: '2', integral: 50 }),
    'crm.activity.msg.get50': ok({ integral: 50 }),
    'crm.activity.sign.in.config': () => ok({
      sign_d: 5, week_count: 0,
      task: { sign_3: 1, sign_7: 1, sign_10: 1, sign_month: 1, complete_data: 1 },
      list: [{ day: '20991231', is_sgin: 0 }]
    })
  });
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, { AL_SHARE_TASK: 'false' }, responder);
  const last = r.notifications[r.notifications.length - 1];
  check('main: 订阅保持发 get50', r.calls.some((c) => c.params.get('method') === 'crm.activity.msg.get50'),
    r.calls.map((c) => c.params.get('method')));
  check('main: 订阅保持领取文案', /订阅保持奖励：领取成功 \+50积分/.test(last.body), last.body);
}

{
  // 分享积分：每轮 +25，上限 100 → 4 次封顶
  let bonus = 100;
  let shareCalls = 0;
  const responder = (params) => {
    const method = params.get('method');
    if (method === 'crm.member.wechat.user.login') return ok({ token: 'tok-login-1234567890', member_id: 'm-001', is_member: 1 });
    if (method === 'crm.member.detail') return ok({ bonus: bonus, is_perfect: 1 });
    if (method === 'crm.activity.sign.in.config') {
      return ok({ sign_d: 5, week_count: 0, task: { sign_3: 1, sign_7: 1, sign_10: 1, sign_month: 1, complete_data: 1 }, list: [{ day: '20991231', is_sgin: 0 }] });
    }
    if (method === 'crm.activity.msg.check50') return ok({ is_sign: '1' });
    if (method === 'crm.activity.get.in.all') return ok({ bonus_prize_info: { id: '106', name: '积分抽奖' } });
    if (method === 'crm.activity.share.integral') { shareCalls++; bonus += 25; return ok({}); }
    return ok({});
  };
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, {}, responder);
  const last = r.notifications[r.notifications.length - 1];
  check('main: 分享积分调用 4 次后到上限', shareCalls === 4, shareCalls);
  check('main: 分享积分文案', /分享积分：完成 4 次，\+100积分（本周 100 积分上限已达）/.test(last.body), last.body);
  check('main: shareWeek 记录写入 state', r.state.shareWeek && r.state.shareWeek.earned === 100 && r.state.shareWeek.capped === true, r.state.shareWeek);
  check('main: sn 带 memberId 前缀', r.calls.filter((c) => c.params.get('method') === 'crm.activity.share.integral')
    .every((c) => /^pointlottery_m-001_/.test(c.params.get('sn'))), 'sn');
}

{
  // 分享积分本周已封顶（shareWeek 存在且 capped）
  const responder = baseResponder({
    'crm.activity.sign.in.config': () => ok({
      sign_d: 5, week_count: 0,
      task: { sign_3: 1, sign_7: 1, sign_10: 1, sign_month: 1, complete_data: 1 },
      list: [{ day: '20991231', is_sgin: 0 }]
    })
  });
  const d = new Date();
  const wk = (function () {
    const date = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const dayNum = (date.getDay() + 6) % 7;
    date.setDate(date.getDate() - dayNum + 3);
    const firstThursday = new Date(date.getFullYear(), 0, 4);
    const diff = date - firstThursday;
    const week = 1 + Math.round(diff / (7 * 24 * 3600 * 1000));
    return date.getFullYear() + '-W' + (week < 10 ? '0' + week : week);
  })();
  const r = await runMain({
    alittle_qx_auth_v1: GOOD_AUTH,
    alittle_qx_state_v1: { shareWeek: { key: wk, earned: 100, capped: true } }
  }, {}, responder);
  const last = r.notifications[r.notifications.length - 1];
  check('main: 本周已领满不再调 get.in.all', !r.calls.some((c) => c.params.get('method') === 'crm.activity.get.in.all'),
    r.calls.map((c) => c.params.get('method')));
  check('main: 本周已领满文案', /分享积分：本周奖励已领满（上限 100 积分）/.test(last.body), last.body);
}

{
  // token 无效 10004 → 刷新后重试
  let loginN = 0;
  let detailN = 0;
  const responder = (params) => {
    const method = params.get('method');
    if (method === 'crm.member.wechat.user.login') {
      loginN++;
      return ok({ token: 'tok-login-' + loginN + '-1234567890', member_id: 'm-001', is_member: 1 });
    }
    if (method === 'crm.member.detail') {
      detailN++;
      if (params.get('token') === 'tok-login-1-1234567890') {
        return { status: 200, body: { errCode: 10004, errMsg: '无效的token' } };
      }
      return ok({ bonus: 100, is_perfect: 1 });
    }
    if (method === 'crm.activity.sign.in.config') {
      return ok({ sign_d: 5, week_count: 0, task: { sign_3: 1, sign_7: 1, sign_10: 1, sign_month: 1, complete_data: 1 }, list: [{ day: '20991231', is_sgin: 0 }] });
    }
    if (method === 'crm.activity.msg.check50') return ok({ is_sign: '1' });
    return ok({});
  };
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, { AL_SHARE_TASK: 'false' }, responder);
  check('main: token 无效自动刷新重试（login 2 次）', loginN === 2, loginN);
  check('main: 重试后的新 token 写回', r.auth.token === 'tok-login-2-1234567890', r.auth.token);
  const last = r.notifications[r.notifications.length - 1];
  check('main: token 重试后流程继续（有当前积分）', /当前积分：100/.test(last.body), last.body);
}

{
  // 非会员 is_member=2 → 提示入会并停止
  const responder = (params) => {
    const method = params.get('method');
    if (method === 'crm.member.wechat.user.login') return ok({ token: 'tok-login-1234567890', is_member: 2 });
    return ok({ bonus: 0, is_perfect: 1 });
  };
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, {}, responder);
  check('main: 非会员通知并停止', r.notifications.length === 1 && r.notifications[0].subtitle === '非正式会员', r.notifications);
  check('main: 非会员不发签到状态请求', !r.calls.some((c) => c.params.get('method') === 'crm.activity.sign.in.config'),
    r.calls.map((c) => c.params.get('method')));
}

{
  // 只有 token 没有 openid/unionid → 不刷新，直接用 token
  const responder = (params) => {
    const method = params.get('method');
    if (method === 'crm.member.detail') return ok({ bonus: 50, is_perfect: 1 });
    if (method === 'crm.activity.sign.in.config') {
      return ok({ sign_d: 5, week_count: 0, task: { sign_3: 1, sign_7: 1, sign_10: 1, sign_month: 1 }, list: [{ day: '20991231', is_sgin: 0 }] });
    }
    if (method === 'crm.activity.msg.check50') return ok({ is_sign: '1' });
    return ok({});
  };
  const r = await runMain({ alittle_qx_auth_v1: { token: 'tok-only-1234567890' } }, { AL_SHARE_TASK: 'false' }, responder);
  check('main: 无 openid/unionid 不调 login', !r.calls.some((c) => c.params.get('method') === 'crm.member.wechat.user.login'),
    r.calls.map((c) => c.params.get('method')));
  check('main: 直接用已存 token 查资料', r.calls[0].params.get('token') === 'tok-only-1234567890', r.calls[0].params.get('token'));
}

{
  // CK 失效：login 失败且无可用 token
  const responder = (params) => {
    if (params.get('method') === 'crm.member.wechat.user.login') {
      return { status: 200, body: { errCode: 50000, errMsg: '登录失败' } };
    }
    return ok({});
  };
  const r = await runMain({ alittle_qx_auth_v1: { openid: 'open-1', unionid: 'union-1' } }, {}, responder);
  check('main: 刷新失败且无 token 提示 CK 失效', r.notifications.some((n) => n.subtitle === 'CK 失效且刷新失败'), r.notifications);
}

{
  // 请求超时（http 抛 timeout）→ 映射为 请求超时，流程不崩
  const responder = (params) => {
    const method = params.get('method');
    if (method === 'crm.member.wechat.user.login') return ok({ token: 'tok-login-1234567890', member_id: 'm-001', is_member: 1 });
    if (method === 'crm.member.detail') return ok({ bonus: 100, is_perfect: 1 });
    if (method === 'crm.activity.sign.in.config') return { __throw: 'The request timed out.' };
    if (method === 'crm.activity.msg.check50') return ok({ is_sign: '1' });
    return ok({});
  };
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, { AL_SHARE_TASK: 'false', AL_AUTO_PROFILE: 'false' }, responder);
  const last = r.notifications[r.notifications.length - 1];
  check('main: 超时映射为「请求超时」', /签到：状态查询失败（请求超时）/.test(last.body), last.body);
}

{
  // 模板参数：policy / request timeout / notify 关闭
  const r = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, {
    AL_SHARE_TASK: 'false',
    AL_REQUEST_TIMEOUT: '5',
    AL_POLICY: 'direct',
    AL_NOTIFY_CHECKIN: 'false'
  }, baseResponder());
  check('main: REQUEST_TIMEOUT=5 → 5000ms 且不超过剩余预算', r.calls[0].opts.timeout <= 5000 && r.calls[0].opts.timeout > 4000, r.calls[0].opts.timeout);
  check('main: POLICY=direct 归一为 DIRECT', r.calls[0].opts.policy === 'DIRECT', r.calls[0].opts.policy);
  check('main: NOTIFY_CHECKIN=false 全程静默', r.notifications.length === 0, r.notifications);

  const r2 = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, {
    AL_SHARE_TASK: 'false',
    AL_REQUEST_TIMEOUT: '999'
  }, baseResponder());
  check('main: REQUEST_TIMEOUT 上限 clamp 120s', r2.calls[0].opts.timeout <= 120000 && r2.calls[0].opts.timeout > 110000, r2.calls[0].opts.timeout);

  const r3 = await runMain({ alittle_qx_auth_v1: GOOD_AUTH }, {
    AL_SHARE_TASK: 'false',
    AL_RUN_TIMEOUT: '3'
  }, baseResponder());
  check('main: RUN_TIMEOUT 下限 clamp 5s（预算 ≥ 3s，请求仍发出）', r3.calls.length > 0, r3.calls.length);
}

{
  // 没配 openid 时 refresh 报错、但已有 token 可继续
  const r = await runMain({ alittle_qx_auth_v1: { token: 'tok-only-1234567890' } }, { AL_SHARE_TASK: 'false' },
    (params) => {
      const method = params.get('method');
      if (method === 'crm.member.detail') return ok({ bonus: 10, is_perfect: 1 });
      if (method === 'crm.activity.sign.in.config') {
        return ok({ sign_d: 1, week_count: 0, task: { sign_3: 0, sign_7: 0, sign_10: 0, sign_month: 0 }, list: [{ day: '20991231', is_sgin: 0 }] });
      }
      if (method === 'crm.activity.msg.check50') return ok({ is_sign: '1' });
      return ok({});
    });
  const last = r.notifications[r.notifications.length - 1];
  check('main: 仅 token 也能跑完并通知当前积分', r.notifications.length >= 1 && /当前积分：10/.test(last.body), last.body);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
