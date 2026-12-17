/*
@Name：PingMe 自动签到（仅签到，不含视频奖励）
@Author：怎么肥事 / 奶思 / yaowuliu
@date 2026-11-13

签到成功保留 24 小时间隔；明确提示今日已签则按设备日期暂停该账号至次日。
其他失败等下次定时触发再试。
v2.1.1：运行前先看 queryBalanceAndBonus 的 isallowcheckin，明确 false 就不发 checkIn（省掉注定失败的请求），
  并按当天暂停该账号（第二天再检查）。
v2.1.2：isallowcheckin 判定兼容 0 / "0" / "false" 写法。
v2.2.0：改用 Egern 官方脚本接口 export default async function(ctx)（旧式全局写法在 Egern 里读不到 ctx.env，
  SIGN_TIMEOUT 一直是默认 300 而不是设置值）；现在超时从 ctx.env 读，存储/请求/通知走 ctx.*，
  对没有 ctx 的旧式引擎保留降级桥接。
v2.3.0：isallowcheckin=false 只在原因是「已签」类文案时才写当天暂停键（避免把"未满 24 小时"误判成今天不用签，
  导致当天晚些满足条件后漏签）；其他不可签原因只跳过本轮，下个整点再查。超时上限 clamp 600 秒；
  同邮箱重复账号在加载时去重（保留更新时间较新的）。
v2.3.1：撤销 isallowcheckin 预判拦截——实测 queryBalanceAndBonus 里 isallowcheckin=false 且
  notallowcheckinreason 为空时仍可正常签到（同 isallowvideobonus 一样不可靠），恢复总是直接发 checkIn；
  字段为 false 时只在通知里记一笔。
v2.3.2：放宽「今日已签」判定——服务端若回「已签到，请明天再来」这类不带今天/今日的文案也要认，
  否则撤销 isallow 预判后会每小时空打 checkIn。
v2.3.3：再收紧——含「昨天/24小时/不足/未满/上次」的文案（如「您已签到过，请24小时后再试」
  「距您上次已签到不足24小时」「昨天已签到」）不算今日已签，不写当天暂停键。
*/
const SCRIPT_VER = 'sign-v2.3.3';
const NAME = 'PingMe签到';
const STORE_KEY = 'pingme_accounts_v1';   // 抓包脚本写入的多账号仓库
const LEGACY_KEY = 'pingme_capture_v3';   // 兼容单账号抓包格式
const LAST_OK_KEY = 'pingme_sign_last_ok_v2'; // 每账号上次「服务端确认成功」的毫秒时间戳
const OLD_RUN_KEY = 'pingme_sign_last_run_v1'; // 旧版：按自然日写的 "Y-M-D" 字符串，只保留不读、不作为成功依据
const SECRET = '0fOiukQq7jXZV2GRi9LGlO';

/* 服务端按 24 小时判定，本地闸门同样按 24 小时（不是自然日） */
const INTERVAL_MS = 24 * 3600 * 1000;

let CTX = null;
let DONE_VALUE = {};

// 旧式引擎（Surge/Loon 等没有 ctx 的宿主）降级：把旧全局对象包成 ctx 的形状
function bridgeLegacyCtx(ctx) {
  if (ctx && ctx.http && ctx.storage) return ctx;
  if (typeof $httpClient === 'undefined' && typeof $persistentStore === 'undefined') return ctx || {};
  return {
    env: (typeof $environment !== 'undefined' && $environment) || {},
    storage: {
      get(k) { try { const v = $persistentStore.read(k); return v == null ? null : v; } catch (e) { return null; } },
      set(k, v) { try { $persistentStore.write(String(v), k); } catch (e) {} }
    },
    http: {
      get(url, opts) {
        return new Promise((resolve, reject) => {
          try {
            const t = (opts && opts.timeout) || 20000;
            $httpClient.get({ url, headers: (opts && opts.headers) || {}, timeout: Math.max(1, Math.round(t / 1000)) }, (err, resp, body) => {
              if (err) return reject(new Error(err.error || String(err)));
              resolve({ status: (resp && (resp.status || resp.statusCode)) || 0, text: () => Promise.resolve(body) });
            });
          } catch (e) { reject(e); }
        });
      }
    },
    notify(o) { try { $notification.post((o && o.title) || '', (o && o.subtitle) || '', (o && o.body) || ''); } catch (e) {} }
  };
}

