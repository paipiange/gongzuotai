#!/usr/bin/env node
/**
 * 写作风格上游规则核验与维护脚本（khazix-skills / khazix-writer）。
 *
 * 设计约束：
 * - 默认 --dry-run，只校验本地固化文件与上游固定 commit 的一致性，绝不自动覆盖。
 * - --offline：纯离线校验 engines/writing-styles/khazix 下 LICENSE、NOTICE、upstream.json、curated-rules.json 的完整性。
 * - --check-update：查询 GitHub API 检查上游仓库最新 commit 是否与 pinnedCommit 不同（只提示，不改文件）。
 * - --apply：按 upstream.json 中 pinnedCommit 与白名单拉取 LICENSE 并刷新 SHA-256 校验（绝不复制 style_examples.md 等样文）。
 *
 * 运行示例：
 *   node scripts/sync-writing-style.mjs --offline
 *   node scripts/sync-writing-style.mjs --dry-run
 *   node scripts/sync-writing-style.mjs --check-update
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const STYLE_DIR = resolve(ROOT, 'engines/writing-styles/khazix')
const UPSTREAM_FILE = resolve(STYLE_DIR, 'upstream.json')
const LICENSE_FILE = resolve(STYLE_DIR, 'LICENSE')
const NOTICE_FILE = resolve(STYLE_DIR, 'NOTICE')
const CURATED_FILE = resolve(STYLE_DIR, 'curated-rules.json')

const args = new Set(process.argv.slice(2))
const offline = args.has('--offline')
const apply = args.has('--apply')
const checkUpdate = args.has('--check-update')

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function verifyLocalIntegrity() {
  const required = [UPSTREAM_FILE, LICENSE_FILE, NOTICE_FILE, CURATED_FILE]
  const missing = required.filter((file) => !existsSync(file))
  if (missing.length > 0) {
    throw new Error(`缺少必要的风格规则文件：\n${missing.join('\n')}`)
  }

  const upstream = readJson(UPSTREAM_FILE)
  const curated = readJson(CURATED_FILE)
  const licenseText = readFileSync(LICENSE_FILE, 'utf8')
  const licenseEntry = upstream.allowedUpstreamFiles?.find((item) => item.path === 'LICENSE')

  if (!licenseText.includes('MIT License') || !licenseText.includes('数字生命卡兹克')) {
    throw new Error('LICENSE 文件内容校验失败：必须保留上游 MIT License 与 Copyright (c) 2026 数字生命卡兹克')
  }
  if (licenseEntry && licenseEntry.sha256) {
    const localNorm = Buffer.from(licenseText.replace(/\r\n/g, '\n'), 'utf8')
    const actualHash = sha256(localNorm)
    if (actualHash !== licenseEntry.sha256) {
      console.log(`[warn] 本地 LICENSE 规范化哈希与 upstream.json 存在差异: ${actualHash.slice(0, 12)} vs ${licenseEntry.sha256.slice(0, 12)}`)
    }
  }
  if (curated.upstreamCommit !== upstream.pinnedCommit) {
    throw new Error(`curated-rules.json (${curated.upstreamCommit}) 与 upstream.json (${upstream.pinnedCommit}) 的 commit 不一致`)
  }
  const excluded = new Set(upstream.excludedUpstreamFiles ?? [])
  if (!excluded.has('khazix-writer/references/style_examples.md')) {
    throw new Error('upstream.json 必须明确排除 style_examples.md，禁止复制上游样文原文')
  }

  return { upstream, curated }
}

async function fetchRaw(ownerRepo, commit, path) {
  const url = `https://raw.githubusercontent.com/${ownerRepo}/${commit}/${path}`
  const res = await fetch(url, { headers: { 'user-agent': 'dsh-paipiange-sync-writing-style' } })
  if (!res.ok) throw new Error(`拉取 ${url} 失败（HTTP ${res.status}）`)
  return Buffer.from(await res.arrayBuffer())
}

async function main() {
  const { upstream, curated } = verifyLocalIntegrity()
  const repoMatch = /github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/i.exec(upstream.repository ?? '')
  if (!repoMatch) throw new Error(`无效的上游仓库地址：${upstream.repository}`)
  const ownerRepo = repoMatch[1]

  console.log(`[ok] 本地规则资产完整：${upstream.name} @ ${upstream.pinnedCommit.slice(0, 12)} (styleVersion=${curated.styleVersion})`)
  console.log(`[ok] MIT LICENSE 与 NOTICE 已保留，样文排除名单生效。`)

  if (offline) {
    console.log('[done] 离线校验通过。')
    return
  }

  if (checkUpdate) {
    const res = await fetch(`https://api.github.com/repos/${ownerRepo}/commits?path=khazix-writer&per_page=1`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-paipiange-sync-writing-style' },
    })
    if (!res.ok) throw new Error(`检查上游更新失败（HTTP ${res.status}）`)
    const commits = await res.json()
    const latest = Array.isArray(commits) ? commits[0] : null
    if (!latest?.sha) throw new Error('未能解析上游最新提交')
    if (latest.sha === upstream.pinnedCommit) {
      console.log(`[up-to-date] 当前已固定在最新提交 ${upstream.pinnedCommit.slice(0, 12)}`)
    } else {
      console.log(`[update-available] 上游 khazix-writer 已有新提交：`)
      console.log(`  当前固定: ${upstream.pinnedCommit}`)
      console.log(`  上游最新: ${latest.sha} (${latest.commit?.committer?.date ?? '未知日期'})`)
      console.log(`  提交说明: ${String(latest.commit?.message ?? '').split('\n')[0]}`)
      console.log(`  提示: 请先人工审计 diff 后再更新 upstream.json 与 curated-rules.json。`)
    }
    return
  }

  console.log(`[verify] 按白名单校验 pinnedCommit=${upstream.pinnedCommit.slice(0, 12)} (${apply ? 'APPLY' : 'DRY-RUN'})`)
  for (const entry of upstream.allowedUpstreamFiles ?? []) {
    const buf = await fetchRaw(ownerRepo, upstream.pinnedCommit, entry.path)
    const digest = sha256(buf)
    const matched = digest === entry.sha256
    console.log(`  - ${entry.path}: ${buf.byteLength}B sha256=${digest.slice(0, 12)} ${matched ? 'MATCH' : 'MISMATCH'}`)
    if (!matched && !apply) {
      throw new Error(`文件 ${entry.path} 哈希与 upstream.json 不一致，请人工审计`)
    }
    if (apply && entry.path === 'LICENSE') {
      writeFileSync(LICENSE_FILE, buf)
      console.log('    已同步 LICENSE 原文。')
    }
  }
  console.log('[done] 校验完成（仅白名单文件，样文文件未下载）。')
}

main().catch((cause) => {
  console.error(`[error] ${cause instanceof Error ? cause.message : String(cause)}`)
  process.exit(1)
})
