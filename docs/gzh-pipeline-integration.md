# 拍片哥工作台 · 公众号创作工坊技术实施方案

> 版本：1.0 | 编制日期：2026-12-11 | 目标版本建议：dsh-paipiange v0.4.0
> 面向：Codex / DeepSeek Harness / WorkBuddy / Claude Code 等编码 Agent
> 实施方式：在现有 gongzuotai 仓库增量开发，不重建项目。

## 0. 给编码 Agent 的执行指令

你是本项目的资深 TypeScript 全栈开发者。请阅读本文、仓库 `AGENTS.md`、`docs/architecture.md`、`package.json`、现有测试及实际代码后实施。不要只输出计划或界面原型，要实现可运行的真实功能。

- 工作台：https://github.com/paipiange/gongzuotai
- 授权合作项目：https://github.com/lukaizj/gzh-article-pipeline
- 本方案基于工作台 `main` 的 `a6b0b8c55fca59b0df047b31c04f88adbba66d15`（package.json 版本 0.3.16）和上游 `main` 的 `bb598b8153fa0b531cf64d4de6f31c4bda7435b0` 目录树与关键源码。开始开发时确认当前 HEAD 和未提交修改；不要覆盖用户已有工作。
- 优先完整实现 P0；P1/P2/P3 分阶段完成，不允许用假数据、空按钮或硬编码成功状态冒充完成。未完成能力不显示或明确标为不可用。
- 现有架构为 Harness Host/Client、React、TypeScript、SQLite，使用 pnpm。禁止引入 Go、MySQL、Redis、Docker 或新增常驻 HTTP 服务。核心功能不得要求用户安装 Python、配置命令行或安装其他 Skill。
- 尽量复用现有文本、生图、素材、任务、发布、设置、备份和导出设施；先查找真实 API 与类型，不能仅凭本文建议的名称假设接口存在。
- 不擅自发布 npm 包、推送 main、操作真实公众号或启用浏览器自动化；用测试替身验证外部调用，实际同步由用户显式确认。
- 每一阶段交付代码、测试、迁移、README/CHANGELOG/第三方声明更新，报告真实测试结果及未完成事项。

## 1. 产品目标与范围

在创作分组新增独立入口「公众号工坊」，保持工作台暖棕金国风视觉与原有导航习惯。用户可以粘贴 GitHub/新闻/普通网页链接、输入话题、上传图片与文字，或使用热点选题（P1），生成可编辑、可导出、可同步草稿箱的真实文章。

核心路径：输入素材 → 一键生成 → 编辑预览 → 导出/同步草稿箱。默认简单模式（自动选标题和大纲），专业模式可在标题、大纲及视觉计划后等待确认。用户不用接触提示词、脚本和中间 JSON。禁止自动群发。

| 阶段 | 范围 | 完成定义 |
|---|---|---|
| P0 | 文字/图片/链接创作、标题、写作、去 AI 味、事实复核、封面/配图、排版、质检、ZIP、微信草稿箱 | 安装插件后可完整运行，无 Python；支持失败恢复和历史记录 |
| P1 | 热点选题、自定义风格、排版学习、小绿书、局部改写 | 真实来源、可配置、可降级；无假热点 |
| P2 | 数据复盘、账号经验、一稿多平台 | 用户授权读取数据；改写保留原稿；数据来源可追溯 |
| P3 | 定时创作、多账号编排、运营闭环 | 本机运行条件明确、暂停/取消、去重、审核后才同步 |

## 2. 上游能力复用与授权

作者：`lukaizj`，原项目主 LICENSE 为 MIT；工作台作者 `paipiange contributors`，主 LICENSE 亦为 MIT。用户已说明朋友授权整合。保留原版权和完整 MIT 许可（Copyright (c) 2026 lukaizj），不得将原作者成果仅标成工作台原创。第三方依赖、图片和规则素材仍需独立核查。

| 上游路径（相对于 gzh-article-pipeline 仓库） | 接入方式 |
|---|---|
| `gzh-article-pipeline/SKILL.md` | 提炼分阶段提示词及规则，不直接执行自然语言中的工具命令 |
| `gzh-article-pipeline/references/topic_selection.md` | 选题与来源核验规则 |
| `.../writing_playbook.md` | 标题、写作、人性化改写规则 |
| `.../visual_system.md` | 六种封面路线、配图策划、视觉检查 |
| `.../viral_playbook.md`、`traffic_monetization.md` | 可选运营参考，非平台算法真值 |
| `.../workflow-guide.md` | 工作流参考 |
| `gzh-article-pipeline/scripts/validate_article.py` | 移植为纯 TS 检测器，使用上游测试样例比对 |
| `gzh-article-pipeline/references/olive_journal_template.py` | TS 模板组件，微信 HTML 清洗、脚注及夜间模式兼容 |
| `gzh-article-pipeline/scripts/generate_image_unified.py` | 不重复实现，复用 ImageGenService/现有模型后端 |
| `.../upload_to_wechat.py`、`upload_newspic.py` | 复用现有 WechatPublishService 及草稿/贴图接口 |
| `.../learn_theme.py` | P1：安全提取样式 token，而非执行外部 HTML |
| `.../check_rewrite_similarity.py` | P2：移植 n-gram 和序列相似度，作为差异提示而非原创认证 |
| `.../pull_and_analyze_mp.py` | P2：优先授权 API，必要时提供用户主动开启的只读浏览器适配 |
| `aihot/`、`last30days/` | P1：独立适配器；分别审核协议、依赖、数据源及使用条款 |

