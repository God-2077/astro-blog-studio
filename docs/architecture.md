[← 返回 README](../README.md)

# 架构、内容规则与 PWA

本文件承接 README 的目录结构、内容与提交规则、设置项，以及 PWA 与离线的完整细节。

## 目录结构

```text
astro-blog-studio/
├─ design/                 # 决策台 HTML、截图、方向契约
├─ docs/                   # 专题文档 + 成品截图
│  ├─ architecture.md      # 本文件：目录、内容与提交规则、设置项、PWA 与离线
│  ├─ backup.md            # 未保存草稿（自动保存）的完整行为
│  ├─ content-cache.md     # 本机文章缓存与增量同步
│  ├─ testing.md           # 测试覆盖、手动 E2E、测试仓库
│  ├─ termux-build.md      # Termux/Android 构建失败的原因与修复
│  └─ screenshots/         # 成品截图（demo fixture）
├─ public/                 # robots.txt + PWA 图标（pnpm pwa:icons 生成）
├─ scripts/                # 设计台构建、静态预览、PWA 图标生成、测试仓库 seed/clean
├─ src/
│  ├─ components/          # AppShell、文件树、新建对话框、daybook 类型选择/创建对话框、动态 frontmatter 表单、草稿恢复弹窗、导出配置对话框、PWA 更新弹窗、LocaleSync、UI 原子
│  ├─ hooks/               # 数据查询、本机文章缓存同步、自动锁定、草稿自动保存
│  ├─ lib/
│  │  ├─ backup/           # 草稿自动保存记录校验、整文件快照、AES-GCM 信封、IndexedDB 存放/清理/迁移
│  │  ├─ content/          # 本机文章缓存：model/diff/envelope/同步/IndexedDB 加密存储
│  │  ├─ config/           # zod 设置 schema、默认值、配置导入/导出文档
│  │  ├─ daybook/          # daybook 内容仓库：目录/固定文件、类型字段、日记编号、初始 frontmatter
│  │  ├─ demo/             # 演示数据
│  │  ├─ frontmatter/      # 字段定义/默认集/校验/新稿初始文档
│  │  ├─ gateway/          # GatewayProvider（live/demo）
│  │  ├─ i18n/             # 四语词典（zh-CN/zh-TW/ja/en）、语言检测、t()/useT()
│  │  ├─ github/           # LiveGateway（Octokit）、fixture、错误映射
│  │  ├─ markdown/         # frontmatter 文档模型、Marked + DOMPurify、KaTeX、Mermaid、任务定位
│  │  ├─ paths/            # 路径归一化、排除匹配、提交模板
│  │  ├─ pwa/              # 版本检测（节流/可见性/在线状态）
│  │  ├─ repos/            # 仓库身份、仓库级配置档案、活动配置快照
│  │  ├─ tree/             # 文件树模型
│  │  ├─ utils/            # 日期、编码、cn、文件下载
│  │  └─ vault/            # WebCrypto 加解密、HKDF 草稿子密钥、设备指纹（稳定熵源 + 旧指纹迁移）、会话、四种解锁模式的 keystore
│  ├─ pages/               # 工作台、编辑器、设置、Setup、Unlock
│  ├─ stores/              # settings / vault / content / ui / rate-limit / editor guard / pending-post / pwa
│  └─ styles/              # Tailwind v4 tokens + abs-* 组件样式
├─ tests/
│  ├─ unit/                # Vitest 单元测试
│  ├─ live/                # 真实 GitHub 测试
│  └─ e2e/                 # Playwright（demo / live / pwa）
├─ AGENTS.md               # 本子项目的 agent 约束
├─ DESIGN.md               # 视觉/交互实现规范
├─ PRODUCT.md              # 产品事实与目标
```

## 内容与提交规则

