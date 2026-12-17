/*
@Name：PingMe 看视频得奖励（仅视频奖励，不含签到）
@Author：怎么肥事 / yaowuliu
@date 2026-11-13

本脚本只做「看视频得奖励」循环，签到已拆到独立的 pingme-sign.js，各自独立 cron。
v1.2.x 起按「像真人」的思路跑，降低风控触发率：
  单次数量默认 3（VIDEO_COUNT）、间隔默认 45 秒并叠加 ±20% 抖动（VIDEO_INTERVAL）、
  开始前随机延迟（VIDEO_START_JITTER）、设备号按账号稳定（VIDEO_REAL_DEVICE 可改用抓包真实设备号）、
  命中「次数过多 / 频繁」类提示立即停止并写冷却键，冷却期内不再发任何视频请求。
v1.2.1 改用 Egern 官方脚本接口 export default async function(ctx)：
  旧式全局写法在 Egern 里拿不到 ctx.env（v1.2.0 的模块设置项因此不生效，一律用默认 3 个 / 45 秒 / 300 秒），
  现在设置项与超时都从 ctx.env 读取；同时对旧式 $httpClient/$persistentStore 引擎保留降级桥接。
v1.3.0 合并第三方（ZenMoFeiShi/Qx）的两个优点：
  1) 运行前先看 queryBalanceAndBonus 的 isallowvideobonus，明确 false 就不发视频请求（省掉注定失败的请求）；
  2) 邀请码回填：canSetInviter 为 true 且本地有 pingme_invite_code_v1 时调用 setInviter。
v1.4.0 出口策略可指定（设置项 VIDEO_POLICY / VIDEO_POLICY_FALLBACK）：
  请求带 policy 选项；若返回 retcode 100008，自动切到回退策略重试一次，并把这个账号记住用回退策略
  （回退策略名改了会自动作废记忆）。
v1.4.1：撞风控后不再补发收尾请求（不调 setInviter、不再查最新余额）；isallow / canSetInviter 判定兼容 0、"false" 等写法。
v1.5.0 多账号公平性 + 健壮性：
  - 随机延迟整轮只做一次（原来每个账号各睡一次，后面的账号轮不到）；
  - 账号按日期轮换起点 + 按剩余账号数平分时间预算（每天都能轮到不同账号）；
  - 风控冷却改为按账号记录（pingme_video_cooldown_v2），一个账号被限不再连累别人；
  - 出口回退记忆改为「重试成功」后才写；
  - 邀请码回填失败记 7 天，不再每轮重试；
  - 超时 upper clamp 600 秒、VIDEO_COUNT clamp 1-5；同邮箱重复账号在加载时去重（保留更新时间较新的）。
v1.5.1：
  - 某个账号撞风控后不再停整轮（按账号冷却，其他账号继续跑，和 README 一致）；
  - 邀请码失败记忆按账号存（原来是全局的，一个账号绑定失败会连累别的账号）；
  - 均分预算不足 40 秒的账号不再勉强开始；收尾余额查询剩余不足 6 秒就跳过（避免误报"网络请求失败"）；
  - 服务端预判不可领取时，通知附上原始字段（isallow* / reason 等），并新增设置「忽略视频资格预判」用于强制尝试。
v1.6.0：实测 isallowvideobonus=false 且 notallowvideobonusreason 为空时，videoBonus 依然能成功领取（+0.004 Coins），
  这个字段不可靠 → 撤销「预判不可领取就不发请求」的拦截与「忽略资格预判」开关，恢复总是照常尝试；
  字段为 false 时只在通知里记一笔（带原因原文，空则写「空」）。
v1.6.1：风控冷却记录改存「触发时刻」，是否仍在冷却按当前「冷却时长」设置动态算
  （把 6 小时改成 1 小时，已有的冷却记录 1 小时后就会自动解除，不必等旧值走完）。
v1.6.2：冷却时长允许设 0 = 不冷却（记录不生效、也不写新记录），方便测试时立刻再跑。
v1.7.0：出口回退的触发条件从「只有业务码 100008」扩成「100008 或 返回风控/限流文案（次数过多、频繁、稍后再试…）」，
  比如主策略走 DIRECT、被服务端按 IP 拒了「您尝试的次数过多」时，自动切到回退策略（例如自己的代理）重试一次；
  回退后拿到的响应不再命中这两个条件才记住该账号以后直接用回退策略。
v1.7.1：
  - 出口回退改成双向：处在回退策略时又命中触发条件，会切回主策略再试一次；主策略成功就清掉回退记忆
    （避免「DIRECT 被限→记住代理→代理被限→没退路」）；每次重试都带 noSwitch 标记，不会来回弹。
  - 回退触发用的文案改严（去掉「请稍后/稍后再试」这类泛词），避免普通业务提示白换一次出口；
    「次数过多 / 频繁 / 限流 / 风控」既触发回退也仍会记风控冷却。
  - 邀请码失败记忆读取时清掉旧全局格式的脏键（{code, until} 被当成账号 id 遗留在 map 里）。
v1.7.2：
  - 账号多时不再「一个都不跑」：先按剩余时间算本轮能跑几个（每个至少 45 秒），跑不完的写进通知跳过；
    账号顺序按「天数 × 本轮容量」轮换（容量不足时才滑动，容量 >= 账号数时每天挪 1 位）。
  - 回退重试如果撞上网络错误（抛异常而非业务响应），把 policyInUse 恢复回切换前的策略（之前会留在新策略上）。
v1.7.3：
  - 回退重试的响应解析不了（非 JSON / 无 retcode，如 502 错误页）不再当成「出口正常」——必须拿到带 retcode 的
    正常业务响应才写/清出口记忆，否则按「出口不行」处理（本次不改记忆）。
  - 运行前余额查询命中风控文案（次数过多 / 频繁…）时也置 flag.risk：跳过本轮视频请求并写冷却，
    不再先被拒了还去发一次 videoBonus。
  - 容量公式把账号间 ACCOUNT_GAP 也算进去：fit = floor((剩余时间 + 3.5s) / (45s + 3.5s))。
*/
const SCRIPT_VER = 'video-v1.7.3';
const NAME = 'PingMe看视频';
const STORE_KEY = 'pingme_accounts_v1';   // 抓包脚本写入的多账号仓库
const LEGACY_KEY = 'pingme_capture_v3';   // 兼容单账号抓包格式
const SECRET = '0fOiukQq7jXZV2GRi9LGlO';
const DEF_VIDEO_COUNT = 3;        // 单次运行领取次数上限（VIDEO_COUNT 可覆盖 1-5）
const DEF_VIDEO_INTERVAL = 45;    // 两次领取的间隔秒数（VIDEO_INTERVAL 可覆盖 20-180），实际再加抖动
const DEF_START_JITTER = 60;      // 开始时随机延迟的上限秒数（VIDEO_START_JITTER 0-600）
const ACCOUNT_GAP = 3500;
const COOLDOWN_KEY = 'pingme_video_cooldown_v2';   // 按账号存冷却（旧 v1 的全局冷却键自然过期作废）
const INVITE_FAIL_KEY = 'pingme_invite_fail_v1';   // 邀请码回填失败短期记忆
const INVITE_KEY = 'pingme_invite_code_v1';   // pingme-invite.js 抓到的邀请码
const EXIT_KEY = 'pingme_exit_policy_v1';     // 记录哪些账号已切到回退出口（值为回退策略名）
const FALLBACK_CODE = 100008;                 // 业务码：出口被拒时服务端返回（QX 脚本同款判据）
// 只认「限流 / 风控」类提示，注意不要误伤「Missing param」「今日已领完」等业务提示
const RISK_PATTERN = /次数过[多量]|过于频繁|操作频繁|请求频繁|频繁|稍后再试|请稍后|限流|风控/;
// 换出口重试用：只认「限流/风控」本身，不含「请稍后/稍后再试」这类泛词（普通业务提示别白打一次）
const FALLBACK_PATTERN = /次数过[多量]|过于频繁|操作频繁|请求频繁|频繁|限流|风控/;

