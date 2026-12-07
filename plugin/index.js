// LocalAI discovery for OpenCode V2.
//
// Publishes the models of a local OpenAI-compatible server (llama.cpp /
// llama-swap) into the model registry and keeps them in sync.
//
// Two modes:
//
//   * native (default): models are published under a real provider declared in
//     `providers` (default `localai`). The provider must be allowed by any
//     `provider.use` policy (see INVESTIGATION.md). Models are exposed as
//     `<host>/<modelID>` and use the provider-level `settings.baseURL`.
//
//   * alias (legacy, set `baseModel`): models are attached to an already
//     available catalog provider (default `opencode`) as aliases. Each alias
//     gets a catalog `modelID`, a model-level `settings.baseURL` and `body.model`
//     overriding the outgoing model name. Exposed as
//     `<host>/<prefix><modelID>` (e.g. `opencode/local-gemma4-...`).
//
// The list is re-read every `refreshMs` and published with
// `ctx.model.transform`, so switching models in llama-swap needs no OpenCode
// restart. No external dependencies, no network except the local server.

import { appendFileSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// Provider that receives the local models.
const HOST_PROVIDER = "localai"
// Empty = native mode (models keep their real ids under `host`). A non-empty
// catalog modelID switches to alias mode: models are attached to a catalog
// provider as aliases of that base model.
const BASE_MODEL = ""
// Native mode exposes the real upstream ids (no prefix); alias mode adds a
// prefix so stale plugin-managed aliases can be recognised and removed.
const NATIVE_PREFIX = ""
const ALIAS_PREFIX = "local-"

const FALLBACK_BASE_URL = process.env.LOCALAI_BASE_URL || "http://127.0.0.1:9936"
const REFRESH_MS = 30_000

// Ports probed when neither `options.baseURL`, `LOCALAI_BASE_URL` nor the
// LlamaVault router settings give an answer. The first URL that answers
// `GET /v1/models` wins.
const PROBE_PORTS = [9936, 9931, 9932, 8080, 1234, 11434]
const PROBE_TIMEOUT_MS = 1500

// LlamaVault writes `router_port` / `router_host` here and the value changes
// whenever the user reconfigures the router, so it beats a hardcoded port.
const LLAMAVAULT_SETTINGS = join(
  process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
  "LlamaVault",
  "settings.json",
)

const FALLBACK_CONTEXT = 32_768

// Local llama.cpp chat templates rarely implement OpenAI tool calling.
const TOOLS = false

const DEFAULT_LOG_FILE = join(homedir(), ".config", "opencode", "localai-discovery.log")

function resolveLogFile(options) {
  if (options?.logFile === false) return undefined
  if (typeof process.env.LOCALAI_DEBUG === "string" && process.env.LOCALAI_DEBUG) {
    return process.env.LOCALAI_DEBUG
  }
  return DEFAULT_LOG_FILE
}

let logFile

function log(message) {
  const line = `[localai-discovery] ${message}`
  console.log(line)
  if (!logFile) return
  try {
    appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`)
  } catch {
    // Ignore log write failures.
  }
}

function endpointUrl(baseURL) {
  const base = String(baseURL).replace(/\/+$/, "")
  return base.endsWith("/v1") ? base : `${base}/v1`
}

function modelsUrl(baseURL) {
  return `${endpointUrl(baseURL)}/models`
}

async function fetchEntries(baseURL) {
  const url = modelsUrl(baseURL)
  const response = await fetch(url, { headers: { Accept: "application/json" } })
  if (!response.ok) throw new Error(`GET ${url} -> ${response.status}`)

  const body = await response.json()
  const entries = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []
  return entries.filter((entry) => typeof (entry?.id ?? entry?.model ?? entry?.name) === "string")
}

// llama.cpp / llama-swap answer `GET /v1/models` in a few milliseconds, so a
// short timeout is enough to tell "nobody is listening" from "wrong URL".
async function probe(baseURL, timeoutMs = PROBE_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(modelsUrl(baseURL), {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    })
    if (!response.ok) return false
    await response.json()
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

// Port the LlamaVault desktop app currently listens on. It persists
// `router_port` in its own settings and regenerates the launcher script, so
// this is the authoritative source when the user moves the router.
function llamavaultBaseURL() {
  try {
    const settings = JSON.parse(readFileSync(LLAMAVAULT_SETTINGS, "utf8"))
    const port = Number(settings?.router_port)
    if (!Number.isFinite(port) || port <= 0) return undefined
    // `router_host` is often 0.0.0.0, which is not a connectable address.
    const host = String(settings?.router_host ?? "127.0.0.1")
    const connectHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host
    return `http://${connectHost}:${port}`
  } catch {
    return undefined
  }
}

function candidateBaseURLs(options) {
  const candidates = []
  const add = (value) => {
    if (typeof value !== "string" || !value) return
    const url = endpointUrl(value).replace(/\/v1$/, "")
    if (!candidates.includes(url)) candidates.push(url)
  }

  // Explicit configuration wins: an answer is only probed when it is missing.
  add(options.baseURL)
  add(process.env.LOCALAI_BASE_URL)
  add(llamavaultBaseURL())
  for (const port of PROBE_PORTS) add(`http://127.0.0.1:${port}`)
  return candidates
}

// Pick the first candidate that actually serves models. The last candidate is
// returned when nothing answers so the log names a concrete URL.
async function resolveBaseURL(options) {
  const candidates = candidateBaseURLs(options)
  for (const candidate of candidates) {
    if (await probe(candidate)) return { baseURL: candidate, resolved: true }
  }
  return { baseURL: candidates[0] ?? FALLBACK_BASE_URL, resolved: false }
}

function argValue(args, names) {
  if (!Array.isArray(args)) return undefined
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i])
    for (const name of names) {
      if (arg === name) {
        const value = Number(args[i + 1])
        if (Number.isFinite(value)) return value
      }
      if (arg.startsWith(`${name}=`)) {
        const value = Number(arg.slice(name.length + 1))
        if (Number.isFinite(value)) return value
      }
    }
  }
  return undefined
}

