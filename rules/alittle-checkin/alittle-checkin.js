/*
@Name：一点点奶茶签到（定时任务）
@Author：TG@ZenMoFiShi（原 QX 脚本）；Egern 原生化：a13609y
@date 2026-12-24
@version 1.0.2

由 alittle-checkin.yaml 的 schedule 调用（Egern 原生 ctx 写法）。
读取 alittle-checkin-capture.js 存下的登录凭证（ctx.storage 的 alittle_qx_auth_v1），
调一点点奶茶（alittleTea+ 小程序）接口：
  GET https://crmapi.alittle-group.cn/open?method=...&sign=...
逻辑与上游 ZenmoFeiShi/Qx alittle_sign.js v1.0.0 逐项对应：
  - 用 openid + unionid 调 crm.member.wechat.user.login 自动刷新 token，过期（10004 / 无效的token）自动刷新后重试一次
  - 签到：crm.activity.sign.in.config 查今日是否已签 → crm.activity.sign.in.sign 签到 → 复查 config + 连签档位
  - 补签：crm.activity.sign.in.list 查本月漏签日，按本周剩余补签次数（week_count）自动补（只消耗已有次数，不自动下单）
  - 资料 100 积分：crm.member.perfect 自动完善资料并核对发分
  - 订阅保持 50 积分：crm.activity.msg.check50 → is_sign=2 时 crm.activity.msg.get50 领取
  - 分享积分：crm.activity.get.in.all → crm.activity.share.integral 循环领积分，周上限 shareCap
  - 汇总一条通知（标题带手机号掩码）
环境变量（由 YAML 模板参数传入，全部可选）：
  AL_NOTIFY_CHECKIN     true/false  是否发通知（默认 true）
  AL_RUN_TIMEOUT        秒         任务超时预算（默认 180，clamp 5-600）
  AL_REQUEST_TIMEOUT    秒         单次请求超时（默认 12，clamp 5-120）
  AL_POLICY             策略名      请求出口策略（空 = 跟随默认）
  AL_DEFAULT_UA         字符串      没抓到 UA 时的兜底 UA
  AL_DEFAULT_REFERER    字符串      没抓到 Referer 时的兜底地址
  AL_AUTO_PROFILE       true/false 自动完善资料领 100 积分（默认 true）
  AL_AUTO_RESIGN        true/false 自动补签（默认 true）
  AL_SHARE_TASK         true/false 自动做分享积分任务（默认 true）
  AL_SHARE_CAP          积分       分享积分每周上限（默认 100）
  AL_NICKNAME           字符串      资料昵称（留空 = 用账号原有昵称 / 随机茶友xxxx）
  AL_GENDER             字符串      资料性别（默认 3；改成别的值才会覆盖账号已有性别）
  AL_BIRTHDAY           字符串      资料生日（默认 2000-01-01；改成别的值才会覆盖账号已有生日）
  AL_PROVINCE / AL_CITY / AL_AREA   字符串  资料省市区兜底
@version 1.0.1（复审修正）：
  - 签到结果用复查 config 核对今日 is_sgin：接口超时但复查已签到会报已签到，接口成功但复查仍未签到则报「结果待确认」
  - 补签循环单个日期失败不再中断后续日期，逐个尝试并汇总失败项
  - 订阅保持 50 积分按 is_sign 分支：不再无条件追加「50积分已领取」；非 2 状态如实写明未领取
  - 分享积分：余额未增加不再误封顶整周（只停本轮）；bonus 统一 Number() 解析；每笔成功即时落盘 shareWeek
  - get.in.all 查询失败不再用写死 activity_id=106 继续分享
  - 通知 / 详情检查：非会员优先读本轮 detail 的 is_member（兼容 isMember），refresh 失败且沿用旧 token 时通知里写明
  - 账号字段统一 Number()/errCode 宽松比较（字符串 "10000" 也能识别）；接口被重定向时按登录态异常处理并刷新重试
  - 签到 / 资料 / 任务三阶段异常隔离，任一阶段抛错仍继续并汇总通知
  - 资料任务缺昵称时用基于账号的固定「茶友xxxx」（不再每天随机变）；同一日已提交待确认时不重复提交
  - 未获取到 CK 提示去掉 QX「重写」字样
@version 1.0.2（复审修正）：
  - 今日签到判定也做日期归一（day/day2 去横杠），带横杠的 config 日期也能识别已签到
  - 补签成功/失败标签统一按日期格式输出（yyyymmdd 无 day2 时不再 slice(5) 错位）
  - detail 返回新的 member_id 时覆盖旧 memberId（不再只在缺失时回填）
  - 运行期间抓包脚本切换账号后，persist / markProfile / saveShareWeek / 收尾 lastRun 都会跳过写回，避免旧账号数据污染新账号 storage
  - 分享积分要求 get.in.all 成功且返回 bonus_prize_info.id；缺活动信息不再回退写死 106
  - 起始余额不是合法数字时不发起分享（不白消耗一次）
*/
const AL_NAME = "一点点奶茶签到";
const AL_STORE = "alittle_qx_auth_v1";
const AL_STATE = "alittle_qx_state_v1";
const AL_API_URL = "https://crmapi.alittle-group.cn/open";
const AL_APP_ID = "202201129689";
const AL_KEY = "4645f747025858aa92bdf966eb3d3abc";
const AL_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.81(0x18005131) NetType/WIFI Language/zh_CN";
const AL_REF = "https://servicewechat.com/wxe87f500c8cef4c8a/342/page-frame.html";
const AL_DEF_BIRTHDAY = "2000-01-01";
const AL_DEF_GENDER = "3";