const $ = {
  getdata(k) { try { const v = CTX.storage.get(k); return v == null ? null : v; } catch (e) { return null; } },
  setdata(v, k) { try { CTX.storage.set(k, v); return true; } catch (e) { return false; } },
  log(...a) { try { console.log(`[${NAME}] ` + a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); } catch (e) {} },
  async get(url, headers) {
    const seconds = Math.floor((STOP_AT - Date.now()) / 1000);
    if (seconds < 2) throw { error: '本轮时间不足' };
    try {
      const resp = await CTX.http.get(url, { headers, timeout: Math.min(20, seconds) * 1000 });
      const status = (resp && (resp.status || resp.statusCode)) || 0;
      const body = (resp && typeof resp.text === 'function')
        ? await resp.text()
        : (resp && typeof resp.json === 'function' ? JSON.stringify(await resp.json()) : '');
      return { status, body };
    } catch (e) {
      throw { error: (e && (e.error || e.message)) || String(e) };
    }
  },
  msg(title, subtitle, body) { try { CTX.notify({ title, subtitle: subtitle || '', body: body || '' }); } catch (e) {} },
  done(v) { DONE_VALUE = v || {}; }
};

/* ---------------- 时间判定：只有「确认成功时刻」才是依据 ---------------- */
function loadOkMap() {
  const raw = $.getdata(LAST_OK_KEY);
  if (raw == null) return {};
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error();
    if (Object.values(obj).some(v => !Number.isFinite(v))) throw Error();
    const out = {};
    Object.keys(obj).forEach(k => { if (typeof obj[k] === 'number' && Number.isFinite(obj[k])) out[k] = obj[k]; });
    return out;
  } catch (e) { throw Error('签到记录损坏，已停止写入'); }
}

function lastOkAt(id) {
  const v = loadOkMap()[id];
  return typeof v === 'number' ? v : null;
}

/* 距上次确认成功不足 24 小时 → 本次不发请求。
   旧键（pingme_sign_last_run_v1，日期字符串）不参与判定：它曾经把「只收到响应」当成功，
   甚至把失败/未满 24h 也记成当天已处理，不能作为成功时间戳，忽略它才能真正按时重试。 */
