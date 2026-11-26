# 走 GitHub Release 发布（不需要 npm 账号）

> 适用于 npm 网页无法访问的情况。市场收录时用 `tarball:` 字段指向 GitHub Release 附件，安装不需要 npm。

## 准备物

| 文件 | 位置 |
|---|---|
| 源码目录 | `E:\AI\DSH工作区\dsh-persona-manager\` |
| 发布包 | `E:\AI\DSH工作区\dsh-persona-manager-0.2.0.tgz` |

`package/` 下 15 个文件：`package.json`、`cordis.patch.yml`、`icon.svg`、`locale/*.json`、`src/*.js`、`README.md`、`LICENSE`。

## 一、建仓库并推送

在 GitHub 新建公开仓库，名字 `dsh-persona-manager`，**先不要勾选任何初始化文件**（README、.gitignore 都不要）。

然后在 `E:\AI\DSH工作区\dsh-persona-manager` 下执行：

```bash
git init
git add .
git commit -m "0.2.0: per-mode persona control for DSH"
git branch -M main
git remote add origin https://github.com/<你的用户名>/dsh-persona-manager.git
git push -u origin main
```

`.gitignore` 已经排除了 `*.tgz`、`*.zip`、`backup/`、`probe*/`、`node_modules/`，不会把调试残留推上去。

推送后给仓库加 **`dsh-plugin`** topic（仓库首页右侧 ⚙️ → Topics）。

## 二、补仓库地址字段

推送完成后，在 `package.json` 里补三行（把 `<你的用户名>` 换成实际值）：

```json
"repository": {
  "type": "git",
  "url": "git+https://github.com/<你的用户名>/dsh-persona-manager.git"
},
"homepage": "https://github.com/<你的用户名>/dsh-persona-manager#readme",
"bugs": {
  "url": "https://github.com/<你的用户名>/dsh-persona-manager/issues"
},
```

改完提交推送。这些字段只影响展示，不影响安装。

## 三、建 Release 并上传 tarball

GitHub 仓库页 → **Releases** → **Create a new release**

- **Tag**: `v0.2.0`（新建 tag）
- **Title**: `0.2.0`
- **Description**: 一句话说明即可，例如

  ```
  Per-mode persona control for DeepSeek Harness. One shared role library; each mode either follows the current role or gets its own card or prompt. A mode with neither receives no persona text at all.
  ```

- **附件**: 上传 `E:\AI\DSH工作区\dsh-persona-manager-0.2.0.tgz`

发布后附件地址是：

```
https://github.com/<你的用户名>/dsh-persona-manager/releases/download/v0.2.0/dsh-persona-manager-0.2.0.tgz
```

**注意**：文件名里带版本号，所以必须钉住 tag（上面这种形式），不能用 `latest/download/`。用 `latest/download/` 的话，下次发版这个链接会 404。

## 四、给 awesome-dsh-plugin 提 PR

新增文件 `data/plugins/<你的用户名>__dsh-persona-manager.yml`：

```yaml
url: https://github.com/<你的用户名>/dsh-persona-manager
name: <你的用户名>/dsh-persona-manager
category: identity
tarball: https://github.com/<你的用户名>/dsh-persona-manager/releases/download/v0.2.0/dsh-persona-manager-0.2.0.tgz
description:
  en: Per-mode persona control: one shared role library, and each mode either follows the current role or uses its own card or prompt, with no persona text at all when neither is set.
  zh: 按模式控制角色设定：一份共享角色库，每个模式要么跟随当前角色，要么使用自己的角色卡或提示词；两者都没设时完全不注入角色文本。
```

要点：

- `category: identity` —— 分类枚举里最贴身份/人设的一项。
- `name` 用 `owner/repo`，不是 npm 包名。
- 描述里**不要**写「比 xxx 更好」这类比较，也不要写没有的功能。
- 提 PR 前确认仓库创建满 **1 天**（CI 会自动检查，这是硬门槛）。

## 五、PR 里可能被问到的问题

市场里已经有一个功能相近的插件 `@hxql/dsh-persona-manager`（全局默认 + 会话级覆盖）。评审大概率会问区别，答案写清楚：

> 它按会话手动切换（每个会话自己选人设），本插件按**模式**自动分派：翻译预设永远不带角色，聊天预设永远带，不用每次开会话都点一次。另外每个模式可以配独立角色卡和自己的思考风格。

## 六、以后补 npm（可选）

有梯子之后可以补：

1. 浏览器开代理注册 npm 账号
2. 账号设置里生成 Access Token（Automation 类型）
3. 在 `E:\AI\DSH工作区\dsh-persona-manager` 下写 `.npmrc`：

   ```
   //registry.npmjs.org/:_authToken=<token>
   registry=https://registry.npmjs.org/
   ```

4. 执行 `npm publish --access public`（如果没有 npm CLI，用 pnpm：`pnpm publish --no-git-checks`）

本地 `registry.npmjs.org` 是通的（实测 200），只有网页版被 Cloudflare 挡，所以只要有 token，发布不受影响。

补上 npm 之后，把 awesome 条目里的 `tarball:` 换成 npm 发布即可——市场会优先用 npm 包。

## 检查清单

- [ ] GitHub 仓库已建，名字 `dsh-persona-manager`
- [ ] 代码已推送，`dsh-plugin` topic 已加
- [ ] `package.json` 补了 repository / homepage / bugs
- [ ] Release `v0.2.0` 已建，tgz 已上传，链接可下载
- [ ] awesome PR 文件已提交，含 `tarball:` 字段
- [ ] 仓库创建已满 1 天
