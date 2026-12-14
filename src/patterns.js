import { isIP } from "node:net"

function sanitizeCategory(input) {
  const raw = String(input ?? "").trim()
  if (!raw) return "TEXT"
  const upper = raw.toUpperCase()
  const safe = upper.replace(/[^A-Z0-9_]/g, "_").replace(/_+/g, "_")
  if (!safe) return "TEXT"
  return safe
}

/**
 * 将 Go 风格的 `(?i)` / `(?m)` 前缀做一个轻量兼容（仅处理“开头连续出现”的情况）。
 * @param {string} pattern
 * @param {string} flags
 */
function peelInlineFlags(pattern, flags) {
  let p = String(pattern ?? "")
  let f = String(flags ?? "")

  for (;;) {
    if (p.startsWith("(?i)")) {
      p = p.slice(4)
      if (!f.includes("i")) f += "i"
      continue
    }
    if (p.startsWith("(?m)")) {
      p = p.slice(4)
      if (!f.includes("m")) f += "m"
      continue
    }
    break
  }

  return { pattern: p, flags: f }
}

function digitsOnly(value) {
  return String(value ?? "").replace(/[\s-]/g, "")
}

/** 银行卡 Luhn 校验；只接受 16-19 位，且不以 0 开头。 */
function isValidBankCard(value) {
  const digits = digitsOnly(value)
  if (!/^\d{16,19}$/.test(digits)) return false
  if (digits.startsWith("0")) return false

  let sum = 0
  let double = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48
    if (double) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
    double = !double
  }
  return sum % 10 === 0
}

/** IBAN mod-97 校验（允许空格分组）。 */
function isValidIban(value) {
  const iban = String(value ?? "").replace(/\s+/g, "").toUpperCase()
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false

  const rearranged = iban.slice(4) + iban.slice(0, 4)
  let remainder = 0
  for (const ch of rearranged) {
    const chunk = ch >= "0" && ch <= "9" ? ch : String(ch.charCodeAt(0) - 55)
    for (const digit of chunk) remainder = (remainder * 10 + Number(digit)) % 97
  }
  return remainder === 1
}

/** 美国 SSN 基础区间校验：排除 000/666/900+、00 组、0000 序号。 */
function isValidSsn(value) {
  const match = /^(\d{3})-(\d{2})-(\d{4})$/.exec(String(value ?? ""))
  if (!match) return false
  const area = Number(match[1])
  const group = Number(match[2])
  const serial = Number(match[3])
  if (area === 0 || area === 666 || area >= 900) return false
  if (group === 0 || serial === 0) return false
  return true
}

/**
 * IPv6 用“宽松候选 + net.isIP 校验”而不是一条巨型正则：
 * - 候选至少包含一个数字，避免把 C++/Rust 的 `a::b`、`std::vector` 当成地址
 * - 支持完整 8 段、`::` 压缩、IPv4-mapped、以及 `%zone`（zone 不参与校验）
 */
function isValidIpv6(value) {
  const address = String(value ?? "").split("%")[0]
  return isIP(address) === 6
}

/** IPv4 用 net.isIP 校验，避免把版本号段、999.1.1.1 当成地址。 */
function isValidIpv4(value) {
  return isIP(String(value ?? "")) === 4
}

/** MAC：支持冒号和连字符；排除全零、广播、全数字和文档占位。 */
function isValidMac(value) {
  const mac = String(value ?? "").toLowerCase().replace(/-/g, ":")
  if (!/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) return false
  if (mac === "00:00:00:00:00:00" || mac === "ff:ff:ff:ff:ff:ff") return false
  if (mac === "xx:xx:xx:xx:xx:xx") return false
  return /[a-f]/.test(mac)
}

/** 18 位身份证：出生日期 + GB 11643 校验位。 */
function isValidChinaId(value) {
  const id = String(value ?? "").toUpperCase()
  if (!/^[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dX]$/.test(id)) return false

  const year = Number(id.slice(6, 10))
  const month = Number(id.slice(10, 12))
  const day = Number(id.slice(12, 14))
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false

  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
  const codes = "10X98765432"
  const sum = weights.reduce((acc, weight, index) => acc + Number(id[index]) * weight, 0)
  return codes[sum % 11] === id[17]
}

