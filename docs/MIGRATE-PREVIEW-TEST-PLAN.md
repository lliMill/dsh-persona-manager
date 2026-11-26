# `persona_migrate_preview` 隔离测试方案（第五稿）

> **⚠ 当前不可运行**：仍有**两个**未解除的阻塞项（§3.9 嵌套语义、§4.3 发布协议）。
> §3.8 时间窗口已降级为"有纪律约束的风险"，不是阻塞。
> 另有 §7.2 所列多项未核实，不能因为只列了这两个阻塞就视为已解决。
> 代码里有**默认关闭开关** `PROBE_PREVIEW_ENABLE=1`；未设置时插件打印一行日志后返回，不轮询、不调用。
> 注意：这是默认关闭，**不是**阻塞解除前不可绕过的门禁——设为 `1` 仍可能触发调用。
>
> 状态：**草稿，未执行，未批准**。安装、启动、触发、正常停止、应急停止、清理分别需要批准。
> 本稿只解决触发机制与运行时状态核验；仍不构成执行批准。

## 1. 已审查的事实（源码阅读，非运行证据）

| 项 | 结论 | 依据 |
|---|---|---|
| preview 是否写配置 | 已审查路径内**没有** `write()` | `tools.js` |
| `buildMigrationResult` 是否有 IO | 无 `fs`/`fetch`/`write` | `migrate.js` |
| 报告含角色 ID | **会**：`added`/`kept` 是 id 列表 | `migrate.js:61,65` |
| 报告含角色内容 | **可能**：`warnings.detail` 拼接 `sourceActive` | `migrate.js:84` |
| `skipped.reason` | 固定枚举 | `store.js:159-168` |
| `sourceVersion` | 进入报告与**构造的 patch**；本次不 apply，不能说落盘 | `migrate.js:33,101` |
| 内存副本 | `previews` Map 保存完整角色数组 + `snapshotState(state)` | `tools.js:366` |
| 清理时机 | 仅 apply 或重载；无过期机制 | `tools.js:398` |

## 2. 每次运行独有目录（消除遗留/提前触发）

### 2.1 运行目录

```
E:\AI\DSH工作区\dsh-test-root\run-<启动时间戳>\
  ├─ trigger.flag        （由操作者在批准后创建）
  ├─ result.json         （probe 独占创建）
  ├─ armed.lock          （probe 独占创建；**只是"该路径曾被占用"的痕迹**，见 §2.4）
  └─ instance.log        （实例 stdout/stderr）
```

**启动前**必须确认该运行目录**不存在**，然后创建。若已存在 → 停止，换新时间戳。

### 2.2 文件均用独占创建

| 文件 | 创建者 | 方式 | 冲突处理 |
|---|---|---|---|
| `armed.lock` | probe | `openSync(path, 'wx')` | 已存在 → **不轮询、不调用**，打印 `already-armed` |
| `result.json` | probe | `openSync(path, 'wx')` | 失败 → **尝试**记 `result-open`（不区分原因；**标记本身也可能写失败**），不覆盖 |
| `trigger.flag` | 操作者 | 手动 | 已存在 → 停止并报告 |
| `instance.log` | 启动命令 | 重定向 | 已存在 → 停止 |

### 2.3 单次消费协议

不依赖 `renameSync` 或"第二次一定失败"这类跨平台假设。

**消费 = 原子创建一个不可复用的目录**：

```js
mkdirSync(TRIGGER + '.consumed')   // 目录创建是原子的
// 成功 → 本次获得消费权
// 失败（EEXIST 等）→ consume-failed，不调用，退出轮询
```

- 同一 flag 只能被消费一次（第二次 `mkdir` 必然 `EEXIST`）
- 若有人重建 flag，`mkdir` 依然失败 → 不会二次调用
- **任何失败 → 不调用**

### 2.4 单实例与重载

- `armed.lock` 用 `wx` 独占：失败 → `already-armed`，不轮询
- 轮询用 `ctx.effect` 注册清理

**但是**：

- `armed.lock` 只能说明"该路径曾被独占创建"，**不能证明当前只有一个活动实例**（旧进程可能还在）
- `ctx.effect` 清理时机**未核实**

因此本方案把"**最多调用一次**"标为 **未验证目标**，不宣称已实现：

