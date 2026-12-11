import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { spawn } from "node:child_process"
import { Acp, fetchUsage } from "./acp.ts"
import { editFiles } from "./edit-diffs.ts"
import { elicitation, nativeQuestion, readAnswers } from "./questions.ts"

const mockPath = fileURLToPath(new URL("./fixtures/mock-agent.mjs", import.meta.url))

describe("ACP edit diffs", () => {
  it("converts separate edits into native hunks without marking unchanged lines as edits", () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}\n`)
    const before = lines.join("")
    const after = lines.with(2, "first edit\n").with(17, "second edit\n").join("")
    const [change] = editFiles(JSON.stringify({
      content: [{ type: "diff", path: "notes.txt", oldText: before, newText: after }],
    }))
    assert.equal(change.additions, 2)
    assert.equal(change.deletions, 2)
    assert.match(change.patch, /@@ -1,6 \+1,6 @@\n line 1\n line 2\n-line 3\n\+first edit/)
    assert.match(change.patch, /@@ -15,6 \+15,6 @@\n line 15\n line 16\n line 17\n-line 18\n\+second edit/)
  })

  it("keeps empty lines and the missing-final-newline marker in new files", () => {
    const [change] = editFiles(JSON.stringify({
      content: [{ type: "diff", path: "new.txt", newText: "\nlast line" }],
    }))
    assert.equal(change.type, "add")
    assert.equal(change.additions, 2)
    assert.equal(change.deletions, 0)
    assert.match(change.patch, /@@ -0,0 \+1,2 @@\n\+\n\+last line\n\\ No newline at end of file\n$/)
    assert.deepEqual(editFiles("ordinary tool output"), [])
  })
})

describe("questions.ts elicitations", () => {
  it("parses multi-select array fields with oneOf and enum and restores typed arrays", () => {
    const q = elicitation({
      mode: "form",
      message: "Select features",
      requestedSchema: {
        required: ["tags"],
        properties: {
          tags: {
            type: "array",
            title: "Choose tags",
            items: {
              type: "string",
              oneOf: [
                { const: "fast", title: "Fast", description: "Low latency" },
                { const: "safe", title: "Safe" },
              ],
            },
          },
          nums: {
            type: "array",
            title: "Numbers",
            items: { type: "integer", enum: [1, 2, 3] },
          },
          ignored_optional: {
            type: "object",
            title: "Unsupported optional object",
          },
        },
      },
    })
    assert.ok(q)
    assert.equal(q.mode, "form")
    assert.equal(q.fields.length, 2)
    const native = nativeQuestion("ses_1", q)
    assert.equal((native.fields[0] as any).multiple, true)
    assert.equal((native.fields[0] as any).options.length, 2)

    const answers = readAnswers(q, { tags: ["0", "1"], nums: ["2"] })
    assert.deepEqual(answers, { tags: ["fast", "safe"], nums: [3] })

    // Missing required array field fails validation
    assert.equal(readAnswers(q, { nums: ["0"] }), undefined)
  })

  it("parses url-mode elicitations into a confirmation question", () => {
    const q = elicitation({
      mode: "url",
      message: "Sign in to MCP server",
      url: "https://example.invalid/auth",
    })
    assert.ok(q)
    assert.equal(q.mode, "url")
    assert.match(q.fields[0].title, /https:\/\/example\.invalid\/auth/)
    assert.match(q.fields[0].description ?? "", /https:\/\/example\.invalid\/auth/)
    assert.deepEqual(readAnswers(q, { action: "0" }), { action: "accept" })
    assert.deepEqual(readAnswers(q, { action: "1" }), { action: "decline" })
  })

  it("rejects form when a required field has an unsupported schema", () => {
    const q = elicitation({
      mode: "form",
      message: "Unsupported required",
      requestedSchema: {
        required: ["nested"],
        properties: {
          nested: { type: "object", title: "Nested" },
        },
      },
    })
    assert.equal(q, undefined)
  })
})

describe("acp.ts helpers and protocol", () => {
  it("fetches and formats usage from mock CLI", async () => {
    const prev = process.env.OPENCODE_ANTIGRAVITY_PATH
    process.env.OPENCODE_ANTIGRAVITY_PATH = mockPath
    try {
      const report = await fetchUsage(process.cwd())
      assert.equal(report.ok, true)
      assert.match(report.text, /Gemini Models/)
      assert.match(report.text, /78%/)
      assert.match(report.text, /53%/)
      assert.equal(report.groups?.length, 1)
    } finally {
      if (prev === undefined) delete process.env.OPENCODE_ANTIGRAVITY_PATH
      else process.env.OPENCODE_ANTIGRAVITY_PATH = prev
    }
  })

  it("handles JSON-RPC initialize, session/new, and session/cancel", async () => {
    const child = spawn("node", [mockPath], { stdio: "pipe" })
    const acp = new Acp(child, () => {}, () => {})
    try {
      const init = await acp.request<{ protocolVersion: number }>("initialize", { protocolVersion: 1 })
      assert.equal(init.protocolVersion, 1)
      const created = await acp.request<{ sessionId: string }>("session/new", { cwd: "/tmp", mcpServers: [] })
      assert.equal(created.sessionId, "test")
      const pending = acp.request("session/prompt", { sessionId: "test", prompt: [{ type: "text", text: "Stop mock" }] }, 3000)
      acp.notify("session/cancel", { sessionId: "test" })
      assert.deepEqual(await pending, { stopReason: "cancelled" })
    } finally {
      acp.close()
    }
  })
})
