import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { createInterface } from "node:readline"

type Response = { result?: unknown; error?: { code?: number; message?: string } }
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> }

export type LaunchOptions = {
  fullAccess?: boolean
  additionalDirectories?: string[]
}

export type CliResult = {
  code: number | null
  stdout: string
  stderr: string
}

export type UsageBucket = {
  id?: string
  name?: string
  description?: string
  window?: string
  remaining_fraction?: number
  reset_time?: string
}

export type UsageGroup = {
  name?: string
  description?: string
  buckets?: UsageBucket[]
}

export type UsageReport = {
  ok: boolean
  text: string
  groups?: UsageGroup[]
}

export function agyCommand() {
  return process.env.OPENCODE_ANTIGRAVITY_PATH || "agy"
}

export function runAgy(args: string[], cwd: string, timeout = 15_000): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(agyCommand(), args, { cwd, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    let settled = false
    const done = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    const timer = timeout > 0
      ? setTimeout(() => {
          child.kill()
          done(() => reject(new Error(`agy ${args[0] ?? ""} timed out.`)))
        }, timeout)
      : undefined
    timer?.unref()
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => { stdout += chunk })
    child.stderr.on("data", (chunk: string) => { stderr += chunk })
    child.on("error", (error) => done(() => reject(error)))
    child.once("close", (code) => done(() => resolve({ code, stdout, stderr })))
  })
}

export async function cleanConversations(cwd: string, ids: string[]): Promise<void> {
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))]
  if (!unique.length) return
  await runAgy(["conversations", "clean", "--yes", ...unique], cwd, 10_000).catch(() => {})
}

function formatReset(resetTime?: string, description?: string) {
  if (description) {
    const match = /refresh(?:es)? in ([^.]+)\.?/i.exec(description)
    if (match?.[1]) return `resets in ${match[1].trim()}`
  }
  if (!resetTime || resetTime.startsWith("1970-01-01")) return ""
  const target = Date.parse(resetTime)
  if (!Number.isFinite(target)) return ""
  const seconds = Math.max(0, Math.round((target - Date.now()) / 1000))
  if (seconds < 60) return "resets soon"
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const parts = [
    ...(days > 0 ? [`${days}d`] : []),
    ...(hours > 0 ? [`${hours}h`] : []),
    ...(minutes > 0 ? [`${minutes}m`] : []),
  ]
  return parts.length ? `resets in ${parts.join(" ")}` : ""
}

export async function fetchUsage(cwd: string): Promise<UsageReport> {
  const result = await runAgy(["usage", "--json"], cwd, 15_000)
  const raw = result.stdout.trim()
  const err = result.stderr.trim()
  if (result.code === 2) {
    return {
      ok: false,
      text: raw || err || "Account quota is unavailable for this authentication method (for example, GEMINI_API_KEY).",
    }
  }
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as {
        status?: string
        error?: string
        response?: string
        command?: { data?: { description?: string; groups?: UsageGroup[] } }
      }
      const groups = parsed.command?.data?.groups
      if (Array.isArray(groups) && groups.length) {
        const lines: string[] = []
        for (const group of groups) {
          lines.push(group.name || "Models")
          if (group.description) lines.push(`  ${group.description}`)
          for (const bucket of group.buckets ?? []) {
            const pct = typeof bucket.remaining_fraction === "number"
              ? `${Math.round(bucket.remaining_fraction * 100)}%`
              : "unknown"
            const reset = formatReset(bucket.reset_time, bucket.description)
            lines.push(`  • ${bucket.name || bucket.window || "Quota"}: ${pct}${reset ? ` (${reset})` : ""}`)
          }
          lines.push("")
        }
        return { ok: true, text: lines.join("\n").trim(), groups }
      }
      if (typeof parsed.response === "string" && parsed.response.trim()) {
        return { ok: parsed.status !== "ERROR", text: parsed.response.trim() }
      }
      if (typeof parsed.error === "string" && parsed.error.trim()) {
        return { ok: false, text: parsed.error.trim() }
      }
    } catch {
      if (result.code === 0) return { ok: true, text: raw }
    }
  }
  if (result.code !== 0) {
    const combined = err || raw
    if (/unknown command|flag provided but not defined/i.test(combined)) {
      return { ok: false, text: "This Antigravity CLI version does not support `agy usage` (requires 1.5.22+)." }
    }
    return { ok: false, text: combined || `agy usage exited with status ${result.code ?? "unknown"}.` }
  }
  return { ok: true, text: "No quota data returned." }
}