| 目标 | 证据强度 |
|---|---|
| 单次消费 | 设计上由 `mkdir` 保证；**未实测** |
| 单实例 | 锁文件 + effect 清理；**未实测** |
| 重载不重复触发 | **未验证** |

### 2.5 冲突即停的完整清单

| 对象 | 检查 | 冲突处理 |
|---|---|---|
| 运行目录 | 存在性 | 已存在 → 停止 |
| `armed.lock` | `wx` | 失败 → 不轮询 |
| `result.json` | `wx` | 失败 → **尝试**记 `result-open`（不区分原因；标记可能写失败），**且不视为成功** |
| `trigger.flag` | 操作者创建前检查 | 已存在 → 停止 |
| `instance.log` | 启动命令用 `set -C`（noclobber） | 已存在 → 启动失败 |

## 3. 运行时状态核验：**部分证明，仍阻塞**

### 3.1 已证明的链路（含源码位置）

| # | 结论 | 依据 |
|---|---|---|
| 1 | `apply` 参数就是当时的 `_effectiveConfig` | `cordis/src/fiber.ts:254-265`：`this._effectiveConfig = config` 后 `runtime.callback(this.ctx, config)` |
| 2 | volatile 字段是稳定引用，内部值可原地更新 | `cosmokit/lib/index.js:102-113`：`createVolatile` 返回冻结对象，`get: () => current`，`[write]` 替换 `current` |
| 3 | 更新时保留引用 | `cosmokit/lib/index.js:149-151`：`updateVolatile(target, source)` → `target[write](source.get())`，`target` 是"owning plugin's stable reference" |
| 4 | 插件每次读都能拿到当前值 | `dsh-persona-manager/src/runtime.js:31-37`：`readRef` 对 `.get` 函数取当前值；每次 `readState()` 重新解包 |
| 5 | `describe()` 的 value 来自同一个 `effectiveConfig` | `dsh-settings/src/index.ts:302`：`projectForm(form, plainConfig(entry.fiber.effectiveConfig))` |

**结论（带条件）**：`describe()` 与 preview 的 state 来自同一个 volatile 引用；**在满足 §3.5 的四个更新条件并成功完成 volatile 路径时**，引用不变、`.get()` 返回新值。解析失败等分支下引用不变但值也不更新。

### 3.2 仍不能证明的

| 问题 | 状态 | 原因 |
|---|---|---|
| `describe().value` 与插件配置**同引用** | **否** | 经过 `plainConfig`（解包并复制）+ `projectForm`（投影），是**新对象** |
| **顶层 7 个字段**是否出现 | **部分论证**（`volatileForm` 含它们；default 应用待复核） | 见 §3.6 前提 |
| **嵌套字段/值语义**是否与 `readState` 一致 | **未证明** | 见 §3.9 |
| 是否同一时刻 | **否** | `describe()` 返回快照；preview 在调用时才读 |

**不能把"同源"等同于"同一时刻、完整且为空"。**

### 3.3 结论

- 原设计的"用 `describe()` 判断状态为空"**仍不成立**：它是快照，且嵌套语义未对齐
- **来源关系已证明**：同一 volatile 引用（在满足更新条件时保持）
- **表单包含 7 个顶层字段**已论证；**默认值是否实际填充、投影后字段是否一定出现，仍待复核**（§3.9）
- **嵌套语义未证明**
- 剩余阻塞：**时间窗口**（§3.8）+ **嵌套语义**（§3.9）

### 3.5 更新路径的**条件**与分支

调用点 `cordis-plugin-loader/src/config/entry.ts:141-153`：

```js
const changes = Object.keys({ ...this.options, ...legacy })
  .filter(key => !deepEqual(this.options[key], legacy[key], key === 'config'))
const volatileOnly = changes.length === 1 && changes[0] === 'config'
  && this.fiber.state === FiberState.ACTIVE
  && Object.getPrototypeOf(this.ctx) === this.parent.ctx
  && equalExceptVolatile(legacy.config, this.options.config, this.fiber.runtime?.Config)
if (volatileOnly) this.fiber.rawConfig = this.options.config
const pending = volatileOnly && this._commitVolatile() ? [] : changes
```

**四个条件同时满足才走 volatile 路径**：

| 条件 | 说明 |
|---|---|
| `changes.length === 1 && changes[0] === 'config'` | 只有 config 变了，其他 entry 选项没变 |
| `fiber.state === FiberState.ACTIVE` | fiber 处于激活状态 |
| 上下文原型未变 | `Object.getPrototypeOf(this.ctx) === this.parent.ctx` |
| `equalExceptVolatile(...)` | 除 volatile 外配置相等 |