function dayKey(nowMs) {
  const date = new Date(nowMs);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function todayStoreKey(id) {
  return `pingme_sign_already_v1_${id}`;
}

function alreadyToday(message) {
  if (typeof message !== 'string') return false;
  const s = message.trim();
  if (!s) return false;
  // 原来的「今天/今日已签…」写法
  if (/^(?:您|你)?(?:今天|今日)已(?:经)?(?:签到过|签过到|签到|签过|签)了?(?:[。！!，,\s]|$)/.test(s)) return true;
  // 放宽：任何「已签到 / 已签过」类文案（如「已签到，请明天再来」）；
  // 但带这些词的属于「还没满 24 小时 / 不是今天的」，不能当成当天已签（否则漏签）
  if (/昨天|昨日|24\s*小时|24\s*h|不足|未满|上次/.test(s)) return false;
  return /已(?:经)?签(?:到|过)/.test(s);
}

function needWait(id, nowMs) {
  if ($.getdata(todayStoreKey(id)) === dayKey(nowMs)) return true;
  const t = lastOkAt(id);
  if (t == null) return false;
  return nowMs - t < INTERVAL_MS;
}

/* 保守记录：以「本地收到服务端成功响应」的时刻为准（略晚于服务端受理时刻），
   保证下一次重试一定在服务端 24h 之后，不会被服务端判「未满 24 小时」。 */
function markSuccessAt(id, nowMs) {
  const m = loadOkMap();
  m[id] = nowMs;
  return verifiedWrite(LAST_OK_KEY, JSON.stringify(m));
}

/* ---------------- 签名与请求 ---------------- */
function MD5(string) {
  function RotateLeft(lValue, iShiftBits) { return (lValue << iShiftBits) | (lValue >>> (32 - iShiftBits)); }
  function AddUnsigned(lX, lY) {
    const lX4 = lX & 0x40000000, lY4 = lY & 0x40000000, lX8 = lX & 0x80000000, lY8 = lY & 0x80000000;
    const lResult = (lX & 0x3FFFFFFF) + (lY & 0x3FFFFFFF);
    if (lX4 & lY4) return lResult ^ 0x80000000 ^ lX8 ^ lY8;
    if (lX4 | lY4) return (lResult & 0x40000000) ? (lResult ^ 0xC0000000 ^ lX8 ^ lY8) : (lResult ^ 0x40000000 ^ lX8 ^ lY8);
    return lResult ^ lX8 ^ lY8;
  }
  function F(x, y, z) { return (x & y) | ((~x) & z); }
  function G(x, y, z) { return (x & z) | (y & (~z)); }
  function H(x, y, z) { return x ^ y ^ z; }
  function I(x, y, z) { return y ^ (x | (~z)); }
  function FF(a, b, c, d, x, s, ac) { a = AddUnsigned(a, AddUnsigned(AddUnsigned(F(b, c, d), x), ac)); return AddUnsigned(RotateLeft(a, s), b); }
  function GG(a, b, c, d, x, s, ac) { a = AddUnsigned(a, AddUnsigned(AddUnsigned(G(b, c, d), x), ac)); return AddUnsigned(RotateLeft(a, s), b); }
  function HH(a, b, c, d, x, s, ac) { a = AddUnsigned(a, AddUnsigned(AddUnsigned(H(b, c, d), x), ac)); return AddUnsigned(RotateLeft(a, s), b); }
  function II(a, b, c, d, x, s, ac) { a = AddUnsigned(a, AddUnsigned(AddUnsigned(I(b, c, d), x), ac)); return AddUnsigned(RotateLeft(a, s), b); }
  function ConvertToWordArray(str) {
    const lMessageLength = str.length;
    const lNumberOfWords_temp1 = lMessageLength + 8;
    const lNumberOfWords_temp2 = (lNumberOfWords_temp1 - (lNumberOfWords_temp1 % 64)) / 64;
    const lNumberOfWords = (lNumberOfWords_temp2 + 1) * 16;
    const lWordArray = Array(lNumberOfWords - 1).fill(0);
    let lBytePosition = 0, lByteCount = 0;
    while (lByteCount < lMessageLength) {
      const lWordCount = (lByteCount - (lByteCount % 4)) / 4;
      lBytePosition = (lByteCount % 4) * 8;
      lWordArray[lWordCount] |= str.charCodeAt(lByteCount) << lBytePosition;
      lByteCount++;
    }
    const lWordCount = (lByteCount - (lByteCount % 4)) / 4;
    lBytePosition = (lByteCount % 4) * 8;
    lWordArray[lWordCount] |= 0x80 << lBytePosition;
    lWordArray[lNumberOfWords - 2] = lMessageLength << 3;
    lWordArray[lNumberOfWords - 1] = lMessageLength >>> 29;
    return lWordArray;
  }
  function WordToHex(lValue) {
    let WordToHexValue = '';
    for (let lCount = 0; lCount <= 3; lCount++) {
      const lByte = (lValue >>> (lCount * 8)) & 255;
      const WordToHexValue_temp = '0' + lByte.toString(16);
      WordToHexValue += WordToHexValue_temp.substr(WordToHexValue_temp.length - 2, 2);
    }
    return WordToHexValue;
  }
  const x = ConvertToWordArray(string);
  let a = 0x67452301, b = 0xEFCDAB89, c = 0x98BADCFE, d = 0x10325476;
  const S11 = 7, S12 = 12, S13 = 17, S14 = 22, S21 = 5, S22 = 9, S23 = 14, S24 = 20;
  const S31 = 4, S32 = 11, S33 = 16, S34 = 23, S41 = 6, S42 = 10, S43 = 15, S44 = 21;
  for (let k = 0; k < x.length; k += 16) {
    const AA = a, BB = b, CC = c, DD = d;
    a = FF(a,b,c,d,x[k+0],S11,0xD76AA478); d = FF(d,a,b,c,x[k+1],S12,0xE8C7B756); c = FF(c,d,a,b,x[k+2],S13,0x242070DB); b = FF(b,c,d,a,x[k+3],S14,0xC1BDCEEE);
    a = FF(a,b,c,d,x[k+4],S11,0xF57C0FAF); d = FF(d,a,b,c,x[k+5],S12,0x4787C62A); c = FF(c,d,a,b,x[k+6],S13,0xA8304613); b = FF(b,c,d,a,x[k+7],S14,0xFD469501);
    a = FF(a,b,c,d,x[k+8],S11,0x698098D8); d = FF(d,a,b,c,x[k+9],S12,0x8B44F7AF); c = FF(c,d,a,b,x[k+10],S13,0xFFFF5BB1); b = FF(b,c,d,a,x[k+11],S14,0x895CD7BE);
    a = FF(a,b,c,d,x[k+12],S11,0x6B901122); d = FF(d,a,b,c,x[k+13],S12,0xFD987193); c = FF(c,d,a,b,x[k+14],S13,0xA679438E); b = FF(b,c,d,a,x[k+15],S14,0x49B40821);
    a = GG(a,b,c,d,x[k+1],S21,0xF61E2562); d = GG(d,a,b,c,x[k+6],S22,0xC040B340); c = GG(c,d,a,b,x[k+11],S23,0x265E5A51); b = GG(b,c,d,a,x[k+0],S24,0xE9B6C7AA);
    a = GG(a,b,c,d,x[k+5],S21,0xD62F105D); d = GG(d,a,b,c,x[k+10],S22,0x02441453); c = GG(c,d,a,b,x[k+15],S23,0xD8A1E681); b = GG(b,c,d,a,x[k+4],S24,0xE7D3FBC8);
    a = GG(a,b,c,d,x[k+9],S21,0x21E1CDE6); d = GG(d,a,b,c,x[k+14],S22,0xC33707D6); c = GG(c,d,a,b,x[k+3],S23,0xF4D50D87); b = GG(b,c,d,a,x[k+8],S24,0x455A14ED);
    a = GG(a,b,c,d,x[k+13],S21,0xA9E3E905); d = GG(d,a,b,c,x[k+2],S22,0xFCEFA3F8); c = GG(c,d,a,b,x[k+7],S23,0x676F02D9); b = GG(b,c,d,a,x[k+12],S24,0x8D2A4C8A);
    a = HH(a,b,c,d,x[k+5],S31,0xFFFA3942); d = HH(d,a,b,c,x[k+8],S32,0x8771F681); c = HH(c,d,a,b,x[k+11],S33,0x6D9D6122); b = HH(b,c,d,a,x[k+14],S34,0xFDE5380C);
    a = HH(a,b,c,d,x[k+1],S31,0xA4BEEA44); d = HH(d,a,b,c,x[k+4],S32,0x4BDECFA9); c = HH(c,d,a,b,x[k+7],S33,0xF6BB4B60); b = HH(b,c,d,a,x[k+10],S34,0xBEBFBC70);
    a = HH(a,b,c,d,x[k+13],S31,0x289B7EC6); d = HH(d,a,b,c,x[k+0],S32,0xEAA127FA); c = HH(c,d,a,b,x[k+3],S33,0xD4EF3085); b = HH(b,c,d,a,x[k+6],S34,0x04881D05);
    a = HH(a,b,c,d,x[k+9],S31,0xD9D4D039); d = HH(d,a,b,c,x[k+12],S32,0xE6DB99E5); c = HH(c,d,a,b,x[k+15],S33,0x1FA27CF8); b = HH(b,c,d,a,x[k+2],S34,0xC4AC5665);
    a = II(a,b,c,d,x[k+0],S41,0xF4292244); d = II(d,a,b,c,x[k+7],S42,0x432AFF97); c = II(c,d,a,b,x[k+14],S43,0xAB9423A7); b = II(b,c,d,a,x[k+5],S44,0xFC93A039);
    a = II(a,b,c,d,x[k+12],S41,0x655B59C3); d = II(d,a,b,c,x[k+3],S42,0x8F0CCC92); c = II(c,d,a,b,x[k+10],S43,0xFFEFF47D); b = II(b,c,d,a,x[k+1],S44,0x85845DD1);
    a = II(a,b,c,d,x[k+8],S41,0x6FA87E4F); d = II(d,a,b,c,x[k+15],S42,0xFE2CE6E0); c = II(c,d,a,b,x[k+6],S43,0xA3014314); b = II(b,c,d,a,x[k+13],S44,0x4E0811A1);
    a = II(a,b,c,d,x[k+4],S41,0xF7537E82); d = II(d,a,b,c,x[k+11],S42,0xBD3AF235); c = II(c,d,a,b,x[k+2],S43,0x2AD7D2BB); b = II(b,c,d,a,x[k+9],S44,0xEB86D391);
    a = AddUnsigned(a,AA); b = AddUnsigned(b,BB); c = AddUnsigned(c,CC); d = AddUnsigned(d,DD);
  }
  return (WordToHex(a) + WordToHex(b) + WordToHex(c) + WordToHex(d)).toLowerCase();
}

function getUTCSignDate() {
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())} ${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}`;
}

function parseRawQuery(url) {
  const query = (url.split('?')[1] || '').split('#')[0];
  const rawMap = {};
  query.split('&').forEach(pair => {
    if (!pair) return;
    const idx = pair.indexOf('=');
    if (idx < 0) return;
    rawMap[pair.slice(0, idx)] = pair.slice(idx + 1);
  });
  return rawMap;
}

function buildSignedParamsRaw(capture) {
  const params = {};
  Object.keys(capture.paramsRaw || {}).forEach(k => {
    if (k !== 'sign' && k !== 'signDate') params[k] = capture.paramsRaw[k];
  });
  params.signDate = getUTCSignDate();
  const signBase = Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('&');
  params.sign = MD5(signBase + SECRET);
  return params;
}

function buildUrl(path, capture) {
  const params = buildSignedParamsRaw(capture);
  const qs = Object.keys(params).map(k => `${k}=${encodeURIComponent(params[k])}`).join('&');
  return `https://api.pingmeapp.net/app/${path}?${qs}`;
}

