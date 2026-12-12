# 拍片哥工作台 v0.5.0：Muse2API 集成技术实现方案

> 交付对象：Codex / DeepSeek Harness / 其他编程 Agent。本文是待实施的工程规范，不代表功能已开发完成。
>
> 目标仓库：https://github.com/paipiange/gongzuotai
>
> 基线：`main`，`8e00569808b6e91868759c678986c1a9015e5e`，v0.4.0，提交时间 2026-12-11 21:48（UTC+8）。
>
> 上游服务：https://github.com/paipiange/muse2api ，以本次读取到的 README、`app.py` 为接口参考。实施前重新确认两个仓库 HEAD 和实际服务版本，记录 SHA，不盲目覆盖后续变更。

## 0. 给编程 Agent 的实施指令

- 先阅读仓库 `AGENTS.md`、`package.json`、`cordis.patch.yml`，检查 `git status`，阅读本文所列关键源码及已有测试。使用独立分支 `feat/muse2api-integration`；不得清理用户未提交的修改，不得擅自推送或发布 npm。
- 按 P0 → P1 → P2 → P3 分阶段完成；每阶段必须经过类型检查、测试和构建。先实现远程连接（包括用户已经自行启动的 localhost 服务），再实现本地托管。不得为 P0 引入 Python、Docker 或 Chromium 的强制安装依赖。
- 保持产品名「拍片哥工作台」、内部标识 `paipiange`、npm 包 `dsh-paipiange`，保持 DSH 原生插件形态和现有 Cordis 注册方式。不要重写 React 前端、Host API、SQLite 或现有队列。
- 原 `AGENTS.md` 要求视频走本地渲染。本需求引入用户主动配置的在线 Muse 视频后端，实施时应将这一条修订为「保留本地渲染默认路线；可选择明确授权的远程视频 Provider；不得伪造生成结果或静默发送素材」。其余安全和隐私要求不变。
- 所有本文中新命名的文件、字段及路由均为建议契约，除明确注明现有者外不是仓库现状；应根据实际代码最小化改动。必须真实实现，不可用 mock 代替生产功能；mock 仅用于自动化测试。
- 禁止将真实 Cookie、Token、API Key、用户素材、数据库、日志、私有地址写入仓库。只使用用户有权访问的服务及素材，遵循上游条款、限额和内容限制，不实现规避限制的功能。

## 1. 产品目标与边界

### 1.1 核心功能

| 能力 | P0/P1 目标 | P2/P3 增强 |
|---|---|---|
| 服务连接 | 本地已运行或远程 URL + API Key，检测可用性 | 可选本地服务启动/停止 |
| 图片 | 文生图、图生图、有序多参考图、批量任务 | 漫画、童话书、公众号封面配图 |
| 视频 | 文生视频、图生视频、异步状态、成片下载 | 多类型参考素材、分镜批量生成、剪辑合成 |
| 对话 | 可选纯文本聊天、提示词优化 | 创作模板及工作流 |
| 任务 | 持久化、真实状态、重试约束、恢复、素材入库 | 批量导出、按来源筛选 |
| UI | 设置中心 + AI 生图/视频 + Muse 创作入口 | 移动窄屏、可选管理页入口 |

### 1.2 不做的事情

- 不把 Muse2API 的 Python 后端、浏览器扩展、账号池、Cookie 抓取逻辑直接合并到 npm 包中。
- 不把 Muse 作为需要结构化 tool calling 的 DSH 主 Agent 模型。当前 Muse2API README 明确纯文本对话兼容端点不支持结构化工具调用。
- 不让前端直接访问 Muse2API，不为 Muse 放开其他 Provider 的 SSRF 保护，不将管理权限交给普通生成请求。
- 不承诺上游支持所有模型、任意时长、任意尺寸、精确动作复刻、人物一致性或远程取消。未联调的能力默认禁用或显示实验状态。

## 2. 基线源码与复用策略