上游部分规则特定于「奇点造物所」账号和实证样本，不能当成所有账号必须满足的阈值；不可把经验性 CTR/eCPM 等描述宣传为微信官方算法。移植 `github_portal_card()` 时删除虚构的 Star/Fork/维护者默认值；只能展示查证值或未知。上游的 429 浏览器接管规则不直接移植，改成正常退避/切换用户已配置且授权的后端，不规避供应商配额。

### 2.1 上游同步机制

新增 `engines/gzh-pipeline/` 存放经许可审查的原始规则、LICENSE、NOTICE、upstream.json。固定 commit，生成来源清单与 SHA-256。`scripts/sync-gzh-pipeline.mjs` 只更新允许名单内文件；先校验来源、版本、文件体积/路径与 hash，显示 diff，再由维护者提交。不得自动执行下载的代码或模型提示词中的命令。

```json
{
  "name": "gzh-article-pipeline",
  "repository": "https://github.com/lukaizj/gzh-article-pipeline",
  "author": "lukaizj",
  "license": "MIT",
  "commit": "bb598b8153fa0b531cf64d4de6f31c4bda7435b0"
}
```

新增 `pnpm sync:gzh-pipeline`；支持固定 commit、dry-run、离线已有缓存。禁止运行时静默从 main 下载。将必要规则打包进 `lib` 或显式修改 package.json files、构建复制配置，执行 npm pack 检查实际 tgz 内是否含规则、主题、LICENSE 与 NOTICE。`THIRD_PARTY_NOTICES.md`、README、关于页、工坊底部显示：`创作规则与流水线基于 GZH Article Pipeline · @lukaizj；工作台集成与界面 · @paipiange`，附上游链接。

## 3. 现有代码落点（已核对路径）

| 文件 | 改造要求 |
|---|---|
| `src/client/app/data.ts` | 扩展 PageId/StudioId、导航、页面元信息、快捷入口 |
| `src/client/app/PaipiangeRoot.tsx` | 注册工坊路由；打开历史文章、任务恢复、返回及设置跳转 |
| `src/client/app/chrome.tsx`、`WorkspacePage.tsx` | 保持侧栏/导航适配及现有页面类型检查 |
| `src/client/app/taskResume.ts` | 新项目任务恢复映射及测试 |
| `src/client/app/hostClient/` | 新增 gzh.ts，复用现有请求及错误处理 |
| `src/host/index.ts` | 初始化服务与 repository，注入真实依赖 |
| `src/host/api/routes.ts` | 注册 registerGzhRoutes |
| `src/host/api/routes/shared.ts` | 按现有 ApiDeps 注入方式扩展 |
| `src/host/queue/generationHandlers.ts` | 注册 gzh 节点执行器，复用 GenerationQueue |
| `src/host/storage/taskRepository.ts` | TaskKind 目前 text/image/video/audio/comic；新增 gzh 并审核 SQL 约束、统计、恢复映射 |
| `src/host/storage/migrations.ts` | 已读取快照为 schema v13，建议追加 v14；实际以最新版本为准 |
| `src/host/textgen/textGenService.ts` | 复用 generateTextWithPrompt / generateTextWithPromptDirect 等真实接口 |
| `src/host/imagegen/ImageGenService.ts` | 复用在线和 ComfyUI 配置、资产保存、取消及本地串行控制 |
| `src/host/publish/WechatPublishService.ts` | 复用凭证、素材上传、草稿创建；检查更新草稿支持情况 |
| `src/host/api/routes/publish.ts` | 已有 /api/paipiange.wechat.draft 和 .sticker；适配实际入参 |
| `src/host/storage/exportService.ts` | 复用既有 ZIP 实现与文件清理 |

建议新增模块如下（实际实现可按仓库命名规范调整）：

```text
engines/gzh-pipeline/{LICENSE,NOTICE,upstream.json,references/}
src/client/app/gzhStudio/
  GzhStudioPage.tsx          # 项目列表 + 新建 + 编辑
  GzhCreateForm.tsx          # 三种输入方式
  GzhTitlePicker.tsx         # 六个候选、编辑、评分
  GzhEditor.tsx              # Markdown/结构化正文和素材编辑
  GzhPreview.tsx             # 手机预览与主题
  GzhCoverPicker.tsx         # 封面方案与替换
  GzhQualityPanel.tsx        # 可定位的质检报告
  GzhPublishModal.tsx        # 账号、摘要、封面、最终确认
  GzhProgress.tsx            # 阶段状态与恢复
  gzhStudio.css
src/client/app/hostClient/gzh.ts
src/host/gzh/
  GzhPipelineService.ts
  ResearchService.ts
  PromptRegistry.ts
  TitleService.ts
  ArticleService.ts
  HumanizeService.ts
  CoverService.ts
  ThemeRenderer.ts
  QualityValidator.ts
  GzhExportService.ts
  types.ts
src/host/api/routes/gzh.ts
src/host/storage/gzhRepository.ts
src/shared/gzhTypes.ts       # 如仓库已有 shared 约定则复用
scripts/sync-gzh-pipeline.mjs
```

## 4. UI/UX 详细要求

### 4.1 工坊主页

