/**
 * OpenCode V2 插件入口。
 *
 * 只支持 OpenCode V2（>= 2.0）：默认导出提供 `id` + `setup()`，
 * 在配置里通过 `plugins` 数组加载。
 */
import { loadConfig } from "./config.js"
import { buildPatternSet } from "./patterns.js"
import { PlaceholderSession } from "./session.js"
import { redactText } from "./engine.js"
import { redactDeep, restoreDeep } from "./deep.js"
import { restoreText } from "./restore.js"
import { hasProviderSignature } from "./signature.js"

export const V2_PLUGIN_ID = "opencode-vibeguard"

/** OpenCode V2 的 session hook 中需要统一脱敏的请求类型。 */
const REQUEST_HOOKS = ["context", "compaction", "generate", "title"]

/** reveal 工具的输入必须是占位符，不能提前还原成原文。 */
const REVEAL_TOOL_NAME = "vibeguard_reveal"

function toolCallIdOf(part) {
  return part?.id ?? part?.toolCallId
}

function toolNameOf(part) {
  return part?.toolName ?? part?.name
}

function isRevealTool(name) {
  return name === REVEAL_TOOL_NAME
}

function log(message) {
  console.log(`[opencode-vibeguard] ${message}`)
}

function warn(message, error) {
  console.warn(`[opencode-vibeguard] ${message}`, error)
}

function redactString(value, patterns, session, allow) {
  if (typeof value !== "string" || !value) return value
  return redactText(value, patterns, session, allow).text
}

/** 递归处理 tool-result 的 value（string / json / error / content 四种形态）。 */
function redactToolResultValue(value, patterns, session, allow) {
  if (typeof value === "string") return redactString(value, patterns, session, allow)
  if (value && typeof value === "object") redactDeep(value, patterns, session, allow)
  return value
}

function redactContentPart(part, patterns, session, allow) {
  if (!part || typeof part !== "object") return

  if (part.type === "text") {
    if (typeof part.text === "string" && part.text) {
      part.text = redactText(part.text, patterns, session, allow).text
    }
    return
  }

  // 带厂商签名的 reasoning 不能改写，否则回传时签名会失效
  if (part.type === "reasoning") {
    if (hasProviderSignature(part)) return
    if (typeof part.text === "string" && part.text) {
      part.text = redactText(part.text, patterns, session, allow).text
    }
    return
  }

  // V2 的工具调用参数（模型输出的 input，下一轮会回传给 provider）
  if (part.type === "tool-call") {
    if (part.input && typeof part.input === "object") redactDeep(part.input, patterns, session, allow)
    return
  }

  // V2 的工具结果（role: "tool" 的消息内容）
  if (part.type === "tool-result") {
    const result = part.result
    if (!result || typeof result !== "object") return
    if (result.type === "content" && Array.isArray(result.value)) {
      for (const item of result.value) {
        if (item?.type === "text" && typeof item.text === "string") {
          item.text = redactText(item.text, patterns, session, allow).text
        }
      }
      return
    }
    if ("value" in result) {
      result.value = redactToolResultValue(result.value, patterns, session, allow)
    }
  }
}

/**
 * 对 V2 请求里的 system / messages 做脱敏（原地修改）。
 * V2 使用 AI SDK 风格的 message：{ role, content: Part[] }。
 */
export function redactRequest(event, patterns, session, allow) {
  if (Array.isArray(event?.system)) {
    for (const part of event.system) {
      if (part?.type === "text" && typeof part.text === "string" && part.text) {
        part.text = redactText(part.text, patterns, session, allow).text
      }
    }
  }

  if (!Array.isArray(event?.messages)) return

  for (const message of event.messages) {
    const content = message?.content
    if (!Array.isArray(content)) continue
    for (const part of content) redactContentPart(part, patterns, session, allow)
  }
}

const SYSTEM_MARKER = "opencode-vibeguard.instructions"