function alEnvStr(env, key, fallback) {
  const raw = env ? env[key] : undefined;
  if (raw === undefined || raw === null) return fallback;
  const s = String(raw).trim();
  return s === "" ? fallback : s;
}

function alEnvBool(env, key, fallback) {
  const raw = env ? env[key] : undefined;
  if (raw === undefined || raw === null) return fallback;
  const s = String(raw).trim().toLowerCase();
  if (s === "") return fallback;
  if (/^(false|0|off|no)$/.test(s)) return false;
  if (/^(true|1|on|yes)$/.test(s)) return true;
  return fallback;
}

function alEnvNum(env, key, fallback, min, max) {
  const raw = env ? env[key] : undefined;
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  let n = Number(raw);
  if (!isFinite(n)) return fallback;
  if (n < min) n = min;
  if (n > max) n = max;
  return n;
}

function alError(err) {
  return (err && (err.message || err.error)) || String(err || "未知错误");
}

function alIsOk(j) {
  return !!(j && Number(j.errCode) === 10000);
}

function alCode(j) {
  if (!j) return null;
  const n = Number(j.errCode);
  return isFinite(n) ? n : null;
}

function alIsInvalid(j) {
  if (!j) return false;
  if (alCode(j) === 10004) return true;
  const msg = String(j.errMsg || "");
  return msg === "无效的token" || /^接口重定向/.test(msg);
}

function alStableNick(c) {
  const a = (c && c.auth) || {};
  const seed = [a.memberId || "", a.mobile || "", (c && c.openid) || "", (c && c.unionid) || ""].join("|");
  const text = seed === "|||" ? "alittle" : seed;
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return "茶友" + (1000 + (h % 9000));
}

function alReadMemberFlag(d, fallback) {
  if (d && d.is_member !== undefined && d.is_member !== null) return d.is_member;
  if (d && d.isMember !== undefined && d.isMember !== null) return d.isMember;
  return fallback;
}

function alIdentityOf(a) {
  if (!a) return "";
  const o = String(a.openid || "");
  const u = String(a.unionid || "");
  if (!o && !u) return "";
  return o + "|" + u;
}

function alStorageIdentityChanged(ctx, clientAuth) {
  const fresh = alLoad(ctx, AL_STORE, {}) || {};
  const f = alIdentityOf(fresh);
  const c = alIdentityOf(clientAuth);
  if (!f || !c) return false;
  return f !== c;
}

function alDayKey(x) {
  if (!x) return "";
  const raw = (x.day !== undefined && x.day !== null && x.day !== "") ? x.day : x.day2;
  return String(raw || "").replace(/-/g, "");
}

function alDayLabel(item, dy) {
  const raw = String((item && (item.day2 || item.day)) || "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw.slice(5);
  if (/^\d{8}$/.test(dy)) return dy.slice(4, 6) + "-" + dy.slice(6, 8);
  return raw ? raw.slice(5) : dy;
}

function alLog(text) {
  try { console.log("[一点点奶茶签到] " + text); } catch (e) {}
}

function alSleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function alNormalizePolicy(policy) {
  const s = String(policy || "").trim();
  if (!s) return "";
  const low = s.toLowerCase();
  if (low === "direct") return "DIRECT";
  if (low === "reject") return "REJECT";
  if (low === "proxy") return "Proxy";
  return s;
}

function alLoad(ctx, key, def) {
  try {
    if (typeof ctx.storage.getJSON === "function") {
      const v = ctx.storage.getJSON(key);
      if (v && typeof v === "object") return v;
    }
    const raw = ctx.storage.get(key);
    if (!raw) return def;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : def;
  } catch (e) {
    return def;
  }
}

function alSave(ctx, key, val) {
  try {
    if (typeof ctx.storage.setJSON === "function") {
      ctx.storage.setJSON(key, val);
    } else {
      ctx.storage.set(key, JSON.stringify(val));
    }
  } catch (e) {}
}

function alHeader(h, name) {
  h = h || {};
  const ks = Object.keys(h);
  for (let i = 0; i < ks.length; i++) {
    if (ks[i].toLowerCase() === name.toLowerCase()) return String(h[ks[i]] || "");
  }
  return "";
}

function alParseQuery(str) {
  const out = {};
  if (!str) return out;
  let q = String(str);
  const qi = q.indexOf("?");
  if (qi >= 0) q = q.slice(qi + 1);
  const hi = q.indexOf("#");
  if (hi >= 0) q = q.slice(0, hi);
  const parts = q.split("&");
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const eq = parts[i].indexOf("=");
    let k = eq >= 0 ? parts[i].slice(0, eq) : parts[i];
    let v = eq >= 0 ? parts[i].slice(eq + 1) : "";
    try {
      k = decodeURIComponent(k.replace(/\+/g, " "));
      v = decodeURIComponent(v.replace(/\+/g, " "));
    } catch (e) {}
    out[k] = v;
  }
  return out;
}

function alMaskPhone(m) {
  m = String(m || "");
  return m.length >= 7 ? m.slice(0, 3) + "****" + m.slice(-4) : "";
}

function alPad(n) { return n < 10 ? "0" + n : String(n); }

function alNowParts() {
  const d = new Date();
  const y = d.getFullYear(), m = d.getMonth() + 1, day = d.getDate();
  return {
    ymd: "" + y + alPad(m) + alPad(day),
    ym: y + "-" + alPad(m),
    yyyymm: "" + y + alPad(m),
    month: m,
    daysInMonth: new Date(y, m, 0).getDate(),
    label: y + "-" + alPad(m) + "-" + alPad(day)
  };
}

