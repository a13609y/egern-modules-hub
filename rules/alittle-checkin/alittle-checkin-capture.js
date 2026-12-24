/*
@Name：一点点奶茶签到 · CK 抓取
@Author：TG@ZenMoFiShi（原 QX 脚本）；Egern 原生化：a13609y
@date 2026-12-24
@version 1.0.0

由 alittle-checkin.yaml 的 http_request 调用（Egern 原生 ctx 写法）。
拦截 crmapi.alittle-group.cn 的请求（含请求体），把登录凭证与 UA / Referer
合并存到 ctx.storage 的 alittle_qx_auth_v1，供 alittle-checkin.js 定时签到使用。
只读，不改请求，永远原样放行（返回 undefined）。

逻辑与上游 ZenmoFeiShi/Qx alittle_sign.js v1.0.0 的 alCapture 逐项对应：
  - 从 url 查询参数里取 token / openid / unionid；没有 token 时再看请求体 JSON
    （POST 的 token / openid / unionid）
  - token 长度 >= 16 才收；token 变化时记 changed
  - UA：Referer 含 wxe87f500c8cef4c8a（一点点奶茶小程序 appid）或 UA 含 MicroMessenger 才收
  - Referer：只收 servicewechat.com 的（小程序页面地址）
  - token 首次获取 / 变化时通知（同一分钟最多一次，60 秒节流）；不打印 token 明文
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

async function alCapture(ctx) {
  const req = ctx.request || {};
  const auth = alLoad(ctx, AL_STORE, {}) || {};
  const st = alLoad(ctx, AL_STATE, {}) || {};
  const q = alParseQuery(req.url || "");
  if (!q.token && req.body) {
    try {
      let bodyText = "";
      if (typeof req.text === "function") bodyText = await req.text();
      else if (typeof req.body === "string") bodyText = req.body;
      else if (req.body && typeof req.body.text === "function") bodyText = await req.body.text();
      if (bodyText && typeof bodyText === "string") {
        const b = JSON.parse(bodyText);
        if (b && typeof b === "object") {
          if (b.token) q.token = String(b.token);
          if (b.openid) q.openid = String(b.openid);
          if (b.unionid) q.unionid = String(b.unionid);
        }
      }
    } catch (e) {}
  }
  const oldToken = auth.token || "";
  let changed = false;
  if (q.token && q.token.length >= 16) {
    if (q.token !== oldToken) changed = true;
    auth.token = q.token;
    auth.updatedAt = Date.now();
  }
  if (q.openid && q.openid !== auth.openid) auth.openid = q.openid;
  if (q.unionid && q.unionid !== auth.unionid) auth.unionid = q.unionid;
  const ua = alHeader(req.headers, "User-Agent");
  const ref = alHeader(req.headers, "Referer");
  if (ua && ref.indexOf("wxe87f500c8cef4c8a") >= 0) auth.ua = ua;
  else if (ua && /MicroMessenger/.test(ua)) auth.ua = ua;
  if (ref && ref.indexOf("servicewechat.com") >= 0) auth.referer = ref;
  alSave(ctx, AL_STORE, auth);
  const now = Date.now();
  if (changed && now - (st.lastCapNotify || 0) > 60000) {
    st.lastCapNotify = now;
    alSave(ctx, AL_STATE, st);
    if (alNotifyEnabled(ctx)) {
      try {
        ctx.notify({ title: AL_NAME, subtitle: "CK 已获取", body: "登录凭证已自动保存，支持 token 失效自动刷新" });
      } catch (e) {}
    }
  }
  alLog("捕获检查 token长度=" + String(auth.token || "").length +
    " openid=" + (auth.openid ? "有" : "无") + " unionid=" + (auth.unionid ? "有" : "无"));
}

export default async function (ctx) {
  try {
    if (!ctx || !ctx.request || !ctx.storage) return;
    await alCapture(ctx);
  } catch (e) {
    alLog("hook 异常 " + String((e && e.message) || e));
  }
  // 不返回任何改写对象 → Egern 原样放行请求
  return;
}
