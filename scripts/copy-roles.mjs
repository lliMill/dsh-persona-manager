// 把 cosplay-core 的 roles 复制到 cosplay-manager 的 config 块。
// 只在文本层替换 roles 段，不 round-trip 整个 patch（避免破坏 !!js 标签）。
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { parse, stringify } from 'yaml'

const patchPath = process.argv[2]
const dryRun = process.argv[3] === '--dry-run'

const original = readFileSync(patchPath, 'utf8')

// 1. 解析出 roles（只读，不修改原文本）
const doc = parse(original)
if (!Array.isArray(doc)) {
  console.error('patch 不是数组')
  process.exit(1)
}
const source = doc.find((item) => item && item.id === 'cosplay-core')
const target = doc.find((item) => item && item.id === 'cosplay-manager')
if (!source || !target) {
  console.error('缺少 cosplay-core 或 cosplay-manager')
  process.exit(1)
}
const roles = Array.isArray(source.config?.roles) ? source.config.roles : []
if (roles.length === 0) {
  console.error('源 roles 为空')
  process.exit(1)
}

// 2. 生成目标段落的 YAML 文本（缩进 6 空格，与 configEditor 输出对齐）
const body = stringify(roles, { indent: 2, lineWidth: 0 }).trimEnd()
const indented = body
  .split('\n')
  .map((line) => '      ' + line)
  .join('\n')

// 3. 在文本里定位 cosplay-manager 的 `    roles: []`（或已有 roles 段）
const lines = original.split('\n')
const entryIndex = lines.findIndex((line) => line === '- id: cosplay-manager')
if (entryIndex < 0) {
  console.error('文本中找不到 cosplay-manager 条目')
  process.exit(1)
}
const rolesIndex = lines.findIndex(
  (line, index) => index > entryIndex && line === '    roles: []',
)
if (rolesIndex < 0) {
  console.error('找不到 `    roles: []` 行（可能已有内容）')
  process.exit(1)
}

lines[rolesIndex] = '    roles:\n' + indented
const next = lines.join('\n')

// 4. 验证改写后仍可解析，且 roles 数量一致
const reparsed = parse(next)
if (!Array.isArray(reparsed)) {
  console.error('改写后不是数组，拒绝写入')
  process.exit(1)
}
const newTarget = reparsed.find((item) => item && item.id === 'cosplay-manager')
const newRoles = newTarget?.config?.roles
if (!Array.isArray(newRoles) || newRoles.length !== roles.length) {
  console.error(`改写后 roles 数量不符：${newRoles?.length} != ${roles.length}`)
  process.exit(1)
}

if (dryRun) {
  console.error(`dry-run: 将写入 ${newRoles.length} 张卡，原 ${original.length} → ${next.length} 字节`)
  process.exit(0)
}

copyFileSync(patchPath, patchPath + '.pre-roles-copy.bak')
writeFileSync(patchPath, next, 'utf8')
console.error(`已写入 ${newRoles.length} 张卡，${original.length} → ${next.length} 字节`)
