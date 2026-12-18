English | [中文](README-zh.md)

[![npm](https://img.shields.io/npm/v/opencode-vibeguard)](https://www.npmjs.com/package/opencode-vibeguard)
[![downloads](https://img.shields.io/npm/dm/opencode-vibeguard)](https://www.npmjs.com/package/opencode-vibeguard)
[![license](https://img.shields.io/github/license/inkdust2021/opencode-vibeguard)](LICENSE)
[![node](https://img.shields.io/node/v/opencode-vibeguard)](https://www.npmjs.com/package/opencode-vibeguard)

# opencode-vibeguard

Inspired by [VibeGuard](https://github.com/inkdust2021/VibeGuard).

![Screenshot](./screenshot.png)

An OpenCode plugin that:

- Replaces configured sensitive strings with placeholders **before requests are sent to the LLM provider** (the provider never sees plaintext)
- Restores placeholders back to the original text **after the model output completes** (more natural local display/persistence)
- Restores placeholders **before tool execution** (e.g. `bash` / `write` / `edit`) so local tools run with real values

Note: OpenCode tool calls are stored in the DB with the **real executed args/output**. Before each request, this plugin also redacts **historical tool inputs/outputs** to prevent plaintext from being sent upstream in later turns.

Placeholder format (aligned with VibeGuard):

- Prefix: `__VG_`
- Shape: `__VG_<CATEGORY>_<hash12>__` or `__VG_<CATEGORY>_<hash12>_<N>__`
- `hash12` is the first 12 hex chars of `HMAC-SHA256(session-random secret, original)`, stable within a session and irreversible to the provider

## Requires OpenCode V2

This plugin only supports OpenCode V2 (>= 2.0). The default export exposes `id` + `setup()` and is loaded through the `plugins` array.

V2 config example:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-vibeguard"]
}
```

For a local checkout, point at the package directory:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["./opencode-vibeguard"]
}
```

In V2 the plugin redacts the `session` request hooks (`context` / `compaction` / `generate` / `title`), restores tool arguments in `tool.execute.before`, and restores model output from provider responses (`session.http.response`) — including placeholders split across streamed events. It also wraps the AI SDK `LanguageModel` when available (`aisdk.sdk` / `aisdk.language`).

Both `content` and the reasoning fields used by different providers (`reasoning_content` / `reasoning`) are restored, so thinking output does not keep placeholders.

## Install / Use (local dev)

1. Put this plugin directory in your project (e.g. `./opencode-vibeguard/`).
2. Load it in your OpenCode config:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["./opencode-vibeguard"]
}
```

3. Put `vibeguard.config.json` in your project root (copy from `vibeguard.config.json.example`).

> Safety note: to avoid unexpected modifications, the plugin becomes a no-op if the config file is missing or `enabled=false`.

## Install / Use (npm)

Reference the package name in `opencode.json` (OpenCode will auto-install it on first use):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-vibeguard"]
}
```

You can also pin a version:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-vibeguard@0.6.0"]
}
```

Optional (manual) install via npm/pnpm/bun (useful for offline / reproducible setups):

```bash
npm i -D opencode-vibeguard
# or: pnpm add -D opencode-vibeguard
# or: bun add -d opencode-vibeguard
```

If you prefer to load from your local `node_modules`, point at the package directory:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["./node_modules/opencode-vibeguard"]
}
```

## Configuration

Config lookup order (first match wins):

1. Path specified by env var `OPENCODE_VIBEGUARD_CONFIG`
2. Project root: `./vibeguard.config.json`
3. Project `.opencode` dir: `./.opencode/vibeguard.config.json`
4. Global dir: `~/.config/opencode/vibeguard.config.json`

See `vibeguard.config.json.example` for an example.

## Built-in rules

Every built-in rule is opt-in: list it in `patterns.builtin`. The example config contains the full list, so remove entries you do not want.

General PII:

| Name | Description |
| --- | --- |
| `email` | Email addresses |
| `china_phone` | Mainland China mobile numbers |
| `china_id` | 18-digit Chinese IDs with birth-date and checksum validation |
| `uuid` | UUIDs |
| `ipv4` | IPv4 addresses validated by `net.isIP` |
| `mac` | MAC addresses with colon/hyphen, excluding zero, broadcast and all-digit forms |

High-confidence credentials:

| Name | Description |
| --- | --- |
| `private_key` | PEM private key blocks |
| `openai_key` | `sk-` / `sk-proj-` / `sk-svcacct-` |
| `anthropic_key` | `sk-ant-` |
| `github_token` | `ghp_` / `gho_` / `ghu_` / `ghs_` / `ghr_` / `github_pat_` |
| `gitlab_token` | `glpat-` |
| `google_api_key` | `AIza...` |
| `aws_access_key` | `AKIA...` / `ASIA...` |
| `slack_token` | `xoxb-` / `xoxp-` and friends |
| `stripe_secret_key` | `sk_live_` / `rk_live_` |
| `huggingface_token` | `hf_...` |
| `npm_token` | `npm_...` |
| `jwt` | Three-part JWTs |
| `cloudflare_token` | Cloudflare `cfut_` / `cfat_` / `cfk_` / `cfoat_`, Origin CA `v1.0-...`, tunnel tokens |
| `groq_key` | `gsk_...` |
| `xai_key` | `xai-...` |
| `pypi_token` | `pypi-...` |
| `sendgrid_key` | `SG.<22>.<43>` |
| `digitalocean_token` | `dop_v1_...` |
| `relay_api_key` | Gateway/relay keys such as `oc_sk_...` and `or_sk_...` |
| `ark_key` | Volcano Ark `ark-...` |

Context- or checksum-gated rules:

| Name | Description |
| --- | --- |
| `ipv6` | Loose candidate + `net.isIP`, supports compressed, IPv4-mapped and `%zone` forms |
| `wallet_private_key` | Field name + 64 hex chars, avoids transaction hashes |
| `env_secret` | `PASSWORD` / `TOKEN` / `API_KEY` assignments; masks only the value and keeps quotes |
| `basic_auth` | `user:password@host` in URLs; masks only the password |
| `china_bank_card` | 16-19 digit bank cards with Luhn validation |
| `iban` | IBAN with mod-97 validation |
| `us_ssn` | US SSN with area/group/serial range checks |
| `passport` | Passport numbers, gated by `passport` / `护照号` context |
| `auth_header` | `Authorization` / `Proxy-Authorization`; masks only the credential value |
| `x_auth_key` | Cloudflare `X-Auth-Key` / `X-Auth-User-Service-Key` |
| `cjk_secret` | Chinese/Japanese/Korean password, key and token phrasing; masks only the value |
| `birthday` | Birthday context plus a real date; rejects dates within the last year and future dates |
| `serial` | `Serial` / `S/N` / `序列号` plus a separator; at least 6 chars with a digit |

Note: provider-signed reasoning (Anthropic / Gemini, etc.) must not be rewritten or the signature will fail on the next turn. Those parts are left untouched and may still contain plaintext.

## Reveal placeholders

By default the model only sees placeholders. When the user explicitly asks for a real value, the model can call the `vibeguard_reveal` tool. It is opt-in:

```json
{
  "reveal": {
    "enabled": true,
    "categories": ["IPV4", "IPV6"],
    "timeout_seconds": 120
  }
}
```

- `categories` lists which placeholder categories may be revealed (case-insensitive); when omitted or empty, the tool is not registered and no category can be revealed. The allowed categories are included in the tool description.
- `reveal.timeout_seconds` controls how long the permission prompt waits for the user before it is automatically rejected and the model receives a timeout error (default `120`). Set it to `0` to wait indefinitely; in that case the tool does not expose a `wait_forever` input.
- `vibeguard_reveal` takes one complete placeholder and returns the original value. When a timeout is configured, it also accepts `wait_forever: true` to wait indefinitely for that call instead of timing out.
- The plugin adds a session-scoped `vibeguard.reveal` ask rule, so OpenCode prompts the user before each reveal; the prompt shows the real value and category while the model still sees the placeholder. A rejection is returned to the model as an error.
- After approval, that exact original behaves like `patterns.exclude` for the rest of the session; other values and other sessions stay redacted.
- The tool is only registered when `reveal.enabled` is `true`, `categories` is non-empty, and the host provides `ctx.tool.transform`.

## System prompt

To keep the model from guessing at placeholders, the plugin adds one system instruction per request (deduplicated). Disable or override it:

```json
{
  "system_prompt": {
    "enabled": true,
    "text": "Keep VibeGuard placeholders verbatim."
  }
}
```

`enabled` defaults to `true`; a non-empty `text` replaces the default instruction.

## Tests

```bash
cd opencode-vibeguard
npm test
```

## Debug

Enable debug logs (will not print any plaintext secrets; only config path and replace counts):

```bash
OPENCODE_VIBEGUARD_DEBUG=1 opencode .
```

Or set in `vibeguard.config.json`:

```json
{ "debug": true }
```

## Known limitations

- During streaming (`text-delta`) the placeholder may briefly appear; it will be restored at `text-end`.