function buildHeaders(capture) {
  const headers = {};
  Object.keys(capture.headers || {}).forEach(k => {
    const lk = k.toLowerCase();
    if (['content-length', ':authority', ':method', ':path', ':scheme', 'connection', 'proxy-connection', 'keep-alive'].indexOf(lk) !== -1) return;
    headers[k] = capture.headers[k];
  });
  headers['Host'] = 'api.pingmeapp.net';
  headers['Accept'] = headers['Accept'] || headers['accept'] || 'application/json';
  return headers;
}

/* ---------------- 账号 ---------------- */
function getEmail(acc) {
  if (acc && acc.email) return acc.email;
  const raw = acc && acc.capture && acc.capture.paramsRaw ? (acc.capture.paramsRaw.email || '') : '';
  try { return decodeURIComponent(raw); } catch (e) { return raw; }
}

function verifiedWrite(key, value) {
  try {
    CTX.storage.set(key, value);
    return CTX.storage.get(key) === value;
  } catch (_) { return false; }
}

function checkedStore(raw) {
  const store = JSON.parse(raw);
  const accounts = store && store.accounts;
  if (!accounts || typeof accounts !== 'object' || Array.isArray(accounts)) throw Error('账号仓库异常');
  const ids = Object.keys(accounts);
  if (store.order === undefined) store.order = ids;
  if (!Array.isArray(store.order) || new Set(store.order).size !== ids.length ||
      store.order.length !== ids.length || store.order.some(id => !ids.includes(id) || !accounts[id] || !accounts[id].capture)) {
    throw Error('账号索引异常');
  }
  return store;
}

