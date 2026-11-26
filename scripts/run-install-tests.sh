#!/usr/bin/env bash
# 装卸联合测试（合成 profile，不碰真实 profile）
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/cmp-install.XXXXXX")"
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

# 建一个只有基础条目的合成 profile
new_profile() {
  local name="$1"
  local d="$WORK/$name"
  mkdir -p "$d"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: base
  name: base
  config:
    keep: me
YAML
  echo "$d"
}

# 1. 安装后 patch 末尾必须是契约规定的 4 行
case_install_shape() {
  local d; d="$(new_profile shape)"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  local tail4
  tail4="$(tail -n 4 "$d/cordis.patch.yml")"
  local expect
  expect="$(printf '%s\n' "# ── dsh-cosplay-manager 注册段 ──" "- insert:" "    - id: cosplay-manager" "      name: dsh-cosplay-manager")"
  [ "$tail4" = "$expect" ] || return 1
  [ -d "$d/node_modules/dsh-cosplay-manager/src" ]
}

# 2. 安装 → 卸载 → 逐字节回到原文件
case_install_uninstall_roundtrip() {
  local d; d="$(new_profile roundtrip)"
  cp "$d/cordis.patch.yml" "$d/orig.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 || return 1
  diff -q "$d/orig.yml" "$d/cordis.patch.yml" >/dev/null
}

# 3. 末尾无换行 → 安装拒绝，文件不变
case_no_trailing_newline_rejected() {
  local d; d="$(new_profile nonewline)"
  printf -- '- id: base\n  name: base' > "$d/cordis.patch.yml"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-cosplay-manager" ]
}

# 4. 目标目录已存在 → 拒绝且不改 patch
case_existing_target_rejected() {
  local d; d="$(new_profile existtarget)"
  mkdir -p "$d/node_modules/dsh-cosplay-manager"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 5. 重复安装 → 拒绝
case_double_install_rejected() {
  local d; d="$(new_profile double)"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 6. dry-run 不建目录、不备份、不改文件
case_dryrun_no_side_effects() {
  local d; d="$(new_profile dryrun)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" --dry-run >/dev/null 2>&1 || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-cosplay-manager" ] || return 1
  local backups; backups="$(ls "$d"/cordis.patch.yml.install.* 2>/dev/null | wc -l)"
  [ "$backups" = "0" ]
}

# 7. 安装后用户追加自己的条目 → 不带 baseline 卸载正常
case_user_appends_then_uninstall() {
  local d; d="$(new_profile append)"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  printf -- '- id: user-added\n  name: user-plugin\n' >> "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 || return 1
  grep -q 'id: user-added' "$d/cordis.patch.yml" || return 1
  local left; left="$(grep -c 'cosplay-manager' "$d/cordis.patch.yml" || true)"
  [ "${left:-0}" = "0" ]
}

# 8. 安装后用户追加条目 + baseline → 卸载按契约拒绝（完整文件门槛）
case_baseline_blocks_after_append() {
  local d; d="$(new_profile appendbase)"
  cp "$d/cordis.patch.yml" "$d/baseline.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  printf -- '- id: user-added\n  name: user-plugin\n' >> "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --baseline "$d/baseline.yml" --force-clean-dirs >/dev/null 2>&1
  local code=$?
  [ "$code" -ne 0 ] || return 1
  # 门槛拦截后：补丁未被替换，模块目录仍在
  grep -q 'cosplay-manager' "$d/cordis.patch.yml" || return 1
  [ -d "$d/node_modules/dsh-cosplay-manager" ]
}

# 9. 缺源文件 → 拒绝
case_missing_source_rejected() {
  local d; d="$(new_profile missingsrc)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  # 用一个不含 package.json 的假源目录
  local fake; fake="$WORK/fakesrc"
  mkdir -p "$fake/scripts"
  cp "$HERE/install.sh" "$fake/scripts/install.sh"
  DSH_PROFILE_DIR="$d" bash "$fake/scripts/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ]
}

# 10. 复制后失败 → 回滚：模块目录被删、patch 不变
case_rollback_after_copy() {
  local d; d="$(new_profile rollbackcopy)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  INSTALL_TEST_FAIL_AFTER_COPY=1 DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-cosplay-manager" ]
}

# 11. 追加后失败（替换前）→ 回滚：patch 不变、模块目录被删
case_rollback_after_append() {
  local d; d="$(new_profile rollbackappend)"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  INSTALL_TEST_FAIL_AFTER_APPEND=1 DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-cosplay-manager" ] || return 1
  # 不应留下临时文件
  local tmps; tmps="$(ls "$d"/.patch-install.* 2>/dev/null | wc -l)"
  [ "$tmps" = "0" ]
}

# 12. 回滚后 patch 仍可再次正常安装（环境干净）
case_retry_after_rollback() {
  local d; d="$(new_profile retry)"
  INSTALL_TEST_FAIL_AFTER_COPY=1 DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall.sh" --force-clean-dirs >/dev/null 2>&1 || return 1
  tail -n 1 "$d/cordis.patch.yml" | grep -q 'keep: me'
}

# 13. 基线不匹配 → 在任何写操作前拒绝，无副作用
case_baseline_precheck() {
  local d; d="$(new_profile basepre)"
  cp "$d/cordis.patch.yml" "$d/wrong.yml"
  echo "extra: 1" >> "$d/wrong.yml"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" --baseline "$d/wrong.yml" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-cosplay-manager" ] || return 1
  local backups; backups="$(ls "$d"/cordis.patch.yml.install.* 2>/dev/null | wc -l)"
  [ "$backups" = "0" ]
}

