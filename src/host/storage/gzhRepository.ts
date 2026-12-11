import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type {
  ArticleBlock,
  GzhAccountInsightRecord,
  GzhArticleMetricItem,
  GzhArticleVersion,
  GzhCustomStyle,
  GzhCustomTheme,
  GzhFact,
  GzhInsightLesson,
  GzhInsightSource,
  GzhOutline,
  GzhPipelineStep,
  GzhProjectConfig,
  GzhProjectRecord,
  GzhProjectStatus,
  GzhQualityReport,
  GzhResolvedStyleOptions,
  GzhRewritePlatform,
  GzhRewriteRecord,
  GzhScheduleFrequency,
  GzhScheduleMissedPolicy,
  GzhScheduleRecord,
  GzhScheduleRunRecord,
  GzhScheduleRunStatus,
  GzhScheduleStatus,
  GzhSource,
  GzhStep,
  GzhStepStatus,
  GzhStickerCard,
  GzhStickerPack,
  GzhStyleId,
  GzhThemeId,
  GzhTitleCandidate,
  GzhWechatSyncRecord,
} from '../../shared/gzh/types'

export class VersionConflictError extends Error {
  constructor(message = '内容已被其他操作更新，请刷新后重试', readonly expectedRevision?: number, readonly actualRevision?: number) {
    super(message)
    this.name = 'VersionConflictError'
  }
}

interface ProjectRow {
  id: string
  title: string
  mode: string
  status: string
  current_revision: number
  config_json: string
  current_step: string | null
  current_detail: string
  error_code: string | null
  error_message: string | null
  cover_asset_id: string | null
  word_count: number | null
  archived_at: string | null
  deleted_at: string | null
  created_at: string
  updated_at: string
}

interface StepRow {
  id: string
  project_id: string
  step: string
  input_revision: number
  status: string
  task_id: string | null
  attempt: number
  output_json: string
  error_code: string | null
  error_message: string | null
  updated_at: string
}

interface SourceRow {
  id: string
  url: string
  title: string
  site_name: string
  status: string
  excerpt: string
  published_at: string | null
  license: string | null
  error: string | null
  retrieved_at: string | null
}

interface RevisionRow {
  revision: number
  title: string
  digest: string
  author: string
  markdown: string
  blocks_json: string
  theme_id: string
  rule_version: string
  humanized: number
  word_count: number
  style_id: string | null
  style_version: string | null
  rule_digest: string | null
  resolved_options_json: string | null
  client_request_id: string | null
  created_at: string
  updated_at: string
}

export interface CreateGzhProjectInput {
  title: string
  mode: 'simple' | 'professional'
  config: GzhProjectConfig
}

export type GzhProjectPatch = Partial<{
  title: string
  status: GzhProjectStatus
  currentStep: GzhStep | null
  currentDetail: string
  errorCode: string | null
  errorMessage: string | null
  coverAssetId: string | null
  wordCount: number | null
}>

/**
 * 公众号创作工坊持久层：项目、版本、流水线节点、素材来源、事实清单、质检报告与公众号同步记录。
 * 与手绘漫画 repository 同风格：软删除 + JSON 列 + 乐观锁（版本冲突由服务层基于 revision 校验）。
 */
export class GzhRepository {
  constructor(private readonly db: Database.Database) {}

  // ---------- 项目 ----------

  createProject(input: CreateGzhProjectInput): GzhProjectRecord {
    const now = new Date().toISOString()
    const id = randomUUID()
    this.db.prepare(`
      INSERT INTO gzh_projects (id, title, mode, status, current_revision, config_json, created_at, updated_at)
      VALUES (@id, @title, @mode, 'draft', 1, @configJson, @now, @now)
    `).run({ id, title: input.title, mode: input.mode, configJson: JSON.stringify(input.config), now })
    return this.getProject(id)!
  }

  getProject(id: string): GzhProjectRecord | null {
    const row = this.db.prepare('SELECT * FROM gzh_projects WHERE id = ? AND deleted_at IS NULL').get(id) as ProjectRow | undefined
    return row ? mapProject(row) : null
  }

  listProjects(query = '', status?: GzhProjectStatus | 'active', limit = 50, offset = 0): GzhProjectRecord[] {
    const q = query.trim()
    const rows = this.db.prepare(`
      SELECT * FROM gzh_projects
      WHERE deleted_at IS NULL
        AND (@status IS NULL OR (@status = 'active' AND archived_at IS NULL) OR status = @status)
        AND (@q = '' OR title LIKE @qPattern ESCAPE '\\')
      ORDER BY updated_at DESC, rowid DESC
      LIMIT @limit OFFSET @offset
    `).all({
      status: status ?? null,
      q,
      qPattern: q ? `%${escapeLike(q)}%` : '',
      limit: Math.min(Math.max(limit, 1), 100),
      offset: Math.max(offset, 0),
    }) as ProjectRow[]
    return rows.map(mapProject)
  }

  updateProject(id: string, patch: GzhProjectPatch): GzhProjectRecord | null {
    const current = this.getProject(id)
    if (!current) return null
    const next = {
      title: patch.title ?? current.title,
      status: patch.status ?? current.status,
      currentStep: patch.currentStep !== undefined ? patch.currentStep : current.currentStep,
      currentDetail: patch.currentDetail ?? current.currentDetail,
      errorCode: patch.errorCode !== undefined ? patch.errorCode : current.errorCode,
      errorMessage: patch.errorMessage !== undefined ? patch.errorMessage : current.errorMessage,
      coverAssetId: patch.coverAssetId !== undefined ? patch.coverAssetId : current.coverAssetId,
      wordCount: patch.wordCount !== undefined ? patch.wordCount : current.wordCount,
    }
    this.db.prepare(`
      UPDATE gzh_projects SET
        title = @title, status = @status, current_step = @currentStep, current_detail = @currentDetail,
        error_code = @errorCode, error_message = @errorMessage, cover_asset_id = @coverAssetId,
        word_count = @wordCount, updated_at = @now
      WHERE id = @id
    `).run({ id, ...next, currentStep: next.currentStep, now: new Date().toISOString() })
    return this.getProject(id)
  }

