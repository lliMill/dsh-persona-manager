#!/usr/bin/env bash
# 阶段 2 验证探针 —— 安装脚本（临时）
#
# 用法：
#   bash install-probe.sh                 # 只装主探针
#   bash install-probe.sh --with-any      # 额外装 z.any() 兼容性探针
#
# 安全约定：
#   - 源检查与目标检查都在**备份与任何写操作之前**完成，失败即退出。
#   - 不覆盖已存在的目标目录（两个都检查）。
#   - node_modules 不存在时由本脚本创建，并记录是否由本次创建；
#     回滚/失败时只删除“本次创建且已经为空”的 node_modules。
#   - 备份文件名冲突时自动加序号，不覆盖已有备份。
#   - 真的开始写之后若中途失败，trap 会回滚：删除已复制的目录、用备份还原 patch。
#   - 不改 DSH 本体、dsh-cosplay、profile 的 package.json。
#   - 不重启：安完需手动重启才生效。
set -euo pipefail

PROFILE="${DSH_PROFILE_DIR:-$HOME/.dsh/profiles/desktop}"
PATCH="$PROFILE/cordis.patch.yml"
WITH_ANY=0

SRC_MAIN="E:/AI/DSH工作区/dsh-cosplay-manager/probe"
SRC_ANY="E:/AI/DSH工作区/dsh-cosplay-manager/probe-any"
DST_MAIN="$PROFILE/node_modules/dsh-cosplay-manager-probe"
DST_ANY="$PROFILE/node_modules/probe-any-schema"

for arg in "$@"; do
  case "$arg" in
    --with-any) WITH_ANY=1 ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done

echo "== profile: $PROFILE"
echo "== with-any: $WITH_ANY"

# ── 1. 源检查（必须在任何写操作之前） ─────────────────────────────────────
SOURCES=("$SRC_MAIN")
if [ "$WITH_ANY" = "1" ]; then SOURCES+=("$SRC_ANY"); fi

for src in "${SOURCES[@]}"; do
  if [ ! -d "$src" ] || [ ! -f "$src/package.json" ] || [ ! -f "$src/src/index.js" ]; then
    echo "ERROR: 源目录不完整或不可读: $src" >&2
    exit 1
  fi
done
echo "== 源检查通过"

# ── 2. 目标检查（两个都检查，已存在即中止，绝不覆盖） ────────────────────
if [ ! -f "$PATCH" ]; then
  echo "ERROR: $PATCH 不存在" >&2
  exit 1
fi

if grep -q "id: cosplay-manager-probe" "$PATCH" 2>/dev/null; then
  echo "ERROR: patch 里已存在探针段，请先运行 uninstall-probe.sh" >&2
  exit 1
fi

if [ -e "$DST_MAIN" ]; then
  echo "ERROR: 目标目录已存在，拒绝覆盖: $DST_MAIN" >&2
  echo "  若确认是上次异常退出留下的残留，手工清理后重试：" >&2
  echo "    rm -rf \"$DST_MAIN\" \"$DST_ANY\"" >&2
  exit 1
fi

if [ "$WITH_ANY" = "1" ] && [ -e "$DST_ANY" ]; then
  echo "ERROR: 目标目录已存在，拒绝覆盖: $DST_ANY" >&2
  echo "  若确认是上次异常退出留下的残留，手工清理后重试：" >&2
  echo "    rm -rf \"$DST_MAIN\" \"$DST_ANY\"" >&2
  exit 1
fi
echo "== 目标检查通过"

# ── 3. 中途失败回滚 ──────────────────────────────────────────────────────
COPIED_MAIN=0
COPIED_ANY=0
APPENDED=0
BACKED_UP=0
CREATED_NM=0
BACKUP=""

