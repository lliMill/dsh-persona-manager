#!/usr/bin/env bash
# 卸载器离线测试（合成 patch，不碰真实 profile）
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
FIX="$HERE/test-fixture"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/cmp-uninstall.XXXXXX")"
PASS=0
FAIL=0

cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

run_case() {
  local name="$1"; shift
  echo ""; echo "── $name"
  if "$@"; then PASS=$((PASS + 1)); echo "   PASS"; else FAIL=$((FAIL + 1)); echo "   FAIL"; fi
}

md5_of() { md5sum "$1" | cut -d' ' -f1; }

case_dir() {
  local name="$1" fixture="${2:-}"
  local d="$WORK/$name"
  mkdir -p "$d"
  [ -n "$fixture" ] && cp "$FIX/$fixture" "$d/cordis.patch.yml"
  echo "$d"
}

# 1. 正常卸载 → 与基线一致
case_normal() {
  local d; d="$(case_dir normal installed.yml)"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --baseline "$FIX/baseline.yml" >/dev/null 2>&1 || return 1
  diff -q "$FIX/baseline.yml" "$d/cordis.patch.yml" >/dev/null
}

# 2. --dry-run 绝对只读（即使带 --baseline），且退出码为 0
case_dryrun_readonly() {
  local d; d="$(case_dir dryrun installed.yml)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --dry-run --baseline "$FIX/baseline.yml" >/dev/null 2>&1
  local code=$?
  [ "$code" -eq 0 ] || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 3. 参数顺序无关：--baseline 在前也仍然只读
case_dryrun_readonly_reordered() {
  local d; d="$(case_dir reorder installed.yml)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --baseline "$FIX/baseline.yml" --dry-run >/dev/null 2>&1
  local code=$?
  [ "$code" -eq 0 ] || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 4. insert 段含其他插件 → 中止且文件不变
case_foreign_entry() {
  local d; d="$(case_dir foreign)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: base
  name: base
# ── dsh-cosplay-manager 注册段 ──
- insert:
    - id: cosplay-manager
      name: dsh-cosplay-manager
    - id: some-other-plugin
      name: some-other-plugin
YAML
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 5. 顶层行结构错误 → 中止且文件不变（重点：不能在删完 insert 之后才报错）
case_bad_top_after_insert() {
  local d; d="$(case_dir badtop)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: base
  name: base
# ── dsh-cosplay-manager 注册段 ──
- insert:
    - id: cosplay-manager
      name: dsh-cosplay-manager
- id: cosplay-manager
  name: WRONG-NAME
  config:
    enabled: true
YAML
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 6. 重复段 → 中止
case_duplicate_segments() {
  local d; d="$(case_dir dup)"
  cat > "$d/cordis.patch.yml" <<'YAML'
# ── dsh-cosplay-manager 注册段 ──
- insert:
    - id: cosplay-manager
      name: dsh-cosplay-manager
# ── dsh-cosplay-manager 注册段 ──
- insert:
    - id: cosplay-manager
      name: dsh-cosplay-manager
YAML
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 7. 未指定 --force-clean-dirs → 报告未删目录且退出码非零
case_dir_kept_nonzero() {
  local d; d="$(case_dir dirkept installed.yml)"
  mkdir -p "$d/node_modules/dsh-cosplay-manager"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1
  local code=$?
  [ "$code" != "0" ] || return 1
  [ -d "$d/node_modules/dsh-cosplay-manager" ] || return 1
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 || return 1
  [ ! -d "$d/node_modules/dsh-cosplay-manager" ] || return 1
}

# 8. 无末尾换行也能处理
case_no_trailing_newline() {
  local d; d="$(case_dir nonewline)"
  printf -- '- id: base\n  name: base\n# ── dsh-cosplay-manager 注册段 ──\n- insert:\n    - id: cosplay-manager\n      name: dsh-cosplay-manager' > "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 || return 1
  local left; left="$(grep -c "cosplay-manager" "$d/cordis.patch.yml" || true)"
  [ "${left:-0}" = "0" ]
}

# 9. 缺失基线文件 → 在任何写操作之前报错，patch 字节不变
case_missing_baseline() {
  local d; d="$(case_dir nobase installed.yml)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --baseline "$WORK/does-not-exist.yml" >/dev/null 2>&1
  local code=$?
  [ "$code" -ne 0 ] || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 10. 无段可删 → 正常退出，文件不变
case_nothing_to_remove() {
  local d; d="$(case_dir nothing baseline.yml)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 11. 保留原文件权限（0600 不应变成 0644）
case_permission_preserved() {
  local d; d="$(case_dir perms installed.yml)"
  chmod 600 "$d/cordis.patch.yml" 2>/dev/null || return 0   # 平台不支持则跳过
  local before; before="$(stat -c %a "$d/cordis.patch.yml" 2>/dev/null || echo '')"
  [ -n "$before" ] || return 0
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 || return 1
  local after; after="$(stat -c %a "$d/cordis.patch.yml" 2>/dev/null || echo '')"
  [ "$before" = "$after" ]
}

# 12. 保留末行无换行：删除中间段后，文件最后一行仍无换行
case_keep_final_newline_state() {
  local d; d="$(case_dir nonewline-keep)"
  # 末行无换行，删除段在中间
  printf -- '- id: a\n  name: a\n# ── dsh-cosplay-manager 注册段 ──\n- insert:\n    - id: cosplay-manager\n      name: dsh-cosplay-manager\n- id: z\n  name: z' > "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 || return 1
  # 删除后末行应是 "  name: z" 且无换行
  local last
  last="$(tail -c 1 "$d/cordis.patch.yml" | od -An -c | tr -d ' \n')"
  [ "$last" != "\\n" ]
}

# 13. 基线不一致 → 前置门槛拦截：patch 不变、模块目录也不删
case_baseline_mismatch_blocks_all() {
  local d; d="$(case_dir mismatch installed.yml)"
  mkdir -p "$d/node_modules/dsh-cosplay-manager"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --baseline "$FIX/baseline-wrong.yml" --force-clean-dirs >/dev/null 2>&1
  local code=$?
  [ "$code" -ne 0 ] || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ -d "$d/node_modules/dsh-cosplay-manager" ]
}

# 14. 无段可删 + 末行无换行 → 必须逐字节不变（不能截掉最后一个字符）
case_no_sections_no_newline() {
  local d; d="$(case_dir noop-nonewline)"
  printf -- '- id: a\n  name: a' > "$d/cordis.patch.yml"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 15. 空行后面还藏着其他 insert 项 → 中止
case_blank_line_bypass() {
  local d; d="$(case_dir blankbypass)"
  cat > "$d/cordis.patch.yml" <<'YAML'
# ── dsh-cosplay-manager 注册段 ──
- insert:
    - id: cosplay-manager
      name: dsh-cosplay-manager

    - {id: another-plugin, name: another-plugin}
YAML
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 16. config 块含角色数组（缩进的 - id:）→ 正常卸载，不能被误判为额外 id
case_role_array_in_config() {
  local d; d="$(case_dir rolearray)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: base
  name: base
- id: cosplay-manager
  name: dsh-cosplay-manager
  config:
    enabled: true
    roles:
      - id: whale
        name: 鲸鲸
YAML
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 || return 1
  local left; left="$(grep -c "cosplay-manager" "$d/cordis.patch.yml" || true)"
  [ "${left:-0}" = "0" ]
}

# 17. 注释后还挂着其他插件条目 → 拒绝（注释不是合法边界）
case_comment_boundary() {
  local d; d="$(case_dir commentbound)"
  cat > "$d/cordis.patch.yml" <<'YAML'
# ── dsh-cosplay-manager 注册段 ──
- insert:
    - id: cosplay-manager
      name: dsh-cosplay-manager
# 其他插件
    - id: other
      name: other-plugin
YAML
  mkdir -p "$d/node_modules/dsh-cosplay-manager"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ -d "$d/node_modules/dsh-cosplay-manager" ]
}

# 18. 顶层 name 行顶格（缺缩进）→ 拒绝
case_top_name_indent() {
  local d; d="$(case_dir topindent)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: cosplay-manager
name: dsh-cosplay-manager
  config:
    enabled: true
YAML
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 19. 顶层块里夹注释（顶格）→ 拒绝，patch 与模块目录均不变
case_top_comment_boundary() {
  local d; d="$(case_dir topcomment)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: cosplay-manager
  name: dsh-cosplay-manager
# 配置说明
  config:
    enabled: true
YAML
  mkdir -p "$d/node_modules/dsh-cosplay-manager"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ -d "$d/node_modules/dsh-cosplay-manager" ]
}

# 20. 带引号的 id（`- id: 'cosplay-manager'`）→ 无法识别，必须在替换/删目录前拒绝
case_quoted_id_residue() {
  local d; d="$(case_dir quotedid)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: 'cosplay-manager'
  name: dsh-cosplay-manager
  config:
    enabled: true
YAML
  mkdir -p "$d/node_modules/dsh-cosplay-manager"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ -d "$d/node_modules/dsh-cosplay-manager" ]
}

mkdir -p "$WORK"
run_case "正常卸载 → 与基线逐字节一致" case_normal
run_case "dry-run + baseline 只读" case_dryrun_readonly
run_case "dry-run 参数顺序无关，仍只读" case_dryrun_readonly_reordered
run_case "insert 段含其他插件 → 中止且文件不变" case_foreign_entry
run_case "顶层行结构错误 → 中止且文件不变" case_bad_top_after_insert
run_case "重复段 → 中止" case_duplicate_segments
run_case "未指定 --force-clean-dirs → 报告未删且非零" case_dir_kept_nonzero
run_case "无末尾换行也能处理" case_no_trailing_newline
run_case "缺基线文件 → 写前报错且文件不变" case_missing_baseline
run_case "无段可删 → 文件不变" case_nothing_to_remove
run_case "保留原文件权限" case_permission_preserved
run_case "保留末行无换行状态" case_keep_final_newline_state
run_case "基线不一致 → 不替换也不删目录" case_baseline_mismatch_blocks_all
run_case "无段 + 无末尾换行 → 逐字节不变" case_no_sections_no_newline
run_case "空行后藏其他 insert 项 → 中止" case_blank_line_bypass
run_case "config 含角色数组 → 正常卸载" case_role_array_in_config
run_case "注释后挂其他插件条目 → 拒绝" case_comment_boundary
run_case "顶层 name 顶格（缺缩进）→ 拒绝" case_top_name_indent
run_case "顶层块内夹顶格注释 → 拒绝" case_top_comment_boundary
run_case "带引号 id（未识别形态）→ 拒绝且目录不删" case_quoted_id_residue

echo ""
echo "======================================"
echo "PASS=$PASS  FAIL=$FAIL"
[ "$FAIL" -eq 0 ] && { echo "ALL PASS"; exit 0; }
echo "SOME FAILED"; exit 1
