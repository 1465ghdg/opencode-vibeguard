const SIGNATURE_KEYS = new Set([
  "signature",
  "thoughtSignature",
  "thought_signature",
  "reasoningEncryptedContent",
  "reasoning_encrypted_content",
  "encrypted_content",
  "encryptedContent",
])

function containsSignature(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 4) return false

  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsSignature(item, depth + 1)) return true
    }
    return false
  }

  for (const [key, child] of Object.entries(value)) {
    if (SIGNATURE_KEYS.has(key) && child) return true
    if (child && typeof child === "object" && containsSignature(child, depth + 1)) return true
  }
  return false
}

/**
 * 判断一个 reasoning part 是否带 provider 签名（Anthropic / Gemini / Responses 等）。
 * 这类内容由厂商签过名，改写后回传会导致签名校验失败，应保持原样。
 */
export function hasProviderSignature(part) {
  if (!part || typeof part !== "object") return false
  return (
    Boolean(part.signature) ||
    containsSignature(part.providerMetadata) ||
    containsSignature(part.providerOptions) ||
    containsSignature(part.metadata) ||
    containsSignature(part.state?.metadata)
  )
}