/** 默认系统提示：告诉模型占位符是本地值，不要猜、不要重建。 */
export function defaultSystemPrompt(revealEnabled) {
  const lines = [
    "VibeGuard privacy: strings shaped like `__VG_<CATEGORY>_<hash>__` are local placeholders.",
    "Keep them verbatim. Do not guess, reconstruct, or replace them; they are restored locally after your response.",
  ]
  if (revealEnabled) {
    lines.push(
      "If a `vibeguard_reveal` tool is available, use it only when the user explicitly asks to see a value or the task cannot proceed without it.",
    )
  }
  return lines.join("\n")
}

/**
 * 把提示词注入到请求的 system 里；同一个请求只注入一次。
 * 配置里的 system_prompt.text 非空时覆盖默认提示。
 */
export function injectSystemPrompt(event, config) {
  if (!config?.systemPrompt?.enabled) return
  if (!Array.isArray(event?.system)) return
  if (event.system.some((part) => part?.metadata?.[SYSTEM_MARKER] === true)) return

  const custom = typeof config.systemPrompt.text === "string" ? config.systemPrompt.text : ""
  const text = custom.trim() ? custom : defaultSystemPrompt(config.reveal?.enabled === true)
  if (!text.trim()) return

  event.system.push({
    type: "text",
    text,
    metadata: { [SYSTEM_MARKER]: true },
  })
}

/**
 * 判断文本末尾是否可能是被流式切开的半个占位符。
 * 返回需要保留到下一段 delta 的尾部字符串。
 */
export function partialPlaceholderTail(text, prefix) {
  if (!text) return ""

  const p = String(prefix || "__VG_")
  let hold = ""

  // 结尾是占位符前缀的一部分，例如 "_"、"__"、"__V"
  for (let len = Math.min(p.length - 1, text.length); len > 0; len--) {
    if (p.startsWith(text.slice(-len))) {
      hold = text.slice(-len)
      break
    }
  }

  const idx = text.lastIndexOf(p)
  if (idx !== -1) {
    const tail = text.slice(idx)
    // 已经闭合的完整占位符：不需要保留（否则会误留末尾的 "__"）
    if (tail.endsWith("__")) return ""
    const body = tail.slice(p.length)
    if (tail.length <= 128 && /^[A-Za-z0-9_]*$/.test(body)) return tail
  }

  return hold
}

function carryKey(part) {
  const type = String(part.type ?? "").replace(/-delta$/, "")
  return `${type}:${part.id ?? ""}`
}

function restoreDelta(part, session, prefix, carries) {
  const key = carryKey(part)
  const combined = (carries.get(key) ?? "") + part.delta
  const hold = partialPlaceholderTail(combined, prefix)
  const emit = hold ? combined.slice(0, combined.length - hold.length) : combined
  if (hold) carries.set(key, hold)
  else carries.delete(key)
  return { ...part, delta: restoreText(emit, session) }
}

function flushCarry(key, session, carries) {
  const value = carries.get(key)
  if (!value) return null
  carries.delete(key)
  const [type, id] = key.split(":")
  return { type: `${type}-delta`, id: id || undefined, delta: restoreText(value, session) }
}

/**
 * 把 LanguageModelV3 的流式输出包一层：文本/推理 delta 中的占位符在进入
 * OpenCode 之前就还原，避免思维链和正文里残留占位符。
 */