**`_commitVolatile()` 的分支**（`entry.ts:167-196`）：

| 分支 | 行为 |
|---|---|
| `resolveConfig` 抛错 | 记日志，**返回 true 但引用不变** |
| 普通值与候选不等 | 返回 false → 走普通更新（重新 apply） |
| 正常 | 逐 ref `updateVolatile`，返回 true |

**因此精确表述是**：

> **已进入并成功完成该 volatile 路径时**，相关引用按 `updateVolatile` 原地更新。
> 未满足四个条件的更新（重载、重新激活、普通字段变化）走其他分支。
> **解析失败**是另一条路径：它发生在四个条件满足、已进入 `_commitVolatile()` 之后——记日志、返回 true，但**引用不变、值也不更新**。

### 3.6 逐字段对照（不含实际值）

| 字段 | schema | 表单生成 | `plainConfig` | `projectForm` | 缺失时 |
|---|---|---|---|---|---|
| `enabled` | boolean, default `false`, `.volatile()` | `volatileForm` 识别（`schema.ts:37-56`） | 解包→boolean | **待复核**（是否填充 default） | `false` |
| `thinkingStyle` | union, default `'neutral'`, `.volatile()` | 同上 | 解包→string | **待复核** | `'neutral'` |
| `defaultPolicy` | union, default `'inherit'`, `.volatile()` | 同上 | 解包→string | **待复核** | `'inherit'` |
| `activeRoleId` | string, default `''`, `.volatile()` | 同上 | 解包→string | **待复核** | `''` |
| `roles` | array, default `[]`, `.volatile()` | 整体一个 volatile 节点 | 解包→**复制的新数组** | 数组不递归投影；**出现与否待复核** | `[]` |
| `agentPolicies` | array, default `[]`, `.volatile()` | 同上 | 解包→**复制的新数组** | 同上 | `[]` |
| `migration` | object, default `{}`, `.volatile()` | 同上 | 解包→**复制的新对象** | 内部 `from/version/at` 各有 default；**填充待复核** | `{}` |

**依据**：

- `volatileForm`（`schema.ts:37-56`）：schema 自身 volatile → 返回 `plainSchema(schema)`；否则对 object 递归收集 volatile 子字段。本插件根 schema 非 volatile、7 个子字段全 volatile → 表单包含全部 7 个字段
- `plainSchema`（`schema.ts:27-35`）只删除 `meta.volatile`，**不删除字段**
- `projectForm`（`schema.ts:59-70`）：object 类型逐字段 `Reflect.get`，`undefined` 丢弃。**本插件字段是否一定非 undefined，取决于 `resolveConfig` 是否填充 default——待复核（§3.9）**

### 3.7 由此得出的精确结论

| 问题 | 答案 | 条件 |
|---|---|---|
| 字段都走引用保留路径吗 | **已进入并成功完成 volatile 路径时是** | 四个条件满足 |
| 插件读到的是当前值吗 | **是**（`readRef` 每次 `.get()`） | — |
| `describe().value` 是同一引用吗 | **否** | `plainConfig` 复制 |
| 投影会丢字段吗 | **顶层待复核；嵌套未证明** | 见 §3.9 |
| 是同一时刻吗 | **否** | describe 是快照 |

**仍未解决的阻塞**：时间窗口（§3.8）+ 嵌套语义（§3.9）。

### 3.8 时间窗口（**降级为：有纪律约束的风险**）

`describe()` 快照与 preview 读取之间没有同步边界：

| 路径 | 可能改配置 |
|---|---|
| 设置页编辑 | 是 |
| 其他工具调用（upsert/switch） | 是 |
| 外部进程写 patch | 是 |

`describe()` 的 descriptor 有 `revision`，但 **`persona_migrate_preview` 不接受 revision 参数**，无法做检查-调用绑定。

**为什么不作为阻塞**：

本测试使用**独立 home 与独立 profile**，日常实例只写 `~/.dsh`，不碰测试目录。真正可能写测试 profile 的只有测试实例自身，而它没有会写真实数据的组件。因此这不是"技术上无法满足"，而是"无法形式化证明"。

**改用纪律约束 + 事后可核对**：

