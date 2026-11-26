/**
 * store.js — 角色卡纯函数：规整、SillyTavern V2 编解码、未知字段保真。
 *
 * 零依赖、纯函数，可在 Node 里直接单测。
 *
 * 三个层次（DESIGN §5.2.1 / §8.4）：
 *   内部存储   { id, name, emoji, style, rules, behavior, …标准字段, extensionsRaw }
 *   V2 导出    { spec:'chara_card_v2', spec_version:'2.0', data: { …标准字段, …internal 键, extensions } }
 *   V2 导入    反向；extensions.dshCosplayManager 优先，回落 extensions.dshCosplay
 *
 * extensionsRaw 是**字符串**（对象字段在 settings.update 下无法清空，见 STAGE2-PROBE §9.9），
 * 内容是 JSON：{"v2":{…V2 extensions 未知键…},"internal":{…data 顶层未知键…}}。
 */

/** V2 标准字段 + 本插件已知字段。其余一律视为“未知”，必须保真。 */
export const KNOWN_ROLE_FIELDS = [
  'id', 'name', 'emoji',
  'description', 'personality', 'scenario', 'first_mes', 'mes_example',
  'system_prompt', 'post_history_instructions', 'creator_notes',
  'character_version', 'creator', 'tags',
  'style', 'rules', 'behavior',
  'extensionsRaw',
  // 软删除时间戳。为空 = 正常角色；非空 = 在回收站里，列表与渲染都不再使用。
  'deletedAt',
]

/** V2 输出时放进 data 顶层、且属于标准字段的那部分。 */
const V2_STANDARD_FIELDS = [
  'description', 'personality', 'scenario', 'first_mes', 'mes_example',
  'system_prompt', 'post_history_instructions', 'creator_notes',
  'character_version', 'creator', 'tags',
]

/** 插件扩展块里携带的字段。 */
const PLUGIN_EXTENSION_FIELDS = ['id', 'emoji', 'style', 'rules', 'behavior']

/** 插件扩展块里可能出现的全部已知键（含 name，用于识别块内未知键）。 */
const PLUGIN_BLOCK_KNOWN = new Set([...PLUGIN_EXTENSION_FIELDS, 'name'])

/** 扩展块键名。 */
export const EXT_KEY = 'dshCosplayManager'
export const LEGACY_EXT_KEY = 'dshCosplay'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value) {
  return typeof value === 'string' ? value : ''
}

function asStringArray(value) {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []
}

/** 空的 extensionsRaw 结构。 */
export function emptyExtensionsRaw() {
  return { v2: {}, internal: {} }
}

/**
 * 解析 extensionsRaw 字符串。任何异常都回落为空结构，绝不抛错。
 * @param {unknown} value 存储值（应是 JSON 字符串）
 * @returns {{v2: object, internal: object}}
 */
export function parseExtensionsRaw(value) {
  if (typeof value !== 'string' || value.trim() === '') return emptyExtensionsRaw()
  let parsed
  try {
    parsed = JSON.parse(value)
  } catch {
    return emptyExtensionsRaw()
  }
  if (!isPlainObject(parsed)) return emptyExtensionsRaw()
  return {
    v2: isPlainObject(parsed.v2) ? { ...parsed.v2 } : {},
    internal: isPlainObject(parsed.internal) ? { ...parsed.internal } : {},
  }
}

/** 序列化为标准形态；两层始终存在。 */
export function stringifyExtensionsRaw(raw) {
  const v2 = isPlainObject(raw?.v2) ? raw.v2 : {}
  const internal = isPlainObject(raw?.internal) ? raw.internal : {}
  return JSON.stringify({ v2, internal })
}

/**
 * 规整单张角色卡。缺 id/name 或类型完全错误 → 返回 null（调用方跳过）。
 *
 * **未知顶层字段保真**：任何不在 KNOWN_ROLE_FIELDS 里的键（`extensions` 除外）
 * 会被收进 `extensionsRaw.internal`，已有同名键不覆盖。这条是迁移路径不丢数据的前提——
 * 原插件 config 里的角色卡直接交给本函数也不会蒸发自定义字段。
 *
 * @param {unknown} raw
 * @param {object} [options]
 * @param {(name: string) => string} [options.makeId] 缺 id 时的生成器
 */
