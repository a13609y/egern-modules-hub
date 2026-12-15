/**
 * 全国实时油价 v4.9.3
 *
 * 现价源：http://m.qiyoujiage.com/（省份 / 城市页面）
 * 历史源：BesFuel（https://github.com/BensonLaur/BesFuel）已核实的发改委调价历史（元/升，真实节点）
 * 预测源：极数本源 全国油价 API（POST https://v1.apizero.cn/api/oil-price，文档 https://apizero.cn/aidocs/oil-price）
 *
 * 数据诚实性（不要造假数据）
 * ─────────────────────────────────────────────────────────────
 * - 「最近调价」的日期 / 方向 / 幅度来自站点页面 tishi 文本（真实），或 BesFuel 最新官方节点
 * - 「涨跌预测」只来自文档写明的 data.forecast 文本（方向 + 元/升区间 / 元/吨；只有统一吨价时按
 *   汽油 0.725 kg/L、柴油 0.835 kg/L 换算成四油品元/升区间并标「约」，不编造 92/95/98 标号差异），且必须同时满足：
 *   预测窗口（data.next_adjustment 的月日）在未来、缓存不超过 15 天；任一不满足就显示「暂无预测」。
 *   历史幅度、过期窗口、本地 10 工作日推算一律不进预测位，绝不把老数据/推算说成预测。
 * - 「下轮预计调价时间」优先用文档 data.next_adjustment 的月/日（标「服务提示」）；无则回退
 *   BesFuel 窗口或本地 10 工作日推算（标「预计」）；窗口已过期显示「待更新」。
 * - 请求配额：文档写明未带 Key 每天 5 次 / QPS 2；本脚本自设北京时区每天最多 1 次请求，
 *   失败也算一次、不即时重试，429（4029 QPS / 4030 额度）当天封停。三尺寸共用同一 storage
 *   缓存与预算键；跨设备 / 跨进程无硬保证（Egern storage 无原子 CAS），读不到预算即故障关闭。
 * - API Key 只放本机 Egern 模块参数（默认空），绝不写入仓库、日志或聊天内容。
 * - 走势图优先用 BesFuel 快照里逐期核实的官方调价历史（最多 10 个真实节点，普通直线连接，
 *   缺口断线、「不作调整」空心点）；未收录则不画曲线，只用本脚本真实抓到的价格快照兜底。
 */

