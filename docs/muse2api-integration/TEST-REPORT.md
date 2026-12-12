# Muse2API 集成测试报告（2026-12-12，v0.5.0 分支 feat/muse2api-integration）

> 依据：`docs/muse2api-integration/muse2api-integration.md` 第 14 节测试与验收矩阵。
> 所有真实服务测试均使用虚构/合成素材，真实 API Key 只存在于本机 dsh 运行时库与 `.env.local`，未进入仓库。

## 1. 静态验证

| 命令 | 结果 |
|---|---|
| `pnpm typecheck` | 通过（0 错误） |
| `pnpm test` | 83 个测试文件、736 个用例全部通过，1 个跳过 |
| `pnpm build` | 通过（host ESM 1376 kB / client CJS 9597 kB） |
| `bash scripts/deploy.sh` | 通过：Electron 44.7.0（ABI 149）重编译 better-sqlite3、产物同步、实机加载自校验 `better-sqlite3 OK, version = 0.4.0` |

## 2. 单元/集成测试覆盖（Vitest，mock 服务 + 临时 SQLite）

| 验收项 | 结果 | 证据 |
|---|---|---|
| 旧数据库升级保留数据、重复启动无迁移错误 | 通过 | StorybookRepository v8→v9 迁移测试等 19 例 |
| URL 规范化与恶意 URL 拒绝 | 通过 | backendMeta / muse 配置测试 |
| 密钥投影：GET/list/update 无真实 key，空编辑保留旧 key | 通过 | Muse 后端脱敏投影测试 |
| 连接验证区分 401/403/404/断网、不消耗额度 | 通过 | 连接测试用例（mock `GET /v1/models`） |
| 图片 HTTP 202 轮询、幂等提交、断网重提沿用原 key | 通过 | MuseImageProvider mock 用例 |
| 视频响应丢失标 unknown、上游无幂等不自动重提 | 通过 | MuseVideoProvider mock 用例 |
| Host 崩溃恢复：已存 remoteTaskId 继续查询、已存 asset 不重复入库 | 通过 | 检查点恢复用例 |
| 批次部分成功只恢复未完成子项 | 通过 | 图片子任务恢复用例 |
| 暂停/取消语义与旧 attempt 隔离 | 通过 | 队列用例 |
| 下载攻击防护（重定向/路径穿越/HTML 冒充/超限） | 通过 | 媒体下载器用例 |
| 并发：全局与每后端限制 | 通过 | 队列用例 |
| 本地引擎分发 llm/comfyui/remotion 不受影响 | 通过 | generationHandlers 分发用例（含 remotion 误归类回归） |
| 童话书私有素材：未授权不外发、越权读取被拒、撤销授权使分镜失效 | 通过 | StorybookService / StorybookRepository 用例（新增 remote 授权链路 7 处断言） |
| 漫画/公众号后端筛选：muse2api 能力与 Key 缺失时的可用性判断 | 通过 | comicModels.test、GroupedModelPicker.test、backendMeta.test |
| 客户端状态机：角色锁定/分镜确认/授权缺一不可、价格估算、上传校验 | 通过 | storybookState.test 14 例 |
| 重试分类：401/403 不重试、429 尊重 Retry-After | 通过 | StorybookService 重试分类用例 |

## 3. 真机烟测（用户本机 Muse2API @ 313dc75，虚构素材）

| 场景 | 结果 |
|---|---|
| 文生图 | 约 30s 出图并入库素材库，UI 正常显示 |
| 同提示词重复生图 | 秒回（~25ms）返回相同结果——服务端同提示词缓存，属正常行为，UI 不误报失败 |
| 图生图（有序多参考图） | 正常出图，参考图顺序保留 |
| 文生视频 / 图生视频 | 服务端修复（上游仓库 313dc75）后约 50–60s 完成；修复前会卡至 600s 服务端兜底超时 |
| 成片时长与请求不符 | 复现：请求 5s 实际成片不同时长；UI 已改为显示真实时长并附「时长参数仅供参考」说明 |
| 生成超 3 分钟无结果 | UI 提示服务端兜底超时与取消建议（合成断言验证，等待长任务目检） |

## 4. 待用户实机目检（脱敏截图由用户提供）

- [ ] Muse 创作中心四模式一次完整走查（含视频真实时长展示与 3 分钟提示）
- [ ] 公众号工坊选 Muse 后端生成配图/封面
- [ ] 手绘漫画选 Muse 后端按页生成、单页失败重试
- [ ] 童话书 Muse 远程授权勾选 → 生成 → 撤销授权验证
- [ ] 素材库「Muse 视频」弹窗提交与结果回流
- [ ] 1280×774 / 窄屏 / 减少动画模式 UI 验收

## 5. 未验证 / 待办

- P2-4 可选本地服务检测/启停、P2-5 Muse2API 视频幂等服务端变更（独立提交，待上游确认）、P3 全部：本分支未实现，未在 UI 中宣称可用。
- `pnpm release` 本地打包产物未在本分支生成（按需执行）。