/** 生日：必须是真实日期，且早于一年前，避免把当天日志/截止日期当成生日。 */
function isValidBirthday(value) {
  const nums = String(value ?? "").match(/\d+/g) ?? []
  if (nums.length !== 3) return false

  const yearFirst = nums[0].length === 4
  const year = Number(yearFirst ? nums[0] : nums[2])
  const first = Number(yearFirst ? nums[1] : nums[0])
  const second = Number(yearFirst ? nums[2] : nums[1])
  if (year < 1900 || year > 2099) return false

  const valid = (month, day) => {
    if (month < 1 || month > 12 || day < 1 || day > 31) return false
    const date = new Date(Date.UTC(year, month - 1, day))
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false
    const cutoff = new Date()
    cutoff.setFullYear(cutoff.getFullYear() - 1)
    return date < cutoff
  }

  return valid(first, second) || valid(second, first)
}

/** 序列号：至少 6 位、含数字，且不是单一重复字符。 */
function isValidSerial(value) {
  const serial = String(value ?? "")
  if (serial.length < 6 || !/\d/.test(serial)) return false
  return serial.split("").some((ch) => ch !== serial[0])
}

/**
 * 内置规则：从 VibeGuard 的 builtin 规则移植（做了 JS 兼容调整）。
 * 目标是“低配置成本 + 尽量覆盖”，不追求 100% 精准。
 *
 * 说明：
 * - 规则全部 opt-in，需要在 `patterns.builtin` 里显式列出
 * - `capture` 只替换捕获组，用于保留 `PASSWORD=` 这样的字段名
 * - `validate` 用于 Luhn / IBAN / SSN / IPv6 的二次校验
 */