function createRestoreStream(session, prefix, debug) {
  const carries = new Map()
  const revealToolIds = new Set()

  return new TransformStream({
    transform(part, controller) {
      if (!part || typeof part !== "object") {
        controller.enqueue(part)
        return
      }

      if (part.type === "text-delta" || part.type === "reasoning-delta") {
        if (typeof part.delta === "string") {
          const restored = restoreDelta(part, session, prefix, carries)
          if (debug) log(`stream ${part.type} delta=${JSON.stringify(restored.delta)}`)
          // 只保留需要等待下一段补全的尾部；空 delta 不发送
          if (restored.delta !== "") controller.enqueue(restored)
          return
        }
      }

      if (part.type === "tool-input-start") {
        const id = toolCallIdOf(part)
        if (isRevealTool(toolNameOf(part)) && id) revealToolIds.add(id)
        controller.enqueue(part)
        return
      }

      if (part.type === "text-end" || part.type === "reasoning-end" || part.type === "tool-input-end") {
        const id = toolCallIdOf(part)
        if (part.type === "tool-input-end" && id && revealToolIds.has(id)) {
          // reveal 参数保持占位符原样，不做 carry 还原
          revealToolIds.delete(id)
          controller.enqueue(part)
          return
        }
        const key = carryKey({ type: part.type.replace(/-end$/, ""), id })
        const flushed = flushCarry(key, session, carries)
        if (flushed) controller.enqueue(flushed)
        controller.enqueue(part)
        return
      }

      if (part.type === "tool-input-delta" && typeof part.delta === "string") {
        const id = toolCallIdOf(part)
        if ((id && revealToolIds.has(id)) || isRevealTool(toolNameOf(part))) {
          controller.enqueue(part)
          return
        }
        const restored = restoreDelta(part, session, prefix, carries)
        if (debug) log(`stream tool-input-delta delta=${JSON.stringify(restored.delta)}`)
        // 参数 delta 由框架累积；hold 的尾巴等 tool-input-end 时再补
        if (restored.delta !== "") controller.enqueue(restored)
        return
      }

      if (part.type === "tool-call" && part.input && typeof part.input === "object") {
        const id = toolCallIdOf(part)
        const reveal = isRevealTool(toolNameOf(part)) || (id && revealToolIds.has(id))
        if (id) revealToolIds.delete(id)
        if (reveal) {
          controller.enqueue(part)
          return
        }
        // 有些 provider 不逐段发 tool-input-delta，而是直接给解析好的 input。
        const before = JSON.stringify(part.input)
        restoreDeep(part.input, session)
        if (debug && JSON.stringify(part.input) !== before) log("stream tool-call input 已还原")
        controller.enqueue(part)
        return
      }

      if (part.type === "tool-result" && part.result && typeof part.result === "object") {
        const result = part.result
        if (result.type === "content" && Array.isArray(result.value)) {
          for (const item of result.value) {
            if (item?.type === "text" && typeof item.text === "string") item.text = restoreText(item.text, session)
          }
        } else if ("value" in result && result.value && typeof result.value === "object") {
          restoreDeep(result.value, session)
        }
        controller.enqueue(part)
        return
      }

      if (part.type === "finish" || part.type === "error") {
        for (const key of [...carries.keys()]) {
          const flushed = flushCarry(key, session, carries)
          if (flushed) controller.enqueue(flushed)
        }
        revealToolIds.clear()
      }

      controller.enqueue(part)
    },
    flush(controller) {
      for (const key of [...carries.keys()]) {
        const flushed = flushCarry(key, session, carries)
        if (flushed) controller.enqueue(flushed)
      }
      revealToolIds.clear()
    },
  })
}

function restoreGenerateResult(result, session) {
  if (!result || typeof result !== "object" || !Array.isArray(result.content)) return result
  for (const part of result.content) {
    if ((part?.type === "text" || part?.type === "reasoning") && typeof part.text === "string") {
      part.text = restoreText(part.text, session)
    }
  }
  return result
}

function isRevealToolNode(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false
  if (isRevealTool(node.function?.name)) return true
  if (isRevealTool(node.name ?? node.toolName)) {
    return (
      node.input !== undefined ||
      node.arguments !== undefined ||
      node.type === "tool_use" ||
      node.type === "tool-call"
    )
  }
  return false
}

/** 递归还原 JSON 里所有字符串字段中的占位符（用于非流式响应）。 */
function restoreJSONStrings(value, session) {
  let changed = false

  const walk = (node) => {
    if (!node || typeof node !== "object") return
    for (const key of Object.keys(node)) {
      const item = node[key]
      // OpenAI 风格的 tool_calls 已在 restoreChoice 中处理（含 reveal 跳过逻辑）；
      // Anthropic 流式的 partial_json 属于工具参数，也不在这里还原。
      if (key === "tool_calls" || key === "partial_json") continue
      if (typeof item === "string") {
        const restored = restoreText(item, session)
        if (restored !== item) {
          node[key] = restored
          changed = true
        }
      } else if (item && typeof item === "object") {
        // reveal 工具的入参必须保持占位符，等用户批准后由工具自己解析
        if (isRevealToolNode(item)) continue
        walk(item)
      }
    }
  }

  walk(value)
  return changed
}