let STOP_AT = 0;
let BUDGET_SECONDS = 0;

function initConfig(ctx) {
  const env = (ctx && ctx.env) || {};
  let raw = null;
  for (const name of ['PM_TIMEOUT', 'SIGN_TIMEOUT']) {
    const v = env[name];
    if (v == null) continue;
    const s = String(v).trim();
    if (s !== '') { raw = s; break; }
  }
  let seconds = 300;
  if (raw != null) {
    const n = Number(raw);
    seconds = Number.isFinite(n) && n > 0 ? n : 0;   // 非正数 / 无效 → 0，主流程会拒跑
  }
  if (seconds > 600) seconds = 600;   // Egern 脚本超时上限 600 秒
  BUDGET_SECONDS = seconds;
  STOP_AT = Date.now() + Math.max(0, seconds - 10) * 1000;
}
// 同一邮箱只跑一次：保留 updatedAt 较新的那条（抓包脚本以后会按邮箱合并入库）
function dedupeByEmail(list) {
  const seen = new Map();
  const out = [];
  list.forEach(item => {
    const mail = String(item.email || '').trim().toLowerCase();
    if (!mail) { out.push(item); return; }
    if (!seen.has(mail)) { seen.set(mail, out.length); out.push(item); return; }
    const pos = seen.get(mail);
    if ((item.updatedAt || 0) > (out[pos].updatedAt || 0)) out[pos] = item;
  });
  return out;
}

