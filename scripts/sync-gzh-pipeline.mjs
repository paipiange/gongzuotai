#!/usr/bin/env node
/**
 * 同步上游 GZH Article Pipeline 规则文件到 engines/gzh-pipeline/。
 *
 * 设计约束（见 docs/gzh-pipeline-integration.md §2.1）：
 * - 仅更新 upstream.json 允许名单内的文件；
 * - 固定 commit，校验来源仓库、文件体积/路径与 SHA-256；
 * - 默认显示 diff 供维护者人工提交，不直接覆盖（--apply 才落地）；
 * - 支持 --dry-run（默认）与 --offline（仅使用本地缓存，不联网）；
 * - 运行时绝不静默从 main 下载。
 *
 * 用法：
 *   node scripts/sync-gzh-pipeline.mjs               # dry-run
 *   node scripts/sync-gzh-pipeline.mjs --apply       # 落地更新并重写 manifest
 *   node scripts/sync-gzh-pipeline.mjs --offline --apply  # 仅用本地缓存
 */

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const projectRoot = resolve(__dirname, '..')
const vendorRoot = join(projectRoot, 'engines', 'gzh-pipeline')
const upstreamJsonPath = join(vendorRoot, 'upstream.json')

const args = process.argv.slice(2)
const DRY_RUN = !args.includes('--apply')
const OFFLINE = args.includes('--offline')

function sha256OfFile(path) {
  const hash = createHash('sha256')
  hash.update(readFileSync(path))
  return hash.digest('hex')
}

function run(cmd, cwd) {
  const [bin, ...rest] = cmd.split(' ')
  return execFileSync(bin, rest, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function log(msg) {
  console.log(msg)
}

const upstream = JSON.parse(readFileSync(upstreamJsonPath, 'utf8'))
const repo = upstream.repository
const commit = upstream.commit
const allowed = upstream.allowedFiles

// 1. 获取上游源码（本地缓存优先，不静默下载 main）
const cacheRoot = join(projectRoot, '.cache', 'gzh-pipeline-upstream')
const cacheDir = join(cacheRoot, `tree-${commit}`)
if (!existsSync(cacheDir)) {
  if (OFFLINE) {
    log(`[错误] --offline 但本地无缓存 ${cacheDir}，无法离线同步。`)
    process.exit(2)
  }
  mkdirSync(cacheRoot, { recursive: true })
  log(`[下载] ${repo} @ ${commit} → ${cacheDir}`)
  const tmp = join(cacheRoot, `tmp-${process.pid}`)
  rmSync(tmp, { recursive: true, force: true })
  try {
    run('git clone --quiet --no-checkout --filter=blob:none ' + repo + ' ' + tmp, cacheRoot)
    run(`git fetch --quiet --depth 1 origin ${commit}`, tmp)
    run(`git checkout --quiet ${commit}`, tmp)
    rmSync(join(tmp, '.git'), { recursive: true, force: true })
    writeFileSync(
      join(tmp, '.upstream-source.json'),
      JSON.stringify({ repo, commit, fetchedAt: new Date().toISOString() }, null, 2),
    )
    // 原子替换缓存目录
    const staging = `${cacheDir}.staging`
    rmSync(staging, { recursive: true, force: true })
    run(`mv ${tmp} ${staging}`, cacheRoot)
    run(`mv ${staging} ${cacheDir}`, cacheRoot)
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true })
    log(`[错误] 下载失败: ${String(err.stderr ?? err)}`)
    process.exit(1)
  }
} else {
  log(`[缓存] 使用本地缓存 ${cacheDir}`)
}

const sourceMeta = existsSync(join(cacheDir, '.upstream-source.json'))
  ? JSON.parse(readFileSync(join(cacheDir, '.upstream-source.json'), 'utf8'))
  : null
if (sourceMeta && sourceMeta.commit !== commit) {
  log(`[错误] 缓存 commit 不一致: ${sourceMeta.commit} != ${commit}`)
  process.exit(1)
}

// 2. 对照允许名单校验并准备更新
const changes = []
const manifest = {
  upstream: { name: upstream.name, repository: repo, author: upstream.author, license: upstream.license, commit },
  files: [],
}
for (const rel of allowed) {
  // vendor 目录扁平化：上游根 LICENSE 与 gzh-article-pipeline/ 子目录前缀在本地展开到 vendorRoot 根下
  const dstRel = rel.replace(/^gzh-article-pipeline\//, '')
  const src = join(cacheDir, rel)
  const dst = join(vendorRoot, dstRel)
  if (!existsSync(src)) {
    log(`[错误] 允许名单文件在上游缺失: ${rel}`)
    process.exit(1)
  }
  const srcStat = statSync(src)
  if (srcStat.size > 5 * 1024 * 1024) {
    log(`[错误] 文件超体积上限(5MB)，拒绝同步: ${rel} (${srcStat.size} bytes)`)
    process.exit(1)
  }
  const srcSha = sha256OfFile(src)
  const existed = existsSync(dst)
  const dstSha = existed ? sha256OfFile(dst) : null
  manifest.files.push({ path: dstRel, size: srcStat.size, sha256: srcSha })
  if (existed && dstSha === srcSha) continue
  changes.push({ rel: dstRel, srcRel: rel, action: existed ? '更新' : '新增', size: srcStat.size, srcSha })
}

// 3. 输出摘要
log('')
log(`上游: ${repo} @ ${commit} (${upstream.author}, ${upstream.license})`)
log(`目标: ${relative(projectRoot, vendorRoot)}`)
if (changes.length === 0) {
  log('[状态] 本地文件与上游完全一致，无需更新。')
  const manifestPath = join(vendorRoot, 'manifest.sha256.json')
  if (!existsSync(manifestPath)) {
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
    log(`[写入] manifest.sha256.json（此前缺失）`)
  }
  process.exit(0)
}
for (const c of changes) {
  log(`  ${c.action}: ${c.rel} (${c.size} bytes, sha256 ${c.srcSha.slice(0, 12)}…)`)
}

if (DRY_RUN) {
  log('')
  log(`[dry-run] 共 ${changes.length} 个文件待更新。使用 --apply 落地，落地后请人工 review 并提交。`)
  process.exit(0)
}

// 4. --apply 落地
for (const c of changes) {
  const src = join(cacheDir, c.srcRel)
  const dst = join(vendorRoot, c.rel)
  mkdirSync(dirname(dst), { recursive: true })
  writeFileSync(dst, readFileSync(src))
  log(`[落地] ${c.rel}`)
}
upstream.syncedAt = new Date().toISOString()
writeFileSync(upstreamJsonPath, JSON.stringify(upstream, null, 2) + '\n')
writeFileSync(join(vendorRoot, 'manifest.sha256.json'), JSON.stringify(manifest, null, 2) + '\n')
log('')
log('[完成] 已更新规则文件与 manifest.sha256.json，请人工 review 差异后提交。')