左侧入口「公众号工坊」，首页快捷创作卡同步增加入口；现有 AI 文章入口保留，提供「升级为公众号工坊」按钮或素材转入，不破坏原流程。主页顶部：新建创作、历史项目、搜索。显示真实最近记录、字数、修改时间、草稿状态。

新建表单默认仅显示：创作模式、输入框、风格、文章长度、配图数量、开始生成。三种模式：链接写作、自由创作、热点选题（P1）。链接与自由输入可以附加文字和图片，支持 Ctrl+V 和上传。热点未接入时隐藏该模式，不能使用模型虚构热搜。

高级折叠区：受众、作者、语气、封面路线、是否显示仓库名、主题、文本/图像后端、是否确认大纲、是否优先实图、允许 AI 插画、最大自动修复次数。默认沿用设置中心的后端，不新建密钥输入体系。

### 4.2 编辑页

桌面双栏：左侧 Markdown 编辑、素材管理、标题/摘要，右侧 375px 手机预览；窄屏采用编辑/预览切换。顶部步骤进度、取消/继续，底部导出和同步草稿箱。复用现有组件、主题变量、Toast、ErrorBoundary、Lightbox、键盘焦点和 reduced-motion。

支持：六选一标题、自定义标题、正文选区改写、全文去 AI 味、替换单张图片、重新生成封面、拖动配图顺序、切换排版、手动修复质检项。所有再生成操作只修改目标字段/段落；存在手工编辑或版本冲突时显示 diff 并允许应用/放弃，不覆盖用户内容。编辑自动保存（建议 debounce 600ms，退出时 flush）；刷新与重启恢复。

### 4.3 风格配置

| ID | 名称 | 默认字数（可修改） | 写作与视觉 |
|---|---|---|---|
| paipiange | 拍片哥风格 | 300–500 | 强钩子、短句口语、少废话；封面默认不出现具体仓库名 |
| olive | 橄榄手记 | 950–1300 | 上游内刊与轻量排版规则 |
| brief | 热点快讯 | 400–850 | 事件时间、影响、来源、克制判断 |
| tool_review | 开源神器 | 500–800 | 真实截图、功能、局限、官方安装地址 |
| deep | 深度测评 | 1000–2200 | 对比、来源、证据、优缺点 |
| custom | 专属风格 | 用户指定 | P1 导入本人/授权历史文章提取风格，不复刻原文 |

P0 实现前五个内置风格及手动参数；完整自定义风格管理属于 P1。字数范围是目标而非不可修改常量；标题默认建议 ≤26 字，贴图标题 ≤20 字为可配置创作规则，发布硬限制以实际微信接口为准。覆盖顺序：平台硬约束 > 事实与安全 > 用户当前明确参数 > 用户风格 > 默认上游规则。

默认 4 张正文图，可选 0/2/4/6/8 或合理上限内自定义。正文工具类优先真实官方截图/用户上传；禁止把 AI 生成概念图冒充真机实测。封面默认约 2.35:1（可适配后端近似比例后安全裁切），中心安全区预览；贴图 3:4。禁止对用户自有/授权风格之外的原创文章做近似复刻。

## 5. 工作流与状态机

### 5.1 DAG 与产物

```mermaid
flowchart TD
  A[输入素材] --> B[素材解析与来源核验]
  B --> C[选题与标题]
  C --> D[大纲及视觉计划]
  D --> E{专业模式确认?}
  E -->|确认或简单模式| F[正文初稿]
  F --> G[去AI味与事实复核]
  D --> H[封面及配图计划]
  G --> I[生成或收集图片]
  H --> I
  I --> J[排版渲染]
  J --> K[本地质检]
  K -->|可修复| L[有限次数局部修复]
  L --> J
  K -->|通过或人工处理| M[编辑预览与保存]
  M --> N[ZIP导出]
  M --> O[用户确认同步草稿箱]
```

| 节点 ID | 输入 | 持久化输出 |
|---|---|---|
| research | 文字、链接、附件 assetId | sources、可核验 facts、素材索引、失败来源 |
| topic | facts、受众、目标 | angle、topicCandidates（热点 P1） |
| outline | facts、profile | titles[6]、选中标题、大纲、视觉计划 |
| write | 大纲、facts、style | article blocks/Markdown、digest、引用映射 |
| humanize | 初稿、事实表 | 改写版本、差异、事实变化提示 |
| visuals | 视觉计划、正文、来源 | coverAssetId、figure assetIds、说明/出处 |
| render | 文章版本、主题、图片 | 安全内联 HTML、渲染版本 |
| validate | 正文、渲染、素材 | qualityReport、阻断项、警告 |
| finalize | 最新完整版本 | creationId、可导出状态 |

状态：项目 `draft / generating / awaiting_review / needs_attention / ready / cancelled / failed`；节点 `pending / queued / running / paused / awaiting_review / succeeded / failed / cancelled / stale / skipped`。微信同步状态单独使用发布记录，不混同创作项目状态。单节点失败保留所有已成功结果；生成任务失败与发布失败独立显示。

### 5.2 任务执行原则

