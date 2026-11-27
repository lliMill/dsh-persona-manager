/**
 * dsh-persona-manager — 浏览器侧（dsh.client 声明）。
 *
 * 设置页新增「角色扮演」页：
 *   - 全局开关
 *   - 角色库：列表 / 激活 / 新建 / 编辑 / 删除
 *   - 思维风格（neutral / role）
 *   - 按预设策略（inherit / exclude / 删除回落默认）
 *
 * 数据通道：typert Remote 命名空间 `personaManager`（见 src/remote.js）。
 *
 * 0.2.x 的三条硬约束（照 dsh-cosplay 的踩坑记录）：
 *   1. 客户端描述符的**参数** codec 必须是 strict 且带 typeSymbol + create 工厂。
 *   2. 挂载必须由 async apply 自身 await 并 return disposer。
 *   3. 挂载后直接用 `ctx.remote.personaManager`；不要在自己 inject 里声明自依赖。
 */
window.__ModuleLoader__.load({
  id: '@kita-z/dsh-persona-manager',
  factory: (require) => {
    const React = require('react')
    const { useSyncExternalStore, useState, useCallback, useEffect, useRef } = React

    const PACKAGE = 'dsh-persona-manager'
    const NS = 'personaManager'

    // 界面语言。由 apply 从 DSH 的 locale 服务同步过来，空值表示读不到——
    // 此时按中文显示（设置页文案本身是中文，保持一致）。
    let activeLocale = ''

    const PRESET_FIELD_LABELS = {
      name: '角色名称',
      emoji: '头像',
      description: '角色身份',
      personality: '性格特征',
      style: '说话风格',
      rules: '行为规则',
      behavior: '行为习惯',
      scenario: '场景设定',
      first_mes: '开场白',
      mes_example: '对话示例',
      system_prompt: '额外指令',
    }

    // ── SillyTavern V2 编解码（与主机侧 store.js 保持一致） ──
    const EXT_KEY = 'dshCosplayManager'
    const LEGACY_EXT_KEY = 'dshCosplay'
    const CARD_TEXT_FIELDS = [
      'description', 'personality', 'scenario', 'first_mes', 'mes_example',
      'system_prompt', 'post_history_instructions', 'creator_notes',
      'character_version', 'creator',
    ]
    const PLUGIN_FIELDS = ['style', 'rules', 'behavior']

    function toV2Card(role) {
      const data = { name: role.name }
      for (const field of CARD_TEXT_FIELDS) if (role[field]) data[field] = role[field]
      if (Array.isArray(role.tags) && role.tags.length > 0) data.tags = [...role.tags]
      const plugin = { id: role.id }
      if (role.emoji) plugin.emoji = role.emoji
      for (const field of PLUGIN_FIELDS) if (role[field]) plugin[field] = role[field]
      data.extensions = { [EXT_KEY]: plugin }
      return { spec: 'chara_card_v2', spec_version: '2.0', data }
    }

    function fromV2Card(card) {
      const data = card && typeof card === 'object' && card.data && typeof card.data === 'object'
        ? card.data
        : card && typeof card === 'object' && typeof card.name === 'string'
          ? card
          : {}
      const name = typeof data.name === 'string' ? data.name.trim() : ''
      if (!name) throw new Error('导入的角色卡缺少 name 字段')
      const ext = data.extensions && typeof data.extensions === 'object'
        ? (data.extensions[EXT_KEY] ?? data.extensions[LEGACY_EXT_KEY] ?? {})
        : {}
      const role = { name, emoji: typeof ext.emoji === 'string' ? ext.emoji : '' }
      for (const field of CARD_TEXT_FIELDS) if (typeof data[field] === 'string') role[field] = data[field]
      if (Array.isArray(data.tags)) role.tags = data.tags.filter((tag) => typeof tag === 'string')
      for (const field of PLUGIN_FIELDS) if (typeof ext[field] === 'string') role[field] = ext[field]
      if (typeof ext.id === 'string' && ext.id) role.id = ext.id
      return role
    }

    const EMPTY_FORM = {
      name: '',
      emoji: '',
      description: '',
      personality: '',
      scenario: '',
      first_mes: '',
      mes_example: '',
      system_prompt: '',
      style: '',
      rules: '',
      behavior: '',
    }

    // 头像候选：大部分人不会自己去打 emoji，给一排点选即可（仍允许手输）。
    const EMOJI_CANDIDATES = ['🐋', '🐱', '🤖', '🎭', '🌊', '✨', '🛠️', '📚', '🎮', '🍵']

    // DSH 内置预设的显示名。宿主把它硬编码在前端 i18n 表里，registry.list() 只给 id，
    // 所以这里抄一份，保证和新建会话菜单里的叫法一致（改版后若对不上，回退显示 id）。
    const BUILTIN_PRESET_TITLES = {
      standard: { zh: '标准模式', en: 'Standard mode' },
      ptc: { zh: 'PTC 模式', en: 'PTC mode' },
      minimal: { zh: '极简模式', en: 'Minimal mode' },
      cordis: { zh: '创造模式', en: 'Creator mode' },
    }

    function presetDisplayName(preset) {
      const name = typeof preset?.name === 'string' ? preset.name : ''
      if (name !== '' && name !== preset.id) return name
      const entry = BUILTIN_PRESET_TITLES[preset?.id]
      if (entry === undefined) return name || String(preset?.id ?? '')
      // 跟随界面语言，而不是浏览器 navigator.language（后者在桌面端不可靠）。
      const lang = activeLocale.toLowerCase()
      return lang === '' || lang.startsWith('zh') ? entry.zh : entry.en
    }

    const styles = {
      page: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '4px 0', maxWidth: '760px' },
      card: { border: '1px solid var(--dsw-alias-border-strong, rgba(128,128,128,.3))', borderRadius: '12px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px', background: 'rgba(10,10,14,.18)' },
      row: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      title: { fontSize: '15px', fontWeight: 600 },
      hint: { fontSize: '13px', opacity: 0.85, lineHeight: '1.6' },
      switchTrack: { display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer' },
      switchBox: { width: '38px', height: '22px', borderRadius: '11px', position: 'relative', transition: 'background .15s', background: 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.35))' },
      switchKnob: { width: '16px', height: '16px', borderRadius: '50%', background: '#fff', position: 'absolute', top: '3px', left: '3px', transition: 'left .15s' },
      button: { border: '1px solid var(--dsw-alias-border-strong, rgba(128,128,128,.3))', background: 'transparent', color: 'inherit', borderRadius: '8px', padding: '4px 10px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' },
      buttonPrimary: { border: 'none', background: 'var(--dsw-specific-accent, #4d6bfe)', color: '#fff', borderRadius: '8px', padding: '5px 12px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' },
      input: { background: 'transparent', border: '1px solid var(--dsw-alias-border-strong, rgba(128,128,128,.3))', borderRadius: '8px', padding: '5px 8px', color: 'inherit', fontSize: '13px', fontFamily: 'inherit', flex: 1, minWidth: '160px' },
      textarea: { background: 'transparent', border: '1px solid var(--dsw-alias-border-strong, rgba(128,128,128,.3))', borderRadius: '8px', padding: '5px 8px', color: 'inherit', fontSize: '13px', fontFamily: 'inherit', width: '100%', minHeight: '56px', resize: 'vertical', lineHeight: '1.5', boxSizing: 'border-box' },
      badge: { fontSize: '12px', padding: '1px 8px', borderRadius: '99px', background: 'var(--dsw-specific-accent, #4d6bfe)', color: '#fff' },
      badgeMuted: { fontSize: '12px', padding: '1px 8px', borderRadius: '99px', border: '1px solid var(--dsw-alias-border-strong, rgba(128,128,128,.3))', opacity: 0.7 },
      label: { fontSize: '12px', opacity: 0.75, minWidth: '64px' },
      labelWide: { fontSize: '12px', opacity: 0.75, minWidth: '96px' },
      // 分段控件：两个视图、两个策略都用它，避免一排同权重按钮
      segmented: { display: 'inline-flex', border: '1px solid var(--dsw-alias-border-strong, rgba(128,128,128,.3))', borderRadius: '8px', padding: '2px', gap: '2px' },
      segment: { border: 'none', background: 'transparent', color: 'inherit', borderRadius: '6px', padding: '4px 12px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' },
      segmentOn: { border: 'none', background: 'var(--dsw-specific-accent, #4d6bfe)', color: '#fff', borderRadius: '6px', padding: '4px 12px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' },
      // 破坏性操作：红色文字按钮 + 行内确认条
      danger: { border: 'none', background: 'transparent', color: '#ff6b6b', borderRadius: '8px', padding: '4px 8px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' },
      confirmBar: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', background: 'rgba(255,255,255,.06)', borderRadius: '8px', padding: '6px 10px', fontSize: '13px' },
      // 长文本字段给足高度，避免写角色设定时反复拉伸
      textareaLg: { background: 'transparent', border: '1px solid var(--dsw-alias-border-strong, rgba(128,128,128,.3))', borderRadius: '8px', padding: '6px 8px', color: 'inherit', fontSize: '13px', fontFamily: 'inherit', width: '100%', minHeight: '120px', resize: 'vertical', lineHeight: '1.5', boxSizing: 'border-box' },
      groupTitle: { fontSize: '12px', fontWeight: 600, letterSpacing: '.02em', opacity: 0.55, marginTop: '2px' },
      emojiPick: { border: '1px solid transparent', background: 'rgba(128,128,128,.12)', borderRadius: '6px', padding: '2px 6px', fontSize: '15px', lineHeight: 1.2, cursor: 'pointer' },
      emojiPickOn: { border: '1px solid var(--dsw-specific-accent, #4d6bfe)', background: 'rgba(77,107,254,.16)', borderRadius: '6px', padding: '2px 6px', fontSize: '15px', lineHeight: 1.2, cursor: 'pointer' },
    }

    // ── 客户端描述符：参数 strict（requireStrictInputs 要求），结果 src-json ──
    const strictCodec = (typeSymbol) => ({ mode: 'strict', typeSymbol, create: () => ({}) })
    const resultCodec = (typeSymbol) => ({ mode: 'src-json', typeSymbol })

    const INVOCATIONS = [
      { id: `${PACKAGE}#${NS}/getState`, service: NS, namespace: NS, method: 'getState', invocation: { kind: 'direct' }, parameters: [], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/getPresets`, service: NS, namespace: NS, method: 'getPresets', invocation: { kind: 'direct' }, parameters: [], result: resultCodec(`${PACKAGE}#PresetRows`) },
      { id: `${PACKAGE}#${NS}/setPresetHidden`, service: NS, namespace: NS, method: 'setPresetHidden', invocation: { kind: 'direct' }, parameters: [{ name: 'presetId', wire: 'presetId', source: 'json', codec: strictCodec(`${PACKAGE}#PresetId`) }, { name: 'hidden', wire: 'hidden', source: 'json', codec: strictCodec(`${PACKAGE}#Hidden`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setPresetCard`, service: NS, namespace: NS, method: 'setPresetCard', invocation: { kind: 'direct' }, parameters: [{ name: 'presetId', wire: 'presetId', source: 'json', codec: strictCodec(`${PACKAGE}#PresetId`) }, { name: 'card', wire: 'card', source: 'json', codec: strictCodec(`${PACKAGE}#PresetCard`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setPresetOrder`, service: NS, namespace: NS, method: 'setPresetOrder', invocation: { kind: 'direct' }, parameters: [{ name: 'order', wire: 'order', source: 'json', codec: strictCodec(`${PACKAGE}#PresetOrder`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/upsertRole`, service: NS, namespace: NS, method: 'upsertRole', invocation: { kind: 'direct' }, parameters: [{ name: 'card', wire: 'card', source: 'json', codec: strictCodec(`${PACKAGE}#RoleCard`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/removeRole`, service: NS, namespace: NS, method: 'removeRole', invocation: { kind: 'direct' }, parameters: [{ name: 'id', wire: 'id', source: 'json', codec: strictCodec(`${PACKAGE}#RoleId`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/restoreRole`, service: NS, namespace: NS, method: 'restoreRole', invocation: { kind: 'direct' }, parameters: [{ name: 'id', wire: 'id', source: 'json', codec: strictCodec(`${PACKAGE}#RoleId`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/purgeRole`, service: NS, namespace: NS, method: 'purgeRole', invocation: { kind: 'direct' }, parameters: [{ name: 'id', wire: 'id', source: 'json', codec: strictCodec(`${PACKAGE}#RoleId`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setActiveRole`, service: NS, namespace: NS, method: 'setActiveRole', invocation: { kind: 'direct' }, parameters: [{ name: 'id', wire: 'id', source: 'json', codec: strictCodec(`${PACKAGE}#RoleId`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setEnabled`, service: NS, namespace: NS, method: 'setEnabled', invocation: { kind: 'direct' }, parameters: [{ name: 'enabled', wire: 'enabled', source: 'json', codec: strictCodec(`${PACKAGE}#Enabled`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setThinkingStyle`, service: NS, namespace: NS, method: 'setThinkingStyle', invocation: { kind: 'direct' }, parameters: [{ name: 'style', wire: 'style', source: 'json', codec: strictCodec(`${PACKAGE}#ThinkingStyle`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setDefaultPolicy`, service: NS, namespace: NS, method: 'setDefaultPolicy', invocation: { kind: 'direct' }, parameters: [{ name: 'policy', wire: 'policy', source: 'json', codec: strictCodec(`${PACKAGE}#Policy`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setPresetPolicy`, service: NS, namespace: NS, method: 'setPresetPolicy', invocation: { kind: 'direct' }, parameters: [{ name: 'presetId', wire: 'presetId', source: 'json', codec: strictCodec(`${PACKAGE}#PresetId`) }, { name: 'policy', wire: 'policy', source: 'json', codec: strictCodec(`${PACKAGE}#PolicyNullable`) }, { name: 'prompt', wire: 'prompt', source: 'json', codec: strictCodec(`${PACKAGE}#PromptOptional`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setToolAccess`, service: NS, namespace: NS, method: 'setToolAccess', invocation: { kind: 'direct' }, parameters: [{ name: 'mode', wire: 'mode', source: 'json', codec: strictCodec(`${PACKAGE}#ToolAccessMode`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setAdminPreset`, service: NS, namespace: NS, method: 'setAdminPreset', invocation: { kind: 'direct' }, parameters: [{ name: 'presetId', wire: 'presetId', source: 'json', codec: strictCodec(`${PACKAGE}#PresetId`) }, { name: 'allowed', wire: 'allowed', source: 'json', codec: strictCodec(`${PACKAGE}#Enabled`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setView`, service: NS, namespace: NS, method: 'setView', invocation: { kind: 'direct' }, parameters: [{ name: 'view', wire: 'view', source: 'json', codec: strictCodec(`${PACKAGE}#UiView`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setPresetTitle`, service: NS, namespace: NS, method: 'setPresetTitle', invocation: { kind: 'direct' }, parameters: [{ name: 'presetId', wire: 'presetId', source: 'json', codec: strictCodec(`${PACKAGE}#PresetId`) }, { name: 'title', wire: 'title', source: 'json', codec: strictCodec(`${PACKAGE}#PresetTitle`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setPresetCardThinking`, service: NS, namespace: NS, method: 'setPresetCardThinking', invocation: { kind: 'direct' }, parameters: [{ name: 'presetId', wire: 'presetId', source: 'json', codec: strictCodec(`${PACKAGE}#PresetId`) }, { name: 'style', wire: 'style', source: 'json', codec: strictCodec(`${PACKAGE}#CardThinking`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setGuideHidden`, service: NS, namespace: NS, method: 'setGuideHidden', invocation: { kind: 'direct' }, parameters: [{ name: 'hidden', wire: 'hidden', source: 'json', codec: strictCodec(`${PACKAGE}#Enabled`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
      { id: `${PACKAGE}#${NS}/setShowPresetIds`, service: NS, namespace: NS, method: 'setShowPresetIds', invocation: { kind: 'direct' }, parameters: [{ name: 'show', wire: 'show', source: 'json', codec: strictCodec(`${PACKAGE}#Enabled`) }], result: resultCodec(`${PACKAGE}#PersonaState`) },
    ]
    const REMOTE = { package: PACKAGE, descriptors: INVOCATIONS }

    /** 与 client.js 侧一致的数据快照 store。 */
    function createStore(getRemote) {
      let snapshot = { status: 'loading', value: undefined }
      let cachedPresets = []
      const listeners = new Set()
      const emit = () => {
        for (const listener of [...listeners]) listener()
      }
      const settle = (next) => {
        snapshot = next
        emit()
      }
      const call = async (fn) => {
        const remote = getRemote()
        if (remote === undefined) {
          settle({ status: 'unavailable', value: undefined, error: 'Remote 未挂载' })
          return undefined
        }
        try {
          return await fn(remote)
        } catch (error) {
          settle({ status: 'unavailable', value: undefined, error: String(error && error.message ? error.message : error) })
          return undefined
        }
      }
      return {
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        getSnapshot: () => snapshot,
        fail(error) {
          settle({ status: 'unavailable', value: undefined, error: String(error && error.message ? error.message : error) })
        },
        async load() {
          const res = await call((r) => r.getState())
          if (res === undefined) return
          if (!res.ok) {
            settle({ status: 'unavailable', value: undefined, error: res.error?.message ?? '读取失败' })
            return
          }
          const list = Array.isArray(res.value?.presets) ? res.value.presets : []
          if (list.length > 0) cachedPresets = list
          settle({ status: 'ready', value: { ...res.value, presets: cachedPresets } })
        },
        async mutate(fn) {
          const res = await call(fn)
          if (res === undefined) return undefined
          if (res.ok) {
            // 写入返回的状态不带 presets，保留缓存的那份
            settle({ status: 'ready', value: { ...res.value, presets: cachedPresets } })
          } else {
            settle({ status: 'unavailable', value: undefined, error: res.error?.message ?? '写入失败' })
          }
          return res
        },
      }
    }

    return {
      name: '@kita-z/dsh-persona-manager',
      inject: ['remote', 'slots', 'connection'],

      async apply(ctx) {
        let remoteNs = undefined
        let unregister = undefined
        let unsubscribeLocale = undefined
        // 同步 DSH 的界面语言，供内置预设显示名使用。
        try {
          const locale = ctx.get('locale')
          const readLocale = () => {
            try {
              const snapshot = locale?.getLocale?.()
              if (typeof snapshot?.active === 'string') activeLocale = snapshot.active
            } catch {
              /* 读不到就沿用上一次的值 */
            }
          }
          readLocale()
          const off = locale?.subscribe?.(readLocale)
          if (typeof off === 'function') unsubscribeLocale = off
        } catch {
          /* locale 服务缺席时保持空值，按中文显示 */
        }
        const store = createStore(() => remoteNs)
        const report = (error) => {
          const message = String(error && error.message ? error.message : error)
          store.fail(`Remote 挂载失败：${message}`)
          console.error('[dsh-persona-manager] Remote 挂载失败:', message, error)
          return new Error(`PERSONA_MANAGER_MOUNT_FAILED: ${message}`)
        }
        try {
          const disposeRemote = await ctx.remote.$mount(REMOTE)
          const ui = ctx.inject([`remote.${NS}`, 'slots'], (child) => {
            const remote = child.remote?.[NS]
            if (remote === undefined) {
              throw new Error('the personaManager Remote namespace did not resolve after mount')
            }
            remoteNs = remote
            unregister = child.slots.inject('settings.section', () =>
              child.slots.register(
                { name: 'settings.section', id: 'persona-manager', priority: 101, label: '角色设定' },
                () => React.createElement(PersonaSection, { store }),
              ),
            )
            void store.load()
          })
          try {
            await ui
          } catch (error) {
            await ui.dispose()
            await disposeRemote()
            throw error
          }
          return async () => {
            if (typeof unsubscribeLocale === 'function') unsubscribeLocale()
            if (typeof unregister === 'function') unregister()
            await ui.dispose()
            await disposeRemote()
          }
        } catch (error) {
          throw report(error)
        }
      },
    }

    function PersonaSection({ store }) {
      const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
      // 每次打开设置页都重新读取：mount 时的 load 可能早于预设服务就绪
      useEffect(() => {
        void store.load()
      }, [store])
      const value = snapshot.value
      const [editingId, setEditingId] = useState(null)
      const [creating, setCreating] = useState(false)
      const [form, setForm] = useState(EMPTY_FORM)
      const [newPreset, setNewPreset] = useState('')
      const [showHidden, setShowHidden] = useState(false)
      const [showAdmin, setShowAdmin] = useState(false)
      const [expanded, setExpanded] = useState({})
      const [dragging, setDragging] = useState(null)
      const [dragOverId, setDragOverId] = useState(null)
      const [dropBefore, setDropBefore] = useState(true)
      // 'roles' | 'presets'：纵向太长，用分段控件在同一屏切换两张主卡片。
      // 点了先用本地值（立刻切换），同时写回配置，下次打开沿用。
      const [viewLocal, setViewLocal] = useState('')
      // 行内二次确认：替代 window.confirm，避免样式断裂。
      const [confirmDelete, setConfirmDelete] = useState('')
      const [confirmPurge, setConfirmPurge] = useState('')
      const [showTrash, setShowTrash] = useState(false)
      // 提示词失焦保存后的短暂反馈。
      const [savedPreset, setSavedPreset] = useState('')
      // 编辑表单的「高级设定」折叠。
      const [advancedOpen, setAdvancedOpen] = useState(false)
      // 思考风格只影响「有角色」的会话，属于细节调节，折叠在顶层之外。
      const [showThinking, setShowThinking] = useState(false)
      // 正在改名的 Agent（点击名字进入编辑）
      const [renamingId, setRenamingId] = useState('')
      // 专属角色卡编辑区是否展开（默认收起，避免一屏堆 11 个输入框）
      const [cardEditing, setCardEditing] = useState({})
      const cancelRenameRef = useRef(false)

      const setField = useCallback((key, v) => setForm((f) => ({ ...f, [key]: v })), [])
      const view = viewLocal || (value?.uiView === 'presets' ? 'presets' : 'roles')
      const reportError = useCallback((error) => {
        if (typeof window !== 'undefined') window.alert(error.message)
      }, [])

      const beginEdit = useCallback((role) => {
        setEditingId(role ? role.id : null)
        setCreating(!role)
        setForm(
          role
            ? {
                name: role.name ?? '',
                emoji: role.emoji ?? '',
                description: role.description ?? '',
                personality: role.personality ?? '',
                scenario: role.scenario ?? '',
                first_mes: role.first_mes ?? '',
                mes_example: role.mes_example ?? '',
                system_prompt: role.system_prompt ?? '',
                style: role.style ?? '',
                rules: role.rules ?? '',
                behavior: role.behavior ?? '',
              }
            : EMPTY_FORM,
        )
      }, [])

      const importCard = useCallback(async (file) => {
        try {
          const text = await file.text()
          const card = JSON.parse(text)
          const role = fromV2Card(card)
          await store.mutate((r) => r.upsertRole(role))
        } catch (error) {
          reportError(error)
        }
      }, [store, reportError])

      const exportCard = useCallback((role) => {
        const json = JSON.stringify(toV2Card(role), null, 2)
        const blob = new Blob([json], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `${role.name || role.id || 'character'}.json`
        a.click()
        URL.revokeObjectURL(url)
      }, [])

      const save = useCallback(async () => {
        if (!form.name.trim()) return
        try {
          const card = { ...form, name: form.name.trim() }
          if (editingId) card.id = editingId
          await store.mutate((r) => r.upsertRole(card))
          setEditingId(null)
          setCreating(false)
          setForm(EMPTY_FORM)
        } catch (error) {
          reportError(error)
        }
      }, [form, editingId, store, reportError])

      // 确认动作由行内确认条触发，这里只做写入，不再弹原生 dialog。
      const remove = useCallback(async (role) => {
        await store.mutate((r) => r.removeRole(role.id))
        setConfirmDelete('')
      }, [store])

      const restore = useCallback(async (role) => {
        await store.mutate((r) => r.restoreRole(role.id))
      }, [store])

      const purge = useCallback(async (role) => {
        await store.mutate((r) => r.purgeRole(role.id))
        setConfirmPurge('')
      }, [store])

      const setActive = useCallback(async (id) => {
        await store.mutate((r) => r.setActiveRole(id))
      }, [store])

      const toggleEnabled = useCallback(async () => {
        await store.mutate((r) => r.setEnabled(!(value?.enabled === true)))
      }, [store, value])

      const setThinking = useCallback(async (style) => {
        await store.mutate((r) => r.setThinkingStyle(style))
      }, [store])

      const setDefaultPolicy = useCallback(async (policy) => {
        await store.mutate((r) => r.setDefaultPolicy(policy))
      }, [store])

      const setPresetOrder = useCallback(async (order) => {
        await store.mutate((r) => r.setPresetOrder(order))
      }, [store])

      const setPresetCard = useCallback(async (presetId, card) => {
        await store.mutate((r) => r.setPresetCard(presetId, card))
      }, [store])

      const setPresetHidden = useCallback(async (presetId, hidden) => {
        await store.mutate((r) => r.setPresetHidden(presetId, hidden))
      }, [store])

      const setPresetPolicy = useCallback(async (presetId, policy, prompt) => {
        try {
          await store.mutate((r) => r.setPresetPolicy(presetId, policy, prompt))
        } catch (error) {
          reportError(error)
        }
      }, [store, reportError])

      const setToolAccess = useCallback(async (mode) => {
        try {
          await store.mutate((r) => r.setToolAccess(mode))
        } catch (error) {
          reportError(error)
        }
      }, [store, reportError])

      const setAdminPreset = useCallback(async (presetId, allowed) => {
        try {
          await store.mutate((r) => r.setAdminPreset(presetId, allowed))
        } catch (error) {
          reportError(error)
        }
      }, [store, reportError])

      const switchView = useCallback(async (next) => {
        setViewLocal(next)
        try {
          await store.mutate((r) => r.setView(next))
        } catch (error) {
          reportError(error)
        }
      }, [store, reportError])

      // 改名：空串表示清除自定义名，回落自动显示。
      const renamePreset = useCallback(async (presetId, title) => {
        setRenamingId('')
        try {
          await store.mutate((r) => r.setPresetTitle(presetId, title))
        } catch (error) {
          reportError(error)
        }
      }, [store, reportError])

      // 专属卡思考风格：空串表示跟随全局。
      const setPresetCardThinking = useCallback(async (presetId, style) => {
        try {
          await store.mutate((r) => r.setPresetCardThinking(presetId, style))
        } catch (error) {
          reportError(error)
        }
      }, [store, reportError])

      const hideGuide = useCallback(async (hidden) => {
        try {
          await store.mutate((r) => r.setGuideHidden(hidden !== false))
        } catch (error) {
          reportError(error)
        }
      }, [store, reportError])

      const toggleShowIds = useCallback(async (show) => {
        try {
          await store.mutate((r) => r.setShowPresetIds(show))
        } catch (error) {
          reportError(error)
        }
      }, [store, reportError])

      if (snapshot.status === 'loading') {
        return React.createElement('div', { style: styles.page }, '加载中…')
      }
      if (snapshot.status === 'unavailable') {
        return React.createElement('div', { style: styles.page },
          React.createElement('div', { style: styles.hint }, `不可用：${snapshot.error ?? '未知原因'}`),
        )
      }

      const roles = Array.isArray(value?.roles) ? value.roles : []
      const liveRoles = roles.filter((role) => !(typeof role?.deletedAt === 'string' && role.deletedAt !== ''))
      const trashedRoles = roles.filter((role) => typeof role?.deletedAt === 'string' && role.deletedAt !== '')
      const toolAccess = value?.toolAccess === 'managed' ? 'managed' : 'open'
      const adminSet = new Set(Array.isArray(value?.adminPresets) ? value.adminPresets : [])
      const titleMap = new Map((Array.isArray(value?.presetTitles) ? value.presetTitles : []).map((entry) => [entry.presetId, entry.title]))
      const policies = Array.isArray(value?.agentPolicies) ? value.agentPolicies : []
      const allPresets = Array.isArray(value?.presets) ? value.presets : []
      const hiddenSet = new Set(Array.isArray(value?.hiddenPresets) ? value.hiddenPresets : [])
      const orderList = Array.isArray(value?.presetOrder) ? value.presetOrder : []
      const orderIndex = new Map(orderList.map((id, index) => [id, index]))
      const presets = allPresets
        .filter((preset) => showHidden || !hiddenSet.has(preset.id))
        .slice()
        .sort((a, b) => {
          const ai = orderIndex.has(a.id) ? orderIndex.get(a.id) : Infinity
          const bi = orderIndex.has(b.id) ? orderIndex.get(b.id) : Infinity
          if (ai !== bi) return ai - bi
          return 0
        })
      // 「未配置」= agentPolicies 里没有这个 presetId 的条目，最终走 defaultPolicy（默认继承）。

      const movePreset = (fromId, toId, before) => {
        if (fromId === toId) return
        const ids = presets.map((preset) => preset.id)
        const from = ids.indexOf(fromId)
        const to = ids.indexOf(toId)
        if (from < 0 || to < 0) return
        const nextOrder = ids.slice()
        nextOrder.splice(from, 1)
        // 重新定位目标索引（移除后索引可能变化）
        let target = nextOrder.indexOf(toId)
        if (target < 0) return
        if (!before) target += 1
        nextOrder.splice(target, 0, fromId)
        void setPresetOrder(nextOrder)
      }
      const activeId = value?.activeRoleId ?? ''
      const activeRole = liveRoles.find((role) => role.id === activeId) ?? null
      const thinking = value?.thinkingStyle === 'role' ? 'role' : 'neutral'

      return React.createElement('div', { style: styles.page },
        // 顶部：滑纽 + 标题 + 思考风格（合并在一个框里）
        React.createElement('div', { style: styles.card },
          React.createElement('div', { style: styles.row },
            React.createElement('span', { style: styles.switchTrack, onClick: toggleEnabled },
              React.createElement('span', {
                style: { ...styles.switchBox, background: value?.enabled ? 'var(--dsw-specific-accent, #4d6bfe)' : styles.switchBox.background },
              },
                React.createElement('span', { style: { ...styles.switchKnob, left: value?.enabled ? '19px' : '3px' } }),
              ),
            ),
            React.createElement('span', { style: styles.title }, '🐋 角色设定'),
            React.createElement('span', { style: styles.badge }, value?.enabled ? '开启' : '关闭'),
          ),
          React.createElement('div', { style: styles.row },
            React.createElement('span', { style: styles.label }, '当前角色'),
            activeRole === null
              ? React.createElement('span', { style: styles.hint }, '尚未选择（选择「跟随当前角色」的模式不会注入角色内容）')
              : React.createElement('span', null, `${activeRole.emoji || '🎭'} ${activeRole.name}`),
          ),
          React.createElement('div', { style: styles.hint },
            (value?.enabled ? '' : '已关闭。')
            + '各模式会按照自己的设置使用对应的角色内容：「跟随当前角色」使用角色库中选定的角色；「单独设置」使用该模式自己的专属角色卡或专属提示词。关闭后，本插件不再向任何模式注入角色内容。此开关不影响 DSH 的其他系统提示词。'),
          React.createElement('div', { style: { ...styles.row, marginTop: '4px' } },
            React.createElement('span', { style: styles.label }, '视图'),
            React.createElement('div', { style: styles.segmented },
              React.createElement('button', { style: view === 'roles' ? styles.segmentOn : styles.segment, onClick: () => void switchView('roles') }, '角色库'),
              React.createElement('button', { style: view === 'presets' ? styles.segmentOn : styles.segment, onClick: () => void switchView('presets') }, '模式设置'),
            ),
          ),
          React.createElement('div', { style: styles.hint }, view === 'roles'
            ? '管理角色卡，并选一张作为当前角色。'
            : '决定各模式如何使用角色。'),
          React.createElement('div', { style: { ...styles.row, marginTop: '8px' } },
            React.createElement('button', { style: styles.button, onClick: () => setShowThinking((prev) => !prev) },
              `${showThinking ? '▾' : '▸'} 思考风格`,
            ),
            showThinking
              ? null
              : React.createElement('span', { style: styles.hint }, thinking === 'role' ? '当前：角色化思考' : '当前：中立思考'),
          ),
          showThinking
            ? React.createElement('div', {},
                React.createElement('div', { style: styles.row },
                  React.createElement('button', { style: thinking === 'neutral' ? styles.buttonPrimary : styles.button, onClick: () => setThinking('neutral') }, '中立思考'),
                  React.createElement('button', { style: thinking === 'role' ? styles.buttonPrimary : styles.button, onClick: () => setThinking('role') }, '角色化思考'),
                ),
                React.createElement('div', { style: styles.hint }, '中立思考（默认）：按照普通助手的方式处理问题，角色主要体现在最终回复中。'),
                React.createElement('div', { style: styles.hint }, '角色化思考：额外要求模型以角色的视角处理问题，让角色设定也影响问题处理方式。部分复杂任务可能受到影响。'),
              )
            : null,
          value?.guideHidden === true
            ? React.createElement('div', { style: styles.row },
                React.createElement('button', { style: { ...styles.button, fontSize: '12px', opacity: 0.8 }, onClick: () => void hideGuide(false) }, '快速上手'),
              )
            : null,
        ),
        // 快速上手：首次使用时的三步引导，可收起
        value?.guideHidden === true
          ? null
          : React.createElement('div', { style: { ...styles.card, borderColor: 'var(--dsw-specific-accent, #4d6bfe)' } },
              React.createElement('div', { style: styles.row },
                React.createElement('span', { style: styles.title }, '快速上手 · 3 步完成'),
                React.createElement('button', { style: styles.button, onClick: () => void hideGuide(true) }, '收起'),
              ),
              React.createElement('div', { style: styles.hint }, '1. 在「角色库」中创建或导入角色卡，并把要用的那张设为当前角色。'),
              React.createElement('div', { style: styles.hint }, '2. 在「模式设置」中决定各模式如何使用角色。希望聊天模式使用当前角色，就选「跟随当前角色」；不希望翻译、代码等模式受当前角色影响，就选「单独设置」。'),
              React.createElement('div', { style: styles.hint }, '3. 确认顶部开关已开启，设置从下一次模型回复起生效。'),
            ),
        // 角色库
        React.createElement('div', { style: { ...styles.card, display: view === 'roles' ? 'flex' : 'none' } },
          React.createElement('div', { style: styles.row },
            React.createElement('span', { style: styles.title }, `角色库（${liveRoles.length}）`),
            React.createElement('button', { style: styles.buttonPrimary, onClick: () => beginEdit(null) }, '新建角色卡'),
            React.createElement('label', { style: { ...styles.button, display: 'inline-flex', alignItems: 'center' } },
              '导入角色卡',
              React.createElement('input', {
                type: 'file',
                accept: '.json,application/json',
                style: { display: 'none' },
                onChange: (e) => {
                  const file = e.target.files && e.target.files[0]
                  if (file) void importCard(file)
                  e.target.value = ''
                },
              }),
            ),
          ),
          React.createElement('div', { style: styles.hint }, '创建或导入角色卡后，将其中一张设为当前角色。所有选择「跟随当前角色」的模式都会使用这张卡。'),
          liveRoles.length === 0
            ? React.createElement('div', { style: styles.hint }, trashedRoles.length === 0 ? '还没有角色卡。创建或导入一张角色卡后，就可以指定哪些模式使用它。' : '角色库是空的，角色卡都在回收站里。')
            : liveRoles.map((role) => React.createElement('div', { key: role.id, style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                React.createElement('div', { style: styles.row, title: role.description || role.name },
                React.createElement('span', null, `${role.emoji || '🎭'} ${role.name}`),
                React.createElement('span', { style: { ...styles.hint, flex: 1, minWidth: '120px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, title: role.description || role.name }, (role.description || '').replace(/\s+/g, ' ').slice(0, 24)),
                role.id === activeId ? React.createElement('span', { style: styles.badge }, '当前角色') : null,
                React.createElement('button', {
                  // 用普通按钮而非主按钮：切换当前角色是低频动作，不该压过同排的其他操作
                  style: styles.button,
                  title: role.id === activeId
                    ? '取消后，所有跟随当前角色的模式将不再注入角色内容'
                    : '设为当前角色后，所有跟随当前角色的模式都会使用这张卡',
                  onClick: () => setActive(role.id === activeId ? '' : role.id),
                }, role.id === activeId ? '取消当前角色' : '设为当前角色'),
                React.createElement('button', { style: styles.button, onClick: () => beginEdit(role) }, '编辑'),
                React.createElement('button', { style: styles.button, onClick: () => exportCard(role) }, '导出角色卡'),
                React.createElement('button', { style: styles.danger, onClick: () => setConfirmDelete(role.id) }, '移入回收站'),
              ),
              confirmDelete === role.id
                ? React.createElement('div', { style: styles.confirmBar },
                    React.createElement('span', null, `把「${role.name}」移入回收站？之后可以恢复。`),
                    React.createElement('button', { style: styles.danger, onClick: () => void remove(role) }, '移入回收站'),
                    React.createElement('button', { style: styles.button, onClick: () => setConfirmDelete('') }, '取消'),
                  )
                : null,
              )),
          trashedRoles.length > 0
            ? React.createElement('div', { style: { marginTop: '10px', borderTop: '1px dashed rgba(128,128,128,.35)', paddingTop: '8px' } },
                React.createElement('button', { style: styles.button, onClick: () => setShowTrash((prev) => !prev) }, `${showTrash ? '▾' : '▸'} 回收站（${trashedRoles.length}）`),
                showTrash
                  ? trashedRoles.map((role) => React.createElement('div', { key: role.id, style: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' } },
                      React.createElement('div', { style: styles.row },
                        React.createElement('span', { style: { opacity: 0.6 } }, `${role.emoji || '🎭'} ${role.name}`),
                        React.createElement('span', { style: { ...styles.hint, flex: 1 } }, role.id),
                        React.createElement('button', { style: styles.button, onClick: () => restore(role) }, '恢复'),
                        React.createElement('button', { style: styles.danger, onClick: () => setConfirmPurge(role.id) }, '永久删除'),
                      ),
                      confirmPurge === role.id
                        ? React.createElement('div', { style: styles.confirmBar },
                            React.createElement('span', null, `永久删除「${role.name}」？这一步不可撤销。`),
                            React.createElement('button', { style: styles.danger, onClick: () => void purge(role) }, '永久删除'),
                            React.createElement('button', { style: styles.button, onClick: () => setConfirmPurge('') }, '取消'),
                          )
                        : null,
                    ))
                  : null,
              )
            : null,
        ),
        // 编辑表单
        creating || editingId !== null || form.name !== '' || form.description !== ''
          ? React.createElement('div', { style: { ...styles.card, display: view === 'roles' ? 'flex' : 'none' } },
              React.createElement('div', { style: styles.title }, editingId ? '编辑角色卡' : '新建角色卡'),
              React.createElement('div', { style: styles.hint }, '不需要填写所有栏目，根据角色需要填写即可；不确定的内容可以先留空。'),
              React.createElement('div', { style: styles.groupTitle }, '基础信息'),
              React.createElement('div', { style: styles.row },
                React.createElement('span', { style: styles.labelWide }, '角色名称'),
                React.createElement('input', { style: styles.input, value: form.name, onChange: (e) => setField('name', e.target.value), placeholder: '角色名（必填）' }),
              ),
              React.createElement('div', { style: styles.row },
                React.createElement('span', { style: styles.labelWide }, '头像'),
                React.createElement('input', { style: { ...styles.input, flex: '0 1 110px', minWidth: '90px' }, value: form.emoji, onChange: (e) => setField('emoji', e.target.value), placeholder: '一个 emoji' }),
                EMOJI_CANDIDATES.map((emoji) => React.createElement('button', {
                  key: emoji,
                  style: form.emoji === emoji ? styles.emojiPickOn : styles.emojiPick,
                  onClick: () => setField('emoji', emoji),
                }, emoji)),
              ),
              React.createElement('div', { style: styles.row },
                React.createElement('span', { style: styles.labelWide }, '角色身份'),
                React.createElement('textarea', { style: styles.textareaLg, value: form.description, onChange: (e) => setField('description', e.target.value), placeholder: '一句话介绍这个角色是谁' }),
              ),
              React.createElement('div', { style: styles.groupTitle }, '角色设定'),
              React.createElement('div', { style: styles.row },
                React.createElement('span', { style: styles.labelWide }, '性格特征'),
                React.createElement('textarea', { style: styles.textareaLg, value: form.personality, onChange: (e) => setField('personality', e.target.value), placeholder: '核心性格与层次' }),
              ),
              React.createElement('div', { style: styles.row },
                React.createElement('span', { style: styles.labelWide }, '说话风格'),
                React.createElement('textarea', { style: styles.textareaLg, value: form.style, onChange: (e) => setField('style', e.target.value), placeholder: '说话风格、常用表达' }),
              ),
              React.createElement('div', { style: styles.row },
                React.createElement('span', { style: styles.labelWide }, '行为习惯'),
                React.createElement('textarea', { style: styles.textareaLg, value: form.behavior, onChange: (e) => setField('behavior', e.target.value), placeholder: '行为模式与互动方式' }),
              ),
              React.createElement('div', { style: styles.row },
                React.createElement('span', { style: styles.labelWide }, '开场白'),
                React.createElement('textarea', { style: styles.textarea, value: form.first_mes, onChange: (e) => setField('first_mes', e.target.value), placeholder: '首次问候，1-2 句' }),
              ),
              React.createElement('div', { style: styles.row },
                React.createElement('span', { style: styles.labelWide }, '对话示例'),
                React.createElement('textarea', { style: styles.textareaLg, value: form.mes_example, onChange: (e) => setField('mes_example', e.target.value), placeholder: '可选：一段典型对话' }),
              ),
              React.createElement('div', { style: styles.row },
                React.createElement('button', { style: styles.button, onClick: () => setAdvancedOpen((prev) => !prev) }, `${advancedOpen ? '▾' : '▸'} 高级设定`),
                React.createElement('span', { style: styles.hint }, '守则、场景、置顶指令'),
              ),
              advancedOpen
                ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                    React.createElement('div', { style: styles.row },
                      React.createElement('span', { style: styles.labelWide }, '行为规则'),
                      React.createElement('textarea', { style: styles.textareaLg, value: form.rules, onChange: (e) => setField('rules', e.target.value), placeholder: '该做与不该做的硬性规则' }),
                    ),
                    React.createElement('div', { style: styles.row },
                      React.createElement('span', { style: styles.labelWide }, '场景设定'),
                      React.createElement('textarea', { style: styles.textarea, value: form.scenario, onChange: (e) => setField('scenario', e.target.value), placeholder: '世界观与关系设定' }),
                    ),
                    React.createElement('div', { style: styles.row },
                      React.createElement('span', { style: styles.labelWide }, '额外指令'),
                      React.createElement('textarea', { style: styles.textareaLg, value: form.system_prompt, onChange: (e) => setField('system_prompt', e.target.value), placeholder: '原样注入角色设定最前面的指令块' }),
                    ),
                  )
                : null,
              React.createElement('div', { style: styles.row },
                React.createElement('button', { style: styles.buttonPrimary, onClick: save }, '保存'),
                React.createElement('button', { style: styles.button, onClick: () => { setEditingId(null); setCreating(false); setForm(EMPTY_FORM) } }, '取消'),
              ),
            )
          : null,
        // 预设策略
        React.createElement('div', { style: { ...styles.card, display: view === 'presets' ? 'flex' : 'none' } },
          React.createElement('div', { style: styles.row },
            React.createElement('span', { style: styles.title }, '各模式的角色使用方式'),
            React.createElement('button', { style: styles.button, title: '刷新 DSH 里现在所有的模式', onClick: () => { void store.load() } }, '刷新模式列表'),
            React.createElement('label', { style: { ...styles.hint, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }, title: '勾选后，被隐藏的模式会重新出现在列表里；隐藏本身不改变它的角色使用方式' },
              React.createElement('input', { type: 'checkbox', checked: showHidden, onChange: (e) => setShowHidden(e.target.checked) }),
              '显示已隐藏模式',
            ),
            React.createElement('label', { style: { ...styles.hint, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }, title: '在模式名后面显示内部 id，方便排障' },
              React.createElement('input', { type: 'checkbox', checked: value?.showPresetIds === true, onChange: (e) => void toggleShowIds(e.target.checked) }),
              '显示内部 ID',
            ),
          ),
          React.createElement('div', { style: styles.hint }, '这里的「模式」对应 DSH 的 Agent 预设，也就是新建会话时选择的聊天或工作方式，例如日常聊天、翻译、代码等。'),
          React.createElement('div', { style: styles.hint }, '未修改过的模式默认跟随当前角色，无需逐个设置。'),
          React.createElement('div', { style: { ...styles.row, marginTop: '8px' } },
            React.createElement('button', { style: styles.button, onClick: () => setShowAdmin((prev) => !prev) },
              showAdmin ? '▾ AI 的角色库管理权限' : '▸ AI 的角色库管理权限',
            ),
            showAdmin
              ? React.createElement('span', { style: styles.hint }, '控制哪些模式中的 AI 可以通过插件工具管理角色库')
              : React.createElement('span', { style: styles.hint }, toolAccess === 'managed' ? '当前：仅允许指定模式' : '当前：所有模式允许'),
          ),
          showAdmin
            ? React.createElement('div', {},
                React.createElement('div', { style: styles.row },
                  React.createElement('button', { style: toolAccess === 'open' ? styles.buttonPrimary : styles.button, onClick: () => setToolAccess('open') }, '所有模式允许'),
                  React.createElement('button', { style: toolAccess === 'managed' ? styles.buttonPrimary : styles.button, onClick: () => setToolAccess('managed') }, '仅允许指定模式'),
                ),
                React.createElement('div', { style: styles.hint }, toolAccess === 'managed'
                  ? '只有你授权的模式可以使用角色管理工具，其他模式不能执行受限制的管理操作。未授权的模式仍然可以查看角色信息、正常使用角色，但不能使用受限制的管理工具。此设置不影响你在这个页面手动编辑角色卡。'
                  : '各模式中的 AI 都可以使用角色管理工具。切换为「仅允许指定模式」后，只有你授权的模式可以执行这些操作。'),
                React.createElement('div', { style: styles.hint }, '例如，你可以允许日常聊天模式管理角色库，同时禁止翻译、写代码等模式修改角色卡，避免执行其他任务时意外更改角色设定。'),
              )
            : null,
          presets.length === 0
            ? React.createElement('div', { style: styles.hint }, allPresets.length === 0 ? '没有读到 Agent 列表（预设服务可能还没就绪）。' : '所有 Agent 都被隐藏了，勾上「显示隐藏项」可以找回来。')
            : presets.map((preset) => {
                const entry = policies.find((row) => row.presetId === preset.id)
                const fallback = value?.defaultPolicy === 'exclude' ? 'exclude' : 'inherit'
                const policy = entry?.policy === 'exclude' ? 'exclude' : entry?.policy === 'inherit' ? 'inherit' : fallback
                const isOver = dragOverId === preset.id && dragging !== null && dragging !== preset.id
                const showBefore = isOver && dropBefore
                const showAfter = isOver && !dropBefore
                return React.createElement('div', {
                  key: preset.id,
                  draggable: true,
                  onDragStart: () => setDragging(preset.id),
                  onDragOver: (e) => {
                    e.preventDefault()
                    const rect = e.currentTarget.getBoundingClientRect()
                    const before = e.clientY - rect.top < rect.height / 2
                    setDragOverId(preset.id)
                    setDropBefore(before)
                  },
                  onDragLeave: () => setDragOverId((prev) => (prev === preset.id ? null : prev)),
                  onDrop: (e) => {
                    e.preventDefault()
                    if (dragging !== null) movePreset(dragging, preset.id, dropBefore)
                    setDragging(null)
                    setDragOverId(null)
                  },
                  onDragEnd: () => { setDragging(null); setDragOverId(null) },
                  style: {
                    ...styles.card,
                    padding: '10px 12px',
                    cursor: 'grab',
                    opacity: dragging === preset.id ? 0.45 : 1,
                    transition: 'opacity .12s, box-shadow .12s',
                    // 落点指示条：蓝线画在卡片上/下边缘
                    boxShadow: showBefore
                      ? 'inset 0 3px 0 0 var(--dsw-specific-accent, #4d6bfe)'
                      : showAfter
                        ? 'inset 0 -3px 0 0 var(--dsw-specific-accent, #4d6bfe)'
                        : 'none',
                  },
                },
                  React.createElement('div', { style: styles.row },
                    React.createElement('span', { style: { ...styles.hint, cursor: 'grab' }, title: '拖动排序' }, '⠿'),
                    renamingId === preset.id
                      ? React.createElement('input', {
                          style: { ...styles.input, flex: '0 1 170px', minWidth: '130px' },
                          defaultValue: titleMap.get(preset.id) ?? presetDisplayName(preset),
                          autoFocus: true,
                          onKeyDown: (event) => {
                            if (event.key === 'Enter') event.currentTarget.blur()
                            if (event.key === 'Escape') {
                              cancelRenameRef.current = true
                              event.currentTarget.blur()
                            }
                          },
                          onBlur: (event) => {
                            if (cancelRenameRef.current) {
                              cancelRenameRef.current = false
                              setRenamingId('')
                              return
                            }
                            void renamePreset(preset.id, event.target.value)
                          },
                        })
                      : React.createElement('span', {
                          style: { ...styles.title, fontSize: '14px', cursor: 'pointer' },
                          title: '点击改名；留空恢复自动名字',
                          onClick: () => setRenamingId(preset.id),
                        }, titleMap.get(preset.id) || presetDisplayName(preset)),
                    value?.showPresetIds === true
                      ? React.createElement('span', { style: styles.hint }, preset.id)
                      : null,
                    entry === undefined
                      ? React.createElement('span', {
                          style: styles.badgeMuted,
                          title: '没有单独设置过，当前默认跟随当前角色。不想让这个模式使用角色，就点「单独设置」。',
                        }, '默认')
                      : null,
                    React.createElement('div', { style: styles.segmented },
                      React.createElement('button', {
                        style: policy === 'inherit' ? styles.segmentOn : styles.segment,
                        title: '使用角色库中当前选定的角色',
                        onClick: () => setPresetPolicy(preset.id, 'inherit'),
                      }, '跟随当前角色'),
                      React.createElement('button', {
                        style: policy === 'exclude' ? styles.segmentOn : styles.segment,
                        title: '不跟随当前角色，可为这个模式单独配置角色卡或提示词',
                        onClick: () => setPresetPolicy(preset.id, 'exclude', entry?.prompt ?? ''),
                      }, '单独设置'),
                    ),
                    React.createElement('div', { style: { ...styles.hint, flexBasis: '100%' } },
                      policy === 'inherit'
                        ? '使用角色库中选定的当前角色。更换当前角色后，此模式也会自动使用新角色。'
                        : '不使用角色库中的当前角色。可以为此模式单独配置专属角色卡或提示词。两者都留空时，不注入角色内容；如果同时填写，则仅使用专属角色卡，专属提示词不会叠加。',
                    ),
                    React.createElement('button', {
                      style: { ...styles.button, opacity: 0.7, fontSize: '12px' },
                      title: hiddenSet.has(preset.id) ? '让它重新出现在列表里' : '只从这个列表里收起，不改变它的角色使用方式',
                      onClick: () => setPresetHidden(preset.id, !hiddenSet.has(preset.id)),
                    }, hiddenSet.has(preset.id) ? '恢复显示' : '从列表隐藏'),
                    toolAccess === 'managed'
                      ? React.createElement('label', {
                          style: { ...styles.hint, display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer' },
                          title: '勾选后，这个模式中的模型可以管理角色卡；不勾只能查看',
                        },
                          React.createElement('input', {
                            type: 'checkbox',
                            checked: adminSet.has(preset.id),
                            onChange: (e) => setAdminPreset(preset.id, e.target.checked),
                          }),
                          '允许此模式使用角色管理工具',
                        )
                      : null,
                    policy === 'exclude'
                      ? React.createElement('button', {
                          style: expanded[preset.id] ? styles.buttonPrimary : styles.button,
                          title: '给这个模式单独配一张角色卡',
                          onClick: () => setExpanded((prev) => ({ ...prev, [preset.id]: !prev[preset.id] })),
                        }, '专属角色卡')
                      : null,
                  ),
                  policy === 'exclude' && expanded[preset.id] !== true
                    ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '6px' } },
                        React.createElement('span', { style: styles.label }, '专属提示词（可选）'),
                        React.createElement('textarea', {
                          style: { ...styles.textarea, minHeight: '44px' },
                          defaultValue: entry?.prompt ?? '',
                          placeholder: '填写仅供此模式使用的额外指令，例如翻译规则、输出格式或特殊行为要求。留空则不注入提示词。',
                          onBlur: (e) => {
                            void setPresetPolicy(preset.id, 'exclude', e.target.value)
                            setSavedPreset(preset.id)
                            setTimeout(() => setSavedPreset((prev) => (prev === preset.id ? '' : prev)), 1500)
                          },
                        }),
                        savedPreset === preset.id
                          ? React.createElement('span', { style: { ...styles.hint, fontSize: '12px', color: 'var(--dsw-specific-accent, #4d6bfe)', opacity: 0.9 } }, '已保存')
                          : null,
                      )
                    : null,
                  policy === 'exclude' && expanded[preset.id] === true
                    ? React.createElement('div', { style: { ...styles.card, marginTop: '8px', background: 'rgba(128,128,128,.06)' } },
                        React.createElement('div', { style: styles.hint }, '此模式的专属角色卡：在这里创建仅供当前模式使用的角色卡，不会影响角色库中的当前角色。'),
                        React.createElement('div', { style: styles.row },
                          React.createElement('span', { style: styles.labelWide }, '思考风格'),
                          React.createElement('div', { style: styles.segmented },
                            React.createElement('button', {
                              style: entry?.cardThinking === undefined ? styles.segmentOn : styles.segment,
                              title: '跟随「思考风格」里的全局设置',
                              onClick: () => setPresetCardThinking(preset.id, ''),
                            }, '跟随全局设置'),
                            React.createElement('button', {
                              style: entry?.cardThinking === 'neutral' ? styles.segmentOn : styles.segment,
                              onClick: () => setPresetCardThinking(preset.id, 'neutral'),
                            }, '中立思考'),
                            React.createElement('button', {
                              style: entry?.cardThinking === 'role' ? styles.segmentOn : styles.segment,
                              onClick: () => setPresetCardThinking(preset.id, 'role'),
                            }, '角色化思考'),
                          ),
                        ),
                        React.createElement('div', { style: styles.hint }, '此处的设置只对这张专属角色卡生效，不会修改全局思考风格。'),
                        cardEditing[preset.id] === true
                          ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                              ['name', 'emoji', 'description', 'personality', 'style', 'rules', 'behavior', 'scenario', 'first_mes', 'mes_example', 'system_prompt'].map((field) =>
                                React.createElement('div', { key: field, style: styles.row },
                                  React.createElement('span', { style: styles.label }, PRESET_FIELD_LABELS[field] ?? field),
                                  field === 'emoji'
                                    ? React.createElement('input', {
                                        style: styles.input,
                                        defaultValue: entry?.card?.[field] ?? '',
                                        placeholder: '一个 emoji',
                                        onBlur: (e) => { const next = { ...(entry?.card ?? {}), [field]: e.target.value }; void setPresetCard(preset.id, next) },
                                      })
                                    : React.createElement('textarea', {
                                        style: { ...styles.textarea, minHeight: '38px' },
                                        defaultValue: entry?.card?.[field] ?? '',
                                        onBlur: (e) => { const next = { ...(entry?.card ?? {}), [field]: e.target.value }; void setPresetCard(preset.id, next) },
                                      }),
                                ),
                              ),
                              React.createElement('div', { style: styles.row },
                                React.createElement('button', { style: styles.button, onClick: () => setPresetCard(preset.id, null) }, '清空专属角色卡'),
                                React.createElement('button', { style: styles.button, onClick: () => setCardEditing((prev) => ({ ...prev, [preset.id]: false })) }, '收起'),
                              ),
                            )
                          : React.createElement('div', { style: styles.row },
                              React.createElement('button', { style: styles.buttonPrimary, onClick: () => setCardEditing((prev) => ({ ...prev, [preset.id]: true })) },
                                entry?.card === undefined || entry?.card === null ? '设置专属角色卡' : '编辑专属角色卡'),
                              entry?.card === undefined || entry?.card === null
                                ? null
                                : React.createElement('span', { style: styles.badgeMuted }, '已配置'),
                            ),
                      )
                    : null,
                )
              }),
        ),
      )
    }
  },
})
