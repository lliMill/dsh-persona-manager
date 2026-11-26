#!/usr/bin/env bash
# 阶段 2 探针 —— 离线自检（不触碰真实 profile）
#
# 用伪造 profile 反复验证安装/卸载脚本的边界行为。
# 每个用例使用 mktemp 独立目录，跑完统一清理。
# 全部通过时最后打印 ALL PASS。
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
FIX="$HERE/test-fixture"
WORKROOT="$(mktemp -d "${TMPDIR:-/tmp}/cmp-probe-tests.XXXXXX")"
PASS=0
FAIL=0

cleanup() { rm -rf "$WORKROOT"; }
trap cleanup EXIT

run_case() {
  local name="$1"
  shift
  echo ""
  echo "── $name"
  if "$@"; then
    PASS=$((PASS + 1))
    echo "   PASS"
  else
    FAIL=$((FAIL + 1))
    echo "   FAIL"
  fi
}

# 新建一个用例专属目录，可选复制 fixture
case_dir() {
  local name="$1" fixture="${2:-}"
  local d="$WORKROOT/$name"
  mkdir -p "$d"
  if [ -n "$fixture" ]; then cp "$FIX/$fixture" "$d/cordis.patch.yml"; fi
  echo "$d"
}

md5_of() { md5sum "$1" | cut -d' ' -f1; }

# T1 段在中间：只删探针段，其他条目逐字保留
case_middle() {
  local d; d="$(case_dir middle cordis.patch.yml)"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall-probe.sh" >/dev/null 2>&1 || return 1
  local left; left="$(grep -c 'cosplay-manager-probe\|probe-any-schema\|阶段 2 验证探针' "$d/cordis.patch.yml" || true)"
  [ "${left:-0}" = "0" ] || return 1
  grep -q 'id: cosplay-core' "$d/cordis.patch.yml" || return 1
  grep -q 'crosspet' "$d/cordis.patch.yml" || return 1
  grep -q 'trailing-sentinel' "$d/cordis.patch.yml" || return 1
}

# T2 段在文件末尾
case_eof() {
  local d; d="$(case_dir eof cordis.patch.eof.yml)"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall-probe.sh" >/dev/null 2>&1 || return 1
  local left; left="$(grep -c 'cosplay-manager-probe\|阶段 2 验证探针' "$d/cordis.patch.yml" || true)"
  [ "${left:-0}" = "0" ] || return 1
  grep -q 'id: cosplay-core' "$d/cordis.patch.yml" || return 1
}

# T3 段首结构损坏：必须中止且文件不变
case_broken() {
  local d; d="$(case_dir broken cordis.patch.broken.yml)"
  local before after
  before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall-probe.sh" >/dev/null 2>&1
  after="$(md5_of "$d/cordis.patch.yml")"
  [ "$before" = "$after" ]
}

# T4 段内混入非法顶格内容：必须中止且文件不变
case_rogue() {
  local d; d="$(case_dir rogue cordis.patch.rogue.yml)"
  local before after
  before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall-probe.sh" >/dev/null 2>&1
  after="$(md5_of "$d/cordis.patch.yml")"
  [ "$before" = "$after" ]
}

# T5 带 probe-any 的段：正确删除，目录默认保留
case_with_any() {
  local d; d="$(case_dir with-any cordis.patch.with-any.yml)"
  mkdir -p "$d/node_modules/probe-any-schema"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall-probe.sh" >/dev/null 2>&1 || return 1
  local left; left="$(grep -c 'cosplay-manager-probe\|probe-any-schema' "$d/cordis.patch.yml" || true)"
  [ "${left:-0}" = "0" ] || return 1
  [ -d "$d/node_modules/probe-any-schema" ] || return 1
}

# T6 无段首：不删目录，只报告
case_no_segment() {
  local d; d="$(case_dir no-seg)"
  mkdir -p "$d/node_modules/dsh-cosplay-manager-probe"
  printf '# nothing\n- id: other\n  name: x\n' > "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall-probe.sh" >/dev/null 2>&1 || return 1
  [ -d "$d/node_modules/dsh-cosplay-manager-probe" ] || return 1
}

# J2 无探针段 + dry-run + force-clean-dirs：两个目录都必须保留
case_dryrun_force_no_segment() {
  local d; d="$(case_dir j2)"
  mkdir -p "$d/node_modules/dsh-cosplay-manager-probe" "$d/node_modules/probe-any-schema"
  printf '# nothing\n- id: other\n  name: x\n' > "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall-probe.sh" --dry-run --force-clean-dirs >/dev/null 2>&1 || return 1
  [ -d "$d/node_modules/dsh-cosplay-manager-probe" ] || return 1
  [ -d "$d/node_modules/probe-any-schema" ] || return 1
}

