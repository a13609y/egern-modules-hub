/*
@Name：拼多多打卡 · CK 抓取
@Author：TG@ZenMoFiShi（原 QX 脚本）；Egern 原生化：a13609y
@date 2026-12-19
@version 1.1.4

由 pdd-checkin.yaml 的 http_request 调用（Egern 原生 ctx 写法）。
拦截 m.pinduoduo.net / api.pinduoduo.com/api/ / mobile.yangkeduo.com 的请求，
把 Cookie、accesstoken、anti-token、pdd_user_id / pdd_user_uin、User-Agent、
打卡页 Referer 合并存到 ctx.storage 的 pdd_qx_state_v1，供 pdd-checkin.js 定时打卡使用。
只读请求头，不改请求，永远原样放行（返回 undefined）。

逻辑与上游 ZenmoFeiShi/Qx pdddk.js v1.0.0 的 pddCaptureRequest 逐项对应：
  - 有 accesstoken 请求头 → 更新 token；没有且本地尚无 token → 从 Cookie 的 PDDAccessToken 补
  - pdduid 只取 url 里的非 0 数字；pdd_user_uin 取自网页 Cookie
  - anti-token 长度 >= 20 才收
  - 只在非 api 域名的 UA 里收 User-Agent（且像手机）
  - Referer 只收打卡页相关地址（xbrand_points_landing / tandy_vase）
  - token 首次获取 / 更新 / 从「只有 token」补全到 token+uid 时才发通知
    （只抓到 token 还没抓到 pdd_user_id 时不报「获取成功」，避免实际打卡会报 CK 不完整）
@version 1.0.2：同步上游 pdddk.js v1.2.0 的抓包字段：
  - ETag（请求头或 Cookie）
  - access_from（url 参数）
  - 消费券点亮入口：bsPageUrl（brand_activity_subsidy.html + home_rec_goods）、
    lightEncrypt / lightAccessFrom（xbrand_special_sale 页面的 encrypt_access_from / access_from）、lightPageSeenAt
@version 1.0.3（老残余清理）：
  - 检测到 pdduid 变化（切换账号）时清空旧账号的 token/Cookie/uin/anti-token/活动入口/上次打卡状态，避免新旧账号凭证混在一起；
  - 不再保存 apiCookies（打卡只读 cookies，纯重复凭证；旧 state 里的 apiCookies 会清掉）；
  - api.pinduoduo.com 的 Cookie 不再合并进 state（仍会从它的请求头 / Cookie 里读 ETag、accesstoken、anti-token）。
@version 1.0.4（切账号复审）：
  - 切账号那次请求没有 accesstoken 头时，Cookie 里的新 PDDAccessToken 也会补进 token（原条件 !oldToken 被旧账号 token 卡住）；
  - 切账号判定要求佐证（Cookie 的 pdd_user_id 变了，或 url pdduid 变了且带新 accesstoken、Cookie 里没有相反 uid），
    不再仅凭 url 上的 pdduid 就清空凭证，避免分享/助力链接误触发。
@version 1.1.0（Cookie 保活）：
  - 同一脚本同时处理 http_request 与 http_response：响应里的 Set-Cookie 会合并回 state
    （PDDAccessToken 变化时同步 st.token）；Max-Age=0 / 过期删除也会删掉对应 Cookie，
    用于接住拼多多服务端刷新/延长登录 Cookie（3 天到期问题的保活补充）。
@version 1.1.1（响应复审）：
  - 响应 Set-Cookie 吸收前先校验请求归属（请求 Cookie / url 的 uid 与当前 uid 一致，或 accesstoken 一致），
    不一致整份跳过，避免旧账号延迟响应 / 分享页响应覆盖当前账号 token；
  - Set-Cookie 里的 pdd_user_id / pdd_user_uin 同步回 st.uid / st.uin，不再只存 cookies 副本；
  - 过期判定补全：空值、Max-Age<=0、Expires 任意过去时间都按删除处理。
@version 1.1.2（通知 Cookie 误捕获）：
  - 响应里的 PDDAccessToken / pdd_user_id / pdd_user_uin 只有在「请求带 accesstoken 头且等于当前 token」
    或本地还没 token（首次建立）时才接受；通知/落地页这种只有 Cookie、没有 accesstoken 头的响应，
    只合并普通 Cookie，不再覆盖能用于点亮的登录凭证。
@version 1.1.3（消息/通知接口隔离）：
  - `/api/.../message/`（如 api.pinduoduo.com/api/rainbow/message/sync）和 notification/notify 路径
    不参与抓包：请求头不写 state、响应 Set-Cookie 也不吸收，避免消息/通知 Cookie 污染可用于点亮的 CK。
@version 1.1.4（通知节流）：
  - 打开 App 刷新登录态时多个请求短时间连续带新 token，之前每个请求都会弹「CK 已更新」；
    现在普通 token 变化通知加 60 秒节流（state.lastCapNotifyAt），60 秒内只通知一次、凭证照常更新；
    补全成 token+uid 的「CK 获取成功」不受节流。
*/
const PDD_NAME = "拼多多打卡";
const PDD_STATE_KEY = "pdd_qx_state_v1";

