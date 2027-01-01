# Astro Blog Studio

浏览器端、纯前端的 Markdown 博客工作台：用 GitHub API 直接读写内容仓库里的 Markdown，不需要后端服务器，也不把令牌交给任何第三方。

源码：<https://github.com/God-2077/astro-blog-studio>

网站：<https://sakura.ksable.top/>

![工作台](docs/screenshots/dashboard.png)
![编辑器](docs/screenshots/editor.png)
![夜间工作台](docs/screenshots/night-dashboard.png)
![夜间编辑器](docs/screenshots/night-editor.png)

## 快速开始

```bash
cd astro-blog-studio
pnpm install
pnpm dev
```

打开 <http://localhost:5173>；先看界面：<http://localhost:5173/?demo=1>。在草稿箱中，点击顶栏品牌或空白处可返回文章列表，已存草稿会保留。演示提示条可在 Astro 博客和 Daybook 之间切换，也可用 `?demo=1&daybook=1` 直接进入 Daybook。两个示例仓库的修改互相独立，切换时保留。刷新会恢复示例内容并保留当前模式，点击「退出演示」可离开。

- 单元测试：`pnpm test`
- 类型检查 / 静态检查 / 构建：`pnpm typecheck`、`pnpm lint`、`pnpm build`
- 完整测试命令、覆盖清单与测试仓库：[docs/testing.md](docs/testing.md)
- 版本号：`package.json` 的 `version` 是唯一来源（顶栏与配置导出都读它）。`pnpm install` 会通过 `prepare` 把 `core.hooksPath` 指向 `.githooks/`，之后每次 `git commit` 自动把修订号 +1 并加入本次提交；手工升版用 `pnpm version:bump minor|major`（那次提交不会再次 +1）。合并/变基/拣选/回滚中的提交不升版；`SKIP_VERSION_BUMP=1 git commit` 或 `git commit --no-verify` 可跳过。已有克隆可执行 `pnpm hooks:install` 启用。

> 自动测试使用 `astro-blog-content-test` 专用测试仓库；真实的 `astro-blog-content` 请单独创建一个只授权它的 fine-grained token；测试 token 不要用于生产。

## 使用与安全

同步支持 0 字节的文本文件。工作台用文件名显示空文章。清空已有文件后，下次检查更新会替换原有摘要和正文。

要使用**离线写作**，请先联网连接仓库，让浏览器缓存应用并完成文章同步。之后即使断网或暂时连不上 GitHub，也能在同一浏览器解锁、新建文章、搜索和编辑已缓存的文章。打开缓存副本时会提示内容可能已过时。点「保存草稿」可把修改加密保存在本机。恢复连接后，检查内容再盖章提交。

用 `#/edit?path=test.md&repo=God-2077/astro-blog-content-test` 直达已配置的仓库。省略 `repo` 使用当前仓库，`path` 从仓库根目录算起。文件不存在时可选择在原路径起草，首次盖章才创建文件。按 Ctrl+S（macOS 为 ⌘S）保存。开启提交确认时，焦点会落在「确认盖章」或新稿的「确认创建」上，按 Enter 即可提交。有本地草稿时，编辑器按仓库时区并列显示本地保存时间和远程最后一次修改该文件的提交时间。

在「设置 → 编辑与预览 → 预览位置」选「侧边或底部」（默认）或「分段切换」。后者在编辑器中提供「表单 / 源文件 / 预览」。两种布局都能从预览区右上角进入应用内全屏，按 Esc 返回。

盖章前会检查当前仓库配置的表单字段。若有错误，提示会指出字段名并聚焦首个错误，修正后可继续使用原提交消息。源文件模式仍按整份文件保存。