| 措施 | 作用 |
|---|---|
| 独立 `DSH_HOME` / `DSH_AGENTS_HOME` | 日常实例不写测试目录 |
| 测试前记录 patch 哈希（C） | 建立调用前的基准 |
| 测试后记录 patch 哈希（D） | **事后发现**窗口期内是否有人改过 |
| 测试期间不开设置页、不手动改配置、不跑第二个 DSH | 减少写入源 |

**局限（不能省）**：

- 哈希 C = D **只说明观察时内容一致**，不能排除"改了又改回"这种极端情况
- 它也不能证明 preview 读取发生在 C 之后、D 之前
- 所以这是**风险降低**，不是"已证明为空"

**残余风险**：若在 C 与 D 之间、恰好有一次真实数据写入，测试会读到它，而哈希可能仍相同（先写后删）。**该情况无法用哈希发现，只能靠纪律避免。**

### 3.9 嵌套字段与值语义（独立阻塞）

**前置待复核**：`resolveConfig`（`fiber.ts:50-64`）调用 `runtime.Config['~standard'].validate(config)` 并返回 `result.value`。**它是否把 schema 的 default 实际填充进返回值，本轮没有找到 schemastery 内部的直接证据**。因此"顶层 7 个字段一定出现"只能算**部分论证**——`volatileForm` 包含它们、`plainSchema` 不删字段，但"值为 undefined 时会被丢弃"这一分支是否发生，取决于该 validate 行为。

顶层字段出现，**也不等于**嵌套内容与 `readState` 读到的语义一致。未闭合的点：

| 项 | 状态 | 说明 |
|---|---|---|
| `roles` 元素由谁规整 | **未证明等价** | `readState` 之后还会走 `normalizeRoles`（本插件自己的补默认/过滤）；`describe` 的 value 是 schema 解析后的原始数组 |
| `migration.from/version/at` 默认值 | 未逐项核对 | schema 里各有 default；`readState` 直接读对象 |
| `agentPolicies` 元素的字段 | 未逐项核对 | 同上 |
| 转换结果（如 `union`/`array` 的解析） | 未逐项核对 | 需要对照 `RoleCardSchema` / `AgentPolicySchema` 的解析输出 |

**因此：不能断言"状态核验只剩时间窗口"。嵌套语义仍是独立未证明项。**

## 4. 完整 probe 代码（无占位）

