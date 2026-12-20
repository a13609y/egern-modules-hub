/*
@Name：拼多多打卡（定时任务）
@Author：TG@ZenMoFiShi（原 QX 脚本）；Egern 原生化：a13609y
@date 2026-12-19
@version 1.0.3

由 pdd-checkin.yaml 的 schedule 调用（Egern 原生 ctx 写法）。
读取 pdd-checkin-capture.js 存下的 CK（ctx.storage 的 pdd_qx_state_v1），
调拼多多百亿补贴会员页打卡接口：
  POST https://m.pinduoduo.net/proxy/api/api/brand-burberry/bybt_point/index
  POST https://m.pinduoduo.net/proxy/api/api/brand-burberry/bybt_point/manual_sign
逻辑与上游 ZenmoFeiShi/Qx pdddk.js v1.0.0 的 pddCron 逐项对应：
  - 无 CK / CK 不完整 → 通知提醒去打开打卡页
  - 先查状态：已打卡 / 抽奖日 / 暂不可打卡 → 只通知、不再发签到请求
  - 可打卡 → 发 manual_sign，等 1 秒复查 index，通知里带积分变化与连续天数
  - 失效码（40001 / 40003 / 43058）→ 提示重新捕获 CK
  - 风控码（54001 / 54002 / 54003 / 43042 / 10018 或文案含 风控/验证/拦截/频繁/异常/anti）→ 标题写「打卡被风控」
环境变量（由 YAML 模板参数传入，全部可选）：
  PDD_NOTIFY_CHECKIN    true/false  是否发通知（默认 true）
  PDD_RUN_TIMEOUT       秒         任务超时预算（默认 120，和 schedule timeout 是同一个值）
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

function pddSleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function pddNum(val, fallback) {
  const n = Number(val);
  return isFinite(n) ? n : fallback;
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
  const runTimeout = pddEnvNum(env, "PDD_RUN_TIMEOUT", 120, 5, 600);
  return {
    notify: pddEnvBool(env, "PDD_NOTIFY_CHECKIN", true),
    runBudgetMs: Math.max(1000, Math.round(runTimeout * 1000) - 2000),
    requestTimeoutMs: Math.round(pddEnvNum(env, "PDD_REQUEST_TIMEOUT", 20, 5, 120) * 1000),
    policy: pddNormalizePolicy(pddEnvStr(env, "PDD_POLICY", "")),
    defaultUa: pddEnvStr(env, "PDD_DEFAULT_UA", PDD_DEFAULT_UA),
    defaultPageUrl: pddEnvStr(env, "PDD_PAGE_URL", PDD_PAGE_URL)
  };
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
  if (st.antiToken) headers["anti-token"] = st.antiToken;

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
  if (isDraw) state = "draw";
  else if (today && status === 0) state = "can";
  else if (today && (status === 1 || status === 3)) state = "signed";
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

async function pddCron(ctx) {
  const cfg = pddReadConfig(ctx);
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
  pddLog("开始：uid=" + st.uid + "，token 长度=" + st.token.length);
  const deadline = Date.now() + cfg.runBudgetMs;

  let indexRes;
  try {
    indexRes = await pddPost(ctx, cfg, st, "/brand-burberry/bybt_point/index", { access_from: "home", isPostRisk: true }, deadline);
  } catch (e) {
    notify("打卡失败", "网络请求失败：" + pddError(e));
    return;
  }
  pddLog("index HTTP=" + indexRes.status + " body=" + String(indexRes.body || "").slice(0, 200));

  if (pddIsAuthFail(indexRes.json)) {
    notify("拼多多 CK 已失效", "请打开拼多多 App 或百亿补贴会员打卡页一次，自动捕获新的 CK");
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
  pddLog("manual_sign HTTP=" + signRes.status + " body=" + String(signRes.body || "").slice(0, 200));

  if (pddIsAuthFail(signRes.json)) {
    notify("拼多多 CK 已失效", "请打开拼多多 App 或百亿补贴会员打卡页一次，自动捕获新的 CK");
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