- **可见文件**：根目录下、扩展名匹配、且不命中排除规则的文件。排除支持目录前缀与 glob（如 `src/content/blog/en`、`src/content/**/draft/**`）。daybook 仓库例外：忽略根目录，只允许 `daily` / `post` / `pages` 下的 Markdown，加上固定文件 `config/site.ts`、`config/links.ts`、`spec/about.mdx`；固定文件不进入本机文章缓存。
- **多仓库**：设置里的「仓库」区保存活动仓库与非活动仓库档案。活动仓库的 `content/commit/frontmatter` 位于设置顶层，切换时把当前快照归档、恢复目标档案；编辑器、外观、安全等全局设置不随仓库变化。每个仓库在保险库里有独立 PAT，按 `owner/name` 共享给同一仓库的不同分支。
- **frontmatter**：编辑器表单由当前仓库设置中的字段列表动态生成；字段类型（string/text/date/datetime/number/boolean/list/enum/enum-list）、描述、候选值、必填、默认值与是否独占一行都在设置页维护。默认值只进入新建文章的初始 frontmatter，不补写已有文件；含换行的 text 值以合法的双引号 YAML 标量保存。日期字段可按设置时区一键填入当前时间：date 写 `YYYY-MM-DD`，datetime 写 `YYYY-MM-DD HH:mm:ss`；未编辑的旧日期值（date-only 或旧 datetime）会放行，编辑后按类型严格校验。只改表单里变化的键；未识别字段、注释行、键顺序尽量原样保留。保存时按原文件的换行风格重新拼接。
- **源文件模式**：编辑器纸头的「表单 / 源文件」切换。源文件下一块编辑器就是仓库里的那份文件（frontmatter 围栏 + 正文），保存按输入原样写回：只按原文件风格还原 CRLF/LF 与 BOM，不解析 frontmatter、不改写键、不自动补 `updated`、不折叠结尾空行，所以能直接改引号、键顺序、注释、未知字段与缩进。从表单切过去时未保存的表单改动会先组合进源文本：无效或必填为空的字段按空值处理（已有键移除），不校验、不阻止切换；切回表单会重新解析源文本，YAML 损坏时落到「原文 textarea」降级编辑，YAML 不合法也仍允许保存（只给红色提示，博客构建可能失败）。
- **纯文本**：`.md` / `.mdx` 以外的可见文件（如 `.txt`、`.ts`，按扩展名匹配当前仓库的 `content.extensions`）始终按整份纯文本处理：不识别 frontmatter 围栏、不套 frontmatter 字段配置、不显示预览或表单/源文件切换、CodeMirror 不加载 Markdown 语法高亮；保存与草稿自动保存走现有 source 模式，只还原原文件的 BOM / 换行。工作台摘要对这些文件同样不解析 YAML，标题回退文件名。
- **新建**：标题生成文件名（可手改；手动输入时原样保留空格、CJK、全角标点、emoji，仅拒绝路径分隔符、控制字符、Windows 非法字符、系统保留名与结尾点；`.md` / `.mdx` 大小写不敏感直接使用，无后缀自动补 `.md`，显式写了其他后缀时按原文件名创建并提示），目录从现有文件夹中选择或直接输入；Markdown 目标生成初始 frontmatter，非 Markdown 目标生成空白的纯文本，然后进入**本地草稿**。daybook 仓库改为先选类型：三类均可在固定目录下填写多级子目录，文章和单独页面默认留空。日记标题可选，按仓库时区预填年份和 `MM-DD-NN`（如 `daily/2026/12-20-01.md`），只按目标目录当天的文件和本地草稿取最大序号加一（从 01 开始，旧格式不计）。更换子目录会重新编号，手填文件名保留；三种类型分别写入 `schema.ts` 镜像的字段与默认值，仍不写任何 API。此时不会写仓库；盖章保存时才用 `create` 模板做唯一一次创建提交。刷新/直接打开链接不会创建空文件；刷新后若本机有草稿，进入编辑器会先提示恢复草稿。
- **未保存草稿（自动保存）**：完整行为（加密、恢复弹窗、409、新稿、清除时机、设置开关）见 [backup.md](backup.md)。
- **保存**：带上次读到的 blob sha 写入；远端已变化时返回 409，应用显示冲突对话框，不会静默覆盖。新建路径若在草稿期间被远端占用，保存会提示换路径并保留草稿。
- **移动**：读取旧 blob → 建新树 → 新提交（父提交为当前 HEAD）→ 更新分支 ref；一个提交完成，不会出现「先加后删」的中间状态。
- **删除**：创建一个删除提交；Git 历史仍可恢复。
- **提交消息占位符**：`{path}` 目标路径、`{title}` 文章标题（缺失时回退文件名去扩展名）、`{oldPath}`、`{newPath}`、`{dir}` 所在目录、`{name}` 不含扩展名、`{date}` 按设置时区、`{action}`。未知占位符保留原文并在设置页给出预览。