const IOS_VERSIONS = ['17.5.1','17.6.1','17.4.1','17.2.1','16.7.8','17.6','17.3.1','18.0.1','17.1.2','16.6.1'];
const IOS_SCALES = ['2.00','3.00','3.00','2.00','3.00'];
const IPHONE_MODELS = ['iPhone14,3','iPhone13,3','iPhone15,3','iPhone16,1','iPhone14,7','iPhone13,2','iPhone15,2','iPhone12,1'];
const CFN_VERS = ['1410.0.3','1494.0.7','1568.100.1','1209.1','1474.0.4','1568.200.2'];
const DARWIN_VERS = ['22.6.0','23.5.0','23.6.0','24.0.0','22.4.0'];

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
  async get(url, headers, policy) {
    const seconds = Math.floor((STOP_AT - Date.now()) / 1000);
    if (seconds < 2) throw { error: '本轮时间不足' };
    try {
      const opts = { headers, timeout: Math.min(20, seconds) * 1000 };
      if (policy) opts.policy = policy;
      const resp = await CTX.http.get(url, opts);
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

function buildSignedParamsRaw(capture, overrideDeviceId, extra) {
  const params = {};
  Object.keys(capture.paramsRaw || {}).forEach(k => {
    if (k !== 'sign' && k !== 'signDate') params[k] = capture.paramsRaw[k];
  });
  if (overrideDeviceId && params.uniquedeviceid) params.uniquedeviceid = overrideDeviceId;
  Object.keys(extra || {}).forEach(k => { params[k] = extra[k]; });
  params.signDate = getUTCSignDate();
  const signBase = Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('&');
  params.sign = MD5(signBase + SECRET);
  return params;
}

function buildUrl(path, capture, overrideDeviceId, extra) {
  const params = buildSignedParamsRaw(capture, overrideDeviceId, extra);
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
function pickItem(arr, seed) { return arr[seed % arr.length]; }

function buildUA(baseUA, seed) {
  const iosVer = pickItem(IOS_VERSIONS, seed);
  const scale = pickItem(IOS_SCALES, seed + 1);
  const model = pickItem(IPHONE_MODELS, seed + 2);
  const cfn = pickItem(CFN_VERS, seed + 3);
  const darwin = pickItem(DARWIN_VERS, seed + 4);
  if (baseUA && typeof baseUA === 'string') {
    let ua = baseUA;
    let changed = false;
    if (/iOS \d+(\.\d+){0,2}/.test(ua)) { ua = ua.replace(/iOS \d+(\.\d+){0,2}/, `iOS ${iosVer}`); changed = true; }
    if (/Scale\/\d+(\.\d+)?/.test(ua)) { ua = ua.replace(/Scale\/\d+(\.\d+)?/, `Scale/${scale}`); changed = true; }
    if (/iPhone\d+,\d+/.test(ua)) { ua = ua.replace(/iPhone\d+,\d+/, model); changed = true; }
    if (/CFNetwork\/[\d.]+/.test(ua)) { ua = ua.replace(/CFNetwork\/[\d.]+/, `CFNetwork/${cfn}`); changed = true; }
    if (/Darwin\/[\d.]+/.test(ua)) { ua = ua.replace(/Darwin\/[\d.]+/, `Darwin/${darwin}`); changed = true; }
    if (changed) return ua;
  }
  return `PingMe/1.0.0 (${model}; iOS ${iosVer}; Scale/${scale}) CFNetwork/${cfn} Darwin/${darwin}`;
}

function randHex(n) {
  let s = '';
  for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s.toUpperCase();
}

// 同一账号每次运行用同一个设备号：天天换新设备号在服务端看就是「设备农场」特征
function stableDeviceId(seed) {
  const hex = MD5('PingMeIOS|' + String(seed || '') + '|stable-device-v1').toUpperCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}PingMeIOS`;
}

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

// 这些量在每次脚本被调用时（拿到 ctx 之后）才初始化
let STOP_AT = 0;
let BUDGET_SECONDS = 0;
let VIDEO_COUNT = DEF_VIDEO_COUNT;
let VIDEO_INTERVAL = DEF_VIDEO_INTERVAL;
let START_JITTER = DEF_START_JITTER;
let COOLDOWN_HOURS = 6;
let USE_REAL_DEVICE = false;
let POLICY_PRIMARY = '';    // VIDEO_POLICY：主用出口策略；空 = 不指定，跟随 Egern 默认
let POLICY_FALLBACK = '';   // VIDEO_POLICY_FALLBACK：主策略返回 100008 时切到这里

function envRaw(ctx, names) {
  const env = (ctx && ctx.env) || {};
  const list = Array.isArray(names) ? names : [names];
  for (const name of list) {
    const v = env[name];
    if (v == null) continue;
    const s = String(v).trim();
    if (s !== '') return s;
  }
  return null;
}
function envNum(ctx, names, def, min, max) {
  const raw = envRaw(ctx, names);
  if (raw == null) return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}
function envFlag(ctx, names, def) {
  const raw = envRaw(ctx, names);
  if (raw == null) return def;
  return /^(1|true|yes|on|开|是)$/i.test(raw);
}

function initConfig(ctx) {
  const rawTimeout = envRaw(ctx, ['PM_TIMEOUT', 'VIDEO_TIMEOUT']);
  let seconds = 300;
  if (rawTimeout != null) {
    const n = Number(rawTimeout);
    seconds = Number.isFinite(n) && n > 0 ? n : 0;   // 非正数 / 无效 → 0，主流程会拒跑
  }
  if (seconds > 600) seconds = 600;   // Egern 脚本超时上限 600 秒
  BUDGET_SECONDS = seconds;
  STOP_AT = Date.now() + Math.max(0, seconds - 10) * 1000;
  VIDEO_COUNT = Math.round(envNum(ctx, ['PM_VIDEO_COUNT', 'VIDEO_COUNT'], DEF_VIDEO_COUNT, 1, 5));
  VIDEO_INTERVAL = Math.round(envNum(ctx, ['PM_VIDEO_INTERVAL', 'VIDEO_INTERVAL'], DEF_VIDEO_INTERVAL, 20, 180));
  START_JITTER = Math.round(envNum(ctx, ['PM_START_JITTER', 'VIDEO_START_JITTER'], DEF_START_JITTER, 0, 600));
  COOLDOWN_HOURS = Math.round(envNum(ctx, ['PM_COOLDOWN_HOURS', 'VIDEO_COOLDOWN_HOURS'], 6, 0, 48));
  USE_REAL_DEVICE = envFlag(ctx, ['PM_REAL_DEVICE', 'VIDEO_REAL_DEVICE'], false);
  POLICY_PRIMARY = normalizePolicy(envRaw(ctx, ['PM_POLICY', 'VIDEO_POLICY']));
  POLICY_FALLBACK = normalizePolicy(envRaw(ctx, ['PM_POLICY_FALLBACK', 'VIDEO_POLICY_FALLBACK']));
}

// DIRECT / REJECT 大小写不敏感；其他策略组名按原样
function normalizePolicy(value) {
  if (value == null) return '';
  const s = String(value).trim();
  if (!s) return '';
  const low = s.toLowerCase();
  if (low === 'direct') return 'DIRECT';
  if (low === 'reject') return 'REJECT';
  if (low === 'proxy') return 'Proxy';
  return s;
}

/* ---------------- 出口记忆 ---------------- */
function loadExitState() {
  try {
    const raw = $.getdata(EXIT_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch (e) { $.log('出口记忆解析失败', String(e)); return {}; }
}
function saveExitState(state) {
  if (!verifiedWrite(EXIT_KEY, JSON.stringify(state))) $.log('出口记忆写入失败');
}

/* ---------------- 风控冷却（按账号） ---------------- */
function loadCooldownMap() {
  try {
    const raw = $.getdata(COOLDOWN_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch (e) { $.log('冷却键解析失败', String(e)); return {}; }
}
function cooldownUntil(rec) {
  if (!rec) return 0;
  const hrs = Number(COOLDOWN_HOURS);
  if (!(hrs > 0)) return 0;   // 冷却时长设为 0 = 不冷却，旧记录也不生效
  if (Number.isFinite(Number(rec.at)) && Number(rec.at) > 0) return Number(rec.at) + hrs * 3600 * 1000;
  return Number(rec.until) > Date.now() ? Number(rec.until) : 0;
}
function activeCooldown(map, id) {
  const rec = map && map[id];
  if (!rec) return null;
  return cooldownUntil(rec) > Date.now() ? rec : null;
}
function saveCooldownFor(id, hours, reason) {
  const at = Date.now();
  const payload = { at, until: at + hours * 3600 * 1000, hours, reason: String(reason || '').slice(0, 200) };
  const map = loadCooldownMap();
  map[id] = payload;
  if (!verifiedWrite(COOLDOWN_KEY, JSON.stringify(map))) $.log('冷却键写入失败');
  else $.log(`账号 ${id} 进入冷却 ${hours} 小时：${payload.reason}`);
  return payload;
}
function fmtTime(ts) {
  const d = new Date(ts);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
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
  const out = { list: [] };
  const raw = $.getdata(STORE_KEY);
  if (raw != null) {
    try {
      const store = checkedStore(raw);
      const accounts = store.accounts || {};
      const order = Array.isArray(store.order) ? store.order : Object.keys(accounts);
      out.list = dedupeByEmail(order.filter(id => accounts[id]).map((id, i) => ({
        id, alias: accounts[id].alias || `账号${i + 1}`, email: getEmail(accounts[id]),
        capture: accounts[id].capture, baseUA: accounts[id].baseUA, uaSeed: accounts[id].uaSeed || 0,
        updatedAt: Number(accounts[id].updatedAt) || 0
      })));
      return out;
    } catch (e) { throw Error('账号仓库异常，已停止；未回退旧账号。'); }
  }
  const legacy = $.getdata(LEGACY_KEY);
  if (legacy) {
    try {
      const obj = JSON.parse(legacy);
      const cap = obj && obj.paramsRaw ? obj : (obj && obj.capture ? obj.capture : null);
      if (cap && cap.paramsRaw) out.list = [{ id: 'legacy', alias: '账号1', email: '', capture: cap, baseUA: '', uaSeed: 0 }];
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
function isFalseish(v) { return v === false || v === 0 || v === '0' || v === 'false'; }
function isTruthyFlag(v) { return !(v == null || isFalseish(v)); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/* ---------------- 单账号视频奖励 ---------------- */
function runAccount(acc) {
  const ua = buildUA(acc.baseUA, acc.uaSeed || 0);
  const headers = buildHeaders(acc.capture);
  Object.keys(headers).forEach(k => { if (k.toLowerCase() === 'user-agent') delete headers[k]; });
  headers['User-Agent'] = ua;
  headers['Connection'] = 'close';
  const capturedDevice = acc.capture && acc.capture.paramsRaw ? (acc.capture.paramsRaw.uniquedeviceid || '') : '';
  // 默认用「按账号稳定」的伪设备号；把「使用真实设备号」打开则沿用抓包里的 uniquedeviceid
  const fakeDeviceId = (USE_REAL_DEVICE && capturedDevice) ? capturedDevice : stableDeviceId(acc.id);
  const msgs = [];
  const flag = { deregistered: false, videoCount: 0, gotCoins: 0, risk: null, inviterCode: '' };

  // 该账号之前切过回退出口、且回退策略名没变 → 直接用回退策略
  const exitState = loadExitState();
  const remembered = POLICY_FALLBACK && exitState[acc.id] === POLICY_FALLBACK;
  let policyInUse = remembered ? POLICY_FALLBACK : POLICY_PRIMARY;
  let bothDead = false;   // 本轮两条出口都被拒过 → 不再来回切换，省得每个请求打两次
  if (remembered) msgs.push(`🚪 出口：沿用上次的回退策略「${POLICY_FALLBACK}」`);

  function loadInviteFails() {
    try {
      const raw = JSON.parse($.getdata(INVITE_FAIL_KEY) || '{}') || {};
      const out = {};
      Object.keys(raw).forEach(k => {
        const v = raw[k];
        if (v && typeof v === 'object' && typeof v.code === 'string' && Number.isFinite(Number(v.until))) out[k] = v;
      });
      if (Object.keys(out).length !== Object.keys(raw).length) verifiedWrite(INVITE_FAIL_KEY, JSON.stringify(out));
      return out;
    } catch (e) { return {}; }
  }

  function retcodeOf(res) {
    try {
      const d = JSON.parse(res.body);
      if (!d || d.retcode === undefined || d.retcode === null) return undefined;
      const n = Number(d.retcode);
      return Number.isFinite(n) ? n : d.retcode;
    } catch (e) { return undefined; }
  }

  // 该不该换出口重试：业务码 100008（出口被拒）或 风控/限流类业务文案（如「您尝试的次数过多」）
  function fallbackTrigger(res) {
    const code = retcodeOf(res);
    if (code === FALLBACK_CODE) return `业务码 ${FALLBACK_CODE}`;
    if (code === 0 || code === undefined) return '';
    try {
      const d = JSON.parse(res.body);
      const msg = String((d && d.retmsg) || '');
      if (msg && FALLBACK_PATTERN.test(msg)) return msg.replace(/\s+/g, ' ').slice(0, 60);
    } catch (e) {}
    return '';
  }

  function fetchApi(path, useFakeId, n, extra, noSwitch) {
    n = n || 1;
    const override = useFakeId ? fakeDeviceId : null;
    return $.get(buildUrl(path, acc.capture, override, extra), headers, policyInUse).catch(err => {
      const m = (err && err.error) || '';
      if (Date.now() + 4000 < STOP_AT && n < 3 && /SSL|SSLSessionState|timeout|timed out|reset|connection|network|stream closed|closed|EOF/i.test(m)) {
        return sleep(1500).then(() => fetchApi(path, useFakeId, n + 1, extra, noSwitch));
      }
      throw err;
    }).then(res => {
      if (noSwitch) return res;   // 重试回来的响应不再换出口，避免来回弹
      if (bothDead) return res;
      const hit = fallbackTrigger(res);
      if (!hit) return res;
      if (Date.now() + 9000 >= STOP_AT) return res;

      // 当前就在回退策略 → 切回主策略再试一次（双向回退），成功就清掉记忆
      if (policyInUse === POLICY_FALLBACK) {
        const back = POLICY_PRIMARY || '';
        if (back === policyInUse) return res;
        const from = policyInUse;
        const prevPolicy = policyInUse;
        policyInUse = back;
        msgs.push(`🚪 出口：回退策略「${from}」返回「${hit}」，切回主策略「${back || '默认'}」重试`);
        return fetchApi(path, useFakeId, 1, extra, true).then(res2 => {
          if (!fallbackTrigger(res2) && retcodeOf(res2) !== undefined) {
            const st = loadExitState();
            if (st[acc.id]) { delete st[acc.id]; saveExitState(st); }
            msgs.push('🚪 出口：主策略恢复正常，已清除该账号的回退记忆');
          } else {
            bothDead = true;
            msgs.push('🚪 出口：两条出口都不行（或响应异常），本次不再切换记忆');
          }
          return res2;
        }).catch(err => { policyInUse = prevPolicy; throw err; });
      }

      // 当前在主策略：有回退策略 → 切过去重试一次，成功才记住
      if (!POLICY_FALLBACK) return res;
      const from = policyInUse || '默认';
      const prevPolicy = policyInUse;
      policyInUse = POLICY_FALLBACK;
      msgs.push(`🚪 出口：策略「${from}」返回「${hit}」，切到「${POLICY_FALLBACK}」重试`);
      return fetchApi(path, useFakeId, 1, extra, true).then(res2 => {
        if (!fallbackTrigger(res2) && retcodeOf(res2) !== undefined) {
          const st = loadExitState();
          st[acc.id] = POLICY_FALLBACK;
          saveExitState(st);
        } else {
          bothDead = true;
          msgs.push(`🚪 出口：回退策略「${POLICY_FALLBACK}」同样不行（或响应异常），本次不记住`);
        }
        return res2;
      }).catch(err => { policyInUse = prevPolicy; throw err; });
    });
  }

  function doVideoLoop(count) {
    let i = 0;
    function nextWait() {
      if (i === 0) return 1500;
      // 基础间隔 VIDEO_INTERVAL 秒，再叠加 0.8~1.2 倍抖动，避免每次都精确同频
      return Math.round(VIDEO_INTERVAL * 1000 * (0.8 + Math.random() * 0.4));
    }
    function next() {
      if (i >= count || flag.risk) return Promise.resolve();
      const wait = nextWait();
      if (Date.now() + wait + 2500 >= STOP_AT) {
        msgs.push('⏳ 本轮时间不足，提前结束。');
        return Promise.resolve();
      }
      return new Promise(resolve => {
        setTimeout(() => {
          i++;
          fetchApi('videoBonus', true).then(res => {
            try {
              const d = JSON.parse(res.body);
              if (d.retcode === 0) {
                flag.videoCount++;
                const bonus = d.result && d.result.bonus != null ? d.result.bonus : '?';
                if (typeof bonus === 'number') flag.gotCoins += bonus;
                msgs.push(`🎬 视频${i}：+${bonus} Coins`);
                resolve(next());
              } else {
                msgs.push(`⏸ 视频${i}：${d.retmsg}`);
                if (isDeregistered(d.retmsg)) flag.deregistered = true;
                else if (RISK_PATTERN.test(String(d.retmsg || ''))) flag.risk = String(d.retmsg);
                resolve();
              }
            } catch (e) {
              msgs.push(`❌ 视频${i}：解析失败`);
              resolve();
            }
          }).catch(err => {
            msgs.push(`❌ 视频${i}：${(err && err.error) || '请求失败'}`);
            resolve();
          });
        }, wait);
      });
    }
    return next();
  }

  return fetchApi('queryBalanceAndBonus', false).then(res => {
    try {
      const d = JSON.parse(res.body);
      if (d.retcode === 0) {
        const r0 = d.result || {};
        msgs.push(`💰 运行前余额：${r0.balance} Coins`);
        if (isFalseish(r0.isallowvideobonus)) {
          // v1.6.0：该字段不可靠（实测 false + 原因为空时 videoBonus 仍成功），只记录、不拦截
          const reason = String(r0.notallowvideobonusreason || '').trim();
          msgs.push(`ℹ️ 视频：服务端 isallowvideobonus=false（原因「${reason || '空'}」），仍照常尝试。`);
        }
        if (isTruthyFlag(r0.canSetInviter)) {
          const code = String($.getdata(INVITE_KEY) || '').trim();
          const fails = loadInviteFails();
          const fail = fails[acc.id];
          if (fail && fail.code === code && Number(fail.until) > Date.now()) {
            msgs.push(`🎁 邀请码：该账号上次回填失败，${fmtTime(fail.until)} 后再试（本次跳过）`);
          } else if (code) flag.inviterCode = code;
        }
      } else {
        const msg = String(d.retmsg || '');
        msgs.push(`⚠️ 查询：${msg || `retcode ${d.retcode}`}`);
        if (isDeregistered(msg)) flag.deregistered = true;
        else if (RISK_PATTERN.test(msg)) flag.risk = msg;   // 查询阶段就被限流 → 别再去打 videoBonus
      }
    } catch (e) { msgs.push('❌ 查询：解析失败'); }
    if (flag.deregistered) return null;
    if (flag.risk) return null;
    const perVideoMs = VIDEO_INTERVAL * 1000;
    const availMs = STOP_AT - Date.now();
    // 第 1 个视频只需 1.5 秒等待 + 2.5 秒余量，之后每个再等一个间隔
    const budgetFor = availMs > 4000 ? 1 + Math.floor((availMs - 4000) / perVideoMs) : 0;
    const allowed = Math.max(1, Math.min(VIDEO_COUNT, budgetFor));
    if (allowed < VIDEO_COUNT) msgs.push(`⏳ 时间预算只够 ${allowed} 个视频（本次设置 ${VIDEO_COUNT} 个），可调高「看视频超时时间」或减少数量。`);
    return doVideoLoop(allowed);
  }).then(() => {
    if (flag.deregistered || flag.risk) return null;
    if (!flag.inviterCode) return null;
    return fetchApi('setInviter', true, 1, { inviteCode: flag.inviterCode }).then(r => {
      try {
        const d = JSON.parse(r.body);
        const fails = loadInviteFails();
        if (d.retcode === 0) {
          msgs.push('🎁 邀请码：回填成功');
          delete fails[acc.id];
          verifiedWrite(INVITE_FAIL_KEY, JSON.stringify(fails));
        } else {
          msgs.push(`🎁 邀请码：${d.retmsg || `retcode ${d.retcode}`}（该账号 7 天内不再重试）`);
          fails[acc.id] = { code: flag.inviterCode, until: Date.now() + 7 * 86400000, reason: String(d.retmsg || '') };
          verifiedWrite(INVITE_FAIL_KEY, JSON.stringify(fails));
        }
      } catch (e) { msgs.push('🎁 邀请码：解析失败'); }
    }).catch(err => { msgs.push(`🎁 邀请码：${(err && err.error) || '请求失败'}`); });
  }).then(() => {
    if (flag.deregistered || flag.risk) return null;
    if (STOP_AT - Date.now() < 6000) return null;   // 时间见底就不查了，别报假网络错误
    return fetchApi('queryBalanceAndBonus', false);
  }).then(res => {
    if (res) {
      try {
        const d = JSON.parse(res.body);
        if (d.retcode === 0) msgs.unshift(`💰 最新余额：${d.result.balance} Coins`);
      } catch (e) { $.log('查询最新余额解析失败'); }
    }
    return { msgs, flag };
  }).catch(err => {
    msgs.push(`❌ 网络请求失败：${(err && err.error) || String(err)}`);
    return { msgs, flag };
  });
}

/* ---------------- 主流程 ---------------- */
async function main() {
  const all = loadAccounts().list;
  if (!all.length) {
    const key = 'pingme_empty_notice_v1';
    const date = new Date(Date.now());
    const today = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    if ($.getdata(key) !== today) {
      $.msg(`⚠️ ${NAME}`, '暂无账号', '若还没抓到账号：在模块设置里把「禁用账号抓取」关闭，再打开一次 PingMe App 的余额页面即可入库。');
      if (!verifiedWrite(key, today)) $.log('空账号通知日期未保存');
    }
    return $.done();
  }

  if (BUDGET_SECONDS < 51) {
    $.msg(NAME, '未开始', '当前超时设置过短，本轮未执行。请检查模块超时设置。');
    return $.done();
  }

  // 过滤掉还在风控冷却中的账号
  const cdMap = loadCooldownMap();
  const cooling = [];
  const active = [];
  all.forEach(a => {
    const cd = activeCooldown(cdMap, a.id);
    if (cd) cooling.push(`${a.alias}（冷却到 ${fmtTime(cooldownUntil(cd))}）`);
    else active.push(a);
  });
  if (!active.length) {
    $.log(`${SCRIPT_VER} 全部 ${all.length} 个账号在风控冷却中，本轮跳过`);
    return $.done();
  }
  let started = 0;
  let riskHit = false;
  const texts = [];
  const dead = [];
  const fullStopAt = STOP_AT;

  // 整轮只做一次随机延迟，待在第一个账号之前
  let jitterSec = 0;
  if (START_JITTER > 0) {
    const firstWait = Math.max(0, Math.min(Math.floor(Math.random() * START_JITTER * 1000), STOP_AT - Date.now() - 90000));
    jitterSec = Math.round(firstWait / 1000);
    if (firstWait > 0) await sleep(firstWait);
  }

  // 本轮最多能跑几个账号（每个至少 45 秒），跑不完的写进通知跳过
  const MIN_ACCOUNT_MS = 45000;
  const available = STOP_AT - Date.now();
  const fit = Math.max(1, Math.floor((available + ACCOUNT_GAP) / (MIN_ACCOUNT_MS + ACCOUNT_GAP)));
  const nList = active.length;
  let ordered = active;
  if (nList > 1) {
    const step = fit >= nList ? 1 : fit;   // 容量够就跑全部时每天挪 1 位；容量不足时每次整批平移
    const rot = (Math.floor(Date.now() / 86400000) * step) % nList;
    if (rot > 0) ordered = ordered.slice(rot).concat(ordered.slice(0, rot));
  }
  const list = ordered.slice(0, Math.min(fit, nList));
  const skipped = ordered.slice(list.length);
  if (skipped.length) {
    const slots = Math.min(fit, nList);
    const perAccountSec = Math.round((available - (slots - 1) * ACCOUNT_GAP) / slots / 1000);
    texts.push(`⏳ 本轮时间够跑 ${list.length} 个账号（每个约 ${perAccountSec} 秒），其余 ${skipped.length} 个跳过、下次轮换轮到：${skipped.map(item => item.alias).join('、')}。`);
  }

  for (let i = 0; i < list.length; i++) {
    const left = list.length - i;
    const remaining = fullStopAt - Date.now();
    if (remaining < 25000) {
      texts.push(`⏳ 时间不足，剩余 ${left} 个账号未开始：${list.slice(i).map(item => item.alias).join('、')}。`);
      break;
    }
    // 按剩余账号数平分时间预算，保证后面的账号也有一份
    const share = Math.floor(remaining / left);
    if (share < 40000) {
      texts.push(`⏳ 时间不足（均分后每账号只剩 ${Math.round(share / 1000)} 秒），剩余 ${left} 个账号未开始：${list.slice(i).map(item => item.alias).join('、')}。`);
      break;
    }
    STOP_AT = Math.min(fullStopAt, Date.now() + share);
    const acc = list[i];
    started++;
    const tag = `【账号${started}/${list.length} ${acc.alias}】` + (acc.email ? `\n📧 ${acc.email}` : '');
    let r;
    try {
      r = await runAccount(acc);
    } finally {
      STOP_AT = fullStopAt;
    }
    texts.push(tag + '\n' + r.msgs.join('\n'));
    if (r.flag.deregistered) {
      if (removeAccount(acc.id)) dead.push(acc.alias);
      else texts.push('⚠️ 注销账号移除未确认');
    }
    if (r.flag.risk) {
      if (COOLDOWN_HOURS > 0) {
        const cd = saveCooldownFor(acc.id, COOLDOWN_HOURS, r.flag.risk);
        texts.push(`🛡 触发风控限制「${r.flag.risk}」，该账号已停止并冷却到 ${fmtTime(cd.until)}（其他账号继续）`);
      } else {
        texts.push(`🛡 触发风控限制「${r.flag.risk}」，该账号已停止本轮（冷却时长为 0，不记录）`);
      }
      riskHit = true;
    }
    if (i < list.length - 1) await sleep(ACCOUNT_GAP);
  }

  if (cooling.length) texts.unshift(`⏳ 冷却中跳过：${cooling.join('、')}`);
  const exitInfo = POLICY_PRIMARY || POLICY_FALLBACK
    ? ` · 出口 ${POLICY_PRIMARY || '默认'}${POLICY_FALLBACK ? `（回退 ${POLICY_FALLBACK}）` : ''}`
    : '';
  let extra = `\n⚙️ 本次配置：每次 ${VIDEO_COUNT} 个 · 间隔 ${VIDEO_INTERVAL} 秒±20% · 随机延迟 ≤${START_JITTER} 秒 · 超时 ${BUDGET_SECONDS} 秒${exitInfo}`;
  if (jitterSec > 0) extra += `\n🎲 本轮随机延迟 ${jitterSec} 秒`;
  if (dead.length) extra += `\n———\n🗑 已移除注销账号：${dead.join('、')}`;
  if (riskHit) extra += `\n💡 建议：保持每天 2-3 个视频、间隔 45 秒以上；被限流后先停 1 天，下次运行会自动跳过。`;
  const heading = !started ? '未开始' : riskHit ? '触发限制' : started < list.length ? '部分执行' : '运行结果';
  $.msg(`${NAME} · ${heading}`, `已开始 ${started}/${list.length} 个可执行账号` + (cooling.length ? `（另 ${cooling.length} 个冷却中）` : ''), texts.join('\n———\n') + extra);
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