# 14. 备份同名冲突不覆盖：先预创建与本次同名的备份，检查其内容未被改写
case_backup_no_overwrite() {
  local d; d="$(new_profile backups)"
  # 预创建当前秒可能用到的备份名，写入哨兵内容
  local stamp; stamp="$(date +%Y%m%d-%H%M%S)"
  echo "SENTINEL" > "$d/cordis.patch.yml.install.$stamp"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  # 哨兵文件必须原样保留（说明安装器换了名字，没有覆盖）
  [ "$(cat "$d/cordis.patch.yml.install.$stamp")" = "SENTINEL" ] || return 1
  # 且确实产生了另一份备份
  local count; count="$(ls "$d"/cordis.patch.yml.install.* 2>/dev/null | wc -l)"
  [ "$count" -ge 2 ]
}

# 14b. 空 patch → 拒绝
case_empty_patch_rejected() {
  local d; d="$(new_profile emptypatch)"
  : > "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ -f "$d/cordis.patch.yml" ] && [ ! -s "$d/cordis.patch.yml" ] || return 1
  [ ! -d "$d/node_modules/dsh-cosplay-manager" ]
}

# 15. 源缺传递依赖文件 → 拒绝，且不改 patch、不建目录
case_source_integrity() {
  local d; d="$(new_profile srcint)"
  local fake; fake="$WORK/fakesrc2"
  mkdir -p "$fake/scripts" "$fake/src"
  cp "$HERE/install.sh" "$fake/scripts/install.sh"
  cp "$ROOT/package.json" "$fake/package.json"
  cp "$ROOT/src/index.js" "$fake/src/index.js"   # 只放入口，缺 runtime/tools 等
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$fake/scripts/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-cosplay-manager" ]
}

# 14c. 固定时间戳的备份冲突：必须生成带序号的另一份，哨兵内容不变
case_backup_conflict_fixed_stamp() {
  local d; d="$(new_profile fixedstamp)"
  echo "SENTINEL" > "$d/cordis.patch.yml.install.FIXED"
  INSTALL_TEST_STAMP=FIXED DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 || return 1
  [ "$(cat "$d/cordis.patch.yml.install.FIXED")" = "SENTINEL" ] || return 1
  [ -f "$d/cordis.patch.yml.install.FIXED-1" ]
}

# 18. 带引号的已有注册 → 安装器保守拒绝
case_quoted_id_blocks_install() {
  local d; d="$(new_profile quotedid)"
  cat > "$d/cordis.patch.yml" <<'YAML'
- id: 'cosplay-manager'
  name: dsh-cosplay-manager
YAML
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/install.sh" >/dev/null 2>&1 && return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
  [ ! -d "$d/node_modules/dsh-cosplay-manager" ]
}

mkdir -p "$WORK"
run_case "安装后 patch 末尾 4 行符合契约" case_install_shape
run_case "安装 → 卸载 → 逐字节还原" case_install_uninstall_roundtrip
run_case "末尾无换行 → 安装拒绝且文件不变" case_no_trailing_newline_rejected
run_case "目标目录已存在 → 拒绝" case_existing_target_rejected
run_case "重复安装 → 拒绝" case_double_install_rejected
run_case "dry-run 无副作用" case_dryrun_no_side_effects
run_case "用户追加条目后不带 baseline 可正常卸载" case_user_appends_then_uninstall
run_case "用户追加后带 baseline → 按契约拒绝卸载" case_baseline_blocks_after_append
run_case "缺源文件 → 拒绝" case_missing_source_rejected
run_case "复制后失败 → 回滚：目录删除 + patch 不变" case_rollback_after_copy
run_case "追加后失败 → 回滚：patch 不变 + 无临时残留" case_rollback_after_append
run_case "回滚后可再次正常安装并卸载" case_retry_after_rollback
run_case "基线不匹配 → 写前拒绝，无副作用" case_baseline_precheck
run_case "备份同名冲突不覆盖（哨兵预创建）" case_backup_no_overwrite
run_case "空 patch → 拒绝安装" case_empty_patch_rejected
run_case "固定时间戳的备份冲突 → 不覆盖哨兵" case_backup_conflict_fixed_stamp
run_case "带引号的已有注册 → 保守拒绝安装" case_quoted_id_blocks_install
run_case "缺传递依赖源码 → 拒绝安装" case_source_integrity

echo ""
echo "======================================"
echo "PASS=$PASS  FAIL=$FAIL"
[ "$FAIL" -eq 0 ] && { echo "ALL PASS"; exit 0; }
echo "SOME FAILED"; exit 1