### Markdown 预览

- `editor.layout` 是全局设置，`split` 保留右侧或底部预览，`tabs` 在纸头增加预览切换。旧版占位值与缺失值回退到 `split`。全屏与预览选中状态只属于当前编辑会话。备份记录仍使用原来的表单或源文件模式。
- `renderMarkdown` 通过 Marked 分词识别代码、公式和 Shoka 语法，交给 DOMPurify 净化。原始 HTML 不能直接提供可写控件。仅本次解析生成的占位元素能绑定任务或图表。
- 任务位置由原文的 GFM 语法树提供。按任务行及出现次数核对后，源文件模式加上正文起始偏移。在 CodeMirror 中只替换一个字符，保留独立撤销记录。定位不一致时禁用勾选。
- Mermaid 按需加载，在浏览器中串行绘制，使用严格模式，禁用 HTML 标签和外部资源。净化 SVG 后作为独立图片显示。结果只在当前预览会话中复用，旧文稿的异步结果不会覆盖当前内容。

## 设置项

- **仓库（按仓库）**：添加 / 切换 / 更新 PAT / 移除；添加时可选「作为 daybook 内容仓库」；每个仓库自己的 PAT 与内容配置（含 daybook 标记）、Frontmatter 字段、提交模板。所有仓库共用保险库解锁方式。
- **内容与排除（按仓库）**：根目录、daybook 标记、扩展名、排除规则、时区、索引并发（1–10）、本机文章缓存（检查更新 / 强制全量更新）。daybook 的根目录固定为空（仓库根），根目录输入禁用；索引只显示固定目录与文件。
- **Frontmatter 字段（按仓库）**：字段列表、类型、描述、enum 候选值、必填、默认值与 `fullWidth`；设置页用折叠行展示高级配置，折叠时类型/必填徽标在右侧，拖拽手柄（或聚焦后上下方向键）调整顺序。编辑器、新稿初始 frontmatter 与保存校验从当前仓库配置派生；默认值只用于新稿。默认常用字段的 `date` / `updated` 为 datetime。daybook 仓库隐藏此分区，字段与初始值改为按内容类型从 `src/lib/daybook/model.ts` 推导（title 置顶、布尔字段置后，date / updated 为 datetime，hideFrom 为多选），编辑器也按路径切换字段集。 `daily` 和 `post` 支持可选布尔字段 `cap`，新稿默认值为 `false`。恢复表单草稿时，旧快照缺失的字段从草稿自身的 YAML 读取，已有表单值优先。
- **提交消息（按仓库）**：create/update/delete/move 模板与提交前确认。
- **全局**：字号/行号、保存时更新 `updated`、草稿自动保存开关与清除、自动锁定（仅密码解锁生效，到点直接锁定）、解锁方式（模式 + 密码）、重置保险库、外观（跟随系统 / 昼 / 夜）与界面语言（简体中文 / 繁體中文 / 日本語 / English；默认跟随浏览器，非四语回退英语）。
- **配置导入与导出（独立分区）**：把全部仓库档案（活动 + 非活动）、每个仓库的内容/提交/Frontmatter 配置、编辑器/外观/安全等全局设置，以及每个仓库的 PAT 明文导出为一个自描述 JSON（`format` + `version` + `exportedAt` + `app` + `source` + `settings` + `tokens`）。只读取上次保存到本机的设置，不读取设置页未保存的表单值。live 导出前警告明文 PAT；解锁方式为「密码」时复核密码，其他模式与 demo 不要求；demo 的 `tokens` 为空。缺少任一仓库 PAT 时阻止导出，不生成不完整文件。不导出本机草稿（显式或自动保存）、文章缓存或保险库 KDF/密钥；JSON 只在内存生成并直接下载，不写入 localStorage / CacheStorage。导入仅 live 且保险库已解锁；文件必须匹配 format/version 并通过 settings/token 校验，确认后整体替换全部仓库、全局设置与 PAT，文件里没有的旧仓库与旧 PAT 会被移除；不导入本机草稿/文章缓存/保险库 KDF/密钥，也不校验 PAT 的 GitHub 权限。首次运行还没有保险库时，Setup 页同样可导入：按当前解锁方式与密码创建保险库后直接恢复，不二次确认。
- 切换仓库只重置内存视图与 React Query 缓存，不删除 IndexedDB 中的文章缓存或草稿（含自动保存）；切回时只拉 HEAD tree，文件树与配置未变则 0 次文章正文读取。
- 每个分区是可折叠面板：手机竖屏（<768px）首次进入全部折叠，平板/桌面（≥768px）首次进入全部展开；折叠时标题行仍显示摘要（仓库数、缓存篇数、字段数与校验错误、当前主题、令牌状态）。展开状态只在会话内，刷新后重新按视口决定。

