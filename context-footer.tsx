import type { Plugin } from "@opencode/plugin/tui"
import { createMemo, createSignal, Show } from "solid-js"
import { Antigravity, type Work } from "./rpc"
import { contextUsageKey, readContextUsage, type ContextUsage } from "./turn-metadata"

// Match OpenCode's prompt footer format for the context counts reported by ACP.
function formatContextUsage({ used, size }: ContextUsage) {
  const tokens = used >= 999_950
    ? `${(used / 1_000_000).toFixed(1)}M`
    : used >= 1_000
      ? `${(used / 1_000).toFixed(1)}K`
      : String(used)
  return `${tokens} (${Math.round((used / size) * 100)}%)`
}

const finishedStatuses = new Set(["done", "completed", "skipped", "failed"])

function formatSteps(steps: Work[] | undefined) {
  if (!steps?.length) return
  if (steps.every((step) => finishedStatuses.has(step.status))) return
  const done = steps.filter((step) => step.status === "done" || step.status === "completed").length
  const failed = steps.filter((step) => step.status === "failed").length
  const current = steps.find((step) => step.status === "in_progress")
  const title = current?.title
    ? current.title.length > 28 ? `${current.title.slice(0, 27).trimEnd()}…` : current.title
    : undefined
  return `${done}/${steps.length} steps${failed ? ` (${failed} failed)` : ""}${title ? ` · ${title}` : ""}`
}

export function registerContextFooter(ctx: Plugin.Context, providerID: string) {
  const [stepsBySession, setStepsBySession] = createSignal<Record<string, Work[]>>({})
  const offSteps = ctx.client.rpc(Antigravity).events.on("steps", (event) => {
    const data = event.data as { sessionID?: string; steps?: Work[] }
    if (!data?.sessionID || !Array.isArray(data.steps)) return
    setStepsBySession((prev) => ({ ...prev, [data.sessionID!]: data.steps! }))
  })

  ctx.ui.slot({
    append: "prompt.footer.status",
    render: (props) => {
      const label = createMemo(() => {
        if (!props.sessionID || props.mode !== "normal" || !props.showDetails) return
        const selected = ctx.ui.model.current()
        if (selected?.providerID !== providerID) return
        const stepLabel = formatSteps(stepsBySession()[props.sessionID])
        let contextLabel: string | undefined
        const messages = ctx.data.session.message.list(props.sessionID)
        const boundary = ctx.data.session.get(props.sessionID)?.revert?.messageID
        const end = boundary ? messages.findIndex((message) => message.id === boundary) : messages.length
        for (let index = end - 1; index >= 0; index--) {
          const message = messages[index]
          if (message.type === "user" && message.text.trim() === "/agy-clear") break
          const compacted = message.type === "compaction" && message.status === "completed"
          if (!compacted && (message.type !== "assistant" || message.time.completed === undefined)) continue
          if (message.model?.providerID !== providerID || message.model.id !== selected.modelID) break
          const usage = readContextUsage(message.native?.[contextUsageKey])
          if (usage) {
            contextLabel = formatContextUsage(usage)
            break
          }
          if (compacted) break
        }
        return [stepLabel, contextLabel].filter(Boolean).join(" · ") || undefined
      })
      return (
        <Show when={label()}>
          {(value) => <text fg={ctx.theme.text.muted} wrapMode="none" flexShrink={0}>{value()}</text>}
        </Show>
      )
    },
  })

  return () => offSteps()
}
