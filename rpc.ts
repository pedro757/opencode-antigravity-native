import { Rpc } from "@opencode/plugin/rpc"

const session = {
  type: "object",
  properties: { sessionID: { type: "string" } },
  required: ["sessionID"],
} as const
const optionalSession = {
  type: "object",
  properties: { sessionID: { type: "string" } },
} as const
const result = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } as const
const anyObject = { type: "object", additionalProperties: true } as const

export const Antigravity = Rpc.define({
  id: "antigravity-native",
  methods: {
    status: { input: session, output: anyObject },
    questions: { input: { type: "object" }, output: anyObject },
    stop: { input: session, output: result },
    child: {
      input: {
        type: "object",
        properties: { ...session.properties, id: { type: "string" } },
        required: ["sessionID", "id"],
      },
      output: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    },
    usage: { input: { type: "object" }, output: anyObject },
    modes: { input: optionalSession, output: anyObject },
    setMode: {
      input: {
        type: "object",
        properties: { ...session.properties, mode: { type: "string" } },
        required: ["sessionID", "mode"],
      },
      output: anyObject,
    },
    commands: { input: optionalSession, output: anyObject },
    sessions: { input: { type: "object" }, output: anyObject },
    attach: {
      input: {
        type: "object",
        properties: { ...session.properties, acpSessionId: { type: "string" } },
        required: ["sessionID", "acpSessionId"],
      },
      output: anyObject,
    },
    auth: {
      input: {
        type: "object",
        properties: { action: { type: "string" } },
        required: ["action"],
      },
      output: anyObject,
    },
  },
  events: {
    question: { schema: session },
    background: { schema: session },
    steps: { schema: anyObject },
  },
})

export type Work = { title: string; status: string; updates?: string[]; child?: string }
export type CommandInfo = { name: string; description?: string }
export type ModeInfo = { value: string; name: string; description?: string }
export type AgySessionInfo = { sessionId: string; title?: string; cwd?: string; updatedAt?: string }
export type AuthMethod = { id: string; name: string; description?: string }