function presetValue(preset, keys) {
  if (typeof preset !== "string") return undefined
  for (const key of keys) {
    const match = new RegExp(`(?:^|\\n)\\s*${key}\\s*=\\s*(\\d+)`, "i").exec(preset)
    if (!match) continue
    const value = Number(match[1])
    if (Number.isFinite(value)) return value
  }
  return undefined
}

function readContext(entry) {
  const candidates = [
    entry?.context_length,
    entry?.max_model_len,
    entry?.meta?.n_ctx,
    entry?.meta?.n_ctx_train,
    entry?.details?.context_length,
  ]
  for (const value of candidates) {
    const context = Number(value)
    if (Number.isFinite(context) && context > 0) return Math.floor(context)
  }

  const fromArgs = argValue(entry?.status?.args, ["--ctx-size", "-c", "--ctx"])
  if (fromArgs) return Math.floor(fromArgs)

  const fromPreset = presetValue(entry?.status?.preset, ["ctx-size", "ctx_size", "n_ctx"])
  if (fromPreset) return Math.floor(fromPreset)

  return FALLBACK_CONTEXT
}

function readModalities(entry) {
  const architecture = entry?.architecture ?? {}
  return {
    input: Array.isArray(architecture.input_modalities) && architecture.input_modalities.length
      ? architecture.input_modalities
      : ["text"],
    output: Array.isArray(architecture.output_modalities) && architecture.output_modalities.length
      ? architecture.output_modalities
      : ["text"],
  }
}