  /** 更新项目配置（例如切换写作风格新建版本时同步配置快照）。 */
  updateProjectConfig(id: string, config: GzhProjectConfig): GzhProjectRecord | null {
    const run = this.db.prepare('UPDATE gzh_projects SET config_json = @configJson, updated_at = @now WHERE id = @id AND deleted_at IS NULL')
      .run({ id, configJson: JSON.stringify(config), now: new Date().toISOString() })
    return run.changes === 1 ? this.getProject(id) : null
  }

  /** 复制已抓取的来源到目标项目（供 P1 同素材多风格对比复用）。 */
  cloneSourcesToProject(fromProjectId: string, toProjectId: string): number {
    const existing = this.listSources(fromProjectId)
    if (existing.length === 0) return 0
    const now = new Date().toISOString()
    const ins = this.db.prepare(`
      INSERT INTO gzh_sources (id, project_id, url, title, site_name, status, excerpt, published_at, license, error, retrieved_at, created_at, updated_at)
      VALUES (@id, @projectId, @url, @title, @siteName, @status, @excerpt, @publishedAt, @license, @error, @retrievedAt, @now, @now)
    `)
    this.db.transaction(() => {
      for (const s of existing) {
        ins.run({
          id: randomUUID(),
          projectId: toProjectId,
          url: s.url,
          title: s.title,
          siteName: s.siteName,
          status: s.status,
          excerpt: s.excerpt,
          publishedAt: s.publishedAt,
          license: s.license,
          error: s.error,
          retrievedAt: s.retrievedAt,
          now,
        })
      }
    })()
    return existing.length
  }

  /** 版本号自增并返回新版本（正文编辑或风格切换触发，旧节点结果随之失效）。 */
  bumpRevision(id: string): number {
    const row = this.db.prepare(`
      UPDATE gzh_projects SET current_revision = current_revision + 1, updated_at = @now
      WHERE id = @id RETURNING current_revision
    `).get({ id, now: new Date().toISOString() }) as { current_revision: number } | undefined
    return row?.current_revision ?? 0
  }

  archiveProject(id: string, archived: boolean): boolean {
    const run = this.db.prepare('UPDATE gzh_projects SET archived_at = @value, updated_at = @now WHERE id = @id')
      .run({ id, value: archived ? new Date().toISOString() : null, now: new Date().toISOString() })
    return run.changes === 1
  }

  deleteProject(id: string): boolean {
    const run = this.db.prepare('UPDATE gzh_projects SET deleted_at = @now, updated_at = @now WHERE id = @id AND deleted_at IS NULL')
      .run({ id, now: new Date().toISOString() })
    return run.changes === 1
  }

  // ---------- 素材来源 ----------

  addSourceUrls(projectId: string, urls: string[]): number {
    const now = new Date().toISOString()
    let added = 0
    for (const url of urls) {
      const exists = this.db.prepare('SELECT 1 FROM gzh_sources WHERE project_id = ? AND url = ?').get(projectId, url)
      if (exists) continue
      this.db.prepare(`
        INSERT INTO gzh_sources (id, project_id, url, status, created_at, updated_at)
        VALUES (@id, @projectId, @url, 'pending', @now, @now)
      `).run({ id: randomUUID(), projectId, url, now })
      added += 1
    }
    return added
  }

  listSources(projectId: string): GzhSource[] {
    const rows = this.db.prepare('SELECT * FROM gzh_sources WHERE project_id = ? ORDER BY rowid ASC').all(projectId) as SourceRow[]
    return rows.map((row) => ({
      id: row.id,
      url: row.url,
      title: row.title,
      siteName: row.site_name,
      status: row.status as GzhSource['status'],
      excerpt: row.excerpt,
      publishedAt: row.published_at,
      license: row.license,
      error: row.error,
      retrievedAt: row.retrieved_at,
    }))
  }

  updateSource(id: string, patch: Partial<GzhSource>): boolean {
    const fields: string[] = []
    const params: Record<string, unknown> = { id }
    for (const [key, column] of [
      ['title', 'title'], ['siteName', 'site_name'], ['status', 'status'],
      ['excerpt', 'excerpt'], ['publishedAt', 'published_at'], ['license', 'license'],
      ['error', 'error'], ['retrievedAt', 'retrieved_at'],
    ] as const) {
      if (patch[key] !== undefined) {
        fields.push(`${column} = @${key}`)
        params[key] = patch[key] ?? null
      }
    }
    if (fields.length === 0) return false
    fields.push('updated_at = @now')
    params.now = new Date().toISOString()
    return this.db.prepare(`UPDATE gzh_sources SET ${fields.join(', ')} WHERE id = @id`).run(params).changes === 1
  }

  // ---------- 事实清单 ----------

  replaceFacts(projectId: string, facts: GzhFact[]): void {
    const now = new Date().toISOString()
    const del = this.db.prepare('DELETE FROM gzh_facts WHERE project_id = ?')
    const ins = this.db.prepare(`
      INSERT INTO gzh_facts (id, project_id, claim, source_ids_json, status, created_at, updated_at)
      VALUES (@id, @projectId, @claim, @sourceIdsJson, @status, @now, @now)
    `)
    this.db.transaction(() => {
      del.run(projectId)
      const seen = new Set<string>()
      for (const [idx, fact] of facts.slice(0, 80).entries()) {
        const localId = (fact.id || `f${idx + 1}`).trim().slice(0, 32)
        const baseKey = `${projectId}:${localId}`
        const uniqueKey = seen.has(baseKey) ? `${baseKey}:${idx}` : baseKey
        seen.add(uniqueKey)
        ins.run({
          id: uniqueKey,
          projectId,
          claim: fact.claim.slice(0, 500),
          sourceIdsJson: JSON.stringify((fact.sourceIds ?? []).slice(0, 12)),
          status: fact.status ?? 'unverified',
          now,
        })
      }
    })()
  }