```js
// probe-preview/src/index.js
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  renameSync,
  openSync,
  writeSync,
} from 'node:fs'

export const name = 'probe-preview'
export const inject = ['tools', 'settings']

const RUN_DIR = process.env.PROBE_PREVIEW_RUN_DIR ?? ''
const TRIGGER = RUN_DIR + '\\trigger.flag'
const RESULT = RUN_DIR + '\\result.json'
const LOCK = RUN_DIR + '\\armed.lock'
const TIMEOUT_MS = 10 * 60 * 1000

const SOURCE_ROLES = JSON.stringify([
  { id: 'probe-a', name: '探针A', description: 'PROBE_DESC_MARKER_A' },
  { id: 'probe-b', name: 'PROBE_NAME_MARKER_B', description: '普通描述' },
])

function writeOnce(path, payload) {
  let fd = -1
  let failure = 'none'      // 记录失败阶段，便于归因
  try {
    fd = openSync(path, 'wx')            // 独占创建，已存在则抛错
  } catch {
    return { ok: false, failure: 'open' }   // 可能是已存在、权限、路径错误
  }
  try {
    const text = JSON.stringify(payload, null, 2)
    const bytes = writeSync(fd, text, null, 'utf8')
    if (bytes !== Buffer.byteLength(text, 'utf8')) {
      failure = 'short-write'
    } else {
      fsyncSync(fd)                      // 请求同步；**不保证物理落盘**，也不是完成信号
      failure = 'none'
    }
  } catch {
    failure = 'write-or-sync'
  } finally {
    if (fd >= 0) {
      try { closeSync(fd) } catch { if (failure === 'none') failure = 'close' }
    }
  }
  return { ok: failure === 'none', failure }
}

// 单文件原子发布：写临时文件 → fsync → rename 为最终名。
// rename 前 result.json 不可见，读者不会读到部分内容。
// 仍需实测：rename 在 Windows/NTFS 的原子性与"目标已存在"时的行为。
function publishResult(payload) {
  const tmp = RESULT + '.tmp.' + process.pid + '.' + Date.now()
  const written = writeOnce(tmp, payload)
  if (!written.ok) {
    // 失败：临时文件可能残留；不重试，随运行目录清理
    writeOnce(RESULT + '.tmp-failure', { stage: written.failure })
    return false
  }
  try {
    renameSync(tmp, RESULT)              // 发布点
    return true
  } catch {
    writeOnce(RESULT + '.tmp-failure', { stage: 'rename' })
    return false
  }
}

function extractText(batch) {
  const content = batch?.results?.[0]?.result?.content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
}

// readStateSummary 已移除：§3 说明 describe() 是快照、投影可能丢字段，
// 该方法无法证明调用前的状态为空。

export function apply(ctx) {
  // 0. 默认关闭开关：未设置 PROBE_PREVIEW_ENABLE=1 时直接返回。
  //    注意：这是"默认关闭"，**不是**阻塞项解除前不可绕过的门禁——
  //    设为 1 后仍可能触发调用。禁用分支也会输出一行日志，不是"不做任何事"。
  if (process.env.PROBE_PREVIEW_ENABLE !== '1') {
    console.log('[probe-preview] disabled (PROBE_PREVIEW_ENABLE != 1)')
    return
  }

  // 1. 运行目录必须由执行者预先创建；缺失则不做任何事
  if (RUN_DIR === '' || !existsSync(RUN_DIR)) {
    console.log('[probe-preview] no-run-dir')
    return
  }

  // 2. 单实例：独占创建锁
  let lockFd = -1
  try {
    lockFd = openSync(LOCK, 'wx')
  } catch {
    console.log('[probe-preview] already-armed')
    return
  }
  try { closeSync(lockFd) } catch { /* ignore */ }

  // 3. 注意：**没有运行时状态核验**。§3 已说明 describe() 是快照、投影可能丢字段，
  //    无法在调用前证明状态为空。因此本 probe 在 §3.3 的出路选定前不应执行。

  console.log('[probe-preview] armed (no call until trigger.flag appears)')

  let fired = false
  const poll = setInterval(() => {
    if (fired) return
    if (!existsSync(TRIGGER)) return

    // 原子消费：mkdir 原子创建；任何失败 → 不调用
    let consumed = false
    try {
      mkdirSync(TRIGGER + '.consumed')
      consumed = true
    } catch {
      consumed = false
    }
    if (!consumed) {
      fired = true
      clearInterval(poll)
      publishResult({ status: 'consume-failed' })
      return
    }

    fired = true
    clearInterval(poll)

    void (async () => {
      try {
        const batch = await ctx.tools.execute({
          calls: [
            {
              type: 'tool-call',
              id: 'probe-preview-1',
              name: 'persona_migrate_preview',
              arguments: JSON.stringify({
                sourceRoles: SOURCE_ROLES,
                sourceVersion: 'PROBE_VERSION_MARKER_D',
                sourceActiveRole: 'PROBE_ACTIVE_MARKER_C',
                sourceThinkingStyle: 'neutral',
              }),
            },
          ],
          signal: new AbortController().signal,
        })

        // 结构校验
        const results = batch?.results
        const first = Array.isArray(results) && results.length === 1 ? results[0] : null
        const callIdMatches = first?.callId === 'probe-preview-1'
        const result = first?.result
        const isBooleanError = typeof result?.isError === 'boolean'

        if (first === null || !callIdMatches || !isBooleanError) {
          publishResult({ status: 'invalid-batch-structure' })
          return
        }
        if (result.isError === true) {
          publishResult({ status: 'tool-error' })
          return
        }

        const text = extractText(batch)
        let report = null
        try { report = JSON.parse(text) } catch { /* fall through */ }
        if (report === null || typeof report !== 'object') {
          publishResult({ status: 'unparsable' })
          return
        }

        const added = Array.isArray(report.added) ? report.added : null
        const warnings = Array.isArray(report.warnings) ? report.warnings : null
        const warning = Array.isArray(warnings) && warnings.length > 0 ? warnings[0] : null
        const detail = typeof warning?.detail === 'string' ? warning.detail : ''

        publishResult({
          status: 'ok',
          // 泄露初筛（全文搜索）
          descMarker: text.includes('PROBE_DESC_MARKER_A'),
          nameMarker: text.includes('PROBE_NAME_MARKER_B'),
          activeMarker: text.includes('PROBE_ACTIVE_MARKER_C'),
          // 版本号用精确字段比较，不靠全文搜索
          versionExact: report.sourceVersion === 'PROBE_VERSION_MARKER_D',
          // 前提校验
          addedCount: added === null ? -1 : added.length,
          addedIsExpected:
            added !== null &&
            added.length === 2 &&
            added.includes('probe-a') &&
            added.includes('probe-b'),
          warningsCount: warnings === null ? -1 : warnings.length,
          warningFieldIsExpected: warning?.field === 'activeRole',
          warningHasMarker: detail.includes('PROBE_ACTIVE_MARKER_C'),
          tokenPresent: typeof report.token === 'string' && report.token.length > 0,
        })
      } catch {
        publishResult({ status: 'rejected' })
      }
    })()
  }, 500)

  const idleTimer = setTimeout(() => {
    if (!fired) {
      clearInterval(poll)
      console.log('[probe-preview] idle timeout, no call made')
    }
  }, TIMEOUT_MS)

  // 重载时停止轮询
  ctx.effect(() => () => {
    clearInterval(poll)
    clearTimeout(idleTimer)
  })
}
```

