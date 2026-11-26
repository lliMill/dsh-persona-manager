# 阶段 2 验证手册（desktop profile）— v7

> 只验证运行时契约，**不实现功能**。验证完立即卸载。
> 当前状态：离线测试 17/17 通过，**未安装、未重启**。

## 0. 先回答一个语义问题：`.volatile()` 到底会不会落盘

会。三条证据：

1. **源码**：`dsh-settings` 的 `write()` → `configEditor.edit(entry, …)`，而 `edit()` 内部 `readFile(documentPath)` 并写回 `documentPath = profileContext.patchPath`。volatile 只影响 `fiber.resolveConfig(next)`（更新运行时引用、避免重载），**不影响是否写文件**。
2. **现成实例**：你 profile 里 `cosplay-core` 的 `roles` 就是 volatile 字段，而它的两张角色卡完整地躺在 `cordis.patch.yml` 里。
3. **实测目的**：`probe_any_roundtrip` 的 `diskPersisted` 检验的是“这次写入有没有进文件”，不是“volatile 能不能进文件”。

所以 `diskPersisted: false` 只能说明“这次没落盘”（可能延迟或失败），**不能**说明“volatile 设计上不落盘”。

为把这个歧义彻底消掉，`probe-any-schema` 增加了对照字段：

| 字段 | 声明 |
|---|---|
| `value` | `z.any().default({}).volatile()` |
| `control` | `z.string().default('')`（**无** volatile） |

用 `probe_control_test` 写 `control`，观察两件事：是否落盘、是否触发插件重载。注意：非 volatile 写入**预期会重载插件**，工具返回值可能送达不了，所以结果写在 `probe-any.trace.jsonl`，并在下次启动的 `[probe-any] loaded` 日志里回读。

## 1. 安装前检查清单

| # | 检查项 |
|---|---|
| 1 | DSH 已完全退出（任务管理器无残留进程） |
| 2 | patch 无探针残留：`grep -c "persona-manager-probe\|probe-any-schema" cordis.patch.yml` → `0` |
| 3 | node_modules 无探针目录 |
| 4 | 记录基线：`sha256sum cordis.patch.yml` |
| 5 | 手工建输出目录 `probe-kit/captures-desktop` |
| 6 | 阶段 2 期间不要在设置里手改探针字段 |

## 2. 离线自检

```bash
bash "E:/AI/DSH工作区/dsh-persona-manager/scripts/run-offline-tests.sh"
```

17 个用例：T1–T6、J2/J3、K、E2E、PRE、BAK、MID、F1/F2/F3、BLANK。

> F1/F2/F3 用安装脚本里的 `PROBE_TEST_FAIL_AFTER_COPY=1` / `PROBE_TEST_FAIL_AFTER_BACKUP=1` 触发，是**显式注入**，不是真实 `cp` 失败（本环境 `cp` 是 dsh-ops 的 shell 模拟器，PATH 垫片无效）。真实磁盘错误未覆盖。
>
> **这些钩子只用于阶段 2，交付前随探针一起删除。**

## 3. 安装

```bash
bash ".../install-probe.sh"            # 仅主探针
bash ".../install-probe.sh" --with-any # 加 z.any 探针
```

安装脚本**不再在段前添加空行**：直接接在文件末尾，卸载时也只需要删段本身，不需要猜哪一行是安装加的。原文件以空行结尾的边界（BLANK 用例）已被覆盖。

## 4. 执行顺序

1. 完全退出 DSH，确认无残留进程
2. 备份并记录 `cordis.patch.yml` 的 sha256
3. 运行安装脚本，记下输出的备份文件名
4. 启动 DSH
5. `probe_any_roundtrip` → 记录 `ok` / `diskPersisted` / `persistDelayMs` / `conditions` / `recentProfileFiles`
6. `probe_control_test` → 观察是否重载（返回是否送达），看 `probe-any.trace.jsonl`
7. `probe_config_test` → 记录 `testPassed` / `restoreOk` / `persistDelayMs`
8. 看 `trace.jsonl` 里 `kind:"probe"` + `what:"agentPresets"`，确认真实 preset ID
9. 按真实 ID 用 `probe_set_policy` 调整策略，再跑 V5 采集
10. 卸载，核对“逐字节还原”

## 5. 结果怎么读

### `probe_any_roundtrip`

六项条件：`readBackOk` / `deepEqual` / `diskPersisted` / `restored` / `patchReadableAfterRestore` / `noResidual`。