  listFacts(projectId: string): GzhFact[] {
    const rows = this.db.prepare('SELECT * FROM gzh_facts WHERE project_id = ? ORDER BY rowid ASC').all(projectId) as Array<{
      id: string
      claim: string
      source_ids_json: string
      status: string
    }>
    return rows.map((row) => ({
      id: row.id,
      claim: row.claim,
      sourceIds: parseArray(row.source_ids_json),
      status: row.status as GzhFact['status'],
    }))
  }

  // ---------- 文章版本 ----------

  upsertRevision(projectId: string, revision: number, data: {
    title: string
    digest: string
    author: string
    markdown: string
    blocks: ArticleBlock[]
    themeId: string
    ruleVersion: string
    humanized: boolean
    wordCount: number
    styleId?: GzhStyleId
    styleVersion?: string | null
    ruleDigest?: string | null
    resolvedOptions?: GzhResolvedStyleOptions | null
    clientRequestId?: string | null
  }): void {
    const now = new Date().toISOString()
    const existing = this.db.prepare('SELECT created_at, style_id, style_version, rule_digest, resolved_options_json, client_request_id FROM gzh_revisions WHERE project_id = ? AND revision = ?')
      .get(projectId, revision) as {
        created_at: string
        style_id: string | null
        style_version: string | null
        rule_digest: string | null
        resolved_options_json: string | null
        client_request_id: string | null
      } | undefined
    this.db.prepare(`
      INSERT INTO gzh_revisions
        (project_id, revision, title, digest, author, markdown, blocks_json, theme_id, rule_version, humanized, word_count, style_id, style_version, rule_digest, resolved_options_json, client_request_id, created_at, updated_at)
      VALUES
        (@projectId, @revision, @title, @digest, @author, @markdown, @blocksJson, @themeId, @ruleVersion, @humanized, @wordCount, @styleId, @styleVersion, @ruleDigest, @resolvedOptionsJson, @clientRequestId, @createdAt, @now)
      ON CONFLICT(project_id, revision) DO UPDATE SET
        title = @title, digest = @digest, author = @author, markdown = @markdown, blocks_json = @blocksJson,
        theme_id = @themeId, rule_version = @ruleVersion, humanized = @humanized, word_count = @wordCount,
        style_id = @styleId, style_version = @styleVersion, rule_digest = @ruleDigest,
        resolved_options_json = @resolvedOptionsJson, client_request_id = @clientRequestId, updated_at = @now
    `).run({
      projectId,
      revision,
      title: data.title,
      digest: data.digest,
      author: data.author,
      markdown: data.markdown,
      blocksJson: JSON.stringify(data.blocks),
      themeId: data.themeId,
      ruleVersion: data.ruleVersion,
      humanized: data.humanized ? 1 : 0,
      wordCount: data.wordCount,
      styleId: data.styleId !== undefined ? data.styleId : (existing?.style_id ?? null),
      styleVersion: data.styleVersion !== undefined ? data.styleVersion : (existing?.style_version ?? null),
      ruleDigest: data.ruleDigest !== undefined ? data.ruleDigest : (existing?.rule_digest ?? null),
      resolvedOptionsJson: data.resolvedOptions !== undefined
        ? (data.resolvedOptions ? JSON.stringify(data.resolvedOptions) : null)
        : (existing?.resolved_options_json ?? null),
      clientRequestId: data.clientRequestId !== undefined ? data.clientRequestId : (existing?.client_request_id ?? null),
      createdAt: existing?.created_at ?? now,
      now,
    })
  }

  getRevision(projectId: string, revision: number): GzhArticleVersion | null {
    const row = this.db.prepare('SELECT * FROM gzh_revisions WHERE project_id = ? AND revision = ?').get(projectId, revision) as RevisionRow | undefined
    return row ? mapRevisionRow(row) : null
  }

  listRevisions(projectId: string): GzhArticleVersion[] {
    const rows = this.db.prepare('SELECT * FROM gzh_revisions WHERE project_id = ? ORDER BY revision DESC').all(projectId) as RevisionRow[]
    return rows.map(mapRevisionRow)
  }

  findRevisionByClientRequestId(projectId: string, clientRequestId: string): GzhArticleVersion | null {
    const row = this.db.prepare('SELECT * FROM gzh_revisions WHERE project_id = ? AND client_request_id = ? ORDER BY revision DESC LIMIT 1')
      .get(projectId, clientRequestId) as RevisionRow | undefined
    return row ? mapRevisionRow(row) : null
  }

  // ---------- 流水线节点 ----------

  getStep(projectId: string, step: GzhStep, inputRevision: number): GzhPipelineStep | null {
    const row = this.db.prepare('SELECT * FROM gzh_pipeline_steps WHERE project_id = ? AND step = ? AND input_revision = ?')
      .get(projectId, step, inputRevision) as StepRow | undefined
    return row ? mapStep(row) : null
  }

  listSteps(projectId: string): GzhPipelineStep[] {
    const rows = this.db.prepare('SELECT * FROM gzh_pipeline_steps WHERE project_id = ? ORDER BY input_revision ASC, rowid ASC').all(projectId) as StepRow[]
    return rows.map(mapStep)
  }