function restoreMessageToolCalls(calls, session) {
  if (!Array.isArray(calls)) return false
  let changed = false
  for (const call of calls) {
    if (isRevealTool(call?.function?.name)) continue
    const args = call?.function?.arguments
    if (typeof args !== "string") continue
    const restored = restoreText(args, session)
    if (restored !== args) {
      call.function.arguments = restored
      changed = true
    }
  }
  return changed
}

/**
 * 还原 OpenAI-compatible SSE 响应中的占位符。
 *
 * V2 对 `aisdk:` 包会直接构造模型（不触发 aisdk.language/sdk hook），
 * `session.http.response` 是唯一稳定的输出入口。这里按 SSE event 解析
 * JSON，并在 content / reasoning_content 的 delta 上做跨 event 的占位符
 * 拼接与还原；工具调用参数由 tool.execute.before 兜底还原。
 */
export async function restoreResponseBody(response, session, prefix, debug) {
  if (!response || !response.body) return response

  const contentType = response.headers.get("content-type") ?? ""

  if (contentType.includes("application/json")) {
    const text = await response.text()
    let json
    try {
      json = JSON.parse(text)
    } catch {
      return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers })
    }

    let restoredTools = false
    if (Array.isArray(json?.choices)) {
      for (const choice of json.choices) {
        if (restoreMessageToolCalls(choice?.message?.tool_calls, session)) restoredTools = true
      }
    }
    const restored = restoreJSONStrings(json, session) || restoredTools
    if (debug && restored) log("http.response 已还原模型输出中的占位符")

    const headers = new Headers(response.headers)
    headers.delete("content-length")
    headers.delete("content-encoding")

    return new Response(JSON.stringify(json), {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }

  if (!contentType.includes("text/event-stream")) return response

  const headers = new Headers(response.headers)
  // 替换后长度会变化；让运行时重新计算，避免 content-length 不匹配
  headers.delete("content-length")
  headers.delete("content-encoding")

  const carries = new Map()
  const toolNames = new Map()
  const decoder = new TextDecoder()
  let buffer = ""

  const restoreChoice = (json) => {
    if (!json || !Array.isArray(json.choices)) return false
    let changed = false

    for (const choice of json.choices) {
      const index = choice?.index ?? 0
      const delta = choice?.delta

      if (delta && typeof delta === "object") {
        // @ai-sdk/openai-compatible 读取的是 `reasoning_content ?? reasoning`，
        // 不同网关会返回不同字段，两个都要还原。
        for (const field of ["content", "reasoning_content", "reasoning"]) {
          if (typeof delta[field] !== "string") continue
          const key = `${index}:${field}`
          const combined = (carries.get(key) ?? "") + delta[field]
          const hold = partialPlaceholderTail(combined, prefix)
          const emit = hold ? combined.slice(0, combined.length - hold.length) : combined
          if (hold) carries.set(key, hold)
          else carries.delete(key)

          const restored = restoreText(emit, session)
          if (restored !== delta[field]) {
            delta[field] = restored
            changed = true
          }
        }

        // 工具参数里的占位符经常被切到多个 delta 里，和正文一样用 carry 拼接。
        if (Array.isArray(delta.tool_calls)) {
          for (const call of delta.tool_calls) {
            const callIndex = call.index ?? 0
            const nameKey = `${index}:${callIndex}`
            const name = call?.function?.name
            if (typeof name === "string" && name) toolNames.set(nameKey, name)

            const args = call?.function?.arguments
            if (isRevealTool(toolNames.get(nameKey))) {
              carries.delete(`tool:${index}:${callIndex}`)
              continue
            }
            if (typeof args !== "string") continue

            const key = `tool:${index}:${callIndex}`
            const combined = (carries.get(key) ?? "") + args
            const hold = partialPlaceholderTail(combined, prefix)
            const emit = hold ? combined.slice(0, combined.length - hold.length) : combined
            if (hold) carries.set(key, hold)
            else carries.delete(key)

            // 即使这一段没有完整占位符，也要把 hold 的尾巴从 delta 里去掉，
            // 否则框架累积的原始参数里会残留半个占位符，预览就会露出来。
            const restored = restoreText(emit, session)
            if (restored !== args) {
              call.function.arguments = restored
              changed = true
            }
          }
        }
      }

      // 结束事件：把最后一个 event 里没闭合的占位符尾巴补回去
      if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
        if (!choice.delta || typeof choice.delta !== "object") choice.delta = {}
        for (const field of ["content", "reasoning_content", "reasoning"]) {
          const key = `${index}:${field}`
          const carry = carries.get(key)
          if (!carry) continue
          carries.delete(key)
          choice.delta[field] = (typeof choice.delta[field] === "string" ? choice.delta[field] : "") + restoreText(carry, session)
          changed = true
        }

        // 工具参数如果直到结束都没闭合，也要把 carry 补成最后一个参数片段
        for (const key of [...carries.keys()]) {
          if (!key.startsWith(`tool:${index}:`)) continue
          const callIndex = Number(key.split(":")[2] ?? 0)
          const carry = carries.get(key)
          carries.delete(key)
          if (isRevealTool(toolNames.get(`${index}:${callIndex}`))) continue
          if (!Array.isArray(choice.delta.tool_calls)) choice.delta.tool_calls = []
          choice.delta.tool_calls.push({
            index: callIndex,
            function: { arguments: restoreText(carry, session) },
          })
          changed = true
        }
      }

      // 非流式响应
      if (typeof choice?.message?.content === "string") {
        const restored = restoreText(choice.message.content, session)
        if (restored !== choice.message.content) {
          choice.message.content = restored
          changed = true
        }
      }
      for (const field of ["reasoning_content", "reasoning"]) {
        if (typeof choice?.message?.[field] !== "string") continue
        const restored = restoreText(choice.message[field], session)
        if (restored !== choice.message[field]) {
          choice.message[field] = restored
          changed = true
        }
      }

      if (restoreMessageToolCalls(choice?.message?.tool_calls, session)) changed = true
    }

    return changed
  }

  const processEvent = (block) => {
    const lines = block.split("\n")
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (!line.startsWith("data:")) continue
      const payload = line.slice(5).trimStart()
      if (payload === "[DONE]" || !payload) continue

      let json
      try {
        json = JSON.parse(payload)
      } catch {
        continue
      }

      const choiceChanged = restoreChoice(json)
      const stringsChanged = restoreJSONStrings(json, session)
      const changed = choiceChanged || stringsChanged
      if (changed) {
        lines[i] = `data: ${JSON.stringify(json)}`
        if (debug) log("http.response 已还原模型输出中的占位符")
      }
    }
    return lines.join("\n")
  }

  const stream = response.body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true })
        buffer = buffer.replace(/\r\n/g, "\n")

        for (;;) {
          const idx = buffer.indexOf("\n\n")
          if (idx === -1) break
          const block = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          controller.enqueue(new TextEncoder().encode(`${processEvent(block)}\n\n`))
        }
      },
      flush(controller) {
        buffer += decoder.decode()
        buffer = buffer.replace(/\r\n/g, "\n")
        if (buffer) {
          controller.enqueue(new TextEncoder().encode(processEvent(buffer)))
          buffer = ""
        }
      },
    }),
  )

  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/**
 * 包装 AI SDK LanguageModelV3：
 * - doGenerate：还原 text / reasoning 内容
 * - doStream：按 delta 还原 text / reasoning（含跨 chunk 的半个占位符）
 */