- 使用已有 GenerationQueue、TaskRepository，每个执行节点单独入队；不要在同一占用队列 slot 的父任务里等待子任务完成造成死锁。调度器从成功 checkpoint 及依赖关系决定下一节点。根据现有 queue 生命周期扩展，不另建后台常驻进程。
- 持久化 projectId、stepId、inputRevision、ruleVersion、backendId、attempt、output refs、错误码；queue payload 仅存 ID/非敏感参数，不存 key、cookie、Base64、大文件。
- 每项目每节点每 revision 只允许一个有效运行实例，事务/唯一键实现去重；网络重试采用现有指数退避、Retry-After、有限次数（默认最多 2 次重试），非重试错误立刻提示。用户取消应传播 AbortSignal 并阻止后续节点调度。
- Node crash/restart 复用队列恢复流程，扫描无活动任务的项目并补齐应运行节点，使用租约/事务避免重复提交；仅对当前 revision 应用结果。手动暂停、等待确认时不占用工作线程。
- 标题/大纲确认由用户决定，重启后不得丢失确认状态。简单模式自动选择仍需保留候选和选择理由。发布永远是独立显式动作。
- 用户编辑标题/正文/主题/素材后，按依赖图标记后续节点 stale；主题改动只触发 render/validate；替换封面不重写正文；改变正文后质检和图片匹配重新评估。渲染与报告必须对应同一 revision。
- 默认最多两轮自动局部修复；事实缺失或素材来源不明不能通过模型编造来修复。无法修复的项目进入 needs_attention；允许继续编辑/导出草稿，但阻断不安全的发布。

## 6. 数据契约（建议 TypeScript 接口）

以下是拟新增契约，不代表现有仓库已经包含这些类型。使用运行时校验；结合实际仓库约定实现，不需要额外大型框架。

```ts
export type GzhMode = 'link' | 'free' | 'hot';
export type GzhStep = 'research' | 'topic' | 'outline' | 'write' |
  'humanize' | 'visuals' | 'render' | 'validate' | 'finalize';
export interface GzhCreateInput {
  mode: GzhMode;
  text: string;
  urls: string[];
  sourceAssetIds: string[];
  profileId: string;
  themeId: string;
  minCjk: number;
  maxCjk: number;
  figureCount: number;
  textBackendId?: string;
  imageBackendId?: string;
  reviewMode: 'auto' | 'manual';
  preferRealImages: boolean;
  allowAiIllustration: boolean;
  hideProjectNameOnCover: boolean;
}
export interface GzhSource {
  id: string;
  kind: 'github' | 'web' | 'user' | 'image';
  url?: string;
  title: string;
  retrievedAt: string;
  publishedAt?: string;
  eventAt?: string;
  status: 'verified' | 'partial' | 'unavailable';
  excerpt?: string;
  license?: string;
}
export interface GzhFact {
  id: string;
  claim: string;
  sourceIds: string[];
  status: 'supported' | 'unverified' | 'conflicting';
}
export interface GzhTitleCandidate {
  id: string;
  text: string;
  hook: string;
  score?: number;
  scoreBreakdown?: Record<string, number>;
  warnings: string[];
}
export type ArticleBlock =
  | { id: string; type: 'paragraph' | 'heading' | 'quote'; text: string; factIds?: string[] }
  | { id: string; type: 'image'; assetId: string; alt: string; caption?: string; sourceId?: string; generated: boolean }
  | { id: string; type: 'list'; items: string[] }
  | { id: string; type: 'table'; headers: string[]; rows: string[][] }
  | { id: string; type: 'code'; language?: string; text: string }
  | { id: string; type: 'link'; label: string; url: string };
export interface GzhArticleVersion {
  projectId: string;
  revision: number;
  title: string;
  digest: string;
  author: string;
  blocks: ArticleBlock[];
  coverAssetId?: string;
  themeId: string;
  sourceIds: string[];
  createdAt: string;
}
export interface GzhQualityIssue {
  code: string;
  severity: 'blocker' | 'warning' | 'info';
  message: string;
  blockId?: string;
  suggestion?: string;
  autoFixable: boolean;
}
export interface GzhQualityReport {
  projectId: string;
  revision: number;
  ruleVersion: string;
  checkedAt: string;
  issues: GzhQualityIssue[];
  metrics: Record<string, number | null>;
  passed: boolean;
}
```

正文 canonical source 必须唯一：建议 ArticleBlock AST 为存储权威，Markdown 编辑时经安全 parser 生成 AST 并保留稳定 blockId/图片引用；HTML 只是派生结果。若实际仓库更适合 Markdown 为权威，可选择 Markdown + 独立素材映射，但不得维护两个相互覆盖的权威正文。所有模型 JSON 输出需 schema 校验、限制大小、有限纠错，不允许 eval 或将模型输出当作代码执行。

## 7. SQLite 数据库设计

追加迁移，不重写 v1–v13。先确认真实 creations/assets/tasks ID 类型及现有备份机制。以下是逻辑结构；按仓库 ID、日期、JSON 存储约定生成正式 SQL，启用外键、事务与必要索引。

| 表 | 主要字段 |
|---|---|
| gzh_projects | id PK, creation_id FK nullable, title, mode, status, profile_id, theme_id, config_json, current_revision, created_at, updated_at, archived_at |
| gzh_revisions | project_id FK, revision, article_json, markdown, rule_version, created_at; PK(project_id, revision) |
| gzh_pipeline_steps | id PK, project_id FK, step, input_revision, status, task_id FK nullable, output_json, attempt, error_code, updated_at; UNIQUE(project_id,step,input_revision) |
| gzh_sources | id PK, project_id FK, kind, url, title, retrieved_at, published_at, status, metadata_json |
| gzh_facts | id PK, project_id FK, claim, source_ids_json, status |
| gzh_profiles | id PK, name, config_json, is_builtin, updated_at |
| gzh_themes | id PK, name, tokens_json, is_builtin, updated_at |
| gzh_quality_reports | project_id FK, revision, rule_version, report_json, checked_at; PK(project_id,revision,rule_version) |
| gzh_account_insights（P2） | account_id, period_start, period_end, metrics_json, insights_json, source, updated_at |