export class AcpError extends Error {
  readonly code?: number
  constructor(message: string, code?: number) {
    super(message)
    this.code = code
  }
}

export class Acp {
  #next = 0
  #pending = new Map<number, Pending>()
  #closed = false
  readonly child: ChildProcessWithoutNullStreams
  readonly #handle: (method: string, params: any) => unknown
  readonly #onClose: (error: Error) => void

  constructor(
    child: ChildProcessWithoutNullStreams,
    handle: (method: string, params: any) => unknown,
    onClose: (error: Error) => void,
  ) {
    this.child = child
    this.#handle = handle
    this.#onClose = onClose
    const reader = createInterface({ input: child.stdout })
    reader.on("line", (line) => this.#read(line))
    child.stderr.resume()
    const fail = (error: Error) => {
      this.#finish(error)
      child.kill()
    }
    child.on("error", fail)
    child.stdin.on("error", fail)
    child.stdout.on("error", fail)
    child.once("close", (code, signal) => {
      reader.close()
      this.#finish(new Error(`Antigravity exited (${signal ?? code ?? "unknown status"}).`))
    })
  }

  static launch(
    cwd: string,
    options: boolean | LaunchOptions,
    handle: (method: string, params: any) => unknown,
    onClose: (error: Error) => void,
  ) {
    const normalized: LaunchOptions = typeof options === "boolean" ? { fullAccess: options } : options
    const args = ["acp", normalized.fullAccess ? "--dangerously-skip-permissions" : "--sandbox"]
    for (const dir of normalized.additionalDirectories ?? []) {
      if (dir.trim()) args.push("--add-dir", dir.trim())
    }
    return new Acp(
      spawn(agyCommand(), args, { cwd, stdio: "pipe" }),
      handle,
      onClose,
    )
  }

  request<T>(method: string, params: object, timeout = 30_000): Promise<T> {
    if (this.#closed) return Promise.reject(new Error("Antigravity is disconnected."))
    const id = ++this.#next
    return new Promise<unknown>((resolve, reject) => {
      const timer = timeout > 0 ? setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`${method} timed out.`))
      }, timeout) : undefined
      this.#pending.set(id, { resolve, reject, timer })
      this.#write({ id, method, params })
    }) as Promise<T>
  }

  notify(method: string, params: object) {
    this.#write({ method, params })
  }

  close() {
    this.#finish(new Error("Antigravity session closed."))
    this.child.stdin.end()
    const child = this.child
    const timer = setTimeout(() => child.kill(), 1500)
    timer.unref()
    child.once("close", () => clearTimeout(timer))
  }

  #finish(error: Error) {
    if (this.#closed) return
    this.#closed = true
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.#pending.clear()
    this.#onClose(error)
  }

  #write(message: object) {
    if (!this.#closed) this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  }

  #read(line: string) {
    if (!line.trim()) return
    let message: Response & { jsonrpc?: string; id?: number | string | null; method?: string; params?: unknown }
    try {
      message = JSON.parse(line)
    } catch {
      this.#finish(new Error("Antigravity sent invalid JSON on its ACP connection."))
      this.child.kill()
      return
    }
    if (!message || message.jsonrpc !== "2.0") return
    if (typeof message.method === "string") {
      const { method, id, params } = message
      void Promise.resolve().then(() => this.#handle(method, params)).then(
        (result) => { if (id != null) this.#write({ id, result: result ?? null }) },
        (error) => {
          if (id != null) this.#write({ id, error: {
            code: error instanceof AcpError ? error.code ?? -32603 : -32603,
            message: error instanceof Error ? error.message : "Client request failed.",
          } })
        },
      )
      return
    }
    if (typeof message.id !== "number") return
    const pending = this.#pending.get(message.id)
    if (!pending) return
    this.#pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.error) pending.reject(new AcpError(message.error.message || "ACP request failed.", message.error.code))
    else pending.resolve(message.result)
  }
}
