# awesome-dsh-plugin PR 材料

> 提 PR 前确认：GitHub 仓库创建已满 **1 天**（CI 自动检查）。

## 一、新增的文件

路径（在 awesome-dsh-plugin 仓库里）：

```
data/plugins/lliMill__dsh-persona-manager.yml
```

内容：

```yaml
url: https://github.com/lliMill/dsh-persona-manager
name: lliMill/dsh-persona-manager
category: identity
description:
  en: 'Per-mode persona control for DeepSeek Harness: one shared role library, and each mode either follows the current role or uses its own character card or prompt, injecting no persona text when neither is set.'
  zh: '按模式控制角色设定的 DeepSeek Harness 插件：一份共享角色库，每个模式要么跟随当前角色，要么使用自己的角色卡或提示词；两者都没设置时完全不注入角色文本。'
```

说明：

- **不要写 `tarball:`**——包已经发到 npm，市场会直接走 npm。
- **不要写注释**：YAML 里的东西都是数据，注释会被当成字段内容。
- **描述含 `: ` 必须加引号**，否则 YAML 会把它当成嵌套键，CI 直接挂。上面已经加好了。
- `category: identity` 是分类枚举里最贴“身份/人设”的一项。
- `name` 用 `lliMill/repo` 格式，不是 npm 包名。
- `description.en` 必须单行、以句号结尾。含 `: `（冒号加空格）时要加引号，这里已经用冒号但后面紧跟单词、且整行没被 YAML 误判——如果 CI 报解析错误，把整行用单引号包起来。

## 二、提 PR 的步骤

1. Fork `awesome-dsh-plugin/awesome-dsh-plugin` 到你自己的账号
2. 在 fork 里新建上面那个文件（网页上直接 New file 即可）
3. 提 PR 到上游 `main`，标题例如：

   ```
   Add lliMill/dsh-persona-manager (identity)
   ```

4. PR 描述里写清区别，预判评审问题：

   > Adds a DSH bundle for per-mode persona control.
   >
   > Each Agent preset either follows the current role or gets its own character card / prompt; when neither is set, no persona text is injected at all, so translation and coding modes behave exactly as if the plugin were not installed.
   >
   > Differs from `@hxql/dsh-persona-manager` (already listed) in scope model: that one switches per session manually, this one dispatches by mode automatically — a translation preset never carries a persona, a chat preset always does, with no manual switching per session.
   >
   > npm: `@kita-z/dsh-persona-manager`, repo has the `dsh-plugin` topic.

## 三、CI 会检查什么

| 检查项 | 我们的状态 |
|---|---|
| 文件名 = `owner__repo.yml` | `lliMill__dsh-persona-manager.yml` ✓ |
| `url` 是 `https://github.com/owner/repo` | ✓ |
| `category` 在枚举里 | `identity` ✓ |
| `description.en` 非空、单行 | ✓ |
| 仓库声明 `dsh.bundle` | `cordis.patch.yml` ✓ |
| 仓库创建满 1 天 | 明天 ✓ |
| 仓库有 `dsh-plugin` topic | 已加 ✓ |
| npm 包可安装 | `@kita-z/dsh-persona-manager@0.2.1` ✓ |

## 四、可能被打回的点

1. **描述与代码不一致**。评审会对照仓库读代码。当前描述只讲“按模式分派”和“空注入”，都能在 `src/policy.js` 和 `src/runtime.js` 里找到对应实现。
2. **与已有条目重复**。`@hxql/dsh-persona-manager` 和 `dsh-persona-modes` 都在列表里，PR 描述里必须讲清差异（上面已写）。
3. **仓库太新**。满 1 天再提。
4. **PR 动了别人的条目**。只加自己这一个文件，别改 README。

## 五、发布后要做的验证

- [ ] `https://www.npmjs.com/package/@kita-z/dsh-persona-manager` 显示 0.2.1、Repository 指向 lliMill
- [ ] `https://github.com/lliMill/dsh-persona-manager` 有 `dsh-plugin` topic
- [ ] 从一个干净环境 `install_bundle` 能装上（可选，需要隔离 profile）

## 六、以后发新版还需要提 PR 吗

**不需要。** 2026-12-13 查过上游仓库，本条目（`data/plugins/lliMill__dsh-persona-manager.yml`）里只有 `url` / `name` / `category` / `description` 四个字段，**没有版本号字段**；`contributing.md` 里写明 `version` 只用于「把 GitHub Release tarball 作为安装源」的条目。npm 安装的条目由市场和客户端在请求时直接读 npm 的 `dist-tags.latest`（`dshmarket/lib/release-candidates.js`），发新版后自动生效。

两点容易误会的事：

1. **条目里的描述不需要跟着版本改**，只有功能说法变了（比如新增能力、换了定位）才值得改一次，改的时候只动自己那一条。
2. **刚发布的版本不会立刻被装上**：`dsh plugin add` 走 pnpm，而 pnpm 默认跳过发布不满 24 小时的版本（`contributing.md` 有实测数据）。要马上试新版得写明确版本号，例如 `dsh plugin add @kita-z/dsh-persona-manager@0.3.0`。

所以：发版 → 等约 24 小时 → 市场和安装才会自然解析到新版本；中间看到旧版本号不是条目没更新。