  /** 新建或复用节点行；返回当前状态。 */
  ensureStep(projectId: string, step: GzhStep, inputRevision: number, status: GzhStepStatus): GzhPipelineStep {
    const now = new Date().toISOString()
    this.db.prepare(`
      INSERT INTO gzh_pipeline_steps (id, project_id, step, input_revision, status, updated_at)
      VALUES (@id, @projectId, @step, @inputRevision, @status, @now)
      ON CONFLICT(project_id, step, input_revision) DO NOTHING
    `).run({ id: randomUUID(), projectId, step, inputRevision, status, now })
    return this.getStep(projectId, step, inputRevision)!
  }

  updateStep(projectId: string, step: GzhStep, inputRevision: number, patch: {
    status?: GzhStepStatus
    taskId?: string | null
    attempt?: number
    output?: Record<string, unknown>
    errorCode?: string | null
    errorMessage?: string | null
  }): GzhPipelineStep | null {
    const current = this.getStep(projectId, step, inputRevision)
    if (!current) return null
    this.db.prepare(`
      UPDATE gzh_pipeline_steps SET
        status = @status, task_id = @taskId, attempt = @attempt, output_json = @outputJson,
        error_code = @errorCode, error_message = @errorMessage, updated_at = @now
      WHERE id = @id
    `).run({
      id: current.id,
      status: patch.status ?? current.status,
      taskId: patch.taskId !== undefined ? patch.taskId : current.taskId,
      attempt: patch.attempt ?? current.attempt,
      outputJson: JSON.stringify(patch.output ?? current.output),
      errorCode: patch.errorCode !== undefined ? patch.errorCode : current.errorCode,
      errorMessage: patch.errorMessage !== undefined ? patch.errorMessage : current.errorMessage,
      now: new Date().toISOString(),
    })
    return this.getStep(projectId, step, inputRevision)
  }

  /** 版本升级后把旧版本未完成节点标为 stale（已完成结果保留在旧版本行）。 */
  stalePendingSteps(projectId: string, beforeRevision: number): void {
    this.db.prepare(`
      UPDATE gzh_pipeline_steps SET status = 'stale', updated_at = @now
      WHERE project_id = @projectId AND input_revision < @beforeRevision
        AND status IN ('queued','running','failed','cancelled')
    `).run({ projectId, beforeRevision, now: new Date().toISOString() })
  }

  // ---------- 质检报告 ----------

  saveQualityReport(projectId: string, revision: number, report: GzhQualityReport): void {
    this.db.prepare(`
      INSERT INTO gzh_quality_reports (project_id, revision, rule_version, passed, hard_fails, warnings, report_json, checked_at)
      VALUES (@projectId, @revision, @ruleVersion, @passed, @hardFails, @warnings, @reportJson, @checkedAt)
      ON CONFLICT(project_id, revision) DO UPDATE SET
        rule_version = @ruleVersion, passed = @passed, hard_fails = @hardFails,
        warnings = @warnings, report_json = @reportJson, checked_at = @checkedAt
    `).run({
      projectId,
      revision,
      ruleVersion: report.ruleVersion,
      passed: report.passed ? 1 : 0,
      hardFails: report.hardFails,
      warnings: report.warnings,
      reportJson: JSON.stringify(report),
      checkedAt: report.checkedAt,
    })
  }

  getQualityReport(projectId: string, revision: number): GzhQualityReport | null {
    const row = this.db.prepare('SELECT report_json FROM gzh_quality_reports WHERE project_id = ? AND revision = ?')
      .get(projectId, revision) as { report_json: string } | undefined
    if (!row) return null
    try {
      const parsed = JSON.parse(row.report_json) as GzhQualityReport
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      return null
    }
  }

  // ---------- 自定义风格（gzh_profiles） ----------

  /** 列出全部自定义风格（is_builtin = 0），按更新时间倒序。 */
  listCustomStyles(): GzhCustomStyle[] {
    const rows = this.db.prepare(`
      SELECT id, config_json FROM gzh_profiles
      WHERE is_builtin = 0
      ORDER BY updated_at DESC, rowid DESC
    `).all() as Array<{ id: string; config_json: string }>
    return rows.flatMap((row) => {
      const parsed = parseObject(row.config_json)
      if (typeof parsed.style !== 'object' || parsed.style === null) return []
      return [parsed.style as unknown as GzhCustomStyle]
    })
  }

  getCustomStyle(id: string): GzhCustomStyle | null {
    const row = this.db.prepare(`SELECT config_json FROM gzh_profiles WHERE id = ? AND is_builtin = 0`).get(id) as { config_json: string } | undefined
    if (!row) return null
    const style = parseObject(row.config_json).style
    return style && typeof style === 'object' ? style as unknown as GzhCustomStyle : null
  }

  upsertCustomStyle(style: GzhCustomStyle): void {
    const now = new Date().toISOString()
    this.db.prepare(`
      INSERT INTO gzh_profiles (id, name, config_json, is_builtin, updated_at)
      VALUES (@id, @name, @configJson, 0, @now)
      ON CONFLICT(id) DO UPDATE SET name = @name, config_json = @configJson, updated_at = @now
    `).run({ id: style.id, name: style.name, configJson: JSON.stringify({ style }), now })
  }

  deleteCustomStyle(id: string): boolean {
    const run = this.db.prepare(`DELETE FROM gzh_profiles WHERE id = ? AND is_builtin = 0`).run(id)
    return run.changes === 1
  }

  // ---------- 自定义排版主题（gzh_themes，is_builtin = 0） ----------

