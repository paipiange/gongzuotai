# 拍片哥工作台（paipiange）

[![CI](https://github.com/paipiange/gongzuotai/actions/workflows/ci.yml/badge.svg)](https://github.com/paipiange/gongzuotai/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/dsh-paipiange.svg)](https://www.npmjs.com/package/dsh-paipiange)
[![官网](https://img.shields.io/badge/官网-paipiange.com-d4a24c)](https://paipiange.com)
[![LINUX DO](https://img.shields.io/badge/LINUX%20DO-社区-orange)](https://linux.do/)

> A local-first AI content studio running as a DeepSeek Harness plugin — copywriting, images, video and Q-version comics for WeChat / Xiaohongshu / Zhihu / Toutiao, from idea to publish.

面向 DeepSeek Harness 的本地优先 AI 内容创作工作台。当前已打通原生插件入口、AI 文字/图片创作、手绘漫画工坊、专属童话书工坊、持久化后台任务、模板与提示词库、素材与备份、发布管理与工具羊毛。

## 网盘下载

GitHub 访问不便时，可通过夸克网盘获取源码压缩包：

- 夸克网盘：[gongzuotai 源码压缩包](https://pan.quark.cn/s/133dc99621de)
- 插件安装包（tgz）见 [Releases](https://github.com/paipiange/gongzuotai/releases)

## 快速开始

### 安装（作为 Harness 插件）

**新机器首选：dsh 插件命令，务必钉版本号**

```bash
dsh plugin add dsh-paipiange@0.3.16
```

也可在 Harness 插件市场（Plugin Market）搜索 `dsh-paipiange` 一键安装，或手动在 profile 的
`package.json` 声明 `"dsh-paipiange": "0.3.16"`。

> ⚠️ **四个必踩的坑，务必规避：**
>
> **1. 一定要钉版本号 `@0.3.16`，不要裸包名或 `^0.2.0`。** pnpm 的 `minimumReleaseAge`
> （默认 24 小时）会过滤「发布不足 24 小时」的版本，裸包名/范围会静默回退到旧版
> （0.2.0~0.2.3 的 `better-sqlite3` 是强依赖，缺 Python 时触发 `node-gyp` 编译失败）。
> 只有 0.2.6+ 彻底移除了 better-sqlite3 依赖（vendor 内置二进制），安装期零编译。
>
> **2. 走 npm registry 安装，绝不用本地 `file:` tarball（尤其路径含中文）。** 用
> `"file:D:/.../工作台/xxx.tgz"` 安装时，pnpm 会把中文路径 URL 编码进符号链接目录名，
> dsh 主程序 import 插件时无法解析，报 `ERR_MODULE_NOT_FOUND`，插件「只有名字、没有描述」。
> 必须用 npm 版本号走 registry（纯 ASCII 符号链接）。
>
> **3. 市场搜索务必搜 `dsh-paipiange`，不要搜裸名 `paipiange`。** 双包发布时裸名
> `paipiange` 的 client bundle 里 `__ModuleLoader__.load` 的 id 仍是 `dsh-paipiange`，
> 与 dsh 按 entry 名「paipiange」对账时 id 错配，会导致侧边栏 tab 不显示、插件无描述。
> 请优先安装 `dsh-paipiange`（id 与包名一致，正常显示）。
>
> **4. 旧版已 deprecate，但挡不住 minimumReleaseAge 门控，还是得钉 `@0.3.16`。**
>
> 若希望裸包名也能始终装到最新版，可在 Harness profile 的 `pnpm-workspace.yaml` 关闭
> 发布年龄门控：
>
> ```yaml
> minimumReleaseAge: 0            # 永久关闭门控，裸包名/范围都能追到 latest
> ```
>
> 详见 [docs/install.md](./docs/install.md)。

### 从源码构建

```bash
# 1. 克隆并安装依赖
git clone https://github.com/paipiange/gongzuotai.git
cd gongzuotai
pnpm install

# 2. 本地 UI 预览（仅调试 UI，非插件入口）
pnpm dev

# 3. 构建并一键部署到实机 Harness（自动处理 native ABI）
bash scripts/deploy.sh
```

> ⚠️ 插件依赖 `better-sqlite3`（原生 addon），其 ABI 必须匹配实机 Electron 版本。请用 `scripts/deploy.sh` 一键部署，**不要**手工 `pnpm install` 覆盖。详见 [docs/native-rebuild.md](./docs/native-rebuild.md)。

## 当前已实现

- Harness Host / Client 双端源码骨架与 `cordis.patch.yml`。
- 产品品牌统一为“拍片哥工作台”，内部标识统一为 `paipiange`。
- 精简分组侧栏导航：按「创作 / 资源与资产 / 运营与发现」分为 3 组 8 项一级入口，保留「手绘漫画 / 专属童话书」独立入口，将「模板中心 / 提示词库 / 灵感中心」「创作记录 / 素材库」「发布管理 / 数据分析」收拢为页内二级 Tab，底部提供「设置中心 / 关于」紧凑入口。
- 首页暖棕金国风工作台：顶部工具条、轮播 Hero（含「在线更新」快捷检查按钮）、灵感卡、分类筛选、快捷创作、精选模板与真实最近创作记录。
- AI 文章、图片、标题、营销文案、小红书工作台界面，支持本地草稿自动保存与断点恢复。
- **手绘漫画工坊**：支持文字、图片、图文一键生成中文手绘漫画，内置 12 款画风预设与自定义画风管理、分镜编辑、中文排版合成、ZIP 导出与公众号草稿同步，并支持在线生图、ComfyUI 自定义工作流映射及本地生图串行队列（`SerialGate`）。
- **专属童话书工坊**：4 步引导创建、6 款本地主题封面、角色参考图锁定、全屏灯箱、翻页阅读器、双语翻译、本地/在线/自定义 HTTP TTS 配音、离线有声包及图文合成 PNG/PDF/HTML/ZIP 导出。
- **公众号创作工坊**：从选题到排版质检的公众号长文一站式创作（九节点流水线、手动审核闸、乐观锁编辑、9 项质检、三套排版主题、ZIP 导出与公众号草稿同步），复用现有模型与生图后端，无需安装 Python。内置「**卡神**」（`khazix`）与「**卡神和拍片哥综合**」（`khazix-paipiange`）两套独立写作风格（含篇幅档位、公开资料解读 / 已有真实实测素材证据模式、五类文章原型、四层风格质检、新建版本风格切换与同素材多风格对比），方法论参考开源项目 [KKKKhazix/khazix-skills](https://github.com/KKKKhazix/khazix-skills)（MIT License，`Copyright (c) 2026 数字生命卡兹克`），MIT 许可证与固化规则随包保留在 `engines/writing-styles/khazix/`。
- **模板中心、提示词库与素材库**：模板中心支持两步确认删除模板并即时同步首页；提示词库内置 1,686 条公开图片提示词（含 GPT-Image-2 案例分类），支持一键带入图像工作台；首页轮播与素材库支持 `Ctrl+V` 粘贴传图。
- **工具羊毛与关于页**：内置软件/网站/福利聚合页与「关于」页，支持 GitHub 仓库夸克网盘下载及限制仓库彩蛋解锁。
- **自定义 TTS 与多后端管理**：设置中心支持多模型后端配置、ChatGPT2API 号池预设，以及 OpenAI 兼容 / 自定义 HTTP TTS 语音后端配置与连通性测试。
- **Muse2API 集成（v0.5.0）**：新增「Muse 创作」中心（文生图 / 图生图 / 文生视频 / 图生视频 + 纯文本对话），并将 Muse 图片/视频后端接入公众号工坊配图、手绘漫画分镜、专属童话书插画（私有素材需作品内明确授权）与素材库「发送到 Muse 图生视频」；密钥只存本机 Host，配置教程见下方「Muse2API 后端配置」。
- 页面导航、侧栏折叠、移动抽屉、搜索、灵感切换、Toast、表单校验反馈、375px 至桌面宽度响应式适配、键盘焦点与减少动画支持。
- 首页最近创作、创作记录搜索、继续编辑、归档、恢复与永久删除；手动草稿复制与 Markdown 导出，未配置模型时不伪造 AI 结果。
- 本地待发布清单和基于真实草稿状态的数据统计；发布管理保存操作历史、微信 `media_id`、失败原因、重试次数、状态刷新、版本快照与发布前检查。
- Host 侧 SQLite v14 schema（支持从 `v0.3.13` 等旧库无损自动迁移）、跨平台私有数据目录、持久化生成队列（跨页面/重启继续、并发限制、暂停/继续/取消、指数退避重试）与一致性备份恢复。
- 真实插件 `apply()` 端到端回归覆盖 Harness 鉴权、路由、SQLite 迁移、生成队列重启恢复、童话书与手绘漫画完整链路，以及公众号创作工坊流水线冒烟测试（九节点推进、手动审核、乐观锁、暂停恢复、失败重试）。

## 界面预览

首页（暖棕金国风主题，本地优先）：

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/home-hero.jpg" alt="首页 · 创作灵感" width="100%"></td>
    <td align="center"><img src="docs/screenshots/home-banner.jpg" alt="首页 · Banner" width="100%"></td>
  </tr>
  <tr>
    <td align="center" colspan="2"><img src="docs/screenshots/home-inspiration.jpg" alt="首页 · 灵感卡" width="100%"></td>
  </tr>
</table>

## 当前边界

- 视频创作不调用付费文生视频供应商：可用本机 ComfyUI / LLM+无头渲染的本地路线，或用户自建的 Muse2API 服务；本地渲染参考开源插件 [dsh-video-workbench](https://github.com/Merziller/dsh-video-workbench)。
- 微信公众号只同步到草稿箱；最终群发仍由用户在公众号后台确认。
- 为保护隐私，发布重试不会把图片 Base64 或第三方凭证写入数据库；已处理的图片仅在当前面板会话内缓存，用于失败后免重传的断点重试，关闭面板即释放。

## 本地开发

```bash
pnpm install
pnpm dev
```

本地预览页只用于 UI 开发，不替代 Harness 原生插件入口。

站内静态数据同步（`ai_prompt_ppg` 变更后按需执行并提交数据改动）：

```bash
pnpm sync:prompts        # 同步提示词库（支持 --source <目录> 或 --online）
pnpm sync:welfare        # 同步工具羊毛数据集
pnpm sync:about:github   # 同步关于页 GitHub 仓库列表（保留夸克网盘链接映射）
```

安装、升级与卸载见 [docs/install.md](./docs/install.md)。

## 部署到实机 Harness（重要）

本插件依赖 `better-sqlite3`（原生 addon），其实机运行时为 Electron，
**ABI 与开发机标准 Node 不同**。每次改代码后，请勿手工 `pnpm install` 或
`cp` 覆盖（会破坏 native 依赖的 ABI），统一用一键部署脚本：

```bash
bash scripts/deploy.sh
```

脚本会自动完成：探测实机 Electron 版本 → 构建打包 → 针对该版本重编译
`better-sqlite3` → 同步 native 二进制 + 补齐 `bindings`/`file-uri-to-path`
→ 更新插件产物 → 用实机 Electron 实测自校验。详细原理见
[docs/native-rebuild.md](./docs/native-rebuild.md)。

遇到安装、ABI、路由 401、视频生成等问题，先查 [docs/troubleshooting.md](./docs/troubleshooting.md)。

## Muse2API 后端配置

[Muse2API](https://github.com/paipiange/muse2api) 是部署在用户自己机器（或自有服务器）上的开源多模态网关，工作台把它当作一类可选后端接入。所有请求由 Host 发送，密钥不进入浏览器代码。

1. **部署服务**：按 Muse2API 仓库说明在本机或自有服务器启动服务，默认监听 `http://127.0.0.1:18610`。本地服务不必暴露到公网；若使用反代，请配置 HTTPS 并限制来源。
2. **添加后端**：设置中心 → 后端管理 → 新增，类型选择「Muse2API」，填写 Base URL（可带或不带 `/v1`，会自动规范化）与 API Key。
3. **连接测试**：点「测试连接」。工作台调用 `GET /v1/models` 校验密钥与服务可达性，不会消耗生成额度，并区分 401/403/404/断网给出可操作提示。
4. **能力开关**：按服务实际能力勾选图片、视频、对话。未开启的能力在界面中显示禁用状态与原因，不会静默回退到其他供应商。
5. **选择使用**：以下入口会出现在配置里启用了对应能力的 Muse 后端（需手动选择，不会被自动兜底选中）：
   - **Muse 创作**：文生图 / 图生图 / 文生视频 / 图生视频 + 纯文本对话；
   - **AI 图像工作台 / 视频创作**：模型选择器中的 Muse 后端；
   - **公众号工坊**：文章配图与封面；
   - **手绘漫画工坊**：分镜按页多图（失败单页可重试）；
   - **专属童话书**：插画与角色验证（私有素材外发前必须在作品中勾选「发送到 Muse 远程服务」授权）；
   - **素材库**：图片卡片的「Muse 视频」按钮，以该图为参考生成视频。
6. **隐私提示**：素材一旦发送到远程 Muse 服务即离开本机；童话书默认拒绝外发私有素材，素材库发送前会提示确认。生成结果是真实任务产物，同一提示词秒回可能是服务端缓存命中，属正常行为。

## 验证

```bash
pnpm typecheck
pnpm test
pnpm build
```

构建输出：

- `dist/`：本地 UI 预览产物，不发布为插件。
- `lib/index.js`：Host 模块。
- `lib/client.js`：Client 模块。

UI 验收同时覆盖 1280×774、390×844 和减少动画模式。开发预览中的草稿只写入浏览器 `localStorage`，不会进入仓库；正式数据仍需在验证 Harness 认证与运行时契约后迁移到 Host SQLite。

## 隐私与安全

请遵守 [AGENTS.md](./AGENTS.md)：不要提交密钥、个人信息、真实业务数据、数据库、上传素材、日志或本地敏感配置。模型凭证只能由后续 Host 适配层安全读取，不能进入浏览器代码或 Git 历史。

## 常见问题（FAQ）

<details>
<summary>安装后插件不生效 / 路由报错？</summary>

多为 `better-sqlite3` 的 ABI 与实机 Electron 不匹配导致。请改用 `bash scripts/deploy.sh` 重新部署，它会自动探测 Electron 版本并重编译 native 依赖。详见 [docs/native-rebuild.md](./docs/native-rebuild.md)。
</details>

<details>
<summary>为什么不能直接 `pnpm install` 后覆盖到实机？</summary>

实机 Electron 的 ABI 与开发机 Node 不同，直接 install 会把 native 依赖编译成错误 ABI，导致插件启动崩溃。统一走部署脚本。
</details>

<details>
<summary>AI 视频生成怎么用，会不会调用付费文生视频？</summary>

视频创作支持本机 ComfyUI、LLM 编写动画 HTML → 无头浏览器逐帧截图 → FFmpeg 合成（参考 [dsh-video-workbench](https://github.com/Merziller/dsh-video-workbench)），以及用户自建的 Muse2API 服务（见「Muse2API 后端配置」）。全部由用户自己的环境出片，不调用付费文生视频供应商。相关第三方组件许可见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
</details>

<details>
<summary>我的 API Key 会泄露吗？</summary>

不会。密钥只保存在本机 Host 侧，前端拿不到明文；仓库也不允许提交任何密钥、个人信息或真实业务数据，见 [AGENTS.md](./AGENTS.md)。
</details>

## 架构

整体为 Host / Client 双端结构，架构图与数据流见 [docs/architecture.md](./docs/architecture.md)。

## 技术方案与贡献

- 代码结构与数据流见 [docs/architecture.md](./docs/architecture.md)。
- 未来规划见 [ROADMAP.md](./ROADMAP.md)。
- 模板结构、占位符语法与贡献方式见 [docs/templates.md](./docs/templates.md)。
- 想贡献代码请先读 [CONTRIBUTING.md](./CONTRIBUTING.md)。
- 发现漏洞请查看 [SECURITY.md](./SECURITY.md)。
- 第三方依赖许可见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 友情链接

- **拍片哥AI 官网**：[paipiange.com](https://paipiange.com)
- **LINUX DO 社区**：[![LINUX DO](https://img.shields.io/badge/LINUX%20DO-社区-orange)](https://linux.do/)

## Star History

<a href="https://www.star-history.com/?repos=paipiange%2Fgongzuotai&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=paipiange/gongzuotai&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=paipiange/gongzuotai&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=paipiange/gongzuotai&type=date&legend=top-left" />
 </picture>
</a>