function alWeekKey() {
  const d = new Date();
  const date = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayNum = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - dayNum + 3);
  const firstThursday = new Date(date.getFullYear(), 0, 4);
  const diff = date - firstThursday;
  const week = 1 + Math.round(diff / (7 * 24 * 3600 * 1000));
  return date.getFullYear() + "-W" + alPad(week);
}
function alMd5(str) {
  function rotl(x, c) { return (x << c) | (x >>> (32 - c)); }
  function toBytes(s) {
    var out = [], i, c;
    for (i = 0; i < s.length; i++) {
      c = s.charCodeAt(i);
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c < 0xd800 || c >= 0xe000) {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      } else {
        i++;
        c = 0x10000 + (((c & 0x3ff) << 10) | (s.charCodeAt(i) & 0x3ff));
        out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return out;
  }
  var bytes = toBytes(String(str));
  var bitLen = bytes.length * 8;
  var hi = Math.floor(bitLen / 4294967296) >>> 0;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  bytes.push(bitLen & 255, (bitLen >>> 8) & 255, (bitLen >>> 16) & 255, (bitLen >>> 24) & 255, hi & 255, (hi >>> 8) & 255, (hi >>> 16) & 255, (hi >>> 24) & 255);
  var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  var shifts = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  var K = [], i;
  for (i = 0; i < 64; i++) K.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296));
  for (var off = 0; off < bytes.length; off += 64) {
    var M = [], j;
    for (j = 0; j < 16; j++) {
      var p = off + j * 4;
      M[j] = (bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16) | (bytes[p + 3] << 24)) >>> 0;
    }
    var A = a0, B = b0, C = c0, D = d0;
    for (var k = 0; k < 64; k++) {
      var F, g;
      if (k < 16) { F = (B & C) | (~B & D); g = k; }
      else if (k < 32) { F = (D & B) | (~D & C); g = (5 * k + 1) % 16; }
      else if (k < 48) { F = B ^ C ^ D; g = (3 * k + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * k) % 16; }
      var tmp = D;
      D = C;
      C = B;
      B = (B + rotl((A + F + K[k] + M[g]) >>> 0, shifts[k])) >>> 0;
      A = tmp;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  function leHex(n) {
    var s = "", q;
    for (q = 0; q < 4; q++) {
      var b = (n >>> (q * 8)) & 0xff;
      s += (b < 16 ? "0" : "") + b.toString(16);
    }
    return s;
  }
  return leHex(a0) + leHex(b0) + leHex(c0) + leHex(d0);
}

function alReadConfig(ctx) {
  const env = (ctx && ctx.env) || {};
  const runTimeout = alEnvNum(env, "AL_RUN_TIMEOUT", 180, 5, 600);
  const birthdayRaw = alEnvStr(env, "AL_BIRTHDAY", AL_DEF_BIRTHDAY);
  const genderRaw = alEnvStr(env, "AL_GENDER", AL_DEF_GENDER);
  const nickRaw = alEnvStr(env, "AL_NICKNAME", "");
  return {
    notify: alEnvBool(env, "AL_NOTIFY_CHECKIN", true),
    runBudgetMs: Math.max(1000, Math.round(runTimeout * 1000) - 2000),
    requestTimeoutMs: Math.round(alEnvNum(env, "AL_REQUEST_TIMEOUT", 12, 5, 120) * 1000),
    policy: alNormalizePolicy(alEnvStr(env, "AL_POLICY", "")),
    defaultUa: alEnvStr(env, "AL_DEFAULT_UA", AL_UA),
    defaultReferer: alEnvStr(env, "AL_DEFAULT_REFERER", AL_REF),
    args: {
      autoProfile: alEnvBool(env, "AL_AUTO_PROFILE", true),
      autoResign: alEnvBool(env, "AL_AUTO_RESIGN", true),
      shareTask: alEnvBool(env, "AL_SHARE_TASK", true),
      shareCap: Math.round(alEnvNum(env, "AL_SHARE_CAP", 100, 0, 1000)),
      birthday: birthdayRaw,
      gender: genderRaw,
      nickName: nickRaw,
      province: alEnvStr(env, "AL_PROVINCE", "上海市"),
      city: alEnvStr(env, "AL_CITY", "上海市"),
      area: alEnvStr(env, "AL_AREA", "徐汇区"),
      // 模板参数总是有值：只有用户把参数从默认值改成别的，才算「显式指定」，
      // 与上游 $argument 的 _given 语义对齐（没指定时优先用账号里已有的资料）。
      given: {
        nickName: nickRaw !== "",
        gender: genderRaw !== AL_DEF_GENDER,
        birthday: birthdayRaw !== AL_DEF_BIRTHDAY
      }
    }
  };
}

function alMakeOpts(cfg, method, extra, token, openid, ua, referer) {
  const p = { method: method, app_id: AL_APP_ID, sign_type: "MD5", version: "1.0.0" };
  if (token) p.token = String(token);
  if (openid) p.openid = String(openid);
  if (extra) {
    for (const k in extra) {
      if (extra[k] !== undefined && extra[k] !== null) p[k] = String(extra[k]);
    }
  }
  const ks = Object.keys(p).sort();
  const s = ks.map(function (key) { return key + "=" + p[key]; }).join("&") + "&key=" + AL_KEY;
  p.sign = alMd5(s);
  const qs = Object.keys(p).map(function (key) {
    return encodeURIComponent(key) + "=" + encodeURIComponent(p[key]);
  }).join("&");
  return {
    url: AL_API_URL + "?" + qs,
    method: "GET",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": ua || cfg.defaultUa,
      "Referer": referer || cfg.defaultReferer
    }
  };
}

