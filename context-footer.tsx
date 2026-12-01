import type { Plugin } from "@opencode/plugin/tui"
import { createMemo, Show } from "solid-js"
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

export function registerContextFooter(ctx: Plugin.Context, providerID: string) {
  ctx.ui.slot({
    append: "prompt.footer.status",
    render: (props) => {
      const label = createMemo(() => {
        if (!props.sessionID || props.mode !== "normal" || !props.showDetails) return
        const selected = ctx.ui.model.current()
        if (selected?.providerID !== providerID) return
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
          if (usage) return formatContextUsage(usage)
          if (compacted) break
        }
      })
      return (
        <Show when={label()}>
          {(value) => <text fg={ctx.theme.text.muted} wrapMode="none" flexShrink={0}>{value()}</text>}
        </Show>
      )
    },
  })
}