### 4.1 关键改动

| 项 | 本稿 |
|---|---|
| 运行目录 | 每次独有，`PROBE_PREVIEW_RUN_DIR` 传入 |
| 单实例 | `armed.lock` 独占 |
| 触发消费 | `mkdirSync` 原子；失败即停 |
| 结果发布 | 写临时文件 → fsync → `renameSync` 到最终名；失败按阶段标记 |
| 状态核验 | **已撤销**（见 §3） |
| 版本号 | `report.sourceVersion === '...'` 精确比较 |
| 字段名 | `warningFieldIsExpected` 布尔，不输出原值 |
| 返回结构 | 校验 `results.length===1`、`callId`、`isError` 类型 |

**失败按阶段区分**（`writeOnce` 返回 `{ ok, failure }`）：

| `failure` | 触发点 | 写入 `.tmp-failure` 的 stage |
|---|---|---|
| `open` | 临时文件独占创建失败 | `open` |
| `short-write` | `writeSync` 返回字节数少于期望 | `short-write` |
| `write-or-sync` | 写入或 `fsyncSync` 抛错 | `write-or-sync` |
| `close` | `closeSync` 失败 | `close` |
| `rename` | `renameSync` 抛错 | `rename` |

`result.json.tmp-failure` 本身也可能写失败，**且其写入结果被忽略、不输出日志**。因此失败时：该标记可能不存在、可能只写了一部分、也可能正常写出——**不能保证"有日志"或"没有文件"**。

### 4.3 发布协议：单文件原子发布（**设计已改，rename 语义待实测**）

**放弃 `.done` / `.fail` 双文件机制**，改用单文件原子发布：

```
1. 写 result.json.tmp.<随机后缀>   （wx 独占）
2. fsync 该临时文件
3. closeSync 检查错误
4. renameSync(tmp, result.json)    ← 发布点
```

**为什么这样更好**：

| 问题 | 双文件机制 | 单文件发布 |
|---|---|---|
| 读者看到部分内容 | 可能 | **rename 前不可见** |
| 完成标记自身失败 | `.done` 可能失败 | 不需要标记 |
| 并存优先级 | 未定义 | 不存在并存 |
| 失败归因 | `.fail` 可能丢失 | 失败时 `result.json` 不存在 / 是旧的 |
| 忽略 `.fail` 结果 | 缺陷 | 不存在 |

**仍需实测的不确定项**：

| 项 | 状态 |
|---|---|
| `renameSync` 在 Windows/NTFS 上是否原子 | **未实测** |
| 目标已存在时 `renameSync` 的行为（覆盖 / 报错 / 未定义） | **未实测**；本方案要求目标不存在 |
| 临时文件残留 | 失败时可能留下 `result.json.tmp.*`，清理也可能失败 |
| 跨卷 rename | 临时文件与目标必须在同一目录，避免跨卷复制 |

**读者判定（改进后）**：

```
等待 result.json 出现，最多 30 秒
出现 → 可解析则记录结果；解析失败按无效
未出现 → 结果缺失，按无效
```

**不再有"标记"概念**：文件存在即发布完成（前提是 rename 语义如预期）。