function wrapLanguageModel(model, session, prefix, debug) {
  if (!model || typeof model !== "object") return model

  return new Proxy(model, {
    get(target, prop, receiver) {
      if (prop === "doGenerate" && typeof target.doGenerate === "function") {
        return async (options) => {
          if (debug) log("LanguageModel.doGenerate 已调用，准备还原")
          return restoreGenerateResult(await target.doGenerate.call(target, options), session)
        }
      }

      if (prop === "doStream" && typeof target.doStream === "function") {
        return async (options) => {
          if (debug) log("LanguageModel.doStream 已调用，准备还原流")
          const result = await target.doStream.call(target, options)
          if (!result || typeof result !== "object" || typeof result.stream?.pipeThrough !== "function") return result
          return { ...result, stream: result.stream.pipeThrough(createRestoreStream(session, prefix, debug)) }
        }
      }

      const value = Reflect.get(target, prop, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}

/**
 * 包装 provider SDK 的 languageModel 工厂。
 *
 * V2 对 `aisdk:` 包走 `AISDK.model` 直接构造模型，不会触发 `aisdk.language`
 * hook；但 `aisdk.sdk` 会在模型构造前触发，因此在这里替换 SDK 的
 * `languageModel()`，仍然能在模型输出进入 OpenCode 之前做还原。
 */
function wrapSDK(sdk, session, prefix, debug, wrappedSDKs, wrappedModels) {
  if (!sdk || typeof sdk !== "object" || typeof sdk.languageModel !== "function") return sdk
  if (wrappedSDKs.has(sdk)) return sdk

  const wrapped = new Proxy(sdk, {
    get(target, prop) {
      if (prop === "languageModel") {
        return (...args) => {
          const model = wrapLanguageModel(target.languageModel(...args), session, prefix, debug)
          wrappedModels.add(model)
          return model
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })

  wrappedSDKs.add(wrapped)
  return wrapped
}

/**
 * OpenCode V2 插件定义。
 * 用法（opencode.json / opencode.jsonc）：
 *   { "plugins": ["opencode-vibeguard"] }
 */
export function createV2Plugin() {
  return {
    id: V2_PLUGIN_ID,
    async setup(ctx) {
      const directory = ctx?.location?.directory ?? process.cwd()
      const config = await loadConfig(directory)
      const debug = Boolean(process.env.OPENCODE_VIBEGUARD_DEBUG) || Boolean(config.debug)

      if (debug) {
        const from = config.loadedFrom ? config.loadedFrom : "未找到（插件将 no-op）"
        log(`V2 配置：${from} enabled=${config.enabled}`)
      }

      if (!config.enabled) return

      const patterns = buildPatternSet(config.patterns)
      // V2 的 language hook 不携带 sessionID，因此所有会话共用一个占位符映射；
      // hash 由进程内随机 secret 生成，占位符对 provider 依然不可逆。
      const session = new PlaceholderSession({
        prefix: config.prefix,
        ttlMs: config.ttlMs,
        maxMappings: config.maxMappings,
      })

      /** 每个 session 已确认放行的原文，行为与 patterns.exclude 一致。 */
      const revealedBySession = new Map()
      const revealAllow = (sessionID) => {
        const key = String(sessionID ?? "")
        if (!key) return undefined
        let allow = revealedBySession.get(key)
        if (!allow) {
          allow = new Set()
          revealedBySession.set(key, allow)
        }
        return allow
      }

      /** 已确保存在 ask 规则的 session；默认策略是 allow，必须显式 ask 才会弹窗。 */
      const revealPromptReady = new Set()
      const ensureRevealPrompt = async (sessionID) => {
        const key = String(sessionID ?? "")
        if (!key) throw new Error("reveal 需要 sessionID")
        if (revealPromptReady.has(key)) return

        const info = await ctx.session.get({ sessionID: key })
        const existing = Array.isArray(info?.permissions) ? info.permissions : []
        const hasAsk = existing.some(
          (rule) => rule?.action === "vibeguard.reveal" && rule?.effect === "ask",
        )
        if (!hasAsk) {
          await ctx.session.update({
            sessionID: key,
            permissions: [...existing, { action: "vibeguard.reveal", resource: "*", effect: "ask" }],
          })
        }
        revealPromptReady.add(key)
      }

      const registrations = []
      const wrappedModels = new WeakSet()
      const wrappedSDKs = new WeakSet()

      const guard = (name, fn) => async (event) => {
        try {
          await fn(event)
        } catch (error) {
          if (debug) warn(`${name} 执行失败（已忽略）`, error)
        }
      }

      for (const hook of REQUEST_HOOKS) {
        registrations.push(
          await ctx.session.hook(
            hook,
            guard(`session.${hook}`, (event) => {
              session.cleanup()
              redactRequest(event, patterns, session, revealedBySession.get(String(event?.sessionID ?? "")))
              injectSystemPrompt(event, config)
            }),
          ),
        )
      }

      registrations.push(
        await ctx.tool.hook(
          "execute.before",
          guard("tool.execute.before", (event) => {
            session.cleanup()
            // reveal 工具需要拿到原始占位符来做权限与映射校验
            if (isRevealTool(event?.tool)) return
            restoreDeep(event?.input, session)
          }),
        ),
      )

      // 模型输出还原：http.response 是 V2 所有 provider 请求都会经过的入口。
      registrations.push(
        await ctx.session.hook(
          "http.response",
          guard("session.http.response", async (event) => {
            session.cleanup()
            if (!event?.response) return
            event.response = await restoreResponseBody(event.response, session, config.prefix, debug)
          }),
        ),
      )

      // reveal 工具：用户确认后，把该原文加入当前 session 的放行集合。
      if (
        config.reveal?.enabled &&
        config.reveal.categories.length > 0 &&
        typeof ctx.tool?.transform === "function"
      ) {
        const categories = new Set(config.reveal.categories)
        const allowedCategories = [...categories].sort().join(", ")
        const timeoutSeconds =
          Number.isFinite(config.reveal.timeoutSeconds) && config.reveal.timeoutSeconds >= 0
            ? config.reveal.timeoutSeconds
            : 120
        const timeoutMs = timeoutSeconds > 0 ? timeoutSeconds * 1000 : 0

        const cancelPendingReveal = async (context, original, placeholder) => {
          if (typeof ctx.permission?.list !== "function" || typeof ctx.permission?.reply !== "function") {
            return
          }
          try {
            const pending = await ctx.permission.list({ sessionID: context.sessionID })
            const requests = Array.isArray(pending)
              ? pending
              : Array.isArray(pending?.data)
                ? pending.data
                : []
            const request = requests.find((item) => {
              if (!item || item.action !== "vibeguard.reveal") return false
              if (item.sessionID && item.sessionID !== context.sessionID) return false
              const sameSource = item.source?.id !== undefined && item.source.id === context.id
              const samePlaceholder = item.metadata?.placeholder === placeholder
              if (!sameSource && !samePlaceholder) return false
              return !Array.isArray(item.resources) || item.resources.includes(original)
            })
            if (!request?.id) return
            await ctx.permission.reply({
              sessionID: context.sessionID,
              requestID: request.id,
              decision: "reject",
            })
          } catch (error) {
            if (debug) warn("reveal 超时清理权限请求失败（已忽略）", error)
          }
        }

        const toolDescription = [
          "Reveal one VibeGuard placeholder for this session.",
          `Allowed categories: ${allowedCategories}.`,
          "Use only when the user explicitly asks for the real value, or the task cannot continue without it.",
          "The user must approve each call.",
          timeoutMs > 0
            ? `The request times out after ${timeoutSeconds} seconds and returns an error; set wait_forever to true only when the value is essential and waiting is acceptable.`
            : "",
        ]
          .filter(Boolean)
          .join(" ")

        const inputProperties = {
          placeholder: {
            type: "string",
            description: "A complete placeholder such as __VG_IPV4_0123456789ab__",
          },
        }
        if (timeoutMs > 0) {
          inputProperties.wait_forever = {
            type: "boolean",
            description: "Wait for the user's decision indefinitely instead of timing out.",
          }
        }

        registrations.push(
          await ctx.tool.transform((editor) => {
            editor.add({
              name: "vibeguard_reveal",
              description: toolDescription,
              input: {
                type: "object",
                properties: inputProperties,
                required: ["placeholder"],
                additionalProperties: false,
              },
              options: { codemode: false },
              async execute(input, context) {
                let placeholder = String(input?.placeholder ?? "").trim()
                if (!placeholder) {
                  return { content: "No placeholder provided.", metadata: { revealed: false } }
                }

                let original = session.lookup(placeholder)
                if (original === undefined) {
                  // 兜底：若入参在到达工具前已被还原成原文，尝试反查规范占位符
                  const canonical = session.lookupReverse(placeholder)
                  if (canonical !== undefined) {
                    placeholder = canonical
                    original = session.lookup(placeholder)
                  }
                }
                if (original === undefined) {
                  return {
                    content: `Unknown placeholder: ${placeholder}`,
                    metadata: { revealed: false },
                  }
                }

                const category = session.categoryOf(placeholder) ?? "UNKNOWN"
                if (!categories.has(category)) {
                  return {
                    content: `Reveal is not allowed for category ${category}.`,
                    metadata: { revealed: false, category },
                  }
                }

                await ensureRevealPrompt(context.sessionID)
                const permissionInput = {
                  sessionID: context.sessionID,
                  agent: context.agent,
                  source: { type: "tool", messageID: context.messageID, id: context.id },
                  action: "vibeguard.reveal",
                  resources: [original],
                  metadata: { category, placeholder },
                }

                const waitForever = timeoutMs > 0 && input?.wait_forever === true
                if (timeoutMs <= 0 || waitForever) {
                  await ctx.permission.assert(permissionInput)
                } else {
                  let assertPromise
                  try {
                    assertPromise = Promise.resolve(ctx.permission.assert(permissionInput))
                  } catch (error) {
                    assertPromise = Promise.reject(error)
                  }
                  const outcome = assertPromise.then(
                    () => ({ ok: true }),
                    (error) => ({ ok: false, error }),
                  )
                  let timer
                  const timeoutPromise = new Promise((resolve) => {
                    timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs)
                  })
                  let raced
                  try {
                    raced = await Promise.race([outcome, timeoutPromise])
                  } finally {
                    clearTimeout(timer)
                  }
                  if (!raced.timedOut) {
                    if (!raced.ok) throw raced.error
                  } else {
                    await cancelPendingReveal(context, original, placeholder)
                    const settled = await Promise.race([
                      outcome,
                      new Promise((resolve) => setTimeout(() => resolve(null), 0)),
                    ])
                    if (!settled?.ok) {
                      return {
                        content: `Reveal request timed out after ${timeoutSeconds} seconds. The value was not revealed. Retry with wait_forever: true if you need to wait for the user.`,
                        metadata: { revealed: false, timeout: true, category },
                      }
                    }
                  }
                }

                revealAllow(context.sessionID)?.add(original)
                if (debug) log(`reveal 已放行：${category} ${placeholder}`)

                return {
                  content: original,
                  metadata: { revealed: true, category },
                }
              },
            })
          }),
        )
      }

      // 权限确认请求向用户展示真实值（只进入本地权限请求，不会发给模型）。
      if (ctx.permission && typeof ctx.permission.hook === "function") {
        registrations.push(
          await ctx.permission.hook(
            "evaluate",
            guard("permission.evaluate", (event) => {
              if (event?.action !== "vibeguard.reveal") return
              event.message = "Allow revealing this value to the model?"
            }),
          ),
        )
      }

      // aisdk.sdk / language：在模型构造层包装，覆盖所有 `aisdk:` provider。
      if (ctx.aisdk && typeof ctx.aisdk.hook === "function") {
        registrations.push(
          await ctx.aisdk.hook("sdk", (event) => {
            try {
              if (!event?.sdk) return
              event.sdk = wrapSDK(event.sdk, session, config.prefix, debug, wrappedSDKs, wrappedModels)
              if (debug) log("aisdk.sdk hook 已命中，包装 SDK")
            } catch (error) {
              if (debug) warn("aisdk.sdk 包装失败（已忽略）", error)
            }
          }),
        )

        registrations.push(
          await ctx.aisdk.hook("language", (event) => {
            try {
              if (!event?.language || wrappedModels.has(event.language)) return
              const wrapped = wrapLanguageModel(event.language, session, config.prefix, debug)
              wrappedModels.add(wrapped)
              event.language = wrapped
              if (debug) log("aisdk.language hook 已命中，包装模型")
            } catch (error) {
              if (debug) warn("aisdk.language 包装失败（已忽略）", error)
            }
          }),
        )
      }

      return async () => {
        for (const registration of registrations) {
          try {
            await registration?.dispose?.()
          } catch (error) {
            if (debug) warn("hook 释放失败（已忽略）", error)
          }
        }
      }
    },
  }
}

export default createV2Plugin()
