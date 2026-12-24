#!/bin/sh
# 仓库统一门禁：本地和 CI（.github/workflows/validate.yml）跑的是同一条命令。
#
#   sh scripts/check_all.sh
#
# 覆盖面（顺序固定，任一失败即非零退出）：
#   1 全仓静态校验      python3 scripts/check_repo.py（YAML/元数据/链接/目录树/自引用/rewrites 守卫）
#   2 中国规则集专项     python3 rules/china/verify.py
#   3 BiliBili 行为测试  node rules/bilibili-redirect/test.mjs + test-auto.mjs
#   4 Coolapk 行为测试   node <临时目录>/test.mjs（拷 test.mjs + coolapk.js→coolapk.mjs 到临时目录，
#                        不在工作区生成 coolapk.mjs，也不覆盖用户已有文件）
#   5 BiliBili 开关解析   python3 scripts/tests/test_bilibili_toggles.py（合成样本，无网络无凭据）
#   6 YouTube 适配层测试  node rules/youtube/test-adapter.mjs（纯模拟 ctx，无网络）
#      Shorts 广告卡剥离  node rules/youtube/test-shorts-adcard.mjs
#      next 贴片广告字段  node rules/youtube/test-next-adfield.mjs
#   7 拼多多打卡行为测试  node <临时目录>/pdd/test.mjs（模拟 ctx，无网络；拷 test.mjs 与两个脚本为 .mjs）
#   8 一点点奶茶签到测试  node <临时目录>/alittle-checkin/test.mjs（模拟 ctx，无网络）
#   9 空白与冲突残留     git diff --check（工作区 vs HEAD）
#
# 与 CI 的差别只有一处：CI 的「空白与冲突残留」检查的是 PR base..HEAD（或 push 的 before..HEAD）
# 这段提交范围内的差异 —— 因为 CI 检出的工作区是干净的，工作区 diff 永远为空；
# 本地这一步查的是你还没提交的改动。其余步骤完全一致。
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT"

fail=0
step() { printf '\n== %s\n' "$1"; }
run() {
    name=$1
    shift
    if "$@"; then return 0; fi
    printf '[FAIL] %s\n' "$name"
    fail=1
    return 0
}

# ── 依赖：唯一第三方依赖 pyyaml；CI 会显式装同一版本，这里只在缺失时兜底 ──
if ! python3 -c 'import yaml' >/dev/null 2>&1; then
    echo '[info] 缺少 pyyaml，安装 pyyaml==6.0.2'
    python3 -m pip install --quiet --disable-pip-version-check pyyaml==6.0.2
fi
if ! command -v node >/dev/null 2>&1; then
    echo '[FAIL] 需要 node（行为测试用，CI 用 Node 22）'
    exit 1
fi

step '1/9 全仓静态校验 scripts/check_repo.py'
run 'check_repo' python3 scripts/check_repo.py

step '2/9 中国规则集 rules/china/verify.py'
run 'china verify' python3 rules/china/verify.py

step '3/9 BiliBili Redirect 行为测试'
run 'bilibili-redirect test' node rules/bilibili-redirect/test.mjs
run 'bilibili-redirect auto test' node rules/bilibili-redirect/test-auto.mjs

step '4/9 Coolapk 行为测试（临时目录，不写工作区）'
TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/egern-gate.XXXXXX")
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM
cp rules/coolapk/test.mjs "$TMP_DIR/test.mjs"
cp rules/coolapk/coolapk.js "$TMP_DIR/coolapk.mjs"
run 'coolapk test' node "$TMP_DIR/test.mjs"

step '5/9 BiliBili 开关解析离线测试（合成样本）'
run 'bilibili toggles' python3 scripts/tests/test_bilibili_toggles.py

step '6/9 YouTube 适配层回归测试（模拟 ctx，无网络）'
run 'youtube adapter test' node rules/youtube/test-adapter.mjs
run 'youtube shorts ad-card test' node rules/youtube/test-shorts-adcard.mjs
run 'youtube next ad-field test' node rules/youtube/test-next-adfield.mjs

step '7/9 拼多多打卡行为测试（临时目录，模拟 ctx，无网络）'
mkdir -p "$TMP_DIR/pdd"
cp rules/pdd-checkin/test.mjs "$TMP_DIR/pdd/test.mjs"
cp rules/pdd-checkin/pdd-checkin.js "$TMP_DIR/pdd/pdd-checkin.mjs"
cp rules/pdd-checkin/pdd-checkin-capture.js "$TMP_DIR/pdd/pdd-checkin-capture.mjs"
run 'pdd-checkin test' node "$TMP_DIR/pdd/test.mjs"

step '8/9 一点点奶茶签到行为测试（临时目录，模拟 ctx，无网络）'
mkdir -p "$TMP_DIR/alittle-checkin"
cp rules/alittle-checkin/test.mjs "$TMP_DIR/alittle-checkin/test.mjs"
cp rules/alittle-checkin/alittle-checkin.js "$TMP_DIR/alittle-checkin/alittle-checkin.mjs"
cp rules/alittle-checkin/alittle-checkin-capture.js "$TMP_DIR/alittle-checkin/alittle-checkin-capture.mjs"
run 'alittle-checkin test' node "$TMP_DIR/alittle-checkin/test.mjs"

step '9/9 空白与冲突残留（工作区 vs HEAD）'
if git rev-parse --git-dir >/dev/null 2>&1; then
    run 'git diff --check' git diff --check
    run 'git diff --cached --check' git diff --cached --check
else
    echo '[info] 不是 git 工作区，跳过'
fi

if [ "$fail" -ne 0 ]; then
    printf '\n[FAIL] check_all 有失败项\n'
    exit 1
fi
printf '\n[PASS] check_all 全部通过\n'
