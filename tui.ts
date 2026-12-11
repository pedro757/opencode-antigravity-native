import { Plugin } from "@opencode/plugin/tui"
import type { KeyEvent } from "@opentui/core"
import { registerContextFooter } from "./context-footer"
import { keepModelSelection } from "./model-selection"
import { questionSource, type NativeQuestion } from "./questions"
import { Antigravity, type AgySessionInfo, type AuthMethod, type CommandInfo, type ModeInfo, type Work } from "./rpc"
import { registerTranscriptDiffs } from "./transcript-diffs"

const providerID = "antigravity-acp"
const interactive = "antigravity-acp/interactive"

function hasTag(error: unknown, ...tags: string[]) {
  return typeof error === "object" && error !== null && "_tag" in error &&
    typeof error._tag === "string" && tags.includes(error._tag)
}

function errorText(error: unknown) {
  if (error instanceof Error) return error.message
  if (typeof error === "string") return error
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") return error.message
  return String(error)
}

export default Plugin.define({
  id: "local.antigravity-native",
  setup(ctx) {
    const offFooter = registerContextFooter(ctx, providerID)
    const offDiffs = registerTranscriptDiffs(ctx, providerID)
    keepModelSelection(ctx, providerID)
    const session = ctx.client.session
    const prompt = session.prompt
    type ComposerPrompt = (input: Parameters<typeof prompt>[0] & {
      gate?: Promise<unknown>
      prepare?: () => Promise<unknown>
    }) => ReturnType<typeof prompt>
    const composer = ctx.data.session as typeof ctx.data.session & { prompt?: ComposerPrompt }
    const submit = composer.prompt
    let pending: { text: string; sessionID?: string; forkOf?: string; expires: number } | undefined
    const lifetime = new AbortController()
    const questionSync = new Map<string, Promise<void>>()

    const client = () => ctx.client.rpc(Antigravity)
    const request = () => ({ location: ctx.location })
    const status = async (sessionID: string) => await client().status({ sessionID }, request()) as {
      steps: Work[]; agents: Work[]; replies: string[]; mode?: string; fullAccess?: boolean
    }
    const sessionID = () => {
      const route = ctx.ui.router.current()
      return route.type === "session" ? route.sessionID : undefined
    }
    const ensureSession = async () => {
      const existing = sessionID()
      if (existing) return existing
      const created = await session.create({})
      ctx.ui.router.navigate({ type: "session", sessionID: created.id })
      return created.id
    }
    const syncQuestions = (location = ctx.location) => {
      const key = location?.directory ?? ""
      const previous = questionSync.get(key) ?? Promise.resolve()
      const next = previous.catch(() => {}).then(async () => {
        const { signal } = lifetime
        if (signal.aborted || location?.workspaceID) return
        // The server plugin SDK does not expose form creation. Register its
        // pending questions through the TUI's authenticated session client.
        const { data: forms } = await ctx.client.form.list({ location }, { signal })
        const { questions } = await client().questions({}, { location, signal }) as { questions: NativeQuestion[] }
        const pending = new Set(questions.map(({ id }) => id))
        const existing = new Set(forms.map(({ id }) => id))
        for (const form of forms) {
          if (form.metadata?.source !== questionSource || pending.has(form.id)) continue
          await session.form.cancel({ sessionID: form.sessionID, formID: form.id }, { signal }).catch((error) => {
            if (!hasTag(error, "FormAlreadySettledError", "FormNotFoundError", "SessionNotFoundError")) throw error
          })
        }
        for (const question of questions) {
          if (existing.has(question.id)) continue
          await session.form.create(question, { signal }).catch((error) => {
            if (!hasTag(error, "ConflictError", "SessionNotFoundError")) throw error
          })
        }
      })
      questionSync.set(key, next)
      return next.finally(() => { if (questionSync.get(key) === next) questionSync.delete(key) })
    }
    const off = client().events.on("question", async (event) => {
      await syncQuestions(event.location).catch(() => {
        if (!lifetime.signal.aborted)
          ctx.ui.toast.show({ title: "Antigravity question", message: "Could not sync questions. Retry with /agy-answer.", variant: "error" })
      })
    })
    const syncCurrent = () => {
      const id = sessionID()
      const location = id ? ctx.data.session.get(id)?.location : undefined
      return syncQuestions(location)
    }
    const offConnected = ctx.data.on("server.connected", () => { void syncCurrent().catch(() => {}) })
    void syncCurrent().catch(() => {})
    const offBackground = client().events.on("background", (event) => {
      const data = event.data as { sessionID: string }
      ctx.ui.toast.show({ title: "Antigravity background reply", message: "Open /agy-work to read it.", sessionID: data.sessionID })
    })
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "antigravity.answer", title: "Answer Antigravity", slash: { name: "agy-answer" }, palette: true,
          run: syncCurrent,
        },
        {
          id: "antigravity.work", title: "Show Antigravity work", slash: { name: "agy-work" }, palette: true,
          async run() {
            const id = sessionID()
            if (!id) return
            const { steps, agents, replies } = await status(id)
            const entries = [
              ...steps.map((step) => ({ title: step.title, description: step.status, value: { text: step.status } })),
              ...agents.map((agent) => ({
                title: agent.title, description: agent.status,
                value: { text: agent.updates?.join("\n\n") ?? agent.status, child: agent.child },
              })),
              ...replies.map((reply, index) => ({
                title: `Background reply ${index + 1}`, description: reply.slice(0, 140), value: { text: reply },
              })),
            ]
            if (!entries.length) {
              await ctx.ui.dialog.alert({ title: "Antigravity work", message: "No Antigravity activity." })
              return
            }
            const detail = await ctx.ui.dialog.select<{ text: string; child?: string }>({ title: "Antigravity work", options: entries })
            if (!detail) return
            const result = detail.child ? await client().child({ sessionID: id, id: detail.child }, request()) as { text: string } : undefined
            await ctx.ui.dialog.alert({
              title: "Antigravity activity", message: [detail.text, result?.text].filter(Boolean).join("\n\n"),
            })
          },
        },
        {
          id: "antigravity.stop", title: "Stop Antigravity background work", slash: { name: "agy-stop" }, palette: true,
          async run() {
            const id = sessionID()
            if (id) await client().stop({ sessionID: id }, request())
          },
        },
        {
          id: "antigravity.usage", title: "Show Antigravity quota usage", slash: { name: "agy-usage" }, palette: true,
          async run() {
            try {
              const result = await client().usage({}, request()) as { ok?: boolean; text?: string }
              await ctx.ui.dialog.alert({
                title: "Antigravity usage",
                message: result.text || "No quota information available.",
              })
            } catch (error) {
              await ctx.ui.dialog.alert({ title: "Antigravity usage", message: errorText(error) })
            }
          },
        },
        {
          id: "antigravity.mode", title: "Switch Antigravity execution mode", slash: { name: "agy-mode" }, palette: true,
          async run() {
            const id = sessionID()
            if (!id) {
              await ctx.ui.dialog.alert({ title: "Antigravity mode", message: "Open a session first to set its Antigravity mode." })
              return
            }
            const info = await client().modes({ sessionID: id }, request()) as {
              current: string
              fullAccess: boolean
              globalFullAccess: boolean
              available: ModeInfo[]
            }
            const choices = [
              ...info.available.map((mode) => ({
                title: `${mode.name}${!info.fullAccess && info.current === mode.value ? " (current)" : ""}`,
                description: mode.description || `Sandboxed ${mode.value} mode`,
                value: mode.value,
              })),
              ...(info.globalFullAccess ? [{
                title: `Full access${info.fullAccess ? " (current)" : ""}`,
                description: "Bypass approvals and terminal sandbox (from fullAccess: true).",
                value: "full-access",
              }] : []),
            ]
            const picked = await ctx.ui.dialog.select<string>({
              title: "Antigravity mode (Plan agent always uses Plan)",
              options: choices,
            })
            if (!picked) return
            const updated = await client().setMode({ sessionID: id, mode: picked }, request()) as { ok: boolean; message?: string }
            ctx.ui.toast.show({
              title: "Antigravity mode",
              message: updated.message || `Mode set to ${picked}.`,
              variant: updated.ok ? "success" : "error",
              sessionID: id,
            })
          },
        },
        {
          id: "antigravity.cmd", title: "Run Antigravity command or skill", slash: { name: "agy-cmd" }, palette: true,
          async run() {
            const id = sessionID()
            const { commands } = await client().commands({ ...(id ? { sessionID: id } : {}) }, request()) as { commands: CommandInfo[] }
            if (!commands.length) {
              await ctx.ui.dialog.alert({
                title: "Antigravity commands",
                message: "No Antigravity slash commands or skills were advertised yet. Start a session or /reload.",
              })
              return
            }
            const chosen = await ctx.ui.dialog.select<CommandInfo>({
              title: "Antigravity commands & skills",
              options: commands.map((command) => ({
                title: `/${command.name}`,
                description: command.description?.slice(0, 140) || "",
                value: command,
              })),
            })
            if (!chosen) return
            const args = await ctx.ui.dialog.prompt({
              title: `/${chosen.name}`,
              placeholder: "Optional arguments (leave empty to run as-is)",
            })
            if (args === undefined || args === null) return
            const targetID = await ensureSession()
            const trimmed = args.trim()
            const text = trimmed ? `/${chosen.name} ${trimmed}` : `/${chosen.name}`
            await prompt({ sessionID: targetID, text, metadata: { [interactive]: true } })
          },
        },
        {
          id: "antigravity.attach", title: "Attach existing Antigravity conversation", slash: { name: "agy-attach" }, palette: true,
          async run() {
            try {
              const listed = await client().sessions({}, request()) as {
                supported?: boolean; cwd?: string; sessions: AgySessionInfo[]
              }
              if (listed.supported === false) {
                await ctx.ui.dialog.alert({ title: "Attach Antigravity conversation", message: "This Antigravity version does not support listing conversations." })
                return
              }
              if (!listed.sessions.length) {
                await ctx.ui.dialog.alert({ title: "Attach Antigravity conversation", message: "No saved Antigravity CLI conversations found." })
                return
              }
              const picked = await ctx.ui.dialog.select<AgySessionInfo>({
                title: "Attach Antigravity conversation",
                options: listed.sessions.map((item) => ({
                  title: item.title || item.sessionId.slice(0, 8),
                  description: [
                    item.cwd === listed.cwd ? "this directory" : item.cwd,
                    item.updatedAt?.replace("T", " ").replace(/Z$/, ""),
                    item.sessionId.slice(0, 8),
                  ].filter(Boolean).join(" · "),
                  value: item,
                })),
              })
              if (!picked) return
              const targetID = await ensureSession()
              const attached = await client().attach({ sessionID: targetID, acpSessionId: picked.sessionId }, request()) as {
                ok: boolean; message?: string
              }
              if (attached.ok && picked.title && !ctx.data.session.get(targetID)?.title) {
                await session.update({ sessionID: targetID, title: picked.title }).catch(() => {})
              }
              ctx.ui.toast.show({
                title: "Antigravity attach",
                message: attached.message || (attached.ok ? "Attached conversation." : "Could not attach conversation."),
                variant: attached.ok ? "success" : "error",
                sessionID: targetID,
              })
            } catch (error) {
              await ctx.ui.dialog.alert({ title: "Attach Antigravity conversation", message: errorText(error) })
            }
          },
        },
        {
          id: "antigravity.auth", title: "Antigravity authentication", slash: { name: "agy-auth" }, palette: true,
          async run() {
            const info = await client().auth({ action: "status" }, request()) as {
              ok: boolean; message: string; canLogout?: boolean; methods?: AuthMethod[]
            }
            const methodsText = info.methods?.length
              ? `\n\nSupported methods:\n${info.methods.map((m) => `• ${m.name} (${m.id})`).join("\n")}`
              : ""
            if (!info.canLogout) {
              await ctx.ui.dialog.alert({ title: "Antigravity auth", message: `${info.message}${methodsText}` })
              return
            }
            const action = await ctx.ui.dialog.select<string>({
              title: "Antigravity authentication",
              options: [
                { title: "Show auth status & SSH login command", description: "View connected sign-in methods", value: "status" },
                { title: "Sign out (ACP logout)", description: "Clear cached Antigravity credentials", value: "logout" },
              ],
            })
            if (!action) return
            if (action === "status") {
              await ctx.ui.dialog.alert({ title: "Antigravity auth", message: `${info.message}${methodsText}` })
              return
            }
            const confirmed = await ctx.ui.dialog.confirm({
              title: "Sign out of Antigravity",
              message: "Sign out of your cached Antigravity session? You will need to run `agy` or `agy acp --login` to sign back in.",
              label: { confirm: "Sign out" },
            })
            if (!confirmed) return
            const result = await client().auth({ action: "logout" }, request()) as { ok: boolean; message: string }
            await ctx.ui.dialog.alert({ title: "Antigravity auth", message: result.message })
          },
        },
      ],
    }))

    // The native composer supplies its model-commit callback here, after expanding
    // paste chips and collecting attachments. Keep its optimistic submission path.
    const forwardComposer: ComposerPrompt | undefined = submit && ((input) => {
      if (!input.prepare || ctx.ui.model.current()?.providerID !== providerID) return submit(input)
      return submit({ ...input, metadata: { ...input.metadata, [interactive]: true } })
    })
    if (forwardComposer) composer.prompt = forwardComposer

    // Side-chat commands submit to their new fork through the SDK directly.
    // Older TUIs without the composer hook also use this request match.
    const forward: typeof prompt = (input, options) => {
      const key = pending
      if (
        (key && key.expires >= Date.now() && key.text === input.text &&
          (key.forkOf ? ctx.data.session.get(input.sessionID)?.fork?.sessionID === key.forkOf
            : !key.sessionID || key.sessionID === input.sessionID)) ||
        (!submit && input.delivery === "queue" && ctx.ui.model.current()?.providerID === providerID)
      ) {
        pending = undefined
        return prompt({ ...input, metadata: { ...input.metadata, [interactive]: true } }, options)
      }
      return prompt(input, options)
    }
    session.prompt = forward

    const enter = (event: KeyEvent) => {
      if (event.name !== "return" && event.name !== "enter") return
      pending = undefined
      if (event.ctrl || event.meta || event.shift || event.option || event.super || event.defaultPrevented) return
      const route = ctx.ui.router.current()
      if (route.type !== "home" && route.type !== "session") return
      if (ctx.ui.model.current()?.providerID !== providerID) return
      const editor = ctx.renderer.currentFocusedRenderable as
        | { plainText?: string; getClipboardText?: (text: string) => string }
        | null | undefined
      if (typeof editor?.getClipboardText !== "function" || editor.plainText === undefined) return
      const origin = route.type === "session" ? route.sessionID : undefined
      const text = editor.getClipboardText(editor.plainText)
      const sideQuestion = origin && /^\/(?:side|btw)\s+(.+)\s*$/s.exec(text)?.[1]?.trim()
      if (submit && !sideQuestion) return
      pending = {
        text: sideQuestion || text,
        sessionID: sideQuestion ? undefined : origin,
        forkOf: sideQuestion ? origin : undefined,
        expires: Date.now() + 10_000,
      }
    }
    ctx.renderer.keyInput.prependListener("keypress", enter)

    return () => {
      lifetime.abort()
      offFooter()
      offDiffs()
      off()
      offConnected()
      offBackground()
      pending = undefined
      ctx.renderer.keyInput.off("keypress", enter)
      if (submit && composer.prompt === forwardComposer) composer.prompt = submit
      if (session.prompt === forward) session.prompt = prompt
    }
  },
})
