/*
@Name：一点点奶茶签到 · CK 抓取
@Author：TG@ZenMoFiShi（原 QX 脚本）；Egern 原生化：a13609y
@date 2026-12-24
@version 1.0.2

由 alittle-checkin.yaml 的 http_request 调用（Egern 原生 ctx 写法）。
拦截 crmapi.alittle-group.cn 的请求（含请求体），把登录凭证与 UA / Referer
合并存到 ctx.storage 的 alittle_qx_auth_v1，供 alittle-checkin.js 定时签到使用。
不修改请求内容；只有读过请求体时返回 { body: bodyText } 把原 body 原样送回去
（Egern 文档：body 流只能消费一次，读过后必须把 body 交还，避免空 body 发出）。

逻辑与上游 ZenmoFeiShi/Qx alittle_sign.js v1.0.0 的 alCapture 逐项对应：
  - 从 url 查询参数里取 token / openid / unionid；缺字段（或 query 里 token 太短）时
    再看请求体 JSON（POST 的 token / openid / unionid），两边互补
  - token 长度 >= 16 才收；token 变化时记 changed
  - UA：Referer 含 wxe87f500c8cef4c8a（一点点奶茶小程序 appid）或 UA 含 MicroMessenger 才收
  - Referer：只收 servicewechat.com 的（小程序页面地址）
@version 1.0.1（复审修正）：
  - 读过请求体后返回 { body: bodyText }，保证 body 不被消费掉
  - 请求体只在缺字段 / 短 token 时读，解析后与 query 互补（query 没有的字段从 body 补）
  - 读 body 的 await 之后才 load-modify-save，避免覆盖等待期间签到脚本写回的 token / state
  - 账号切换检测：openid 或 unionid 与已存值不同 → 清空旧账号凭证（token/memberId/mobile 等）与旧 state
  - 只有 token 没有 openid/unionid 时通知文案改为「待补全」，不再谎称支持自动刷新
  - token 没变但补齐 openid/unionid 时也通知「CK 已补全」（同样 60 秒节流）
@version 1.0.2（复审修正）：
  - 只对 POST/PUT/PATCH 且 Content-Type 是 json / text/plain 的请求读 body，避免 GET 被塞空 body、二进制被文本解码损坏
  - 换号要有佐证：身份字段冲突必须同时带新的有效 token 才清空旧凭证；没有新 token 佐证的冲突身份字段当噪声忽略
  - 旧凭证只有 token 没有 openid/unionid、新请求带身份字段时整份重绑（带新 token 或没带 token 都清掉旧 token，避免旧 token 配新身份；同 token 才合并）
*/
const AL_NAME = "一点点奶茶签到";
const AL_STORE = "alittle_qx_auth_v1";
const AL_STATE = "alittle_qx_state_v1";

function alEnvBool(env, key, fallback) {
  const raw = env ? env[key] : undefined;
  if (raw === undefined || raw === null) return fallback;
  const s = String(raw).trim().toLowerCase();
  if (s === "") return fallback;
  if (/^(false|0|off|no)$/.test(s)) return false;
  if (/^(true|1|on|yes)$/.test(s)) return true;
  return fallback;
}

function alNotifyEnabled(ctx) {
  return alEnvBool(ctx && ctx.env, "AL_NOTIFY_CAPTURE", true);
}

