import type { SessionMessageAssistantTool } from "@opencode/client"
import type { Plugin } from "@opencode/plugin/tui"
import { editFiles } from "./edit-diffs"

const editNames = new Set(["edit", "edit_file", "write", "write_file", "patch", "apply_patch"])

export function registerTranscriptDiffs(ctx: Plugin.Context, providerID: string) {
  const messages = ctx.data.session.message
  const get = messages.get
  const cache = new WeakMap<SessionMessageAssistantTool["state"], {
    source: string
    part: SessionMessageAssistantTool
  }>()

  // Hosted tool results carry content, but don't populate the native renderer's
  // metadata.files. Adapt the TUI's message lookup without changing saved results.
  const withDiffs: typeof get = (sessionID, messageID) => {
    const message = get.call(messages, sessionID, messageID)
    if (message?.type !== "assistant" || message.model.providerID !== providerID) return message
    let content: typeof message.content | undefined
    message.content.forEach((part, index) => {
      if (part.type !== "tool" || !part.executed || !editNames.has(part.name) || part.state.status !== "completed") return
      if (Array.isArray(part.state.metadata?.files) && part.state.metadata.files.length) return
      const result = part.state.content?.[0]
      if (result?.type !== "text") return

      const cached = cache.get(part.state)
      let decorated: SessionMessageAssistantTool
      if (cached?.source === result.text) {
        decorated = cached.part
      } else {
        const files = editFiles(result.text)
        const create = files.length === 1 && files[0].type === "add" && part.name === "write"
        decorated = files.length && !create ? {
          ...part,
          name: files.length === 1 ? "edit" : "patch",
          state: { ...part.state, metadata: { ...part.state.metadata, files } },
        } : part
        cache.set(part.state, { source: result.text, part: decorated })
      }
      if (decorated === part) return
      content ??= [...message.content]
      content[index] = decorated
    })
    return content ? { ...message, content } : message
  }

  messages.get = withDiffs
  return () => { if (messages.get === withDiffs) messages.get = get }
}