function pddEnvBool(ctx, key, fallback) {
  const raw = ctx && ctx.env ? ctx.env[key] : undefined;
  if (raw === undefined || raw === null) return fallback;
  const s = String(raw).trim().toLowerCase();
  if (s === "") return fallback;
  if (/^(false|0|off|no)$/.test(s)) return false;
  if (/^(true|1|on|yes)$/.test(s)) return true;
  return fallback;
}

function pddNotifyEnabled(ctx) {
  return pddEnvBool(ctx, "PDD_NOTIFY_CAPTURE", true);
}

function pddLog(text) {
  try { console.log("[拼多多打卡] " + text); } catch (e) {}
}

function pddError(err) {
  return (err && (err.message || err.error)) || String(err || "未知错误");
}

function pddNotify(ctx, subtitle, body) {
  if (!pddNotifyEnabled(ctx)) return;
  try {
    ctx.notify({ title: PDD_NAME, subtitle: subtitle || "", body: body || "" });
  } catch (e) {}
}

// Egern 的 Headers 有 get()/getAll()/has() 与大小写不敏感属性访问；
// 同时兼容普通对象写法（测试桩 / 非 Headers 对象）。
function pddHeader(headers, name) {
  if (!headers) return "";
  const target = String(name).toLowerCase();
  const norm = function (v) {
    if (v === null || v === undefined) return "";
    if (Array.isArray(v)) return v.join("; ");
    return String(v);
  };
  try {
    if (typeof headers.get === "function") {
      const v = headers.get(target);
      if (v !== null && v !== undefined) return norm(v);
      return "";
    }
  } catch (e) {}
  try {
    if (typeof headers.forEach === "function") {
      let found = "";
      headers.forEach(function (v, k) {
        if (!found && String(k).toLowerCase() === target) found = norm(v);
      });
      if (found) return found;
    }
  } catch (e) {}
  try {
    const keys = Object.keys(headers);
    for (let i = 0; i < keys.length; i++) {
      if (String(keys[i]).toLowerCase() === target) {
        const v = headers[keys[i]];
        if (typeof v !== "function") return norm(v);
      }
    }
  } catch (e) {}
  return "";
}

function pddParseCookie(str) {
  const map = {};
  String(str || "").split(";").forEach(function (part) {
    const idx = part.indexOf("=");
    if (idx <= 0) return;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) map[key] = val;
  });
  return map;
}

