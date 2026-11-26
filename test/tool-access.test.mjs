/**
 * tool-access.test.mjs — 管理类工具的可见性规则。
 *
 * 背景：8 个 persona_* 工具默认对所有 Agent 开放，意味着一个跑翻译的会话
 * 也能切全局角色、删角色卡。切到 managed 后，只有授权的预设看得到管理类工具。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shouldExposeTool, ADMIN_TOOLS, UNDETERMINED } from '../src/policy.js'

test('只读工具永远可见，与模式和白名单无关', () => {
  for (const toolName of ['persona_list', 'persona_show']) {
    for (const toolAccess of ['open', 'managed']) {
      assert.equal(
        shouldExposeTool({ toolName, presetId: 'translator', adminPresets: ['daily-chat'], toolAccess }),
        true,
      )
    }
  }
})

test('默认模式（open）下不限制管理工具', () => {
  for (const toolName of ADMIN_TOOLS) {
    assert.equal(shouldExposeTool({ toolName, presetId: 'translator', adminPresets: [] }), true)
  }
})

test('managed + 白名单命中 → 管理工具可见', () => {
  for (const toolName of ADMIN_TOOLS) {
    assert.equal(
      shouldExposeTool({ toolName, presetId: 'daily-chat', adminPresets: ['daily-chat'], toolAccess: 'managed' }),
      true,
    )
  }
})

test('managed + 白名单未命中 → 管理工具不可见', () => {
  for (const toolName of ADMIN_TOOLS) {
    assert.equal(
      shouldExposeTool({ toolName, presetId: 'translator', adminPresets: ['daily-chat'], toolAccess: 'managed' }),
      false,
    )
  }
})

test('managed + 空白名单 → 所有管理工具都不可见（严格模式）', () => {
  for (const toolName of ADMIN_TOOLS) {
    assert.equal(
      shouldExposeTool({ toolName, presetId: 'daily-chat', adminPresets: [], toolAccess: 'managed' }),
      false,
    )
  }
})

test('managed + 身份无法确定 → 管理工具不可见（fail-closed）', () => {
  for (const presetId of [UNDETERMINED, '', null, undefined, 42]) {
    assert.equal(
      shouldExposeTool({ toolName: 'persona_switch', presetId, adminPresets: ['daily-chat'], toolAccess: 'managed' }),
      false,
      String(presetId),
    )
  }
})

test('非法 toolAccess 值回落为 open（宽容读）', () => {
  assert.equal(
    shouldExposeTool({ toolName: 'persona_remove', presetId: 'x', adminPresets: [], toolAccess: 'weird' }),
    true,
  )
})

test('ADMIN_TOOLS 不包含只读工具', () => {
  assert.equal(ADMIN_TOOLS.has('persona_list'), false)
  assert.equal(ADMIN_TOOLS.has('persona_show'), false)
  assert.equal(ADMIN_TOOLS.has('persona_switch'), true)
  assert.equal(ADMIN_TOOLS.has('persona_remove'), true)
})
