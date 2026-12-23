/*
@Name：拼多多打卡（定时任务）
@Author：TG@ZenMoFiShi（原 QX 脚本）；Egern 原生化：a13609y
@date 2026-12-19
@version 1.2.2

由 pdd-checkin.yaml 的 schedule 调用（Egern 原生 ctx 写法）。
v1.1.0：同步上游 pdddk.js v1.2.0，新增「消费券点亮」（点亮任务：查状态 → 开始浏览任务 → 等待 → 完成任务 → 复查进度）。
  从上游移植：ETag 请求头、access_from 记录、消费券页 encrypt_access_from 抓取与自动刷新、设备限制重试、
  状态码表、任务时长等待上限（LIGHT_MAX_WAIT）等；并接入本仓库的任务预算 deadline 与模板开关（LIGHT_DISABLED / NOTIFY_LIGHT）。
v1.1.1（复审修正）：
  - start_task 前按「请求超时 + 12 秒」守卫剩余预算，预算不足就不开始；若开始后预算仍不足，改为立即尝试 end_task 收尾，不再把任务晾在半路；
  - 点亮不可点亮状态（21 点亮中 / 25 点亮失败 / 28、29 需解锁 / 30 版本不支持 / 其它非可点亮状态）在 NOTIFY_LIGHT 开启时会通知；
  - CK 失效通知在 NOTIFY_CHECKIN 或 NOTIFY_LIGHT（且点亮启用）任一开启时都会发，避免双开关组合整轮静默。
v1.1.2（老残余清理）：
  - 抽奖日判定改到已打卡判定之后（抽奖日当天已签到会正确报今日已打卡，而不是抽奖日跳过）；
  - start_task 未成功且记录过活动页 / 有 encrypt 时，刷新入口参数后重试一次；
  - 日志不再打印 uid 明文和响应 body 截断，uid 改为掩码、body 只记长度；
  - PDD_RUN_TIMEOUT 在脚本内 clamp 5-600，YAML 调度 timeout 固定为 600 兜底（不再直接把占位符填进 timeout）。
v1.1.3（切账号复审）：
  - start_task 失败刷新入口参数后的重试前也过一遍预算守卫，刷新 GET 花太久就直接放弃重试，不再制造半截任务。
v1.2.0（Cookie 保活）：
  - 打卡 / 点亮接口响应里的 Set-Cookie 会合并回 state（PDDAccessToken 变化时同步更新 token），
    服务端若在响应里续期登录 Cookie，cron 自己就能把 CK 续上，不用等打开 App 抓包。
v1.2.1（响应复审）：
  - 吸收响应 Set-Cookie 前要求 fresh state 的 uid 与本轮 st.uid 一致（token 也未被抓包改名），否则整份跳过；
  - Set-Cookie 的 pdd_user_id / pdd_user_uin 同步回 st.uid / st.uin；
  - 过期判定补全（空值 / Max-Age<=0 / Expires 过去时间），token 只删不设空；
  - GET 活动页刷新 encrypt 的响应也吸收 Set-Cookie。
v1.2.2（通知 Cookie 误捕获）：
  - 打卡/点亮的请求补上 accesstoken 头（与 Cookie 里的 PDDAccessToken 同值）；
    响应 Set-Cookie 的登录凭证只在自己发出的、带当前 accesstoken 的请求里吸收——
    通知/落地页那种只有 Cookie、没有 accesstoken 头的响应不会覆盖 token。
读取 pdd-checkin-capture.js 存下的 CK（ctx.storage 的 pdd_qx_state_v1），
调拼多多百亿补贴会员页打卡接口：
  POST https://m.pinduoduo.net/proxy/api/api/brand-burberry/bybt_point/index
  POST https://m.pinduoduo.net/proxy/api/api/brand-burberry/bybt_point/manual_sign
逻辑与上游 ZenmoFeiShi/Qx pdddk.js v1.2.0 的 pddCron 逐项对应（v1.0.0 打卡部分 + v1.2.0 点亮部分）：
  - 无 CK / CK 不完整 → 通知提醒去打开打卡页
  - 先查状态：已打卡 / 抽奖日 / 暂不可打卡 → 只通知、不再发签到请求
  - 可打卡 → 发 manual_sign，等 1 秒复查 index，通知里带积分变化与本周已签天数
  - 失效码（40001 / 40003 / 43058）→ 提示重新捕获 CK
  - 风控码（54001 / 54002 / 54003 / 43042 / 10018 或文案含 风控/验证/拦截/频繁/异常/anti）→ 标题写「打卡被风控」
环境变量（由 YAML 模板参数传入，全部可选）：
  PDD_NOTIFY_CHECKIN    true/false  是否发通知（默认 true）
  PDD_RUN_TIMEOUT       秒         任务超时预算（默认 180，和 schedule timeout 是同一个值）
  PDD_LIGHT_DISABLED    true/false 是否停用消费券点亮（默认 false）
  PDD_NOTIFY_LIGHT      true/false 点亮结果是否通知（默认 true）
  PDD_LIGHT_MAX_WAIT    秒         点亮浏览任务等待上限（默认 55，范围 5-180）
  PDD_REQUEST_TIMEOUT   秒         单次请求超时（默认 20，clamp 5-120）
  PDD_POLICY            策略名      请求出口策略（空 = 跟随默认）
  PDD_DEFAULT_UA        字符串      没抓到 UA 时的兜底 UA
  PDD_PAGE_URL          字符串      没抓到打卡页 Referer 时的兜底地址
v1.0.1（复审修正）：
  - 业务失败判定补上「只有 error_code 没有 success 字段」的错误响应，风控码/错误码不再被当成「暂不可打卡」；
  - 保存 lastRunDate / lastResult 前重新读取状态再写回，避免覆盖运行期间抓包脚本新写入的 CK；
  - POLICY 支持小写 direct / reject / proxy 自动归一（direct→DIRECT 等）。
v1.0.2（二次复审）：
  - 任务超时与单次请求超时协调：跑脚本时按 PDD_RUN_TIMEOUT 留 2s 余量算截止时间，
    每次请求超时收紧到 min(REQUEST_TIMEOUT, 剩余时间-0.2s)，剩余不足就停手，避免被 Egern 掐断前没通知；
  - 复查 index 后只有状态为 signed 才算确认成功；复查仍可打卡等状态改报「打卡结果待确认」且不写 signed；
  - 当天已成功（lastRunDate=今天 且 lastResult=signed）时静默跳过，重复触发不再重复发通知；
  - ctx.http.post 显式 credentials: "omit"，不让 Egern cookie 罐叠加/覆盖手动拼的 Cookie 头。
v1.0.3（真机修正）：
  - signInStatus 实测是「本周已签天数」（周一重置，12/19 六=1、12/20 日=2、12/21 一=1），
    不是跨周连续打卡天数；通知里的「连续打卡」改成本周已签。
  - 复查失败 / 剩余时间不足不再按签到接口「成功」直接写 signed：改通知「打卡结果待确认」、
    写 lastResult=unconfirmed，下轮触发仍会复查，不会被当天静默跳过。
  - manual_sign 返回「已打卡」文案时也写 lastRunDate / lastResult=signed，多次 cron 不再重复通知。
*/
const PDD_NAME = "拼多多打卡";
const PDD_STATE_KEY = "pdd_qx_state_v1";
const PDD_API_BASE = "https://m.pinduoduo.net/proxy/api/api";
const PDD_DEFAULT_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Model/iPhone15,3 phh_ios_version/8.35.0 phh_ios_build/202612071710 pversion/0";
const PDD_PAGE_URL = "https://m.pinduoduo.net/tandy_vase.html?__rp_name=xbrand_points_landing&_pdd_fs=1&_pdd_tc=ffffff&_pdd_sbs=1&access_from=home&anchor_module=point_sign_module";