| 现有路径（相对仓库根） | 用途与改造 |
|---|---|
| `src/host/index.ts` | Host 初始化、构造 settings/assets/tasks/queue、注册 SSE 与私有路由；注入 Muse 适配器，保持生命周期 |
| `src/host/imagegen/types.ts` | `BackendKind` 当前为 `llm-text/llm-image/comfyui/tts`；新增 Muse 配置、能力类型 |
| `src/host/imagegen/ImageGenService.ts` | `buildProvider`、`generateByBackend`、model override 需识别 Muse；保留已有 Provider |
| `src/host/imagegen/OpenAICompatImageProvider.ts` | 不直接复用其同步 90 秒超时、参考图拼接/缩小、通用公网下载器；维持其他后端行为 |
| `src/host/videogen/videoGenService.ts` | `VideoEngine` 已含 `llm/comfyui/remotion`；新增 Muse 分发或明确独立远程分支 |
| `src/host/queue/GenerationQueue.ts` | 现有持久化队列、重试、AbortSignal、`updateProgress`、恢复机制；复用 |
| `src/host/queue/generationHandlers.ts` | 图片/视频任务实际执行；现有视频分发只区分 comfyui 与 llm，必须修复 remotion 和 muse 的显式分发 |
| `src/host/storage/taskRepository.ts` | `TaskKind` 已有 image/video，直接复用；扩展远程任务检查点；核查恢复/重试是否清空 result |
| `src/host/storage/SettingsRepository.ts` | 后端列表、写入合并、脱敏投影；新增 Muse 配置并同步秘密保留逻辑 |
| `src/host/storage/assetRepository.ts` | 生成文件统一保存，复用素材库及项目关联 |
| `src/host/storage/migrations.ts` | 如需新表，使用原迁移体系，不破坏旧数据库 |
| `src/host/api/routes.ts`、`routes/generation.ts` | 私有 exact route 注册、后端 CRUD/测试、图片和视频 enqueue |
| `src/client/app/BackendFormModal.tsx`、`BackendManager.tsx`、`backendMeta.ts` | 统一后端管理 |
| `src/client/app/GroupedModelPicker.tsx`、`ImageGenPanel.tsx`、`StudioPage.tsx` | 选择 Muse 模型及生成入口 |
| `src/client/app/hostClient/{types,imagegen,videogen}.ts` | 共享 API 请求与响应类型 |
| `src/client/app/PaipiangeRoot.tsx`、`chrome.tsx`、`WorkspacePage.tsx` | 页面、导航、移动端菜单和恢复入口 |
| `src/client/app/taskResume.ts`、`GenerationLog.tsx`、`LibraryPages.tsx` | 历史任务、恢复、素材展示 |
| `src/host/gzh/GzhPipelineService.ts`、`comicgen/`、`storybook/` | P2 复用通用图片服务；逐模块检查是否硬编码后端类型 |

实施时用 `rg` 搜索所有 `BackendKind`、`llm-image`、`VideoEngine`、`engine ===`、`backendId`、`listBackends`、`video.generate`、`video.enqueue`、`referenceCapability`，避免遗漏 switch、类型守卫、筛选条件、模型列表、测试、备份与恢复路径。

## 3. 总体架构

```mermaid
flowchart TD
  A[DSH 工作台 React UI] --> B[已认证的 Host API]
  B --> C[SettingsRepository]
  B --> D[GenerationQueue + TaskRepository]
  D --> E[现有图片及本地视频引擎]
  D --> F[MuseImageProvider / MuseVideoProvider]
  F --> G[MuseApiClient + 远程任务检查点]
  G --> H[用户部署的 Muse2API]
  H --> I[用户授权的 Muse 服务]
  F --> J[MuseMediaService]
  J --> K[AssetRepository / 项目关联]
  K --> A
```

原则：工作台负责创作、调度、素材和显示；Muse2API 负责与 Muse 服务通信及已有授权管理。生成凭证只存 Host，所有网络调用只在 Host 进行。既有 DSH 登录与访问控制不变。

## 4. 新增目录（建议）

```text
gongzuotai/
  docs/muse2api-integration.md
  src/host/muse/
    types.ts
    MuseApiClient.ts
    MuseCapabilities.ts
    MuseImageProvider.ts
    MuseVideoProvider.ts
    MuseMediaService.ts
    MuseRemoteTaskRepository.ts
    MuseTaskService.ts
    MuseApiClient.test.ts
    MuseTaskService.test.ts
    MuseMediaService.test.ts
  src/host/api/routes/muse.ts
  src/client/app/museStudio/
    MuseStudioPage.tsx
    MuseImagePanel.tsx
    MuseVideoPanel.tsx
    MuseReferencePanel.tsx
    MuseTaskPanel.tsx
    MuseChatPanel.tsx
    museStudio.css
  src/client/app/hostClient/muse.ts
```

可按项目惯例合并小文件，避免为了目录完整制造空实现。P0 不必建立全部 UI 文件。不要新增第二套 SQLite、任务中心或素材库。

## 5. 后端配置与统一模型选择

### 5.1 类型设计（示例）

```ts
export type BackendKind = 'llm-text' | 'llm-image' | 'comfyui' | 'tts' | 'muse2api'

export interface MuseBackendConfig {
  baseUrl: string // 规范化为 http(s)://host[:port][/prefix]/v1
  apiKey?: string // Host 私有；UI 投影永远为空
  hasApiKey?: boolean
  imageModel?: string
  videoModel?: string
  chatModel?: string
  capabilities: { image: boolean; video: boolean; chat: boolean }
  concurrency: number // 默认 1，受全局队列上限约束
  requestTimeoutMs: number // 单次 HTTP，不等于生成任务总时长
  imageDeadlineMs: number
  videoDeadlineMs: number
}
// 在现有 Backend 中新增 muse?: MuseBackendConfig
```

