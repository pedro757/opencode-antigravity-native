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

export function keepModelSelection(ctx: Plugin.Context, providerID: string) {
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
        homeDirectory?: string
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
        // The router changes before OpenCode switches the catalog to the destination.
        const homeDirectory = route.type === "home"
          ? (route as { location?: { directory: string } }).location?.directory ?? ctx.data.location.default().directory
          : undefined
        if (homeDirectory && homeDirectory !== previous?.homeDirectory && homeDirectory !== directory) return
        if (sessionID && ctx.data.session.get(sessionID)?.location.directory !== directory) return
        const model = ctx.ui.model.current()
        if (previous) {
          const sessionChanged = sessionID !== previous.sessionID
          const directoryChanged = directory !== previous.directory
          const agentChanged = agent !== previous.agent
          if (sessionChanged || directoryChanged || agentChanged) {
            // A worktree change can move the current session or open a fresh composer in the same project.
            const sameSession = sessionID !== undefined && !sessionChanged
            const sameProjectHome = sessionID === undefined && projectID === previous.projectID
            const keepModel = directoryChanged || (agentChanged && previous.model?.providerID === providerID)
            restore = (sameSession || sameProjectHome) && keepModel ? previous.model : undefined
          }
        }
        previous = { projectID, directory, homeDirectory, agent, sessionID, model: restore ?? model }
        if (!restore || !composer.model.catalogReady) return
        const selected = restore
        restore = undefined
        if (!composer.model.available(selected)) {
          previous.model = model
          return
        }
        untrack(() => {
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