function pddEnvStr(env, key, fallback) {
  const raw = env ? env[key] : undefined;
  if (raw === undefined || raw === null) return fallback;
  const s = String(raw).trim();
  return s === "" ? fallback : s;
}

function pddEnvBool(env, key, fallback) {
  const raw = env ? env[key] : undefined;
  if (raw === undefined || raw === null) return fallback;
  const s = String(raw).trim().toLowerCase();
  if (s === "") return fallback;
  if (/^(false|0|off|no)$/.test(s)) return false;
  if (/^(true|1|on|yes)$/.test(s)) return true;
  return fallback;
}

function pddEnvNum(env, key, fallback, min, max) {
  const raw = env ? env[key] : undefined;
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  let n = Number(raw);
  if (!isFinite(n)) return fallback;
  if (n < min) n = min;
  if (n > max) n = max;
  return n;
}

function pddError(err) {
  return (err && (err.message || err.error)) || String(err || "未知错误");
}

function pddLog(text) {
  try { console.log("[拼多多打卡] " + text); } catch (e) {}
}

function pddMaskId(v) {
  const s = String(v || "");
  if (!s) return "无";
  if (s.length <= 4) return "***";
  return "***" + s.slice(-2);
}

function pddSleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

// 在任务预算内等待：剩余不足 reserve 就返回 false，否则最多等 ms 毫秒（不够整段时等剩余时间）
async function pddWaitWithin(ms, deadline, reserve) {
  const left = deadline - Date.now() - (reserve || 0);
  if (left <= 0) return false;
  await pddSleep(Math.min(ms, left));
  return left >= ms;
}

function pddNum(val, fallback) {
  const n = Number(val);
  return isFinite(n) ? n : fallback;
}