const BUILTIN = new Map([
  [
    "private_key",
    {
      pattern: String.raw`-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----`,
      flags: "",
      category: "PRIVATE_KEY",
    },
  ],
  [
    "openai_key",
    {
      // 排除 Anthropic 的 sk-ant-；兼容 sk-proj- / sk-svcacct- / sk-admin-
      pattern: String.raw`(?<![A-Za-z0-9_-])sk-(?!ant-)(?:(?:proj|svcacct|admin)-)?[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])`,
      flags: "",
      category: "OPENAI_KEY",
    },
  ],
  [
    "anthropic_key",
    {
      pattern: String.raw`\bsk-ant-[A-Za-z0-9_-]{20,}\b`,
      flags: "",
      category: "ANTHROPIC_KEY",
    },
  ],
  [
    "github_token",
    {
      pattern: String.raw`\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b`,
      flags: "",
      category: "GITHUB_TOKEN",
    },
  ],
  [
    "gitlab_token",
    {
      pattern: String.raw`\bglpat-[A-Za-z0-9_-]{20,}\b`,
      flags: "",
      category: "GITLAB_TOKEN",
    },
  ],
  [
    "google_api_key",
    {
      pattern: String.raw`\bAIza[0-9A-Za-z_-]{35}\b`,
      flags: "",
      category: "GOOGLE_API_KEY",
    },
  ],
  [
    "aws_access_key",
    {
      pattern: String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`,
      flags: "",
      category: "AWS_ACCESS_KEY",
    },
  ],
  [
    "slack_token",
    {
      pattern: String.raw`(?<![A-Za-z0-9_-])xox[abposr]-[0-9A-Za-z-]{10,}(?![A-Za-z0-9_-])`,
      flags: "",
      category: "SLACK_TOKEN",
    },
  ],
  [
    "stripe_secret_key",
    {
      // 只收 secret / restricted key；publishable key（pk_live_）是公开的
      pattern: String.raw`\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b`,
      flags: "",
      category: "STRIPE_KEY",
    },
  ],
  [
    "huggingface_token",
    {
      pattern: String.raw`\bhf_[A-Za-z0-9]{20,}\b`,
      flags: "",
      category: "HF_TOKEN",
    },
  ],
  [
    "npm_token",
    {
      pattern: String.raw`\bnpm_[A-Za-z0-9]{20,}\b`,
      flags: "",
      category: "NPM_TOKEN",
    },
  ],
  [
    "cloudflare_token",
    [
      {
        // cfut_ / cfat_ / cfk_ / cfoat_ 前缀的 user/account/global/OAuth token
        pattern: String.raw`(?<![A-Za-z0-9_-])cf(?:ut|at|k|oat)_[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-])`,
        flags: "",
        category: "CLOUDFLARE_TOKEN",
      },
      {
        // Origin CA key：v1.0-<16+>-<40+>
        pattern: String.raw`(?<![A-Za-z0-9_-])v1\.0-[A-Za-z0-9]{16,}-[A-Za-z0-9]{40,}(?![A-Za-z0-9_-])`,
        flags: "",
        category: "CLOUDFLARE_TOKEN",
      },
      {
        // cloudflared tunnel token：{"a":...,"t":...,"s":...} 的 base64 前缀
        pattern: String.raw`(?<![A-Za-z0-9+/_-])eyJhIjoi[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9+/_=-])`,
        flags: "",
        category: "CLOUDFLARE_TOKEN",
      },
    ],
  ],
  [
    "groq_key",
    {
      pattern: String.raw`(?<![A-Za-z0-9_-])gsk_[A-Za-z0-9]{40,}(?![A-Za-z0-9_-])`,
      flags: "",
      category: "GROQ_KEY",
    },
  ],
  [
    "xai_key",
    {
      pattern: String.raw`(?<![A-Za-z0-9_-])xai-[A-Za-z0-9]{40,}(?![A-Za-z0-9_-])`,
      flags: "",
      category: "XAI_KEY",
    },
  ],
  [
    "pypi_token",
    {
      pattern: String.raw`(?<![A-Za-z0-9_-])pypi-[A-Za-z0-9_-]{50,}(?![A-Za-z0-9_-])`,
      flags: "",
      category: "PYPI_TOKEN",
    },
  ],
  [
    "sendgrid_key",
    {
      pattern: String.raw`(?<![A-Za-z0-9_-])SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])`,
      flags: "",
      category: "SENDGRID_KEY",
    },
  ],
  [
    "digitalocean_token",
    {
      pattern: String.raw`(?<![A-Za-z0-9_])dop_v1_[a-f0-9]{64}(?![A-Za-z0-9_])`,
      flags: "",
      category: "DIGITALOCEAN_TOKEN",
    },
  ],
  [
    "relay_api_key",
    {
      // 网关/中转：oc_sk_…、or_sk_… 等 2-4 字母前缀 + _sk_
      pattern: String.raw`(?<![A-Za-z0-9_-])[a-z]{2,4}_sk_[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])`,
      flags: "",
      category: "RELAY_API_KEY",
    },
  ],
  [
    "ark_key",
    {
      // 火山方舟及其前置中转的 ark- 前缀 key；dark-… 和 ark-key 不算
      pattern: String.raw`(?<![A-Za-z0-9_-])ark-[A-Za-z0-9][A-Za-z0-9_-]{15,}(?![A-Za-z0-9_-])`,
      flags: "",
      category: "ARK_KEY",
    },
  ],
  [
    "jwt",
    {
      pattern: String.raw`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b`,
      flags: "",
      category: "JWT",
    },
  ],
  [
    "ipv6",
    {
      // 候选里允许点号，才能覆盖 ::ffff:192.0.2.1；最终由 net.isIP 判定
      pattern: String.raw`(?<![0-9A-Fa-f:.])(?=[0-9A-Fa-f:.]*\d)[0-9A-Fa-f:]+(?:\.[0-9A-Fa-f:]+)*(?![0-9A-Fa-f:.])`,
      flags: "",
      category: "IPV6",
      validate: isValidIpv6,
    },
  ],
  [
    "wallet_private_key",
    {
      // 只匹配字段名旁边的 64 位 hex，避免把交易哈希/校验值也遮掉
      pattern: String.raw`(?i)\b(?:private[_-]?key|wallet[_-]?private[_-]?key|secret[_-]?key)\b["']?\s*[:=]\s*["']?(?<value>(?:0x)?[0-9a-f]{64})["']?`,
      flags: "",
      category: "WALLET_KEY",
      capture: "value",
    },
  ],
  [
    "env_secret",
    [
      {
        // JSON / YAML / shell 的带引号值：只遮引号内部，保留 JSON 语法
        pattern: String.raw`(?i)\b[A-Z0-9_]*(?:PASSWORD|PASSWD|PWD|SECRET|TOKEN|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CLIENT[_-]?SECRET|CREDENTIAL)[A-Z0-9_]*["']?\s*[:=]\s*["'](?<value>[^"'\n]+)["']`,
        flags: "",
        category: "SECRET",
        capture: "value",
      },
      {
        // .env / shell 的裸值
        pattern: String.raw`(?i)\b[A-Z0-9_]*(?:PASSWORD|PASSWD|PWD|SECRET|TOKEN|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CLIENT[_-]?SECRET|CREDENTIAL)[A-Z0-9_]*["']?\s*[:=]\s*(?<value>[^\s"',;]+)`,
        flags: "",
        category: "SECRET",
        capture: "value",
      },
    ],
  ],
  [
    "basic_auth",
    {
      // http://user:password@host —— 只遮密码
      pattern: String.raw`(?<=:\/\/)[^\/\s:@]+:(?<value>[^\/\s@]+)(?=@)`,
      flags: "",
      category: "BASIC_AUTH",
      capture: "value",
    },
  ],
  [
    "auth_header",
    {
      // Authorization / Proxy-Authorization 的完整凭据值；保留头名和引号
      pattern: String.raw`(?i)\b(?:proxy-)?authorization["']?[ \t]*:[ \t]*["']?(?<value>(?:bearer|basic|token|apikey)[ \t]+[A-Za-z0-9._~+/=-]{8,}|[A-Za-z0-9._~+/=-]{16,})["']?`,
      flags: "",
      category: "AUTH_HEADER",
      capture: "value",
    },
  ],
  [
    "x_auth_key",
    {
      // Cloudflare 的 X-Auth-Key / X-Auth-User-Service-Key
      pattern: String.raw`(?i)x-auth-(?:user-service-)?key["']?[ \t]*[:=][ \t]*["']?(?<value>[A-Za-z0-9._-]{16,})["']?`,
      flags: "",
      category: "X_AUTH_KEY",
      capture: "value",
    },
  ],
  [
    "china_bank_card",
    {
      pattern: String.raw`(?<!\d)(?:\d[ -]?){15,18}\d(?!\d)`,
      flags: "",
      category: "CHINA_BANK_CARD",
      validate: isValidBankCard,
    },
  ],
  [
    "iban",
    {
      pattern: String.raw`(?<![A-Z0-9])(?:[A-Z]{2}\d{2}[ ]?(?:[A-Z0-9]{4}[ ]?){2,7}(?:[A-Z0-9]{1,3})?)(?![A-Z0-9])`,
      flags: "i",
      category: "IBAN",
      validate: isValidIban,
    },
  ],
  [
    "us_ssn",
    {
      pattern: String.raw`(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)`,
      flags: "",
      category: "US_SSN",
      validate: isValidSsn,
    },
  ],
  [
    "passport",
    {
      // 字段名上下文 + 至少一位数字，避免把 "passport application" 当成号码
      pattern: String.raw`(?i)(?:passport(?:\s*(?:no\.?|number|#))?|护照(?:号|号码)?)\s*[:=]?\s*["']?(?=[A-Za-z0-9]{0,11}\d)(?<value>[A-Za-z0-9]{6,12})["']?`,
      flags: "",
      category: "PASSPORT",
      capture: "value",
    },
  ],
  [
    "cjk_secret",
    {
      // 中文/日文/韩文语境里的密码、密钥、令牌：密码：hunter22、密钥为 xxx
      pattern: String.raw`(?:密码|密碼|口令|安全码|安全碼|パスワード|暗証番号|비밀번호|암호|비번|密钥|密鑰|秘钥|秘鑰|私钥|私鑰|金钥|金鑰|令牌|授权码|授權碼|APIキー|アクセスキー|トークン|シークレット|토큰|비밀키|API 키|API키)[ \t]*(?:[:：=]|[为為是は는])?[ \t]*["'“「]?(?<value>(?=[A-Za-z0-9_\-/+=~!@#%^&*]*[A-Za-z])[A-Za-z0-9_\-/+=~!@#%^&*]{4,63}[A-Za-z0-9]|\d{6,})["'”」]?`,
      flags: "i",
      category: "CJK_SECRET",
      capture: "value",
    },
  ],
  [
    "birthday",
    {
      // 生日语境 + 日期；单独出现的日期不算
      pattern: String.raw`(?i)(?:\bdate[ \t]+of[ \t]+birth|\bbirth[ \t_-]?date|\bbirthday|\bdob\b|\bd\.o\.b\.?|\bborn(?:[ \t]+on)?|生日|出生日期|出生年月日|出生于|出生於|出生|誕生日|生年月日)[ \t]*[:：=]?[ \t]*(?:is|was|是|为|為|は)?[ \t]*["']?(?<value>\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{4}[ \t]*年[ \t]*\d{1,2}[ \t]*月[ \t]*\d{1,2}[ \t]*日?|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})["']?`,
      flags: "",
      category: "BIRTHDAY",
      capture: "value",
      validate: isValidBirthday,
    },
  ],
  [
    "serial",
    {
      // Serial / S/N / 序列号 + 分隔符；serial port、Serial.println 不算
      pattern: String.raw`(?i)(?:(?:\bserial[ \t_-]?(?:number|num|no\.?|#)?|\bs/n|\bsn)(?:[ \t]*\([^)\n]{1,20}\))?["']?[ \t]*[:#=：][ \t]*|(?:序列号|序列號|シリアル番号|seriennummer)[ \t]*[:：=]?[ \t]*)["']?(?<value>[A-Za-z0-9][A-Za-z0-9-]{4,39})["']?`,
      flags: "",
      category: "SERIAL",
      capture: "value",
      validate: isValidSerial,
    },
  ],
  [
    "email",
    {
      // URL authority（https://user:pass@host）里的 userinfo 不按 email 处理，避免密码被拆成多段
      pattern: String.raw`(?<!:\/\/[^\/\s]{1,64})[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}`,
      flags: "i",
      category: "EMAIL",
    },
  ],
  [
    "china_phone",
    {
      // 直接匹配手机号本体（用 lookaround 替代 Go 里的捕获组边界保留写法）
      pattern: String.raw`(?<!\d)1[3-9]\d{9}(?!\d)`,
      flags: "",
      category: "CHINA_PHONE",
    },
  ],
  [
    "china_id",
    {
      // 18 位、出生日期合法、校验位匹配；比原来的纯长度匹配更严格
      pattern: String.raw`(?<!\d)[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)`,
      flags: "",
      category: "CHINA_ID",
      validate: isValidChinaId,
    },
  ],
  [
    "uuid",
    {
      pattern: String.raw`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}`,
      flags: "",
      category: "UUID",
    },
  ],
  [
    "ipv4",
    {
      // 先匹配候选，再用 net.isIP 校验每段 0-255
      pattern: String.raw`(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])`,
      flags: "",
      category: "IPV4",
      validate: isValidIpv4,
    },
  ],
  [
    "mac",
    {
      // 冒号或连字符；校验排除全零、广播、全数字和文档占位
      pattern: String.raw`(?<![0-9A-Fa-f:-])(?:[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}|[0-9A-Fa-f]{2}(?:-[0-9A-Fa-f]{2}){5})(?![0-9A-Fa-f:-])`,
      flags: "",
      category: "MAC",
      validate: isValidMac,
    },
  ],
])