建议初始值：单请求 30 秒（提交素材/下载使用独立时限）、图片任务 10 分钟、视频任务 20 分钟、并发 1；均为工作台策略而非上游 SLA。允许用户有界调整，校验正整数。上游服务 README 的默认图片/视频生成时限分别为 240/600 秒，需为排队和下载留余量。

### 5.2 配置管理

- 设置中心 → 新增后端 → Muse2API。字段：显示名、Base URL、API Key、图片/视频/聊天开关、模型、并发、任务超时；密码输入框；已保存只显示「已配置」。修改其他字段时保留旧 key，清除 key 必须是显式操作。
- URL 支持 `http://127.0.0.1:18610`、`http://127.0.0.1:18610/v1`、带合法路径前缀的 HTTPS 地址。只允许 HTTP(S)，拒绝 userinfo、fragment、query，不拼出 `/v1/v1`；远程 HTTP 默认提示风险，推荐 HTTPS。
- 连接测试：使用已配置后端的 `GET /v1/models` 验证可访问和鉴权；`/healthz` 可选且可能被反代禁止，不以它失败单独判定服务不可用。不得自动发生成请求作为连通性测试。
- `/v1/models` 返回的 ID 需按已知配置、服务能力和用户选择分组，不把所有模型都当作视频模型。生图默认可提示 README 的 `muse-image`；视频/文本模型以服务返回和实测为准。
- 更新 `BackendManager`、`backendMeta`、host/client `BackendKind`、后端 CRUD schema、连接测试、模型选择与能力判断。图片后端列表应包含启用 image 的 Muse；视频列表包含启用 video 的 Muse；文字模块仅在明确兼容时提供纯文本选项。
- API Key 不进入 URL、任务、结果、前端状态快照、导出和普通日志。检查现有备份机制，默认排除 Muse 凭证；如支持带密钥备份，需要显式确认和安全加密。优先使用宿主安全存储（若可用），否则遵循当前 Host 私有配置方式，不宣称 SQLite 自动加密。

## 6. Muse2API 真实接口契约

下表基于本次读取的 Muse2API `README.md`、`app.py`。所有请求由 Host 发送；鉴权 `Authorization: Bearer <api-key>`；路径相对于规范化的 `/v1` Base URL。

| 请求 | 响应与说明 |
|---|---|
| `GET /models` | 获取模型，实际字段以运行实例为准 |
| `POST /images/tasks` | HTTP 202，获取 `id`；支持 `Idempotency-Key` |
| `GET /images/tasks/{id}` | 成功时源码使用 `completed`，并补充图片 `data` 字段 |
| `POST /images/generations` | 同步生图，P0 正常生成不用该路径 |
| `POST /images/edits` | 支持 JSON/multipart，优先统一走异步图片任务 |
| `POST /videos` | 创建视频任务，返回 `id/task_id`、`status=queued`、progress；当前源码未声明视频幂等头 |
| `GET /videos/{id}` | 状态、真实进度、结果；当前源码将成功状态归一为 `completed` |
| `GET /videos/{id}/content` | MP4 文件流，推荐取片方式 |
| `GET /media/{filename}` | 图片/媒体文件，限定配置服务来源 |
| `POST /chat/completions` | 可选纯文本对话；不得当作工具调用 Agent |

### 6.1 异步图片示例

```http
POST /v1/images/tasks
Authorization: Bearer <configured-key>
Idempotency-Key: paipiange:<local-task-id>:image:0:v1
Content-Type: application/json
```

```json
{
  "model": "muse-image",
  "prompt": "生成一张奶油色背景的原创插画",
  "size": "16:9",
  "response_format": "url",
  "images": ["data:image/png;base64,<encoded-reference>"]
}
```

没有参考素材时省略 `images`，不要同时传旧版 `image/reference_image` 与 `images`。多参考图保留顺序和独立内容，不使用现有通用 Provider 的双图拼接或默认 768px 缩放逻辑。具体模型支持的比例以运行服务实测为准。

### 6.2 视频示例

```http
POST /v1/videos
Authorization: Bearer <configured-key>
Content-Type: application/json
```

```json
{
  "prompt": "让参考图片中的产品缓慢旋转，镜头平稳推进",
  "duration": 5,
  "size": "16:9",
  "images": [{"url": "data:image/png;base64,<encoded-reference>"}]
}
```

`GET /v1/videos/{id}` 查询；成功后优先调用 `/content`。视频请求是否支持 `model` 及各字段可选范围，需要从当前 `VideoRequest` 和真实服务确认，不直接复用本地视频帧率、分镜样式、模型字段。

