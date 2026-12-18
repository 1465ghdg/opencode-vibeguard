import { existsSync } from "node:fs"
import * as fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"

function parseDurationMs(input) {
  const raw = String(input ?? "").trim()
  if (!raw) return 60 * 60 * 1000

  const m = raw.match(/^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/)
  if (!m) return 60 * 60 * 1000

  const value = Number(m[1])
  const unit = m[2]
  if (!Number.isFinite(value) || value < 0) return 60 * 60 * 1000

  if (unit === "ms") return value
  if (unit === "s") return value * 1000
  if (unit === "m") return value * 60 * 1000
  if (unit === "h") return value * 60 * 60 * 1000
  if (unit === "d") return value * 24 * 60 * 60 * 1000

  return 60 * 60 * 1000
}

function readJson(filepath) {
  return fs
    .readFile(filepath, "utf8")
    .then((s) => JSON.parse(s))
    .catch(() => null)
}

function parseTimeoutSeconds(input) {
  const fallback = 120
  if (typeof input !== "number" && typeof input !== "string") return fallback
  const raw = typeof input === "string" ? input.trim() : input
  if (raw === "") return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

function normalizeConfig(raw) {
  const cfg = raw && typeof raw === "object" ? raw : {}

  const enabled = Boolean(cfg.enabled)
  const debug = Boolean(cfg.debug)
  const prefix = typeof cfg.placeholder_prefix === "string" && cfg.placeholder_prefix ? cfg.placeholder_prefix : "__VG_"

  const session = cfg.session && typeof cfg.session === "object" ? cfg.session : {}
  const ttlMs = parseDurationMs(session.ttl ?? "1h")
  const maxMappings =
    Number.isFinite(session.max_mappings) && Number(session.max_mappings) > 0 ? Number(session.max_mappings) : 100000

  const patterns = cfg.patterns && typeof cfg.patterns === "object" ? cfg.patterns : {}

  const reveal = cfg.reveal && typeof cfg.reveal === "object" ? cfg.reveal : {}
  const revealCategories = Array.isArray(reveal.categories)
    ? reveal.categories
        .map((x) => String(x ?? "").trim().toUpperCase())
        .filter(Boolean)
    : []
  const revealEnabled = reveal.enabled === true
  const revealTimeoutSeconds = parseTimeoutSeconds(reveal.timeout_seconds)

  const systemPrompt = cfg.system_prompt && typeof cfg.system_prompt === "object" ? cfg.system_prompt : {}
  const systemPromptEnabled = systemPrompt.enabled === undefined ? true : Boolean(systemPrompt.enabled)
  const systemPromptText = typeof systemPrompt.text === "string" ? systemPrompt.text : ""

  return {
    enabled,
    debug,
    prefix,
    ttlMs,
    maxMappings,
    patterns,
    reveal: {
      enabled: revealEnabled,
      categories: revealCategories,
      timeoutSeconds: revealTimeoutSeconds,
    },
    systemPrompt: {
      enabled: systemPromptEnabled,
      text: systemPromptText,
    },
  }
}

export function getConfigCandidates(directory) {
  const dir = String(directory ?? process.cwd())
  const home = os.homedir()
  const globalConfig = path.join(home, ".config", "opencode", "vibeguard.config.json")
  const projectRoot = path.join(dir, "vibeguard.config.json")
  const projectLocal = path.join(dir, ".opencode", "vibeguard.config.json")

  const env = process.env.OPENCODE_VIBEGUARD_CONFIG
  if (env) return [path.resolve(dir, env), projectRoot, projectLocal, globalConfig]

  return [projectRoot, projectLocal, globalConfig]
}

/**
 * 加载插件配置：
 * - 找不到配置或解析失败：返回 enabled=false（插件 no-op）
 * - 只做轻量校验，避免引入额外依赖
 */
export async function loadConfig(directory) {
  const candidates = getConfigCandidates(directory)
  for (const file of candidates) {
    if (!file) continue
    if (!existsSync(file)) continue
    const raw = await readJson(file)
    if (!raw) continue
    const cfg = normalizeConfig(raw)
    return { ...cfg, loadedFrom: file }
  }
  const cfg = normalizeConfig({ enabled: false })
  return { ...cfg, loadedFrom: "" }
}