## PWA 与离线

- **可安装**：构建生成 `dist/manifest.webmanifest` 与 `dist/sw.js`；图标在 `public/`（`pnpm pwa:icons` 用零依赖脚本重画 `icon-192`、`icon-512`、`icon-maskable-512`、`apple-touch-icon`，生成结果要一起提交）。浏览器标签与 `apple-touch-icon` 统一使用 `/apple-touch-icon.png`。`pnpm dev` **不注册** Service Worker，PWA 只在 `pnpm build` + `pnpm preview` 或线上环境生效。
- **预缓存**：Service Worker 在 `window.load` 之后才注册，避免和首屏资源抢带宽；预缓存入口 HTML、JS/CSS、`woff2` 字体与图标（含按需加载的图表模块和公式字体，大小以构建日志为准），`.woff`/`.ttf` 只在旧浏览器需要时按需缓存。首访是后台安装，二次打开、弱网与断网打开都直接读缓存。
- **不缓存什么**：`api.github.com` 显式 `NetworkOnly`，私有内容与令牌语义都不会写进 CacheStorage。GitHub 的 REST 响应带 `Cache-Control: private, max-age=60`（未认证为 `public`），所以所有 GitHub 请求（Octokit REST 与 GraphQL）在 fetch 层强制 `cache: 'no-store'`，Service Worker 的 `NetworkOnly` 也设置 `fetchOptions.cache = 'no-store'`，避免浏览器 HTTP 缓存把旧 tree/blob 当成最新。断网后，索引和正文来自已解锁的本机文章缓存。仅当 GitHub 可用时才能读取最新文件树、打开未缓存的文件和提交修改。
- **更新提醒**：`sw.js` 内联了预缓存清单，任何构建产物变化都会让浏览器发现新版本；新 SW 进入 waiting 后弹出「网站有新版本」，点「立即刷新」才 reload，点「稍后」收起弹窗、顶栏保留带圆点的刷新按钮。检测时机是每 60s（仅页面可见且在线）+ 回到前台 / 窗口聚焦 / 网络恢复；弱网与离线时静默失败，不刷提示。
- **不会自动刷新**：只有用户点击才会整页刷新；编辑器有未保存修改时，现有的 `beforeunload` 还会再拦一次。
- **部署头**：`sw.js` 与 `index.html` 建议 `Cache-Control: no-cache`（浏览器对 SW 脚本本身会绕过 HTTP 缓存，但 CDN 边缘缓存仍可能拖慢更新）；`assets/*` 可以长缓存 + `immutable`。
- **子路径**：`STUDIO_BASE=/studio/ pnpm build` 会生成 `/studio/sw.js`、`/studio/manifest.webmanifest`，manifest 的 `scope`/`start_url` 与图标路径都跟着 base 走。

![更新提醒](../docs/screenshots/pwa-update.png)

### 更新提醒机制

- 首次访问当次不接管页面；多个标签页各自在下次导航时切换版本，不会互相强制刷新。
- 更新提示依赖 Service Worker 的更新机制：新 SW 进入 waiting 后才弹窗；「稍后」后顶栏保留带樱粉圆点的刷新按钮，可再次唤起弹窗。
- 只有用户点「立即刷新」才整页 reload；弱网/离线时静默失败，不刷提示；`pnpm dev` 不注册 SW，PWA 只在构建产物里可见。

## 相关文档

- [未保存草稿（自动保存）](backup.md)
- [本机文章缓存与增量同步](content-cache.md)
- [测试覆盖、手动 E2E 与测试仓库](testing.md)