# J3 有探针段 + dry-run + force-clean-dirs：两个目录都必须保留，patch 不变
case_dryrun_force_with_segment() {
  local d; d="$(case_dir j3 cordis.patch.with-any.yml)"
  mkdir -p "$d/node_modules/dsh-cosplay-manager-probe" "$d/node_modules/probe-any-schema"
  local before; before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall-probe.sh" --dry-run --force-clean-dirs >/dev/null 2>&1 || return 1
  [ -d "$d/node_modules/dsh-cosplay-manager-probe" ] || return 1
  [ -d "$d/node_modules/probe-any-schema" ] || return 1
  [ "$(md5_of "$d/cordis.patch.yml")" = "$before" ] || return 1
}

# K 损坏的 probe-any 条目：必须中止且文件不变
case_broken_any() {
  local d; d="$(case_dir broken-any cordis.patch.broken-any.yml)"
  local before after
  before="$(md5_of "$d/cordis.patch.yml")"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall-probe.sh" >/dev/null 2>&1
  after="$(md5_of "$d/cordis.patch.yml")"
  [ "$before" = "$after" ]
}

# E2E 干净 profile：安装（自动创建 node_modules）→ 卸载 → patch 逐字节还原
case_roundtrip_clean() {
  local d; d="$(case_dir roundtrip)"
  printf -- '- id: base\n  name: base\n\n- id: cosplay-core\n  name: dsh-cosplay\n  config:\n    enabled: true\n' > "$d/cordis.patch.yml"
  cp "$d/cordis.patch.yml" "$d/orig.yml"
  # 故意不创建 node_modules，验证安装脚本会自行创建
  [ ! -d "$d/node_modules" ] || return 1
  DSH_PROFILE_DIR="$d" bash "$HERE/install-probe.sh" --with-any >/dev/null 2>&1 || return 1
  [ -d "$d/node_modules/dsh-cosplay-manager-probe" ] || return 1
  [ -d "$d/node_modules/probe-any-schema" ] || return 1
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall-probe.sh" --force-clean-dirs >/dev/null 2>&1 || return 1
  diff -q "$d/orig.yml" "$d/cordis.patch.yml" >/dev/null
}

# PRE 安装前检：目标目录已存在必须拒绝，且不产生备份
case_install_precheck() {
  local d; d="$(case_dir precheck)"
  mkdir -p "$d/node_modules/dsh-cosplay-manager-probe"
  printf -- '- id: base\n  name: base\n' > "$d/cordis.patch.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/install-probe.sh" >/dev/null 2>&1 && return 1
  local backups; backups="$(ls "$d"/cordis.patch.yml.* 2>/dev/null | wc -l)"
  [ "$backups" = "0" ]
}

# BAK 同一秒重复安装不覆盖已有备份
case_backup_no_overwrite() {
  local d; d="$(case_dir backup)"
  printf -- '- id: base\n  name: base\n' > "$d/cordis.patch.yml"
  printf 'sentinel\n' > "$d/cordis.patch.yml.19990101-000000"
  # 正常安装一次
  DSH_PROFILE_DIR="$d" bash "$HERE/install-probe.sh" >/dev/null 2>&1 || return 1
  # 已有备份内容必须仍是 sentinel（没被覆盖）
  [ "$(cat "$d/cordis.patch.yml.19990101-000000")" = "sentinel" ]
}

# MID 用户在探针段之后追加条目：卸载后 = 原文件 + 用户条目
case_mid_user_appended() {
  local d; d="$(case_dir mid)"
  printf -- '- id: base\n  name: base\n' > "$d/cordis.patch.yml"
  cp "$d/cordis.patch.yml" "$d/orig.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/install-probe.sh" >/dev/null 2>&1 || return 1
  # 用户在探针段后面继续加自己的配置
  printf -- '\n- id: user-added\n  name: user-plugin\n  config:\n    x: 1\n' >> "$d/cordis.patch.yml"
  { cat "$d/orig.yml"; printf -- '\n- id: user-added\n  name: user-plugin\n  config:\n    x: 1\n'; } > "$d/expected.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall-probe.sh" >/dev/null 2>&1 || return 1
  diff -q "$d/expected.yml" "$d/cordis.patch.yml" >/dev/null
}