- `diskPersisted` + `persistDelayMs` 是阶段 2 最重要的输出：**是否落盘、延迟多久**
- `recentProfileFiles` 列出 profile 目录最近修改的文件——如果写入其实落在别的文件，这里能看出来
- `ok: true` 表示六项全过；任何一项失败都保留原始布尔值

### `probe_config_test`

`testPassed`（写入可观察 + 落盘确认 + 无残留）与 `restoreOk`（原值还原）分开，`ok` 要求两者。

## 6. 卸载

```bash
bash ".../uninstall-probe.sh" --dry-run
bash ".../uninstall-probe.sh" --force-clean-dirs
```

## 7. 卸载后验证

```bash
P=~/.dsh/profiles/desktop
grep -n "persona-manager-probe\|probe-any-schema\|阶段 2 验证探针" "$P/cordis.patch.yml" || echo "OK: 无残留"
ls "$P/node_modules" | grep probe || echo "OK: 模块无残留"
sha256sum "$P/cordis.patch.yml"    # 与基线比对
```

## 8. 已知未验证

| 项 | 说明 |
|---|---|
| 真实 cp 失败 | 只用注入钩子覆盖了回滚代码路径 |
| SIGKILL 残留 | EXIT trap 对强杀无效；预检会拒绝并按提示手工清理 |
| preset ID 默认值 | `daily-chat` / `dlsite-voice-translator-lite` 是推测值，**先用 `agentPresets` 探测记录确认** |
| `probe_restore` 语义 | 恢复的是约定默认值，会覆盖 profile 里已有同名配置 |
| API 名称正确性 | 由 `api-check` 记录实际 `typeof`，跑一次就能确认哪些调用真实存在 |

---

## 9. 阶段 2 实测结果（2026-11-25，desktop profile）

### 9.1 环境与恢复

| 项 | 值 |
|---|---|
| 基线 sha256 | `b1c4f7dbf8d8b802dfa972945bb3d41bba03ec9bd3105a78bd9cba21a8e478b6` |
| 卸载后 sha256 | `b1c4f7dbf8d8b802dfa972945bb3d41bba03ec9bd3105a78bd9cba21a8e478b6` |
| 残留 | patch 0 行、node_modules 无探针目录 |
| 恢复方式 | 用基线副本还原 + 删除探针目录（**不是**卸载脚本，原因见 9.6） |

### 9.2 api-check（启动时自检）

```
ctx.on / ctx.effect / ctx.get / ctx.systemPrompt.variable / ctx.systemPrompt.section
ctx.get("agents").currentInitiator / ctx.get("agentPresets").presetForSession
ctx.get("agentPresets").list / ctx.get("tools").register
ctx.get("configEditor").configuration                    → 全部 function
ctx.settings.update → throw:cannot get property "settings" without inject
```

**第一条结论**：`ctx.settings` 访问在未 `inject` 时**直接抛错**，不是返回 undefined。探针最初只 inject `systemPrompt`，所有写入工具全部失败。逐项求值的 api-check 是唯一能立刻看到这一点的地方。

### 9.3 V1：preset 身份识别

真实 preset ID（`agentPresets.list()`，共 10 个）：

```
standard, ptc, minimal, cordis, ops-ptc,
illustrious-prompt-smith, vtuber-subs-translator,
daily-chat, dlsite-voice-translator, dlsite-voice-translator-lite
```

**同一会话里两个来源不一致**：

```
headerPreset: "daily-chat"     ← session.header.agentPreset（创建时快照）
preset.id:    "cordis"         ← presetForSession(session)（当前选择）
```

结论：`presetForSession()` 才是权威来源，`header` 只是创建时的记录。设计文档「主用 presetForSession，header 兜底」的判断正确。

**还存在无 agent 的组装路径**：

```
contextKeys: ["scope","signal"]，agent 缺失 → status=no-session → 必须 fail-closed
```

这种请求（如会话标题）必须跳过，不能因为拿不到身份就默认注入。

### 9.4 V5：按 preset 注入隔离（端到端实证）

同一会话（preset = `cordis`），只改 `presetPolicies`：

| 步骤 | provider 决策 | 下一轮 system prompt |
|---|---|---|
| `cordis: inherit` | `inject / policy-inherit` | **出现 `<<CMP_PROBE_MARKER>>`** |
| `cordis: exclude` | `skip / policy-exclude` | **marker 消失** |

这是最直接的证据：不是日志推断，而是模型实际收到的 system prompt 变化。且**无需重启、无需重建会话**，下一轮即生效。