function loadAccounts() {
  const out = { store: null, list: [] };
  const raw = $.getdata(STORE_KEY);
  if (raw != null) {
    try {
      const store = checkedStore(raw);
      const accounts = store.accounts || {};
      const order = Array.isArray(store.order) ? store.order : Object.keys(accounts);
      out.store = { version: store.version || 1, accounts, order };
      out.list = dedupeByEmail(order.filter(id => accounts[id]).map((id, i) => ({
        id, alias: accounts[id].alias || `账号${i + 1}`, email: getEmail(accounts[id]),
        capture: accounts[id].capture, baseUA: accounts[id].baseUA, uaSeed: accounts[id].uaSeed || 0,
        updatedAt: Number(accounts[id].updatedAt) || 0
      })));
      return out;
    } catch (e) { throw Error('账号仓库异常，已停止；未回退旧账号。'); }
  }
  // 兼容 pingmeqd.js 时代的单账号抓包键
  const legacy = $.getdata(LEGACY_KEY);
  if (legacy) {
    try {
      const obj = JSON.parse(legacy);
      const cap = obj && obj.paramsRaw ? obj : (obj && obj.capture ? obj.capture : null);
      if (cap && cap.paramsRaw) {
        out.list = [{ id: 'legacy', alias: '账号1', email: '', capture: cap }];
      }
    } catch (e) { $.log('单账号仓库解析失败', String(e)); }
  }
  return out;
}

function removeAccount(id) {
  if (!id) return false;
  if (id === 'legacy') return verifiedWrite(LEGACY_KEY, 'null');
  const raw = $.getdata(STORE_KEY);
  if (!raw) return false;
  try {
    const store = checkedStore(raw);
    if (!store.accounts || !store.accounts[id]) return false;
    delete store.accounts[id];
    store.order = (store.order || []).filter(x => x !== id);
    return verifiedWrite(STORE_KEY, JSON.stringify(store));
  } catch (e) { return false; }
}

function isDeregistered(msg) { return typeof msg === 'string' && msg.indexOf('已被注销') !== -1; }

