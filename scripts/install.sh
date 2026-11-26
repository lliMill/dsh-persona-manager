#!/usr/bin/env bash
# dsh-cosplay-manager 安装器
#
# 按 docs/INSTALL-CONTRACT.md 执行：只往 profile patch 追加固定 4 行的 insert 段，
# 并把 package.json + src/ 复制进 node_modules。
#
# 用法：
#   bash install.sh [--dry-run] [--baseline <file>]
#
# 安全约定：
#   - 全部前置检查（含基线比对）在任何写操作之前；任一失败 → 不改动任何文件。
#   - --dry-run 不备份、不建目录。
#   - 不覆盖已有安装，备份文件名冲突时自动加序号。
#   - 追加前要求 patch 以换行结尾，避免把注册注释粘到原末行。
#   - patch 用"同目录临时文件 + mv 原子替换"，不是先截断再写。
#   - 复制或替换失败时回滚，并明确报告回滚是否完整。
#
# 假设：安装期间没有其他进程同时修改该 profile 的 patch。
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
PROFILE="${DSH_PROFILE_DIR:-$HOME/.dsh/profiles/desktop}"
PATCH="$PROFILE/cordis.patch.yml"
ENTRY_ID="cosplay-manager"
PKG="dsh-cosplay-manager"
DST="$PROFILE/node_modules/$PKG"
HEADER='# ── dsh-cosplay-manager 注册段 ──'
REQUIRED_SRC="index.js runtime.js tools.js store.js migrate.js policy.js"