  /** 列出全部自定义主题，按更新时间倒序。 */
  listCustomThemes(): GzhCustomTheme[] {
    const rows = this.db.prepare(`
      SELECT id, name, tokens_json, updated_at FROM gzh_themes
      WHERE is_builtin = 0
      ORDER BY updated_at DESC, rowid DESC
    `).all() as Array<{ id: string; name: string; tokens_json: string; updated_at: string }>
    const out: GzhCustomTheme[] = []
    for (const row of rows) {
      const tokens = parseObject(row.tokens_json)
      if (typeof tokens !== 'object' || tokens === null) continue
      out.push({ id: row.id as GzhCustomTheme['id'], name: row.name, tokens: tokens as GzhCustomTheme['tokens'], createdAt: row.updated_at, updatedAt: row.updated_at })
    }
    return out
  }

  getCustomTheme(id: string): GzhCustomTheme | null {
    const row = this.db.prepare(`SELECT name, tokens_json, updated_at FROM gzh_themes WHERE id = ? AND is_builtin = 0`).get(id) as
      | { name: string; tokens_json: string; updated_at: string }
      | undefined
    if (!row) return null
    const tokens = parseObject(row.tokens_json)
    if (typeof tokens !== 'object' || tokens === null) return null
    return { id: id as GzhCustomTheme['id'], name: row.name, tokens: tokens as GzhCustomTheme['tokens'], createdAt: row.updated_at, updatedAt: row.updated_at }
  }

  upsertCustomTheme(theme: GzhCustomTheme): void {
    const now = new Date().toISOString()
    this.db.prepare(`
      INSERT INTO gzh_themes (id, name, tokens_json, is_builtin, updated_at)
      VALUES (@id, @name, @tokensJson, 0, @now)
      ON CONFLICT(id) DO UPDATE SET name = @name, tokens_json = @tokensJson, updated_at = @now
    `).run({ id: theme.id, name: theme.name, tokensJson: JSON.stringify(theme.tokens), now })
  }

  deleteCustomTheme(id: string): boolean {
    const run = this.db.prepare(`DELETE FROM gzh_themes WHERE id = ? AND is_builtin = 0`).run(id)
    return run.changes === 1
  }

  // ---------- 公众号同步记录 ----------

  recordWechatSync(projectId: string, revision: number, mediaId: string, title: string): GzhWechatSyncRecord {
    const now = new Date().toISOString()
    this.db.prepare(`
      INSERT INTO gzh_wechat_syncs (id, project_id, revision, media_id, title, created_at)
      VALUES (@id, @projectId, @revision, @mediaId, @title, @now)
      ON CONFLICT(project_id, revision) DO UPDATE SET media_id = @mediaId, title = @title, created_at = @now
    `).run({ id: randomUUID(), projectId, revision, mediaId, title, now })
    return this.listWechatSyncs(projectId).find((row) => row.revision === revision)!
  }