P1 在参考视频/音频能力联调通过后，可提交 `videos`、`audios`、`files` 等有序数组。README 描述最多 10 个素材、单个 40 MiB、总计 100 MiB，视频不超过 120 秒；这些是本次源码文档中的输入限制，不是所有账号都能生成对应能力的保证。对实际 MIME、容器、时长和大小进行验证；考虑 Base64 膨胀和反代请求大小。P0 先支持图片参考，避免大型请求拖垮 DSH。

### 6.3 客户端实现要求

`MuseApiClient` 集中处理 URL、鉴权、请求超时、AbortSignal、JSON 校验、错误归一化。方法：`listModels`、`submitImage`、`getImageTask`、`submitVideo`、`getVideoTask`、`downloadVideo`、`chat`（可选）。不得把 HTTP 202 当错误。任务解析兼容 `queued/processing/running/completed/succeeded/success/done/failed` 等经过确认的状态，未知状态按协议错误处理，不伪造进度。

远程错误映射：401/403 → 检查密钥/授权（不重试）；400/422 → 参数错误（不重试）；404 任务不存在 → 停止自动重提并提示核对；409 幂等冲突 → 人工核对；429/503 → 对安全查询按 Retry-After 或退避；服务拒绝、额度不足、地区限制 → 显示原因并结束，不绕过。对 POST 的网络失败应区分未发出、已拒绝、结果未知，不笼统重试。

### 6.4 本机实测结论（2026-12，用户自建服务）

以下为交付前在用户本机 Muse2API 服务（Muse2API 仓库 `313dc75`，含服务端视频兜底超时修复）上的实测记录，作为契约事实补充；具体数值会随模型与负载浮动，仅代表本机当时表现。

| 实测项 | 结果 | 影响 |
|---|---|---|
| 文生图正常出图 | 约 30s 完成并入库 | 图片队列 deadline 足够，无需特殊处理 |
| 同 prompt 重复生图 | ~25ms 返回相同结果 | 服务端同 prompt 图片缓存秒回，属正常行为，不是失败或伪造 |
| 文生视频/图生视频 | 约 50–60s 完成，MP4 经 `/videos/{id}/content` 下载 | 客户端不设过短的请求超时；轮询期正常显示阶段与耗时 |
| 服务端视频兜底超时 | 未修复前视频任务会卡在生成阶段直至 600s 服务端兜底；`313dc75` 修复后恢复正常时长 | 已同步上游仓库修复（见 P2-5 备注），本地实例已生效 |
| 成片时长与请求 duration | 实际成片时长可能不等于请求时长 | 服务按其模型能力出片，时长参数仅供参考；UI 展示实际时长并附说明 |
| 参考图（多图保序） | 有序多图可用于图生图/图生视频 | 童话书/漫画/素材库入口按此契约传 asset ID，Host 侧转 data URL |

服务端环境本身（部署方式、模型、额度）由 Muse2API 仓库与用户管理，工作台只负责后端配置、任务提交与结果入库。

## 7. 图片 Provider

实现现有 `ImageGenProvider` 接口；普通 `generate()` 返回 `GeneratedImage[]`（Buffer、MIME、可选 meta），同时提供队列可调用的可恢复执行入口。

关键点：现有 `generateByBackend()` 接口只有 request 和 signal，不能凭空获得持久化任务 ID。因此针对排队的 Muse 图片，在 `generationHandlers.ts` 中显式进入 `MuseTaskService`，传本地任务 ID、图片子序号、参考素材 ID、检查点及 progress；对非队列调用，优先改为 enqueue，或使用临时请求上下文并明确无崩溃恢复。不把整个队列上下文塞进普通 Provider 类型。

- `ImageGenService.buildProvider` 支持 Muse；model override 分支需保留 Muse 类型，不得降级成通用 OpenAI Provider。
- 图片数量通过队列子任务处理：如上游单次只返回一张，按 `count` 或现有批次 requests 拆分；每个子任务使用稳定 ID 与独立检查点。不要依赖上游未验证的 `n` 参数。
- 参考素材仍由 `assetRepository` 读出，转换成 data URL；任务 payload 存 asset ID，不存 Base64。保留童话书私有素材权限检查和「必需参考图不可读则失败」逻辑。
- 结果下载并验证后入库；检测真实 MIME 与尺寸，不硬编码 `.png`，支持 WebP 等合法格式。按成功子任务恢复，不重复生成已完成图片。
- 现有通用 Provider 的超时、缩放、拼接、安全下载规则保持不变，新增 Muse 专用实现，不影响 ComfyUI。

## 8. 视频 Provider 与现有引擎分发

```ts
export type VideoEngine = 'llm' | 'comfyui' | 'remotion' | 'muse2api'

export interface MuseVideoOptions {
  referenceAssetIds?: string[]
  durationSec?: number
  aspectRatio?: '16:9' | '9:16' | '1:1' // 根据服务实测限制选项
  // P1+: 扩展按类型分类、有序素材；不在此处放 API Key
}
```