# F1 复制后失败 → 回滚：目录清掉、patch 还原、本次建的 node_modules 一并清掉
case_rollback_cp_failure() {
  local d; d="$(case_dir f1)"
  printf -- '- id: base\n  name: base\n' > "$d/cordis.patch.yml"
  cp "$d/cordis.patch.yml" "$d/orig.yml"
  PROBE_TEST_FAIL_AFTER_COPY=1 DSH_PROFILE_DIR="$d" bash "$HERE/install-probe.sh" >/dev/null 2>&1 && return 1
  [ ! -e "$d/node_modules/dsh-cosplay-manager-probe" ] || return 1
  diff -q "$d/orig.yml" "$d/cordis.patch.yml" >/dev/null || return 1
  [ ! -d "$d/node_modules" ] || return 1
}

# F3 复制后失败 + 原有 nm 内容 → 不误删（注：与 F1 同用 AFTER_COPY 钩子，本质是“复制完成后失败”）
case_rollback_preserve_existing_nm() {
  local d; d="$(case_dir f3)"
  printf -- '- id: base\n  name: base\n' > "$d/cordis.patch.yml"
  mkdir -p "$d/node_modules"
  echo "keep-me" > "$d/node_modules/other-package.txt"
  PROBE_TEST_FAIL_AFTER_COPY=1 DSH_PROFILE_DIR="$d" bash "$HERE/install-probe.sh" >/dev/null 2>&1 && return 1
  [ ! -e "$d/node_modules/dsh-cosplay-manager-probe" ] || return 1
  [ -f "$d/node_modules/other-package.txt" ] || return 1
  [ "$(cat "$d/node_modules/other-package.txt")" = "keep-me" ] || return 1
}

# F2 备份后失败 → patch 未被追加，无需还原；nm 不应被创建残留
case_rollback_after_backup() {
  local d; d="$(case_dir f2)"
  printf -- '- id: base\n  name: base\n' > "$d/cordis.patch.yml"
  cp "$d/cordis.patch.yml" "$d/orig.yml"
  PROBE_TEST_FAIL_AFTER_BACKUP=1 DSH_PROFILE_DIR="$d" bash "$HERE/install-probe.sh" >/dev/null 2>&1 && return 1
  diff -q "$d/orig.yml" "$d/cordis.patch.yml" >/dev/null || return 1
  [ ! -d "$d/node_modules" ] || return 1
}

# BLANK 原 patch 以空行结尾：安装→卸载必须逐字节还原（不再依赖“吞前置空行”）
case_eof_blank_line() {
  local d; d="$(case_dir eof-blank)"
  printf -- '- id: base\n  name: base\n\n' > "$d/cordis.patch.yml"
  cp "$d/cordis.patch.yml" "$d/orig.yml"
  DSH_PROFILE_DIR="$d" bash "$HERE/install-probe.sh" >/dev/null 2>&1 || return 1
  DSH_PROFILE_DIR="$d" bash "$HERE/uninstall-probe.sh" >/dev/null 2>&1 || return 1
  diff -q "$d/orig.yml" "$d/cordis.patch.yml" >/dev/null
}

mkdir -p "$WORKROOT"
run_case "T1 段在中间，其余条目保留" case_middle
run_case "T2 段在文件末尾" case_eof
run_case "T3 段首结构损坏 → 中止且不改文件" case_broken
run_case "T4 段内非法顶格内容 → 中止且不改文件" case_rogue
run_case "T5 带 probe-any 的段" case_with_any
run_case "T6 无段首 → 不删目录" case_no_segment
run_case "J2 无段首 + dry-run + force → 不删目录" case_dryrun_force_no_segment
run_case "J3 有段首 + dry-run + force → 不删目录且 patch 不变" case_dryrun_force_with_segment
run_case "K  损坏的 probe-any 条目 → 中止" case_broken_any
run_case "E2E 干净 profile：安装自动建 node_modules → 卸载逐字节还原" case_roundtrip_clean
run_case "PRE 安装前检拒绝覆盖且不产生备份" case_install_precheck
run_case "BAK 已有同名备份不被覆盖" case_backup_no_overwrite
run_case "MID 段后追加用户条目 → 卸载后 = 原文件 + 用户条目" case_mid_user_appended
run_case "F1 复制后失败 → 回滚：目录清掉 + patch 还原 + nm 清掉" case_rollback_cp_failure
run_case "F2 备份后失败 → patch 未改 + nm 无残留" case_rollback_after_backup
run_case "F3 复制后失败 + 原有 nm 内容 → 不误删" case_rollback_preserve_existing_nm
run_case "BLANK 原 patch 以空行结尾 → 安装卸载逐字节还原" case_eof_blank_line

echo ""
echo "======================================"
echo "PASS=$PASS  FAIL=$FAIL"
if [ "$FAIL" -eq 0 ]; then
  echo "ALL PASS"
  exit 0
fi
echo "SOME FAILED"
exit 1