async function alFetchJson(ctx, cfg, opts, deadline) {
  const remain = deadline - Date.now();
  if (remain < 1500) return { errCode: -408, errMsg: "运行时间不足" };
  const reqOpts = {
    headers: opts.headers,
    timeout: Math.min(cfg.requestTimeoutMs, Math.max(1000, remain - 200)),
    credentials: "omit",
    redirect: "manual"
  };
  if (cfg.policy) reqOpts.policy = cfg.policy;
  let resp;
  try {
    resp = await ctx.http.get(opts.url, reqOpts);
  } catch (e) {
    const msg = alError(e);
    if (/timed?\s*out|timeout|超时/i.test(msg)) return { errCode: -408, errMsg: "请求超时" };
    return { errCode: -501, errMsg: msg.slice(0, 80) };
  }
  const status = resp && resp.status;
  if (status >= 300 && status < 400) {
    return { errCode: -302, errMsg: "接口重定向(" + status + ")" };
  }
  let raw = "";
  try { raw = await resp.text(); } catch (e) { raw = ""; }
  try {
    const j = JSON.parse(raw);
    if (j && typeof j === "object") {
      j._http = status;
      return j;
    }
  } catch (e) {}
  return { errCode: -500, errMsg: "非JSON响应(" + status + ")" };
}

function alCreateClient(ctx, cfg, auth, deadline) {
  const c = {
    store: ctx,
    cfg: cfg,
    auth: auth || {},
    token: (auth && auth.token) || "",
    openid: (auth && auth.openid) || "",
    unionid: (auth && auth.unionid) || "",
    left: function () { return deadline - Date.now(); }
  };

  function ua() { return c.auth.ua || cfg.defaultUa; }
  function referer() { return c.auth.referer || cfg.defaultReferer; }

  // 写回凭证时重新读一份再合并：运行期间抓包脚本可能更新了 ua / referer / token
  function persist(patch) {
    if (alStorageIdentityChanged(ctx, c.auth)) {
      alLog("检测到运行期间账号已切换，跳过凭证写回");
      return false;
    }
    const fresh = alLoad(ctx, AL_STORE, {}) || {};
    Object.keys(patch || {}).forEach(function (k) {
      if (patch[k] !== undefined) fresh[k] = patch[k];
    });
    alSave(ctx, AL_STORE, fresh);
    Object.keys(patch || {}).forEach(function (k) {
      if (patch[k] !== undefined) c.auth[k] = patch[k];
    });
    return true;
  }

  async function refresh() {
    if (!c.openid || !c.unionid) {
      return { ok: false, errMsg: "缺少openid或unionid，请打开一次小程序" };
    }
    const opts = alMakeOpts(cfg, "crm.member.wechat.user.login",
      { openid: c.openid, unionid: c.unionid }, null, null, ua(), referer());
    const j = await alFetchJson(ctx, cfg, opts, deadline);
    if (alIsOk(j) && j.data && j.data.token) {
      c.token = j.data.token;
      const patch = { token: c.token, loginAt: Date.now() };
      if (j.data.member_id) patch.memberId = j.data.member_id;
      if (j.data.account && /^\d{11}$/.test(String(j.data.account))) patch.mobile = String(j.data.account);
      if (j.data.is_member !== undefined && j.data.is_member !== null) patch.isMember = j.data.is_member;
      persist(patch);
      return { ok: true, data: j.data };
    }
    return { ok: false, errCode: alCode(j), errMsg: (j && j.errMsg) || "刷新CK失败" };
  }

  async function api(method, extra, retried) {
    const run = function () {
      return alFetchJson(ctx, cfg, alMakeOpts(cfg, method, extra, c.token, c.openid, ua(), referer()), deadline);
    };
    let j;
    if (c.token) {
      j = await run();
    } else {
      const r = await refresh();
      j = r.ok ? await run() : { errCode: -401, errMsg: r.errMsg };
    }
    if (alIsInvalid(j) && !retried && c.openid && c.unionid) {
      const r = await refresh();
      if (r.ok) return api(method, extra, true);
    }
    return j;
  }

  async function detail() {
    const j = await api("crm.member.detail", {
      mobile: "",
      platform: "WECHAT",
      thirdparty_type: c.unionid ? "unionid" : "openid",
      thirdparty_id: c.unionid || c.openid
    });
    if (alIsOk(j) && j.data) {
      const patch = {};
      if (j.data.mobile) patch.mobile = String(j.data.mobile);
      const mid = (j.data.member_id !== undefined && j.data.member_id !== null && j.data.member_id !== "")
        ? j.data.member_id
        : ((j.data.memberId !== undefined && j.data.memberId !== null) ? j.data.memberId : "");
      if (mid !== "" && mid !== null && mid !== undefined) patch.memberId = String(mid);
      if (j.data.is_member !== undefined && j.data.is_member !== null) patch.isMember = j.data.is_member;
      if (Object.keys(patch).length) persist(patch);
      return { ok: true, d: j.data };
    }
    return { ok: false, errMsg: (j && j.errMsg) || "查询会员资料失败" };
  }

  async function signConfig() {
    const j = await api("crm.activity.sign.in.config", {});
    if (alIsOk(j) && j.data) return { ok: true, d: j.data };
    return { ok: false, errMsg: (j && j.errMsg) || "查询签到状态失败" };
  }

  c.refresh = refresh;
  c.api = api;
  c.detail = detail;
  c.signConfig = signConfig;
  return c;
}