// Reasoning effort levels the model advertises. llama.cpp / llama-swap report
// them as `meta.reasoning_effort` (e.g. ["off","low","high","xhigh"]); some
// servers expose `reasoning_effort_levels` instead. OpenCode turns this into
// `<model>#<level>` variants and sends the picked level as `reasoning_effort`.
function readReasoningEffort(entry) {
  const candidates = [
    entry?.meta?.reasoning_effort,
    entry?.meta?.reasoning_effort_levels,
    entry?.reasoning_effort,
    entry?.chat_template_caps?.reasoning_effort_levels,
  ]
  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) continue
    const effort = candidate
      .filter((level) => typeof level === "string" && level && level !== "default")
      .map((level) => level.toLowerCase())
    if (effort.length) return [...new Set(effort)]
  }
  return undefined
}

// Turn one `/v1/models` entry into the descriptor captured by the transform.
function toDescriptor(entry, tools) {
  const id = String(entry.id ?? entry.model ?? entry.name)
  const modalities = readModalities(entry)
  const context = readContext(entry)
  const effort = readReasoningEffort(entry)
  return {
    id,
    modelID: id,
    name: id,
    // Output limit mirrors the context window: local servers do not report a
    // separate generation cap, and llama.cpp allows generating up to n_ctx.
    limit: { context, output: context },
    capabilities: {
      tools,
      input: modalities.input,
      output: modalities.output,
      // Kept for providers/versions that build variants from capabilities.
      ...(effort ? { reasoning: { supported: true, effort } } : {}),
    },
    // The transform editor persists variants directly; the registry does not
    // currently keep `capabilities.reasoning`, so spell the variants out.
    variants: effort
      ? effort.map((level) => ({ id: level, settings: { reasoningEffort: level } }))
      : [],
    // llama.cpp / rustingstrata stream thoughts in `reasoning_content`.
    ...(effort
      ? { compatibility: { reasoningField: "reasoning_content", requireReasoning: false } }
      : {}),
  }
}

