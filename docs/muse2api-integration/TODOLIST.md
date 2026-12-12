# Muse2API 集成实施 TODO

> 分支：`feat/muse2api-integration`（基线 8e00569，v0.4.0）
> 依据：`docs/muse2api-integration/muse2api-integration.md`
> 打勾规则：任务真实实现且通过 typecheck/test/build 后才勾选。

## P0：核心服务

- [x] P0-1 获取最新 HEAD，确认 AGENTS.md 变更与 DSH 兼容版本
- [x] P0-2 BackendKind 扩展 `muse2api`（host/client 类型、backendMeta、CRUD schema）
- [x] P0-3 Muse 后端配置（baseUrl 规范化、API Key 存储与脱敏投影、能力开关、超时/并发）
- [x] P0-4 连接测试：`GET /v1/models` 区分 401/403/404/断网，不消耗生成额度
- [x] P0-5 MuseApiClient（listModels/submitImage/getImageTask/submitVideo/getVideoTask/downloadVideo、AbortSignal、错误归一化）
- [x] P0-6 专用媒体下载器（绑定配置 origin、拒绝重定向/路径穿越/HTML 冒充、大小上限）
- [x] P0-7 SQLite 远程任务检查点表 `muse_remote_jobs`（迁移 + MuseRemoteTaskRepository）
- [x] P0-8 图片 Provider：异步 `/images/tasks` + 幂等 key、多参考图保序、轮询/恢复、入库
- [x] P0-9 视频 Provider：`/videos` 异步、`/content` 下载、响应丢失标 `unknown` 不重提
- [x] P0-10 generationHandlers 显式引擎分发（llm/comfyui/remotion/muse2api），修复 remotion 误归类
- [x] P0-11 video/image enqueue 路由扩展 + 后端校验，未知 engine 返回 400
- [x] P0-12 现有 AI 生图/视频入口可选 Muse 后端并真实生成入库
- [x] P0-13 每后端并发限制（默认 1），轮询退避与 deadline
- [x] P0-14 测试：mock 服务覆盖异常（幂等复用、202 轮询、断网、401、下载攻击、重启恢复）
- [x] P0-15 密钥安全审计：UI 投影/日志/备份/导出无凭证

## P1：独立 Muse 创作中心

- [x] P1-1 侧栏「Muse 创作」入口、页面路由、首页快捷入口
- [x] P1-2 四种创作模式（文生图/图生图/文生视频/图生视频）+ 后端/模型选择
- [x] P1-3 参考素材上传/素材库选取/排序/删除组件（asset ID 引用）
- [x] P1-4 任务进度、历史、下载/复用提示词/重新生成
- [x] P1-5 可选纯文本对话（/chat/completions，无工具调用）
- [x] P1-6 错误、取消语义、能力不可用状态说明；窄屏单列布局
- [x] P1-7 `clientRequestId` 防连点、任务恢复挂载

## P2：业务模块复用与可选本地托管

- [x] P2-1 公众号工坊配图/封面接入 Muse 后端
- [x] P2-2 情侣漫画/童话书按页多图、私有素材授权、单页失败恢复
- [x] P2-3 素材库「发送到 Muse 图生视频」
- [ ] P2-4 可选本地服务检测/启停（不打包浏览器凭证）
- [ ] P2-5 可选 Muse2API 视频幂等服务端变更（独立提交/部署验证）

## P3：生产力增强

- [ ] P3-1 电商分镜、批量视频、FFmpeg/TTS 合成、ZIP 导出
- [ ] P3-2 DSH Go 与移动端真实验证
- [ ] P3-3 按用户反馈优化

## 交付物

- [x] 源码小步 commit
- [x] 更新实际 API 契约文档
- [x] README 配置教程 + CHANGELOG
- [ ] 测试报告 + DSH 实机截图（脱敏）→ 测试报告已写入 `TEST-REPORT.md`；实机截图待用户目检提供
- [ ] 本地打包产物（pnpm release）