/* ---------------- 单个账号签到 ---------------- */
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function signAccount(acc) {
  let requestedDay;
  const headers = buildHeaders(acc.capture);
  const msgs = [];
  const flag = { deregistered: false, networkFail: false };

  function fetchApi(path, n) {
    if (path === 'checkIn') requestedDay = dayKey(Date.now());
    n = n || 1;
    return $.get(buildUrl(path, acc.capture), headers).catch(err => {
      const m = (err && err.error) || '';
      if (Date.now() + 4000 < STOP_AT && n < 3 && /SSL|SSLSessionState|timeout|timed out|reset|connection|network|stream closed|closed|EOF/i.test(m)) {
        return sleep(1500).then(() => fetchApi(path, n + 1));
      }
      throw err;
    });
  }

  return fetchApi('queryBalanceAndBonus').then(res => {
    try {
      const d = JSON.parse(res.body);
      if (d.retcode === 0) {
        const r0 = d.result || {};
        msgs.push(`💰 运行前余额：${r0.balance} Coins`);
        if (r0.isallowcheckin === false || r0.isallowcheckin === 0 || r0.isallowcheckin === '0' || r0.isallowcheckin === 'false') {
          // v2.3.1：该字段不可靠（实测 false 且原因为空时 checkIn 仍可成功），只记录、不拦截
          const reason = String(r0.notallowcheckinreason || '').trim();
          msgs.push(`ℹ️ 签到：服务端 isallowcheckin=false（原因「${reason || '空'}」），仍照常尝试。`);
        }
      } else {
        msgs.push(`⚠️ 查询：${d.retmsg}`);
        if (isDeregistered(d.retmsg)) flag.deregistered = true;
      }
    } catch (e) { msgs.push('❌ 查询：解析失败'); }
    if (flag.deregistered) return null;
    return fetchApi('checkIn');
  }).then(res => {
    if (!res) return null;
    // 只有 HTTP 2xx + JSON retcode===0 才算「服务端确认成功」，才写成功时间戳。
    // 业务失败 / 非 JSON / HTTP 非 2xx / 网络错误 一律不写，交给下次定时触发重试。
    if (!(typeof res.status === 'number' && res.status >= 200 && res.status < 300)) {
      msgs.push(`❌ 签到：HTTP ${res.status}（未确认成功，下次定时触发重试）`);
      return fetchApi('queryBalanceAndBonus');
    }
    let d = null;
    try { d = JSON.parse(res.body); } catch (e) { d = null; }
    if (!d || typeof d !== 'object') {
      msgs.push('❌ 签到：响应不是 JSON（未确认成功，下次定时触发重试）');
      return fetchApi('queryBalanceAndBonus');
    }
    if (d.retcode === 0) {
      flag.confirmed = true;
      const saved = markSuccessAt(acc.id, Date.now());
      if (!saved) msgs.push('⚠️ 成功时间保存未确认，可能重复提醒。');
      msgs.push(`✅ 签到：${String(d.result && d.result.bonusHint || d.retmsg || '成功').replace(/\n/g, ' ')}`);
    } else if (alreadyToday(d.retmsg)) {
      const key = todayStoreKey(acc.id);
      const day = dayKey(Date.now());
      if (day !== requestedDay) {
        msgs.push('ℹ️ 已签到回复跨日，未暂停新一天，下次定时检查。');
        return null;
      }
      msgs.push(verifiedWrite(key, day)
        ? 'ℹ️ 今天已签到，今天不再请求，明天再检查。'
        : '⚠️ 今天已签到，但暂停记录保存失败，可能再次提醒。');
      return null;
    } else {
      msgs.push(`⚠️ 签到：${d.retmsg}（未确认成功，下次定时触发重试）`);
      if (isDeregistered(d.retmsg)) flag.deregistered = true;
    }
    return fetchApi('queryBalanceAndBonus');
  }).then(res => {
    if (res) {
      try {
        const d = JSON.parse(res.body);
        if (d.retcode === 0) msgs.unshift(`💰 最新余额：${d.result.balance} Coins`);
      } catch (e) { msgs.push('⚠️ 最新余额解析失败'); }
    }
    return { msgs, flag };
  }).catch(err => {
    if (flag.confirmed) {
      msgs.push('⚠️ 最新余额查询失败，签到已成功。');
      return { msgs, flag };
    }
    flag.networkFail = true;
    msgs.push(`❌ 网络请求失败，下次定时触发会自动重试：${(err && err.error) || String(err)}`);
    return { msgs, flag };
  });
}