export default {
  id: "localai.discovery",

  async setup(ctx) {
    const options = ctx.options ?? {}
    logFile = resolveLogFile(options)

    const host = typeof options.host === "string" && options.host ? options.host : HOST_PROVIDER
    const baseModel = options.baseModel === undefined ? BASE_MODEL : String(options.baseModel)
    const nativeMode = baseModel === ""
    const prefix =
      options.prefix === undefined ? (nativeMode ? NATIVE_PREFIX : ALIAS_PREFIX) : String(options.prefix)
    const tools = options.tools === true
    const refreshMs =
      Number.isFinite(options.refreshMs) && options.refreshMs > 0 ? Number(options.refreshMs) : REFRESH_MS

    // Explicit configuration is used verbatim. Without it the port is resolved
    // at runtime (LlamaVault settings first, then a probe of known ports), so
    // moving the router does not require editing opencode.json.
    const configuredBaseURL =
      (typeof options.baseURL === "string" && options.baseURL) ||
      (typeof process.env.LOCALAI_BASE_URL === "string" && process.env.LOCALAI_BASE_URL) ||
      ""
    const baseURLPinned = configuredBaseURL !== ""
    let baseURL = baseURLPinned ? configuredBaseURL : FALLBACK_BASE_URL
    let baseURLKnown = baseURLPinned

    const ensureBaseURL = async () => {
      if (baseURLKnown) return baseURL
      const resolved = await resolveBaseURL(options)
      if (resolved.resolved) {
        if (resolved.baseURL !== baseURL) log(`local server found at ${resolved.baseURL}`)
        baseURL = resolved.baseURL
        baseURLKnown = true
      }
      return baseURL
    }

    // Captured by the transform; refreshed by the poll loop.
    let inventory = null
    let inventoryAliases = new Set()
    // IDs this plugin actually published. Used to remove models that vanished
    // from the server without touching user-configured models on the host
    // (native mode has an empty prefix, so a prefix check alone matches all).
    let managedAliases = new Set()
    let signature = ""
    let published = 0

    let registration
    try {
      registration = await ctx.model.transform((editor) => {
        // Keep the last known aliases while the server is unreachable.
        if (!inventory) return

        // Drop aliases whose model disappeared from the local server.
        let existing = []
        try {
          existing = editor.list(host)
        } catch {
          // Host provider is not present in this location.
        }
        for (const model of existing) {
          const id = String(model?.id ?? "")
          const managed = managedAliases.has(id) || (prefix !== "" && id.startsWith(prefix))
          if (managed && !inventoryAliases.has(id)) {
            editor.remove(host, id)
            log(`removed stale model ${host}/${id}`)
          }
        }

        published = 0
        for (const model of inventory) {
          const alias = prefix + model.id
          editor.update(host, alias, (draft) => {
            // Model-level baseURL keeps the plugin working even when the
            // provider-level `settings.baseURL` in opencode.json still points
            // at an old port. Both modes get the resolved URL.
            draft.settings = { ...(draft.settings ?? {}), baseURL: endpointUrl(baseURL) }
            if (nativeMode) {
              // Native provider: the model id is the upstream id.
              draft.modelID = model.modelID
              draft.name = model.name
            } else {
              // Alias mode: materialise a catalog model and redirect it.
              draft.modelID = baseModel
              draft.name = `Local: ${model.name}`
              draft.body = { ...(draft.body ?? {}), model: model.modelID }
            }
            draft.limit = { context: model.limit.context, output: model.limit.output }
            draft.capabilities = model.capabilities
            draft.variants = model.variants
            draft.compatibility = model.compatibility ?? {}
            draft.cost = [{ input: 0, output: 0, cache: { read: 0, write: 0 } }]
            draft.time = { released: 0 }
            draft.status = "active"
            draft.enabled = true
          })
          published += 1
        }
        managedAliases = new Set(inventoryAliases)
        log(`transform replay: published ${published} model(s) on ${host}`)
      })
    } catch (error) {
      log(`could not register the model transform: ${error}`)
      return
    }

    const refresh = async () => {
      await ensureBaseURL()
      const entries = await fetchEntries(baseURL)
      const next = entries.map((entry) => toDescriptor(entry, tools)).sort((a, b) => a.id.localeCompare(b.id))

      const nextSignature = next
        .map(
          (m) =>
            `${m.id}:${m.limit.context}:${m.capabilities.tools}:` +
            `${m.capabilities.reasoning?.effort?.join(",") ?? ""}`,
        )
        .join("|")
      if (nextSignature === signature) return

      signature = nextSignature
      inventory = next
      inventoryAliases = new Set(next.map((m) => prefix + m.id))
      log(
        `discovered ${next.length} model(s) from ${modelsUrl(baseURL)}: ` +
          next
            .map((m) => {
              const reasoning = m.capabilities.reasoning?.effort
              return `${m.id} (ctx=${m.limit.context}${reasoning ? `, effort=${reasoning.join("/")}` : ""})`
            })
            .join(", "),
      )

      await ctx.model.reload()
      log(`published ${published} model(s) as ${host}/${prefix}<model>`)
    }

    // A local router restarts on a different port more often than it changes
    // its model list, so a failed poll forgets the resolved port and lets the
    // next one probe again.
    const refreshTick = async () => {
      try {
        await refresh()
      } catch (error) {
        if (!baseURLPinned) baseURLKnown = false
        log(`discovery failed at ${baseURL}: ${error}`)
      }
    }

    try {
      await refresh()
    } catch (error) {
      if (!baseURLPinned) baseURLKnown = false
      log(`initial discovery failed at ${baseURL}: ${error}`)
    }

    // Force one registry read so the transform runs even when nothing changed.
    try {
      await ctx.model.list()
    } catch (error) {
      log(`could not read the model registry: ${error}`)
    }

    const timer = setInterval(() => void refreshTick(), refreshMs)

    log(
      `watching ${baseURL}${baseURLPinned ? " (pinned)" : " (auto port)"} every ${refreshMs} ms ` +
        `(models on "${host}")`,
    )

    return () => {
      clearInterval(timer)
      void registration.dispose()
    }
  },
}