function alLog(text) {
  try { console.log("[一点点奶茶签到] " + text); } catch (e) {}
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

// Egern 的 Headers 有 get()/getAll()/has() 与大小写不敏感属性访问；
// 同时兼容普通对象写法（测试桩 / 非 Headers 对象）。
function alHeader(headers, name) {
  if (!headers) return "";
  const target = String(name).toLowerCase();
  const norm = function (v) {
    if (v === null || v === undefined) return "";
    if (Array.isArray(v)) return v.join(", ");
    return String(v);
  };
  try {
    if (typeof headers.get === "function") {
      const v = headers.get(target);
      if (v !== null && v !== undefined && v !== "") return norm(v);
    }
  } catch (e) {}
  if (typeof headers.forEach === "function") {
    let found = "";
    try {
      headers.forEach(function (v, k) {
        if (!found && String(k).toLowerCase() === target) found = norm(v);
      });
    } catch (e) {}
    if (found) return found;
  }
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === target) return norm(headers[keys[i]]);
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

function alShouldReadBody(req) {
  const method = String((req && req.method) || "GET").toUpperCase();
  if (!(method === "POST" || method === "PUT" || method === "PATCH")) return false;
  const ct = alHeader(req && req.headers, "Content-Type").toLowerCase();
  return !!ct && (/json/.test(ct) || /text\/plain/.test(ct));
}

async function alCapture(ctx) {
  const req = ctx.request || {};
  const q = alParseQuery(req.url || "");
  let bodyText = "";
  let bodyConsumed = false;
  const needBody = !!req.body && alShouldReadBody(req) &&
    (!q.token || String(q.token).length < 16 || !q.openid || !q.unionid);
  if (needBody) {
    try {
      if (typeof req.text === "function") bodyText = await req.text();
      else if (typeof req.body === "string") bodyText = req.body;
      else if (req.body && typeof req.body.text === "function") bodyText = await req.body.text();
      bodyConsumed = true;
    } catch (e) {
      bodyConsumed = false;
    }
    if (bodyText && typeof bodyText === "string") {
      try {
        const b = JSON.parse(bodyText);
        if (b && typeof b === "object") {
          if ((!q.token || String(q.token).length < 16) && b.token) q.token = String(b.token);
          if (!q.openid && b.openid) q.openid = String(b.openid);
          if (!q.unionid && b.unionid) q.unionid = String(b.unionid);
        }
      } catch (e) {}
    }
  }

  // 所有 await 都结束了才读 storage、同步合并写回，避免覆盖期间签到脚本写进去的新 token / state
  const prev = alLoad(ctx, AL_STORE, {}) || {};
  const validToken = (q.token && String(q.token).length >= 16) ? String(q.token) : "";
  let incomingOpenid = q.openid ? String(q.openid) : "";
  let incomingUnionid = q.unionid ? String(q.unionid) : "";
  const oldToken = prev.token || "";
  const prevHasIdentity = !!(prev.openid || prev.unionid);
  const idConflict = !!((incomingOpenid && prev.openid && incomingOpenid !== prev.openid) ||
    (incomingUnionid && prev.unionid && incomingUnionid !== prev.unionid));
  let switched = false;
  if (idConflict) {
    if (validToken && validToken !== oldToken) {
      switched = true;
    } else {
      // 身份字段冲突但没有新 token 佐证：当噪声忽略，不覆盖当前身份
      incomingOpenid = "";
      incomingUnionid = "";
    }
  } else if (!prevHasIdentity && (prev.token || prev.openid || prev.unionid) &&
             (incomingOpenid || incomingUnionid)) {
    // 旧凭证只有 token（没有 openid/unionid）而新请求带身份字段：无法证明同一账号
    if (validToken && validToken !== oldToken) switched = true;
    else if (!prev.token) { /* 旧存储是空壳，直接收 */ }
    else if (!validToken) switched = true; // 旧 token 归属未知，清掉等下次补 token
    // validToken === oldToken：同一个 token 补身份，可以合并
  }
  const auth = switched ? {} : prev;
  if (switched) {
    // 换号清账号级字段；UA / Referer 是设备 / 小程序级别的，保留兜底（本次请求带了会再覆盖）
    if (prev.ua) auth.ua = prev.ua;
    if (prev.referer) auth.referer = prev.referer;
  }
  const hadAny = !!(prev.token || prev.openid || prev.unionid);
  const wasComplete = !switched && !!(prev.token && prev.openid && prev.unionid);
  let changed = false;
  if (validToken) {
    if (validToken !== oldToken) changed = true;
    auth.token = validToken;
    auth.updatedAt = Date.now();
  }
  if (incomingOpenid) auth.openid = incomingOpenid;
  if (incomingUnionid) auth.unionid = incomingUnionid;
  const ua = alHeader(req.headers, "User-Agent");
  const ref = alHeader(req.headers, "Referer");
  if (ua && ref.indexOf("wxe87f500c8cef4c8a") >= 0) auth.ua = ua;
  else if (ua && /MicroMessenger/.test(ua)) auth.ua = ua;
  if (ref && ref.indexOf("servicewechat.com") >= 0) auth.referer = ref;
  alSave(ctx, AL_STORE, auth);

  const complete = !!(auth.token && auth.openid && auth.unionid);
  const becameComplete = complete && !wasComplete && hadAny && !switched;
  const now = Date.now();
  const st = alLoad(ctx, AL_STATE, {}) || {};
  if (switched) {
    delete st.shareWeek;
    delete st.lastRun;
    delete st.lastLines;
    delete st.lastCapNotify;
    delete st.lastProfileYmd;
    delete st.lastProfilePending;
    st.accountSwitchAt = now;
  }
  const shouldNotify = switched || changed || becameComplete;
  const important = switched || becameComplete;
  let notifyNow = false;
  if (shouldNotify && (important || now - (st.lastCapNotify || 0) > 60000)) {
    st.lastCapNotify = now;
    notifyNow = true;
  }
  if (switched || notifyNow) alSave(ctx, AL_STATE, st);

  if (notifyNow && alNotifyEnabled(ctx)) {
    let subtitle;
    if (switched) subtitle = complete ? "已切换账号并保存 CK" : "已切换账号，CK 待补全";
    else if (becameComplete) subtitle = "CK 已补全";
    else if (complete) subtitle = "CK 已获取";
    else subtitle = "CK 已保存（待补全）";
    let body;
    if (complete) {
      body = "登录凭证已自动保存，支持 token 失效自动刷新";
    } else {
      const missing = [];
      if (!auth.token) missing.push("token");
      if (!auth.openid) missing.push("openid");
      if (!auth.unionid) missing.push("unionid");
      body = "还缺 " + missing.join(" / ") + "；缺 openid/unionid 时无法自动刷新 token，请在「我的 / 签到」页再打开一次小程序补全";
    }
    try {
      ctx.notify({ title: AL_NAME, subtitle: subtitle, body: body });
    } catch (e) {}
  }
  alLog("捕获检查 token长度=" + String(auth.token || "").length +
    " openid=" + (auth.openid ? "有" : "无") + " unionid=" + (auth.unionid ? "有" : "无") +
    (switched ? " 已切换账号" : ""));
  if (bodyConsumed) return { body: bodyText };
  return undefined;
}

export default async function (ctx) {
  try {
    if (!ctx || !ctx.request || !ctx.storage) return;
    return await alCapture(ctx);
  } catch (e) {
    alLog("hook 异常 " + String((e && e.message) || e));
  }
  // 没读过 body 就返回 undefined → Egern 原样放行请求
  return;
}
