#!/usr/bin/env bash
# dsh-cosplay-manager 卸载器
#
# 删除三类：
#   1. patch 里的 insert 注册段（严格白名单结构）
#   2. configEditor 新建的顶层 `- id: cosplay-manager` 行（含 config 块）
#   3. node_modules/<package>（需 --force-clean-dirs）
#
# 用法：
#   bash uninstall.sh [--dry-run] [--force-clean-dirs] [--baseline <file>]
#
# 安全约定：
#   - 参数、基线文件、两段结构校验全部在**任何写操作之前**完成。
#   - dry-run 绝对只读（不删文件、不删目录、不改权限）。
#   - 结构必须是安装器生成的白名单形态；任何额外内容 → 中止。
#   - 结果写入同目录临时文件，权限继承原文件，最后一次性替换。
#   - 保留原文件的末尾换行状态。
#   - 残留、目录未删、基线不一致 → 退出码非零。
set -euo pipefail

PROFILE="${DSH_PROFILE_DIR:-$HOME/.dsh/profiles/desktop}"
PATCH="$PROFILE/cordis.patch.yml"
ENTRY_ID="cosplay-manager"
PKG="dsh-cosplay-manager"
DST="$PROFILE/node_modules/$PKG"
HEADER='# ── dsh-cosplay-manager 注册段 ──'

