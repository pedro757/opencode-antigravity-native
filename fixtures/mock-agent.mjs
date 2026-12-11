#!/usr/bin/env node
import { appendFileSync } from "node:fs"
import { createInterface } from "node:readline"

// Handle non-ACP CLI subcommands used by the plugin (agy usage --json, agy conversations clean --yes <id>).
if (process.argv[2] === "usage") {
  process.stdout.write(JSON.stringify({
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            description: "Models within this group: Gemini test, Gemini other",
            buckets: [
              { id: "gemini-5h", name: "Five Hour Limit Remaining", description: "It will fully refresh in 45 minutes.", window: "5h", remaining_fraction: 0.78 },
              { id: "gemini-weekly", name: "Weekly Limit Remaining", description: "It will fully refresh in 3 days, 2 hours.", window: "weekly", remaining_fraction: 0.53 },
            ],
          },
        ],
      },
    },
  }) + "\n")
  process.exit(0)
}
if (process.argv[2] === "conversations" && process.argv[3] === "clean") {
  if (process.env.AGY_MOCK_CLEAN_LOG) {
    const ids = process.argv.slice(4).filter((arg) => !arg.startsWith("-"))
    appendFileSync(process.env.AGY_MOCK_CLEAN_LOG, ids.join("\n") + "\n")
  }
  process.exit(0)
}