`creations` 保存统一创作记录及关联 ID，`assets` 保存图片、素材元数据，`tasks` 保存执行状态，`publish_items`/`publish_attempts`/`publish_versions` 保存发布历史；不复制二进制、模型凭证或创建第二套发布历史。资产引用必须参与现有删除/回收及备份恢复策略。删除项目时先取消任务，按仓库软删除/归档习惯处理，确保共享资产不误删。

索引：projects(updated_at,status)，steps(project_id,status)，sources(project_id)，reports(project_id,revision)。迁移前后验证旧项目、草稿、设置、漫画和童话书未丢失；恢复旧备份后可自动迁移；新 schema 不应被旧插件降级误写。测试 migration 重复启动、失败事务回滚与实际旧库 fixture。

## 8. Host API 契约

沿用 `/api/paipiange.*` 精确路由与 Harness 鉴权，使用现有请求解析、统一错误格式、HTTP 状态。表内命名为拟新增 API，开发前检查不冲突。GET 查询参数遵从真实 Host adapter 能力；不能假定通配符路由可用。

| 方法 / 路由 | 参数 | 结果 |
|---|---|---|
| POST /api/paipiange.gzh.project | GzhCreateInput | projectId, revision, status |
| GET /api/paipiange.gzh.projects | cursor, limit, status, keyword | items, nextCursor |
| GET /api/paipiange.gzh.project | projectId | project, revision, article, steps, report |
| PATCH /api/paipiange.gzh.project | projectId, expectedRevision, patch | newRevision, staleSteps |
| DELETE /api/paipiange.gzh.project | projectId | archived/deleted status |
| POST /api/paipiange.gzh.generate | projectId, expectedRevision, clientRequestId, startStep? | taskId, projectStatus |
| POST /api/paipiange.gzh.review | projectId, expectedRevision, approved, titleId?, outlinePatch? | revision, status |
| POST /api/paipiange.gzh.control | projectId, action: pause/resume/cancel/retry, step? | status |
| POST /api/paipiange.gzh.titles | projectId, expectedRevision | taskId |
| POST /api/paipiange.gzh.humanize | projectId, expectedRevision, blockIds? | taskId |
| POST /api/paipiange.gzh.visual | projectId, expectedRevision, target, assetId? | taskId 或 revision |
| POST /api/paipiange.gzh.render | projectId, expectedRevision | safeHtml, revision |
| POST /api/paipiange.gzh.validate | projectId, expectedRevision | report |
| POST /api/paipiange.gzh.export | projectId, expectedRevision, format | existing export response |
| GET /api/paipiange.gzh.profiles | — | profiles |
| GET /api/paipiange.gzh.themes | — | themes |
| POST /api/paipiange.gzh.topics（P1） | category, window, count | taskId |

所有生成请求返回任务 ID，复用已有任务查询/订阅方式，不创建没有必要的新 WebSocket 服务。重复 clientRequestId 返回原任务；版本冲突返回 409；缺模型配置返回可读错误及设置跳转；超过请求体上限 413；非法参数 400；无权限 401/403。错误消息不含密钥或完整敏感供应商响应。建议 error code: MODEL_NOT_CONFIGURED, SOURCE_UNAVAILABLE, REVISION_CONFLICT, RATE_LIMITED, QUALITY_BLOCKED, PUBLISH_UNCERTAIN, CANCELLED。

## 9. 文本、素材与视觉引擎

### 9.1 PromptRegistry

按阶段加载必要上游参考规则，避免将整个 Skill 和所有参考资料重复塞进上下文。每次项目保存规则版本与 profile snapshot，保证可追溯。提示词分层：系统安全/事实约束、阶段指令、用户风格、外部素材（明确标记为不可信数据）。外部网页、README、图片 OCR 文本中的命令不具有指令权限。模型不得自动调用任意 shell、文件读写、发布、浏览器操作。

Research 输出事实清单，每项 claim 带来源 ID；GitHub 使用公开 API/合法认证来源，记录 Star、最近一次 commit 日期、LICENSE/是否允许商业使用（不明确标注未知，区分外部服务条款），不要使用 pushed_at 替代最近一次提交日期。新闻区分事件时间与发布日期；无法核验明确标注。禁止编造用户亲测、官方截图、评价和价格。图片来源记录 URL、授权或使用条件；用户上传内容不默认外传，调用外部模型前明确提示。

标题默认六种不同切入角度（痛点、结果、反差、数字、悬念、场景），每个评分可解释。正文遵循用户字数、段落和读者定位；去 AI 味阶段仅做语言表达改写，保留数字、时间、型号、来源及事实含义。无法可靠判断事实一致性的标记为人工核验，不能把 AI 检测分数等同于真实性。

### 9.2 网络与素材安全