- `generation.ts` 的 `/api/paipiange.video.enqueue` 现有请求只接收 llm/comfyui；同步扩展类型、运行时白名单、payload、后端验证。未知 engine 返回 400，不静默降级。默认行为保留历史任务兼容性。
- `generationHandlers.ts` 中用显式 switch 处理四种引擎；Muse 分支不要求 `llm.prepareCall`、本地 Chromium 或本地渲染。Remotion 走原有引擎；顺手补回归测试防止误归类。
- `src/host/index.ts` 中现有 `/api/paipiange.video.generate` SSE 路径也需检查。对于 Muse，推荐 UI 使用现有 enqueue + 状态查询路径；如保留 SSE 兼容入口，应复用同一任务执行，不允许 SSE 和 enqueue 各提交一次。
- `VideoGenService` 保持本地引擎契约。Muse 可以在队列 handler 中使用独立的 `MuseVideoProvider` 并转换结果，避免远程成片被错误套用本地 fps/分镜/回退参数。
- 成片通过 `/videos/{id}/content` 下载。用受限的媒体探测读取宽高、实际时长、fps；无法确认的元数据留空，不能假报固定帧数或 `usedFallback`。按现有素材库 `kind:'file'` + `mimeType:'video/mp4'` 语义保存并关联创作项目。
- 不把本地动画参数强塞 Muse API；UI 按引擎显示不同字段。用户主动选择 Muse 才发送素材，不自动回退到其他云服务。

## 9. 持久化远程任务与防重复（P0 必须完成）

### 9.1 数据模型

现有队列会在 Host 启动时 `recoverInterrupted()` 重新排队。不能把 remoteTaskId 仅存内存或依赖可能被重试清空的 `result_json`。建议使用现有 migration 新增独立检查点表；它只是映射表，不是第二套任务队列。

```sql
CREATE TABLE IF NOT EXISTS muse_remote_jobs (
  local_task_id TEXT NOT NULL,
  item_key TEXT NOT NULL,
  backend_id TEXT NOT NULL,
  endpoint_fingerprint TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  remote_task_id TEXT,
  phase TEXT NOT NULL,
  remote_status TEXT,
  asset_id TEXT,
  last_error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (local_task_id, item_key)
);
```

按仓库实际主键、迁移版本和删除策略补充索引/约束。`item_key` 示例 `image:0` / `video:0`；`endpoint_fingerprint` 防止后端 URL 更换后误向新服务查询；不存 secret 或原始参考素材。`request_hash` 包含规范化参数、参考资产内容哈希、模型和后端，使用 SHA-256。

阶段值建议 `prepared/submitting/submitted/polling/downloading/saved/unknown/failed/cancelled_local`。记录 remoteTaskId 后才开始轮询；以远程 ID 查询而不是重新 POST。下载失败重试下载，入库失败重试入库。重启后从检查点恢复。

### 9.2 执行状态机

```text
本地 enqueue → prepared → submitting → submitted(remoteTaskId)
  → polling → downloading → saved(assetId) → 本地 success
  → 明确远程失败 → 本地 failed
  → POST 响应丢失且无安全幂等 → unknown → 本地不可自动重试
```

- 首次提交前持久化 `prepared/submitting` 和幂等 key。图片使用上游 `/images/tasks` 的 `Idempotency-Key`；同一子任务恢复沿用原 key 与相同 payload。新建用户明确要求重新生成的任务使用新 key。
- 视频当前 `app.py` 的 `create_video` 不接收幂等 header。若已知 remoteTaskId 则安全恢复查询；若在 submitting 阶段崩溃、连接中断或响应不明确，标记 `unknown`，禁止自动重提。UI 告知「可能已提交，请查看原服务任务或手动确认后重新生成」。此限制不得隐藏。
- 可另开 Muse2API 仓库 PR 增加视频幂等：同一 key + request hash 返回原任务 ID，不同 payload 返回 409；原子预留/创建任务并确保只有一个 worker；并发、崩溃、重启、任务清理、过期记录都要测试。确认上游实例已部署且支持后才开启视频自动幂等重试，不只凭客户端发送 header 判断。
- 本地素材入库也要幂等。优先用已有支持稳定键的仓库方法，否则引入可恢复的素材关联唯一键；考虑文件写入与数据库写入非原子，采用临时文件、校验、重命名、事务/补偿清理；崩溃在 asset 保存和检查点更新之间不能重复出现在素材库。
- 每轮 worker 检查 queue context 的有效性及 AbortSignal，防止旧 attempt 更新新任务。已完成子项直接复用 `asset_id`。用户删除素材时提示结果缺失而不是静默重复生成。

### 9.3 轮询与并发