export function normalizeRole(raw, options = {}) {
  if (!isPlainObject(raw)) return null
  const name = asString(raw.name).trim()
  if (name === '') return null

  const id =
    asString(raw.id).trim() !== ''
      ? asString(raw.id).trim()
      : typeof options.makeId === 'function'
        ? options.makeId(name)
        : ''

  // 收拢未知顶层字段：不覆盖 extensionsRaw 里已有的同名键。
  // 顶层 `extensions` 不是未知字段，而是 V2 扩展块的另一种写法——并入 v2 层，避免蒸发。
  const ext = parseExtensionsRaw(raw.extensionsRaw)
  for (const [key, value] of Object.entries(raw)) {
    if (KNOWN_ROLE_FIELDS.includes(key)) continue
    if (key === 'extensions') {
      if (isPlainObject(value)) {
        for (const [subKey, subValue] of Object.entries(value)) {
          if (!Object.hasOwn(ext.v2, subKey)) ext.v2[subKey] = subValue
        }
      }
      continue
    }
    if (!Object.hasOwn(ext.internal, key)) ext.internal[key] = value
  }

  return {
    id,
    name,
    emoji: asString(raw.emoji),
    description: asString(raw.description),
    personality: asString(raw.personality),
    scenario: asString(raw.scenario),
    first_mes: asString(raw.first_mes),
    mes_example: asString(raw.mes_example),
    system_prompt: asString(raw.system_prompt),
    post_history_instructions: asString(raw.post_history_instructions),
    creator_notes: asString(raw.creator_notes),
    character_version: asString(raw.character_version),
    creator: asString(raw.creator),
    tags: asStringArray(raw.tags),
    style: asString(raw.style),
    rules: asString(raw.rules),
    behavior: asString(raw.behavior),
    extensionsRaw: stringifyExtensionsRaw(ext),
    deletedAt: asString(raw.deletedAt),
  }
}

/**
 * 规整角色数组：坏卡跳过，不抛错；同 id 只保留第一张。
 * @returns {{roles: object[], skipped: Array<{index: number, reason: string}>}}
 */
export function normalizeRoles(list, options = {}) {
  if (!Array.isArray(list)) return { roles: [], skipped: [] }
  const seen = new Set()
  const roles = []
  const skipped = []
  list.forEach((item, index) => {
    const role = normalizeRole(item, options)
    if (role === null) {
      skipped.push({ index, reason: 'invalid-card' })
      return
    }
    if (role.id === '') {
      skipped.push({ index, reason: 'missing-id' })
      return
    }
    if (seen.has(role.id)) {
      skipped.push({ index, reason: 'duplicate-id' })
      return
    }
    seen.add(role.id)
    roles.push(role)
  })
  return { roles, skipped }
}

/**
 * SillyTavern V2 JSON → 内部角色卡。
 * 接受完整 V2 卡（含 data）或裸 data 对象。
 *
 * 未知字段的归属：
 *   - `extensions` 里除插件块外的键                → v2 层
 *   - 未选中的插件块（新旧键并存时）                → **逐项**并入 v2 层（同名保留先出现的值）
 *   - 选中插件块里未识别的键                        → v2 层
 *   - data 顶层的未知键                            → internal 层（经 normalizeRole 补充）
 *
 * 已知边界（不承诺"完全无损"）：
 *   - v2 层是扁平结构，不保留"某键原本来自哪个插件块"
 *   - 同名键碰撞时保留先出现的值，后出现的被跳过
 *
 * @param {unknown} card
 * @param {object} [options] 透传 normalizeRole 的 makeId
 * @returns {object|null}
 */