MODE="apply"
BASELINE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) MODE="dry-run"; shift ;;
    --baseline)
      [ $# -ge 2 ] || { echo "ERROR: --baseline 缺少文件参数" >&2; exit 2; }
      BASELINE="$2"; shift 2 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

echo "== source: $ROOT"
echo "== profile: $PROFILE"
echo "== mode: $MODE"

fail() { echo "ERROR: $*" >&2; echo "已中止，未修改任何文件。" >&2; exit 1; }

# ── 1. 源完整性（入口 + 全部传递依赖） ───────────────────────────────────
[ -f "$ROOT/package.json" ] || fail "源包缺少 package.json"
[ -d "$ROOT/src" ] || fail "源包缺少 src 目录"
for f in $REQUIRED_SRC; do
  [ -f "$ROOT/src/$f" ] || fail "源包缺少 src/$f（安装后插件将无法加载）"
done
echo "== 源完整性检查通过（$(echo $REQUIRED_SRC | wc -w) 个必需文件）"

# ── 2. 目标与 patch 前置条件 ─────────────────────────────────────────────
[ -f "$PATCH" ] || fail "profile patch 不存在: $PATCH"
[ -r "$PATCH" ] || fail "profile patch 不可读: $PATCH"
[ -s "$PATCH" ] || fail "profile patch 是空文件，拒绝安装（契约要求非空且以换行结尾）"

if [ -n "$(tail -c 1 "$PATCH" 2>/dev/null || true)" ]; then
  fail "profile patch 末尾没有换行，无法安全追加；请先规范化该文件"
fi

# 宽松检查：任何形态的已有注册（包括 `- id: 'cosplay-manager'` 带引号）都拒绝，
# 因为安装器无法安全判定其结构，也不应产生重复注册。
if grep -q "cosplay-manager" "$PATCH" 2>/dev/null; then
  fail "patch 里已存在 cosplay-manager 相关注册（含无法识别的形态），拒绝安装"
fi

if [ -e "$DST" ]; then
  fail "模块目录已存在，拒绝覆盖: $DST"
fi

# ── 3. 基线前置比对（在任何写操作之前） ──────────────────────────────────
if [ -n "$BASELINE" ]; then
  [ -f "$BASELINE" ] || fail "基线文件不存在: $BASELINE"
  if ! diff -q "$BASELINE" "$PATCH" >/dev/null; then
    echo "ERROR: 当前 patch 与基线不一致，拒绝安装（未做任何修改）" >&2
    diff "$BASELINE" "$PATCH" | head -20 >&2
    exit 1
  fi
  echo "== 基线前置比对通过"
fi

echo "== 前置检查通过"

if [ "$MODE" = "dry-run" ]; then
  echo "== dry-run：将追加以下内容到 patch 末尾"
  printf '%s\n' "$HEADER" "- insert:" "    - id: $ENTRY_ID" "      name: $PKG"
  echo "== dry-run：未创建目录、未备份、未修改任何文件"
  exit 0
fi

# ── 4. 备份（不覆盖已有文件）与回滚准备 ──────────────────────────────────
STAMP="${INSTALL_TEST_STAMP:-$(date +%Y%m%d-%H%M%S)}"
BACKUP="$PATCH.install.$STAMP"
n=1
while [ -e "$BACKUP" ]; do
  BACKUP="$PATCH.install.$STAMP-$n"
  n=$((n + 1))
done

TMP="$(mktemp "$(dirname "$PATCH")/.patch-install.XXXXXX")"

COPIED=0
TMP_READY=0        # 内容已写进临时文件
PATCH_REPLACED=0   # 临时文件已替换成真实 patch
CREATED_NM=0
IN_CLEANUP=0

cleanup() {
  local code=$?
  rm -f "$TMP" 2>/dev/null || true
  [ "$IN_CLEANUP" = "1" ] && return
  IN_CLEANUP=1
  [ "$code" -eq 0 ] && return
  set +e
  local ok=1
  echo "" >&2
  echo "== 安装中断（exit $code），开始回滚" >&2
  if [ "$COPIED" = "1" ]; then
    if rm -rf "$DST" 2>/dev/null && [ ! -e "$DST" ]; then
      echo "   已删除 $DST" >&2
    else
      echo "   !! 删除失败: $DST" >&2
      ok=0
    fi
  fi
  # 只有真实 patch 被替换过才需要还原；仅在临时文件里操作过时不动原文件，
  # 避免把期间的外部编辑覆盖掉。
  if [ "$PATCH_REPLACED" = "1" ] && [ -f "$BACKUP" ]; then
    if cp -p "$BACKUP" "$PATCH" 2>/dev/null; then
      echo "   已用备份还原 patch" >&2
    else
      echo "   !! 还原失败，请手工执行：cp \"$BACKUP\" \"$PATCH\"" >&2
      ok=0
    fi
  elif [ "$TMP_READY" = "1" ]; then
    echo "   原 patch 未被替换，无需还原" >&2
  fi
  if [ "$CREATED_NM" = "1" ] && [ -d "$PROFILE/node_modules" ]; then
    if [ -z "$(ls -A "$PROFILE/node_modules" 2>/dev/null)" ]; then
      rmdir "$PROFILE/node_modules" 2>/dev/null || ok=0
    fi
  fi
  if [ "$ok" = "1" ]; then
    echo "   环境已回滚到安装前状态" >&2
  else
    echo "!! 回滚不完整，备份在: $BACKUP" >&2
  fi
  exit "$code"
}
trap cleanup EXIT

echo "== 备份 patch -> $(basename "$BACKUP")"
cp -p "$PATCH" "$BACKUP"

# ── 5. 复制模块 ─────────────────────────────────────────────────────────
if [ ! -d "$PROFILE/node_modules" ]; then
  mkdir -p "$PROFILE/node_modules"
  CREATED_NM=1
fi

echo "== 复制模块到 $DST"
COPIED=1
mkdir -p "$DST"
cp -p "$ROOT/package.json" "$DST/package.json"
cp -r "$ROOT/src" "$DST/src"

for f in $REQUIRED_SRC; do
  [ -f "$DST/src/$f" ] || fail "复制后缺少 src/$f"
done
[ -f "$DST/package.json" ] || fail "复制后缺少 package.json"
echo "== 模块复制完成"

if [ "${INSTALL_TEST_FAIL_AFTER_COPY:-}" = "1" ]; then
  echo "TEST HOOK: simulated failure after copy" >&2
  exit 1
fi

# ── 6. 在临时文件上追加，校验后原子替换 ─────────────────────────────────
cp -p "$PATCH" "$TMP"

# 模板 patch 可能以空数组字面量 `[]` 结尾。直接追加会形成"两个 YAML 文档"，
# 解析直接失败。安装时先移除该行，由注册段取代它的位置。
EMPTY_ARRAY_LINE="$(grep -n '^\[\]$' "$TMP" | tail -1 | cut -d: -f1 || true)"
LAST_CONTENT="$(grep -v '^[[:space:]]*#' "$TMP" | grep -v '^[[:space:]]*$' | tail -1 || true)"
if [ -n "${EMPTY_ARRAY_LINE:-}" ] && [ "$LAST_CONTENT" = "[]" ]; then
  echo "== 移除模板里的空数组字面量 []（第 ${EMPTY_ARRAY_LINE} 行）"
  # awk 在本环境读不了非 ASCII 路径，统一 cd 到目录后用相对文件名调用。
  ( cd "$(dirname "$TMP")" && awk -v n="$EMPTY_ARRAY_LINE" 'NR != n' "$(basename "$TMP")" > "$(basename "$TMP").base" )
  mv "$TMP.base" "$TMP"
fi

{
  printf '%s\n' "$HEADER"
  printf '%s\n' "- insert:"
  printf '%s\n' "    - id: $ENTRY_ID"
  printf '%s\n' "      name: $PKG"
} >> "$TMP"
TMP_READY=1

if [ "${INSTALL_TEST_FAIL_AFTER_APPEND:-}" = "1" ]; then
  echo "TEST HOOK: simulated failure after append" >&2
  exit 1
fi

# 校验追加结果与契约一致（段首注释 + 3 行条目）
TAIL4="$(tail -n 4 "$TMP")"
EXPECT="$(printf '%s\n' "$HEADER" "- insert:" "    - id: $ENTRY_ID" "      name: $PKG")"
if [ "$TAIL4" != "$EXPECT" ]; then
  fail "追加后的末尾与契约定不符"
fi

# 原子替换：TMP 由 cp -p 创建，已继承原 patch 权限
mv "$TMP" "$PATCH"
PATCH_REPLACED=1
echo "== patch 已更新（原子替换）"

echo "== 安装完成（尚未生效）：需完全退出并重新启动 DeepSeek Harness"
echo "   备份：$BACKUP"