function alTierName(key, d, daysInMonth) {
  if (key === "sign_3") return "连签3天(" + (d.d_3 || 5) + "积分)";
  if (key === "sign_7") return "连签7天(" + (d.d_7 || 10) + "积分)";
  if (key === "sign_10") return "连签10天(" + (d.d_10 || "9折券") + ")";
  if (key === "sign_month") return "满签" + (daysInMonth || 30) + "天(" + (d.d_month || 20) + "积分)";
  return key;
}

function alTodaySigned(d, ymd) {
  if (!d || !Array.isArray(d.list)) return null;
  const item = d.list.filter(function (x) { return x && alDayKey(x) === ymd; })[0];
  if (!item) return false;
  return Number(item.is_sgin) === 1;
}

async function alRunSign(c, args, parts, lines) {
  const cfg0 = await c.signConfig();
  if (!cfg0.ok) {
    lines.push("签到：状态查询失败（" + cfg0.errMsg + "）");
    return;
  }
  const beforeTask = (cfg0.d && cfg0.d.task) || {};
  const signed0 = alTodaySigned(cfg0.d, parts.ymd);
  const isSigned = signed0 === true;

  async function afterDaily(signInfo) {
    const cfg1 = await c.signConfig();
    const cfgNow = cfg1.ok ? cfg1 : cfg0;
    const nowSigned = cfg1.ok ? alTodaySigned(cfg1.d, parts.ymd) : null;
    if (signInfo) {
      const msg = signInfo.msg || "";
      let line;
      if (signInfo.ok) {
        if (!signInfo.hasData) {
          if (cfg1.ok && nowSigned === true) line = "签到：签到接口返回成功（无 data），复查确认今日已签到";
          else if (cfg1.ok && nowSigned === false) line = "签到：签到接口返回成功（无 data），但复查仍未签到，结果待确认";
          else line = "签到：签到接口返回成功（无 data），复查未完成，结果待确认";
        } else if (cfg1.ok && nowSigned === true) {
          line = signInfo.successText;
        } else if (cfg1.ok && nowSigned === false) {
          line = "签到：签到接口返回成功，但复查显示今日仍未签到，结果待确认";
        } else {
          line = "签到：签到接口返回成功，但复查失败（" + (cfg1.errMsg || "未知错误") + "），结果待确认";
        }
      } else if (signInfo.already) {
        if (cfg1.ok && nowSigned === false) line = "签到：接口提示已签到（" + msg + "），但复查显示今日未签到";
        else line = "签到：今日已签到（" + msg + "）";
      } else if (cfg1.ok && nowSigned === true) {
        line = "签到：接口报错（" + msg + "），但复查显示今日已签到";
      } else {
        line = "签到：失败（" + msg + "）";
      }
      lines.push(line);
    }
    const fin = await alRunResign(c, args, parts, cfgNow, lines);
    const finalTask = (fin && fin.d && fin.d.task) || {};
    const d = (fin && fin.d) || cfgNow.d || {};
    const newly = [];
    ["sign_3", "sign_7", "sign_10", "sign_month"].forEach(function (k) {
      if (Number(beforeTask[k] || 0) === 0 && Number(finalTask[k] || 0) !== 0) {
        newly.push(alTierName(k, d, parts.daysInMonth));
      }
    });
    const doneCount = ["sign_3", "sign_7", "sign_10", "sign_month"].filter(function (k) {
      return Number(finalTask[k] || 0) !== 0;
    }).length;
    if (newly.length) lines.push("连签奖励：已随签到发放 " + newly.join("、"));
    else lines.push("连签奖励：已达成 " + doneCount + "/4 档（当前连签 " + (d.sign_d || 0) + " 天）");
  }

  if (isSigned) {
    lines.push("签到：今日已签到（连续 " + (cfg0.d.sign_d || 0) + " 天）");
    return afterDaily(null);
  }
  const sj = await c.api("crm.activity.sign.in.sign", {});
  await alSleep(600);
  const ok = alIsOk(sj);
  const msg = (sj && sj.errMsg) || "未知错误";
  let successText = "";
  if (ok && sj.data) {
    const sd = sj.data;
    const t = Number(sd.type || 1);
    const pt = Number(sd.bonus);
    const ptTxt = isFinite(pt) && pt > 0 ? "+" + pt + "积分" : "";
    const tagMap = {
      1: "签到成功",
      2: "签到成功并达成连签3天奖励",
      3: "签到成功并达成连签7天奖励",
      5: "签到成功并达成连签10天券奖励",
      4: "签到成功并达成整月满签奖励"
    };
    const sub = sd.up_desc ? "（" + sd.up_desc + "）" : "";
    successText = "签到：" + (tagMap[t] || sd.up_title || "签到成功") + " " + ptTxt + sub;
  }
  return afterDaily({
    ok: ok,
    hasData: !!(ok && sj.data),
    successText: successText,
    msg: msg,
    already: !ok && /已签|重复|签到过/.test(msg)
  });
}