- 初始轮询间隔建议 3 秒，网络错误退避到 15 秒上限；尊重 Retry-After；设置生成总 deadline。临时错误恢复查询原 ID，不重复扣费提交。
- 复用 `GenerationQueue` 默认全局并发（基线默认 2），新增按 Muse backendId 的共享并发限制，图片和视频共用；默认 1。避免排队等待占满全部全局 slot 导致其他任务饥饿，必要时在调度层加入 provider 资格判断。
- 上游有自己的排队机制；不伪造百分比。若无进度则显示阶段和耗时，有 progress 时显示已观察的上游进度。
- 暂停/取消只停止本地等待与下载；当前公开生成接口未确认远程取消，不宣称远端停止。暂停恢复优先查询原 remoteTaskId；取消后的上游任务可能仍然生成，应提示额度影响，不自动再次提交。
- 关闭工作台页面但 DSH Host 存活时任务继续；Host 退出或重启后依赖上游任务仍可查询及本地检查点恢复，不保证关闭电脑仍在本地执行。

## 10. 媒体下载、安全与隐私

### 10.1 专用媒体下载器

现有通用 `OpenAICompatImageProvider` 会阻止私网地址，但 Muse 自建服务可运行于 localhost。不能全局关闭 SSRF 检测。

- Muse 下载必须绑定用户明确配置且经过授权的 origin 及路径前缀。图片结果 URL 优先提取合法 `/v1/media/{filename}`，使用配置 origin 重建；拒绝路径穿越、编码绕过、协议切换、任意主机、非法重定向。不能把上游返回的任意 URL 当下载目标。
- 仅允许配置的 localhost/内网服务目标（用户显式配置的信任边界）；不允许任意 URL 参数驱动 Host 请求。禁止云元数据地址、link-local 和不可信 DNS 解析变化；对域名使用安全解析/连接策略，测试 DNS rebinding。
- 默认拒绝重定向；如确需支持，逐跳校验 origin 与路径，禁止向其他 origin 转发 Authorization。视频优先固定的 `/content` 路径。
- 流式下载到受控临时目录，设置最大响应字节（建议初始图片 40 MiB、视频 200 MiB，可有界配置）、超时、内容类型、文件头和容器检查。拒绝 HTML 错误页冒充图片或视频。清理临时文件、限制磁盘使用，不信任远端文件名。
- 大文件入库若现有 repository 只收 Buffer，P0 在严格大小上限下读取，P2 可扩展流式存储，避免多次大内存复制。

### 10.2 秘密和管理边界

- Muse2API 目前生成和 admin 接口共享 `MUSE2API_KEY`。生产远程部署应使用独立生成网关 key，并由网关将其转换为内部 key；只开放必要生成/媒体接口，管理接口隔离。
- Muse 管理页面优先提供「打开用户配置的管理后台」外部链接，URL 不带 key，不在 iframe 注入 Cookie，不代理账号凭证读取/修改接口给普通前端。
- 模型设置、健康检查、素材请求沿用宿主认证，服务端检查 backendId、asset ownership/私有书籍范围。不得借新路由绕过 DSH 认证。
- 上传前明确告知素材会发送至用户配置的 Muse 服务；童话书私有插画、真实人物、商业材料不应默认发往远端。失败时不静默换后端。

## 11. Host API 与 UI 契约

优先复用现有后端 CRUD、`/api/paipiange.imagegen.enqueue`、`/api/paipiange.video.enqueue`、任务查询、素材预览/下载接口；新路由仍使用 `registerApiRoutes` 的私有 exact route 与既有 error/json 约定。

| 路由 | 类型 | 说明 |
|---|---|---|
| `/api/paipiange.imagegen.enqueue` | 现有 POST，扩展 | 通过 backendId 选择 Muse，返回现有 202 task 契约 |
| `/api/paipiange.video.enqueue` | 现有 POST，扩展 | `engine:'muse2api'`、backendId、参考素材 ID |
| `/api/paipiange.muse.capabilities` | 建议新增 POST | 仅 backendId，返回已验证能力、模型和限制（脱敏） |
| `/api/paipiange.muse.chat` | P1 可选 POST | 复用现有纯文本能力优先；禁止工具执行 |

新增路由不接受任意远程 URL 或任意真实 key（后端新增/编辑本身除外）；不能向客户端返回远程完整 response、上游 Cookie、真实 key 或敏感错误栈。现有 task API 继续作为唯一任务列表来源。检查任务投影不得暴露敏感 payload；参考素材通过现有资产权限访问。

### 11.1 Muse 创作中心