  listWechatSyncs(projectId: string): GzhWechatSyncRecord[] {
    const rows = this.db.prepare('SELECT * FROM gzh_wechat_syncs WHERE project_id = ? ORDER BY revision DESC').all(projectId) as Array<{
      id: string
      project_id: string
      revision: number
      media_id: string
      title: string
      created_at: string
    }>
    return rows.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      revision: row.revision,
      mediaId: row.media_id,
      title: row.title,
      createdAt: row.created_at,
    }))
  }

  // ---------- P1.4 小绿书独立版本（gzh_sticker_packs） ----------

  listStickerPacks(projectId: string): GzhStickerPack[] {
    const rows = this.db.prepare(`
      SELECT * FROM gzh_sticker_packs
      WHERE project_id = ?
      ORDER BY updated_at DESC, rowid DESC
    `).all(projectId) as StickerPackRow[]
    return rows.map(mapStickerPack)
  }

  getStickerPack(id: string): GzhStickerPack | null {
    const row = this.db.prepare('SELECT * FROM gzh_sticker_packs WHERE id = ?').get(id) as StickerPackRow | undefined
    return row ? mapStickerPack(row) : null
  }

  upsertStickerPack(pack: GzhStickerPack): GzhStickerPack {
    this.db.prepare(`
      INSERT INTO gzh_sticker_packs (
        id, project_id, source_revision, revision, title, aspect_ratio, theme_id, cards_json, wechat_media_id, created_at, updated_at
      ) VALUES (
        @id, @projectId, @sourceRevision, @revision, @title, @aspectRatio, @themeId, @cardsJson, @wechatMediaId, @createdAt, @updatedAt
      )
      ON CONFLICT(id) DO UPDATE SET
        revision = @revision,
        title = @title,
        theme_id = @themeId,
        cards_json = @cardsJson,
        wechat_media_id = @wechatMediaId,
        updated_at = @updatedAt
    `).run({
      id: pack.id,
      projectId: pack.projectId,
      sourceRevision: pack.sourceRevision,
      revision: pack.revision,
      title: pack.title,
      aspectRatio: pack.aspectRatio,
      themeId: pack.themeId,
      cardsJson: JSON.stringify(pack.cards),
      wechatMediaId: pack.wechatMediaId,
      createdAt: pack.createdAt,
      updatedAt: pack.updatedAt,
    })
    return this.getStickerPack(pack.id)!
  }

  deleteStickerPack(id: string): boolean {
    return this.db.prepare('DELETE FROM gzh_sticker_packs WHERE id = ?').run(id).changes === 1
  }

  // ---------- P2 多平台改写（gzh_rewrites） ----------

  listRewrites(projectId: string): GzhRewriteRecord[] {
    const rows = this.db.prepare(`
      SELECT * FROM gzh_rewrites
      WHERE project_id = ?
      ORDER BY created_at DESC, rowid DESC
    `).all(projectId) as RewriteRow[]
    return rows.map(mapRewrite)
  }

  insertRewrite(record: GzhRewriteRecord): GzhRewriteRecord {
    this.db.prepare(`
      INSERT INTO gzh_rewrites (
        id, project_id, source_revision, platform, creation_id, title, content,
        structured_json, sources_count, facts_count, similarity_score, similarity_note,
        created_at, updated_at
      ) VALUES (
        @id, @projectId, @sourceRevision, @platform, @creationId, @title, @content,
        @structuredJson, @sourcesCount, @factsCount, @similarityScore, @similarityNote,
        @createdAt, @updatedAt
      )
    `).run({
      ...record,
      structuredJson: JSON.stringify(record.structured ?? {}),
    })
    const row = this.db.prepare('SELECT * FROM gzh_rewrites WHERE id = ?').get(record.id) as RewriteRow
    return mapRewrite(row)
  }

  deleteRewrite(id: string): boolean {
    return this.db.prepare('DELETE FROM gzh_rewrites WHERE id = ?').run(id).changes === 1
  }

  // ---------- P2 账号数据复盘与经验库 ----------

  listAccountInsights(accountId?: string): GzhAccountInsightRecord[] {
    const rows = (accountId
      ? this.db.prepare('SELECT * FROM gzh_account_insights WHERE account_id = ? ORDER BY fetched_at DESC, rowid DESC LIMIT 50').all(accountId)
      : this.db.prepare('SELECT * FROM gzh_account_insights ORDER BY fetched_at DESC, rowid DESC LIMIT 50').all()) as InsightRow[]
    return rows.map(mapInsight)
  }

  insertAccountInsight(record: GzhAccountInsightRecord): GzhAccountInsightRecord {
    this.db.prepare(`
      INSERT INTO gzh_account_insights (
        id, account_id, account_name, period_start, period_end, source, fetched_at,
        metrics_json, missing_fields_json, baseline_json, insights_json, created_at, updated_at
      ) VALUES (
        @id, @accountId, @accountName, @periodStart, @periodEnd, @source, @fetchedAt,
        @metricsJson, @missingFieldsJson, @baselineJson, @insightsJson, @createdAt, @updatedAt
      )
    `).run({
      id: record.id,
      accountId: record.accountId,
      accountName: record.accountName,
      periodStart: record.periodStart,
      periodEnd: record.periodEnd,
      source: record.source,
      fetchedAt: record.fetchedAt,
      metricsJson: JSON.stringify(record.articles),
      missingFieldsJson: JSON.stringify(record.missingFields),
      baselineJson: JSON.stringify({ baselineReads: record.baselineReads, baselineMethod: record.baselineMethod }),
      insightsJson: JSON.stringify(record.notes),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    })
    const row = this.db.prepare('SELECT * FROM gzh_account_insights WHERE id = ?').get(record.id) as InsightRow
    return mapInsight(row)
  }

  deleteAccountInsight(id: string): boolean {
    return this.db.prepare('DELETE FROM gzh_account_insights WHERE id = ?').run(id).changes === 1
  }

  listInsightLessons(accountId?: string): GzhInsightLesson[] {
    const rows = (accountId
      ? this.db.prepare('SELECT * FROM gzh_insight_lessons WHERE account_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 100').all(accountId)
      : this.db.prepare('SELECT * FROM gzh_insight_lessons ORDER BY updated_at DESC, rowid DESC LIMIT 100').all()) as LessonRow[]
    return rows.map(mapLesson)
  }

  insertInsightLesson(lesson: GzhInsightLesson): GzhInsightLesson {
    this.db.prepare(`
      INSERT INTO gzh_insight_lessons (id, account_id, title, suggestion, basis, status, created_at, updated_at)
      VALUES (@id, @accountId, @title, @suggestion, @basis, @status, @createdAt, @updatedAt)
    `).run(lesson)
    const row = this.db.prepare('SELECT * FROM gzh_insight_lessons WHERE id = ?').get(lesson.id) as LessonRow
    return mapLesson(row)
  }

  updateInsightLessonStatus(id: string, status: 'active' | 'dismissed'): boolean {
    return this.db.prepare('UPDATE gzh_insight_lessons SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, new Date().toISOString(), id).changes === 1
  }

  // ---------- P3 本地定时创作计划与执行记录（gzh_schedules / gzh_schedule_runs） ----------

  listSchedules(): GzhScheduleRecord[] {
    const rows = this.db.prepare('SELECT * FROM gzh_schedules ORDER BY updated_at DESC, rowid DESC').all() as ScheduleRow[]
    return rows.map(mapSchedule)
  }

  getSchedule(id: string): GzhScheduleRecord | null {
    const row = this.db.prepare('SELECT * FROM gzh_schedules WHERE id = ?').get(id) as ScheduleRow | undefined
    return row ? mapSchedule(row) : null
  }

  upsertSchedule(schedule: GzhScheduleRecord): GzhScheduleRecord {
    this.db.prepare(`
      INSERT INTO gzh_schedules (
        id, name, account_id, timezone, frequency, run_time, weekday, topic_scope,
        style_id, theme_id, generate_images, image_count, daily_limit, budget_note,
        missed_policy, allow_wechat_draft_sync, text_backend_id, image_backend_id,
        status, next_run_at, last_run_at, created_at, updated_at
      ) VALUES (
        @id, @name, @accountId, @timezone, @frequency, @runTime, @weekday, @topicScope,
        @styleId, @themeId, @generateImages, @imageCount, @dailyLimit, @budgetNote,
        @missedPolicy, @allowWechatDraftSync, @textBackendId, @imageBackendId,
        @status, @nextRunAt, @lastRunAt, @createdAt, @updatedAt
      )
      ON CONFLICT(id) DO UPDATE SET
        name = @name,
        account_id = @accountId,
        timezone = @timezone,
        frequency = @frequency,
        run_time = @runTime,
        weekday = @weekday,
        topic_scope = @topicScope,
        style_id = @styleId,
        theme_id = @themeId,
        generate_images = @generateImages,
        image_count = @imageCount,
        daily_limit = @dailyLimit,
        budget_note = @budgetNote,
        missed_policy = @missedPolicy,
        allow_wechat_draft_sync = @allowWechatDraftSync,
        text_backend_id = @textBackendId,
        image_backend_id = @imageBackendId,
        status = @status,
        next_run_at = @nextRunAt,
        last_run_at = @lastRunAt,
        updated_at = @updatedAt
    `).run({
      ...schedule,
      themeId: schedule.themeId ?? null,
      generateImages: schedule.generateImages ? 1 : 0,
      allowWechatDraftSync: schedule.allowWechatDraftSync ? 1 : 0,
      textBackendId: schedule.textBackendId ?? null,
      imageBackendId: schedule.imageBackendId ?? null,
    })
    return this.getSchedule(schedule.id)!
  }

  deleteSchedule(id: string): boolean {
    return this.db.prepare('DELETE FROM gzh_schedules WHERE id = ?').run(id).changes === 1
  }

  listScheduleRuns(scheduleId?: string, limit = 50): GzhScheduleRunRecord[] {
    const capped = Math.min(Math.max(limit, 1), 200)
    const rows = (scheduleId
      ? this.db.prepare('SELECT * FROM gzh_schedule_runs WHERE schedule_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(scheduleId, capped)
      : this.db.prepare('SELECT * FROM gzh_schedule_runs ORDER BY created_at DESC, rowid DESC LIMIT ?').all(capped)) as ScheduleRunRow[]
    return rows.map(mapScheduleRun)
  }

  getScheduleRun(id: string): GzhScheduleRunRecord | null {
    const row = this.db.prepare('SELECT * FROM gzh_schedule_runs WHERE id = ?').get(id) as ScheduleRunRow | undefined
    return row ? mapScheduleRun(row) : null
  }

  /** 按 scheduleId + runAt 唯一去重写入执行槽位；已存在则返回 null。 */
  insertScheduleRunIfAbsent(run: GzhScheduleRunRecord): GzhScheduleRunRecord | null {
    const res = this.db.prepare(`
      INSERT OR IGNORE INTO gzh_schedule_runs (
        id, schedule_id, run_at, run_date, status, project_id, error_message, created_at, updated_at
      ) VALUES (
        @id, @scheduleId, @runAt, @runDate, @status, @projectId, @errorMessage, @createdAt, @updatedAt
      )
    `).run(run)
    if (res.changes === 0) return null
    return this.getScheduleRun(run.id)
  }

  updateScheduleRun(id: string, patch: { status?: GzhScheduleRunStatus; projectId?: string | null; errorMessage?: string | null }): GzhScheduleRunRecord | null {
    const current = this.getScheduleRun(id)
    if (!current) return null
    this.db.prepare(`
      UPDATE gzh_schedule_runs SET status = @status, project_id = @projectId, error_message = @errorMessage, updated_at = @now
      WHERE id = @id
    `).run({
      id,
      status: patch.status ?? current.status,
      projectId: patch.projectId !== undefined ? patch.projectId : current.projectId,
      errorMessage: patch.errorMessage !== undefined ? patch.errorMessage : current.errorMessage,
      now: new Date().toISOString(),
    })
    return this.getScheduleRun(id)
  }

  /** 统计某计划在计划时区某日（YYYY-MM-DD）已消耗的真实运行次数（跳过/取消不计入上限）。 */
  countScheduleRunsForDate(scheduleId: string, runDate: string): number {
    const row = this.db.prepare(`
      SELECT COUNT(*) AS c FROM gzh_schedule_runs
      WHERE schedule_id = ? AND run_date = ? AND status NOT IN ('skipped', 'cancelled')
    `).get(scheduleId, runDate) as { c: number }
    return row.c
  }
}

interface ScheduleRow {
  id: string
  name: string
  account_id: string
  timezone: string
  frequency: string
  run_time: string
  weekday: number
  topic_scope: string
  style_id: string
  theme_id: string | null
  generate_images: number
  image_count: number
  daily_limit: number
  budget_note: string
  missed_policy: string
  allow_wechat_draft_sync: number
  text_backend_id: string | null
  image_backend_id: string | null
  status: string
  next_run_at: string | null
  last_run_at: string | null
  created_at: string
  updated_at: string
}

function mapSchedule(row: ScheduleRow): GzhScheduleRecord {
  return {
    id: row.id,
    name: row.name,
    accountId: row.account_id,
    timezone: row.timezone,
    frequency: row.frequency as GzhScheduleFrequency,
    runTime: row.run_time,
    weekday: row.weekday,
    topicScope: row.topic_scope,
    styleId: row.style_id as GzhStyleId,
    themeId: row.theme_id ? row.theme_id as GzhThemeId : undefined,
    generateImages: row.generate_images === 1,
    imageCount: row.image_count,
    dailyLimit: row.daily_limit,
    budgetNote: row.budget_note,
    missedPolicy: row.missed_policy as GzhScheduleMissedPolicy,
    allowWechatDraftSync: row.allow_wechat_draft_sync === 1,
    textBackendId: row.text_backend_id ?? undefined,
    imageBackendId: row.image_backend_id ?? undefined,
    status: row.status as GzhScheduleStatus,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

interface ScheduleRunRow {
  id: string
  schedule_id: string
  run_at: string
  run_date: string
  status: string
  project_id: string | null
  error_message: string | null
  created_at: string
  updated_at: string
}

function mapScheduleRun(row: ScheduleRunRow): GzhScheduleRunRecord {
  return {
    id: row.id,
    scheduleId: row.schedule_id,
    runAt: row.run_at,
    runDate: row.run_date,
    status: row.status as GzhScheduleRunStatus,
    projectId: row.project_id,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

interface RewriteRow {
  id: string
  project_id: string
  source_revision: number
  platform: string
  creation_id: string | null
  title: string
  content: string
  structured_json: string
  sources_count: number
  facts_count: number
  similarity_score: number
  similarity_note: string
  created_at: string
  updated_at: string
}

function mapRewrite(row: RewriteRow): GzhRewriteRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    sourceRevision: row.source_revision,
    platform: row.platform as GzhRewritePlatform,
    creationId: row.creation_id,
    title: row.title,
    content: row.content,
    structured: parseObject(row.structured_json),
    sourcesCount: row.sources_count,
    factsCount: row.facts_count,
    similarityScore: row.similarity_score,
    similarityNote: row.similarity_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

interface InsightRow {
  id: string
  account_id: string
  account_name: string
  period_start: string
  period_end: string
  source: string
  fetched_at: string
  metrics_json: string
  missing_fields_json: string
  baseline_json: string
  insights_json: string
  created_at: string
  updated_at: string
}

function mapInsight(row: InsightRow): GzhAccountInsightRecord {
  const baseline = parseObject(row.baseline_json)
  let articles: GzhArticleMetricItem[] = []
  try {
    const parsed = JSON.parse(row.metrics_json) as unknown
    if (Array.isArray(parsed)) articles = parsed as GzhArticleMetricItem[]
  } catch {
    articles = []
  }
  return {
    id: row.id,
    accountId: row.account_id,
    accountName: row.account_name,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    source: row.source as GzhInsightSource,
    fetchedAt: row.fetched_at,
    articles,
    missingFields: parseArray(row.missing_fields_json),
    baselineReads: typeof baseline.baselineReads === 'number' ? baseline.baselineReads : null,
    baselineMethod: typeof baseline.baselineMethod === 'string' ? baseline.baselineMethod : '',
    notes: parseArray(row.insights_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

interface LessonRow {
  id: string
  account_id: string
  title: string
  suggestion: string
  basis: string
  status: string
  created_at: string
  updated_at: string
}

function mapLesson(row: LessonRow): GzhInsightLesson {
  return {
    id: row.id,
    accountId: row.account_id,
    title: row.title,
    suggestion: row.suggestion,
    basis: row.basis,
    status: row.status === 'dismissed' ? 'dismissed' : 'active',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

interface StickerPackRow {
  id: string
  project_id: string
  source_revision: number
  revision: number
  title: string
  aspect_ratio: string
  theme_id: string
  cards_json: string
  wechat_media_id: string | null
  created_at: string
  updated_at: string
}

function mapStickerPack(row: StickerPackRow): GzhStickerPack {
  let cards: GzhStickerCard[] = []
  try {
    const parsed = JSON.parse(row.cards_json) as unknown
    if (Array.isArray(parsed)) cards = parsed as GzhStickerCard[]
  } catch {
    cards = []
  }
  return {
    id: row.id,
    projectId: row.project_id,
    sourceRevision: row.source_revision,
    revision: row.revision,
    title: row.title,
    aspectRatio: '3:4',
    themeId: row.theme_id as GzhThemeId,
    cards,
    wechatMediaId: row.wechat_media_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapProject(row: ProjectRow): GzhProjectRecord {
  return {
    id: row.id,
    title: row.title,
    mode: row.mode as GzhProjectRecord['mode'],
    status: row.status as GzhProjectStatus,
    currentRevision: row.current_revision,
    config: parseObject(row.config_json) as GzhProjectConfig,
    currentStep: row.current_step as GzhProjectRecord['currentStep'],
    currentDetail: row.current_detail,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    coverAssetId: row.cover_asset_id,
    wordCount: row.word_count,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapStep(row: StepRow): GzhPipelineStep {
  return {
    id: row.id,
    projectId: row.project_id,
    step: row.step as GzhStep,
    inputRevision: row.input_revision,
    status: row.status as GzhStepStatus,
    taskId: row.task_id,
    attempt: row.attempt,
    output: parseObject(row.output_json),
    errorCode: row.error_code,
    errorMessage: row.error_message,
    updatedAt: row.updated_at,
  }
}

function mapRevisionRow(row: RevisionRow): GzhArticleVersion {
  let resolvedOptions: GzhResolvedStyleOptions | null = null
  if (row.resolved_options_json) {
    try {
      const parsed = JSON.parse(row.resolved_options_json) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        resolvedOptions = parsed as GzhResolvedStyleOptions
      }
    } catch {
      resolvedOptions = null
    }
  }
  return {
    revision: row.revision,
    title: row.title,
    digest: row.digest,
    author: row.author,
    markdown: row.markdown,
    blocks: parseBlocks(row.blocks_json),
    themeId: row.theme_id as GzhArticleVersion['themeId'],
    ruleVersion: row.rule_version,
    humanized: row.humanized === 1,
    wordCount: row.word_count,
    ...(row.style_id ? { styleId: row.style_id as GzhStyleId } : {}),
    styleVersion: row.style_version ?? null,
    ruleDigest: row.rule_digest ?? null,
    resolvedOptions,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function parseObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function parseArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function parseBlocks(value: string): ArticleBlock[] {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is ArticleBlock => Boolean(item && typeof item === 'object')) : []
  } catch {
    return []
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`)
}

/** 供服务层把大纲/选题等节点输出从 step.output 反序列化。 */
export function stepOutputOf<T>(step: GzhPipelineStep | null, key: string): T | null {
  if (!step || step.status !== 'succeeded' && step.status !== 'skipped') return null
  const value = step.output?.[key]
  return (value ?? null) as T | null
}

export function outlineFromOutput(step: GzhPipelineStep | null): GzhOutline | null {
  return stepOutputOf<GzhOutline>(step, 'outline')
}

export function titlesFromOutput(step: GzhPipelineStep | null): GzhTitleCandidate[] {
  const value = stepOutputOf<GzhTitleCandidate[]>(step, 'titles')
  return Array.isArray(value) ? value : []
}