const fullAccess = process.argv.includes("--dangerously-skip-permissions")
const exerciseFeatures = process.env.AGY_MOCK_FEATURES === "1"
const exerciseUpgrades = process.env.AGY_MOCK_UPGRADES === "1"
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
const configOptions = [
  { id: "model", category: "model", type: "select", currentValue: "gemini-test", options: [
    { value: "gemini-test", name: "Gemini test" },
    { value: "gemini-other", name: "Gemini other" },
    { value: "third-party", name: "Third-party model" },
    { value: "fixed-effort", name: "Fixed effort model" },
  ] },
  { id: "thought_level", category: "thought_level", type: "select", currentValue: "low", options: [
    { value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "xhigh", name: "Extra High" },
  ] },
  { id: "mode", category: "mode", type: "select", currentValue: "default", options: [
    { value: "default", name: "Default", description: "Ask before edits and commands." },
    { value: "accept-edits", name: "Accept edits", description: "Approve workspace edits without asking." },
    { value: "auto", name: "Auto", description: "Approve edits and safe commands automatically." },
    { value: "plan", name: "Plan", description: "Plan carefully before executing a task." },
  ] },
]
let approvalFor
let slow
let questionFor
let urlQuestionFor
let firstFeatureSession
let compactedSession
let freshFeatureSession
let rewindFeatureSession
let vanishedOnce = false
let lastNewParams
const sessionId = fullAccess ? "unrestricted-test" : "test"
let currentSession = sessionId
let sessionCount = 0
let forkSource
const forkSessions = new Set()
const nativeForkSessions = new Set()
const variantSessions = new Map()
const update = (update) => send({ method: "session/update", params: { sessionId: currentSession, update } })
const chunk = (sessionUpdate, text) => update({ sessionUpdate, content: { type: "text", text } })
const result = (id, value) => send({ id, result: value })
const error = (id, code, message) => send({ id, error: { code, message } })
const rl = createInterface({ input: process.stdin })
rl.on("line", (line) => {
  const { id, method, params, result: reply } = JSON.parse(line)
  switch (method) {
    case "initialize":
      return result(id, {
        protocolVersion: 1,
        ...(exerciseFeatures || exerciseUpgrades ? { agentInfo: { name: "Mock Antigravity", version: "1.5.24" } } : {}),
        agentCapabilities: {
          loadSession: true, promptCapabilities: { image: true, embeddedContext: true },
          sessionCapabilities: {
            list: {}, close: {}, resume: {},
            ...(exerciseUpgrades ? { fork: {}, additionalDirectories: {} } : {}),
          },
          ...(exerciseUpgrades ? {
            auth: { logout: {} },
            _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
          } : {}),
        },
        ...(exerciseUpgrades ? {
          authMethods: [
            { id: "oauth-personal", name: "Log in with Google" },
            { id: "gemini-api-key", name: "Gemini API key" },
          ],
        } : {}),
      })
    case "session/new":
    case "session/load":
    case "session/resume":
    case "session/fork":
      if ("systemPrompt" in params || params.mcpServers.length) throw Error("Expected a thin client")
      if (method === "session/new") lastNewParams = params
      if (method === "session/fork") {
        currentSession = `forked-${++sessionCount}`
        nativeForkSessions.add(currentSession)
      } else {
        currentSession = params.sessionId ?? (sessionCount++ === 0 ? sessionId : `${sessionId}-${sessionCount}`)
      }
      configOptions[0].currentValue = "gemini-test"
      configOptions[1].currentValue = "low"
      configOptions[1].options = [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "xhigh", name: "Extra High" }]
      configOptions[2].currentValue = "default"
      if (method === "session/load") {
        chunk("user_message_chunk", "Old question")
        chunk("agent_message_chunk", exerciseFeatures && params.sessionId === "mock-child-session"
          ? "Read-only child transcript" : "Old answer")
      }
      if (exerciseFeatures || exerciseUpgrades) {
        update({
          sessionUpdate: "available_commands_update",
          availableCommands: [
            { name: "compact", description: "Compact conversation history" },
            { name: "boost", description: "Invoke the Boost multi-agent orchestrator" },
            { name: "goal", description: "Run until the specified goal is finished" },
          ],
        })
      }
      return result(id, { sessionId: currentSession, configOptions })
    case "session/list":
      return result(id, {
        sessions: [{ sessionId: "old", title: "Old chat", cwd: params.cwd, updatedAt: "2026-12-04T12:00:00Z" }],
      })
    case "session/close":
      return result(id, {})
    case "logout":
      return result(id, {})
    case "session/set_config_option":
      if (exerciseUpgrades && params.sessionId === "vanished-session" && !vanishedOnce) {
        vanishedOnce = true
        return error(id, -32002, "Session not found: vanished-session")
      }
      configOptions.find((option) => option.id === params.configId).currentValue = params.value
      if (params.configId === "model") {
        const levels = {
          "gemini-test": ["low", "high", "xhigh"],
          "gemini-other": ["medium", "high"],
          "third-party": ["extra"],
          "fixed-effort": [],
        }[params.value]
        const thought = configOptions[1]
        if (!levels.includes(thought.currentValue)) thought.currentValue = levels[0] ?? ""
        thought.options = levels.map((value) => ({ value, name: value }))
      }
      return result(id, { configOptions })
    case "session/prompt": {
      currentSession = params.sessionId
      const text = params.prompt[0]?.text
      if (text?.startsWith("Pasted first line")) {
        if (text.trimEnd() !== "Pasted first line\nPasted second line\nPasted third line")
          throw Error("The multiline paste was not forwarded intact")
        chunk("agent_message_chunk", "All pasted lines reached Antigravity")
        return result(id, { stopReason: "end_turn" })
      }
      const image = params.prompt.find((block) => block.type === "image")
      if (image) {
        if (image.mimeType !== "image/png" || Buffer.from(image.data, "base64").subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")
          throw Error("Expected a PNG image in the ACP prompt")
        chunk("agent_message_chunk", "Pasted image reached Antigravity")
        return result(id, { stopReason: "end_turn" })
      }
      if (text === "Check activity summary") {
        update({
          sessionUpdate: "tool_call", toolCallId: "read-fixture", name: "read_file", kind: "read",
          status: "in_progress", rawInput: { Path: "fixture.txt", StartLine: 2, EndLine: 4 },
        })
        update({
          sessionUpdate: "tool_call_update", toolCallId: "read-fixture", title: "Finished reading fixture",
          status: "completed", rawInput: null, rawOutput: "Fixture contents",
        })
        chunk("agent_thought_chunk", "**Checking activity**")
        update({ sessionUpdate: "tool_call_update", toolCallId: "read-fixture", status: "completed" })
        chunk("agent_thought_chunk", "\nThe fixture has been read.")
        update({
          sessionUpdate: "tool_call", toolCallId: "another-read", kind: "read", title: "Read second fixture",
          locations: [{ path: "second.txt" }], status: "completed",
        })
        update({
          sessionUpdate: "tool_call", toolCallId: "command-fixture", name: "run_command", kind: "execute",
          rawInput: { CommandLine: "printf 'example\\n'" }, status: "in_progress",
        })
        update({
          sessionUpdate: "tool_call_update", toolCallId: "command-fixture", status: "completed",
          content: [{ type: "content", content: { type: "text", text: "Antigravity command output" } }],
        })
        update({
          sessionUpdate: "tool_call", toolCallId: "edit-fixture", name: "edit_file", kind: "edit",
          rawInput: { Path: "edited.txt", Target: "before", Replacement: "after" }, status: "in_progress",
        })
        update({
          sessionUpdate: "tool_call_update", toolCallId: "edit-fixture", status: "completed",
          content: [{ type: "diff", path: "edited.txt", oldText: "before", newText: "after" }],
        })
        update({
          sessionUpdate: "tool_call", toolCallId: "write-fixture", name: "write_file", kind: "edit",
          rawInput: { Path: "written.txt", Content: "Fixture file contents" }, status: "completed",
        })
        update({
          sessionUpdate: "tool_call", toolCallId: "delete-fixture", kind: "delete", title: "Delete fixture",
          status: "completed", content: [{ type: "diff", path: "deleted.txt", oldText: "before", newText: "" }],
        })
        update({
          sessionUpdate: "tool_call", toolCallId: "mcp-read-fixture", name: "read", kind: "read",
          rawInput: { path: "remote resource" }, _meta: { is_mcp_tool_call: true }, status: "completed",
        })
        update({
          sessionUpdate: "tool_call", toolCallId: "mcp-edit-fixture", name: "edit", kind: "edit",
          rawInput: { path: "remote resource" }, _meta: { is_mcp_tool_call: true }, status: "completed",
        })
        update({
          sessionUpdate: "tool_call", toolCallId: "generic-fixture", name: "lookup_fixture", kind: "other",
          status: "completed",
        })
        chunk("agent_message_chunk", "Activity summary fixture complete")
        return result(id, { stopReason: "end_turn" })
      }
      if (exerciseUpgrades) {
        if (text?.endsWith("Trigger vanished session")) {
          if (!vanishedOnce) {
            vanishedOnce = true
            return error(id, -32002, `Session not found: ${currentSession}`)
          }
          if (!text.includes("Earlier messages from this OpenCode conversation.")) {
            throw Error("Expected -32002 recovery to rebuild with OpenCode history")
          }
          chunk("agent_message_chunk", "Recovered after -32002")
          return result(id, { stopReason: "end_turn" })
        }
        if (text === "Check native options") {
          const hasAddDirArg = process.argv.includes("--add-dir")
          const hasAddDirParam = Array.isArray(lastNewParams?.additionalDirectories) && lastNewParams.additionalDirectories.length > 0
          const hasAppend = lastNewParams?._meta?.antigravity?.systemPrompt?.append === "OpenCode test append"
          if (!hasAddDirArg || !hasAddDirParam || !hasAppend) {
            throw Error(`Missing native options: arg=${hasAddDirArg} param=${hasAddDirParam} append=${hasAppend}`)
          }
          update({ sessionUpdate: "session_info_update", title: "Native ACP Title" })
          chunk("agent_message_chunk", "Native options verified")
          return result(id, { stopReason: "end_turn" })
        }
        if (text === "Check mode") {
          chunk("agent_message_chunk", `Active ACP mode: ${configOptions[2].currentValue}`)
          return result(id, { stopReason: "end_turn" })
        }
        if (text === "Approve multi diff") {
          approvalFor = id
          send({ id: "permission", method: "session/request_permission", params: {
            sessionId: currentSession,
            toolCall: {
              title: "Edit multi.txt",
              kind: "edit",
              content: [
                { type: "diff", path: "multi.txt", oldText: "alpha-old", newText: "alpha-new" },
                { type: "diff", path: "multi.txt", oldText: "beta-old", newText: "beta-new" },
              ],
            },
            options: [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }],
          } })
          return
        }
        if (text === "Run workflow steps") {
          update({
            sessionUpdate: "tool_call", toolCallId: "steps-live", title: "Run update_steps", status: "completed",
            rawInput: { steps: [
              { title: "Inspect files", status: "done" },
              { title: "Apply patch", status: "in_progress" },
            ] },
          })
          update({
            sessionUpdate: "tool_call", toolCallId: "wf-1", title: "Run run_workflow", status: "in_progress",
            rawInput: { Description: "Parallel module check" },
          })
          update({
            sessionUpdate: "tool_call_update", toolCallId: "wf-1", title: "Run run_workflow", status: "completed",
            rawOutput: "Workflow finished cleanly",
          })
          chunk("agent_message_chunk", "Workflow steps active")
          return result(id, { stopReason: "end_turn" })
        }
        if (text === "Ask url mock") {
          urlQuestionFor = id
          send({ id: "url-question", method: "elicitation/create", params: {
            sessionId: currentSession, mode: "url", message: "Authorize MCP server", url: "https://example.invalid/oauth",
          } })
          return
        }
        if (text === "Native fork prompt") {
          if (!nativeForkSessions.has(currentSession)) throw Error("Expected native ACP session/fork")
          if (text !== "Native fork prompt") throw Error("Native fork should not prepend serialized history")
          chunk("agent_message_chunk", "Native ACP fork succeeded")
          return result(id, { stopReason: "end_turn" })
        }
        if (text === "Check attached session") {
          if (currentSession !== "old") throw Error(`Expected attached session 'old', got ${currentSession}`)
          chunk("agent_message_chunk", "Attached session 'old' answered")
          return result(id, { stopReason: "end_turn" })
        }
        if (text?.startsWith("/boost ")) {
          chunk("agent_message_chunk", `Boost command ran: ${text}`)
          return result(id, { stopReason: "end_turn" })
        }
      }
      if (text?.startsWith("Check variant ")) {
        const variant = configOptions[1].currentValue || "fixed"
        const previous = variantSessions.get(currentSession) ?? 0
        variantSessions.set(currentSession, previous + 1)
        chunk("agent_message_chunk", `ACP variant: ${configOptions[0].currentValue}/${variant} (turn ${previous + 1})`)
        return result(id, { stopReason: "end_turn" })
      }
      if (text?.includes("Check the child wiring")) {
        const expected = text.includes("at low") ? "low" : "high"
        if (configOptions[1].currentValue !== expected)
          throw Error(`The delegated model must use the ${expected} variant`)
      }
      if (exerciseFeatures) {
        if (text?.startsWith("Check attachment")) {
          const resource = params.prompt[1]?.resource
          if (resource?.text !== "Fixture attachment contents\n") throw Error("Attachment was not forwarded")
          chunk("agent_message_chunk", "Attachment reached Antigravity")
          return result(id, { stopReason: "end_turn" })
        }
        if (text === "Ask mock") {
          questionFor = id
          firstFeatureSession = currentSession
          send({ id: "question", method: "elicitation/create", params: {
            sessionId: currentSession, mode: "form", message: "The agent has a question.",
            requestedSchema: { type: "object", properties: {
              q0: { type: "string", title: "Choose the package manager", oneOf: [{ const: "pnpm", title: "pnpm" }] },
              q0_other: { type: "string", title: "Other (optional)" },
            } },
          } })
          return
        }
        if (text === "Ask mock choice" || text === "Dismiss mock choice") {
          const dismiss = text.startsWith("Dismiss")
          send({ id: `${dismiss ? "dismiss" : "pick"}-${id}`, method: "session/request_permission", params: {
            sessionId: currentSession,
            toolCall: { toolCallId: `interaction_${id}`, title: "Choose the test runner" },
            options: [{ optionId: "runner-1", name: "Bun" }],
          } })
          return
        }
        if (text === "Begin steer") {
          slow = id
          chunk("agent_message_chunk", "Steering is ready")
          return
        }
        if (text === "Begin queue") {
          chunk("agent_message_chunk", "Queue is ready")
          setTimeout(() => result(id, { stopReason: "end_turn" }), 1500)
          return
        }
        if (text === "Use native steer") {
          if (!slow) throw Error("A steer must reach ACP before the original prompt returns")
          result(slow, { stopReason: "end_turn" })
          slow = undefined
          chunk("agent_message_chunk", "Native steer reached Antigravity")
          return result(id, { stopReason: "end_turn" })
        }
        if (text === "/compact") {
          if (compactedSession && currentSession !== compactedSession)
            throw Error("Repeated compaction must keep the same native conversation")
          if (!compactedSession) chunk("agent_message_chunk", `Native compaction ran at ${configOptions[1].currentValue}`)
          compactedSession = currentSession
          update({ sessionUpdate: "usage_update", used: 1200, size: 10000 })
          return result(id, { stopReason: "end_turn" })
        }
        if (text?.endsWith("Check compact continuity")) {
          if (currentSession !== compactedSession || text !== "Check compact continuity")
            throw Error("Compaction must keep the native conversation without resending its transcript")
          chunk("agent_message_chunk", "Antigravity continued in the compacted conversation")
          return result(id, { stopReason: "end_turn" })
        }
        if (text === "After clear") {
          if (currentSession === firstFeatureSession) throw Error("Clear must open a new native session")
          freshFeatureSession = currentSession
          chunk("agent_message_chunk", "A fresh Antigravity session answered")
          return result(id, { stopReason: "end_turn" })
        }
        if (text?.endsWith("Check side-chat result")) {
          if (!text.includes("Side chat found the missing fixture.") || text.includes("A fresh Antigravity session answered"))
            throw Error("Expected only the side-chat addition")
          chunk("agent_message_chunk", "Antigravity received the side-chat result")
          return result(id, { stopReason: "end_turn" })
        }
        if (text?.endsWith("Check switched history")) {
          if (currentSession === freshFeatureSession || !text.includes("Other provider answered"))
            throw Error("Provider switch must rebuild with the intervening history")
          chunk("agent_message_chunk", "Antigravity received the intervening history")
          return result(id, { stopReason: "end_turn" })
        }
        if (text === "Launch mock background") {
          const child = { toolCallId: "native-child", title: "Run invoke_subagent" }
          const owner = currentSession
          update({ ...child, sessionUpdate: "tool_call", status: "in_progress", rawInput: { Prompt: "Check the fixture" } })
          chunk("agent_message_chunk", "Native child was launched")
          result(id, { stopReason: "end_turn" })
          setTimeout(() => {
            currentSession = owner
            update({ ...child, sessionUpdate: "tool_call_update", status: "completed",
              rawOutput: { conversation_id: "mock-child-session" },
            })
            update({ ...child, sessionUpdate: "tool_call", toolCallId: "unlinked-child",
              title: "Run launch_subagent without session ID", status: "completed",
            })
            chunk("agent_message_chunk", "Mock detached result")
          }, 300)
          return
        }
        if (text === "Deliver queued turn" || text === "Keep this decision")
          update({ sessionUpdate: "usage_update", used: 3300, size: 10000 })
        if (text === "Remove this decision") {
          rewindFeatureSession = currentSession
          update({ sessionUpdate: "usage_update", used: 7200, size: 20000 })
          update({ sessionUpdate: "usage_update", used: 7200, size: 0 })
        }
        if (text?.endsWith("Check the rewind")) {
          if (currentSession === rewindFeatureSession || !text.includes("Keep this decision") || text.includes("Remove this decision"))
            throw Error("Expected the rewound transcript without the removed turn")
          chunk("agent_message_chunk", "Antigravity resumed with the rewound history")
          return result(id, { stopReason: "end_turn" })
        }
      }
      if (params.prompt.length !== 1 || params.prompt[0].type !== "text") throw Error("Expected a text prompt")
      if (process.env.AGY_MOCK_FORK) {
        if (text === "Fork source first") forkSource = currentSession
        if (text.endsWith("Fork first message")) {
          if (currentSession === forkSource || !text.endsWith("\n\nLatest user message:\nFork first message"))
            throw Error("Expected a new Antigravity session with a fork transcript")
          const history = JSON.parse(text.split("\n\n")[1])
          const expected = [{ role: "user", text: "Fork source first" }, { role: "assistant", text: "Mock reply: Fork source first" }]
          if (!text.includes("1 history entries omitted") || JSON.stringify(history) !== JSON.stringify(expected))
            throw Error("Incorrect or oversized fork history")
          forkSessions.add(currentSession)
          chunk("agent_message_chunk", "Fork received the earlier turn")
          return result(id, { stopReason: "end_turn" })
        }
        if (text === "Fork second message") {
          if (!forkSessions.has(currentSession)) throw Error("Expected the same seeded fork")
          chunk("agent_message_chunk", "Fork continued without resending history")
          return result(id, { stopReason: "end_turn" })
        }
      }
      if (text === "Check model") {
        if (configOptions[0].currentValue !== "third-party" || configOptions[1].currentValue !== "extra")
          throw Error("Expected the extra variant of the third-party model")
        chunk("agent_message_chunk", "Third-party model selected")
        return result(id, { stopReason: "end_turn" })
      }
      if (text === "Check plan") {
        if (fullAccess || configOptions.find((option) => option.id === "mode").currentValue !== "plan")
          throw Error("Expected a sandboxed Plan session")
        if (currentSession !== "unrestricted-test") throw Error("Expected Plan to resume the same conversation")
        chunk("agent_message_chunk", "Plan resumed in sandbox")
        return result(id, { stopReason: "end_turn" })
      }
      if (text === "Approve mock") {
        if (fullAccess) {
          chunk("agent_message_chunk", "Mock edit approved without prompting")
          return result(id, { stopReason: "end_turn" })
        }
        approvalFor = id
        send({ id: "permission", method: "session/request_permission", params: {
          sessionId: currentSession, toolCall: { title: "Mock edit", content: [{ type: "diff", path: "mock.txt", oldText: "old", newText: "new" }] },
          options: [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }],
        } })
        return
      }
      if (text === "Stop mock") {
        slow = id
        return
      }
      chunk("agent_message_chunk", "Mock reply: ")
      chunk("agent_message_chunk", text)
      if (process.env.AGY_MOCK_FORK && text === "Fork source first") {
        update({ sessionUpdate: "tool_call", toolCallId: "large-log", title: "Large log", status: "completed",
          content: [{ type: "content", content: { type: "text", text: "log ".repeat(16000) } }],
        })
      }
      return result(id, { stopReason: "end_turn" })
    }
    case "session/cancel":
      if (slow) result(slow, { stopReason: "cancelled" })
      return
    default:
      if (id === "question") {
        if (reply.action !== "accept" || reply.content?.q0 !== "pnpm" || "q0_other" in reply.content)
          throw Error("Question did not receive the selected answer or included the skipped field")
        update({ sessionUpdate: "tool_call", toolCallId: "steps-1", title: "Run update_steps", status: "completed",
          rawInput: { steps: [{ title: "Build hello", status: "done" }] },
        })
        chunk("agent_message_chunk", "Question was answered")
        return result(questionFor, { stopReason: "end_turn" })
      }
      if (id === "url-question") {
        if (reply.action !== "accept") throw Error("URL elicitation was not accepted")
        chunk("agent_message_chunk", "URL elicitation accepted")
        return result(urlQuestionFor, { stopReason: "end_turn" })
      }
      if (typeof id === "string" && /^(pick|dismiss)-/.test(id)) {
        const [action, turn] = id.split("-")
        if (action === "pick" && (reply.outcome.outcome !== "selected" || reply.outcome.optionId !== "runner-1"))
          throw Error("The question did not receive the ACP option ID")
        if (action === "dismiss" && reply.outcome.outcome !== "cancelled")
          throw Error("Dismissing the question did not cancel the ACP request")
        chunk("agent_message_chunk", action === "pick" ? "Bun was selected" : "Choice was dismissed")
        return result(Number(turn), { stopReason: "end_turn" })
      }
      if (id === "permission") {
        chunk("agent_message_chunk", reply.outcome.optionId === "yes" ? "Mock edit approved" : "Mock edit denied")
        return result(approvalFor, { stopReason: "end_turn" })
      }
      throw Error(`Unexpected request: ${method}`)
  }
})