/* ---------------- 主流程 ---------------- */
async function main() {
  const nowMs = Date.now();
  const now = new Date(nowMs);
  const hhmm = `${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}`;
  $.log(`触发时间 ${hhmm}，按账号检查今日已签状态和 24h 间隔`);

  const { list } = loadAccounts();
  if (!list.length) {
    const key = 'pingme_empty_notice_v1';
    const date = new Date(Date.now());
    const today = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    if ($.getdata(key) !== today) {
      $.msg(`⚠️ ${NAME}`, '暂无账号', '若还没抓到账号：在模块设置里把「禁用账号抓取」关闭，再打开一次 PingMe App 的余额页面即可入库。');
      if (!verifiedWrite(key, today)) $.log('空账号通知日期未保存');
    }
    return $.done();
  }

  // 跳过今日已签或未满 24 小时的账号
  const pending = [];
  let waitCount = 0;
  list.forEach(acc => {
    if (needWait(acc.id, nowMs)) {
      const remaining = lastOkAt(acc.id) + INTERVAL_MS - nowMs;
      if (remaining <= 0 || remaining > 90000 || $.getdata(todayStoreKey(acc.id)) === dayKey(nowMs)) {
        waitCount++; return;
      }
    }
    pending.push(acc);
  });

  if (!pending.length) {
    $.log(`全部 ${waitCount} 个账号今日已签或距上次成功不足 24 小时，本次跳过`);
    return $.done();
  }

  if (BUDGET_SECONDS < 19) {
    $.msg(NAME, '未开始', '当前超时设置过短，本轮未执行。请检查模块超时设置。');
    return $.done();
  }
  let started = 0;
  const texts = [];
  const dead = [];
  for (let i = 0; i < pending.length; i++) {
    if (Date.now() + 8000 >= STOP_AT) {
      texts.push(`⏳ 时间不足，剩余 ${pending.length - i} 个账号未开始：${pending.slice(i).map(item => item.alias).join('、')}。`);
      break;
    }
    const acc = pending[i];
    const remaining = lastOkAt(acc.id) + INTERVAL_MS - Date.now();
    if (remaining > 0 && Date.now() + remaining + 8000 < STOP_AT) await sleep(remaining + 50);
    if (needWait(acc.id, Date.now())) {
      texts.push(`⏳ ${acc.alias}：距上次成功不足 24 小时，本轮剩余时间不足以等待，已跳过。`);
      continue;
    }
    started++;
    const tag = `【账号${i + 1}/${pending.length} ${acc.alias}】` + (acc.email ? `\n📧 ${acc.email}` : '');
    const r = await signAccount(acc);
    texts.push(tag + '\n' + r.msgs.join('\n'));
    if (r.flag.deregistered) {
      if (removeAccount(acc.id)) dead.push(acc.alias);
      else texts.push('⚠️ 注销账号移除未确认');
    }
    if (i < pending.length - 1) await sleep(2500);
  }

  if (!texts.length) return $.done();
  let extra = '';
  if (dead.length) extra = `\n———\n🗑 已移除注销账号：${dead.join('、')}`;
  const heading = !started ? '未开始' : started < pending.length ? '部分执行' : '运行结果';
  $.msg(`${NAME} · ${heading}`, 'PingMe 自动签到', texts.join('\n———\n') + extra);
  $.log(`${SCRIPT_VER} 结束`);
  $.done();
}

export default async function (ctx) {
  CTX = bridgeLegacyCtx(ctx || {});
  try {
    initConfig(CTX);
    await main();
  } catch (e) {
    $.log('异常', String(e));
    $.msg(`❌ ${NAME} 异常`, '', String(e));
  }
  return DONE_VALUE;
}