Markdown 预览支持本地渲染 Mermaid 图表和 KaTeX 公式。可以直接勾选任务，改动可撤销，盖章时才提交。详见[预览与任务列表](docs/guide.md#预览与任务列表)。

完整内容见 [docs/guide.md](docs/guide.md)：
- **首次连接**：创建 fine-grained PAT、填写仓库/分支/根目录、选择解锁方式（设备指纹 / 密码 / 密码 + 设备双因子 / 明文免密）。连接或添加仓库时可勾选「作为 daybook 内容仓库」。首次进入 Setup 会按浏览器语言自动选择界面语言（简体中文 / 繁體中文 / 日本語 / English，其他语言回退英语），之后可在设置的外观卡切换。首次运行也可以直接「导入配置」，按当前选择的解锁方式创建保险库并恢复全部仓库、设置与 PAT。之后可在设置里添加更多仓库，每个仓库用自己的 PAT。
- **daybook 内容仓库**：为 `daily` / `post` / `pages` 结构的 astro-daybook 内容仓库提供专用模式：索引卡只显示这三个目录、`config/site.ts`、`config/links.ts` 与 `spec/about.mdx`；工作台「新建」先选日记 / 文章 / 单独页面，在「目录」左侧查看固定目录，右侧可填写多级子目录，文章和单独页面默认留空。日记标题可选，按仓库时区预填年份和 `MM-DD-NN`（如 `daily/2026/12-20-01.md`），只按目标目录当天的文件和本地草稿取最大序号加一（从 01 开始，旧格式不计）。更换子目录会重新编号，手填文件名保留；新建与编辑按类型套用仓库 `schema.ts` 对应的 frontmatter 字段（`title` 置顶、布尔字段置后，`date` / `updated` 为 datetime，`hideFrom` 为多选）；设置页隐藏可编辑的「Frontmatter 字段」；根目录固定为仓库根。
  - 在日记和文章中勾选 `cap`，即可写入 `cap: true`，要求读者通过人机验证后阅读全文。新稿默认关闭。使用前请先[配置站点 Cap 服务](docs/guide.md#daybook-人机验证)。
- **功能**：多仓库（设置里添加 / 切换 / 更新令牌 / 移除；共用同一套解锁方式；内容与排除、Frontmatter 字段、提交消息按仓库保存；切回时复用本机加密缓存）、文件索引、CodeMirror 编辑 + Markdown 实时预览（代码块高亮）、非 `.md` / `.mdx` 扩展名按纯文本编辑（不解析 frontmatter、无预览、无语法高亮）、frontmatter 表单（字段可折叠与拖拽排序，支持 date/datetime、enum/enum-list 候选、字段描述、默认值、独占一行；日期字段可一键填入当前时间；默认值只用于新建文章）、写操作与冲突处理、格式保真、提交模板、本机加密草稿箱（显式草稿 + 自动保存的草稿，多篇并存）、本机加密文章缓存 + 增量同步、真实/演示双模式、夜间外观、四语界面（简体中文 / 繁體中文 / 日本語 / English）、保险库、设置、响应式、PWA、设置页「配置导入与导出」（导出全部仓库与全局设置为一个 JSON，密码模式二次校验，demo 不含 PAT；live 可从导出的 JSON 整体恢复全部仓库、全局设置与 PAT，导入前二次确认）。
- **Frontmatter 校验与布尔项**：保存设置时会展开有误的字段分区，有误的行在字段名右侧显示警示图标，展开后原因显示在对应控件下方。已校验的字段修正后会立即更新提示，新添加的字段等到下次保存才参与校验。默认值输入框在文本和数字类型之间切换时会清空旧值。编辑器中的布尔项将字段名与复选框放在一起，按表单宽度自动排成多列，支持独占一行。
- **明文免密**：首次连接或在设置 → 安全中选择。启动时无需密码和设备指纹，直接进入工作台，无法锁定。仅数据密钥以明文保存在本机，PAT、草稿、备份与文章缓存仍加密。能使用此浏览器配置的人可以访问全部已连接仓库，请勿在共享设备启用。切回其他模式会移除明文密钥并沿用原密钥，先前复制的密钥仍有效。配置导出始终排除数据密钥。
- **安全模型**：每个仓库的 PAT 在浏览器内分别用 AES-GCM 加密保存，共用同一个数据密钥与解锁方式（设备指纹 / 密码 / 密码 + 设备双因子 / 明文免密）；密码才是安全边界；锁定会清空全部仓库令牌的内存副本，解锁后回到锁定前的页面（直接打开解锁页则回工作台）；真实仓库的草稿（含自动保存）与文章缓存均为密文；设备指纹只使用与窗口/屏幕尺寸无关的稳定特征，旧版单令牌保险库首次解锁后自动迁移。导出文件包含明文 PAT，只在浏览器内存中生成并直接下载，不写入 localStorage / CacheStorage，请妥善保管。导入文件只在内存解析、不显示 PAT；仅已解锁的真实仓库可导入，成功后整体替换现有仓库、全局设置与 PAT，文件里没有的旧 PAT 会被移除。


### 文件恢复和提交保护

- 同一文件的多个编辑会话各自保留草稿。重新打开时按时间与预览选择要恢复或丢弃的一份。「稍后」保留旧稿，继续输入会另外保存。
- 启用自动保存时，提交前先等待本机加密草稿写入成功。写入失败会中止提交，远端失败或结果未知时保留本机副本。确认删除和冲突重载期间暂停编辑。
- 读取、提交和移动的上限均为最终 UTF-8 文件 900,000 字节。部分同步失败时会标明可能过期的缓存，可点「重试」。

- 远端文件不存在时，点击「在此路径新建」会先检查本地草稿与自动备份。确认恢复后以较新的内容起草，保留编辑模式，盖章时才创建远端文件。
- 盖章期间编辑区暂时锁定。移动前校验同一提交的源文件版本和目标路径，文件树不完整时停止。源文件已变化、目标已存在或两者同时发生时，先核对提示，再选择对应操作并二次确认。提交会将当前编辑器内容（含未保存修改）写入目标并删除远端源文件。远端再次变化需重新确认。
- 检查更新后重新打开文件会读取变更，正在编辑的内容保留原有基准版本。设置和导入只接受浏览器支持的时区，旧配置中的无效时区回退为 Asia/Shanghai。

## 已知限制

完整内容见 [docs/guide.md#已知限制](docs/guide.md#已知限制)：界面四语只覆盖 UI（demo 示例文章与文档仍为中文，PWA manifest 的 `lang` 固定 `zh-CN`）；单文件编辑（无图片上传、无跨文件搜索、无版本历史、无 PR 流程）；冲突无逐行 merge；只支持 UTF-8 文本，`.md` / `.mdx` 按 Markdown 编辑，其他配置的扩展名按纯文本编辑（不解析 frontmatter、无预览）；单文件上限 900,000 字节；每个仓库需要自己的 PAT（同一仓库不同分支共用一个）；设备指纹非安全边界；草稿（含自动保存）与文章缓存仅限本机、跨设备不同步；未缓存的文件需要联网打开，恢复连接不会自动提交；Service Worker 更新不强制刷新。

## 构建与部署

```bash
pnpm build     # dist/
pnpm preview   # http://localhost:4174
```

部署到任意静态托管即可（GitHub Pages / Cloudflare Pages / Netlify / Nginx）。使用 HashRouter，不需要 SPA 重写规则。如果部署在子路径，构建时设置 `STUDIO_BASE=/studio/`（Vite `base`）：

```bash
STUDIO_BASE=/studio/ pnpm build
```

> **Termux / Android**：部分 Node 构建里 `os.cpus()` 会返回空数组，使 `@rollup/plugin-terser` 的 worker 数为 0，workbox 生成 Service Worker 时报 `Unexpected early exit ... (terser) renderChunk`。`vite.config.ts` 已通过 `scripts/patch-empty-cpus.ts` 用 `os.availableParallelism()` 兜底，Termux 下直接 `pnpm build` 即可，不需要改配置。

> 项目已验证到 `dist` 构建与 `vite preview` 产物；生产域名的 DNS/TLS/CSP 由部署平台负责。构建会额外产出 `dist/sw.js`、`dist/manifest.webmanifest` 与 `dist/icon-*.png`（PWA），部署时把它们和 `dist/index.html` 一起发布即可；缓存与 CSP 头的要求见 [PWA 与离线](docs/architecture.md#pwa-与离线)。

## License 与文档索引

GNU Affero General Public License v3.0（`AGPL-3.0-only`），见 [LICENSE](LICENSE)。与同仓库的 `astro-blog` 保持一致。

© 2026 God-2077

文档索引：

- [使用指南](docs/guide.md)：首次连接、功能清单、安全模型、已知限制。
- [未保存草稿（自动保存）](docs/backup.md)：加密、恢复弹窗、409、新稿、清除时机、设置开关。
- [草稿箱](docs/drafts.md)：多篇显式草稿、自动保存、加密、从草稿箱打开、提交后清理、两者的区别。
- [本机文章缓存与增量同步](docs/content-cache.md)：GraphQL 批量、diff 规则、AAD、并发、降级。
- [测试](docs/testing.md)：测试覆盖清单、手动 E2E、测试仓库与 Playwright 说明。
- [Termux 构建](docs/termux-build.md)：`pnpm build` 在 Termux/Android 下 workbox terser 卡死的原因与修复。
- [架构](docs/architecture.md)：目录结构、内容与提交规则、设置项、PWA 与离线/更新提醒。
- [DESIGN.md](DESIGN.md)：视觉/交互实现规范。
- [PRODUCT.md](PRODUCT.md)：产品事实与目标。
- [AGENTS.md](AGENTS.md)：本子项目的 agent 约束。
- [design/directions.html](design/directions.html)：4 个方向 × 5 个视图 + 对比板。
- [design/DECISION.md](design/DECISION.md)：01 樱糖手帐，六段契约。
- [docs/screenshots/](docs/screenshots/)：成品截图（生产构建 + `?demo=1` 固定数据，2026-10-18）。

视觉方向来自本仓库的决策台 **01 樱糖手帐**：文件是索引卡，编辑是纸，提交是盖章。决策过程与完整原型见 [design/directions.html](design/directions.html) 和 [design/DECISION.md](design/DECISION.md)。