async function alRunResign(c, args, parts, cfgNow, lines) {
  if (!args.autoResign) return cfgNow;
  const wc = Number((cfgNow.d && cfgNow.d.week_count) || 0);
  if (wc <= 0) {
    lines.push("补签：本周补签次数已用完（0次）");
    return cfgNow;
  }
  try {
    const ml = await c.api("crm.activity.sign.in.list", { month: parts.ym });
    if (!alIsOk(ml) || !ml.data || !Array.isArray(ml.data.list)) {
      lines.push("补签：月历查询失败" + ((ml && ml.errMsg) ? "（" + ml.errMsg + "）" : ""));
      return cfgNow;
    }
    const missed = ml.data.list.filter(function (x) {
      if (!x) return false;
      const dy = String(x.day || x.day2 || "").replace(/-/g, "");
      return dy.length === 8 && dy.slice(0, 6) === parts.yyyymm && dy < parts.ymd && Number(x.is_sgin) === 0;
    });
    missed.sort(function (a, b) { return String(a.day).localeCompare(String(b.day)); });
    const todo = missed.slice(0, wc);
    if (!todo.length) {
      lines.push("补签：本月无需补签（本周剩 " + wc + " 次）");
      return cfgNow;
    }
    const okDays = [];
    const failDays = [];
    let firstErr = "";
    for (let i = 0; i < todo.length; i++) {
      if (c.left() < 2000) { firstErr = firstErr || "运行时间不足"; break; }
      const item = todo[i] || {};
      const dy = String(item.day || item.day2 || "").replace(/-/g, "");
      if (dy.length !== 8) continue;
      await alSleep(700);
      const rj = await c.api("crm.activity.sign.in.sign", { day: dy });
      if (alIsOk(rj)) {
        okDays.push(alDayLabel(item, dy));
      } else {
        const label = alDayLabel(item, dy) || dy;
        failDays.push(label);
        if (!firstErr) firstErr = (rj && rj.errMsg) || "补签失败";
      }
    }
    await alSleep(500);
    const cfg2 = await c.signConfig();
    const fin = cfg2.ok ? cfg2 : cfgNow;
    let txt = "补签：成功补 " + okDays.length + " 天";
    if (okDays.length) txt += "（" + okDays.join("、") + "）";
    if (failDays.length) {
      txt += "；失败 " + failDays.length + " 天（" + failDays.join("、") + (firstErr ? "，原因：" + firstErr : "") + "）";
    } else if (firstErr) {
      txt += "；中断：" + firstErr;
    }
    txt += "；本周剩 " + Number((fin.d && fin.d.week_count) || 0) + " 次";
    lines.push(txt);
    return fin;
  } catch (e) {
    lines.push("补签：执行异常已跳过（" + alError(e).slice(0, 60) + "）");
    return cfgNow;
  }
}

async function alRunProfile(c, args, parts, lines) {
  if (!args.autoProfile) {
    await c.detail();
    lines.push("资料任务：开关已关闭");
    return;
  }
  const res = await c.detail();
  if (!res.ok) {
    lines.push("资料任务：资料查询失败（" + res.errMsg + "）");
    return;
  }
  const sc = await c.signConfig();
  const d = res.d || {};
  const cd = sc.ok ? Number(((sc.d && sc.d.task) || {}).complete_data || 0) : -1;
  const perfectDone = (Number(d.is_perfect) === 1) || (cd > 0);
  if (perfectDone) {
    lines.push("资料100积分：资料已完善（任务已完成态）");
    return;
  }
  const stBefore = alLoad(c.store, AL_STATE, {}) || {};
  if (stBefore.lastProfileYmd === parts.ymd && stBefore.lastProfilePending) {
    lines.push("资料100积分：今日已提交过、结果待确认（本轮跳过，避免重复提交）");
    return;
  }
  const given = args.given || {};
  const nick = given.nickName && args.nickName ? args.nickName :
    (d.nickname || args.nickName || alStableNick(c));
  const gender = given.gender ? args.gender :
    ((d.gender !== undefined && d.gender !== null && d.gender !== "") ? d.gender : args.gender);
  const birthday = given.birthday ? args.birthday : (d.birthday || args.birthday);
  const province = d.province || args.province;
  const city = d.city || args.city;
  const area = d.area || args.area;
  const payload = {
    nickname: String(nick),
    gender: String(gender),
    birthday: String(birthday || ""),
    province: String(province || ""),
    city: String(city || ""),
    area: String(area || "")
  };
  if (d.mobile) payload.mobile = String(d.mobile);
  if (d.avatar) payload.avatar = String(d.avatar);
  payload.platform = "WECHAT";
  payload.thirdparty_type = c.unionid ? "unionid" : "openid";
  payload.thirdparty_id = c.unionid || c.openid;
  const b0 = Number(d.bonus);
  const pf = await c.api("crm.member.perfect", payload);
  await alSleep(800);
  const res2 = await c.detail();
  const b1 = res2.ok ? Number(res2.d.bonus) : NaN;
  const isB = pf && pf.data ? Number(pf.data.is_bonus || 0) : 0;
  const okPf = alIsOk(pf);
  const markProfile = function (pending) {
    if (alStorageIdentityChanged(c.store, c.auth)) {
      alLog("检测到账号已切换，跳过资料进度写回");
      return;
    }
    const f = alLoad(c.store, AL_STATE, {}) || {};
    f.lastProfileYmd = parts.ymd;
    f.lastProfilePending = !!pending;
    alSave(c.store, AL_STATE, f);
  };
  if (okPf && ((isFinite(b1) && isFinite(b0) && b1 > b0) || isB === 1)) {
    const gain = isFinite(b1) && isFinite(b0) && b1 > b0 ? (b1 - b0) : 100;
    lines.push("资料100积分：已自动完善资料并领取 +" + gain + "积分");
    markProfile(false);
  } else if (okPf) {
    const np = (res2.ok && res2.d.is_perfect !== undefined) ? res2.d.is_perfect : "?";
    lines.push("资料100积分：资料已提交（服务端未发分 is_bonus=" + isB + "，完善态=" + np + "）");
    markProfile(true);
  } else {
    lines.push("资料100积分：提交失败（" + ((pf && pf.errMsg) || "未知错误") + "）");
  }
}

