/*
@Name：PingMe 账号抓取
@Author：怎么肥事 / yaowuliu
@date 2026-11-13

由 PingMe.yaml 的 http_request 调用，抓 api.pingmeapp.net/app/queryBalanceAndBonus 的请求，
把 query 参数 + 请求头存进 pingme_accounts_v1（多账号仓库），供 pingme-sign.js / pingme-video.js 使用。
v1.2.0 账号 ID 改用邮箱：有 email 参数时按邮箱归一化后的 md5 做 ID（并复用已有同邮箱记录的 ID），
  没有 email 才退回参数指纹；入库时顺手把同邮箱的旧重复记录合并（保留 updatedAt 较新的一条）。
  原因：旧指纹把 version / uniquedeviceid 都算进去了，App 升级或设备号变化就会把同一账号再入库一次。
*/
const SCRIPT_VER = 'capture-v1.2.0';
const NAME = 'PingMe抓包';
const STORE_KEY = 'pingme_accounts_v1';

const $ = {
  getdata(k) { try { return $persistentStore.read(k); } catch (e) { return null; } },
  setdata(v, k) { try { return $persistentStore.write(v, k); } catch (e) { return false; } },
  log(...a) { console.log(`[${NAME}] ` + a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); },
  msg(title, subtitle, body) { try { $notification.post(title, subtitle || '', body || ''); } catch (e) {} },
  done(v) { try { $done(v || {}); } catch (e) {} }
};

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

function normalizeHeaderNameMap(headers) {
  const out = {};
  Object.keys(headers || {}).forEach(k => {
    let name = k;
    const low = k.toLowerCase();
    if (low === 'user-agent') name = 'User-Agent';
    else if (low === 'accept') name = 'Accept';
    else if (low === 'accept-language') name = 'Accept-Language';
    else if (low === 'accept-encoding') name = 'Accept-Encoding';
    out[name] = headers[k];
  });
  return out;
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

function fingerprintOf(paramsRaw) {
  const drop = { sign: 1, signDate: 1, timestamp: 1, ts: 1, nonce: 1, random: 1, reqTime: 1, reqId: 1, requestId: 1 };
  const base = Object.keys(paramsRaw || {}).filter(k => !drop[k]).sort().map(k => `${k}=${paramsRaw[k]}`).join('&');
  return MD5(base).slice(0, 12);
}

// 邮箱归一化：decode → 去空白 → 小写；空串表示没有邮箱
function normalizeEmail(raw) {
  let s = String(raw == null ? '' : raw);
  try { s = decodeURIComponent(s); } catch (e) {}
  return s.trim().toLowerCase();
}
function emailId(email) {
  return MD5('email|' + email).slice(0, 12);
}
// 合并同邮箱的旧重复记录（保留 updatedAt 较新的一条），返回合并后的 store
function dedupeStoreByEmail(store) {
  const accounts = store.accounts || {};
  const keepByMail = new Map();
  const drop = new Set();
  Object.keys(accounts).forEach(id => {
    const rec = accounts[id];
    const mail = normalizeEmail(rec && (rec.email || (rec.capture && rec.capture.paramsRaw && rec.capture.paramsRaw.email)));
    if (!rec) { drop.add(id); return; }
    if (!mail) return;
    rec.email = rec.email || mail;   // 补上旧记录缺的 email 字段（去重用）
    const prev = keepByMail.get(mail);
    if (!prev) { keepByMail.set(mail, id); return; }
    const prevRec = accounts[prev];
    if ((Number(rec.updatedAt) || 0) > (Number(prevRec.updatedAt) || 0)) {
      drop.add(prev);
      keepByMail.set(mail, id);
    } else {
      drop.add(id);
    }
  });
  if (!drop.size) return { store, merged: 0 };
  const order = (store.order || []).filter(id => !drop.has(id));
  drop.forEach(id => { delete accounts[id]; });
  store.accounts = accounts;
  store.order = order;
  return { store, merged: drop.size };
}

function verifiedWrite(key, value) {
  try {
    return $persistentStore.write(value, key) !== false && $persistentStore.read(key) === value;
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

function loadStore() {
  const raw = $persistentStore.read(STORE_KEY);
  return raw == null ? { version: 1, accounts: {}, order: [] } : checkedStore(raw);
}

/* ---------------- 抓包 ---------------- */
(function capture() {
  if (typeof $request === 'undefined' || !$request) {
    $.log('非抓包环境，跳过');
    return $.done({});
  }

  const paramsRaw = parseRawQuery($request.url);
  const headersMap = normalizeHeaderNameMap($request.headers || {});
  let baseUA = '';
  Object.keys(headersMap).forEach(k => { if (k.toLowerCase() === 'user-agent') baseUA = headersMap[k]; });

  let store;
  try { store = loadStore(); } catch (_) {
    $.msg(NAME, '账号仓库无法读取', '已停止写入，请检查原数据。');
    return $.done({});
  }
  // 先合并同邮箱的旧重复记录
  const deduped = dedupeStoreByEmail(store);
  store = deduped.store;
  if (deduped.merged) $.log(`${SCRIPT_VER} 合并同邮箱重复记录 ${deduped.merged} 条`);

  const email = normalizeEmail(paramsRaw.email);
  let id = email ? emailId(email) : fingerprintOf(paramsRaw);
  // 已有同邮箱记录（旧指纹 ID 的老记录）→ 沿用它的 ID，免得历史数据/记忆全部换号
  if (email && !store.accounts[id]) {
    const legacyHit = (store.order || []).find(x => store.accounts[x] && normalizeEmail(store.accounts[x].email) === email);
    if (legacyHit) id = legacyHit;
  }
  const now = Date.now();
  const existed = !!store.accounts[id];
  const uaSeed = existed ? store.accounts[id].uaSeed : store.order.length;
  const usedNames = new Set(store.order.map(x => store.accounts[x].alias));
  let number = 1;
  while (usedNames.has(`账号${number}`)) number++;
  const alias = existed ? store.accounts[id].alias : `账号${number}`;

  store.accounts[id] = {
    id: id,
    alias,
    email: email,
    uaSeed,
    baseUA,
    capture: { url: $request.url, paramsRaw, headers: headersMap },
    createdAt: existed ? store.accounts[id].createdAt : now,
    updatedAt: now
  };
  if (!existed) store.order.push(id);
  if (!verifiedWrite(STORE_KEY, JSON.stringify(store))) {
    $.msg(NAME, '保存未确认', '请检查本地存储。');
    return $.done({});
  }

  const total = store.order.length;
  const mergedNote = deduped.merged ? `\n已合并旧重复记录：${deduped.merged} 条` : '';
  $.msg(`PingMe 抓包`, existed ? '🔄 账号参数已更新' : '✅ 新账号已入库',
    `${alias}（id:${id}）${email ? `\n📧 ${email}` : ''}\n当前账号总数：${total}${mergedNote}`);
  $.log(`${SCRIPT_VER} ${existed ? 'update' : 'add'} ${id} (email=${email || '-'})`);
  $.done({});
})();