function pddSetCookieLines(headers) {
  if (!headers) return [];
  let vals = [];
  try {
    if (typeof headers.getAll === "function") {
      const arr = headers.getAll("set-cookie");
      if (Array.isArray(arr)) vals = arr;
      else if (arr !== null && arr !== undefined) vals = [arr];
    } else if (typeof headers.get === "function") {
      const v = headers.get("set-cookie");
      if (v !== null && v !== undefined && v !== "") vals = [v];
    }
  } catch (e) {}
  if (!vals.length) {
    try {
      const keys = Object.keys(headers);
      for (let i = 0; i < keys.length; i++) {
        if (String(keys[i]).toLowerCase() === "set-cookie") {
          const v = headers[keys[i]];
          if (Array.isArray(v)) vals = v;
          else if (v !== undefined && v !== null && v !== "") vals = [v];
        }
      }
    } catch (e) {}
  }
  const out = [];
  vals.forEach(function (v) {
    String(v).split(/,\s*(?=[A-Za-z0-9_.\-]+=)/).forEach(function (part) {
      const line = part.trim();
      if (line) out.push(line);
    });
  });
  return out;
}

function pddParseSetCookie(line) {
  const parts = String(line || "").split(";");
  const nv = parts[0] || "";
  const idx = nv.indexOf("=");
  if (idx <= 0) return null;
  const name = nv.slice(0, idx).trim();
  const value = nv.slice(idx + 1).trim();
  if (!name) return null;
  const attrs = parts.slice(1).join(";");
  let expired = false;
  if (value === "") expired = true;
  const ma = attrs.match(/max-age\s*=\s*(-?\d+)/i);
  if (ma && Number(ma[1]) <= 0) expired = true;
  if (!expired) {
    const em = attrs.match(/expires\s*=\s*([^;]+)/i);
    if (em) {
      const t = Date.parse(em[1].trim());
      if (!isNaN(t) && t <= Date.now()) expired = true;
    }
  }
  return { name: name, value: value, expired: expired };
}

function pddParseQuery(url) {
  const out = {};
  const s = String(url || "");
  const q = s.indexOf("?");
  if (q < 0) return out;
  let str = s.slice(q + 1);
  const h = str.indexOf("#");
  if (h >= 0) str = str.slice(0, h);
  str.split("&").forEach(function (pair) {
    const idx = pair.indexOf("=");
    if (idx <= 0) return;
    const key = pair.slice(0, idx);
    let val = pair.slice(idx + 1);
    try { val = decodeURIComponent(val.replace(/\+/g, "%20")); } catch (e) {}
    out[key] = val;
  });
  return out;
}

function pddMergeCookies(dst, src) {
  let changed = false;
  Object.keys(src || {}).forEach(function (key) {
    const val = String(src[key] === undefined ? "" : src[key]);
    if (!val) return;
    if (String(dst[key] === undefined ? "" : dst[key]) !== val) {
      dst[key] = val;
      changed = true;
    }
  });
  return changed;
}

function pddLoad(ctx) {
  try {
    const obj = ctx.storage.getJSON(PDD_STATE_KEY);
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
  } catch (e) {
    try {
      const raw = ctx.storage.get(PDD_STATE_KEY);
      const obj = JSON.parse(raw || "{}");
      return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
    } catch (e2) {
      return {};
    }
  }
}

function pddSave(ctx, state) {
  try {
    ctx.storage.setJSON(PDD_STATE_KEY, state);
  } catch (e) {
    try { ctx.storage.set(PDD_STATE_KEY, JSON.stringify(state)); } catch (e2) {}
  }
}