async function alRunTasks(c, args, lines) {
  const c50 = await c.api("crm.activity.msg.check50", {});
  if (c50 && alIsOk(c50) && c50.data) {
    const signFlag = String(c50.data.is_sign);
    if (signFlag === "2") {
      await alSleep(400);
      const g50 = await c.api("crm.activity.msg.get50", {});
      if (g50 && alIsOk(g50)) {
        const pt = g50.data && g50.data.integral !== undefined ?
          Number(g50.data.integral) : (Number(c50.data.integral) || 50);
        lines.push("订阅保持奖励：领取成功 +" + pt + "积分");
      } else {
        lines.push("订阅保持奖励：领取失败（" + ((g50 && g50.errMsg) || "未知错误") + "）");
      }
    } else {
      lines.push("订阅保持奖励：状态 is_sign=" + (c50.data.is_sign === undefined ? "?" : c50.data.is_sign) +
        "，未执行领取（仅 is_sign=2 时自动领）");
    }
  } else {
    lines.push("订阅保持奖励：状态查询失败" + ((c50 && c50.errMsg) ? "（" + c50.errMsg + "）" : ""));
  }

  if (!args.shareTask) return;
  const d0 = await c.detail();
  if (!d0.ok) {
    lines.push("分享积分：余额查询失败");
    return;
  }
  const st = alLoad(c.store, AL_STATE, {}) || {};
  const wk = alWeekKey();
  if (!st.shareWeek || st.shareWeek.key !== wk) st.shareWeek = { key: wk, earned: 0, capped: false };
  if (Number(st.shareWeek.earned || 0) >= args.shareCap) st.shareWeek.capped = true;
  const saveShareWeek = function () {
    if (alStorageIdentityChanged(c.store, c.auth)) {
      alLog("检测到账号已切换，跳过分享进度写回");
      return;
    }
    const fresh = alLoad(c.store, AL_STATE, {}) || {};
    fresh.shareWeek = st.shareWeek;
    alSave(c.store, AL_STATE, fresh);
  };
  if (st.shareWeek.capped) {
    saveShareWeek();
    lines.push("分享积分：本周奖励已领满（上限 " + args.shareCap + " 积分）");
    return;
  }
  const ga = await c.api("crm.activity.get.in.all", {});
  if (!(ga && alIsOk(ga) && ga.data)) {
    lines.push("分享积分：活动信息查询失败（" + ((ga && ga.errMsg) || "未知错误") + "），未执行分享");
    return;
  }
  const bp = ga.data.bonus_prize_info;
  if (!bp || !bp.id) {
    lines.push("分享积分：活动信息缺少 bonus_prize_info.id，未执行分享");
    return;
  }
  const actId = bp.id;
  const actName = bp.name || "积分抽奖";
  let earnedRun = 0, cnt = 0, stopReason = "";
  let bal = Number(d0.d.bonus);
  if (!isFinite(bal)) {
    const rawBonus = (d0.d && d0.d.bonus !== undefined && d0.d.bonus !== null) ? d0.d.bonus : "?";
    lines.push("分享积分：余额读取异常（bonus=" + String(rawBonus) + "），未执行分享");
    return;
  }
  const maxRounds = 12;
  for (let i = 0; i < maxRounds; i++) {
    if (c.left() < 2000) { stopReason = "运行时间不足"; break; }
    if (Number(st.shareWeek.earned || 0) >= args.shareCap) { stopReason = "cap"; break; }
    const rnd = Math.random().toString(36).slice(2, 14);
    const memberPart = c.auth.memberId || "m";
    const sn = "pointlottery_" + memberPart + "_" + rnd;
    const sh = await c.api("crm.activity.share.integral", {
      sn: sn,
      activity_id: String(actId),
      activity_name: String(actName),
      type: "2"
    });
    await alSleep(700);
    const dn = await c.detail();
    if (sh && !alIsOk(sh)) {
      const m = sh.errMsg || "领取受限";
      if (/上限|最多|已达/.test(m)) {
        st.shareWeek.capped = true;
        stopReason = "cap";
        saveShareWeek();
      } else {
        stopReason = m;
      }
      break;
    }
    const dnBonus = (dn.ok && dn.d && dn.d.bonus !== undefined && dn.d.bonus !== null) ? Number(dn.d.bonus) : NaN;
    if (dn.ok && isFinite(dnBonus) && isFinite(bal) && dnBonus > bal) {
      const gain = dnBonus - bal;
      bal = dnBonus;
      earnedRun += gain;
      cnt++;
      st.shareWeek.earned = Number(st.shareWeek.earned || 0) + gain;
      if (st.shareWeek.earned >= args.shareCap) {
        st.shareWeek.capped = true;
        stopReason = "cap";
      }
      saveShareWeek();
      if (st.shareWeek.capped) break;
      continue;
    }
    if (dn.ok && isFinite(dnBonus) && isFinite(bal) && dnBonus <= bal) {
      // 余额没涨只停本轮，不把「本周封顶」写死：可能是到账延迟 / 过期扣减
      stopReason = "积分未增加（可能到账延迟或已达上限）";
      break;
    }
    stopReason = "积分变动确认超时";
    break;
  }
  saveShareWeek();
  let txt = "分享积分：";
  if (cnt > 0) txt += "完成 " + cnt + " 次，+" + earnedRun + "积分";
  else if (st.shareWeek.capped) txt += "本周已领满";
  else txt += "未完成";
  if (st.shareWeek.capped) txt += "（本周 " + args.shareCap + " 积分上限已达）";
  else if (stopReason && cnt === 0) txt += "（" + stopReason + "）";
  lines.push(txt);
}

