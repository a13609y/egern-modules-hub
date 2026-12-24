/*
@Name：一点点奶茶签到（定时任务）
@Author：TG@ZenMoFiShi（原 QX 脚本）；Egern 原生化：a13609y
@date 2026-12-24
@version 1.0.0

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
    credentials: "omit"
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
  let raw = "";
  try { raw = await resp.text(); } catch (e) { raw = ""; }
  try {
    const j = JSON.parse(raw);
    if (j && typeof j === "object") {
      j._http = resp && resp.status;
      return j;
    }
  } catch (e) {}
  return { errCode: -500, errMsg: "非JSON响应(" + (resp && resp.status) + ")" };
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
    const fresh = alLoad(ctx, AL_STORE, {}) || {};
    Object.keys(patch || {}).forEach(function (k) {
      if (patch[k] !== undefined) fresh[k] = patch[k];
    });
    alSave(ctx, AL_STORE, fresh);
    Object.keys(patch || {}).forEach(function (k) {
      if (patch[k] !== undefined) c.auth[k] = patch[k];
    });
  }

  async function refresh() {
    if (!c.openid || !c.unionid) {
      return { ok: false, errMsg: "缺少openid或unionid，请打开一次小程序" };
    }
    const opts = alMakeOpts(cfg, "crm.member.wechat.user.login",
      { openid: c.openid, unionid: c.unionid }, null, null, ua(), referer());
    const j = await alFetchJson(ctx, cfg, opts, deadline);
    if (j && j.errCode === 10000 && j.data && j.data.token) {
      c.token = j.data.token;
      const patch = { token: c.token, loginAt: Date.now() };
      if (j.data.member_id) patch.memberId = j.data.member_id;
      if (j.data.account && /^\d{11}$/.test(String(j.data.account))) patch.mobile = String(j.data.account);
      if (j.data.is_member !== undefined && j.data.is_member !== null) patch.isMember = j.data.is_member;
      persist(patch);
      return { ok: true, data: j.data };
    }
    return { ok: false, errCode: j && j.errCode, errMsg: (j && j.errMsg) || "刷新CK失败" };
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
    const invalid = j && (j.errCode === 10004 || j.errMsg === "无效的token");
    if (invalid && !retried && c.openid && c.unionid) {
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
    if (j && j.errCode === 10000 && j.data) {
      if (j.data.mobile) persist({ mobile: String(j.data.mobile) });
      return { ok: true, d: j.data };
    }
    return { ok: false, errMsg: (j && j.errMsg) || "查询会员资料失败" };
  }

  async function signConfig() {
    const j = await api("crm.activity.sign.in.config", {});
    if (j && j.errCode === 10000 && j.data) return { ok: true, d: j.data };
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

async function alRunSign(c, args, parts, lines) {
  const cfg0 = await c.signConfig();
  if (!cfg0.ok) {
    lines.push("签到：状态查询失败（" + cfg0.errMsg + "）");
    return;
  }
  const beforeTask = cfg0.d.task || {};
  const todayItem = (cfg0.d.list || []).filter(function (x) { return String(x.day) === parts.ymd; })[0];
  const isSigned = !!(todayItem && Number(todayItem.is_sgin) === 1);

  async function afterDaily() {
    const cfg1 = await c.signConfig();
    const cfgNow = cfg1.ok ? cfg1 : cfg0;
    const fin = await alRunResign(c, args, parts, cfgNow, lines);
    const finalTask = (fin.d && fin.d.task) || {};
    const d = fin.d || cfgNow.d || {};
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
    return afterDaily();
  }
  const sj = await c.api("crm.activity.sign.in.sign", {});
  if (sj && sj.errCode === 10000 && sj.data) {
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
    lines.push("签到：" + (tagMap[t] || sd.up_title || "签到成功") + " " + ptTxt + sub);
  } else {
    const msg = (sj && sj.errMsg) || "未知错误";
    if (/已签|重复|签到过/.test(msg)) lines.push("签到：今日已签到（" + msg + "）");
    else lines.push("签到：失败（" + msg + "）");
  }
  await alSleep(600);
  return afterDaily();
}

async function alRunResign(c, args, parts, cfgNow, lines) {
  if (!args.autoResign) return cfgNow;
  const wc = Number(cfgNow.d.week_count || 0);
  if (wc <= 0) {
    lines.push("补签：本周补签次数已用完（0次）");
    return cfgNow;
  }
  try {
    const ml = await c.api("crm.activity.sign.in.list", { month: parts.ym });
    if (!ml || ml.errCode !== 10000 || !ml.data || !ml.data.list) {
      lines.push("补签：月历查询失败");
      return cfgNow;
    }
    const missed = ml.data.list.filter(function (x) {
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
    let lastErr = "";
    for (let i = 0; i < todo.length; i++) {
      if (lastErr) break;
      if (c.left() < 2000) { lastErr = "运行时间不足"; break; }
      const item = todo[i];
      const dy = String(item.day || item.day2 || "").replace(/-/g, "");
      await alSleep(700);
      const rj = await c.api("crm.activity.sign.in.sign", { day: dy });
      if (rj && rj.errCode === 10000) okDays.push(String(item.day2 || dy).slice(5));
      else lastErr = (rj && rj.errMsg) || "补签失败";
    }
    await alSleep(500);
    const cfg2 = await c.signConfig();
    const fin = cfg2.ok ? cfg2 : cfgNow;
    let txt = "补签：成功补 " + okDays.length + " 天";
    if (okDays.length) txt += "（" + okDays.join("、") + "）";
    if (lastErr) txt += "，中断：" + lastErr;
    txt += "；本周剩 " + Number(fin.d.week_count || 0) + " 次";
    lines.push(txt);
    return fin;
  } catch (e) {
    lines.push("补签：执行异常已跳过");
    return cfgNow;
  }
}

async function alRunProfile(c, args, lines) {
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
  const cd = sc.ok ? Number((sc.d.task || {}).complete_data || 0) : -1;
  const perfectDone = (Number(d.is_perfect) === 1) || (cd > 0);
  if (perfectDone) {
    lines.push("资料100积分：资料已完善（任务已完成态）");
    return;
  }
  const given = args.given || {};
  const nick = given.nickName && args.nickName ? args.nickName :
    (d.nickname || args.nickName || ("茶友" + Math.floor(1000 + Math.random() * 9000)));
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
  if (pf && pf.errCode === 10000 && ((isFinite(b1) && isFinite(b0) && b1 > b0) || isB === 1)) {
    const gain = isFinite(b1) && isFinite(b0) && b1 > b0 ? (b1 - b0) : 100;
    lines.push("资料100积分：已自动完善资料并领取 +" + gain + "积分");
  } else if (pf && pf.errCode === 10000) {
    const np = (res2.ok && res2.d.is_perfect !== undefined) ? res2.d.is_perfect : "?";
    lines.push("资料100积分：资料已提交（服务端未发分 is_bonus=" + isB + "，完善态=" + np + "）");
  } else {
    lines.push("资料100积分：提交失败（" + ((pf && pf.errMsg) || "未知错误") + "）");
  }
}

async function alRunTasks(c, args, lines) {
  const c50 = await c.api("crm.activity.msg.check50", {});
  if (c50 && c50.errCode === 10000 && c50.data) {
    if (String(c50.data.is_sign) === "2") {
      await alSleep(400);
      const g50 = await c.api("crm.activity.msg.get50", {});
      if (g50 && g50.errCode === 10000) {
        const pt = g50.data && g50.data.integral !== undefined ?
          Number(g50.data.integral) : (Number(c50.data.integral) || 50);
        lines.push("订阅保持奖励：领取成功 +" + pt + "积分");
      } else {
        lines.push("订阅保持奖励：领取失败（" + ((g50 && g50.errMsg) || "") + "）");
      }
    }
    lines.push("订阅保持奖励：50积分已领取");
  } else {
    lines.push("订阅保持奖励：状态查询失败");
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
  if (st.shareWeek.capped) {
    const fresh = alLoad(c.store, AL_STATE, {}) || {};
    fresh.shareWeek = st.shareWeek;
    alSave(c.store, AL_STATE, fresh);
    lines.push("分享积分：本周奖励已领满（上限 " + args.shareCap + " 积分）");
    return;
  }
  const ga = await c.api("crm.activity.get.in.all", {});
  const bp = ga && ga.data && ga.data.bonus_prize_info ? ga.data.bonus_prize_info : {};
  const actId = bp.id || "106";
  const actName = bp.name || "积分抽奖";
  let earnedRun = 0, cnt = 0, stopReason = "";
  let bal = Number(d0.d.bonus);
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
    if (sh && sh.errCode !== 10000) {
      const m = sh.errMsg || "领取受限";
      if (/上限|最多|已达/.test(m)) { st.shareWeek.capped = true; stopReason = "cap"; }
      else stopReason = m;
      break;
    }
    if (dn.ok && typeof dn.d.bonus === "number" && isFinite(bal) && dn.d.bonus > bal) {
      const gain = dn.d.bonus - bal;
      bal = dn.d.bonus;
      earnedRun += gain;
      cnt++;
      st.shareWeek.earned = Number(st.shareWeek.earned || 0) + gain;
      if (st.shareWeek.earned >= args.shareCap) { st.shareWeek.capped = true; stopReason = "cap"; break; }
      continue;
    }
    if (dn.ok && typeof dn.d.bonus === "number" && isFinite(bal) && dn.d.bonus <= bal) {
      st.shareWeek.capped = true;
      stopReason = "cap";
      break;
    }
    stopReason = "积分变动确认超时";
    break;
  }
  const fresh = alLoad(c.store, AL_STATE, {}) || {};
  fresh.shareWeek = st.shareWeek;
  alSave(c.store, AL_STATE, fresh);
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
    notify("未获取到 CK", "请确认已加载重写并开启 MitM，打开「1点点 alittleTea+」小程序进入我的页面后再运行");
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

  const d0 = await c.detail();
  if (!d0.ok) {
    notify("登录态校验失败", (d0.errMsg || "无效的token") + "；请打开一次「1点点 alittleTea+」小程序刷新 CK");
    return;
  }
  if (Number(c.auth.isMember) === 2) {
    notify("非正式会员", "账号尚未开通一点点会员，请先在小程序完成入会");
    return;
  }

  const startBonus = Number(d0.d.bonus);
  const phone = alMaskPhone(d0.d.mobile || auth.mobile);
  const tag = phone || "会员账号";

  await alRunSign(c, args, parts, lines);
  await alRunProfile(c, args, lines);
  await alRunTasks(c, args, lines);
  await alSleep(800);
  const df = await c.detail();
  const fin = df.ok ? df.d : null;
  if (fin && isFinite(startBonus) && typeof fin.bonus === "number" && fin.bonus !== startBonus) {
    const diff = fin.bonus - startBonus;
    lines.push("积分变动：" + (diff > 0 ? "+" : "") + diff + "（当前积分 " + fin.bonus + "）");
  } else if (fin && typeof fin.bonus === "number") {
    lines.push("当前积分：" + fin.bonus);
  }

  notifyFull(AL_NAME + " · " + tag,
    lines[0] ? lines[0].replace(/^签到：/, "") : "执行完成",
    lines.join("\n"));
  alLog("完成 " + lines.join(" | ").slice(0, 300));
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
