// 从 desktop patch 提取 cosplay-core 的 roles，输出 JSON 到文件。
// 不打印内容到 stdout，只输出统计。
import { readFileSync, writeFileSync } from 'node:fs'
import { parse } from 'yaml'

const patchPath = process.argv[2]
const outPath = process.argv[3]

const text = readFileSync(patchPath, 'utf8')
const doc = parse(text)
if (!Array.isArray(doc)) {
  console.error('patch 不是数组')
  process.exit(1)
}
const entry = doc.find((item) => item && item.id === 'cosplay-core')
if (!entry) {
  console.error('未找到 cosplay-core')
  process.exit(1)
}
const config = entry.config ?? {}
const roles = Array.isArray(config.roles) ? config.roles : []

writeFileSync(outPath, JSON.stringify(roles), 'utf8')

const fieldNames = roles.length > 0 ? Object.keys(roles[0]) : []
console.error(`roles=${roles.length} fields=${fieldNames.join(',')} bytes=${readFileSync(outPath, 'utf8').length}`)
console.error(`activeRole=${typeof config.activeRole === 'string' ? '(set)' : '(none)'} thinkingStyle=${config.thinkingStyle ?? '(none)'}`)