const PAD2 = (n) => String(n).padStart(2, "0");
const MD = (d) => `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
const MDs = (d) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;   // 紧凑日期：宽预算紧张的行用（同图表横轴风格）
const YMD = (d) => `${d.getUTCFullYear()}-${PAD2(d.getUTCMonth() + 1)}-${PAD2(d.getUTCDate())}`;

/** 10 个工作日（跳过周六周日；不含法定节假日调整，故只称「预计」） */
function addWorkdays(date, n) {
  const d = new Date(date.getTime());
  let c = 0;
  while (c < n) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) c++;
  }
  return d;
}

function b64(str) {
  // UTF-8 字节化后再 Base64（SVG 里含中文「第N轮」，不能按 charCode 直接编码）
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else if (c >= 0xd800 && c <= 0xdbff) {
      const c2 = str.charCodeAt(++i);
      const cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
      bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  const C = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b1 = bytes[i], b2 = bytes[i + 1], b3 = bytes[i + 2];
    out += C[b1 >> 2];
    out += C[((b1 & 3) << 4) | ((b2 === undefined ? 0 : b2) >> 4)];
    out += b2 === undefined ? "=" : C[((b2 & 15) << 2) | ((b3 === undefined ? 0 : b3) >> 6)];
    out += b3 === undefined ? "=" : C[b3 & 63];
  }
  return out;
}

export default async function (ctx) {
  // ════════════════════════════════════════════════════════════
  // 1. 参数解析（地区 / 趋势 / 刷新间隔 / 油品 / 升数）
  // ════════════════════════════════════════════════════════════
  const env = ctx.env || {};
  const rawRegion = String(
    env.region ?? env.REGION ?? env.city ?? env.CITY ?? ""
  ).trim();

  const PROV = {
    "北京":"beijing","上海":"shanghai","天津":"tianjin","重庆":"chongqing",
    "广东":"guangdong","江苏":"jiangsu","浙江":"zhejiang","山东":"shandong",
    "河南":"henan","河北":"hebei","四川":"sichuan","湖北":"hubei","湖南":"hunan",
    "安徽":"anhui","福建":"fujian","江西":"jiangxi","辽宁":"liaoning",
    "陕西":"shanxi-3","海南":"hainan","山西":"shanxi","吉林":"jilin",
    "黑龙江":"heilongjiang","云南":"yunnan","贵州":"guizhou","广西":"guangxi",
    "甘肃":"gansu","青海":"qinghai","宁夏":"ningxia","新疆":"xinjiang",
    "西藏":"xizang","内蒙古":"neimenggu",
  };
  const CITY = {
    "广州":"guangzhou","深圳":"shenzhen","珠海":"zhuhai","东莞":"dongguan","佛山":"foshan",
    "南京":"nanjing","苏州":"suzhou","无锡":"wuxi","常州":"changzhou","杭州":"hangzhou",
    "宁波":"ningbo","温州":"wenzhou","济南":"jinan","青岛":"qingdao","烟台":"yantai",
    "郑州":"zhengzhou","洛阳":"luoyang","石家庄":"shijiazhuang","唐山":"tangshan",
    "保定":"baoding","成都":"chengdu","绵阳":"mianyang","武汉":"wuhan","宜昌":"yichang",
    "长沙":"changsha","株洲":"zhuzhou","合肥":"hefei","芜湖":"wuhu","福州":"fuzhou",
    "厦门":"xiamen","泉州":"quanzhou","南昌":"nanchang","赣州":"ganzhou","沈阳":"shenyang",
    "大连":"dalian","西安":"xian","海口":"haikou","三亚":"sanya","太原":"taiyuan",
    "长春":"changchun","哈尔滨":"haerbin","昆明":"kunming","贵阳":"guiyang",
    "南宁":"nanning","桂林":"guilin","兰州":"lanzhou","西宁":"xining",
    "银川":"yinchuan","乌鲁木齐":"wulumuqi","拉萨":"lasa","呼和浩特":"huhehaote",
  };
  const CITY_PROV = {
    "广州":"广东","深圳":"广东","珠海":"广东","东莞":"广东","佛山":"广东",
    "南京":"江苏","苏州":"江苏","无锡":"江苏","常州":"江苏",
    "杭州":"浙江","宁波":"浙江","温州":"浙江",
    "济南":"山东","青岛":"山东","烟台":"山东",
    "郑州":"河南","洛阳":"河南","石家庄":"河北","唐山":"河北","保定":"河北",
    "成都":"四川","绵阳":"四川","武汉":"湖北","宜昌":"湖北",
    "长沙":"湖南","株洲":"湖南","合肥":"安徽","芜湖":"安徽",
    "福州":"福建","厦门":"福建","泉州":"福建","南昌":"江西","赣州":"江西",
    "沈阳":"辽宁","大连":"辽宁","西安":"陕西","海口":"海南","三亚":"海南",
    "太原":"山西","长春":"吉林","哈尔滨":"黑龙江","昆明":"云南","贵阳":"贵州",
    "南宁":"广西","桂林":"广西","兰州":"甘肃","西宁":"青海","银川":"宁夏",
    "乌鲁木齐":"新疆","拉萨":"西藏","呼和浩特":"内蒙古",
  };

  let regionParam = rawRegion
    .replace(/^https?:\/\/[^/]+\//i, "")
    .replace(/\.s?html?$/i, "")
    .replace(/\\/g, "/")
    .replace(/\s+/g, "")
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase();

  if (!regionParam) regionParam = 'hainan/haikou';
  const bySlug = (map, slug) => Object.keys(map).find(name => map[name] === slug);
  if (/[一-龥]/.test(regionParam)) {
    const name = regionParam.replace(/[、,，/]/g, '').replace(/壮族自治区|回族自治区|维吾尔自治区|自治区|省|市/g, '');
    const province = Object.keys(PROV).find(key => name.startsWith(key));
    const city = province ? name.slice(province.length) : name;
    const parent = province || CITY_PROV[city];
    regionParam = !parent ? '' : !city || city === parent ? PROV[parent]
      : CITY_PROV[city] === parent ? `${PROV[parent]}/${CITY[city]}` : '';
  } else if (!regionParam.includes('/')) {
    const city = bySlug(CITY, regionParam);
    if (city) regionParam = `${PROV[CITY_PROV[city]]}/${regionParam}`;
  }
  const [provinceSlug, citySlug] = regionParam.split('/');
  const namedCity = bySlug(CITY, citySlug);
  if (!bySlug(PROV, provinceSlug) || (namedCity && PROV[CITY_PROV[namedCity]] !== provinceSlug)) regionParam = '';

  const validRegion = /^[a-z0-9-]+(\/[a-z0-9-]+)?$/.test(regionParam);
  const regionInvalid = !validRegion;
  if (!validRegion) regionParam = "hainan/haikou";
  const regionCandidates = regionParam.includes("/")
    ? [regionParam, regionParam.split("/")[0]]
    : [regionParam];

  // ── BesFuel 官方核价历史：地区/油品映射 ─────────────────────────
  // BesFuel（MIT 代码）把各地发改委公告逐期核成 data/prices.json 的 region.grades[].history，
  // 节点是「价格执行日 + 元/升」，这才是真实逐轮历史；本组件只读取该快照，不自行推算价格。
  const revProv = {};
  Object.keys(PROV).forEach((cn) => { revProv[PROV[cn]] = cn; });
  const revCity = {};
  Object.keys(CITY).forEach((cn) => { revCity[CITY[cn]] = cn; });
  let cnProv = revProv[regionParam.split("/")[0]] || "";
  let cnCity = "";
  if (regionParam.includes("/")) {
    const c = revCity[regionParam.split("/")[1]];
    if (c) { cnCity = c; if (!cnProv) cnProv = CITY_PROV[c] || ""; }
  }
  // 省级默认价区（BesFuel 无「全省唯一价」时取该省主价区，图注会显示 BesFuel 的完整价区名）
  const BF_PROV = {
    "北京": "beijing", "天津": "tianjin", "上海": "shanghai", "重庆": "chongqing",
    "河北": "hebei", "山西": "shanxi", "内蒙古": "inner-mongolia-east", "吉林": "jilin",
    "黑龙江": "heilongjiang-south", "江苏": "jiangsu", "浙江": "zhejiang", "安徽": "anhui",
    "福建": "fujian", "江西": "jiangxi", "山东": "shandong", "河南": "henan", "湖南": "hunan",
    "广东": "guangdong", "广西": "guangxi", "海南": "hainan", "四川": "sichuan-zone1",
    "贵州": "guizhou-zone1", "云南": "yunnan-kunming", "西藏": "xizang-lhasa",
    "陕西": "shaanxi-midnorth", "青海": "qinghai-zone1", "宁夏": "ningxia",
    "新疆": "xinjiang-karamay-main",
  };
  const BF_CITY = {
    "西安": "shaanxi-xian", "汉中": "shaanxi-south", "安康": "shaanxi-south", "商洛": "shaanxi-south",
    "昆明": "yunnan-kunming", "曲靖": "yunnan-zone2", "楚雄": "yunnan-zone2", "玉溪": "yunnan-zone2",
    "昭通": "yunnan-zone3", "红河": "yunnan-zone3", "文山": "yunnan-zone3", "大理": "yunnan-zone3",
    "普洱": "yunnan-zone4", "保山": "yunnan-zone4", "丽江": "yunnan-zone4",
    "西双版纳": "yunnan-zone5", "德宏": "yunnan-zone5", "迪庆": "yunnan-zone5", "怒江": "yunnan-zone5", "临沧": "yunnan-zone5",
    "拉萨": "xizang-lhasa", "昌都": "xizang-changdu", "阿里": "xizang-ngari",
    "克拉玛依": "xinjiang-karamay-main", "独山子": "xinjiang-dushanzi",
    "呼和浩特": "inner-mongolia-west", "包头": "inner-mongolia-west", "鄂尔多斯": "inner-mongolia-west",
    "乌海": "inner-mongolia-west", "巴彦淖尔": "inner-mongolia-west", "阿拉善": "inner-mongolia-west",
  };
  const bfKey = regionInvalid ? null : (cnCity && BF_CITY[cnCity]) || BF_PROV[cnProv] || null;
  const BF_GRADE = { p92: "92", p95: "95", p98: "98", diesel: "diesel" };
  const BF_URLS = [
    "https://raw.githubusercontent.com/BensonLaur/BesFuel/main/data/prices.json",
    "https://gcore.jsdelivr.net/gh/BensonLaur/BesFuel@main/data/prices.json",
    "https://bensonlaur.github.io/BesFuel/data/prices.json",
  ];
  const BF_TTL = 6 * 3600 * 1000;
  const BF_CACHE = `oilprice_bf_v1_${bfKey || "none"}`;
  const bfHostOf = (u) => (String(u).match(/^https?:\/\/([^/]+)/) || [])[1] || "BesFuel";

  /** 从 BesFuel 快照里摘出本地区的四种油品历史（只保留事实字段，附带来源域名与核对日期） */
  function bfSlice(json, key) {
    if (!json || typeof json !== "object" || !json.regions || typeof json.regions !== "object") return null;
    const r = json.regions[key];
    if (!r || !r.grades || typeof r.grades !== "object") return null;
    const gaps = (Array.isArray(r.historyGaps) ? r.historyGaps : [])
      .filter((g) => g && /^\d{4}-\d{2}-\d{2}$/.test(String(g.date)))
      .map((g) => String(g.date));
    const checked = String(r.checkedAt || json.checkedAt || "");
    const notice = r.latestNotice && typeof r.latestNotice === "object" ? r.latestNotice : {};
    const grades = {};
    for (const gk of ["92", "95", "98", "diesel"]) {
      const e = r.grades[gk];
      if (!e || !Array.isArray(e.history)) continue;
      const pts = e.history
        .filter((x) => x && /^\d{4}-\d{2}-\d{2}$/.test(String(x.date)) && isFinite(x.price) && x.price >= 0)
        .map((x) => ({ date: String(x.date), price: +x.price, kind: "price" }))
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      if (!pts.length) continue;
      const last = pts[pts.length - 1];
      // 与 BesFuel lib/history.js 同一规则：已核实的「不作调整」是观察节点（空心），不是新的价格生效日
      if (notice.kind === "unchanged" && /^\d{4}-\d{2}-\d{2}$/.test(String(notice.date)) &&
          String(notice.date) > last.date && /^\d{4}-\d{2}-\d{2}$/.test(checked) &&
          String(notice.date) <= checked && notice.sourceUrl &&
          isFinite(e.price) && Math.abs(+e.price - last.price) < 0.005 &&
          !gaps.some((d) => d > last.date && d <= String(notice.date))) {
        pts.push({ date: String(notice.date), price: last.price, kind: "unchanged" });
      }
      grades[gk] = { price: isFinite(e.price) ? +e.price : last.price, history: pts.slice(-36) };
    }
    if (!Object.keys(grades).length) return null;
    const na = json.nationalAdjustment && typeof json.nationalAdjustment === "object" ? json.nationalAdjustment : {};
    const nw = na.nextAdjustment && typeof na.nextAdjustment === "object" ? na.nextAdjustment : {};
    // 下轮幅度：只有快照里携带真实金额（forecast.amountPerLiter）时才采信，并原样带来源
    const fcRaw = na.forecast && typeof na.forecast === "object" ? na.forecast : null;
    let fc = null;
    if (fcRaw) {
      const amt = parseFloat(fcRaw.amountPerLiter);
      const dRaw = String(fcRaw.direction || "").toLowerCase();
      const dir = /涨|升|up/.test(dRaw) ? "up" : /跌|降|down/.test(dRaw) ? "down" : /平|搁浅|flat/.test(dRaw) ? "flat" : "";
      const win = /^\d{4}-\d{2}-\d{2}$/.test(String(fcRaw.windowDate || "")) ? String(fcRaw.windowDate) : "";
      if (dir && isFinite(amt) && amt > 0) fc = { dir, amt, window: win, src: String(fcRaw.sourceName || ""), updated: String(fcRaw.updatedAt || "") };
    }
    return {
      key, name: String(r.name || key), checkedAt: checked,
      priceScope: String(r.priceScope || ""), gaps, grades, fc,
      nextDate: /^\d{4}-\d{2}-\d{2}$/.test(String(nw.date || "")) ? String(nw.date) : "",
      nextLabel: String(nw.dateLabel || ""),
      nextSrc: String(nw.sourceName || ""),
      nextUrl: String(nw.sourceUrl || ""),
    };
  }

  /** 读取并缓存历史切片；6 小时内复用缓存，源失效时退回旧缓存并标记 stale */
  async function bfLoad() {
    let cached = null;
    try { cached = ctx.storage.getJSON(BF_CACHE); } catch (_) {}
    const usable = cached && cached.grades && cached.grades[BF_GRADE[FUEL_KEY]];
    if (usable && cached.fetchedAt && Date.now() - cached.fetchedAt < BF_TTL) {
      return { slice: cached, stale: false, err: "" };
    }
    const historyEnd = Math.min(deadline, Date.now()+5500);
    let err = "";
    for (const url of BF_URLS) {
      if (historyEnd - Date.now() < 500) break;
      try {
        const txt = await bounded(async timeout => {
          const response = await ctx.http.get(url, { headers:{accept:'application/json'}, timeout });
          return response.status === 200 ? await response.text() : '';
        }, Math.min(2500, historyEnd-Date.now()));
        if (!txt || txt.length < 1000) { err = "响应过短"; continue; }
        let json = null;
        try { json = JSON.parse(txt); } catch (_) { err = "JSON 解析失败"; continue; }
        const slice = bfSlice(json, bfKey);
        if (!slice) { err = "缺少该地区数据"; continue; }
        slice.fetchedAt = Date.now();
        slice.source = bfHostOf(url);
        slice.sourceUrl = url;
        try { ctx.storage.setJSON(BF_CACHE, slice); } catch (_) {}
        return { slice, stale: false, err: "" };
      } catch (e) { err = (e && e.message) || "网络错误"; }
    }
    if (usable) return { slice: cached, stale: true, err };
    return { slice: null, stale: true, err };
  }

  // 默认打开：未配置（undefined）、空串（模块模板未填）都按 true 处理，只有显式 false/0/no/off 才关
  const trendRaw = String(env.SHOW_TREND ?? "true").trim().toLowerCase();
  const SHOW_TREND = !["false", "0", "no", "off", "hide", "隐藏"].includes(trendRaw);

  const fuelRaw = String(env.FUEL ?? "95").trim().toLowerCase();
  const FUEL_KEY = /98/.test(fuelRaw) ? "p98"
    : /92/.test(fuelRaw) ? "p92"
    : /(柴油|0号|diesel)/.test(fuelRaw) ? "diesel"
    : "p95";
  const FUEL_LABEL = { p92: "92号", p95: "95号", p98: "98号", diesel: "柴油" }[FUEL_KEY];

  const amount = String(env.FULL_LITERS ?? '50').trim();
  let liters = /^\d+(?:\.\d{1,2})?$/.test(amount) ? Number(amount) : 50;
  if (!isFinite(liters) || liters <= 0 || liters > 200) liters = 50;

  const family = String(ctx.widgetFamily ?? "systemMedium");
  const isSmall = family === "systemSmall";
  const isLarge = family === "systemLarge" || family.startsWith('systemExtraLarge');
  const isAccessory = /^accessory/.test(family);

  const start = Date.now(), deadline = start + (isAccessory ? 6000 : 16500);
  const remaining = () => deadline - Date.now();
  const timeoutFor = limit => {
    if (remaining() < 500) throw Error('刷新预算不足');
    return Math.min(limit, remaining());
  };
  async function bounded(task, limit) {
    const ms = timeoutFor(limit);
    if (typeof setTimeout !== 'function' || typeof clearTimeout !== 'function') return task(ms);
    let timer;
    try {
      return await Promise.race([task(ms), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('超时')), ms);
      })]);
    } finally { clearTimeout(timer); }
  }
  const beijing = ms => new Date(ms + 28800000);
  const now = beijing(start);
  const isXL = family.startsWith('systemExtraLarge');
  let refreshHours = parseFloat(String(env.REFRESH_HOURS ?? "6"));
  if (!isFinite(refreshHours) || refreshHours < 1 || refreshHours > 24) refreshHours = 6;

  // ════════════════════════════════════════════════════════════
  // 2. 调色板（深浅色自适应）
  // ════════════════════════════════════════════════════════════
  const backgroundColor = { light: "#FFFFFF", dark: "#1C1C1E" };
  const COLORS = {
    primary:    { light: "#111111", dark: "#FFFFFF" },
    secondary:  { light: "#6B6B70", dark: "#C7C7CC" },
    tertiary:   { light: "#9A9A9F", dark: "#8E8E93" },
    card:       { light: "#F7F7F9", dark: "#2C2C2E" },
    cardBorder: { light: "#E8E8EC", dark: "#3A3A3C" },
    up:         { light: "#FF3B30", dark: "#FF6B6B" },
    down:       { light: "#16A34A", dark: "#34D399" },
    p92:        { light: "#FF9F0A", dark: "#FFB347" },
    p95:        { light: "#FF7A1A", dark: "#FF8F4D" },
    p98:        { light: "#FF3B30", dark: "#FF6B6B" },
    diesel:     { light: "#2E9E4B", dark: "#4CD07A" },
  };
  const tint = (c, a) => ({ light: c.light + a, dark: c.dark + a });

  // ── 中/大号专属配色（参考图：同色系浅底卡 + 同色标签 + 黑色大单价；浅/深色各一套）
  //    只给中/大号用，small 仍走上面的 COLORS，结构与配色逐字不变。
  const MC = {
    pump:   { light: "#FF9F0A", dark: "#FFB347" },
    p92:    { light: "#E08700", dark: "#FFC061" },
    p95:    { light: "#EE6B3B", dark: "#FF9E75" },
    p98:    { light: "#E4473F", dark: "#FF8177" },
    diesel: { light: "#1E9C53", dark: "#5FD98A" },
    bg: {
      p92:    tint({ light: "#FF9F0A", dark: "#FFB347" }, "2B"),
      p95:    tint({ light: "#FF7A1A", dark: "#FF8F4D" }, "2B"),
      p98:    tint({ light: "#FF3B30", dark: "#FF6B6B" }, "29"),
      diesel: tint({ light: "#2E9E4B", dark: "#4CD07A" }, "2B"),
    },
  };

  // ════════════════════════════════════════════════════════════
  // 3. 缓存读取 + 抓取（保持原有接口 / 超时 / 兜底策略）
  // ════════════════════════════════════════════════════════════
  const CACHE_KEY = `oilprice_v31_${regionInvalid ? "__invalid__" : regionParam}`;
  let prices = { p92: null, p95: null, p98: null, diesel: null };
  let regionName = "";
  let adj = null;                       // { month, day, dir, range, unit }
  let hist = [];                        // [{ d:"YYYY-MM-DD", v:{p92..} }]
  const keys = ['p92','p95','p98','diesel'];
  const validPrices = values => keys.every(key => values[key] === null || (Number.isFinite(values[key]) && values[key] > 0 && values[key] < 100)) && keys.filter(key => values[key] !== null).length >= 3;
  let hasCache = false, fetchedAt = 0;

  try {
    const cached = ctx.storage.getJSON(CACHE_KEY);
    if (cached && cached.prices && start >= cached.fetchedAt && start - cached.fetchedAt < 86400000 && validPrices(cached.prices)) {
      prices = cached.prices;
      regionName = cached.regionName || "";
      adj = cached.adj || null;
      hist = Array.isArray(cached.hist) ? cached.hist.filter((h) => h && h.d && h.v) : [];
      hasCache = true; fetchedAt = cached.fetchedAt;
    }
  } catch (_) {}

  // ── 失败冷却（v4.9.3）：上一次取数失败后 30 分钟内被 iOS 被动重跑，
  //    直接用缓存渲染、不再联网；否则上游慢/抖动时每被系统戳一次都要白等 2×6s。
  const FAIL_KEY  = `oilprice_fail_v1_${regionInvalid ? "__invalid__" : regionParam}`;
  const FAIL_COOL = 1800000;
  let failAt = 0;
  try {
    const f = ctx.storage.getJSON(FAIL_KEY);
    if (f && Number.isFinite(f.at)) failAt = f.at;
  } catch (_) {}
  const cooling = hasCache && failAt > 0 && start >= failAt && start - failAt < FAIL_COOL;

  let fetchError = false;
  let errorMsg = "";

  if (regionInvalid) {
    fetchError = true;
    errorMsg = "地区参数无效";
  } else if (cooling) {
    fetchError = true;
    errorMsg = "冷却中";
  } else try {
    let html = '', selected = null;
    for (const cand of regionCandidates) {
      if (remaining() < 500) break;
      try {
        const body = await bounded(async timeout => {
          const response = await ctx.http.get(`http://m.qiyoujiage.com/${cand}.shtml`, {
            headers: { referer: 'http://m.qiyoujiage.com/', 'user-agent': 'Mozilla/5.0' }, timeout
          });
          return response.status === 200 ? await response.text() : '';
        }, isAccessory ? 2850 : 6000);
        const values = { p92:null, p95:null, p98:null, diesel:null };
        const pattern = /<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/gi;
        let match;
        while ((match = pattern.exec(body))) {
          const label = match[1].replace(/<[^>]+>|\s|&nbsp;/g,'');
          const grade = label.match(/^[一-龥]*(92|95|98|0)(?:号|#|＃)?(?:汽|柴)油$/);
          const key = label === '柴油' || grade?.[1] === '0' ? 'diesel' : grade ? 'p'+grade[1] : '';
          const value = match[2].replace(/<[^>]+>|\s|&nbsp;/g,'').match(/^(\d{1,2}(?:\.\d{1,3})?)(?:[（(]?元(?:\/升)?[)）]?)?$/);
          if (key && value) values[key] = Number(value[1]);
        }
        if (!validPrices(values)) continue;
        selected = values; html = body;
        regionName = cand.includes('/') ? cnCity || body.match(/<title>([^_<>]+?)油价/)?.[1] || cand.split('/')[1] : cnProv;
        break;
      } catch (_) {}
    }
    if (selected) {
      prices = selected; fetchedAt = Date.now(); adj = null;
      // 调价信息（站点 tishi 文本，真实数据；不含变化率，所以不做幅度预测）
      if (SHOW_TREND) {
        const tIdx = html.indexOf('class="tishi"');
        const seg = tIdx >= 0 ? html.slice(tIdx, tIdx + 900) : "";
        if (seg) {
          const segText = seg
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<br\s*\/?>/gi, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ");
          const dm = segText.match(/(\d{1,2})月(\d{1,2})日/);
          const dirWord = (segText.match(/(下跌|下调|上涨|上调|搁浅)/) || [])[1] || "";
          const perL = (segText.match(/([\d.]+)\s*元\/升/g) || []).map((x) => x.match(/([\d.]+)/)[1]);
          let range = "", unit = "元/升";
          if (perL.length >= 2) range = `${perL[0]}-${perL[1]}`;
          else if (perL.length === 1) range = perL[0];
          else {
            const perT = (segText.match(/([\d.]+)\s*元(?:\/吨)?/g) || []).map((x) => x.match(/([\d.]+)/)[1]);
            if (perT.length >= 2) { range = `${perT[0]}-${perT[1]}`; unit = "元/吨"; }
            else if (perT.length === 1) { range = perT[0]; unit = "元/吨"; }
          }
          if (dm) {
            adj = {
              month: +dm[1],
              day: +dm[2],
              dir: /下跌|下调|搁浅/.test(dirWord) ? (dirWord === "搁浅" ? "flat" : "down")
                 : /上涨|上调/.test(dirWord) ? "up" : "flat",
              range,
              unit,
            };
          }
        }
      }

      // 真实价格快照：点日期用网页给出的最近调价日（真实），无则用今天。
      // 同日期只更新数值；价格没变不新增点（不重复填点、不伪造历史）。
      let pd = YMD(now);
      if (adj && adj.month && adj.day) {
        const ad = new Date(Date.UTC(now.getUTCFullYear(), adj.month - 1, adj.day));
        if (ad.getTime() - now.getTime() > 45 * 86400000) ad.setUTCFullYear(now.getUTCFullYear() - 1);
        if (ad.getTime() <= now.getTime()) pd = YMD(ad);
      }
      const snap = { p92: prices.p92, p95: prices.p95, p98: prices.p98, diesel: prices.diesel };
      if (hist.length === 0) {
        hist.push({ d: pd, v: snap });
      } else {
        const lastRec = hist[hist.length - 1];
        const changed = ["p92", "p95", "p98", "diesel"].some(
          (k) => snap[k] !== null && lastRec.v[k] !== null && lastRec.v[k] !== undefined && Math.abs(snap[k] - lastRec.v[k]) >= 0.005
        );
        if (lastRec.d === pd) lastRec.v = snap;
        else if (changed) hist.push({ d: pd > lastRec.d ? pd : YMD(now), v: snap });
        else { /* 价格未变：不新增点，避免用重复点人为拉长曲线 */ }
      }
      if (hist.length > 12) hist = hist.slice(hist.length - 12);

      try { ctx.storage.setJSON(CACHE_KEY, { prices, regionName, adj, hist, fetchedAt }); } catch (_) {}
    } else fetchError = true;
  } catch (_) { fetchError = true; }

  // 失败记录：成功即清零；失败只写第一次失败的时刻（冷却从此刻算，被动重跑不延长）
  if (!regionInvalid && !cooling) {
    try {
      if (fetchError) { if (!failAt) ctx.storage.setJSON(FAIL_KEY, { at: start }); }
      else if (failAt) ctx.storage.setJSON(FAIL_KEY, { at: 0 });
    } catch (_) {}
  }
  // 下次刷新：成功按 refreshHours（默认 6h）；失败时——有缓存给 1h，完全没数据才给 15min（首装快速恢复）
  const failBackoff = hasCache ? 3600000 : 900000;
  const refreshTime = new Date(Date.now() + (fetchError && !regionInvalid ? failBackoff : refreshHours * 3600000)).toISOString();
  const stamp = beijing(fetchedAt);
  const clock = `${PAD2(stamp.getUTCHours())}:${PAD2(stamp.getUTCMinutes())}`;
  let timeStr = !fetchedAt ? '未更新' : !fetchError ? clock : '缓存 ' + (YMD(stamp) === YMD(now) ? clock : MDs(stamp));

  // 官方核价历史（BesFuel 快照，独立于现价源：现价失败也照常尝试，历史失败也不影响现价）
  let bf = null, bfStale = false, bfErr = "", bfReason = "";
  if (cooling) {
    // 冷却期：历史只读缓存（6h 内的缓存本来就不会再请求，这里只补「缓存已过期但仍可用」的情况）
    try {
      const cachedBf = ctx.storage.getJSON(BF_CACHE);
      if (cachedBf && cachedBf.grades && cachedBf.grades[BF_GRADE[FUEL_KEY]]) { bf = cachedBf; bfStale = true; }
    } catch (_) {}
  } else if (!isAccessory && !regionInvalid && ((SHOW_TREND && !isSmall) || (fetchError && !hasCache))) {
    if (!bfKey) bfReason = "uncovered";
    else {
      const r = await bfLoad();
      bf = r.slice; bfStale = !!r.stale; bfErr = r.err || "";
      if (!bf) bfReason = "fail";
    }
  }
  let reference = false;
  if (bf && fetchError && !hasCache && /^\d{4}-\d{2}-\d{2}$/.test(bf.checkedAt)) {
    const age = now.getTime() - Date.parse(bf.checkedAt+'T00:00:00Z');
    if (age >= 0 && age < 15*86400000) {
      for (const key of keys) {
        const value = bf.grades[BF_GRADE[key]]?.price;
        if (Number.isFinite(value) && value > 0 && value < 100) prices[key] = value;
      }
      reference = true; regionName = bf.name; timeStr = '核价 '+bf.checkedAt.slice(5).replace('-','/');
    }
  }
  // ════════════════════════════════════════════════════════════
  // 3b. 官方涨跌预测（POST https://v1.apizero.cn/api/oil-price）
  //     合约只按官方文档实现（未实机试调）：鉴权 Authorization: Bearer <API Key>（可选，
  //     匿名每天 5 次 · QPS 2）；字段 data.update_date / data.prices[] / data.next_adjustment /
  //     data.forecast；forecast 是自然语言文本，单位见文档示例「预计下调630元/吨(0.48元/升-0.57元/升)」。
  //     配额：自设「北京时间每天最多 1 次」，失败也算一次、不即时重试，429 当天封停；
  //     三尺寸共用同一 storage 键（缓存 + 预算）；读不到预算即故障关闭（不发请求，只用缓存）。
  // ════════════════════════════════════════════════════════════
  const FC_URL = "https://v1.apizero.cn/api/oil-price";
  const FC_ON = !["false", "0", "no", "off", "hide", "隐藏"].includes(String(env.FORECAST ?? "true").trim().toLowerCase());
  const OIL_KEY = String(env.OIL_API_KEY ?? "").trim();   // 只放本机 Egern 参数：不打印、不落盘、不进仓库
  const FC_BUDGET = "oilprice_fc_budget_v1";                  // 三尺寸共享的请求预算（北京时间日界）
  const FC_DATA = `oilprice_fc_v1_${cnProv || "none"}`;       // 三尺寸共享的预测缓存
  const bjDay = (ms) => { const d = new Date(ms + 8 * 3600 * 1000); return `${d.getUTCFullYear()}-${PAD2(d.getUTCMonth() + 1)}-${PAD2(d.getUTCDate())}`; };

  // ── 单位归一 + 四油品区间（v4.6.2）：三尺寸预测统一「元/升」区间，与「最近调价」同单位 ────────
  //  文档 forecast 可能是「元/升」区间，也可能只给「元/吨」。只给吨价时按公开密度换算并标「约」=估算：
  //    汽油 92/95/98 共用 0.725 kg/L（GB 17930 车用汽油 20℃ 密度 0.720–0.775 的常用折算值）
  //      → 1 吨 = 1000 / 0.725 ≈ 1379.31 升
  //    柴油 0.835 kg/L → 1 吨 = 1000 / 0.835 ≈ 1197.60 升
  //  实测接口只给一个统一吨价（「预计下调油价390元/吨」，无分油号数据）→ 汽油、柴油各按自己密度换算：
  //    390 / 1379.31 ≈ 0.28（92/95/98 同值，绝不编造三个标号的细微差异）、390 / 1197.60 ≈ 0.33（柴油）
  //    → 四油品合成区间「↓约0.28-0.33」；换算后同值（如幅度极小）就不强做区间，仍显示单值。
  //  若 forecast 文本或接口行真给出分油品吨价（确证的分油号数据），逐油品换算后取最小–最大。
  const FC_VERSION = 4;
  const DENS = { gas: 0.725, diesel: 0.835 };
  const LPT_GAS = 1000 / DENS.gas, LPT_DIESEL = 1000 / DENS.diesel;   // ≈1379.31 / ≈1197.60
  const two = (n) => (Math.round(n * 100) / 100).toFixed(2);
  const isDiesel = (x) => /diesel|柴油/i.test(String((x && (x.type || x.name)) || ""));
  const lptOf = (x) => (isDiesel(x) ? LPT_DIESEL : LPT_GAS);

  /** 吨价候选 → 元/升（按油品密度，est=true 标「约」）。去重后只剩一个值 → 单值（同值不强做区间）。 */
  function fcFromTons(list, dir) {
    const vals = [];
    for (const it of list) {
      const ton = Math.abs(Number(it && it.ton));
      if (!isFinite(ton) || ton <= 0) continue;
      const v = ton / lptOf(it);
      if (v >= 0.005) vals.push(+two(v));
    }
    const uniq = [...new Set(vals)].sort((a, b) => a - b);
    if (!uniq.length) return null;
    const lo = uniq[0], hi = uniq[uniq.length - 1];
    return { dir, amt: lo === hi ? two(lo) : `${two(lo)}-${two(hi)}`, unit: "元/升", est: true, basis: "ton", lo, hi, spread: lo !== hi };
  }

  /** 统一吨价（接口没说汽油/柴油）→ 汽油 + 柴油各按自己密度换算，合成四油品区间。 */
  function tonPair(tons) {
    const out = [];
    for (const t of tons) { out.push({ ton: t, type: "gasoline_92" }); out.push({ ton: t, type: "diesel_0" }); }
    return out;
  }

  /** 接口若真的给出分油品吨价（确证分油号数据，≥2 条）→ [{ton,type}]；否则 null（不猜、不补） */
  function perGradeTons(d) {
    const out = [];
    const arr = d && Array.isArray(d.prices) ? d.prices : [];
    for (const p of arr) {
      const n = p ? (p.change_per_ton ?? p.changePerTon ?? p.ton_change) : null;
      if (typeof n === "number" && isFinite(n) && n !== 0) out.push({ ton: Math.abs(n), type: String(p.type || p.name || "") });
    }
    const map = d ? (d.change_per_ton || d.ton_changes) : null;
    if (map && typeof map === "object") for (const k of Object.keys(map)) {
      const n = map[k];
      if (typeof n === "number" && isFinite(n) && n !== 0) out.push({ ton: Math.abs(n), type: k });
    }
    return out.length >= 2 ? out : null;
  }

  /** forecast 自然语言 → { dir, amt, unit:"元/升", est, basis, lo, hi }
   *  优先级：⓪ 确证分油品吨价（接口行）→ ① 明示「元/升」区间 → ② 明示「元/升」单值 → ③「分」
   *  → ④ 文本里分汽/柴油吨价 → ⑤ 统一吨价按汽油 0.725 + 柴油 0.835 两头换算成区间（est=true，标「约」）。
   *  解析不出或换算后 ≤0.00 → null（预测位写「暂无预测」，绝不显示吨价、绝不补数字）。 */
  function fcParse(txt, gradeTons) {
    const s = String(txt ?? "").replace(/\s+/g, "");
    if (!s) return null;
    const dir = /上调|上涨/.test(s) ? "up" : /下调|下跌/.test(s) ? "down" : /搁浅|不作调整|不调整|持平/.test(s) ? "flat" : "";
    if (!dir) return null;
    if (dir === "flat") return { dir, amt: "", unit: "元/升", est: false, basis: "flat" };
    if (Array.isArray(gradeTons) && gradeTons.length) {            // ⓪ 确证分油号吨价优先
      const r = fcFromTons(gradeTons, dir);
      if (r) return r;
    }
    const N = "([0-9]+(?:\\.[0-9]+)?)";
    const DASH = "(?:-|~|—|至|到)";
    // ① 元/升区间（单位可能只写在后面、也可能两边都写）
    let m = s.match(new RegExp(`${N}(?:元\\/升)?${DASH}${N}元\\/升`)) || s.match(new RegExp(`每升${N}${DASH}${N}元`));
    if (m) {
      const a = +m[1], b = +m[2];
      if (a >= 0.005 && b >= 0.005) {
        const lo = Math.min(a, b), hi = Math.max(a, b);
        return lo === hi
          ? { dir, amt: two(lo), unit: "元/升", est: false, basis: "litre", lo, hi: lo }
          : { dir, amt: `${two(lo)}-${two(hi)}`, unit: "元/升", est: false, basis: "litre", lo, hi };
      }
    }
    // ② 元/升单值
    m = s.match(new RegExp(`${N}元\\/升`)) || s.match(new RegExp(`每升${N}元`));
    if (m && +m[1] >= 0.005) return { dir, amt: two(+m[1]), unit: "元/升", est: false, basis: "litre", lo: +m[1], hi: +m[1] };
    // ③ 「分」口径：1 分 = 0.01 元/升
    m = s.match(new RegExp(`${N}分(?:钱)?(?:\\/升|每升)?`));
    if (m) { const v = +m[1] / 100; if (v >= 0.005) return { dir, amt: two(v), unit: "元/升", est: false, basis: "fen", lo: v, hi: v }; }
    // ④ 文本写明分汽/柴油吨价 → 各自密度换算；统一吨价放进 flatT 走 ⑤
    const gasT = [], dieT = [], flatT = [];
    for (const seg of s.split(/[，,、；;。]/)) {
      for (const x of seg.matchAll(new RegExp(`${N}元(?:\\/吨|每吨)`, "g"))) {
        const t = +x[1];
        if (!(t > 0)) continue;
        const g = /汽油|92号|95号|98号/.test(seg), dd = /柴油/.test(seg);
        if (g && !dd) gasT.push(t); else if (dd && !g) dieT.push(t); else flatT.push(t);
      }
    }
    if (gasT.length || dieT.length) {
      const list = [];
      for (const t of gasT) list.push({ ton: t, type: "gasoline_92" });
      for (const t of dieT) list.push({ ton: t, type: "diesel_0" });
      const r = fcFromTons(list, dir);
      if (r) return r;
    }
    // ⑤ 统一吨价（没说汽油/柴油）→ 汽油 + 柴油 两头 → 四油品区间（标「约」）
    if (flatT.length) return fcFromTons(tonPair(flatT), dir);
    // ⑥ 兜底：任意「X元/吨」写法（含区间）
    m = s.match(new RegExp(`${N}(?:元(?:\\/吨|每吨))?${DASH}${N}元(?:\\/吨|每吨)`));
    if (m) {
      const r = fcFromTons(tonPair([+m[1], +m[2]]), dir);
      if (r) return r;
    }
    m = s.match(new RegExp(`${N}元(?:\\/吨|每吨)`)) || s.match(new RegExp(`每吨${N}元`));
    if (m) return fcFromTons(tonPair([+m[1]]), dir);
    return null;
  }

  /** 旧缓存兼容（v4.6.0/4.6.1 可能把吨价原样存进 fc.unit=元/吨，或只存了汽油单值）：
   *  · API 原文（forecastText）里还有原始吨价 → 能按新口径（汽油 + 柴油）恢复区间，才升级成区间；
   *  · 只有当时换算出的单值、没有原始吨价 → 保留该单值（不反推「伪区间 / 伪精度」），等正常刷新；
   *  · 只写 FC_DATA，绝不碰 FC_BUDGET —— 同日预算原样保留，不会因为归一而多发一次请求。 */
  function fcCompat(rec) {
    if (!rec || typeof rec !== "object" || rec.fcv === FC_VERSION) return rec;
    const old = rec.fc || null;
    let fc = null;
    const fromText = fcParse(rec.forecastText);
    if (fromText) fc = fromText;
    else if (old && old.dir && old.dir !== "flat") {
      const parts = String(old.amt || "").split("-").map((x) => +x).filter((v) => isFinite(v) && v > 0);
      if (String(old.unit) === "元/吨" && parts.length) fc = fcFromTons(tonPair(parts), old.dir);
      else if (String(old.unit) === "元/升" && parts.length) {
        const lo = Math.min(...parts), hi = Math.max(...parts);
        fc = { dir: old.dir, amt: lo === hi ? two(lo) : `${two(lo)}-${two(hi)}`, unit: "元/升", est: !!old.est, basis: "legacy", lo, hi };
      }
    }
    return { ...rec, fc: fc || null, fcv: FC_VERSION };
  }

  /** next_adjustment 形如「下次油价7月3日24时调整」：只认真实写出的月/日，不推算 */
  function fcNextDate(txt, base) {
    const m = String(txt ?? "").match(/(\d{1,2})月(\d{1,2})日/);
    if (!m) return null;
    const explicit = String(txt).match(/(\d{4})年/);
    const rollover = base.getUTCMonth() === 11 && +m[1] === 1;
    const year = explicit ? +explicit[1] : base.getUTCFullYear() + Number(rollover);
    const date = new Date(Date.UTC(year, +m[1]-1, +m[2]));
    if (date.getUTCMonth() !== +m[1]-1 || date.getUTCDate() !== +m[2]) return null;
    return date;
  }

  let fcData = null, fcState = "", fcNote = "";
  if (FC_ON && cnProv && !regionInvalid && !isAccessory) {
    try { fcData = ctx.storage.getJSON(FC_DATA); } catch (_) { fcData = null; }
    if (fcData && fcData.fcv !== FC_VERSION) {                     // 旧缓存（含吨价）就地归一，只写 FC_DATA
      fcData = fcCompat(fcData);
      try { ctx.storage.setJSON(FC_DATA, fcData); } catch (_) {}
    }
    const todayBJ = bjDay(Date.now());
    const provinceKey = FC_BUDGET + '_' + cnProv;
    const writeChecked = (key, value) => {
      try {
        ctx.storage.setJSON(key, value);
        const saved = ctx.storage.getJSON(key);
        return saved && saved.token === value.token && saved.state === value.state && saved.day === value.day;
      } catch (_) { return false; }
    };
    let globalBudget, budget, readable = true;
    try {
      globalBudget = ctx.storage.getJSON(FC_BUDGET);
      budget = ctx.storage.getJSON(provinceKey);
    } catch (_) { readable = false; }
    const token = `${Date.now()}-${Math.random()}`;
    const saveBudget = (state, code) => {
      const record = {day:todayBJ, token, state, code, at:new Date().toISOString()};
      if (state === 'quota') writeChecked(FC_BUDGET, record);
      return writeChecked(provinceKey, record);
    };
    const blocked = globalBudget?.day === todayBJ || budget?.day === todayBJ || fcData?.day === todayBJ;
    if (!readable || blocked || remaining() < 1800 || !saveBudget('reserved',0)) {
      fcState = 'no-budget';
    } else {
      let resp = null, body = null, status = 0;
      try {
        const headers = { "content-type": "application/json", accept: "application/json", "user-agent": "EgernOilWidget/4.9.3" };
        if (OIL_KEY) headers.authorization = `Bearer ${OIL_KEY}`;
        const result = await bounded(async timeout => {
          const response = await ctx.http.post(FC_URL, { headers, body:{province:cnProv}, timeout });
          return {status:response.status, body:response.status === 429 ? null : await response.json()};
        },4500);
        status = result.status; body = result.body;
      } catch (e) {
        fcNote = (e && e.message) || "网络错误";
      }
      const code = body && typeof body.code === "number" ? body.code : -1;
      const quota = status === 429 || code === 4029 || code === 4030;
      const auth = code === 4011 || code === 4013 || code === 4014 || code === 4015;
      if (quota) { fcState = "quota"; saveBudget("quota", code); }
      else if (auth) { fcState = "auth"; saveBudget("auth", code); }
      else if (status === 200 && code === 0 && body?.data && typeof body.data === 'object') {
        const d = body.data;
        const nd = fcNextDate(d.next_adjustment, now);
        const rec = {
          day: todayBJ, fetchedAt: Date.now(),
          updateDate: String(d.update_date || "").slice(0, 10),
          province: String(d.province || cnProv),
          forecastText: String(d.forecast || ""),
          nextText: String(d.next_adjustment || ""),
          fc: fcParse(d.forecast, perGradeTons(d)), fcv: FC_VERSION,
          nextDate: nd ? YMD(nd) : "",
        };
        try { ctx.storage.setJSON(FC_DATA, rec); } catch (_) {}
        fcData = rec;
        fcState = rec.fc || rec.nextDate ? "ok" : "empty";
        saveBudget(rec.fc || rec.nextDate ? "ok" : "fail", 0);
      } else {
        fcState = "fail";
        saveBudget("fail", code);
        if (!fcNote) fcNote = `HTTP ${status}${code >= 0 ? ` · code ${code}` : ""}`;
      }
    }
  }

  // ════════════════════════════════════════════════════════════
  // 4. 派生数据（最近调价 / 涨跌预测 / 下轮时间 / 走势点）
  // ════════════════════════════════════════════════════════════
  let adjDate = null;
  if (adj) {
    adjDate = new Date(Date.UTC(now.getUTCFullYear(), adj.month - 1, adj.day));
    if (adjDate.getTime() - now.getTime() > 45 * 86400000) adjDate.setUTCFullYear(now.getUTCFullYear() - 1); // 跨年
  }
  // 下轮日期只认「未来」：日期早于今天的一律不再当下一轮（否则会把过去错当下一轮）
  const today0 = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  let nextDate = null, nextSource = "local", nextStale = false;
  const bfNextD = bf && /^\d{4}-\d{2}-\d{2}$/.test(bf.nextDate || "") ? new Date(`${bf.nextDate}T00:00:00Z`) : null;
  if (bfNextD && !isNaN(bfNextD.getTime()) && bfNextD.getTime() >= today0.getTime()) {
    nextDate = bfNextD;
    nextSource = "besfuel";
  } else {
    if (bfNextD && !isNaN(bfNextD.getTime())) nextStale = true;   // 快照里的窗口已过期
    if (adjDate) {
      const local = addWorkdays(adjDate, 10);  // 退回本地规则推算（只用于「时间」，不用于幅度）
      if (local.getTime() >= today0.getTime()) nextDate = local;
      else nextStale = true;
    }
  }

  // 涨跌预测只认：文档 forecast + 未来预测窗口 + 15 天内缓存。三者缺一 → 暂无预测
  const FC_FRESH_MS = 15 * 86400000;
  const fcNextD = fcData && /^\d{4}-\d{2}-\d{2}$/.test(fcData.nextDate || "") ? new Date(`${fcData.nextDate}T00:00:00Z`) : null;
  const fcAge = Date.now() - fcData?.fetchedAt;
  const fcWindowOk = !!(fcNextD && fcAge >= 0 && fcAge <= FC_FRESH_MS
    && fcNextD.getTime() >= today0.getTime()
    && fcNextD.getTime() <= today0.getTime() + 45 * 86400000
    && YMD(fcNextD) === fcData.nextDate);
  const fcValid = !!(fcData?.fc && fcWindowOk);
  const fcArrow = !fcValid ? "" : fcData.fc.dir === "up" ? "↑" : fcData.fc.dir === "down" ? "↓" : "→";
  const fcEst = !!(fcValid && fcData.fc.est);                 // 吨价换算来的估算值 → 前面加「约」
  const fcAmt = fcValid ? (fcData.fc.dir === "flat" ? "搁浅" : `${fcArrow}${fcEst ? "约" : ""}${fcData.fc.amt}`) : "";
  const fcUnit = fcValid && fcData.fc.dir !== "flat" ? "元/升" : "";   // 三尺寸统一元/升（与最近调价同单位）
  const fcColor = !fcValid ? COLORS.secondary : fcData.fc.dir === "up" ? COLORS.up : fcData.fc.dir === "down" ? COLORS.down : COLORS.secondary;
  const fcText = fcValid ? fcAmt : "暂无预测";                 // 缺有效数据 → 暂无预测（不冒充）
  // v4.6.3：中号 / 小号预测位只写「方向 + 数值/区间」——不带「约」（估算标记）也不带单位。
  const fcPlain = fcValid ? (fcData.fc.dir === "flat" ? "搁浅" : `${fcArrow}${fcData.fc.amt}`) : "暂无预测";

  // 下轮预计调价时间：优先文档 next_adjustment（服务提示），否则回退已有窗口并标「预计」
  const apiNext = fcWindowOk;
  const nextShow = apiNext ? fcNextD : nextDate;
  const api24 = apiNext && /24时|24:00/.test(String((fcData && fcData.nextText) || ""));
  const nextTimeTxt = nextShow ? `${MDs(nextShow)}${apiNext ? (api24 ? " 24时" : "") : " 24时"}` : "待更新";
  const nextNote = apiNext ? "服务提示" : nextDate ? "本地预计" : nextStale ? "窗口已过" : "暂无窗口";

  const allRows = [
    { key: "p92", label: "92号", price: prices.p92, color: COLORS.p92 },
    { key: "p95", label: "95号", price: prices.p95, color: COLORS.p95 },
    { key: "p98", label: "98号", price: prices.p98, color: COLORS.p98 },
    { key: "diesel", label: "柴油", price: prices.diesel, color: COLORS.diesel },
  ];
  const hasAnyPrice = allRows.some((r) => r.price !== null && r.price !== undefined);

  const focusRow = allRows.find(row => row.key === FUEL_KEY) || allRows[1];
  const focusPrice = focusRow && focusRow.price !== null ? focusRow.price : null;
  const fmt = (v) => (v === null || v === undefined || isNaN(v) ? "--" : v.toFixed(2));
  const titleText = `${regionName || cnCity || cnProv}${reference ? '参考价' : fetchError ? '油价' : '实时油价'}`;

  const adjTxt = adj && adj.range
    ? `${adj.dir === "down" ? "↓" : adj.dir === "up" ? "↑" : "→"}${adj.range}`
    : "暂无数据";
  const adjUnit = adj && adj.unit ? adj.unit : "";
  const adjTxtSmall = adjUnit && adj && adj.range ? `${adjTxt} ${adjUnit}` : adjTxt;
  const adjColor = adj && adj.dir === "up" ? COLORS.up : adj && adj.dir === "down" ? COLORS.down : COLORS.secondary;

  // 走势：优先用 BesFuel 已核实的官方调价历史（真实价格节点 · 元/升，最多最近 10 轮，普通折线连接）；
  // 历史源失效且无缓存时，退回本脚本自己抓到的价格快照并明确标注；都没有就显示「暂无历史」，绝不画推测曲线。
  let series = [], seriesKind = "none";
  if (SHOW_TREND) {
    const g = bf && bf.grades ? bf.grades[BF_GRADE[FUEL_KEY]] : null;
    if (g && Array.isArray(g.history) && g.history.length >= 1) {
      series = g.history.map((p) => ({ v: p.price, d: p.date, kind: p.kind || "price" }));
      seriesKind = "official";
    } else {
      series = hist
        .filter((h) => h.v && h.v[FUEL_KEY] !== null && h.v[FUEL_KEY] !== undefined && !isNaN(h.v[FUEL_KEY]))
        .map((h) => ({ v: h.v[FUEL_KEY], d: h.d, kind: "price" }));
      if (series.length >= 2) seriesKind = "local"; else series = [];
    }
  }
  const mdLabel = (d) => {
    const part = String(d).split("-");
    return part.length === 3 ? `${+part[1]}/${+part[2]}` : String(d);
  };
  const lastQuote = series[series.length - 1];
  const overlay = seriesKind === 'official' && !reference && Number.isFinite(focusPrice)
    && fetchedAt > 0 && lastQuote && lastQuote.d <= YMD(stamp)
    && focusPrice.toFixed(2) !== lastQuote.v.toFixed(2);
  const quoteLabel = fetchError ? '缓存' : '现价';
  const chartPoints = overlay ? [...series, { v: focusPrice, d: YMD(stamp), kind: 'quote' }] : series;
  const seriesLabels = chartPoints.map(point => point.kind === 'quote'
    ? `${quoteLabel} ${point.v.toFixed(2)}` : mdLabel(point.d));
  const seriesGaps = seriesKind === "official" && bf && Array.isArray(bf.gaps)
    ? chartPoints.map((p, i) => (i > 0 && bf.gaps.some((d) => d > chartPoints[i - 1].d && (d < p.d || (p.kind === 'quote' && d === p.d))) ? i : -1)).filter((i) => i > 0)
    : [];
  const bfLatest = seriesKind === "official" ? series[series.length - 1] : null;
  const errText = regionInvalid ? "地区参数错误" : fetchError ? "获取失败" : "暂无数据";

  // ── 锁屏 accessory 尺寸（避免返回非法结构）────────────────────
  if (isAccessory) {
    const circular = family === 'accessoryCircular';
    const rectangular = family === 'accessoryRectangular';
    const note = regionInvalid ? '地区错误' : !hasAnyPrice ? '获取失败' : focusPrice === null ? '暂无报价' : '';
    const value = note || fmt(focusPrice);
    const label = FUEL_LABEL + (fetchError && hasCache ? ' 缓' : '');
    const line = (text,size) => ({type:'text',text,font:{size,weight:'semibold'},maxLines:1,minScale:0.65,textAlign:'center'});
    return {type:'widget',padding:2,refreshAfter:refreshTime,
      children:circular ? [line(label,10),line(value,12)] : rectangular ? [line(`${regionName} ${FUEL_LABEL} ${value}`,14),line(timeStr,10)] : [line(`${label} ${value}`,13)]};
  }
  const small = isSmall, large = isLarge;
  const width = small ? 158 : isXL ? 684 : 338;
  const height = large ? 354 : 158;
  const paper = '#FCFCFB', ink = '#182526', muted = '#59696D', pine = '#09564F';
  const safe = value => String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  let art = `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='${height}' viewBox='0 0 ${width} ${height}'><rect width='100%' height='100%' fill='${paper}'/>`;
  function text(x,y,value,size,color=ink,weight=500,anchor='start',limit=width) {
    const units = Array.from(String(value)).reduce((sum,ch)=>sum+(/[ -~]/.test(ch) ? .59 : 1),0);
    art+=`<text x='${x}' y='${y}' font-family='Helvetica Neue, PingFang SC, sans-serif' font-size='${Math.min(size,limit/Math.max(1,units))}' font-weight='${weight}' text-anchor='${anchor}' fill='${color}'>${safe(value)}</text>`;
  }
  function line(x,y,endX,endY,color='#DFE6E5',stroke=0.8,dash='') {
    art+=`<line x1='${x}' y1='${y}' x2='${endX}' y2='${endY}' stroke='${color}' stroke-width='${stroke}' stroke-linecap='round' ${dash?`stroke-dasharray='${dash}'`:''}/>`;
  }
  const side = small ? 12 : 17;
  const area = regionInvalid ? '地区错误' : regionName || cnCity || cnProv;
  const head = small ? 22 : large ? 32 : 25;
  text(side,head,regionInvalid ? '地区参数错误' : area+(reference?'参考价':'油价'),small?13:large?18:15,ink,700,'start',small?78:width-175);
  text(width-side,head,small?timeStr:`元/升   ·   ${timeStr}`,small?10:12,muted,500,'end',small?53:155);
  const step = (width-2*(side-3))/(small?2:4);
  const top = small ? 30 : large ? 48 : 35;
  const cell = small ? 40 : large ? 66 : 51;
  allRows.forEach((row,index)=>{
    const center = side-3+step*((index%(small?2:4))+.5);
    const base = top+(small && index>=2?43:0);
    const active = row.key===FUEL_KEY;
    if(active) art+=`<rect x='${center-step/2+1}' y='${base}' width='${step-2}' height='${cell}' rx='${small?10:13}' fill='${pine}'/>`;
    text(center,base+(small?14:large?22:18),row.key==='diesel'?'0号柴油':row.label,small?10:12,active?'#C5F0DA':muted,600,'middle');
    text(center,base+cell-(small?6:large?12:8),fmt(row.price),small?17:large?24:21,active?'#FFFFFF':ink,700,'middle',step-8);
  });
  const prediction = FC_ON?fcPlain:'已关闭';
  const tone = prediction.startsWith('↑')?'#BB4633':prediction.startsWith('↓')?pine:ink;
  if(small){
    text(side,130,'预测',10,muted);text(146,130,prediction,11,tone,600,'end',94);
    text(side,145,'下轮',10,muted);text(146,145,nextTimeTxt,11,ink,600,'end',94);
  }else{
    const points = chartPoints.slice(-10);
    const left = large?53:19, right = large?width-22:177;
    const floor = large?241:141, ceiling = large?164:118;
    const heading = large?143:107;
    text(side,heading,FUEL_LABEL+(seriesKind==='local'?'快照':'走势'),large?14:11,ink,600);
    if(points.length){
      const detail = overlay ? `${quoteLabel} ${fmt(focusPrice)}` : bfLatest ? `核价 ${fmt(bfLatest.v)}` : '本地记录';
      text(right,heading,large && overlay?`核价 ${fmt(bfLatest.v)}   ·   ${detail}`:detail,large?12:10,overlay?'#2069CE':muted,500,'end',large?215:94);
      const low=Math.min(...points.map(point=>point.v)),high=Math.max(...points.map(point=>point.v));
      if(large){
        for(const value of new Set([high,low])){
          const y=high===low?(floor+ceiling)/2:value===high?ceiling:floor;
          text(43,y+4,fmt(value),10,muted,500,'end');line(left,y,right,y,'#DCE5E3',1,'2 4');
        }
        text(left,261,mdLabel(points[0].d),10,muted);
        if(points.length>1)text(right,261,mdLabel(points[points.length-1].d),10,muted,500,'end');
      }
      let previous=null;
      points.forEach((point,index)=>{
        const x=left+(right-left)*(points.length===1?.5:index/(points.length-1));
        const y=high===low?(floor+ceiling)/2:floor-(point.v-low)/(high-low)*(floor-ceiling);
        const quote=point.kind==='quote',color=quote?'#2069CE':'#127B6B';
        if(previous&&!seriesGaps.includes(index+chartPoints.length-points.length))line(previous.x,previous.y,x,y,color,large?2.4:1.8,quote?'3 4':'');
        if(large||index===points.length-1||point.kind==='unchanged')art+=`<circle cx='${x}' cy='${y}' r='${index===points.length-1?3.3:2.2}' fill='${point.kind==='unchanged'?paper:color}' stroke='${color}' stroke-width='1.3'/>`;
        previous={x,y};
      });
    }else text(side,large?204:134,SHOW_TREND?'暂无历史数据':'走势已关闭',12,muted);
    if(large){
      line(side,277,width-side,277);
      const cost = focusPrice?'¥'+(liters*focusPrice).toFixed(2):'--';
      [['涨跌预测',prediction],['预计下轮',nextTimeTxt],[`${FUEL_LABEL}加满 ${liters}L`,cost]].forEach(([name,value],index)=>{
        const center=width*(index+.5)/3;
        text(center,301,name,11,muted,500,'middle',width/3-16);
        text(center,327,value,16,index?ink:tone,700,'middle',width/3-17);
      });
    }else{
      line(190,98,190,143);
      text(203,111,'预测',11,muted); text(321,111,prediction,12,tone,600,'end',88);
      text(203,139,'下轮',11,muted); text(321,139,nextTimeTxt,12,ink,600,'end',88);
    }
  }
  art+='</svg>';
  return {type:'widget', padding:0, refreshAfter:refreshTime, backgroundImage:'data:image/svg+xml;base64,'+b64(art),children:[{type:'spacer'}]};
}
