# dsh-persona-manager — 阶段 1 设计文档

> 状态：**设计评审中**，尚未编写插件代码。
> 目标环境：DeepSeek Harness **V0.2.2-rc.5** / Windows / profile `desktop`。
> 依据：原插件 `dsh-cosplay@0.5.1` 源码通读 + 运行时服务契约探查 + 2026-11-25 探针实测（见 §2.1）。

---

## 1. 结论摘要

| 问题 | 结论 | 依据 |
|---|---|---|
| 注入时能否拿到 Agent | **能**。`AssembleContext` 运行时含 `agent`，且 `scope === agent` | 探针实测 |
| Agent 上能否直接拿到 session | **能**。`agent.session` 可读，`agent.ctx` / `agent.dispatch` 也可读 | 探针实测 |
| 禁用后是否零注入 | **是**。变量返回 `''` → section 被 `filter(text.length>0)` 丢弃 → 最终 prompt 与未装插件 **SHA-256 完全一致** | 逐字节对照 |
| 是否需要 scoped shadow | **不需要**。保留为备用方案（已验证可用） | 探针实测 |
| preset 身份读取 | `presetForSession(session)` **已实测**：desktop 上返回 `cordis` 等稳定 id；与 `session.header.agentPreset` 可能不一致 | 阶段 2 实测（§4.3） |
| 对象配置能否清空 | **不能靠 `update`**：对象是递归合并，写 `{}` 删不掉键；清空只能用 `replace` | 阶段 2 实测 |

因此正式架构采用：**单一 variable provider 内部条件求值**，不改 section 结构、不写额外提示词、不依赖空白 section 覆盖。

---

## 2. 总体架构与模块划分

### 2.1 实测基线（本次探针数据，正式开发时作为回归基准）

环境：临时 `headless` profile（已删除）+ 本地 mock LLM（OpenAI 兼容），完整走真实请求链路，零 API 花费。

```
未装插件          2910 bytes  sha256 831cc6131f7b7a5c
插件 allow        2936 bytes  sha256 e11798c338583e02   (+ 1 空行 + 人格 marker)
插件 deny         2910 bytes  sha256 831cc6131f7b7a5c   ← 与未装插件完全相同
```

证据文件：`E:\AI\DSH工作区\probe-kit\captures\`

### 2.2 模块划分

```
dsh-persona-manager/
├─ package.json              # dsh.bundle / dsh.client 声明
├─ cordis.patch.yml          # bundle 自带的注册层：用 - insert: 声明 entry（id: persona-manager）
├─ LICENSE                   # MIT，保留 ZelinW1 原始版权 + 衍生说明
├─ README.md
├─ docs/
│  ├─ DESIGN.md              # 本文档
│  └─ MIGRATION.md
├─ src/
│  ├─ index.js               # 主机入口：Config、服务、Remote、provider、工具、skill
│  ├─ policy.js              # 纯函数：三态决策（可独立单测，零依赖）
│  ├─ store.js               # 纯函数：角色库 CRUD、SillyTavern v2 编解码
│  ├─ resolve.js             # Agent → preset 身份解析（含降级链）
│  ├─ migrate.js             # 从 dsh-cosplay 读取并转换（只读源）
│  ├─ skill.js               # 自然语言建卡 skill 内容
│  └─ client.js              # 设置页（React，经 slot 挂载）
└─ test/
   ├─ policy.test.mjs        # 三态优先级矩阵
   ├─ store.test.mjs         # v2 编解码 / 防御性解析
   └─ assemble.test.mjs      # 桩测：deny 时渲染为空串