- 在工作台内部侧栏增加「Muse 创作」，不另开 DSH 插件。保持 `.pa-root` 作用域、暖棕金国风主题、语义化颜色及现有交互组件。
- 页面布局：顶部服务/后端选择和设置入口；左侧创作模式及参考素材；中部提示词、比例、时长、数量、提交按钮；右侧结果或任务状态；底部最近任务。窄屏改为单列，不横向溢出。
- 模式：文生图、图生图、文生视频、图生视频；多类型参考创作和 Muse 对话根据已验证能力渐进开启。视频模式显示时长，图片模式显示数量；能力未开放时禁用相应选项并解释。
- 素材组件支持拖拽/选择文件/从现有素材库选取/排序/删除，显示 MIME、大小、数量；上传失败有反馈；使用 asset ID 作为后续请求引用。
- 提交前校验模型/比例/素材/权限。使用稳定 `clientRequestId` 防连点；前端按现有任务恢复方式重新挂载任务，而不是刷新后新建请求。
- 结果区：真实图片、MP4 预览、保存到项目、下载、复用提示词、重新生成（明确新任务）。不使用样例冒充生成结果，不以「取消成功」表示上游已取消。
- 检查 `PaipiangeRoot` 的页面类型、侧栏 `chrome.tsx`、首页快捷入口、返回逻辑、历史恢复和 `taskOrigin`，新增 `muse` 来源需保持旧来源兼容。

### 11.2 现有模块入口

AI 生图和 AI 视频直接新增 Muse 后端选项，不强制跳转新页面。公众号、漫画、童话书 P2 直接调用统一服务。已有素材库可将图片「发送到 Muse 图生视频」，生成后回到原项目。用户选择的后端和模型是任务快照，不能被随后修改的默认模型静默覆盖。

## 12. 深度整合与本地服务管理（P2/P3）

| 模块 | 实现要点 |
|---|---|
| 公众号工坊 | 复用现有文章封面/正文配图流程，按用户配置选择 Muse，真实图片入库并插入文章；不默认发布 |
| Q 版情侣漫画 | 每页独立提示词、固定人物参考 ID、按序多图、失败单页重试；一致性由生成结果决定 |
| 专属童话书 | 严格遵守私有素材范围，明确授权远程生成；每页图片可选转成视频片段 |
| 电商视频 | 用户授权产品素材 + DeepSeek 分镜 + Muse 独立片段 + 现有 FFmpeg 合成 |
| 批量任务 | 复用现有 queue、检查点、素材库和导出，输出 manifest 与失败明细 |
| DSH Go | Host 执行，前端适配窄屏/触屏；实际手机访问由 DSH 部署方式和授权决定 |

本地托管属于可选 P2：探测已有服务和版本；明确用户选择外部安装目录/运行方式；优先连接现有服务，只有明确启动指令才管理自有进程；Windows/macOS 检查 Python/容器环境，不自动下载执行未知脚本；固定可信发布版本、校验来源，启动超时、端口冲突与日志脱敏；停止只终止本插件拥有的进程。配置和账号仍由 Muse2API 管理。P0/P1 不依赖托管模式。

## 13. 分阶段实施任务与退出标准

### P0：核心服务（必须先完成）

- [ ] 获取最新 HEAD，确认 AGENTS 变更和 DSH 兼容版本。
- [ ] 新增 Muse 后端配置、Host 脱敏、连接测试、模型选择。
- [ ] 实现 MuseApiClient、异步图片、视频 Provider 与专用媒体下载器。
- [ ] 实现 SQLite 远程任务检查点、图片幂等、视频结果未知保护、并发限制。
- [ ] 修复视频 enqueue/handler 的显式引擎分发；验证旧 remotion/llm/comfyui 行为。
- [ ] 现有 AI 生图/视频入口可选择 Muse，真实生成并入库。
- [ ] mock 服务覆盖所有异常；用户授权的真实服务完成最小烟测后才能标记实际可用。

退出标准：设置一次、两个原有创作入口均可正常使用，重启恢复不重复生成，前端和日志无凭证。

### P1：独立 Muse 创作中心

- [ ] 工作台侧栏、页面路由、首页入口、样式和窄屏布局。
- [ ] 四种创作模式、参考图上传与选择、进度、任务历史、下载/复用。
- [ ] 多参考素材类型按实测逐项启用，可选纯文本对话。
- [ ] 错误、取消语义、能力不可用状态与任务恢复说明。

退出标准：用户无需离开工作台，即可提交并查看图片/视频真实结果；所有结果统一入素材库。

### P2：业务模块复用与可选本地托管

- [ ] 公众号工坊、情侣漫画、童话书适配能力和后端筛选。
- [ ] 私有素材授权、单页失败恢复、文章配图导出。
- [ ] 可选本地服务检测和启停、版本提示，不打包浏览器凭证。
- [ ] 可选 Muse2API 视频幂等服务端变更（单独提交、独立部署验证）。

退出标准：同一个 Muse 配置贯穿创作模块，原有默认工作流不受影响。

### P3：生产力增强