但**在 rename 语义实测通过前**，仍标为"发布协议待验证"，不宣称可靠。

**临时文件清理**：失败时留在运行目录内，随运行目录一起清理；不单独重试。

### 4.2 仍可能无效的情况

| 情况 | 结果 |
|---|---|
| `result.json` 已存在 | probe 不覆盖；本次结果缺失 → **按结果缺失处理** |
| 重载后新实例 | 若锁已被占用 → `already-armed`，不轮询 |
| `ctx.effect` 未清理 | 旧轮询可能残留 → **未验证** |

## 5. 结果判定的优先级（必须先判无效）

**固定顺序，不可跳过**：

```
1. 结果文件是否存在、是否可完整解析？
   否 → 报告「测试无效：结果缺失/不可解析」
   ※ 发布协议仍是独立阻塞项；阻塞解除前，即使能解析也不得判「测试有效」
2. status 是否为 ok？
   否 → 报告「测试无效：<status>」，同时列出观察到的 marker 命中情况
3. 返回结构是否合规（results 数量、callId、isError 类型、report 结构）？
   否 → 报告「测试无效：结构异常」
4. 前提是否满足（addedIsExpected、warningsCount、warningFieldIsExpected）？
   否 → 报告「测试无效：前提未满足」，同时列出 marker 命中情况
5. 以上都通过 → 报「**待定**」，再分别报告：
   - 预期是否满足（activeMarker / versionExact / warningHasMarker）
   - marker 是否命中（descMarker / nameMarker）
```

### 5.1 报告措辞

| 情况 | 措辞 |
|---|---|
| 无效 | “测试无效（原因 X）”；若同时观察到 marker 命中，**单独列出**，不解释为泄露 |
| 待定但预期未满足 | “测试待定，预期未满足：`activeMarker=false`” |
| 待定且 marker 未命中 | “本次返回文本中未找到 `PROBE_DESC_MARKER_A`”——只说明**本次**，不作全面结论 |
| 待定且 marker 命中 | “本次返回文本中命中 `PROBE_DESC_MARKER_A`”——记录为泄露迹象 |

**无效时不做泄露结论**：无效说明测试前提不成立，marker 命中可能是别的原因。

### 5.2 前提不符的归因限制

`addedIsExpected` 或 `warningsCount` 不符，只能说明**前提未满足**，**不能断定原因**是输入被跳过还是本地状态覆盖。

## 6. 执行边界（具体检查方法）

### 6.1 路径检查（写入前）

| 检查 | 方法 |
|---|---|
| 运行目录不存在 | `Test-Path` 或 `ls` |
| 运行目录**位于测试根内** | **按路径组件比较**（规范化 + 逐段相等），不使用字符串前缀——同名前缀的兄弟目录会误判 |
| 测试根非链接 | `ls -ld` + `fsutil reparsepoint query` |
| **祖先路径** | 从盘符到测试根逐级 `fsutil reparsepoint query` |
| **junction / 重解析点** | `fsutil reparsepoint query <path>` 逐级检查；**命令出错、无权限、结果无法判定 → 按未通过处理** |
| 子目录 | 安装前逐级检查，不能只靠 `find -type l`（它覆盖不到 junction） |
| `mktemp` 位置 | install.sh 用 `mktemp "$(dirname "$PATCH")/..."`，在 profile 目录内 |
| 缓存路径 | **未核实** |
| 安装脚本实际目标 | 已审查（模块目录 + patch + 备份），`node_modules` 创建在 profile 内 |

**这些检查完成前不执行任何写入。**

### 6.2 冲突即停止

- 运行目录已存在 → 停止，换时间戳
- 任何目标文件已存在 → 停止（不"改名保留"，那本身是写入）

### 6.2.1 检查与使用之间的替换风险（TOCTOU）

路径检查（§6.1）与后续写入之间，目录或文件**可能被替换**（重命名、挂载、junction 替换）。

本方案**没有**消除该窗口的手段：

- 检查结果只代表检查那一刻
- 写入时不再复核
- 没有可用的句柄级锁定方案（未调研）

**这是未解决项，不代表路径安全已证明。**

### 6.3 停止分两类批准

| 类型 | 说明 |
|---|---|
| 正常停止 | 测试完成后主动停止实例 |
| 应急停止 | 失败时按预先批准的步骤终止本次测试进程 |

两者都要在批准里列出。

### 6.4 恢复