```

**依赖原则**：仅使用 `@deepseek-ai/*` 的 peer 依赖（schemastery / cordis / dsh-system-prompt / dsh-tools / dsh-typert-protocol），不引入任何第三方库。

> **关于 YAML 解析**：DSH 安装目录内确实自带 `js-yaml` 与 `yaml`，但它们位于 DSH 自己的 `node_modules`，插件包按自身位置解析模块时**不保证能 import 到**。因此本插件**不把 YAML 解析作为承诺能力**；手动迁移走 SillyTavern V2 JSON（`JSON.parse`，零依赖），详见 §8.3。

### 2.3 独立命名空间（关键：与原插件同装不冲突）

| 项目 | 采用值 | 说明 |
|---|---|---|
| npm 包名 | `dsh-persona-manager` | |
| Loader entry id | `persona-manager` | 与原 `cosplay-core` 不冲突 |
| 主机服务名 | `personaManager` | 原为 `cosplay` |
| Typert Remote 命名空间 | `personaManager` | |
| 设置页 slot id | `persona-manager` | label「人格管理」 |
| 工具名 | `persona_show` / `persona_list` / `persona_switch` / `persona_upsert` / `persona_remove` | **不复用 `cosplay_*`**，避免同名注册失败 |
| Skill 名 | `persona-card-authoring` | 原为 `cosplay-card-authoring` |
| 日志前缀 | `[persona-manager]` | |

配置存储完全独立：只写自己的 Loader entry config，**不读不写**原插件的任何状态文件。

---

## 3. variable provider 注入流程

### 3.1 真实调用链（已实测）

```
每个模型步骤
  → agent-loop.preStep()
    → assembleContextFor(agent, signal)  →  { agent, scope: agent, signal, modelSelection, toolSet }
    → ctx.systemPrompt.assemble(context)
        → 逐层求值 variables（全局层 → scope 链，后者覆盖前者）
        → 收集 sections（全局 + scope 链，同名时 scope 覆盖全局）
        → waterfall 'system-prompt/assemble'
    → renderPrompt(assembly)
        → 每个 section 做 {{变量}} 插值
        → .filter(text => text.length > 0)      ← 空文本被丢弃
        → .join("\n\n")
```

本插件只注册：

```js
ctx.systemPrompt.variable('persona_manager_role', (context) => decide(context, readState()))
ctx.systemPrompt.section({ name: 'persona-manager-persona', order: 10250, text: '{{persona_manager_role}}' })
```

`order: 10250` 与 `dsh-cosplay` 相同（紧随内置 `DEPLOYMENT_PERSONA_SUFFIX = 10200`）。两个插件同时启用时该位置会出现两段，可接受；建议用户二选一。

### 3.2 求值约定

- provider **必须是同步纯函数**：不做 IO、不发网络请求、不 await。
- 每次组装求值一次；同一 turn 内可能多次（每个 step 一次）。
- 返回值 `undefined` 会让引用该变量的 section **抛错**，因此**永远返回字符串**（禁用时返回 `''`）。
- 任何内部异常都必须被捕获并降级为 `''` + 限流日志，绝不能让组装失败。

---

## 4. Agent 身份识别与 preset ID 获取

### 4.1 解析链（三级降级）

```js
// resolve.js
export const UNDETERMINED = Symbol('undetermined')
export const NO_PRESET = '(no-preset)'   // 已知"没有 preset"，是正常状态

export function resolvePresetId(ctx, agent) {
  const session = agent?.session
  if (session === undefined || session === null) return UNDETERMINED

  const registry = ctx.get('agentPresets')
  if (registry !== undefined) {
    try {
      const id = registry.presetForSession(session)   // 读 session 投影，含历史选择
      return id ?? NO_PRESET
    } catch {
      // 落到下面的 header 兜底，不要直接判失败
    }
  }

  // 兜底：SessionHeader 在会话创建时写入，字段稳定
  try {
    const id = session.header?.agentPreset
    return typeof id === 'string' && id.length > 0 ? id : NO_PRESET
  } catch {
    return UNDETERMINED
  }
}
```

| 返回值 | 含义 | 处理 |
|---|---|---|
| `'daily-chat'` 等字符串 | 识别成功 | 进入三态判断 |
| `NO_PRESET` | 该会话确实没有 preset（例如 standard / 无 preset 模式） | **视为独立身份**，参与三态配置 |
| `UNDETERMINED` | 无法识别（服务缺失 + header 不可读） | **不注入** + 诊断日志（按你的要求取安全默认） |

### 4.2 稳定性论证

- preset id 来自 YAML 声明，与显示名无关；**改名不影响 id**（满足「Agent 改名后配置仍有效」）。
- preset 被删除后，`presetForSession` 仍返回历史记录（官方描述：including selections no longer in the roster）。这类条目的策略配置保留，UI 标记「已失效」。
- 子代理：`composeFrom(ctx, parent)` 继承父预设，因此子代理天然沿用父级的排除策略。
- **不使用** Agent 名称、会话标题、模型名代替 id —— 明确禁止。

### 4.3 实测状态（阶段 2 已更新）

| 项 | 状态 | 依据 |
|---|---|---|
| `presetForSession()` 在 desktop 的返回值 | **已实测**：返回 `cordis` 等稳定 id | STAGE2-PROBE §9.3 |
| `session.header.agentPreset` 字段值 | **已实测**：返回 `daily-chat`，**与 `presetForSession()` 不一致** | 同上 |
| 二者谁是"权威" | **推断，未证**：观察到 `presetForSession` 跟随当前选择，header 是创建时记录；但未做"同会话切 preset 后两者联合变化"的实验 | 待下次重启窗口 |
| 身份解析对无 agent 请求的行为 | **已实测**：存在 `contextKeys:["scope","signal"]` 的路径，无 agent → 必须跳过 | §9.3 |
| `composedPreset(ctx)` 兜底 | 未测 | — |

> 结论：主用 `presetForSession()`、`header` 兜底的设计保留，但**不宣称 header 一定是旧快照**——那只是一次观察到的现象。若二者长期不一致，阶段 3 需要决定是否在 UI 上提示。

---

## 5. 配置数据结构

### 5.1 存储位置

- 落在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 里 `- id: persona-manager` 的 `config` 段。
- 全部字段 **volatile**。注意：**volatile 不等于“不保存”**，它表示“字段以稳定引用形式暴露 + 仅因这些字段变化时 Loader 更新引用而不重新挂载插件”，配置本身仍持久化在 profile 配置里。

**这一行的来源（阶段 2 实测，重要）**：

| 阶段 | patch 内容 |
|---|---|
| 安装后 | 只有 `- insert: [ {id: persona-manager, name: dsh-persona-manager} ]` |
| 首次写入配置后 | configEditor 新建一条**顶层** `- id: persona-manager` 行承载 config |
| 之后 | 配置更新写在那条顶层行上 |

`configEditor.edit` 的匹配条件是「非 insert 的顶层行」，所以在 insert 里声明的插件，配置必然被写成第二条顶层行。这与原插件 `dsh-cosplay` 完全一致——它同样用 bundle 内的 `insert:` 注册，profile patch 里那条 `- id: cosplay-core` 就是 configEditor 写出来的。

**推论**：注册方式（insert 还是 bundle）**不改变** config 落盘形态；bundle 化的收益是"包可发布、可版本化、profile patch 少一段 insert"，**不是**"避免重复条目"。上一版本里"bundle 更干净"的说法已撤回。

**卸载含义**：卸载器必须同时删除 ①模块目录 ②insert 段 ③configEditor 新建的顶层 config 行。

#### 5.1.1 读取契约（强制）

**所有 volatile 字段必须每次通过 `.get()` 解包，禁止在 `apply()` 初始化时解包一次后长期缓存普通值。**

```js
// 正确：每次求值都重新读引用
function readState(config) {
  return {
    enabled: config.enabled.get(),
    thinkingStyle: config.thinkingStyle.get(),
    defaultPolicy: config.defaultPolicy.get(),
    activeRoleId: config.activeRoleId.get(),
    roles: config.roles.get(),
    agentPolicies: config.agentPolicies.get(),
    migration: config.migration.get(),
  }
}

// provider 内部
const state = readState(config)   // 每步一次，不缓存跨步
```

```js
// 错误：启动时快照一次，设置页改了值但 provider 仍读旧值
const state = readState(config)   // ❌ 在 apply() 顶层执行
ctx.systemPrompt.variable('…', () => decide(state))
```

说明：每步重读 `.get()` 的作用是**避免长期持有旧快照**，而不是保证“下一模型步骤必然拿到新值”。引用替换的时序由 Loader 决定，**是否在下一模型步骤前完成，属于阶段 2 的实测验收内容**（测试 13），本文档不作时序承诺。

#### 5.1.2 不可变快照（强制）

**无论 DSH 运行时是否对返回值实施递归冻结，插件一律将 `.get()` 返回的对象和数组视为不可变快照。** 禁止原地修改，所有更新通过生成新对象/新数组完成。

**写入语义（阶段 2 实测确认，强制）**：

| 字段类型 | API | 行为 |
|---|---|---|
| 标量 / 数组 | `ctx.settings.update` | 整体替换 |
| 普通对象 | `ctx.settings.update` | **递归合并**，写 `{}` 删不掉任何键 |
| 普通对象（需要清空） | `ctx.settings.replace` | merge 到 inherited，可清空；但 patch 里可能留下 `xxx: {}` |

因此：**对象字段需要"清空/重置"时必须用 `replace`，不能用 `update`**；数组不需要。对象字段一旦写入某个键，`update` 永远删不掉它。

```js
// 正确：生成新数组后提交
const next = state.roles.map((r) => (r.id === id ? { ...r, name: '新名字' } : r))
await ctx.settings.update(ENTRY_ID, { roles: next })

// 错误：直接改快照内部元素
state.roles[0].name = '新名字'   // ❌ 静默失效或被拒绝
```

所有 CRUD（角色增删改、批量策略、恢复默认）统一走“读 → 生成新值 → 整字段提交”。

#### 5.1.3 更新链路

```
UI / 工具
  → ctx.settings.update(ENTRY_ID, patch)
    → settings.write()
      → configEditor.edit(entry, …)          ← 持久化到 profile 配置，走正常 Loader 路径
      → Loader 校验 volatile 字段并更新运行时引用
  → provider 在下一次 assemble 时通过 .get() 读到新值
```

该更新路径**设计上**不需要触发插件重载或重建会话。配置变更何时反映到 provider 的 `.get()` 读取结果，**以阶段 2 的实际测试为准**；在验证完成前，不承诺“下一模型步骤必然生效”。

**验证状态**：`settings.update → configEditor.edit` 的调用关系已由 0.2.2-rc.5 源码确认（`dsh-settings/lib/index.js` 的 `write()`）；“整条链路在第三方插件里实际跑通、且写入确实落到 profile 文件”**尚未实测**，列入阶段 2 首日验证项。文档不把它标为已确认。

#### 5.1.4 失败语义

- 更新失败（校验失败、entry 不可配置、revision 冲突）：**旧配置继续生效**，异常抛给调用方，UI 显示错误，不做静默吞没。
- 单次更新只提交一个完整 patch，不产生半成品状态。

### 5.2 Schema

```js
const RoleCardSchema = z.object({
  id: z.string().required(),
  name: z.string().required(),
  emoji: z.string().default(''),
  // SillyTavern v2 标准字段
  description: z.string().default(''),
  personality: z.string().default(''),
  scenario: z.string().default(''),
  first_mes: z.string().default(''),
  mes_example: z.string().default(''),
  system_prompt: z.string().default(''),
  post_history_instructions: z.string().default(''),
  creator_notes: z.string().default(''),
  character_version: z.string().default(''),
  creator: z.string().default(''),
  tags: z.array(z.string()).default([]),
  // 插件扩展字段（导出时归入 extensions.dshCosplayManager）
  style: z.string().default(''),
  rules: z.string().default(''),
  behavior: z.string().default(''),
  // 未知扩展字段的保留容器（见 §5.2.1 / §8.4）。
  // 用字符串存 JSON 而不是嵌套对象：对象字段在 update 下是递归合并、无法清空（阶段 2 实测）。
  // 格式固定为 {"v2":{...},"internal":{...}}，缺失层用空对象；解析失败视为空对象并记日志。
  // 注意：**不加 .volatile()**。volatile 的语义是对 Config 顶层字段生效，
  // 嵌套在数组元素（roles[]）里的行为未实测，不能想当然标上。
  extensionsRaw: z.string().default(''),
})

const AgentPolicySchema = z.object({
  presetId: z.string().required(),
  policy: z.union(['inherit', 'exclude']).required(),   // 只存显式覆盖，不存 'default'
})

export const Config = z.object({
  enabled: z.boolean().default(false).volatile(),

  thinkingStyle: z.union(['neutral', 'role']).default('neutral').volatile(),

  // 全局默认继承策略：新 Agent / 未单独设置的 Agent 按此处理
  defaultPolicy: z.union(['inherit', 'exclude']).default('inherit').volatile(),

  activeRoleId: z.string().default('').volatile(),

  roles: z.array(RoleCardSchema).default([]).volatile(),

  // 稀疏存储：只有显式设为 inherit/exclude 的 preset 才出现在这里
  agentPolicies: z.array(AgentPolicySchema).default([]).volatile(),

  // 迁移审计记录（只读展示，不参与决策）
  migration: z.object({
    from: z.string().default(''),
    version: z.string().default(''),
    at: z.string().default(''),
  }).default({}).volatile(),
})
```

#### 5.2.1 内部结构 vs SillyTavern V2 导出结构

三层结构必须明确区分，否则扩展字段会丢失：

| 层 | 结构 | 说明 |
|---|---|---|
| 插件内部存储 | `{ id, name, emoji, style, rules, behavior, description, … }` 扁平字段 | 便于编辑和 schema 校验 |
| V2 导出 | `{ spec:'chara_card_v2', spec_version:'2.0', data: { …标准字段, extensions: { dshCosplayManager: { id, emoji, style, rules, behavior }, …其他扩展原样保留 } } }` | 扩展字段归入 `extensions` |
| V2 导入 | 反向：标准字段回填顶层；`extensions.dshCosplayManager` **优先**，取不到则回退 `extensions.dshCosplay`；**未识别的扩展键原样保留**，两层都塞进同一个 `extensionsRaw` **JSON 字符串**（见下方格式），导出时各回原位 | 保证无损 |

**`extensionsRaw` 的存储格式（字符串方案）**

内部是**一个字符串字段**，内容是 JSON：

```json
{"v2":{...V2 data.extensions 里的未知键...},"internal":{...角色卡对象自身的未知顶层字段...}}
```

- 读取：`JSON.parse`，失败或非对象 → 当作 `{"v2":{},"internal":{}}` 并记日志，不抛错、不阻断注入。
- 写入：始终写完整 JSON，两个键都补齐（缺失补 `{}`）。
- **两层不得混装**：`v2` 的键来自 V2 的 `extensions`，`internal` 的键来自角色卡对象顶层。混装会导致 round-trip 时字段位移。

**已知边界（测试已固定，不是"全部无损"）**：

| 情况 | 行为 |
|---|---|
| `extensions` 顶层键与插件块字段同名（如都有 `style`） | 两者并存：内部字段取插件块，`v2` 层保留 extensions 原值 |
| 新旧插件块并存 | 新块优先；**旧块逐项并入 `v2`**（同名键保留先出现的值），不保留"这些键来自旧块"的层级 |
| 插件块不是对象（字符串/数字/数组） | 视为损坏，忽略该块；其他扩展键不受影响 |

明确约定：

1. `style` / `rules` / `behavior` 在内部是**顶层字段**；导出时写入 `extensions.dshCosplayManager`；导入时从两个旧/新键读取。
2. `emoji` 同理（内部顶层，导出进扩展块）。
3. **未知扩展字段不得丢弃**：V2 扩展里的未知键进 `extensionsRaw.v2`，角色卡对象自身的未知顶层字段进 `extensionsRaw.internal`；导出时各自回到原位，再写入本插件自己的键（同名时本插件优先）。
4. 导出只写 `dshCosplayManager`，**不写** `dshCosplay`（避免分叉）；但导入双读。

### 5.3 为什么不复用原插件存储

| 维度 | 原插件 | 新插件 |
|---|---|---|
| entry id | `cosplay-core` | `persona-manager` |
| 服务名 | `cosplay` | `personaManager` |
| 角色卡字段 | `extensions.dshCosplay` | `extensions.dshCosplayManager`（导入时兼容读取旧键） |
| 状态位置 | 各自 entry 的 config | 各自 entry 的 config |

两者可同时启用而不互相覆盖。**迁移只读原配置，从不写回。**

---

## 6. 三态继承策略及优先级

### 6.1 三态定义

| 存储值 | UI 文案 | 行为 |
|---|---|---|
| 不配置（缺省） | 默认 | 遵循 `defaultPolicy` |
| `inherit` | 继承 | 无视 `defaultPolicy`，注入 |
| `exclude` | 排除 | 无视 `defaultPolicy`，不注入 |

### 6.2 决策顺序（自上而下，先命中先返回）

```
1. state.enabled === false            → 不注入（全局总闸）
2. presetId === UNDETERMINED          → 不注入 + 诊断日志（安全默认）
3. 同一 presetId 出现多条显式条目      → 不注入（配置异常，保守处理）
4. agentPolicies[presetId] === 'exclude' → 不注入
5. agentPolicies[presetId] === 'inherit' → 注入
6. 其余（含 NO_PRESET、新 preset、已删除 preset）
   → defaultPolicy === 'inherit' ? 注入 : 不注入
```

> 第 3 条的实现依据见 `policy.js`：重复条目属于配置异常，宁可漏注入也不误注入，`reason` 会带出 `duplicate-entry` 与 `duplicateCount`。

### 6.3 关键行为保证

- **修改全局默认策略不会覆盖手动设置**：因为手动设置是显式条目，步骤 3/4 先命中。
- **恢复默认** = 删除该条 `agentPolicies` 记录，而不是写入 `'default'` 字面量（稀疏存储，避免枚举污染）。
- **新 preset** 首次出现时无条目 → 走 `defaultPolicy`，用户无需任何操作。
- **批量操作** 只是批量增删条目，语义与单条一致。

### 6.4 纯函数接口（便于单测）

```js
// policy.js
export function decideInheritance({ enabled, presetId, entries, defaultPolicy }) {
  // returns {
  //   inherit: boolean,
  //   reason: 'disabled' | 'undetermined' | 'duplicate-entry'
  //         | 'explicit-exclude' | 'explicit-inherit'
  //         | 'default-inherit' | 'default-exclude',
  //   duplicateCount?: number   // 仅 duplicate-entry 时出现
  // }
}
```

`reason` 用于 UI 的「当前有效继承状态」列与诊断日志，不使用布尔值糊过去。已由 `test/policy.test.mjs` 的 13 个用例覆盖。

---

## 7. 多 Profile 隔离与持久化

| 要求 | 方案 |
|---|---|
| 配置持久化 | 写 profile 的 `cordis.patch.yml`（Loader 持久层），非内存 |
| 重启不丢 | 同上；插件启动只读 |
| Profile 隔离 | 每个 profile 独立目录与独立 patch 文件，天然隔离；不写全局共享文件 |
| 角色卡与 Agent 配置分离管理 | 同一 entry config 内的不同字段；代码层 `store.js`（角色库）与 `policy.js`（策略）互不依赖 |
| 备份/回滚 | 备份单个 `cordis.patch.yml` 即可；README 给出路径 |
| 升级不覆盖用户数据 | 数据在 profile 层，插件包更新不触碰 profile 配置 |
| 写入原子性 | 单次 `settings.update` 提交完整 patch；失败不落半成品 |

---

## 8. 原插件迁移方案

### 8.1 原则

- **只读源，绝不写回**；不修改、不删除 `dsh-cosplay`。
- 显式触发（设置页按钮），不自动执行。
- 先预览后确认；失败时零副作用。
- 迁移后两个插件可并存，用户自行决定是否停用原插件。

### 8.2 数据源

`$DSH_HOME/profiles/desktop/cordis.patch.yml` 中 `- id: cosplay-core` 的 `config`：

```yaml
- id: cosplay-core
  name: dsh-cosplay
  config:
    enabled: true
    thinkingStyle: role
    activeRole: role-example-002
    roles: [ ...13 个标准字段 + style/rules/behavior... ]
```

已确认实际字段完整（当前有 2 个角色：`blue-fat-whale`、`role-example-002`）。

### 8.3 读取方式

#### 方案 A：`configEditor` 只读（首选，待实测）

```js
const editor = ctx.get('configEditor')
const row = editor.configuration().find((r) => r.entry.options.id === 'cosplay-core')
const raw = row?.override      // profile patch 里用户写入的原始 config
```

**`override` 的身份边界（重要）**：它是**用户 patch 覆盖层**，不是"该 entry 的完整有效配置"。若某字段来自继承层（bundle 默认值）而未出现在用户 patch 中，`override` 里就没有它。

因此迁移读取遵循：

1. 以 `override` 为主要来源（用户数据几乎都在这里）。
2. 需要的字段在 `override` 中缺失时，**不得直接当作空值覆盖**，必须先查 `row.inherited` 是否提供该字段。
3. 两层都没有 → 视为真实缺失，在预览报告中**明确标注**，由用户决定（不自动填默认值）。
4. 现有 desktop 配置中 `cosplay-core` 的 `roles` / `activeRole` / `thinkingStyle` 均写在用户 patch 内，因此本次迁移大概率只走第 1 步；上面的规则是为未来原插件升级或配置下沉预留的安全边界。

源码依据（0.2.2-rc.5）：

- `configuration()` 返回 `{ entry, inherited, override }`；
- `override` 取自 `loaded.patches.findLast(row => row.id === entryId && row.config !== undefined)?.config`，即**用户在 `cordis.patch.yml` 里写的原始 config**，`structuredClone` 后返回，不经表单投影过滤；
- `entries()` 只返回 `parent…id === "include"` 且 profile id 唯一的条目 —— `cosplay-core` 位于 profile 的 include 层，理应命中。

**仍未实测**：第三方插件调用 `ctx.get('configEditor')` 是否被允许、`configuration()` 是否对所有 entry 返回完整 `roles`（含 13 个字段与扩展），以及是否存在脱敏/白名单。阶段 2 第一件事验证，验证内容：

1. 能否拿到 `cosplay-core` 条目；
2. `override.roles` 是否为完整数组（逐字段比对，而非只看长度）；
3. 扩展字段（`style`/`rules`/`behavior`/任何未知键）是否原样存在；
4. 只读调用是否产生任何持久化副作用（应为无）。

**如果读不到：不使用绕过权限、直接扫描其他插件内部状态或读取插件私有存储的做法。** 降级到方案 B/C。

#### 方案 B：SillyTavern V2 JSON 批量导入（正式支持，不是临时补丁）

用户在**原插件设置页**用其自带的「导出」按钮，把每张角色卡导出为 `chara_card_v2` JSON，然后在新插件里批量导入（支持多选文件）。

- 零解析依赖（`JSON.parse`）
- 语义清晰，走的是公开格式
- 原插件导出的是完整 v2 卡（含 `extensions.dshCosplay`），能保住扩展字段
- 可见、可校验、可重试

**接线状态（2026-11-26）**：

| 能力 | 工具 | 状态 |
|---|---|---|
| 角色卡导入 | `persona_import_v2` | 已实现（含 `saved` 字段，未保存时写入次数为 0） |
| 迁移预览 | `persona_migrate_preview` | 已实现，返回 `report` + `snapshot`，不写入 |
| 迁移提交 | `persona_migrate_apply` | 已实现，校验 `snapshot` 后一次写入 |

> 三者都经过工具级单测（含"不该写时 write 调用 0 次"断言），但**尚未在真实 DSH 运行时验证**。

#### 方案 C：手工粘贴 config（仅接受 JSON，不接受 YAML）

设置页提供文本框，接受用户从 `cordis.patch.yml` 中**只取出 `- id: cosplay-core` 节点的 `config:` 部分**并自行转换为 JSON 后的内容。

安全与范围限制（强制）：

| 限制 | 说明 |
|---|---|
| 只解析 JSON | `JSON.parse`，不引入任何 YAML 解析器 |
| 不执行任何表达式 | 明确拒绝 `!!js`、`!js`、自定义 tag；JSON 本身无执行语义 |
| 顶层配置只接受白名单字段 | 仅 `{ roles, activeRole, thinkingStyle, enabled }`；其余顶层键忽略并记入预览报告 |
| **角色卡内部未知字段不得静默丢弃** | 见下方专项规则 |
| 大小上限 | 单次导入 ≤ 5 MB，roles ≤ 500 条 |
| 失败零副作用 | 解析或校验失败整体放弃，不写入 |

**角色卡内部未知字段的专项规则（与 §5.2.1 的无损承诺一致）**

顶层白名单**不适用于角色卡内部**。对 `roles[]` 的每一项：

1. 已知字段 → 正常映射为内部 `RoleCard`。
2. 未知字段（如 `customField`）→ **保留**在 `extensionsRaw.internal`，导出时原样还原到角色卡对象上（而不是塞进 V2 的 `extensions`）。
3. 无法安全保留的情况（类型不是 JSON 值、与其他字段冲突、体积超限）→ **在预览阶段明确列出并拒绝该卡**，提示用户先手动处理；**绝不允许静默丢弃**。
4. 预览报告必须逐卡显示：将导入的已知字段数、将保留的未知字段名、被拒绝的卡及原因。

> 理由：现有两张角色卡已经在实际使用，任何静默丢字段都会在事后才被发现。

> **明确不承诺 YAML 解析。** 若后续确有必要，则要求：优先尝试 `import('js-yaml')` 并在不可用时降级；解析只使用 `json` schema（禁止 `!!js` 等可执行 tag）；解析结果在写入前做 schema 校验。此路线列为**可选增强，不属于阶段 2 范围**。

> **`extensionsRaw` 的实现定型（阶段 2 实测）**：改用 `z.string()` 存 JSON 文本。实测依据（STAGE2-PROBE §9.9）：
> 1. 字符串 volatile 字段写入后读回 90 字符样本，含中文、双引号、反斜杠、嵌套结构，**逐字节一致**；
> 2. YAML 会把长 JSON 字符串折行，所以原文不会在 patch 里连续出现，但语义不变；
> 3. 对象型字段（`z.any()`）在 `update` 下是递归合并、无法清空，不适合作为动态容器。
>
> 读写约定：内部统一 `JSON.parse` / `JSON.stringify`，解析失败视为空对象并记日志（不抛错、不阻断注入）。



### 8.4 字段映射

| 原插件字段 | 新插件字段 | 说明 |
|---|---|---|
| `roles[]` | `roles[]` | 逐字段搬运；`style`/`rules`/`behavior`/`emoji` 落顶层；其余标准字段同名 |
| `roles[].extensions` 中未识别的键 | `extensionsRaw` 的 `v2` 键 | **原样保留**，导出时放回 V2 的 `extensions` |
| 角色卡对象上的未知顶层字段 | `extensionsRaw` 的 `internal` 键 | **原样保留**，导出时放回角色卡对象本身，**不放** `extensions` |
| `activeRole` | `activeRoleId` | 目标 id 不存在则置空 |
| `thinkingStyle` | `thinkingStyle` | 枚举一致 |
| `enabled` | `enabled` | **默认不导入**，由用户显式勾选（避免迁移瞬间开始注入） |
| `extensions.dshCosplay` | 读取后并入 `extensionsRaw.v2` + 已知键 | 导入双读，导出只写 `dshCosplayManager` |

**`extensionsRaw` 的层级约定（必须区分来源，不能混装）**

`extensionsRaw` 是**一个 JSON 字符串**，内部两个固定键：

| JSON 内的键 | 来源 | 导出去向 |
|---|---|---|
| `v2` | V2 JSON 的 `data.extensions` 里未识别的键 | 回到 `data.extensions` |
| `internal` | 角色卡**对象本身**的未识别顶层字段（原插件 config 里的自定义键、粘贴 JSON 里的 `customField`） | 回到角色卡对象顶层 |

禁止把两类未知数据合并进同一个键——否则导出时会把内部字段错放进 `extensions`，或反之，导致 round-trip 位移。读写的标准形态是 `{"v2":{},"internal":{}}`，缺失的键补空对象。

### 8.5 去重与冲突

- 以 `role.id` 为键：目标已存在同 id → 保留本地版本，跳过并计入报告。
- 名称相同但 id 不同 → 视为新角色导入。
- 迁移结束展示：新增 N / 跳过 M / 失败 K + 每条原因。

**报告结构（`buildMigrationResult` 的输出契约）**：

```js
report = {
  added: string[],                  // 新导入的 role id
  kept: string[],                   // 本地已存在、按“本地优先”保留的 id
  skipped: Array<{                  // 被跳过的条目
    index: number,
    id?: string,
    reason: 'invalid-card' | 'missing-id' | 'duplicate-id' | 'parse-error',
  }>,
  warnings: Array<{                 // 字段级改动，供预览逐卡展示（§8.3 C 第 4 条）
    index: number,
    id?: string,
    field: string,
    detail: string,
  }>,
  activeRoleId: string | null,      // 最终生效的当前角色（不存在则为 null）
  activeRoleSource: 'source' | 'local' | 'none',
  importedEnabled: false,           // 恒为 false：enabled 默认不迁移
  sourceVersion: string,            // 例如 '0.5.1'
}
```

预览与提交使用**同一个 report**：界面上看到的就是会写入的。
- 写入 `migration = { from: 'dsh-cosplay', version: '0.5.1', at: ISO 时间 }`。

### 8.6 失败处理

- JSON 解析失败、字段类型异常 → 全量放弃，不写任何数据，返回中文错误说明。
- 单张角色卡异常（缺 `id`/`name`）→ 跳过该条并记录，不影响其余（`normalizeState` 同款防御）。
- 读取源配置失败 → 直接报错并给出三种读取方式，不猜测、不部分导入。

### 8.7 原子性（强制）

**一次迁移只提交一次配置更新。**

**预览 → 提交的绑定（阶段调整，防止"预览 A 提交 B"）**：

- `persona_migrate_preview` 计算完整待提交 patch，存进插件内的预览表，返回一次性 `token`；
- `persona_migrate_apply` **只接受 token**，写入**预览时算好的 patch**，不重算；
- **token 在第一次 `await` 之前同步消费**（先 `delete` 再写），因此并发两次提交最多成功一次；
- 状态校验用**完整稳定序列化快照**直接比较，不是哈希——32 位哈希 + 长度会碰撞（同长度的 `Aa`/`BB` 就可能相同），不能作为一致性证明；快照覆盖 `roles`/`activeRoleId`/`thinkingStyle`/`agentPolicies`/`migration`；
- 保存的 patch 做深拷贝，不引用之后可能被修改的对象；
- 任何失败（状态变化、写入异常）都**不复活 token**，要求重新读取状态并预览。

**并发边界（明确不承诺）**：

- 插件内**对写工具做了串行化**（`persona_switch/upsert/remove/import_v2/migrate_apply` 排队执行「读取→校验→写入」），因此并发调用不会互相覆盖；
- 但这只覆盖**经本插件**的写入：外部工具、UI 直接编辑、另一个插件写同一配置都不受保护；
- 迁移的快照比较到 `write` 之间仍有窗口，`settings.update` 没有 CAS/事务接口；
- 因此只适用于单用户、单会话的常规操作，**不承诺**抵御外部并发写入。

```js
// 正确：先算完整结果，再一次性提交
const next = buildMigrationResult(state, source)   // { roles, activeRoleId, thinkingStyle, migration }
await ctx.settings.update(ENTRY_ID, next)          // 单次调用

// 错误：逐条写入
for (const card of cards) await ctx.settings.update(ENTRY_ID, { roles: [...] })  // ❌
```

- 合并后的 `roles`、`activeRoleId`、`thinkingStyle`、`migration` 必须**在同一个 patch 内**提交。
- 解析、校验、去重任一步失败 → **不调用更新接口**，保持迁移前状态。
- 迁移预览与实际提交使用**同一套纯函数**（`buildMigrationResult`），保证“看到的就是会写入的”。
- **API 选择**：`roles` 是数组、其余是标量/对象浅层字段，走 `update` 即整体替换语义，不需要 `replace`。若将来 `migration` 变成需要重置的嵌套对象，才改用 `replace`（见 §5.1.2）。

**两层原子性必须分开表述**

| 层 | 内容 | 由谁保证 | 状态 |
|---|---|---|---|
| 应用层原子性 | 全部解析、校验、去重完成后，只调用**一次** `settings.update`；失败路径不触碰配置 | **插件自身保证** | 设计已定，可实现 |
| 持久化事务原子性 | 底层写盘失败时，profile 配置不会出现部分写入 | **依赖 DSH 的写入实现** | **未验证**，由阶段 2 的故障注入测试确认 |

源码只证明存在一次 `configEditor.edit` 调用，**不等于**底层文件写入具备事务语义。因此文档承诺的上限是“应用层单次提交 + 失败不调用”，不承诺“磁盘层面的严格事务”。若故障注入发现底层写入可能产生部分状态，则补充：写入前备份该 entry 的 config，失败时以备份回写（阶段 2 视测试结果决定是否必要）。

### 8.8 Round-trip 测试（强制）

新增单测：**导入 → 导出 → 再导入**，逐字段比对。

```
原始 v2 JSON（含标准字段 + extensions.dshCosplay + 一个未知扩展键 foo:bar）
  → import → 内部 RoleCard
  → export → 新 v2 JSON
  → 断言：
      · 全部标准字段与原始一致
      · extensions.dshCosplayManager 含 id/emoji/style/rules/behavior 且值一致
      · extensions.foo === 'bar'（未知扩展未被丢弃）
      · 再 import 一次，得到的内部对象与首次完全相等
```

这项测试是「迁移无损」的机器证据，阶段 3 与阶段 5 各跑一次。

---

## 9. 设置界面设计

沿用原插件的技术路径：`settings.section` slot + Typert Remote 数据通道（`strict` codec），React 渲染。

### 9.1 A. 全局设置

```
[✓] 启用全局人格
当前角色：🐋 蓝色大肥鱼（下拉切换）
思考风格：( ) 中立  (•) 角色化
默认继承策略：(•) 新 Agent 默认继承  ( ) 新 Agent 默认排除
```

### 9.2 B. Agent 管理

```
搜索：[______________]     批量：[设为继承 ▾] [设为排除] [恢复默认]

┌──────────────────────────────────────────────────────────────┐
│ ☐ 显示名 / preset id           设置      当前有效状态         │
├──────────────────────────────────────────────────────────────┤
│ ☐ 日常聊天  daily-chat        [默认▾]   ✓ 继承（跟随默认）    │
│ ☐ 示例字幕  subtitle-preset…   [排除▾]   ✗ 排除（手动）        │
│ ☐ 示例翻译  translation-preset…  [排除▾]   ✗ 排除（手动）        │
│ ☐ 提示词大师  illustrious…    [默认▾]   ✓ 继承（跟随默认）    │
│ ☐ （无预设）  (no-preset)     [默认▾]   ✓ 继承（跟随默认）    │
│ ☐ 已删除的预设 old-xxx        [排除▾]   ✗ 排除（已失效）      │
└──────────────────────────────────────────────────────────────┘
```

- 「当前有效状态」列展示 `policy.decideInheritance()` 的 `reason`，不是重复显示设置值。
- preset id 默认折叠，点击展开/复制。
- 数据来源：`agentPresets.list()`（异步，经 Remote）+ 本地 `agentPolicies`。
- 已失效条目（配置有、清单无）灰色显示并提供「清理」。
- 变更即时生效，页面提示「下一次模型请求生效，无需重启或重建会话」。

### 9.3 C. 角色卡管理

完整保留原插件体验：列表、当前角色标记、编辑（13 个字段）、删除、切换、导入 v2 JSON、导出 v2 JSON、新建。

### 9.4 数据通道

Remote 命名空间 `personaManager`，方法：
`getState` / `upsertRole` / `removeRole` / `setActiveRole` / `setEnabled` / `setThinkingStyle` / `setDefaultPolicy` / `setAgentPolicy` / `setAgentPolicies`（批量） / `resetAgentPolicies` / `listPresets` / `migratePreview` / `migrateApply`。

---

## 10. 错误处理、日志与性能

### 10.1 错误处理

| 场景 | 行为 |
|---|---|
| provider 内部任何异常 | catch → 返回 `''`，组装不失败 |
| preset 识别失败 | 不注入 + 限流日志（同类 60s 一次） |
| `settings.update` 失败 | 抛给 UI，显示错误，不静默吞掉 |
| 配置结构损坏 | `normalizeState` 防御性过滤，丢弃坏条目并记日志 |
| 迁移失败 | 零副作用 + 明确原因 |

### 10.2 日志

- 前缀 `[persona-manager]`。
- 记录：加载/卸载、每次状态变更（谁改成什么）、决策原因（仅 `presetId` + `reason`）。
- **禁止**输出角色卡正文、用户会话内容、对话文本（延续探针的隐私约束）。
- 决策日志按 `(presetId, reason)` 去重限流，避免每步刷屏。

### 10.3 性能

| 指标 | 目标 |
|---|---|
| provider 单次执行 | < 1 ms（纯内存判断） |
| 每次组装调用次数 | 恰好 1 次 |
| 配置读取 | 引用解包，不序列化、不深拷贝 |
| 角色卡渲染 | 仅在被注入时才拼接字符串（禁用路径直接返回 `''`，零分配） |

---

## 11. 分阶段开发计划

| 阶段 | 内容 | 交付 | 进入下一阶段的条件 |
|---|---|---|---|
| **1** | 本设计文档 | DESIGN.md | 你确认架构无误 |
| **2a** | 核心：Config、provider、三态、`resolve.js`、工具 | 可加载插件 + 单测 | **已完成**：合并语义、replace、数组替换、字符串往返、V3 落盘、V5 provider 决策翻转 |
| **2b** | 剩余运行时验证 | 验证报告 | **未完成**：V6 逐字节哈希、S1 跨重启、preset 联合变化、卸载删净 |
| 3 | 角色卡：store、v2 编解码、skill | 角色卡 CRUD | v2 往返无损 |
| 4 | UI：三个分区 + Remote | 设置页 | 页面可用、变更即时生效 |
| 5 | 测试与修复 | 测试报告 | §12 全部通过 |
| 6 | 交付 | README / manifest / ZIP | 可安装可用 |

> **阶段 2 的关闭状态**：按本表原始出口条件「desktop 上两个 preset 实测隔离 **+ 哈希对照**」，**哈希对照（V6）未完成，因此阶段 2 尚未关闭**。已完成的验证记在 2a，未完成的记在 2b，2b 必须在下一次重启窗口内补完。
>
> 不采用「豁免 V6」的写法——V6 正是 §12 第 2、7 条的判定依据，豁免会让验收标准形同虚设。阶段 3 的纯函数可以先写（不依赖运行时），但阶段 3 的**运行时部分**（provider 接入、注入效果）要等 2b 完成。

---

## 12. 验收测试（含实测方法）

| # | 测试 | 判定标准 |
|---|---|---|
| 1 | 全局关闭 | 所有 preset 的 System Prompt 均不含人格内容 |
| 2 | 单 Agent 排除 | 聊天 agent 含人格；翻译 agent 的 System Prompt **SHA-256 等于未装插件基线** |
| 3 | 多 Agent 独立 | 每个 preset 严格按自身三态生效 |
| 4 | 重启持久化 | 完全重启 DSH 后设置不变 |
| 5 | Agent 改名 | 改 preset 显示名后配置仍生效（按 id 绑定） |
| 6 | 角色切换 | 允许继承的 agent 换角色；排除的 agent 无变化 |
| 7 | **Token 注入验证** | 采集两个 agent 的真实请求体，排除方与基线 **逐字节一致**（复用本次探针方法：mock provider 或真实捕获） |
| 8 | 功能回归 | 导入/导出/切换/建卡/思考风格/工具调用均正常 |
| 9 | 三态优先级 | `defaultPolicy` 切换不覆盖手动设置（单测矩阵） |
| 10 | 原插件迁移 | 现有 2 个角色完整导入、原配置零修改 |
| 11 | 双插件并存 | 同时启用 `dsh-cosplay` 与 `dsh-persona-manager` 不报注册冲突 |
| 12 | **Round-trip 无损** | 导入→导出→再导入，标准字段与扩展字段（含未知键）逐字段一致（§8.8） |
| 13 | **配置读写契约** | 设置页改值后，provider 下一模型步骤即读到新值；重启后值保持；写入失败时旧值仍生效 |
| 14 | 迁移原子性 | 构造中途失败的导入，验证配置零变化 |

测试 7 的方法已在本阶段验证可行（见 §2.1），阶段 5 直接复用。

---

## 13. 风险与未验证项

| 风险 | 影响 | 缓解 |
|---|---|---|
| `presetForSession` 在 desktop 不可用 | 无法区分 agent | 降级到 `session.header.agentPreset`；再失败则整体不注入 |
| `configEditor` 不允许读其他 entry | 迁移需手工 | 走方案 B（原插件导出 v2 JSON 再批量导入）或方案 C（粘贴 JSON） |
| 两个 cosplay 插件同装 | 设置页出现两个分区、人格段重复 | 文档说明二选一；工具名/服务名已隔离 |
| volatile 字段在极端情况下未及时提交 | 变更延迟一步 | 阶段 2 实测写后即读 |
| DSH 升级改动 `AssembleContext` | 注入失效 | provider 做特性探测（`context.agent` 不存在时走 `currentInitiator()` 兜底） |

**明确未验证、不得写成「已通过」的项**：

1. `presetForSession()` 在 desktop 的真实返回
2. `session.header.agentPreset` 在 desktop 的真实值
3. `ctx.settings.update(ENTRY_ID, patch)` 在**第三方插件内**的完整链路：是否真的落到 profile 配置、Loader 是否更新引用、下一模型步骤是否立即可见
4. `ctx.get('configEditor').configuration()` 对第三方插件是否可见，`override` 是否包含完整 `roles`（逐字段，含扩展）
5. 真实角色卡（现有 2 张，13 字段 + 扩展）的迁移完整性
6. 对象/数组 volatile 字段的 `.get()` 是否真的递归冻结，以及写入后引用替换的**时序**（是否在下一模型步骤前完成）
7. 底层持久化写入是否具备事务语义（故障注入测试）

以下**已实测**（可写入结论）：

- `AssembleContext` 运行时含 `agent`，且 `scope === agent`
- `agent.session` 可直接读取
- 变量返回 `''` 时最终 System Prompt 与未装插件 **SHA-256 一致**
- 在 `agent.ctx` 注册同名 scoped section 可覆盖全局同名 section
- `settings.update` 对对象是**递归合并**、对数组是整体替换；对象清空只能用 `replace`（STAGE2-PROBE §9.9）
- 字符串 volatile 字段可承载 JSON 文本，往返逐字节一致
- 按 preset 注入隔离端到端成立（同一会话改策略，下一轮 system prompt 的 marker 出现/消失）
- `presetForSession()` 与 `session.header.agentPreset` 可能不一致，前者是权威
- 顶层 `- id:` 新插件条目在无匹配行时会被 loader 跳过，必须用 `- insert:` 或做成 bundle
- bundle 化**不改变** config 落盘形态：configEditor 仍会把配置写成 profile patch 里的顶层行（与 `dsh-cosplay` 一致）
- `- insert:` 注册的插件，其 config 在 patch 里会形成「insert 段 + 顶层 config 行」两条记录
- 装卸脚本对注册条目的识别是**文本白名单 + 残留检查**，不是 YAML 解析器；不明形态一律保守拒绝，需人工审查

---

## 14. 许可与来源

- 许可证：MIT，保留 `ZelinW1` 原始版权声明。
- 声明：本项目基于 `dsh-cosplay@0.5.1` 的功能与代码结构独立重写，非官方分支；原插件不被修改。
- 角色卡格式遵循 SillyTavern v2（`chara_card_v2`），扩展字段置于 `extensions.dshCosplayManager`。

---

*阶段 1 结束。等待确认后进入阶段 2（核心注入与三态）。*

---

## 15. 修订记录

**v2（2026-11-25，按评审意见修订）**

| 章节 | 改动 |
|---|---|
| §2.2 | 补充 YAML 解析不加入承诺的说明（DSH 自带 `js-yaml`/`yaml` 但插件不保证可 import） |
| §5.1 | 拆为 5.1.1 读取契约（必须每次 `.get()`，禁止缓存普通值）/ 5.1.2 不可变快照 / 5.1.3 更新链路 / 5.1.4 失败语义 |
| §5.1.3 | 新增 `settings.update → configEditor.edit` 的源码依据，同时标注**链路未实测** |
| §5.2.1 | 新增「内部结构 / V2 导出 / V2 导入」三层映射表；明确未知扩展键保留规则 |
| §8.3 | 重写为 A/B/C 三方案；A 给出 `configuration().override` 的源码依据与 4 项验证清单；B 升级为正式支持；C 改为只接受 JSON 并列出 5 条安全限制（明确不做 YAML） |
| §8.4 | 映射表补充 `extensionsRaw`（未知扩展保留）与双读单写规则 |
| §8.7 | 新增迁移原子性：一次完整 patch 提交，禁止逐条写入 |
| §8.8 | 新增 round-trip 无损测试规范 |
| §12 | 新增测试 12（round-trip）、13（配置读写契约）、14（迁移原子性） |
| §13 | 未验证项细化为 6 条；另列已实测的 4 条 |

**未改动**：§2.2 模块划分、§3 注入流程、§4 身份解析、§6 三态策略、§7 Profile 隔离、§9 UI 设计、§11 阶段计划。

**v3（2026-11-25，评审后最后措辞修订，不动架构）**

| 章节 | 改动 |
|---|---|
| §5.1.1 | 删除“下一模型步骤必然拿到新值”的保证，改为“每步重读避免旧快照；时序由阶段 2 实测” |
| §5.1.2 | “递归冻结”改为插件自身约束：无论 DSH 是否冻结，一律视为不可变快照 |
| §8.3 C | 顶层白名单与角色卡内部分开；新增角色卡未知字段四条规则（保留/拒绝/预览报告，禁止静默丢弃） |
| §8.3 A | 新增 `override` 身份边界四步规则：缺失字段先查 `inherited`，不得当空值覆盖 |
| §8.4 | `extensionsRaw` 拆为 `.v2` 与 `.internal` 两个层级，禁止混装 |
| §8.7 | 拆分为应用层原子性（插件保证）与持久化事务原子性（未验证，故障注入测试） |
| §13 | 未验证项 6 细化为冻结行为 + 时序，新增第 7 项（底层事务语义） |

