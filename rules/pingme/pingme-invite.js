/*
@Name：PingMe 邀请码抓取
@Author：a13609y
@date 2026-12-17

由 PingMe.yaml 的 http_response 调用，读 api.pingmeapp.net/app/getInviteCode 的响应，
把 result.inviteCode 存进 pingme_invite_code_v1；看视频任务在账号 canSetInviter=true 时会调 setInviter 回填。
响应体原样放行（$done({}) 不改动）。
*/
const SCRIPT_VER = 'invite-v1.0.0';
const NAME = 'PingMe邀请码';
const INVITE_KEY = 'pingme_invite_code_v1';

const $ = {
  getdata(k) { try { return $persistentStore.read(k); } catch (e) { return null; } },
  setdata(v, k) { try { return $persistentStore.write(v, k); } catch (e) { return false; } },
  log(...a) { try { console.log(`[${NAME}] ` + a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); } catch (e) {} },
  msg(title, subtitle, body) { try { $notification.post(title, subtitle || '', body || ''); } catch (e) {} },
  done(v) { try { $done(v || {}); } catch (e) {} }
};

function verifiedWrite(key, value) {
  try {
    return $persistentStore.write(value, key) !== false && $persistentStore.read(key) === value;
  } catch (_) { return false; }
}

(function main() {
  if (typeof $response === 'undefined' || !$response) {
    $.log('非响应环境，跳过');
    return $.done({});
  }
  let body = '';
  try { body = typeof $response.body === 'string' ? $response.body : ''; } catch (e) { body = ''; }
  if (!body) return $.done({});

  let obj;
  try { obj = JSON.parse(body); } catch (e) {
    $.log('响应不是 JSON，跳过');
    return $.done({});
  }
  const result = obj && obj.result;
  const code = result && result.inviteCode != null ? String(result.inviteCode).trim() : '';
  if (!code) return $.done({});

  if ($.getdata(INVITE_KEY) === code) {
    $.log(`${SCRIPT_VER} 邀请码未变化，跳过`);
    return $.done({});
  }
  if (verifiedWrite(INVITE_KEY, code)) {
    $.msg(`${NAME}`, '✅ 邀请码已保存', `${code}\n有可绑定邀请人的账号时，看视频任务会自动回填。`);
    $.log(`${SCRIPT_VER} saved`);
  } else {
    $.msg(`${NAME}`, '⚠️ 邀请码保存未确认', '请检查本地存储。');
  }
  return $.done({});
})();