- 本方案新增的文件：删除
- 修改的 patch：恢复至哈希 A
- 原本存在的对象：**不删**，恢复至记录哈希

### 6.5 日志处理

失败后保全的日志和结果**按可能含敏感内容处理**：不分享、不公开，清理前先检查。

## 7. 未核实项

### 7.1 已查证（不再是疑点）

| 项 | 结论 | 依据 |
|---|---|---|
| `apply` 参数与 `_effectiveConfig` | 同一引用 | `cordis/src/fiber.ts:254-265` |
| 更新时引用是否保留 | **仅在满足四个更新条件并成功完成 volatile 路径时** | `cordis-plugin-loader/src/config/entry.ts:141-196` |
| 插件读取是否当前值 | 是（`readRef` 每次 `.get()`） | `runtime.js:31-37` + `cosmokit` volatile |
| `describe()` 来源 | 同一个 `effectiveConfig` | `dsh-settings/src/index.ts:302` |
| **顶层字段出现** | **部分论证**：`volatileForm` 含 7 字段 + `plainSchema` 不删字段；但 `resolveConfig` 是否真的应用 default 使其非 undefined **待复核** | `schema.ts:27-70` + `fiber.ts:50-64` |

### 7.2 仍未核实

| 项 | 状态 |
|---|---|
| **检查与调用之间的时间窗口** | **已降级**（§3.8）：纪律约束 + 哈希前后比对，残余风险保留 |
| **嵌套字段与值语义一致性** | **阻塞项**（§3.9） |
| **可靠发布协议** | **阻塞项**（§4.3） |
| `resolveConfig` 是否应用 default、使顶层字段非 undefined | **待复核**（§3.6 的前提） |
| **路径检查与写入之间的替换（TOCTOU）** | **未解决**（§6.2.1）；组件比较只解决"误判包含"，不解决替换窗口 |
| `describe()` 返回的 value 是否脱敏 | 未核实（默认不脱敏） |
| `ctx.effect` 清理时机 | **未核实**（影响"最多一次"） |
| 单次消费（`mkdir`）的跨平台原子性 | 设计假设，**未实测** |
| 多实例/重载行为 | **未验证** |
| 祖先/junction/重解析点 | **未核实** |
| `fsutil reparsepoint query` 的实际输出与判定 | **未实测** |
| `DSH_AGENTS_HOME` | **未触发过** |
| 缓存路径 | **未核实** |
| 出站网络 | 无阻断方案 |
| executor 是否省略事件 | 文档预期，未核实 |
| 其他订阅者/遥测 | 未穷尽 |
| `rename` 是否跨平台原子且不覆盖 | **未验证**，不默认成立 |

## 8. 网络

回环只限制监听，不阻断出站。方案不称"网络隔离"。

**是否接受未阻断风险，由执行批准明确决定。**

## 9. 执行顺序（批准后）

```
1. 路径检查（§6.1）
2. 创建运行目录 run-<ts>
3. 记录 patch 哈希 A
4. 安装插件（目标已存在 → 停止）
5. 记录哈希 B
6. 启动实例（日志写入 run-<ts>/instance.log）
7. 从日志确认 profile 路径
8. 记录哈希 C          ← 调用前基准
9. 取得调用批准 → 创建 trigger.flag
10. 等 result.json 出现（按 §4.3，最多 30 秒）
11. 记录哈希 D
12. **比对 C 与 D**：不同 → 结果作废，保留现场，停止
13. 正常停止实例
14. 恢复 patch 至 A，删除本次新增对象
```

### 9.1 测试期间的操作纪律（§3.8 的约束）

| 允许 | 禁止 |
|---|---|
| 观察日志、读 result | 打开设置页改配置 |
| 记录哈希 | 手动改测试 profile |
| 停止实例 | 跑第二个 DSH 实例 |

**哈希 C = D 只说明观察时一致**，不能排除"改了又改回"。这条纪律是降低风险，不是证明。

## 10. 需要批准的写入（逐项）

| 动作 | 写入 |
|---|---|
| 创建运行目录 | 目录 |
| 安装插件 | 模块 + patch |
| 启动实例 | 进程、日志 |
| 创建 trigger.flag | 文件 |
| 调用 preview | 内存、result |
| 正常停止 | 进程终止 |
| 应急停止（预先批准） | 进程终止 |
| 恢复与清理 | patch、删除 |