### 9.5 V3：配置写入与恢复

```json
{ "ok": true, "testPassed": true, "restoreOk": true, "persistenceMode": "sync",
  "diskPersisted": true, "persistDelayMs": 1, "persistPollAttempts": 1,
  "restoreExact": true, "markerResidualAfterRestore": false }
```

**结论**：`settings.update` 是同步落盘（1ms），恢复精确，无残留。

### 9.6 z.any() 往返：写入成功，但恢复异常

```json
{ "ok": false,
  "diskPersisted": true, "persistDelayMs": 0,
  "readBackOk": true, "deepEqual": true,
  "restoreOk": true, "restoreExact": false,
  "diskMarkerResidualAfterRestore": true,
  "recentProfileFiles": [{ "name": "cordis.patch.yml", ... }] }
```

- **正面**：`z.any() + volatile` 能写入、能落盘（0ms）、能原样读回（深比较一致）。写入落点确认为 `cordis.patch.yml`。
- **异常**：写回 `{}` 后，运行时读到的仍是样本，patch 里 marker 残留。

**同时发现一个结构性问题**：`configEditor.edit` 只匹配**非 insert 的顶层条目**：

```js
document.contents.items.findLastIndex(item =>
  isMap(item) && getIn([index,"id"]) === id && !item.has("insert") && ...)
```

所以通过 `- insert:` 注册的插件，第一次 `settings.update` 会在 patch 里**新建一条顶层条目**，与 insert 里的那条重复：

```yaml
- insert:
    - id: probe-any-schema
      name: probe-any-schema
- id: probe-any-schema          ← configEditor 新建的
  name: probe-any-schema
  config: { value: {...} }
```

`entries()` 还会把同 id 的重复条目过滤掉。z.any 恢复异常**很可能与此有关**，但尚未定论。

### 9.7 V6：llm/stream 捕获缺陷

`options.system` 为空，system prompt 来自 `messages[role=system]`，但那是**会话历史里的 system 堆叠**（`messageRoles` 里有多个 system/developer），不代表本次组装结果。

因此本轮 `hasMarker` 数据不能用于逐字节对照。V6 若要做，需要改为只取**最后一个** system message，或改用其它路径。

### 9.8 对阶段 3 的影响

1. **settings 可以承载配置**（V3 完全成功）。
2. **z.any() 能存能读，但清除路径不可靠**。建议 `extensionsRaw` 用 `z.string()` 存 JSON 文本，规避 `z.any()` 的引用/重复条目问题。
3. **正式插件必须用 `- insert:` 或做成 bundle**，不能用裸顶层 `- id:`——顶层条目只能覆盖已有行，无匹配行会被 loader 跳过（§9.9 实测）。
4. 卸载脚本必须同时处理「insert 段」和「configEditor 新建的顶层条目」——本轮是手工用基线还原的，脚本本身有缺口。

### 9.9 合并语义实验（重启后实测，定案）

用一个**独立的最小探针** `probe-merge-schema` 跑完整实验，每步直接快照 patch 文本，不看 `.get()` 读回。

| 步骤 | 操作 | 实测结果 |
|---|---|---|
| M1 | `update({box:{a:1,b:2}})` | patch 出现 `a: 1` `b: 2` |
| M2 | `update({box:{c:3}})` | **a、b、c 同时存在** |
| M3 | `replace({box:{}})` | **box 被清空为 `{}`**，但 config 行仍在 |
| A1 | `list [x,y] → [z]` | 只剩 `z` |
| S1 | `text = JSON 文本` | 读回 90 字符，与写入**完全一致** |

#### 结论（运行时确认）

1. **`update` 对普通对象是递归合并**，写 `{}` 删不掉任何键。z.any 探针的恢复失败与 `- insert:` 注册、重复条目无关——更可能就是合并语义本身。但注意：probe-merge 的 `box` 字段**同样声明为 `z.any()`**，所以**不能完全排除** z.any 的因素；只能说合并行为与 `mergeLayers` 的源码定义一致，而源码不区分字段类型。
2. **`replace` 是唯一的对象清空路径**。它是 merge 到 inherited 而非 current，所以 `replace({box:{}})` 得到空 box。
3. **`replace` 会留下脏 config 行**：清空后 patch 里仍是 `box: {}`，`isDeepStrictEqual(next, inherited)` 没触发删除分支（当时 `list`/`text` 已有值）。功能上无害，但 patch 不够干净。
4. **数组是整体替换**，与源码注释一致。
5. **字符串 JSON 往返完全一致**（含中文、引号、反斜杠、嵌套）。YAML 会把长字符串折行，所以原文不会在 patch 里连续出现，但读回逐字节相同。