function pddVal(obj, keys) {
  if (!obj || typeof obj !== "object") return undefined;
  for (let i = 0; i < keys.length; i++) {
    const v = obj[keys[i]];
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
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

// 只补个别字段：先重新读最新状态再合并写回，避免覆盖抓包脚本期间写入的新 CK
function pddSavePatch(ctx, patch) {
  const fresh = pddLoad(ctx);
  Object.keys(patch || {}).forEach(function (k) { fresh[k] = patch[k]; });
  pddSave(ctx, fresh);
}

function pddCookieLine(map) {
  return Object.keys(map || {})
    .filter(function (k) { return map[k] !== undefined && map[k] !== ""; })
    .map(function (k) { return k + "=" + map[k]; })
    .join("; ");
}

function pddBuildCookie(st) {
  const map = Object.assign({}, st.cookies || {});
  if (st.token) map.PDDAccessToken = st.token;
  if (st.uid) map.pdd_user_id = st.uid;
  if (st.uin) map.pdd_user_uin = st.uin;
  return pddCookieLine(map);
}

function pddEtagOf(st) {
  return st.etag || (st.cookies && (st.cookies.ETag || st.cookies.etag)) || "";
}

function pddNormalizePolicy(policy) {
  const s = String(policy || "").trim();
  if (!s) return "";
  const low = s.toLowerCase();
  if (low === "direct") return "DIRECT";
  if (low === "reject") return "REJECT";
  if (low === "proxy") return "Proxy";
  return s;
}

function pddReadConfig(ctx) {
  const env = (ctx && ctx.env) || {};
  const runTimeout = pddEnvNum(env, "PDD_RUN_TIMEOUT", 180, 5, 600);
  return {
    notify: pddEnvBool(env, "PDD_NOTIFY_CHECKIN", true),
    runBudgetMs: Math.max(1000, Math.round(runTimeout * 1000) - 2000),
    requestTimeoutMs: Math.round(pddEnvNum(env, "PDD_REQUEST_TIMEOUT", 20, 5, 120) * 1000),
    policy: pddNormalizePolicy(pddEnvStr(env, "PDD_POLICY", "")),
    defaultUa: pddEnvStr(env, "PDD_DEFAULT_UA", PDD_DEFAULT_UA),
    defaultPageUrl: pddEnvStr(env, "PDD_PAGE_URL", PDD_PAGE_URL),
    lightDisabled: pddEnvBool(env, "PDD_LIGHT_DISABLED", false),
    notifyLight: pddEnvBool(env, "PDD_NOTIFY_LIGHT", true),
    lightMaxWaitSec: pddEnvNum(env, "PDD_LIGHT_MAX_WAIT", 55, 5, 180)
  };
}

// CK 失效属于打卡/点亮共用错误：任一通知开关开着就提示，避免 NOTIFY_CHECKIN=false + NOTIFY_LIGHT=true 时整轮静默
function pddNotifyAuth(ctx, cfg, body) {
  if (!cfg.notify && !(cfg.notifyLight && !cfg.lightDisabled)) return;
  try { ctx.notify({ title: PDD_NAME, subtitle: "拼多多 CK 已失效", body: body || "" }); } catch (e) {}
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

// 打卡请求的响应里若带 Set-Cookie（登录 Cookie 续期），合并进 state 并同步本轮 st
function pddAbsorbSetCookies(ctx, st, headers) {
  const lines = pddSetCookieLines(headers);
  if (!lines.length) return;
  const fresh = pddLoad(ctx);
  // 运行期间切了账号 / token 已被抓包更新 → 不要拿旧账号的响应覆盖新 state
  if ((fresh.uid || "") !== (st.uid || "")) {
    pddLog("响应 Set-Cookie 账号归属不一致，跳过吸收");
    return;
  }
  if (st.token && fresh.token && st.token !== fresh.token) {
    pddLog("响应 Set-Cookie 期间 token 已被更新，跳过吸收");
    return;
  }
  if (!fresh.cookies || typeof fresh.cookies !== "object") fresh.cookies = {};
  let changed = false;
  let tokenChanged = false;
  lines.forEach(function (line) {
    const c = pddParseSetCookie(line);
    if (!c) return;
    if (c.expired) {
      if (c.name in fresh.cookies) {
        delete fresh.cookies[c.name];
        changed = true;
      }
      if (c.name === "PDDAccessToken" && fresh.token) {
        delete fresh.token;
        tokenChanged = true;
        changed = true;
      }
      if (c.name === "pdd_user_id" && fresh.uid) {
        delete fresh.uid;
        changed = true;
      }
      if (c.name === "pdd_user_uin" && fresh.uin) {
        delete fresh.uin;
        changed = true;
      }
    } else {
      if (fresh.cookies[c.name] !== c.value) {
        fresh.cookies[c.name] = c.value;
        changed = true;
      }
      if (c.name === "PDDAccessToken" && fresh.token !== c.value) {
        fresh.token = c.value;
        tokenChanged = true;
        changed = true;
      }
      if (c.name === "pdd_user_id" && c.value !== "0" && fresh.uid !== c.value) {
        fresh.uid = c.value;
        changed = true;
      }
      if (c.name === "pdd_user_uin" && fresh.uin !== c.value) {
        fresh.uin = c.value;
        changed = true;
      }
    }
  });
  if (!changed) return;
  fresh.updatedAt = Date.now();
  pddSave(ctx, fresh);
  st.cookies = fresh.cookies;
  if (fresh.token !== undefined) st.token = fresh.token;
  else delete st.token;
  if (fresh.uid !== undefined) st.uid = fresh.uid;
  else delete st.uid;
  if (fresh.uin !== undefined) st.uin = fresh.uin;
  else delete st.uin;
  if (tokenChanged) pddLog("响应 Set-Cookie 刷新了 PDDAccessToken");
}

async function pddPost(ctx, cfg, st, path, payload, deadline) {
  const remain = deadline - Date.now();
  if (remain < 1500) throw new Error("运行时间不足");
  const url = PDD_API_BASE + path + (path.indexOf("?") >= 0 ? "&" : "?") +
    "pdduid=" + encodeURIComponent(st.uid || "0");
  const headers = {
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh-Hans;q=0.9",
    "Content-Type": "application/json;charset=UTF-8",
    "Origin": "https://m.pinduoduo.net",
    "Referer": st.pageUrl || cfg.defaultPageUrl,
    "User-Agent": st.ua || cfg.defaultUa,
    "Cookie": pddBuildCookie(st),
    "p-mode": "1"
  };
  if (st.token) headers["accesstoken"] = st.token;
  if (st.antiToken) headers["anti-token"] = st.antiToken;
  const etag = pddEtagOf(st);
  if (etag) headers["ETag"] = etag;

  const opts = {
    headers: headers,
    body: JSON.stringify(payload || {}),
    timeout: Math.min(cfg.requestTimeoutMs, Math.max(1000, remain - 200)),
    credentials: "omit"
  };
  if (cfg.policy) opts.policy = cfg.policy;

  let resp;
  try {
    resp = await ctx.http.post(url, opts);
  } catch (e) {
    const msg = pddError(e);
    throw new Error(/timed?\s*out|timeout|超时/i.test(msg) ? "请求超时" : msg);
  }
  let raw = "";
  try { raw = await resp.text(); } catch (e) { raw = ""; }
  let json = null;
  try { json = JSON.parse(raw); } catch (e) { json = null; }
  try { pddAbsorbSetCookies(ctx, st, resp && resp.headers); } catch (e) {}
  return { status: resp && resp.status, json: json, body: raw };
}

function pddRespCode(json) {
  if (!json || typeof json !== "object") return null;
  if (json.error_code !== undefined && json.error_code !== null) return pddNum(json.error_code, null);
  if (json.errorCode !== undefined && json.errorCode !== null) return pddNum(json.errorCode, null);
  return null;
}

function pddRespMsg(json) {
  if (!json || typeof json !== "object") return "";
  return String(json.error_msg || json.errorMsg || json.message || json.toast || "");
}

function pddIsAuthFail(json) {
  const code = pddRespCode(json);
  return code === 40001 || code === 40003 || code === 43058;
}

// 业务失败判定：有 success:false，或带着非 0 业务码（有些错误响应只有 error_code 没有 success 字段）
function pddIsFailure(json) {
  if (!json || typeof json !== "object") return true;
  if (json.success === false) return true;
  const code = pddRespCode(json);
  return code !== null && code !== 0;
}

function pddIsRisk(json) {
  const code = pddRespCode(json);
  const msg = pddRespMsg(json);
  return code === 54001 || code === 54002 || code === 54003 || code === 43042 || code === 10018 ||
    /风控|验证|拦截|频繁|异常|anti/i.test(msg);
}

function pddAnalyzeIndex(json) {
  const root = (json && (json.result || json.data)) || {};
  const signIn = root.signIn || root.sign_in || {};
  const rawList = signIn.sevenSignItemList || signIn.seven_sign_item_list || [];
  const list = Array.isArray(rawList) ? rawList : [];
  const btn = signIn.signBtnStatus !== undefined ? pddNum(signIn.signBtnStatus, -1) : pddNum(signIn.sign_btn_status, -1);
  let today = null;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (it && (it.todayItem === true || it.today_item === true)) { today = it; break; }
  }
  if (!today) {
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (it && (pddNum(it.status, -1) === 0 || pddNum(it.status, -1) === 3)) { today = it; break; }
    }
  }
  const status = today ? pddNum(today.status, -1) : -1;
  const isDraw = !!(today && (today.isDraw === true || today.is_draw === true));
  let state = "unknown";
  // 先判已打卡再判抽奖日：抽奖日当天已签到应显示 signed，不能被 draw 盖掉
  if (today && (status === 1 || status === 3)) state = "signed";
  else if (isDraw) state = "draw";
  else if (today && status === 0) state = "can";
  else if (!today && btn === 0) state = "can";
  else if (!today && btn > 0) state = "signed";
  else if (status === 4) state = "notSign";
  // signInStatus：实测为本周已签天数（周一重置），不是连续天数
  const daysRaw = signIn.signInStatus !== undefined ? signIn.signInStatus : signIn.sign_in_status;
  const days = daysRaw !== undefined && daysRaw !== null && daysRaw !== "" && isFinite(Number(daysRaw)) ? Number(daysRaw) : null;
  const pointRaw = root.point !== undefined ? root.point : root.userPoint;
  const point = pointRaw !== undefined && pointRaw !== null && pointRaw !== "" && isFinite(Number(pointRaw)) ? Number(pointRaw) : null;
  return {
    state: state,
    status: status,
    btn: btn,
    isDraw: isDraw,
    days: days,
    point: point,
    hasSignModule: !!(root.signIn || root.sign_in)
  };
}

function pddSummary(info) {
  const parts = [];
  if (info && info.point !== null && info.point !== undefined) parts.push("积分：" + info.point);
  // signInStatus 是「本周已签到天数」（周重置），不是跨周连续打卡
  if (info && info.days !== null && info.days !== undefined) parts.push("本周已签：" + info.days + " 天");
  return parts.join("\n");
}

function pddToday() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

// 打卡只改 lastRunDate / lastResult：写回前重新读一遍，避免把本轮运行期间抓包脚本写入的新 CK 覆盖掉
function pddMarkRun(ctx, result) {
  const fresh = pddLoad(ctx);
  fresh.lastRunDate = pddToday();
  fresh.lastResult = result;
  pddSave(ctx, fresh);
}

let pddAuthFailed = false;

async function pddSignCron(ctx, cfg, deadline) {
  const notify = function (subtitle, body) {
    if (!cfg.notify) return;
    try { ctx.notify({ title: PDD_NAME, subtitle: subtitle || "", body: body || "" }); } catch (e) {}
  };

  const st = pddLoad(ctx);
  const today = pddToday();
  if (st.lastRunDate === today && st.lastResult === "signed") {
    pddLog("今日已打卡成功（" + today + "），本轮静默跳过");
    return;
  }
  if (!st.token && !st.uid) {
    notify("未获取到 CK", "请先打开拼多多 → 百亿补贴会员页（打卡页）一次，自动获取登录凭证");
    return;
  }
  if (!st.token || !st.uid) {
    notify("CK 不完整", "缺少 " + (!st.token ? "PDDAccessToken" : "pdd_user_id") + "，请打开拼多多百亿补贴会员页一次");
    return;
  }
  pddLog("开始：uid=" + pddMaskId(st.uid) + "，token 长度=" + st.token.length);

  let indexRes;
  try {
    indexRes = await pddPost(ctx, cfg, st, "/brand-burberry/bybt_point/index", { access_from: "home", isPostRisk: true }, deadline);
  } catch (e) {
    notify("打卡失败", "网络请求失败：" + pddError(e));
    return;
  }
  pddLog("index HTTP=" + indexRes.status + " bodyLen=" + String(indexRes.body || "").length);

  if (pddIsAuthFail(indexRes.json)) {
    pddAuthFailed = true;
    pddNotifyAuth(ctx, cfg, "请打开拼多多 App 或百亿补贴会员打卡页一次，自动捕获新的 CK");
    return;
  }
  if (pddIsFailure(indexRes.json)) {
    const msg = pddRespMsg(indexRes.json) || ("HTTP " + indexRes.status);
    const code = pddRespCode(indexRes.json);
    notify(pddIsRisk(indexRes.json) ? "打卡被风控" : "打卡失败", (code !== null ? "错误码：" + code + "\n" : "") + msg);
    return;
  }

  const before = pddAnalyzeIndex(indexRes.json);
  pddLog("状态=" + before.state + "，btn=" + before.btn + "，今日status=" + before.status + "，积分=" + before.point + "，连续=" + before.days);

  if (before.state === "signed") {
    notify("今日已打卡", pddSummary(before) || "明日可继续打卡");
    pddMarkRun(ctx, "signed");
    return;
  }
  if (before.state === "draw") {
    notify("今日为打卡抽奖日", "已跳过，不自动抽奖" + (pddSummary(before) ? "\n" + pddSummary(before) : ""));
    pddMarkRun(ctx, "draw");
    return;
  }
  if (before.state !== "can") {
    notify("今日暂不可打卡", (before.hasSignModule ? "未找到可打卡状态" : "页面未返回打卡模块") +
      (pddSummary(before) ? "\n" + pddSummary(before) : ""));
    pddMarkRun(ctx, "unknown");
    return;
  }

  let signRes;
  try {
    signRes = await pddPost(ctx, cfg, st, "/brand-burberry/bybt_point/manual_sign", { is_draw: false, isPostRisk: true }, deadline);
  } catch (e) {
    notify("打卡失败", "签到请求失败：" + pddError(e));
    return;
  }
  pddLog("manual_sign HTTP=" + signRes.status + " bodyLen=" + String(signRes.body || "").length);

  if (pddIsAuthFail(signRes.json)) {
    pddAuthFailed = true;
    pddNotifyAuth(ctx, cfg, "请打开拼多多 App 或百亿补贴会员打卡页一次，自动捕获新的 CK");
    return;
  }
  if (pddIsFailure(signRes.json)) {
    const msg = pddRespMsg(signRes.json) || ("HTTP " + signRes.status);
    const code = pddRespCode(signRes.json);
    // 上游正则只认「已打卡/已签到/已签/重复」，补上「打过卡」（如「您今天已经打过卡了」）
    if (/已打卡|已签到|已签|打过卡|重复/.test(msg)) {
      notify("今日已打卡", (pddSummary(before) ? pddSummary(before) + "\n" : "") + msg);
      pddMarkRun(ctx, "signed");
      return;
    }
    notify(pddIsRisk(signRes.json) ? "打卡被风控" : "打卡失败", (code !== null ? "错误码：" + code + "\n" : "") + msg);
    return;
  }

  const signResult = (signRes.json && (signRes.json.result || {})) || {};
  const toast = String(signResult.toast || signRes.json.toast || "").trim();

  let recheck = null;
  if (deadline - Date.now() < 3000) {
    pddLog("剩余时间不足，跳过复查");
  } else {
    await pddSleep(Math.min(1000, Math.max(0, deadline - Date.now() - 2000)));
    try {
      const again = await pddPost(ctx, cfg, st, "/brand-burberry/bybt_point/index", { access_from: "home", isPostRisk: true }, deadline);
      if (!pddIsFailure(again.json) && !pddIsAuthFail(again.json)) recheck = pddAnalyzeIndex(again.json);
    } catch (e) {
      pddLog("复查失败：" + pddError(e));
    }
  }

  // 复查拿到的状态不是 signed（例如仍显示可打卡）→ 不能当成功报，也不能写 signed
  // 复查没拿到结果（网络失败 / 剩余时间不足）：不报成功、不写 signed，留给下一轮复查
  if (!recheck) {
    const parts = [];
    if (toast) parts.push(toast);
    parts.push("签到接口返回成功，但复查未完成（网络失败或剩余时间不足），结果待确认");
    if (pddSummary(before)) parts.push(pddSummary(before));
    notify("打卡结果待确认", parts.join("\n"));
    pddMarkRun(ctx, "unconfirmed");
    return;
  }

  // 复查拿到的状态不是 signed（例如仍显示可打卡）→ 也不能当成功报
  if (recheck.state !== "signed") {
    const parts = [];
    if (toast) parts.push(toast);
    parts.push("签到接口返回成功，但复查状态为「" + recheck.state + "」，可能没有签上");
    if (pddSummary(recheck)) parts.push(pddSummary(recheck));
    notify("打卡结果待确认", parts.join("\n"));
    pddMarkRun(ctx, "unconfirmed");
    return;
  }

  const after = recheck;
  const lines = [];
  if (toast) lines.push(toast);
  if (after.point !== null && before.point !== null && after.point !== before.point) {
    lines.push("积分：" + before.point + " → " + after.point + "（+" + (after.point - before.point) + "）");
  } else if (after.point !== null) {
    lines.push("积分：" + after.point);
  }
  if (after.days !== null && after.days !== undefined) lines.push("本周已签：" + after.days + " 天");
  notify("拼多多打卡成功", lines.join("\n") || "打卡完成");

  pddMarkRun(ctx, "signed");
}

const PDD_LIGHT_INDEX = "/brand-sega/special-sale-coupon/index";
const PDD_LIGHT_START = "/brand-sega/light-up/start_task";
const PDD_LIGHT_END = "/brand-sega/light-up/end_task";
const PDD_LIGHT_STATUS_TEXT = {
  20: "可点亮",
  21: "点亮中",
  22: "今日已点亮",
  23: "可点亮",
  24: "已达标待兑换",
  25: "点亮失败",
  26: "已兑换",
  27: "已兑换",
  28: "需解锁",
  29: "需解锁",
  30: "版本不支持",
  40: "待领券",
  41: "补券中",
  99: "设备限制"
};

function pddLightEncryptOf(st) {
  return st.lightEncrypt || st.encryptAccessFrom || "";
}

function pddLightPayload(st, extra, enc) {
  const body = { isPostRisk: true };
  const af = st.lightAccessFrom || st.accessFrom;
  if (af) body.access_from = af;
  const e = enc !== undefined ? enc : pddLightEncryptOf(st);
  if (e) body.encrypt_access_from = e;
  return Object.assign(body, extra || {});
}

async function pddFetchPage(ctx, cfg, st, url, deadline) {
  const remain = deadline - Date.now();
  if (remain < 1500) throw new Error("运行时间不足");
  const headers = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh-Hans;q=0.9",
    "Referer": "https://m.pinduoduo.net/index.html",
    "User-Agent": st.ua || cfg.defaultUa,
    "Cookie": pddBuildCookie(st)
  };
  if (st.token) headers["accesstoken"] = st.token;
  const pageEtag = pddEtagOf(st);
  if (pageEtag) headers["ETag"] = pageEtag;
  const opts = {
    headers: headers,
    timeout: Math.min(cfg.requestTimeoutMs, Math.max(1000, remain - 200)),
    credentials: "omit"
  };
  if (cfg.policy) opts.policy = cfg.policy;
  let resp;
  try {
    resp = await ctx.http.get(url, opts);
  } catch (e) {
    const msg = pddError(e);
    throw new Error(/timed?\s*out|timeout|超时/i.test(msg) ? "请求超时" : msg);
  }
  let body = "";
  try { body = await resp.text(); } catch (e) { body = ""; }
  try { pddAbsorbSetCookies(ctx, st, resp && resp.headers); } catch (e) {}
  return { status: resp && resp.status, body: body };
}