async function alMain(ctx) {
  const cfg = alReadConfig(ctx);
  const notifyFull = function (title, subtitle, body) {
    if (!cfg.notify) return;
    try { ctx.notify({ title: title || AL_NAME, subtitle: subtitle || "", body: body || "" }); } catch (e) {}
  };
  const notify = function (subtitle, body) { notifyFull(AL_NAME, subtitle, body); };

  const args = cfg.args;
  const parts = alNowParts();
  const auth = alLoad(ctx, AL_STORE, {}) || {};
  const lines = [];

  if (!auth.token && !(auth.openid && auth.unionid)) {
    notify("未获取到 CK", "请确认模块已启用并开启 MitM，打开「1点点 alittleTea+」小程序进入「我的」或「签到」页后再运行");
    return;
  }

  const deadline = Date.now() + cfg.runBudgetMs;
  const c = alCreateClient(ctx, cfg, auth, deadline);
  let r;
  if (auth.openid && auth.unionid) r = await c.refresh();
  else r = { ok: !!auth.token, errMsg: "无openid/unionid，使用已存token" };

  if (!r.ok && !c.token) {
    notify("CK 失效且刷新失败", r.errMsg || "请重新打开「1点点 alittleTea+」小程序更新 CK");
    return;
  }
  const refreshNote = (!r.ok && c.token && auth.openid && auth.unionid) ?
    ("CK刷新：自动刷新失败（" + (r.errMsg || "未知错误") + "），本轮用已存 token 继续") : "";

  const d0 = await c.detail();
  if (!d0.ok) {
    notify("登录态校验失败", (d0.errMsg || "无效的token") + "；请打开一次「1点点 alittleTea+」小程序刷新 CK");
    return;
  }
  if (Number(alReadMemberFlag(d0.d, c.auth.isMember)) === 2) {
    notify("非正式会员", "账号尚未开通一点点会员，请先在小程序完成入会");
    return;
  }

  const startBonus = (d0.d && d0.d.bonus !== undefined && d0.d.bonus !== null) ? Number(d0.d.bonus) : NaN;
  const phone = alMaskPhone((d0.d && d0.d.mobile) || auth.mobile || c.auth.mobile);
  const tag = phone || "会员账号";

  const safeStage = async function (label, fn) {
    try {
      await fn();
    } catch (e) {
      const msg = alError(e);
      alLog(label + "阶段异常：" + msg);
      lines.push(label + "阶段异常：" + String(msg).slice(0, 80));
    }
  };
  await safeStage("签到", function () { return alRunSign(c, args, parts, lines); });
  await safeStage("资料", function () { return alRunProfile(c, args, parts, lines); });
  await safeStage("任务", function () { return alRunTasks(c, args, lines); });
  if (refreshNote) lines.push(refreshNote);

  let df = { ok: false, errMsg: "未查询" };
  try {
    await alSleep(800);
    df = await c.detail();
  } catch (e) {
    lines.push("收尾查询异常：" + alError(e).slice(0, 60));
  }
  const fin = df.ok ? df.d : null;
  const finBonus = (fin && fin.bonus !== undefined && fin.bonus !== null) ? Number(fin.bonus) : NaN;
  if (fin && isFinite(startBonus) && isFinite(finBonus) && finBonus !== startBonus) {
    const diff = finBonus - startBonus;
    lines.push("积分变动：" + (diff > 0 ? "+" : "") + diff + "（当前积分 " + finBonus + "）");
  } else if (fin && isFinite(finBonus)) {
    lines.push("当前积分：" + finBonus);
  }
  if (!lines.length) lines.push("执行完成（无任务输出）");

  notifyFull(AL_NAME + " · " + tag,
    lines[0] ? lines[0].replace(/^签到：/, "") : "执行完成",
    lines.join("\n"));
  alLog("完成 " + lines.join(" | ").slice(0, 300));
  if (alStorageIdentityChanged(ctx, c.auth)) {
    alLog("运行期间账号已切换，跳过本轮 lastRun / lastLines 写回");
    return;
  }
  const stNow = alLoad(ctx, AL_STATE, {}) || {};
  stNow.lastRun = Date.now();
  stNow.lastLines = lines;
  alSave(ctx, AL_STATE, stNow);
}

export default async function (ctx) {
  try {
    if (!ctx || !ctx.http || !ctx.storage) {
      alLog("ctx 缺少 http/storage，跳过");
      return;
    }
    await alMain(ctx);
  } catch (e) {
    const msg = alError(e);
    alLog("任务异常 " + msg);
    try {
      if (alEnvBool(ctx && ctx.env, "AL_NOTIFY_CHECKIN", true)) {
        ctx.notify({ title: AL_NAME, subtitle: "脚本异常", body: String(msg).slice(0, 100) });
      }
    } catch (e2) {}
  }
}
