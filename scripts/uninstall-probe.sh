#!/usr/bin/env bash
# 阶段 2 验证探针 —— 卸载脚本（完全恢复原状）
#
# 用法：
#   bash uninstall-probe.sh --dry-run            # 只打印将删除的范围，绝对只读
#   bash uninstall-probe.sh                      # 校验结构后精确删除 patch 段
#   bash uninstall-probe.sh --force-clean-dirs   # 明确同意删除 node_modules 里的探针目录
#   bash uninstall-probe.sh --from-backup <文件>  # 结构异常时整体恢复备份
#
# 精确删除逻辑（宁可失败也不误删）：
#   1. 段首必须是**完整固定字符串**（安装脚本写入的那一行），不是前缀匹配
#   2. 段首后必须紧跟 `- insert:` + 主探针两行
#   3. L+4 只允许四种形态：合法 probe-any 条目 / config 子块缩进 / 空行 / 下一条顶层结构；
#      若是以 4 空格 `- ` 开头却不是合法 probe-any 条目，判定结构异常并中止
#   4. 结束边界只接受「顶格 `- ` 条目行」或「顶格 `# ` 注释行」或文件末尾
#   5. settings.update 写入的 `      config:` 子块因缩进而随段一起删除
#
# dry-run 是绝对只读模式：即使传了 --force-clean-dirs 也不会删除任何目录。
set -euo pipefail

PROFILE="${DSH_PROFILE_DIR:-$HOME/.dsh/profiles/desktop}"
PATCH="$PROFILE/cordis.patch.yml"
DST_MAIN="$PROFILE/node_modules/dsh-cosplay-manager-probe"
DST_ANY="$PROFILE/node_modules/probe-any-schema"
HEADER='# ── 阶段 2 验证探针（临时；运行 uninstall-probe.sh 或删除本节即恢复） ──'

MODE="apply"
CLEAN_DIRS=0
BACKUP_FILE=""

for arg in "$@"; do
  case "$arg" in
    --dry-run) MODE="dry-run" ;;
    --force-clean-dirs) CLEAN_DIRS=1 ;;
    --from-backup) MODE="from-backup" ;;
    *)
      if [ "$MODE" = "from-backup" ] && [ -z "$BACKUP_FILE" ]; then
        BACKUP_FILE="$arg"
      else
        echo "未知参数: $arg" >&2
        exit 2
      fi
      ;;
  esac
done

# 目录策略统一由 MODE/CLEAN_DIRS 决定，所有调用路径共用这一处判断：
#   dry-run        → 永远只报告，绝不删除（即使传了 --force-clean-dirs）
#   非 dry-run + --force-clean-dirs → 删除
#   非 dry-run 且未传                     → 只报告残留
clean_dirs() {
  if [ "$MODE" = "dry-run" ]; then
    local found=0
    [ -e "$DST_MAIN" ] && { echo "   目录: $DST_MAIN"; found=1; }
    [ -e "$DST_ANY" ] && { echo "   目录: $DST_ANY"; found=1; }
    if [ "$found" = "1" ]; then
      echo "   （dry-run：未删除任何目录）"
    else
      echo "   node_modules 无探针残留"
    fi
    return
  fi

  if [ "$CLEAN_DIRS" = "1" ]; then
    rm -rf "$DST_MAIN" "$DST_ANY"
    echo "== 已删除 node_modules 探针目录（--force-clean-dirs）"
    return
  fi

  local found=0
  [ -e "$DST_MAIN" ] && { echo "   目录: $DST_MAIN"; found=1; }
  [ -e "$DST_ANY" ] && { echo "   目录: $DST_ANY"; found=1; }
  if [ "$found" = "1" ]; then
    echo "   如需删除，重跑并加 --force-clean-dirs"
  else
    echo "   node_modules 无探针残留"
  fi
}

echo "== profile: $PROFILE"
echo "== mode: $MODE"

if [ "$MODE" = "from-backup" ]; then
  if [ -z "$BACKUP_FILE" ] || [ ! -f "$BACKUP_FILE" ]; then
    echo "ERROR: 备份文件不存在: ${BACKUP_FILE:-<空>}" >&2
    exit 1
  fi
  cp "$BACKUP_FILE" "$PATCH"
  echo "== 已从备份恢复 patch: $BACKUP_FILE"
  clean_dirs
  exit 0
fi