export function fromV2Card(card, options = {}) {
  if (!isPlainObject(card)) return null
  const data = isPlainObject(card.data) ? card.data : card
  if (!isPlainObject(data)) return null

  const extensions = isPlainObject(data.extensions) ? data.extensions : {}
  const newBlock = isPlainObject(extensions[EXT_KEY]) ? extensions[EXT_KEY] : null
  const oldBlock = isPlainObject(extensions[LEGACY_EXT_KEY]) ? extensions[LEGACY_EXT_KEY] : null
  const activeBlock = newBlock ?? oldBlock ?? {}

  // v2 层：extensions 里除两个插件块外的全部键
  const v2 = {}
  for (const [key, value] of Object.entries(extensions)) {
    if (key === EXT_KEY || key === LEGACY_EXT_KEY) continue
    v2[key] = value
  }

  // 两个块并存时，未被选中的旧块**逐项**并入 v2（同名键保留 v2 里先出现的值）。
  // 注意：这是扁平化，不保留“这些键原本属于旧块”的层级信息——保真范围见 §5.2.1 的边界表。
  const inactiveBlock = newBlock !== null && oldBlock !== null ? oldBlock : null
  if (inactiveBlock !== null) {
    for (const [key, value] of Object.entries(inactiveBlock)) {
      if (!Object.hasOwn(v2, key)) v2[key] = value
    }
  }

  // 选中块里未识别的键也进 v2（它们本来就属于 extensions 层）
  for (const [key, value] of Object.entries(activeBlock)) {
    if (PLUGIN_BLOCK_KNOWN.has(key)) continue
    if (!Object.hasOwn(v2, key)) v2[key] = value
  }

  // data 顶层交给 normalizeRole 时先摘掉 extensions：
  // 它已经在上面的 v2 逻辑里处理过，再传一次会把插件块键并进 v2。
  const { extensions: _dropExtensions, ...dataRest } = data

  // data.id 被插件块 id 覆盖时，原值必须留进 internal，否则导出会丢。
  const mergedId = asString(activeBlock.id) || asString(data.id)
  const seededInternal = {}
  if (asString(data.id) !== '' && asString(data.id) !== mergedId) {
    seededInternal.id = data.id
  }

  // 只允许插件块覆盖它明确拥有的字段。
  // 直接 `{...data, ...activeBlock}` 会让插件块里的 description/personality 等
  // 未知键覆盖 data 的标准值——那是数据污染，不是合并。
  const merged = {
    ...dataRest,
    id: mergedId,
    name: asString(data.name) || asString(activeBlock.name),
    ...(typeof activeBlock.emoji === 'string' ? { emoji: activeBlock.emoji } : {}),
    ...(typeof activeBlock.style === 'string' ? { style: activeBlock.style } : {}),
    ...(typeof activeBlock.rules === 'string' ? { rules: activeBlock.rules } : {}),
    ...(typeof activeBlock.behavior === 'string' ? { behavior: activeBlock.behavior } : {}),
    extensionsRaw: stringifyExtensionsRaw({ v2, internal: seededInternal }),
  }

  // data 顶层的未知键由 normalizeRole 收进 internal 层
  return normalizeRole(merged, options)
}

/**
 * 内部角色卡 → SillyTavern V2 JSON。
 * 只写 dshCosplayManager，不写 dshCosplay（避免分叉）。
 * @param {object} role
 * @returns {object}
 */
export function toV2Card(role) {
  const source = isPlainObject(role) ? role : {}
  const raw = parseExtensionsRaw(source.extensionsRaw)

  const data = {}
  for (const field of V2_STANDARD_FIELDS) {
    data[field] = field === 'tags' ? asStringArray(source.tags) : asString(source[field])
  }
  data.name = asString(source.name)

  // internal 层回到 data 顶层（但不得覆盖标准字段）
  for (const [key, value] of Object.entries(raw.internal)) {
    if (Object.hasOwn(data, key) || key === 'extensions') continue
    data[key] = value
  }

  const pluginBlock = {}
  for (const field of PLUGIN_EXTENSION_FIELDS) {
    pluginBlock[field] = asString(source[field])
  }

  data.extensions = { ...raw.v2, [EXT_KEY]: pluginBlock }

  return { spec: 'chara_card_v2', spec_version: '2.0', data }
}

/** 从角色卡里读扩展块（供 UI 展示，不修改）。 */
export function readExtensionBlock(role) {
  const raw = parseExtensionsRaw(role?.extensionsRaw)
  return {
    v2Keys: Object.keys(raw.v2),
    internalKeys: Object.keys(raw.internal),
    v2: raw.v2,
    internal: raw.internal,
  }
}