export function buildPatternSet(patterns) {
  const raw = patterns && typeof patterns === "object" ? patterns : {}

  const keywords = Array.isArray(raw.keywords) ? raw.keywords : []
  const regex = Array.isArray(raw.regex) ? raw.regex : []
  const builtin = Array.isArray(raw.builtin) ? raw.builtin : []
  const exclude = Array.isArray(raw.exclude) ? raw.exclude : []

  const keywordRules = keywords
    .map((x) => {
      if (!x || typeof x !== "object") return null
      const value = String(x.value ?? "").trim()
      if (!value) return null
      const category = sanitizeCategory(x.category)
      return { value, category }
    })
    .filter(Boolean)

  const regexRules = []

  for (const x of regex) {
    if (!x || typeof x !== "object") continue
    const pattern = String(x.pattern ?? "").trim()
    if (!pattern) continue
    const category = sanitizeCategory(x.category)
    const flags = typeof x.flags === "string" ? x.flags : ""
    const peeled = peelInlineFlags(pattern, flags)
    const rule = { pattern: peeled.pattern, flags: peeled.flags, category }
    if (typeof x.capture === "number" || typeof x.capture === "string") rule.capture = x.capture
    regexRules.push(rule)
  }

  for (const name of builtin) {
    const key = String(name ?? "").trim()
    if (!key) continue
    const entry = BUILTIN.get(key)
    if (!entry) continue
    const rules = Array.isArray(entry) ? entry : [entry]
    for (const rule of rules) {
      if (!rule || typeof rule !== "object") continue
      const peeled = peelInlineFlags(rule.pattern, rule.flags)
      const item = { pattern: peeled.pattern, flags: peeled.flags, category: rule.category }
      if (rule.capture !== undefined) item.capture = rule.capture
      if (typeof rule.validate === "function") item.validate = rule.validate
      regexRules.push(item)
    }
  }

  const excludeSet = new Set(exclude.map((x) => String(x ?? "")))

  return {
    keywords: keywordRules,
    regex: regexRules,
    exclude: excludeSet,
  }
}