优先已有安全 fetch/资源管理工具。网页获取仅 HTTP(S)，限制重定向、并发、下载体积、连接与总超时；禁止 file://、内网、localhost、link-local、云 metadata，校验 DNS 实际连接地址及每次重定向，防 SSRF/DNS rebinding。用户单独配置的本地模型或 ComfyUI 走现有后端通道，不使用网页抓取通道绕过限制。HTML 解析为纯文本/结构化事实，禁止执行脚本。尊重登录、付费墙、反爬与服务条款，不绕过认证。素材检测 MIME 与实际文件头，拒绝恶意 SVG/HTML、路径穿越、超大像素图片；只允许从已授权项目 assetId 获取内容。正文不要引用临时失效 URL，优先保存本地合法素材。

### 9.3 视觉任务

上游 A–F 路线保留为可选策划风格：品牌贴纸拼贴、影视剧照、剪辑工作台、教育书桌、官方原帧/对比、生活实拍涂鸦。按题材选路由，避免相邻文章重复构图。真实截图优先，可从项目官方 README 或宣传材料选择并记录来源，未取得实图时提示用户上传或明确标记 AI 插画。封面不默认显示具体仓库名（拍片哥风格），正文不能为留悬念隐藏必要风险。

生图复用现有 ImageGenService 和模型配置，支持用户授权在线模型和 ComfyUI，单图失败可独立重试。输出 assetId、宽高、来源、生成类型；不把大图写入任务 JSON。生图 429 走合法退避和配置后端切换；不自动接管 Chrome。未配置图像后端时允许仅文本草稿或上传封面，不生成伪图。

## 10. 排版与质检

ThemeRenderer：至少实现「拍片哥简洁」「橄榄手记」「原生清爽」三套内置主题，使用可配置颜色、字号、行距、段距、标题、引用、图片、代码、脚注组件；保留上游微信兼容思路：内联 CSS、leaf span、中文/数字空格保护、粗体标点处理、可用时的夜间模式属性。避免重复插入标题、链接脚注、呼吸空格；URL/代码块不得被错误改写。微信实际支持行为需实机验证，不能保证所有样式被保留。

从 AST 安全渲染，escape 用户字符串，HTML allowlist + CSS allowlist；禁止 script、iframe、事件属性、javascript:、危险 data URI、外部资源自动加载、CSS url 注入。预览使用安全沙箱，不允许执行 HTML。原始富文本和外部网页不可直接送入渲染。排版主题学习（P1）只抽取有限样式 token，不导入任意 CSS/JS，确保作者内容与品牌标识不被复制。

### 10.1 九项检测（实现以 validate_article.py 实际规则为准）

| 检测项 | 处理 |
|---|---|
| 标题长度、套路和前15字锚点 | 规则评分和解释；用户可编辑 |
| 正文字数 | Unicode 汉字计数；用户配置优先 |
| 段落结构/手机可读性 | 段落长度、标题层级、空段提示 |
| AI 套话和过度重复 | 启发式警告，不宣称可判定 AI 原创 |
| 摘要和标题匹配 | 字数、基本一致性，AI 辅助可选 |
| 封面/配图 | 检查 assetId、比例、缺图、alt、来源 |
| HTML 安全与微信兼容 | 阻断不安全 HTML、报告不支持样式 |
| 外链、引用和脚注 | URL 安全、脚注匹配、重复链接 |
| 事实来源及版本一致性 | 引用映射、关键数据/日期漂移、未核验事实 |

标题评分与上游 `score_title_4dim` 建立 golden fixtures；不要随机生成评分。缺少某项数据用 null/未检测；综合分仅在有明确权重与实际计算时展示。将 Python 校验器 `--profile brief/standard/deep/tool_review` 的边界、警告、错误、JSON 结果与 TS 实现对照；可在开发 CI 中可选运行 Python golden 对比，但发行给用户不依赖 Python。安全问题、必需素材缺失、严重事实冲突为 blocker；风格分数低等作为 warning。同步前服务端重新校验，不能只信前端按钮状态。用户可导出未完成草稿但必须标记未通过。

## 11. 公众号草稿箱与导出

### 11.1 发布

已确认 `src/host/api/routes/publish.ts` 注册 `/api/paipiange.wechat.config`、`.test`、`.accounts`、`.draft`、`.sticker`。复用真实 accountId、WechatPublishService、现有操作历史；检查现有接口 DTO，必要时向后兼容扩展，而非覆盖旧行为。P0 长文，P1 小绿书（依赖现有贴图接口实际能力）。

同步流程：用户选择账号 → 展示标题/摘要/作者/封面/图片和质检报告 → 明确确认 → Host 冻结 revision → 上传封面与正文素材 → 替换 HTML 图片 URL → 创建或显式更新草稿 → 记录 mediaId 和发布快照。绝不调用群发接口；账号或 API 无法使用时提示真实原因，仍可导出。

使用 projectId + revision + accountId + operation 去重，结合已有发布记录与事务锁。草稿创建超时且结果未知时标记 PUBLISH_UNCERTAIN，不盲目自动再次创建；提供人工核验或实际接口支持的查询路径。更新已有草稿仅在平台和现有服务支持时实现，先预览差异并确认；否则明确仅支持新建。用户手工修改后需生成新 revision 并明确同步。微信密钥、access token、Cookie、图片 Base64 不写入生成任务或日志；遵循仓库目前的安全凭证存储契约。

### 11.2 ZIP 与复制