IN_CLEANUP=0
cleanup() {
  local code=$?
  [ "$IN_CLEANUP" = "1" ] && return
  IN_CLEANUP=1
  [ "$code" -eq 0 ] && return
  # trap 内部必须自己兜底：set -e 会让任何一步失败直接中止整个回滚。
  set +e
  local rb_ok=1

  echo "" >&2
  echo "== 安装中断（exit $code），开始回滚" >&2

  if [ "$COPIED_MAIN" = "1" ]; then
    if rm -rf "$DST_MAIN" 2>/dev/null && [ ! -e "$DST_MAIN" ]; then
      echo "   已删除 $DST_MAIN" >&2
    else
      echo "   !! 删除失败: $DST_MAIN" >&2
      rb_ok=0
    fi
  fi

  if [ "$COPIED_ANY" = "1" ]; then
    if rm -rf "$DST_ANY" 2>/dev/null && [ ! -e "$DST_ANY" ]; then
      echo "   已删除 $DST_ANY" >&2
    else
      echo "   !! 删除失败: $DST_ANY" >&2
      rb_ok=0
    fi
  fi

  if [ "$APPENDED" = "1" ] && [ "$BACKED_UP" = "1" ] && [ -n "$BACKUP" ] && [ -f "$BACKUP" ]; then
    if cp "$BACKUP" "$PATCH" 2>/dev/null; then
      echo "   已用备份还原 patch" >&2
    else
      echo "   !! 还原 patch 失败，请手工执行：cp \"$BACKUP\" \"$PATCH\"" >&2
      rb_ok=0
    fi
  fi

  if [ "$CREATED_NM" = "1" ] && [ -d "$PROFILE/node_modules" ]; then
    if [ -z "$(ls -A "$PROFILE/node_modules" 2>/dev/null)" ]; then
      if rmdir "$PROFILE/node_modules" 2>/dev/null; then
        echo "   已删除本次创建的 node_modules" >&2
      else
        echo "   !! 未能删除本次创建的 node_modules（非空或权限不足）" >&2
        rb_ok=0
      fi
    fi
  fi

  if [ "$rb_ok" = "1" ]; then
    echo "   环境已回滚到安装前状态" >&2
  else
    echo "!! 回滚不完整。手工恢复步骤：" >&2
    [ -n "$BACKUP" ] && echo "   1) 恢复 patch：cp \"$BACKUP\" \"$PATCH\"" >&2
    echo "   2) 删除残留目录：rm -rf \"$DST_MAIN\" \"$DST_ANY\"" >&2
    echo "   备份文件：${BACKUP:-<未生成>}" >&2
  fi
  exit "$code"
}
trap cleanup EXIT

# ── 4. 备份（文件名冲突自动加序号） ──────────────────────────────────────
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$PATCH.$STAMP"
n=1
while [ -e "$BACKUP" ]; do
  BACKUP="$PATCH.$STAMP-$n"
  n=$((n + 1))
done
echo "== 备份 patch -> $(basename "$BACKUP")"
cp "$PATCH" "$BACKUP"
BACKED_UP=1

# ── 故障注入钩子（仅供离线测试使用） ──────────────────────────────────────
if [ "${PROBE_TEST_FAIL_AFTER_BACKUP:-}" = "1" ]; then
  echo "TEST HOOK: simulated failure after backup" >&2
  exit 1
fi

# ── 5. 确保父目录存在（记录是否由本次创建） ──────────────────────────────
if [ ! -d "$PROFILE/node_modules" ]; then
  echo "== node_modules 不存在，创建"
  mkdir -p "$PROFILE/node_modules"
  CREATED_NM=1
fi

# ── 6. 复制 ──────────────────────────────────────────────────────────────
echo "== 复制主探针"
COPIED_MAIN=1
cp -r "$SRC_MAIN" "$DST_MAIN"

if [ "$WITH_ANY" = "1" ]; then
  echo "== 复制 z.any() 兼容性探针"
  COPIED_ANY=1
  cp -r "$SRC_ANY" "$DST_ANY"
fi

# ── 故障注入钩子（仅供离线测试使用，正常安装不会触发） ────────────────────
if [ "${PROBE_TEST_FAIL_AFTER_COPY:-}" = "1" ]; then
  echo "TEST HOOK: simulated failure after copy" >&2
  exit 1
fi

# ── 7. 注册 ──────────────────────────────────────────────────────────────
echo "== 追加 insert 段"
APPENDED=1
{
  echo "# ── 阶段 2 验证探针（临时；运行 uninstall-probe.sh 或删除本节即恢复） ──"
  echo "- insert:"
  echo "    - id: cosplay-manager-probe"
  echo "      name: dsh-cosplay-manager-probe"
  if [ "$WITH_ANY" = "1" ]; then
    echo "    - id: probe-any-schema"
    echo "      name: probe-any-schema"
  fi
} >> "$PATCH"

echo "== 安装完成（尚未生效）"
echo "   备份：$BACKUP"
echo "   下一步：完全退出并重新启动 DeepSeek Harness"