- [ ] 电商分镜、批量视频、FFmpeg/TTS 合成、提示词模板、ZIP 导出。
- [ ] DSH Go 及移动端真实验证、资源占用优化。
- [ ] 按用户实际反馈优化，不在未验证时标记支持。

## 14. 测试与验收矩阵

| 测试项 | 必须结果 |
|---|---|
| 旧数据库升级 | 原有任务/创作/素材/后端配置保留；重复启动不报迁移错 |
| URL 规范化 | 带 /v1、不带 /v1、合法反代前缀均正确；恶意 URL 拒绝 |
| 密钥投影 | GET/list/update 返回无真实 key；空编辑保留旧 key；普通备份不泄漏 |
| 连接验证 | 401/403、404、断网、服务不可用有区分，不生成图片消耗额度 |
| 图片 HTTP 202 | 受理后轮询，不当作失败；超过 90 秒仍可正常完成 |
| 多参考图 | 原始顺序与数量保留，不拼接；必需图缺失失败 |
| 图片断网提交 | 重用原幂等 key；服务只创建一个对应子任务 |
| 视频 POST 响应丢失 | 标记 unknown；上游无幂等时不得自动二次 POST |
| Host 崩溃 | 已保存远端 ID 继续查；已保存 asset 不重复入库 |
| 批次部分成功 | 只恢复未完成子项；已完成图片不重做 |
| 暂停/取消 | 停止本地轮询，清晰说明远端可能继续；旧 attempt 不污染状态 |
| 视频状态 | completed 正常取片；failed 显示错误；未知状态不伪造成功 |
| 下载 | 合法配置 origin 可用；跨域、恶意重定向、超限、HTML、路径穿越均拒绝 |
| 并发 | 全局及每后端限制生效；不同 Provider 不被长期饿死 |
| 本地视频引擎 | llm/comfyui/remotion 正常分发；默认行为不变 |
| 私有童话书 | 无授权不外发，不能越权读取其他项目素材 |
| UI | 1280×774、窄屏、键盘操作、减少动画；`.pa-root` 无宿主样式污染 |
| DSH 安装 | npm 包构建后在实际 DSH Desktop 加载，Windows/macOS 分别验证 |
| 真机烟测 | 使用用户自行配置服务和虚构素材，一图一视频；只在用户授权下消耗生成额度 |

建议 Vitest mock HTTP 服务记录请求次数、幂等键、请求 body 和状态序列，并用临时 SQLite 测试重启；不能访问真实账号作为默认 CI 步骤。构建前检查 package `files` 和 tsdown 输出是否包含新增模块及 CSS。

## 15. 执行命令与交付要求

在 Windows PowerShell / macOS / Linux 项目目录执行（工具版本以 `package.json` 为准）：

```bash
git status --short
git fetch origin main
git rev-parse origin/main
# 在确保工作区修改已妥善保留后：
git switch -c feat/muse2api-integration origin/main
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm release
```

`pnpm release` 当前是本地打包验证，不等同于 npm 发布；预期生成 `.artifacts` 中的包，确认实际脚本后执行。不得未经授权发布版本或推送主分支。

实施完成后交付：源码改动及小步 commit、本文更新后的实际 API 契约、README 配置教程、CHANGELOG、测试报告、DSH 实际运行截图（脱敏）、本地打包产物、未完成或待验证的功能清单。建议版本 v0.5.0，正式版本号由维护者确认。

## 16. 参考资料与本方案限制

- 工作台基线：https://github.com/paipiange/gongzuotai/commit/8e00569808b6e91868759c678986c1a9015e5e
- 工作台约束：https://github.com/paipiange/gongzuotai/blob/8e00569808b6e91868759c678986c1a9015e5e/AGENTS.md
- 工作台图片 Provider：https://github.com/paipiange/gongzuotai/blob/8e00569808b6e91868759c678986c1a9015e5e/src/host/imagegen/OpenAICompatImageProvider.ts
- 工作台队列：https://github.com/paipiange/gongzuotai/blob/8e00569808b6e91868759c678986c1a9015e5e/src/host/queue/generationHandlers.ts
- Muse2API README：https://github.com/paipiange/muse2api/blob/main/README.md
- Muse2API 实际路由：https://github.com/paipiange/muse2api/blob/main/app.py

本方案根据前次 GitHub 目录树和关键源码读取整理，尚未修改或编译任何仓库。Muse2API 的具体实例版本、能力、尺寸/时长支持、视频参考素材效果、DSH Desktop/Go 版本兼容及真实账号的生成效果均须联调验证。Muse2API 代码使用 MIT 许可证不等于获得 Muse 商业服务的无限使用、转售或其他授权。

**实施原则：一次配置，全工作台复用；优先异步、真实状态、可恢复、不重复提交；保留原本地能力；任何未验证的生成能力都不得冒充已实现。**