MODE="apply"
CLEAN_DIRS=0
BASELINE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) MODE="dry-run"; shift ;;
    --force-clean-dirs) CLEAN_DIRS=1; shift ;;
    --baseline)
      [ $# -ge 2 ] || { echo "ERROR: --baseline 缺少文件参数" >&2; exit 2; }
      BASELINE="$2"; shift 2 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

echo "== profile: $PROFILE"
echo "== mode: $MODE"

if [ ! -f "$PATCH" ]; then
  echo "ERROR: $PATCH 不存在" >&2
  exit 1
fi

# 基线必须是可读文件——在任何写操作之前检查，dry-run 也要检查。
if [ -n "$BASELINE" ] && [ ! -f "$BASELINE" ]; then
  echo "ERROR: 基线文件不存在: $BASELINE" >&2
  exit 1
fi

line_at() { sed -n "${1}p" "$PATCH"; }

# awk 在本环境读不了非 ASCII 路径（例如工作区含中文），
# 统一 cd 到文件所在目录、用相对文件名调用。
awk_file() {
  local file="$1"
  shift
  ( cd "$(dirname "$file")" && awk "$@" "$(basename "$file")" )
}

line_count() { awk_file "$1" 'END { print NR }'; }
abort() { echo "ERROR: $*" >&2; echo "已中止，未修改任何文件。" >&2; exit 1; }

# ── 1. insert 段：严格白名单（前 4 行精确匹配，其后到顶层边界只允许空行） ─
S1=""
E1=""
STARTS="$(grep -nxF -- "$HEADER" "$PATCH" | cut -d: -f1 || true)"
if [ -n "${STARTS:-}" ]; then
  CNT="$(printf '%s\n' "$STARTS" | grep -c . || true)"
  [ "$CNT" -eq 1 ] || abort "找到 $CNT 处 insert 段首，拒绝自动删除"
  S1="$STARTS"
  [ "$(line_at $((S1 + 1)))" = "- insert:" ] || abort "第 $((S1 + 1)) 行不是 - insert:"
  [ "$(line_at $((S1 + 2)))" = "    - id: $ENTRY_ID" ] || abort "第 $((S1 + 2)) 行不是本插件条目"
  [ "$(line_at $((S1 + 3)))" = "      name: $PKG" ] || abort "第 $((S1 + 3)) 行不是本插件 name"

  # 段真正结束在下一个顶格 `- ` 条目（或文件末尾）。
  # 注意：顶格注释**不是**边界——它后面可能还挂着本不该删的缩进条目，
  # 因此注释会让下面的“只允许空行”检查直接中止。
  BOUND="$(awk_file "$PATCH" -v s="$S1" 'NR > s + 3 && $0 ~ /^-[[:space:]]/ { print NR; f=1; exit } END { if (!f) print NR + 1 }')"
  for ((i = S1 + 4; i < BOUND; i++)); do
    l="$(line_at "$i")"
    if [ -n "$l" ]; then
      abort "insert 段第 $i 行是额外内容（段后只允许空行）：[$l]"
    fi
  done
  E1=$((BOUND - 1))
  while [ "$E1" -gt "$S1" ] && [ -z "$(line_at "$E1")" ]; do E1=$((E1 - 1)); done
  echo "== insert 段：第 ${S1}–${E1} 行，白名单校验通过"
else
  echo "== 未找到 insert 段"
fi

# ── 2. 顶层 config 行：前两行精确，后面只允许缩进的 config ───────────────
S2=""
E2=""
TOPS="$(grep -nxF -- "- id: $ENTRY_ID" "$PATCH" | cut -d: -f1 || true)"
if [ -n "${TOPS:-}" ]; then
  CNT="$(printf '%s\n' "$TOPS" | grep -c . || true)"
  [ "$CNT" -eq 1 ] || abort "找到 $CNT 条顶层 $ENTRY_ID 行，拒绝自动删除"
  S2="$TOPS"
  [ "$(line_at $((S2 + 1)))" = "  name: $PKG" ] || abort "第 $((S2 + 1)) 行必须是两空格缩进的 name: $PKG"
  # 边界只认下一个顶格 `- ` 条目（或文件末尾）。顶格注释不是边界——
  # 它后面可能还跟着属于本块的缩进内容，那种结构无法安全判定，必须拒绝。
  E2="$(awk_file "$PATCH" -v s="$S2" 'NR > s && $0 ~ /^-[[:space:]]/ { print NR - 1; f=1; exit } END { if (!f) print NR }')"
  while [ "$E2" -gt "$S2" ] && [ -z "$(line_at "$E2")" ]; do E2=$((E2 - 1)); done
  # 块内只要求“缩进”；允许角色数组里的 `- id:`（configEditor 的正常输出形态）
  for ((i = S2 + 2; i <= E2; i++)); do
    l="$(line_at "$i")"
    if [ -n "$l" ] && [[ "$l" != [[:space:]]* ]]; then
      abort "顶层块第 $i 行不是缩进内容（疑似注释或结构异常）：[$l]"
    fi
  done
  echo "== 顶层 config 行：第 ${S2}–${E2} 行，结构校验通过"
else
  echo "== 未找到顶层 config 行"
fi

# ── 3. 两段不得重叠 ──────────────────────────────────────────────────────
if [ -n "$S1" ] && [ -n "$S2" ]; then
  if [ "$S2" -ge "$S1" ] && [ "$S2" -le "$E1" ]; then abort "两段范围重叠"; fi
  if [ "$S1" -ge "$S2" ] && [ "$S1" -le "$E2" ]; then abort "两段范围重叠"; fi
fi

# ── 4. 展示将删除的内容 ──────────────────────────────────────────────────
if [ -n "$S1" ]; then echo "-- insert 段 --"; sed -n "${S1},${E1}p" "$PATCH"; fi
if [ -n "$S2" ]; then echo "-- 顶层 config 行 --"; sed -n "${S2},${E2}p" "$PATCH" | head -8; fi

if [ "$MODE" = "dry-run" ]; then
  echo "== dry-run：未修改任何文件"
if [ -e "$DST" ]; then echo "   模块目录仍存在（dry-run 不删除）：$DST"; fi
  if [ -n "$BASELINE" ]; then
    echo "   （dry-run 不做基线比对，避免误解为已校验）"
  fi
  exit 0
fi

# ── 5. 生成临时文件（同目录、继承权限）并替换 ────────────────────────────
TOTAL="$(line_count "$PATCH")"
NO_FINAL_NEWLINE=0
if [ -n "$(tail -c 1 "$PATCH" 2>/dev/null || true)" ]; then NO_FINAL_NEWLINE=1; fi

TMP="$(mktemp "$(dirname "$PATCH")/.patch-uninstall.XXXXXX")"
TMP_OUT="${TMP}.out"
trap 'rm -f "$TMP" "$TMP_OUT"' EXIT

cp -p "$PATCH" "$TMP"

if [ -n "$S1" ] && [ -n "$S2" ]; then
  awk_file "$TMP" -v a="$S1" -v b="$E1" -v c="$S2" -v d="$E2" 'NR < a || NR > b { if (NR < c || NR > d) print }' > "$TMP_OUT"
elif [ -n "$S1" ]; then
  awk_file "$TMP" -v a="$S1" -v b="$E1" 'NR < a || NR > b' > "$TMP_OUT"
elif [ -n "$S2" ]; then
  awk_file "$TMP" -v a="$S2" -v b="$E2" 'NR < a || NR > b' > "$TMP_OUT"
else
  cp -p "$TMP" "$TMP_OUT"
fi

# 原文件无末尾换行、且**确实重建过**、且被删段不含文件末尾 → 截掉 awk 补上的那个换行
HAS_SECTIONS=0
if [ -n "$S1" ] || [ -n "$S2" ]; then HAS_SECTIONS=1; fi

DELETED_END=0
if [ -n "$E1" ]; then DELETED_END=$E1; fi
if [ -n "$E2" ] && [ "$E2" -gt "$DELETED_END" ]; then DELETED_END=$E2; fi

if [ "$HAS_SECTIONS" = "1" ] && [ "$NO_FINAL_NEWLINE" = "1" ] && [ "$DELETED_END" -lt "$TOTAL" ] && [ -s "$TMP_OUT" ]; then
  BYTES="$(wc -c < "$TMP_OUT")"
  BYTES="$((BYTES))"
  SZ=$((BYTES - 1))
  if [ "$SZ" -ge 0 ]; then
    head -c "$SZ" "$TMP_OUT" > "${TMP_OUT}.trim"
    mv "${TMP_OUT}.trim" "$TMP_OUT"
  fi
fi

# 删除后若没有任何 YAML 内容（只剩注释/空行），补回模板的空数组字面量，
# 否则恢复出来的 patch 不是合法 YAML 序列。
LAST_CONTENT_OUT="$(grep -v '^[[:space:]]*#' "$TMP_OUT" | grep -v '^[[:space:]]*$' | tail -1 || true)"
if [ -z "${LAST_CONTENT_OUT:-}" ] && [ -s "$TMP_OUT" ]; then
  printf '%s\n' "[]" >> "$TMP_OUT"
  echo "== 已补回空数组字面量 []"
fi

# 删除前先检查候选结果：若仍有 cosplay-manager 相关行，说明存在不符合白名单的
# 注册形态（例如 `- id: 'cosplay-manager'` 带引号）。此时不得替换、不得删目录。
if grep -q "cosplay-manager" "$TMP_OUT" 2>/dev/null; then
  echo "ERROR: 删除候选结果里仍有 cosplay-manager 相关行，可能存在未识别的注册形态：" >&2
  grep -n "cosplay-manager" "$TMP_OUT" | head -5 >&2
  echo "已中止，未替换 patch、未删除模块目录。" >&2
  exit 1
fi

# 基线作为**前置门槛**：先比对临时结果，不一致就不替换、不删目录。
if [ -n "$BASELINE" ]; then
  if ! diff -q "$BASELINE" "$TMP_OUT" >/dev/null; then
    echo "ERROR: 卸载结果与基线不一致，已中止（patch 与模块目录均未改动）" >&2
    diff "$BASELINE" "$TMP_OUT" | head -20 >&2
    exit 1
  fi
  echo "== 基线前置比对通过（此时尚未替换）"
fi

# 写回 TMP（保留其权限），再整体替换
cat "$TMP_OUT" > "$TMP"
mv "$TMP" "$PATCH"
echo "== patch 已更新"

# ── 6. 模块目录 ──────────────────────────────────────────────────────────
DIR_STATUS="not-present"
if [ -d "$DST" ]; then
  if [ "$CLEAN_DIRS" = "1" ]; then
    rm -rf "$DST"
    DIR_STATUS="removed"
    echo "== 已删除模块目录"
  else
    DIR_STATUS="kept"
    echo "!! 模块目录未删除（未指定 --force-clean-dirs）：$DST"
  fi
else
  echo "== 模块目录不存在"
fi

# ── 7. 残留与基线 ────────────────────────────────────────────────────────
LEFT="$(grep -c "cosplay-manager\|dsh-cosplay-manager" "$PATCH" 2>/dev/null || true)"
echo "== 残留检查：patch 相关行数 ${LEFT:-0}（应为 0）"

EXIT=0
if [ "${LEFT:-0}" != "0" ]; then echo "!! patch 仍有残留" >&2; EXIT=1; fi
if [ "$DIR_STATUS" = "kept" ]; then echo "!! 卸载不完整：模块目录仍在" >&2; EXIT=1; fi

if [ -n "$BASELINE" ]; then
  if diff -q "$BASELINE" "$PATCH" >/dev/null; then
    echo "== 基线比对：✅ 逐字节一致"
  else
    echo "== 基线比对：❌ 存在差异（替换后才出现，说明写入阶段出错）" >&2
    diff "$BASELINE" "$PATCH" | head -20 >&2
    EXIT=1
  fi
fi

exit "$EXIT"