#### 对阶段 3 的最终影响

| 项 | 决定 |
|---|---|
| `extensionsRaw` | **用 `z.string()` 存 JSON 文本**（S1 已验证）；不要用 `z.any()` 对象 |
| 对象字段清除 | 必须用 `replace`，`update` 做不到；接受 patch 里可能留 `xxx: {}` |
| 数组字段 | 直接 `update` 即可，整体替换 |
| 正式插件注册方式 | **必须走 `- insert:` 或做成 bundle**——顶层 `- id:` 新条目在没有匹配现有行时会被 loader 跳过（本轮实测：写成顶层条目，重启后 loader entries 里根本没有它） |

> **更正**：上一轮建议「正式插件用顶层条目注册」是错的。顶层条目只能**覆盖已有行**，新插件必须 insert 或 bundle 化。insert 的 config 会被 configEditor 写成新的顶层条目（9.6 已记录）——但这一点**不构成 bundle 化的优势**，因为 `dsh-cosplay` 自己也是 insert，行为完全相同（§10.1）。

#### 跨重启持久化（待补）

S1 的字符串在下次自然重启后可由 `probe_merge` 的 `apply` trace 回读验证。本轮未再重启，标记为待确认。

---

## 10. 阶段 2 关闭声明

### 10.1 证据分级（收紧后的表述）

**机器实测，可直接引用**：

| 项 | 证据 |
|---|---|
| 合并语义 | M1→M2：`{a:1,b:2}` 后写 `{c:3}`，a/b/c 共存于 patch（直接读文件） |
| replace 可清空对象 | M3：`replace({box:{}})` 后 box 变为 `{}` |
| 数组整体替换 | A1：`[x,y]` → `[z]` 只剩 z |
| 字符串 JSON 同进程往返 | S1：90 字符样本读回逐字节一致 |
| settings 同步落盘 | V3：`persistDelayMs=1`，`restoreExact=true`，无残留 |
| preset 隔离 | V5：同一会话改策略，provider 决策 `inject→skip` 翻转 |
| 无 agent 的组装路径存在 | `contextKeys:["scope","signal"]` |
| `presetForSession` 与 header 不一致 | 同一会话 `header=daily-chat` / `preset=cordis` |

**agent 自述，仅作辅助**：

- 「我这一轮的 system prompt 里出现了 marker，下一轮消失了」——这是模型自身观察，**不是 harness 采集的机器证据**，不可复现、不可外部核验。V5 的正式证据应以 provider 决策日志 + 后续的 harness 侧比对为准。

**未完成，不得写成已通过**：

| 项 | 状态 | 影响 |
|---|---|---|
| V6 逐字节对照 | **未完成** | 验收 §12 第 2、7 条**无数据支撑**。`llm/stream` 捕获的是历史 system 堆叠，`hasMarker` 不可用 |
| S1 跨重启持久化 | **未验证** | 只有同进程往返；不能宣称"字符串方案跨重启可用" |
| preset 谁是权威 | **推断** | 只观察到一次不一致，未做"切换 preset 后两者联合变化"实验 |
| bundle 是否更干净 | **已撤回** | `dsh-cosplay` 自己也是 insert，config 同样写成顶层行；"bundle 更干净"无依据 |
| 卸载器删净顶层 config 行 | **未实现** | 本轮用手工基线还原，不算卸载验证 |

### 10.2 下次重启窗口必须合并做的四件事

1. **V6**：改用 `system-prompt/assemble` 之后的组装结果采集，与"未装插件的 desktop 基线"比对 SHA-256；
2. **S1 跨重启**：重启后读 `extensionsRaw` 等价样本；
3. **preset 一致性**：同一会话切换 preset，记录 `presetForSession` 与 `header` 的联合变化；
4. **卸载验证**：卸载器删掉 insert 段 + 顶层 config 行，逐字节比对基线。

四项必须一起做，否则这次重启只买到部分证据。

### 10.3 交接给阶段 3 的硬门槛

- 卸载器：同时处理 ①模块目录 ②insert 段 ③顶层 config 行；`replace` 留下的 `xxx: {}` 也属脏数据。
- 注册方式：**沿用 `- insert:`**（与原插件一致），不额外追求 bundle 的"干净"。
- `extensionsRaw`：字符串 JSON，格式 `{"v2":{},"internal":{}}`。