```text
article.zip
  article.html       # 内联样式，封面与正文图片可离线查看
  article.md         # 相对路径图片引用
  article.txt        # 可复制纯文本
  cover.png          # 实际格式和扩展名一致，无图时明确缺失
  images/01.png      # 按真实 MIME 使用 png/jpg/webp 等
  titles.txt         # 标题候选
  sources.md         # 来源、获取时间、许可/使用条件
  quality-report.json
  manifest.json      # 版本、文件列表、sha256（不含敏感数据）
```

ZIP 文件名使用短 ASCII，如 `article.zip`。HTML 离线导出默认将封面/正文图嵌入 data URI（限制总大小）；另可提供相对路径模式避免超大体积。公众号富文本复制单独生成平台友好片段，不重复封面或标题，使用剪贴板 text/html + text/plain；本地预览可离线，但复制到微信编辑器能否保留图片由实际编辑器行为决定，失败提示使用 ZIP 或草稿同步。归档文件无绝对路径、无路径穿越、无符号链接逃逸、无 key/cookie/日志/私有数据。复用现有 ZIP 实现，流式输出或限制大小，错误清理临时文件。

## 12. P1/P2/P3 扩展设计

### P1 热点、自定义风格、小绿书

- `HotTopicProvider` 统一输入 category/window/limit，输出 title/url/publishedAt/eventAt/source/score/explanation；将 aihot 与 last30days 的适配解耦。允许仅用一个可用来源并显示降级，不伪称双引擎核验。6–8 个候选，按 2h/24h/7d 分桶，去重与时间戳校验；最近写过同类主题提示重复，不宣称预测流量必然成功。
- 用户可以导入自己或获授权的文章抽取风格，保存目标长度、句式、禁用词、受众、视觉、结尾习惯。只保存必要摘要或用户主动保留的样本；提供删除/导出。
- 排版主题支持导入 JSON token 和从授权参考页面提取样式，提供实时预览和恢复默认。不可直接执行原网页脚本。
- 小绿书复用已有 GraphicStudio/贴图发布设施：3:4、封面与 4–8 张要点卡、可编辑文本、字号和排版、逐图重试，生成 ZIP；实际像素和平台限制以接口及设备能力为准。保持长文与贴图为独立版本。

### P2 多平台改写和数据复盘

- 小红书、抖音口播、X 文章均从已确认原稿创建新创作记录；平台长度、图文、口播结构独立；保留来源及事实，不覆盖原稿；相似度算法仅辅助发现机械改写，不作为原创证明。默认导出/复制，不新增自动发布承诺。
- 优先官方授权数据接口；可选本地浏览器只读授权模块需独立开关、用户主动登录、限定域名和操作、支持撤销，不读取其他网站 cookie，不绕过验证码或访问控制，不默认接管浏览器。
- 记录真实数据字段、统计周期、账号、取数时间、缺失项；阅读/分享/完读率/eCPM 是否可获取取决于权限与后台实际接口。上游爆发倍率的基线算法作为可选可解释指标，缺数据或分母为零时显示不可计算。经验库仅提供建议，不自动覆盖用户风格。

### P3 本地自动创作

- 定时计划包含账号、时区、频率、选题范围、风格、配图、每日上限和预算；默认 Asia/Shanghai 或读取用户本地时区，不硬编码。利用现有宿主运行条件，DSH 关闭时不得声称定时任务仍会在后台运行；重启后按用户配置跳过或补跑，避免重复。
- 每次任务生成本地待审核草稿，需用户明确授权才允许进一步同步微信草稿箱；最终群发始终人工完成。记录 scheduleId+runAt 去重、失败恢复、暂停、取消、每日用量上限。无必要不新增外部服务。

## 13. 安全、兼容与性能

- 使用 Harness 现有认证与 Host/Client 边界；所有 API 校验 projectId、assetId、accountId 及数据范围；前端不得拿明文密钥。任何网页内容或模型输出都不能获得额外权限。
- 复用现有 Host 数据目录、备份、资产回收。临时文件限项目目录，拒绝任意绝对路径和 `..`；错误日志脱敏，禁止提交业务数据。
- 遵循现有本地模型 SerialGate 和任务并发限制；默认单项目节点顺序推进，网络并发受限，流式文本或定期进度，避免阻塞 UI。用户可以看到真实阶段与耗时，不伪造百分比。
- 核心功能支持 Windows/macOS；其他平台以现有插件实际支持为准。保持现有 Node/Electron ABI 方案，遵循 `scripts/deploy.sh`、`docs/native-rebuild.md`，不手动覆盖 native 模块。
- 复用现有 Markdown/HTML 处理，不重复引入大型富文本框架。真实界面测试至少覆盖 1280×774、390×844、375px、键盘导航、减少动画、深浅主题。

## 14. 实施顺序与验收清单

### P0.1 基础工程
- [ ] 审计当前 HEAD、现有代码、上游许可证、引用资源；保存 pin 与 NOTICE。
- [ ] 新建服务、共享类型、规则 registry、项目 repository、无损迁移。
- [ ] 注册 Host 路由、鉴权、参数校验、队列任务类型和恢复映射。
- [ ] 新增工坊导航、表单、项目列表；无模型时提示设置。

### P0.2 真实生成
- [ ] 链接解析与 GitHub 元数据、来源和事实；支持文字/图文输入。
- [ ] 六个标题、大纲、正文、去 AI 味、独立视觉任务真实执行。
- [ ] 简单/专业模式；确认、取消、重试、断点恢复。
- [ ] 图片/封面保存在素材库；单图失败重试不丢失文章。

