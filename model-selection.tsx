import type { Plugin } from "@opencode/plugin/tui"
import { createEffect, getOwner, untrack } from "solid-js"

type Selection = NonNullable<ReturnType<Plugin.Context["ui"]["model"]["current"]>>
type LocationInfo = Awaited<ReturnType<Plugin.Context["client"]["location"]["get"]>>

type Composer = {
  agent: { current(): { id: string } | undefined }
  model: {
    readonly catalogReady: boolean
    available(selection: Selection): boolean
    set(selection: Selection): void
    trackSessionCommit: unknown
  }
}

function isComposer(value: unknown): value is Composer {
  const context = value as Composer | undefined
  return typeof context?.agent?.current === "function" &&
    typeof context.model?.available === "function" &&
    typeof context.model.set === "function" &&
    "catalogReady" in context.model &&
    typeof context.model.trackSessionCommit === "function"
}

export function keepAntigravityModel(ctx: Plugin.Context, providerID: string) {
  ctx.ui.slot({
    append: "app",
    render() {
      // OpenCode 2.4 exposes the variant setter but not the composer model setter.
      // Find the native composer context so changes remain ordinary TUI drafts.
      const contexts = getOwner()?.context
      const composer = contexts && Object.getOwnPropertySymbols(contexts)
        .map((key) => contexts[key])
        .find(isComposer)
      if (!composer) return null

      let previous: {
        projectID: string
        directory: string
        sessionID?: string
        agent: string
        model?: Selection
      } | undefined
      let restore: Selection | undefined
      createEffect(() => {
        const route = ctx.ui.router.current()
        if (route.type !== "home" && route.type !== "session") {
          previous = undefined
          restore = undefined
          return
        }
        const location = ctx.location as LocationInfo | undefined
        const agent = composer.agent.current()?.id
        if (!location?.project || !agent) return
        const sessionID = route.type === "session" ? route.sessionID : undefined
        const projectID = location.project.id
        const directory = location.directory
        const model = ctx.ui.model.current()
        if (previous && (sessionID !== previous.sessionID || directory !== previous.directory || agent !== previous.agent)) {
          const sameSession = sessionID !== undefined && sessionID === previous.sessionID
          // Selecting a worktree can also open a fresh composer in the same project.
          const sameProjectHome = sessionID === undefined && projectID === previous.projectID
          restore = (sameSession || sameProjectHome) && previous.model?.providerID === providerID
            ? previous.model
            : undefined
        }
        previous = { projectID, directory, agent, sessionID, model: restore ?? model }
        if (!restore || !composer.model.catalogReady) return
        const selected = restore
        restore = undefined
        if (!composer.model.available(selected)) {
          previous.model = model
          return
        }
        untrack(() => {
          if (model?.providerID !== selected.providerID || model.modelID !== selected.modelID)
            composer.model.set(selected)
          const current = ctx.ui.model.current()
          if (current?.providerID === selected.providerID && current.modelID === selected.modelID &&
            current.variant !== selected.variant)
            ctx.ui.model.variant.set(selected.variant)
          if (previous) previous.model = ctx.ui.model.current()
        })
      })
      return null
    },
  })
}
