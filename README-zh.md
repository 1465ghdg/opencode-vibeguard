[English](README.md) | 中文

[![npm](https://img.shields.io/npm/v/opencode-vibeguard)](https://www.npmjs.com/package/opencode-vibeguard)
[![downloads](https://img.shields.io/npm/dm/opencode-vibeguard)](https://www.npmjs.com/package/opencode-vibeguard)
[![license](https://img.shields.io/github/license/inkdust2021/opencode-vibeguard)](LICENSE)
[![node](https://img.shields.io/node/v/opencode-vibeguard)](https://www.npmjs.com/package/opencode-vibeguard)

# opencode-vibeguard

灵感来源：[VibeGuard](https://github.com/inkdust2021/VibeGuard)。

![截图](./screenshot.png)

一个 OpenCode 插件：

- 在 **发送给 LLM 提供商之前**，将匹配到的敏感内容替换为占位符（上游永远看不到明文）
- 在 **模型输出完成后**，把占位符自动还原为原文（本地显示/落库更自然）
- 在 **工具执行前**（例如 `bash` / `write` / `edit`）把占位符还原为真实值（本机执行拿到明文）

说明：OpenCode 的工具调用在数据库里会记录“真实执行的参数/输出”。本插件会在每次请求前，对 **历史消息中的工具输入/输出** 也做一次脱敏，避免明文被带给上游。

占位符格式与 VibeGuard 保持一致：

- 前缀：`__VG_`
- 形如：`__VG_<CATEGORY>_<hash12>__` 或 `__VG_<CATEGORY>_<hash12>_<N>__`
- `hash12` 为 `HMAC-SHA256(会话内随机 secret, 原文)` 的 12 位十六进制小写截断（同一会话内稳定、对上游不可逆）

## 要求 OpenCode V2

本插件只支持 OpenCode V2（>= 2.0），默认导出提供 `id` + `setup()`，在配置里通过 `plugins` 数组加载。

V2 配置示例：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-vibeguard"]
}
```

本地开发时直接指向包目录：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["./opencode-vibeguard"]
}
```

在 V2 中，插件会在 `session` 请求 hooks（`context` / `compaction` / `generate` / `title`）里脱敏，在 `tool.execute.before` 里还原工具参数，并从 provider 响应（`session.http.response`）里还原模型输出——包括被流式切开的占位符；同时也会在可用时包装 AI SDK 的 `LanguageModel`（`aisdk.sdk` / `aisdk.language`）。

正文与不同 provider 使用的思维链字段（`reasoning_content` / `reasoning`）都会被还原，思维链里不会留下占位符。

## 安装/使用（本地开发）

1. 把本插件目录放到你的项目里（例如 `./opencode-vibeguard/`）。
2. 在你的 OpenCode 配置里加载插件：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["./opencode-vibeguard"]
}
```

3. 在项目根目录放置 `vibeguard.config.json`（可从 `vibeguard.config.json.example` 复制）。

> 注意：为了避免“无配置默认就改写内容”的风险，如果找不到配置文件或 `enabled=false`，插件将变为 no-op。

## 安装/使用（npm）

在 `opencode.json` 中引用包名（首次使用时 OpenCode 会自动安装插件）：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-vibeguard"]
}
```

也可以锁定版本：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-vibeguard@0.6.0"]
}
```

可选：用 npm/pnpm/bun 手动安装（离线/可复现环境更方便）：

```bash
npm i -D opencode-vibeguard
# 或：pnpm add -D opencode-vibeguard
# 或：bun add -d opencode-vibeguard
```

如果你希望直接从项目本地的 `node_modules` 加载，可以指向包目录：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["./node_modules/opencode-vibeguard"]
}
```

## 配置文件

插件会按如下顺序寻找配置（命中第一个即使用）：

1. 环境变量 `OPENCODE_VIBEGUARD_CONFIG` 指定的路径
2. 当前项目根目录：`./vibeguard.config.json`
3. 项目 `.opencode` 目录：`./.opencode/vibeguard.config.json`
4. 全局配置目录：`~/.config/opencode/vibeguard.config.json`

配置结构示例见 `vibeguard.config.json.example`。

## 内置规则

所有内置规则都需要在 `patterns.builtin` 里显式列出才会启用；`vibeguard.config.json.example` 已经给出完整列表，可以按需删减。

通用 PII：

| 名称 | 说明 |
| --- | --- |
| `email` | 邮箱地址 |
| `china_phone` | 中国大陆手机号 |
| `china_id` | 18 位身份证号，校验出生日期与校验位 |
| `uuid` | UUID |
| `ipv4` | IPv4 地址，`net.isIP` 校验每段 0-255 |
| `mac` | MAC 地址，支持冒号/连字符，排除全零、广播和全数字 |

高置信度凭据：

| 名称 | 说明 |
| --- | --- |
| `private_key` | PEM 私钥块 |
| `openai_key` | `sk-` / `sk-proj-` / `sk-svcacct-` |
| `anthropic_key` | `sk-ant-` |
| `github_token` | `ghp_` / `gho_` / `ghu_` / `ghs_` / `ghr_` / `github_pat_` |
| `gitlab_token` | `glpat-` |
| `google_api_key` | `AIza...` |
| `aws_access_key` | `AKIA...` / `ASIA...` |
| `slack_token` | `xoxb-` / `xoxp-` 等 |
| `stripe_secret_key` | `sk_live_` / `rk_live_` |
| `huggingface_token` | `hf_...` |
| `npm_token` | `npm_...` |
| `jwt` | JWT（三段式） |
| `cloudflare_token` | Cloudflare 的 `cfut_` / `cfat_` / `cfk_` / `cfoat_`、Origin CA `v1.0-...`、tunnel token |
| `groq_key` | `gsk_...` |
| `xai_key` | `xai-...` |
| `pypi_token` | `pypi-...` |
| `sendgrid_key` | `SG.<22>.<43>` |
| `digitalocean_token` | `dop_v1_...` |
| `relay_api_key` | 网关/中转的 `oc_sk_...`、`or_sk_...` 等 |
| `ark_key` | 火山方舟 `ark-...` |

带上下文或校验的规则：

| 名称 | 说明 |
| --- | --- |
| `ipv6` | 宽松候选 + `net.isIP` 校验，支持压缩、IPv4-mapped、`%zone` |
| `wallet_private_key` | 字段名 + 64 位 hex，避免误伤交易哈希 |
| `env_secret` | 配置/脚本里的 `PASSWORD` / `TOKEN` / `API_KEY` 等赋值，只遮值并保留引号 |
| `basic_auth` | URL 里的 `user:password@host`，只遮密码 |
| `china_bank_card` | 16-19 位银行卡，Luhn 校验 |
| `iban` | IBAN，mod-97 校验 |
| `us_ssn` | 美国 SSN，校验 area/group/serial 区间 |
| `passport` | 护照号，需要 `passport` / `护照号` 等字段上下文 |
| `auth_header` | `Authorization` / `Proxy-Authorization`，只遮凭据值 |
| `x_auth_key` | Cloudflare `X-Auth-Key` / `X-Auth-User-Service-Key` |
| `cjk_secret` | 中文/日文/韩文里的密码、密钥、令牌，只遮值 |
| `birthday` | 生日语境 + 真实日期，排除一年内和未来日期 |
| `serial` | `Serial` / `S/N` / `序列号` + 分隔符，至少 6 位且含数字 |

注意：带厂商签名的思维链（Anthropic / Gemini 等）不能改写，否则回传时签名会失效；这类内容会保持原样，可能包含明文。

## 按需揭示占位符

默认情况下模型只能看到占位符。当用户明确要求查看真实值时，模型可以调用 `vibeguard_reveal` 工具。该功能默认关闭：

```json
{
  "reveal": {
    "enabled": true,
    "categories": ["IPV4", "IPV6"],
    "timeout_seconds": 120
  }
}
```

- `categories` 指定允许揭示的占位符类别（不区分大小写）；不写或为空时不会注册该工具，也不会揭示任何类别。工具描述会列出允许的类别。
- `reveal.timeout_seconds` 控制权限确认等待用户的秒数，超时后会自动拒绝该请求并向模型返回超时错误（默认 `120`）。设为 `0` 表示不超时，此时工具不会向模型暴露 `wait_forever` 参数。
- `vibeguard_reveal` 一次只接受一个完整占位符，返回对应原文；配置了超时时还可以传入 `wait_forever: true`，仅该次调用无限等待用户确认。
- 插件会为当前 session 添加一条 `vibeguard.reveal` 的 ask 规则，因此每次揭示都会弹出确认；确认请求会向用户展示真实值与类别，模型仍然只看到占位符。拒绝会作为错误返回给模型。
- 确认后，该原文在当前 session 内等同于 `patterns.exclude`；其他值和其他 session 仍然脱敏。
- 只有 `reveal.enabled` 为 `true`、`categories` 非空且宿主提供 `ctx.tool.transform` 时才会注册该工具。

## 系统提示

为了避免模型猜测或重建占位符，插件会在每个请求里注入一次系统提示（自动去重）。可以关闭或覆盖：

```json
{
  "system_prompt": {
    "enabled": true,
    "text": "保持 VibeGuard 占位符原样。"
  }
}
```

`enabled` 默认为 `true`；`text` 非空时会替换默认提示。

## 测试

```bash
cd opencode-vibeguard
npm test
```

## 调试

如果你怀疑插件没有加载或配置没命中，可开启调试输出（不会打印任何明文关键词，只打印配置路径与替换计数）：

```bash
OPENCODE_VIBEGUARD_DEBUG=1 opencode .
```

也可以在 `vibeguard.config.json` 中设置：

```json
{ "debug": true }
```

## 已知限制

- 流式输出阶段（`text-delta`）无法逐段还原，占位符可能会短暂出现在界面中；在 `text-end` 时会被一次性还原。