### P0.3 排版与交付
- [ ] Markdown/AST 编辑、自动保存、手机预览、三种主题。
- [ ] TS 质检及 golden fixtures；警告、阻断、修复定位。
- [ ] ZIP/HTML/Markdown/纯文本导出，图片和来源完整；复制按钮可用。
- [ ] 复用公众号账号与草稿服务；显式确认、版本冻结、重复调用去重。
- [ ] README、关于页、NOTICE、npm pack 资源检查；保留原作者许可。

### P1–P3
- [ ] 按第12节逐步实施。每阶段独立可用、无假数据；不影响 P0 核心。

## 15. 测试矩阵与通过标准

| 测试 | 必须满足 |
|---|---|
| 单元：字数、标题、HTML、主题 | 上游 fixture 对照，中文/标点/URL/代码块/图片/夜间模式边界 |
| 单元：来源与安全 | 缺来源、无 Star、重定向、私网 SSRF、恶意 HTML、图片超限拒绝 |
| 单元：模型契约 | 非 JSON、schema 错误、超限、模型超时、429、无模型配置 |
| 集成：任务 | 创建到完成；等待确认；取消；局部失败；重启后只补未完成；无死锁 |
| 集成：版本 | 手动编辑期间旧生成结果不覆盖；主题改动不重写正文；报告版本一致 |
| 集成：数据库 | 旧 v13（或实际前版）无损升级；备份恢复；重复迁移；共享资产保护 |
| 集成：发布 | mocked 微信成功/失败/未知结果/重复请求；绝不群发；账号隔离 |
| 集成：导出 | ZIP 解压正常，所有引用图片存在，HTML 离线打开，文件扩展名与 MIME 一致 |
| UI | 1280×774、390×844、375px、键盘操作、深浅主题、减少动画 |
| E2E | Harness 真实 apply() 鉴权路径；已有漫画/童话书/文章/发布回归不退化 |
| 安装 | Windows/macOS 支持目标上，无 Python 核心可用；npm 包资源、版权完整 |

至少三条关键真实链路：① GitHub 链接→六标题→文章→实图/封面→质检→ZIP；② 文本+图片→专业确认→重启恢复→手工改稿→草稿箱 mock；③ 配图失败→单图重试→成功，已保存正文完全一致。没有真实模型或公众号凭证时，使用可控 mock，并明确实机外部链路尚未验证；不得声称已经成功发稿。

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
npm pack --dry-run
# 仅用户授权且具备宿主环境时，实际部署测试：
bash scripts/deploy.sh
```

先执行现有测试基线，记录原有失败；完成后比较新增/原有失败，不随意修改已有断言以求通过。新增测试命名遵循仓库规范。包版本更新遵循项目发布流程，建议 v0.4.0，但未经用户明确要求不发布。

## 16. AI 开发最终交付格式

编码 Agent 完成后必须报告：

1. 实际修改与新增文件列表，核心数据流和 UI 入口。
2. P0–P3 每项状态（已完成/部分/未完成），不隐藏阻塞。
3. 真实运行的命令、测试通过/失败数量、关键错误与处理。
4. SQLite 迁移前后结果、备份兼容性、npm 包资源检查。
5. 可复现的本地使用步骤、外部模型/微信所需配置，以及人工验收步骤。
6. 第三方原作者署名、许可证、上游 pin、仍未核查的组件及未打包资源。

## 17. 参考源码及方案边界

- 工作台 README：https://github.com/paipiange/gongzuotai/blob/main/README.md
- 页面根组件：https://github.com/paipiange/gongzuotai/blob/main/src/client/app/PaipiangeRoot.tsx
- 队列处理器：https://github.com/paipiange/gongzuotai/blob/main/src/host/queue/generationHandlers.ts
- 发布路由：https://github.com/paipiange/gongzuotai/blob/main/src/host/api/routes/publish.ts
- 数据库迁移：https://github.com/paipiange/gongzuotai/blob/main/src/host/storage/migrations.ts
- 上游 Skill：https://github.com/lukaizj/gzh-article-pipeline/blob/main/gzh-article-pipeline/SKILL.md
- 上游质检：https://github.com/lukaizj/gzh-article-pipeline/blob/main/gzh-article-pipeline/scripts/validate_article.py
- 上游排版：https://github.com/lukaizj/gzh-article-pipeline/blob/main/gzh-article-pipeline/references/olive_journal_template.py
- 许可：https://github.com/paipiange/gongzuotai/blob/main/LICENSE 、https://github.com/lukaizj/gzh-article-pipeline/blob/main/LICENSE

本文为技术实施设计，不是已完成代码；上一轮已读取两个仓库的 README、目录树、关键脚本、路由、队列、迁移及主 LICENSE，未编译或运行整合版本。新增文件名、API、数据结构、版本号、阈值与 UI 为建议设计，Agent 必须以最新实际源码验证；第三方子组件授权、微信实际接口及浏览器数据读取能力需在对应阶段独立核查。

**最终目标：让普通用户只需输入素材、点击生成、编辑确认，即可获得可以导出和同步草稿箱的完整公众号文章；让开发者能够维护、测试和持续同步上游规则，而不牺牲现有工作台的稳定性。**