if [ ! -f "$PATCH" ]; then
  echo "ERROR: $PATCH 不存在" >&2
  exit 1
fi

# ── 1. 定位段首：完整行匹配 ──────────────────────────────────────────────
STARTS="$(grep -nxF "$HEADER" "$PATCH" | cut -d: -f1 || true)"
COUNT="$(printf '%s' "${STARTS:-}" | grep -c . || true)"

if [ -z "${STARTS:-}" ]; then
  echo "== patch 中未找到探针段（可能已卸载）"
  clean_dirs
  exit 0
fi

if [ "$COUNT" -ne 1 ]; then
  echo "ERROR: 找到 $COUNT 处探针段首，拒绝自动删除。行号：" >&2
  echo "$STARTS" >&2
  exit 1
fi

L="$STARTS"
line_at() { sed -n "${1}p" "$PATCH"; }

# ── 2. 段首结构校验 ──────────────────────────────────────────────────────
FAIL=0
check() {
  local n="$1" expect="$2" actual
  actual="$(line_at "$n")"
  if [ "$actual" != "$expect" ]; then
    echo "ERROR: 第 ${n} 行不符预期" >&2
    echo "  期望: [$expect]" >&2
    echo "  实际: [$actual]" >&2
    FAIL=1
  fi
}
check $((L + 1)) "- insert:"
check $((L + 2)) "    - id: cosplay-manager-probe"
check $((L + 3)) "      name: dsh-cosplay-manager-probe"

# L+4：只允许 合法 probe-any 条目 / config 子块 / 空行 / 下一条顶层结构
L4="$(line_at $((L + 4)))"
if [ "$L4" = "    - id: probe-any-schema" ]; then
  check $((L + 5)) "      name: probe-any-schema"
elif [[ "$L4" =~ ^\ {4}-\  ]]; then
  echo "ERROR: 第 $((L + 4)) 行是未知条目，拒绝当作“未装 probe-any”处理：" >&2
  echo "  [$L4]" >&2
  FAIL=1
fi

if [ "$FAIL" -ne 0 ]; then
  echo "" >&2
  echo "上下文（第 $((L - 2)) – $((L + 10)) 行）：" >&2
  sed -n "$((L - 2)),$((L + 10))p" "$PATCH" >&2
  echo "" >&2
  echo "已中止，未修改任何文件。确认无误后可用 --from-backup 恢复。" >&2
  exit 1
fi

# ── 3. 结束边界：只接受合法的下一条 patch 顶层结构 ───────────────────────
BOUNDARY="$(awk -v s="$L" '
  NR > s + 1 && $0 != "" && $0 !~ /^[[:space:]]/ { print NR; exit }
' "$PATCH")"

if [ -n "${BOUNDARY:-}" ]; then
  BLINE="$(line_at "$BOUNDARY")"
  if [[ ! "$BLINE" =~ ^-\  ]] && [[ ! "$BLINE" =~ ^#\  ]]; then
    echo "ERROR: 第 ${BOUNDARY} 行看起来是段落内部内容，不是合法的下一条顶层结构：" >&2
    echo "  [$BLINE]" >&2
    echo "已中止，未修改任何文件。" >&2
    exit 1
  fi
  END=$((BOUNDARY - 1))
else
  END="$(awk 'END { print NR }' "$PATCH")"
fi

while [ "$END" -gt "$L" ] && [ -z "$(line_at "$END")" ]; do END=$((END - 1)); done

echo "== 将删除第 ${L} – ${END} 行，共 $((END - L + 1)) 行："
sed -n "${L},${END}p" "$PATCH"

if [ "$MODE" = "dry-run" ]; then
  echo ""
  echo "== dry-run：未修改任何文件。"
  clean_dirs
  exit 0
fi

# ── 4. 删除 ──────────────────────────────────────────────────────────────
awk -v s="$L" -v e="$END" 'NR < s || NR > e' "$PATCH" > "$PATCH.tmp"
mv "$PATCH.tmp" "$PATCH"

echo ""
clean_dirs

echo "== 残留检查"
LEFT="$(grep -c 'cosplay-manager-probe\|probe-any-schema\|阶段 2 验证探针' "$PATCH" 2>/dev/null || true)"
echo "   patch 中探针相关行数: ${LEFT:-0}（应为 0）"
echo "== 卸载完成。重新启动 DSH 后即恢复未安装状态。"
