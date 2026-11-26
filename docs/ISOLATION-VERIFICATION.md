# 隔离环境验证记录

> 验证对象：`dsh-persona-manager`（0.1.0 开发版）
> 环境：Windows + DeepSeek Harness **0.2.2-rc.5**，隔离 home，非日常 profile
> 结论：**隔离环境内的加载、写入、持久化、卸载、工具调用链路成立**；生产环境未验收。

## 1. 隔离方式

```bash
DSH_HOME="E:\AI\DSH工作区\dsh-test-root\dsh-home"
DSH_AGENTS_HOME="E:\AI\DSH工作区\dsh-test-root\agents-home"
DSH_PROFILE_DIR="E:/AI/DSH工作区/dsh-test-root/dsh-home/profiles/web"
```

- 测试根为新建空目录，非链接/junction
- `web` profile 由 `--dump-default-config` 从官方模板初始化
- 服务一律绑定 `127.0.0.1`，`--port 0` 由系统分配
- 日常 `desktop` profile 全程未参与，patch 哈希始终为 `b1c4f7db…`

## 2. 验证矩阵

| 项 | 方法 | 结果 |
|---|---|---|
| 插件加载 | 启动实例，抓 stdout | ✅ `[persona-manager] loaded (entry=persona-manager, tools=8/8)` |
| 工具注册 | 同上（`tools=8/8`） | ✅ 8 个全部注册 |
| 工具定义可见 | `ctx.tools.get('persona_upsert')` 只读探测 | ✅ `get=true` |
| 解析为可执行 | `ctx.tools.executable('persona_upsert')` | ✅ `executable=true` |
| `settings.update` 落盘 | probe 直接写 | ✅ patch 出现真实 config 块 |
| 重启后持久化 | 第二次启动只读回 | ✅ `roleCount=1`，关键字段完整 |
| 真实 config 块形态 | 观察 configEditor 输出 | ✅ 已记录（见 §3） |
| 真实 config 块卸载 | 带 `--baseline` 卸载 | ✅ 逐字节还原基线 |
| 空数组字面量 `[]` 的装卸 | 模板 patch | ✅ 移除 / 补回均正确 |
| 非 ASCII 路径 | 工作区含中文 | ✅ 修复 awk 后可用 |
| **工具调用** | `ctx.tools.execute()` 单次调用 | ✅ `isError=false`，写入生效 |

### 工具调用实测记录

```
[probe-call] settled results=1 concluded=false
[probe-call] callId=probe-call-1 isError=false
[probe-call] content=[{"type":"text","text":"已保存角色「工具调用测试角色」(probe-call-role)。"}]
[probe-call] after roleCount=1 ids=["probe-call-role"]
```

判定依据：`results[0].result.isError === false`、`callId` 与提交一致、`content` 为正常工具文本、配置里出现对应角色。未使用重试。

## 3. 真实 `configEditor` 输出形态

```yaml
- id: persona-manager
  name: dsh-persona-manager
  config:
    roles:
      - id: probe-test-role
        name: 隔离测试角色
        emoji: 🧪
        scenario: ""
        character_version: "1"
        tags:
          - probe
          - isolated
        extensionsRaw: '{"v2":{},"internal":{}}'
```

观察到的特征：数组展开为多行、空串写作 `""`、`extensionsRaw` 用单引号（内容含双引号）。均落在卸载器白名单容错范围内。

## 4. 关键哈希

| 对象 | SHA-256 |
|---|---|
| 测试 profile 基线 patch | `ef189a8c27db6d63930aa3046a3040482e952eafcb7487c644d508e8d461f027` |
| 日常 desktop patch（全程未变） | `b1c4f7dbf8d8b802dfa972945bb3d41bba03ec9bd3105a78bd9cba21a8e478b6` |

## 5. 过程中发现并修复的真问题

| 问题 | 影响 | 修复 |
|---|---|---|
| `inject` 缺 `tools` | 插件加载成功但 0 个工具注册 | 加入 `inject` |
| 模板 patch 为 `[]` 字面量 | 追加后 YAML 非法，解析失败 | 安装时移除、卸载时补回 |
| `awk` 读不了非 ASCII 路径 | 中文路径下装卸中断 | 改为 `cd` + 相对文件名调用 |

这三项都**本轮离线测试未覆盖**，只能靠真实加载暴露。

## 6. 未验证清单（不得外推）

| 项 | 说明 |
|---|---|
| 其余 7 个工具 | 只实测了 `persona_upsert`；list/show/switch/remove/import_v2/migrate_preview/migrate_apply 未逐个验证，**不假定风险更低** |
| 审批 / guard / 沙箱 | 本次未触发，未观察到拦截；但未验证 ask 策略下的行为 |
| `DSH_AGENTS_HOME` | 全程未触发，等于未测 |
| 回滚失败路径 | 需构造"删目录也失败"场景，未覆盖 |
| `mv` 的 Windows/MSYS 中断语义 | 未验证 |
| 日常 profile 真实安装 | 未执行 |
| 其他 patch 结构 / 其他路径 | 未推广 |
| 写入是否可能落到测试根之外 | 未做系统级监控，不能证明 |

## 7. 证据与文件处理

测试根：`E:\AI\DSH工作区\dsh-test-root\`

- 六份启动日志已把 `token=` 替换为 `<redacted>`
- **`dsh-home/.credentials.yaml` 与 `dsh-home/.anonymous-user-id` 已删除**（未读取内容、未备份）。删除前确认：测试实例已停止、测试根与父目录均非链接/junction、两文件均为普通文件
- 含**虚构**角色数据的位置：**2 份 patch 快照**（`before-probe-cleanup.patch.yml`、`before-uninstall-with-config.patch.yml`）+ **3 份日志**（`web-call.log`、`web-read.log`、`web-write.log`，日志中为角色摘要字段）
- 其余日志、快照、基线、安装备份保持不动
- 已尝试 `chmod 700` 限制测试根权限，但该文件系统上 `ls` 显示仍为 `drwxrwxrwx`——**权限限制未确认生效**
- 测试根**未删除**，作为对照样本保留
