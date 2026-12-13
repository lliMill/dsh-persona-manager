# 发布清单

面向 `dsh-persona-manager` 0.2.0 的首发。分成「硬门槛」「发布步骤」「已知坑」三部分。

## 一、硬门槛（对照 awesome-dsh-plugin 的收录要求）

| 要求 | 状态 |
|---|---|
| `package.json` 声明 `dsh.bundle.patch` | ✅ `./cordis.patch.yml` |
| 根目录有 `cordis.patch.yml` | ✅ |
| 仓库有真实可用的代码 | ✅ 168 项测试 |
| 仓库创建满 1 天 | ⬜ 建仓后需等一天才能提 PR |
| 仓库加 `dsh-plugin` topic | ⬜ 建仓后设置 |
| 描述属实、不带营销词 | ✅ 按实际功能写 |
| 官方 `@deepseek-ai/*` 用 peerDependencies | ✅ |
| peer 范围带显式预发布分支 | ✅ 三段 `||` |
| 能通过 npm 安装 | ⬜ 待 npm 发布后验证 |

## 二、发布步骤

### 1. 注册 npm 并登录

```bash
npm login
```

第一次注册要去 https://www.npmjs.com/signup，需要一个邮箱。用户名会成为包名 scope 之外的发布者身份。

### 2. 建 GitHub 仓库

仓库名建议就叫 `dsh-persona-manager`，公开仓库，加上 topic `dsh-plugin`。

然后把 `package.json` 里的 `repository` 字段补上：

```json
"repository": {
  "type": "git",
  "url": "git+https://github.com/<你的用户名>/dsh-persona-manager.git"
}
```

顺手把 `homepage` 和 `bugs` 也可以填上，npm 页面会好看一些。

### 3. 发布到 npm

在包目录里：

```bash
npm publish --access public
```

**发布后不要立刻相信输出。** 新建包名有可能先只留一个 `0.0.0-stage` 占位，或者版本登记了但 tarball 还 404。按指南的说法，要用产物判断：

```bash
curl https://registry.npmjs.org/dsh-persona-manager
```

确认两件事：

- `dist-tags.latest` 等于 `0.2.0`
- `dist.tarball` 指向的地址能下载

如果 latest 还是 `0.0.0-stage`，把同一个版本再发一次（`npm publish` 会失败说版本已存在，或者需要 `npm unpublish` 后重发——按实际情况处理）。

### 4. 提 PR 给 awesome-dsh-plugin

新增一个文件 `data/plugins/<owner>__dsh-persona-manager.yml`：

```yaml
url: https://github.com/<owner>/dsh-persona-manager
name: <owner>/dsh-persona-manager
category: identity
description:
  en: Per-Agent preset persona control, with one shared role library where each preset either inherits the current role or receives no persona text at all.
  zh: 按 Agent 预设控制人格注入：一份共享角色库，每个预设要么继承当前角色，要么完全不注入人格文本。
```

`category` 的取值里，`identity` 是身份类，和这个插件的实际用途最贴（`ui` 偏界面，`tools` 偏工具集）。

注意：**一行就是全部投稿**，不要动 README（那是脚本生成的）。如果想本地自查，克隆那个仓库后跑：

```bash
npm ci && node scripts/generate-readme.mjs
```

它会用和 CI 相同的校验规则跑一遍，文件名或 URL 写错会直接报错。

## 三、已知坑

**peer 范围的预发布陷阱。** node-semver 只有在范围里某个比较符与目标的 `major.minor.patch` 元组完全一致、且自身带预发布标签时，才会放行预发布版本。本包的写法是四段：

```
>=0.2.0-rc.1 <0.2.1-0 || >=0.2.1-rc.1 <0.2.2-0 || >=0.2.2-rc.1 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0
```

这四段各自在 0.2.0 / 0.2.1 / 0.2.2 / 0.3.0 元组上带了 `-rc` 比较符，所以能覆盖当前 harness 的全部 rc 版本。写成 `>=0.2.0-rc.2 <0.3.0-0` 会静默排除 0.2.1-rc.x 和 0.2.2-rc.x；写成 `<0.4.0-0` 而不写第四段，则会静默排除 0.3.0-rc.1 这类 0.3 线预发布（DSH 0.3.0-rc.1 就是这么被拒的）。

**市场图标和包内图标是两回事。** 包里的 `icon.svg` 是插件页显示的图标；awesome 条目里可选的 `icon:` 字段要的是 GitHub 图床上的**位图**（png/jpg/webp，不收 SVG），用于市场卡片。想让它更好看就把 SVG 导出成 180×180 PNG 传到仓库里，再填那个地址；不填会回退成 GitHub 头像。

**本地 link 安装时 pnpm 会抱怨 peer 未解析。** 这是 link 安装特有的，npm 正式安装不会有这个问题，不影响功能。

## 四、发布后要做的验证

1. 换一个干净的 `DSH_HOME`，用 `plugin_manager install_bundle` 从 npm 装一次，确认能装、能开、设置页正常。
2. 确认 `persona_*` 工具都在（8 个）。
3. 确认图标与标题在插件页显示为「角色性格管理」/「Cosplay manager」。