function pddExtractLightEncrypt(html) {
  const s = String(html || "");
  const m = s.match(/"encrypt_access_from"\s*:\s*"([^"]+)"/);
  if (m) return m[1];
  const m2 = s.match(/encrypt_access_from(?:=|%3D)([^&"'\\]+)/i);
  if (m2) {
    try { return decodeURIComponent(m2[1]); } catch (e) { return m2[1]; }
  }
  return "";
}

async function pddRefreshLightEncrypt(ctx, cfg, st, deadline) {
  if (!st.bsPageUrl) return "";
  const res = await pddFetchPage(ctx, cfg, st, st.bsPageUrl, deadline);
  if (!res || res.status !== 200) return "";
  const enc = pddExtractLightEncrypt(res.body);
  if (enc) {
    if (enc !== st.lightEncrypt) {
      st.lightEncrypt = enc;
      pddSavePatch(ctx, { lightEncrypt: enc });
    }
    return enc;
  }
  return "";
}

function pddLightUnwrap(json) {
  const root = (json && (json.result || json.data)) || {};
  if (root && typeof root === "object" && root.data && typeof root.data === "object") return { outer: root, data: root.data };
  return { outer: root || {}, data: root || {} };
}

async function pddLightIndex(ctx, cfg, st, deadline, enc) {
  const res = await pddPost(ctx, cfg, st, PDD_LIGHT_INDEX,
    pddLightPayload(st, { access_from: st.lightAccessFrom || st.accessFrom || "home" }, enc), deadline);
  const json = res.json;
  const root = (json && (json.result || json.data)) || {};
  const lm = pddVal(root, ["light_up_module", "lightUpModule"]) || {};
  return {
    res: res,
    json: json,
    ok: !!(json && !pddIsFailure(json) && !pddIsAuthFail(json)),
    auth: pddIsAuthFail(json),
    status: pddNum(pddVal(lm, ["activity_status", "activityStatus"]), -1),
    cur: pddNum(pddVal(lm, ["current_num", "currentNum"]), -1),
    target: pddNum(pddVal(lm, ["target_num", "targetNum"]), -1),
    text: String(pddVal(lm, ["narrow_style_text", "narrowStyleText"]) || "")
  };
}

async function pddLightStart(ctx, cfg, st, deadline) {
  const res = await pddPost(ctx, cfg, st, PDD_LIGHT_START, pddLightPayload(st), deadline);
  const u = pddLightUnwrap(res.json);
  return {
    res: res,
    json: res.json,
    auth: pddIsAuthFail(res.json),
    code: pddNum(pddVal(u.outer, ["code"]), null),
    msg: String(pddVal(u.outer, ["msg"]) || pddRespMsg(res.json) || ""),
    status: pddNum(pddVal(u.data, ["status"]), -1),
    toast: String(pddVal(u.data, ["toast"]) || ""),
    taskId: pddVal(u.data, ["taskId", "task_id"]),
    duration: pddNum(pddVal(u.data, ["taskDuration", "task_duration"]), NaN)
  };
}

async function pddLightEnd(ctx, cfg, st, deadline, taskId) {
  const res = await pddPost(ctx, cfg, st, PDD_LIGHT_END, pddLightPayload(st, { task_id: taskId }), deadline);
  const u = pddLightUnwrap(res.json);
  return {
    res: res,
    json: res.json,
    auth: pddIsAuthFail(res.json),
    code: pddNum(pddVal(u.outer, ["code"]), null),
    msg: String(pddVal(u.outer, ["msg"]) || pddRespMsg(res.json) || ""),
    status: pddNum(pddVal(u.data, ["status"]), -1),
    toast: String(pddVal(u.data, ["toast"]) || ""),
    allSuccess: !!(pddVal(u.data, ["allSuccess", "all_success"]) === true),
    failCode: pddVal(u.data, ["failCode", "fail_code"])
  };
}

function pddLightProgress(idx) {
  if (idx && idx.cur >= 0 && idx.target > 0) return "点亮进度：" + idx.cur + "/" + idx.target;
  return "";
}

async function pddLightUpCron(ctx, cfg, deadline) {
  const notifyL = function (subtitle, body) {
    if (!cfg.notifyLight) return;
    try { ctx.notify({ title: PDD_NAME, subtitle: subtitle || "", body: body || "" }); } catch (e) {}
  };

  const st = pddLoad(ctx);
  if (!st.token || !st.uid) return;
  if (deadline - Date.now() < 15000) {
    pddLog("点亮：剩余时间不足，跳过");
    return;
  }
  let enc = pddLightEncryptOf(st);
  let encSource = st.lightEncrypt ? "页面" : (st.encryptAccessFrom ? "旧缓存" : "无");
  if (!st.lightEncrypt && st.bsPageUrl) {
    try {
      const fetched = await pddRefreshLightEncrypt(ctx, cfg, st, deadline);
      if (fetched) {
        enc = fetched;
        encSource = "自动获取";
      }
    } catch (e) {
      pddLog("点亮：获取入口参数失败：" + pddError(e));
    }
  }
  let idx;
  try {
    idx = await pddLightIndex(ctx, cfg, st, deadline, enc);
  } catch (e) {
    notifyL("消费券点亮失败", "查询状态失败：" + pddError(e));
    return;
  }
  if (idx.ok && (idx.status === 99 || idx.status === 28 || idx.status === -1) && st.bsPageUrl) {
    let fresh = "";
    try {
      fresh = await pddRefreshLightEncrypt(ctx, cfg, st, deadline);
    } catch (e) {
      pddLog("点亮：刷新入口参数失败：" + pddError(e));
    }
    if (fresh && fresh !== enc) {
      enc = fresh;
      encSource = "自动刷新";
      try {
        idx = await pddLightIndex(ctx, cfg, st, deadline, enc);
      } catch (e) {
        notifyL("消费券点亮失败", "查询状态失败：" + pddError(e));
        return;
      }
    }
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (idx.ok && idx.status === 99 && enc) {
      pddLog("点亮：设备限制（99），4 秒后重试（" + attempt + "/2）");
      if (deadline - Date.now() < 8000) {
        pddLog("点亮：剩余时间不足，停止重试");
        break;
      }
      await pddWaitWithin(4000, deadline, 4000);
      try {
        idx = await pddLightIndex(ctx, cfg, st, deadline, enc);
      } catch (e) {
        notifyL("消费券点亮失败", "查询状态失败：" + pddError(e));
        return;
      }
    } else {
      break;
    }
  }
  pddLog("点亮状态=" + idx.status + "（" + (PDD_LIGHT_STATUS_TEXT[idx.status] || "未知") + "），进度=" +
    idx.cur + "/" + idx.target + "，encrypt=" + (enc ? "有" : "无") + "，来源=" + encSource);
  if (idx.auth) {
    pddAuthFailed = true;
    pddNotifyAuth(ctx, cfg, "请打开拼多多 App 或百亿补贴会员打卡页一次，自动捕获新的 CK");
    return;
  }
  if (!idx.ok) {
    const code = pddRespCode(idx.json);
    const msg = pddRespMsg(idx.json) || ("HTTP " + (idx.res && idx.res.status));
    notifyL("消费券查询失败", (code !== null ? "错误码：" + code + "\n" : "") + msg);
    return;
  }
  if (idx.status === 22) {
    pddLog("点亮：今日已点亮");
    return;
  }
  if (idx.status < 0) {
    pddLog("点亮：未返回点亮模块，bodyLen=" + String((idx.res && idx.res.body) || "").length);
    notifyL("消费券点亮不可用", enc ? "接口未返回点亮模块，账号可能未参与该活动" : "未获取到点亮活动，请打开拼多多 → 百亿补贴 → 消费券页一次再运行");
    return;
  }
  if (idx.status === 99) {
    if (!enc) {
      notifyL("消费券点亮缺少入口参数", "请打开拼多多 → 百亿补贴 → 消费券页一次，再运行任务");
    } else {
      pddLog("点亮：设备限制（99），跳过");
      notifyL("消费券点亮未完成", "设备限制（99）：同一设备仅限一个账号，或接口临时限流，请稍后再试");
    }
    return;
  }
  if ((idx.status === 28 || idx.status === 29) && !enc) {
    notifyL("消费券点亮缺少入口参数", "请打开拼多多 → 百亿补贴 → 消费券页一次，再运行任务");
    return;
  }
  if (idx.status !== 20 && idx.status !== 23) {
    if ([24, 26, 27, 40, 41].indexOf(idx.status) >= 0 && idx.target > 0 && idx.cur >= idx.target) {
      pddLog("点亮：已集满 " + idx.cur + "/" + idx.target + "（" + (PDD_LIGHT_STATUS_TEXT[idx.status] || "未知") + "）");
    } else {
      const stText = PDD_LIGHT_STATUS_TEXT[idx.status] || "未知";
      pddLog("点亮：当前不可点亮（" + idx.status + " " + stText + "），跳过");
      if (idx.status === 21) {
        notifyL("消费券点亮进行中", "当前状态：点亮中（21），任务可能正在进行，本轮跳过");
      } else if (idx.status === 25) {
        notifyL("消费券点亮失败", "当前状态：点亮失败（25）");
      } else {
        notifyL("消费券点亮未完成", "当前状态：" + idx.status + "（" + stText + "），本轮跳过");
      }
    }
    return;
  }
  if (idx.target > 0 && idx.cur >= idx.target) {
    pddLog("点亮：已集满 " + idx.cur + "/" + idx.target);
    return;
  }
  // 开始任务前要留够：这次 start_task 请求最坏耗时 + 12 秒（等待与 end/复查）
  const startGuardMs = Math.min(120000, cfg.requestTimeoutMs + 12000);
  if (deadline - Date.now() < startGuardMs) {
    pddLog("点亮：剩余时间不足（<" + startGuardMs + "ms），未开始浏览任务");
    notifyL("消费券点亮未完成", "剩余时间不足，未开始浏览任务");
    return;
  }

  let start = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt > 1 && deadline - Date.now() < startGuardMs) {
      pddLog("点亮：刷新入口参数后剩余时间不足，不再重试 start_task");
      break;
    }
    try {
      start = await pddLightStart(ctx, cfg, st, deadline);
    } catch (e) {
      notifyL("消费券点亮失败", "开始任务失败：" + pddError(e));
      return;
    }
    pddLog("start_task" + (attempt > 1 ? "（重试）" : "") + " status=" + start.status + " code=" + start.code +
      " taskId=" + (start.taskId ? "有" : "无") + " duration=" + start.duration +
      " toast=" + start.toast + " msg=" + start.msg);
    if (start.auth) {
      pddAuthFailed = true;
      pddNotifyAuth(ctx, cfg, "请打开拼多多 App 或百亿补贴会员打卡页一次，自动捕获新的 CK");
      return;
    }
    if (start.status === 0 && start.taskId) break;
    // start 失败（常见是 encrypt 过期）：有活动页 / 入口参数就刷新一次后重试
    if (attempt === 1 && st.bsPageUrl && enc) {
      let fresh = "";
      try {
        fresh = await pddRefreshLightEncrypt(ctx, cfg, st, deadline);
      } catch (e) {
        pddLog("点亮：刷新入口参数失败：" + pddError(e));
      }
      if (fresh && fresh !== enc) {
        enc = fresh;
        pddLog("点亮：start_task 未成功，刷新入口参数后重试一次");
        continue;
      }
    }
    break;
  }
  if (!start || start.status !== 0 || !start.taskId) {
    const reason = start ? (start.toast || start.msg || ("status=" + start.status)) : "无响应";
    notifyL("消费券点亮失败", "开始任务未成功" +
      (start && start.code !== null && start.code !== undefined ? "（" + start.code + "）" : "") + "\n" + reason);
    return;
  }
  const taskId = String(start.taskId);
  let secs = isFinite(start.duration) && start.duration > 0 ? Math.ceil(start.duration) : 0;
  if (secs > cfg.lightMaxWaitSec) {
    pddLog("点亮：任务时长 " + secs + " 秒超过上限 " + cfg.lightMaxWaitSec + " 秒，按上限等待");
    secs = cfg.lightMaxWaitSec;
  }
  const budgetSecs = Math.floor((deadline - Date.now() - 8000) / 1000);
  if (budgetSecs < 1) {
    pddLog("点亮：剩余时间不足，立即尝试完成任务");
    secs = 0;
  } else if (secs > budgetSecs) {
    pddLog("点亮：任务时长 " + secs + " 秒超过剩余预算，按 " + budgetSecs + " 秒等待");
    secs = budgetSecs;
  }
  if (secs > 0) {
    pddLog("点亮：浏览任务开始，等待 " + secs + " 秒后完成");
    await pddWaitWithin((secs + 1) * 1000, deadline, 6000);
  } else {
    await pddSleep(300);
  }

  let end = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      end = await pddLightEnd(ctx, cfg, st, deadline, taskId);
    } catch (e) {
      pddLog("end_task 第 " + attempt + " 次请求异常：" + pddError(e));
      if (attempt < 3) {
        if (await pddWaitWithin(2000, deadline, 3000)) continue;
        break;
      }
      notifyL("消费券点亮失败", "完成任务失败：" + pddError(e));
      return;
    }
    pddLog("end_task 第 " + attempt + " 次：status=" + end.status + " code=" + end.code +
      " allSuccess=" + end.allSuccess + " toast=" + end.toast + " msg=" + end.msg);
    if (end.auth) {
      pddAuthFailed = true;
      pddNotifyAuth(ctx, cfg, "请打开拼多多 App 或百亿补贴会员打卡页一次，自动捕获新的 CK");
      return;
    }
    if (end.status === 0) break;
    if (attempt < 3) {
      if (await pddWaitWithin(2000, deadline, 3000)) continue;
      break;
    }
  }

  await pddWaitWithin(800, deadline, 2000);
  let after = null;
  try {
    after = await pddLightIndex(ctx, cfg, st, deadline);
  } catch (e) {
    pddLog("点亮复查失败：" + pddError(e));
  }

  if (end && end.status === 0) {
    const lines = [];
    if (end.toast) lines.push(end.toast);
    lines.push("本次浏览：" + secs + " 秒");
    const prog = pddLightProgress(after);
    if (prog) lines.push(prog);
    if (end.allSuccess || (after && after.target > 0 && after.cur >= after.target)) lines.push("已集满，可到消费券页兑换");
    notifyL("消费券点亮成功", lines.join("\n"));
  } else {
    const lines = [];
    const failCode = end ? end.code : null;
    const failMsg = (end && (end.toast || end.msg)) || "";
    if (failCode !== null && failCode !== undefined) lines.push("错误码：" + failCode);
    if (failMsg) lines.push(failMsg);
    const prog = pddLightProgress(after);
    if (prog) lines.push(prog);
    notifyL("消费券点亮失败", lines.join("\n") || "完成任务未成功");
  }
}

async function pddCron(ctx) {
  const cfg = pddReadConfig(ctx);
  const deadline = Date.now() + cfg.runBudgetMs;
  pddAuthFailed = false;
  await pddSignCron(ctx, cfg, deadline);
  if (pddAuthFailed) return;
  if (cfg.lightDisabled) return;
  try {
    await pddLightUpCron(ctx, cfg, deadline);
  } catch (e) {
    pddLog("消费券点亮异常：" + pddError(e));
    if (cfg.notifyLight) {
      try { ctx.notify({ title: PDD_NAME, subtitle: "消费券点亮异常", body: pddError(e) }); } catch (e2) {}
    }
  }
}

export default async function (ctx) {
  try {
    if (!ctx || !ctx.http || !ctx.storage) {
      pddLog("ctx 缺少 http/storage，跳过");
      return;
    }
    await pddCron(ctx);
  } catch (e) {
    pddLog("cron 异常：" + pddError(e));
    try {
      if (pddEnvBool(ctx && ctx.env, "PDD_NOTIFY_CHECKIN", true)) {
        ctx.notify({ title: PDD_NAME, subtitle: "打卡异常", body: pddError(e) });
      }
    } catch (e2) {}
  }
}