function pddIsMessagePath(url) {
  const s = String(url || "");
  return /\/api\/(?:[^/?#]+\/)*message\//i.test(s) ||
    /\/notification(?:s)?\//i.test(s) ||
    /\/notify\//i.test(s);
}

function pddCaptureRequest(ctx, req) {
  const url = String((req && req.url) || "");
  if (pddIsMessagePath(url)) {
    pddLog("跳过消息/通知接口抓包：" + url.split("?")[0]);
    return;
  }
  const headers = (req && req.headers) || {};
  const st = pddLoad(ctx);
  const isApiHost = /^https?:\/\/api\.pinduoduo\.com\//i.test(url);

  let dirty = false;
  const oldToken = st.token || "";
  const oldUid = st.uid || "";
  const cookieMap = pddParseCookie(pddHeader(headers, "cookie"));
  const hdrToken = pddHeader(headers, "accesstoken").trim();

  // 先看本次请求带来的账号 uid：Cookie 的 pdd_user_id 是权威；url pdduid 需要佐证才认（避免分享/助力链接误切账号）
  const uidMatch = url.match(/[?&]pdduid=(\d+)/);
  const urlUid = uidMatch && uidMatch[1] !== "0" ? uidMatch[1] : "";
  const cookieUid = cookieMap.pdd_user_id && cookieMap.pdd_user_id !== "0" ? cookieMap.pdd_user_id : "";
  const webUid = st.cookies && st.cookies.pdd_user_id && st.cookies.pdd_user_id !== "0" ? st.cookies.pdd_user_id : "";
  let switchReason = "";
  if (oldUid) {
    if (cookieUid && cookieUid !== oldUid) switchReason = "Cookie uid";
    else if (urlUid && urlUid !== oldUid && !cookieUid && hdrToken && hdrToken !== oldToken) switchReason = "url pdduid + 新 token";
  }
  const uidCandidate = switchReason
    ? (cookieUid || urlUid)
    : (cookieUid || (urlUid && (!oldUid || urlUid === oldUid || (hdrToken && hdrToken !== oldToken)) ? urlUid : (oldUid || webUid || "")));
  let accountSwitched = false;
  if (switchReason) {
    accountSwitched = true;
    delete st.token;
    delete st.uid;
    delete st.uin;
    delete st.antiToken;
    delete st.etag;
    delete st.pageUrl;
    delete st.accessFrom;
    delete st.bsPageUrl;
    delete st.lightEncrypt;
    delete st.lightAccessFrom;
    delete st.encryptAccessFrom;
    delete st.lightPageSeenAt;
    delete st.apiCookies;
    delete st.lastRunDate;
    delete st.lastResult;
    st.cookies = {};
    dirty = true;
    pddLog("检测到拼多多账号切换（" + switchReason + "），已清空旧账号凭证");
  }
  // apiCookies 不再使用（打卡只读 cookies）；清掉旧 state 里的 apiCookies，减少重复凭证
  if (st.apiCookies !== undefined) {
    delete st.apiCookies;
    dirty = true;
  }
  if (!isApiHost) {
    if (!st.cookies || typeof st.cookies !== "object") st.cookies = {};
    if (Object.keys(cookieMap).length && pddMergeCookies(st.cookies, cookieMap)) dirty = true;
  } else if (!st.cookies || typeof st.cookies !== "object") {
    st.cookies = {};
  }

  const ckEtag = cookieMap.ETag || cookieMap.etag || "";
  const hdrEtag = pddHeader(headers, "etag").trim();
  const etag = hdrEtag || ckEtag;
  if (etag && etag !== st.etag) {
    st.etag = etag;
    dirty = true;
  }

  const web = st.cookies || {};

  if (hdrToken) {
    if (hdrToken !== oldToken || accountSwitched || !st.token) {
      st.token = hdrToken;
      st.cookies = st.cookies || {};
      st.cookies.PDDAccessToken = hdrToken;
      dirty = true;
    }
  } else if ((!oldToken || accountSwitched) && web.PDDAccessToken) {
    st.token = web.PDDAccessToken;
    dirty = true;
  }

  if (uidCandidate && uidCandidate !== st.uid) {
    st.uid = uidCandidate;
    dirty = true;
  }
  if (web.pdd_user_uin && web.pdd_user_uin !== st.uin) {
    st.uin = web.pdd_user_uin;
    dirty = true;
  }

  const anti = pddHeader(headers, "anti-token").trim();
  if (anti && anti.length >= 20 && anti !== st.antiToken) {
    st.antiToken = anti;
    dirty = true;
  }

  const ua = pddHeader(headers, "user-agent").trim();
  if (ua && !isApiHost && /iPhone|iPad|Android/i.test(ua) && ua !== st.ua) {
    st.ua = ua;
    dirty = true;
  }

  const referer = pddHeader(headers, "referer").trim();
  if (referer && /xbrand_points_landing|tandy_vase/i.test(referer) && referer !== st.pageUrl) {
    st.pageUrl = referer;
    dirty = true;
  }

  const urlQuery = pddParseQuery(url);
  const refQuery = pddParseQuery(referer);
  if (urlQuery.access_from && urlQuery.access_from !== st.accessFrom) {
    st.accessFrom = urlQuery.access_from;
    dirty = true;
  }
  if (!isApiHost && /m\.pinduoduo\.net/i.test(url) && /brand_activity_subsidy\.html/i.test(url) &&
      /[?&]home_rec_goods=/i.test(url) && url !== st.bsPageUrl) {
    st.bsPageUrl = url;
    dirty = true;
  }
  const lightByUrl = /(?:[?&]__rp_name=xbrand_special_sale(?:&|$)|xbrand_special_sale\.html)/i.test(url);
  const lightByRef = /(?:[?&]__rp_name=xbrand_special_sale(?:&|$)|xbrand_special_sale\.html)/i.test(referer);
  if (lightByUrl || lightByRef) {
    const encrypt = (lightByUrl && urlQuery.encrypt_access_from) || (lightByRef && refQuery.encrypt_access_from) || "";
    if (encrypt && encrypt !== st.lightEncrypt) {
      st.lightEncrypt = encrypt;
      dirty = true;
    }
    const accessFrom = (lightByUrl && urlQuery.access_from) || (lightByRef && refQuery.access_from) || "";
    if (accessFrom && accessFrom !== st.lightAccessFrom) {
      st.lightAccessFrom = accessFrom;
      dirty = true;
    }
    const now = Date.now();
    if (!st.lightPageSeenAt || now - st.lightPageSeenAt > 86400000) {
      st.lightPageSeenAt = now;
      dirty = true;
    }
  }

  const tokenChanged = !!(st.token && st.token !== oldToken);
  const wasComplete = accountSwitched ? false : !!(oldToken && oldUid);
  const isComplete = !!(st.token && st.uid);
  const becameComplete = !wasComplete && isComplete;
  let capNotify = null;
  if (dirty) {
    const now = Date.now();
    st.updatedAt = now;
    if (tokenChanged || becameComplete) {
      pddLog("CK 已" + (tokenChanged ? (oldToken ? "更新" : "获取") : "补全") + "，Cookie 项数=" +
        Object.keys(st.cookies || {}).length + "，anti-token=" + (st.antiToken ? "有" : "无") +
        "，uid=" + (st.uid ? "有" : "无"));
      const lastNotifyAt = Number(st.lastCapNotifyAt || 0);
      if (becameComplete) {
        // 补全成 token+uid 是关键状态，不受 60 秒节流
        st.lastCapNotifyAt = now;
        capNotify = ["CK 获取成功", "登录凭证已自动保存，每日自动打卡"];
      } else if (now - lastNotifyAt >= 60000) {
        st.lastCapNotifyAt = now;
        if (tokenChanged && oldToken) {
          capNotify = ["CK 已更新", "已捕获新的登录凭证"];
        } else if (tokenChanged && !oldToken) {
          capNotify = ["CK 已捕获（待补全）", "已获取登录凭证，还缺 pdd_user_id；请再打开一次拼多多百亿补贴会员打卡页"];
        }
      } else {
        pddLog("CK 捕获通知已节流（60 秒内已通知过，本次只更新凭证不通知）");
      }
    }
    pddSave(ctx, st);
    if (capNotify) pddNotify(ctx, capNotify[0], capNotify[1]);
  }
}

function pddResponseBelongsToState(st, req) {
  if (!st.uid && !st.token) return true;
  const reqUrl = String((req && req.url) || "");
  const reqHeaders = (req && req.headers) || {};
  const reqCookie = pddParseCookie(pddHeader(reqHeaders, "cookie"));
  const uidMatch = reqUrl.match(/[?&]pdduid=(\d+)/);
  const reqUid = (uidMatch && uidMatch[1] !== "0" ? uidMatch[1] : "") ||
    (reqCookie.pdd_user_id && reqCookie.pdd_user_id !== "0" ? reqCookie.pdd_user_id : "");
  const reqToken = pddHeader(reqHeaders, "accesstoken").trim() || reqCookie.PDDAccessToken || "";
  if (st.uid) {
    if (reqUid) return reqUid === st.uid;
    if (reqToken && st.token) return reqToken === st.token;
    return false;
  }
  if (st.token && reqToken) return reqToken === st.token;
  return true;
}

function pddCaptureResponse(ctx, req, resp) {
  const url = String((req && req.url) || "");
  if (pddIsMessagePath(url)) return;
  const headers = (resp && resp.headers) || {};
  const lines = pddSetCookieLines(headers);
  if (!lines.length) return;
  const isApiHost = /^https?:\/\/api\.pinduoduo\.com\//i.test(url);
  const st = pddLoad(ctx);
  if (!pddResponseBelongsToState(st, req)) {
    pddLog("响应 Set-Cookie 账号归属不一致，跳过吸收");
    return;
  }
  if (!st.cookies || typeof st.cookies !== "object") st.cookies = {};
  // 只有带当前 accesstoken 的请求（或还没有 token 的首次建立）才允许改登录凭证；
  // 通知/落地页通常只有 Cookie、没有 accesstoken 头，不能拿它的 Set-Cookie 顶掉可用于点亮的 token。
  const reqAuth = pddHeader((req && req.headers) || {}, "accesstoken").trim();
  const trustAuthCookies = !st.token || (!!reqAuth && reqAuth === st.token);
  let changed = false;
  let tokenChanged = false;
  let authSkipped = false;
  lines.forEach(function (line) {
    const c = pddParseSetCookie(line);
    if (!c) return;
    // api 域名只认 PDDAccessToken，其它 Cookie 不混进网页 Cookie 罐
    if (isApiHost && c.name !== "PDDAccessToken") return;
    if (!trustAuthCookies &&
        (c.name === "PDDAccessToken" || c.name === "pdd_user_id" || c.name === "pdd_user_uin")) {
      authSkipped = true;
      return;
    }
    if (c.expired) {
      if (c.name in st.cookies) {
        delete st.cookies[c.name];
        changed = true;
      }
      if (c.name === "PDDAccessToken" && st.token) {
        delete st.token;
        tokenChanged = true;
        changed = true;
      }
      if (c.name === "pdd_user_id" && st.uid) {
        delete st.uid;
        changed = true;
      }
      if (c.name === "pdd_user_uin" && st.uin) {
        delete st.uin;
        changed = true;
      }
    } else {
      if (st.cookies[c.name] !== c.value) {
        st.cookies[c.name] = c.value;
        changed = true;
      }
      if (c.name === "PDDAccessToken" && st.token !== c.value) {
        st.token = c.value;
        tokenChanged = true;
        changed = true;
      }
      if (c.name === "pdd_user_id" && c.value !== "0" && st.uid !== c.value) {
        st.uid = c.value;
        changed = true;
      }
      if (c.name === "pdd_user_uin" && st.uin !== c.value) {
        st.uin = c.value;
        changed = true;
      }
    }
  });
  if (authSkipped) {
    pddLog("响应 Set-Cookie 没有当前 accesstoken 佐证，跳过登录凭证（通知/落地页 Cookie 不覆盖 token）");
  }
  if (changed) {
    st.updatedAt = Date.now();
    pddSave(ctx, st);
    pddLog("响应 Set-Cookie 已更新" + (tokenChanged ? "（PDDAccessToken 已刷新）" : "") +
      "，Cookie 项数=" + Object.keys(st.cookies || {}).length);
  }
}

export default async function (ctx) {
  try {
    if (!ctx || !ctx.request || !ctx.storage) return;
    if (ctx.response) pddCaptureResponse(ctx, ctx.request, ctx.response);
    else pddCaptureRequest(ctx, ctx.request);
  } catch (e) {
    pddLog("hook 异常：" + pddError(e));
  }
  // 不返回任何改写对象 → Egern 原样放行请求 / 响应
  return;
}
