import type { Plugin } from "@opencode/plugin/tui"

type Scalar = string | number | boolean
type Value = Scalar | Scalar[]
type ScalarType = "string" | "number" | "integer" | "boolean"
type Option = { value: Scalar; title: string; description?: string }
type Field =
  | {
      id: string
      title: string
      description?: string
      type: ScalarType
      required: boolean
      choices?: Option[]
    }
  | {
      id: string
      title: string
      description?: string
      type: "array"
      itemType: ScalarType
      required: boolean
      choices: Option[]
    }

export type Question = {
  mode?: "form" | "url"
  title: string
  fields: [Field, ...Field[]]
}
export type Answers = Record<string, Value>

type FormInput = Parameters<Plugin.Context["client"]["session"]["form"]["create"]>[0]
export type NativeQuestion = Omit<FormInput, "id"> & { id: string }
export const questionSource = "antigravity-acp"

function isScalarType(value: unknown): value is ScalarType {
  return value === "string" || value === "integer" || value === "number" || value === "boolean"
}

function matchesScalar(type: ScalarType, value: unknown): value is Scalar {
  if (type === "integer") return Number.isInteger(value)
  if (type === "number") return typeof value === "number" && Number.isFinite(value)
  return typeof value === type
}

function parseChoices(type: ScalarType, schema: { oneOf?: unknown[]; anyOf?: unknown[]; enum?: unknown[] }): Option[] | undefined {
  const variants = Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(schema.anyOf) ? schema.anyOf : undefined
  if (variants) {
    return variants.flatMap((option) => {
      if (!option || typeof option !== "object" || !("const" in option) || !matchesScalar(type, option.const)) return []
      return [{
        value: option.const,
        title: typeof option.title === "string" ? option.title : String(option.const),
        ...(typeof option.description === "string" ? { description: option.description } : {}),
      }]
    })
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.flatMap((value) =>
      matchesScalar(type, value) ? [{ value, title: String(value) }] : [],
    )
  }
}

export function elicitation(params: {
  mode?: string
  message?: string
  url?: string
  requestedSchema?: { properties?: Record<string, unknown>; required?: string[] }
}): Question | undefined {
  if (params.mode === "url") {
    const url = typeof params.url === "string" ? params.url.trim() : ""
    const message = typeof params.message === "string" ? params.message.trim() : ""
    if (!url && !message) return
    return {
      mode: "url",
      title: message || "External action required",
      fields: [{
        id: "action",
        type: "string",
        title: url ? `Open URL: ${url}` : "Confirm external action",
        description: url ? `Open ${url} in your browser, then choose Continue or Decline.` : undefined,
        required: true,
        choices: [
          { value: "accept", title: "Continue (completed)" },
          { value: "decline", title: "Decline" },
        ],
      }],
    }
  }
  if (params.mode !== "form" || !params.requestedSchema?.properties) return
  const requiredSet = new Set(params.requestedSchema.required ?? [])
  const fields: Field[] = []
  for (const [id, input] of Object.entries(params.requestedSchema.properties)) {
    const required = requiredSet.has(id)
    if (!input || typeof input !== "object" || !("type" in input)) {
      if (required) return
      continue
    }
    const raw = input as {
      type?: unknown
      title?: string
      description?: string
      oneOf?: unknown[]
      anyOf?: unknown[]
      enum?: unknown[]
      items?: { type?: unknown; oneOf?: unknown[]; anyOf?: unknown[]; enum?: unknown[] }
    }
    if (raw.type === "array") {
      const items = raw.items
      const itemType: ScalarType = isScalarType(items?.type) ? items.type : "string"
      const choices = items ? parseChoices(itemType, items) : undefined
      if (!choices?.length) {
        if (required) return
        continue
      }
      fields.push({
        id,
        type: "array",
        itemType,
        title: raw.title || raw.description || id,
        description: raw.title ? raw.description : undefined,
        choices,
        required,
      })
      continue
    }
    if (!isScalarType(raw.type)) {
      if (required) return
      continue
    }
    const choices = parseChoices(raw.type, raw)
    if (choices?.length === 0) {
      if (required) return
      continue
    }
    fields.push({
      id,
      type: raw.type,
      title: raw.title || raw.description || id,
      description: raw.title ? raw.description : undefined,
      choices,
      required,
    })
  }
  const [first, ...rest] = fields
  if (first) return { mode: "form", title: params.message || "Antigravity question", fields: [first, ...rest] }
}

function nativeField(field: Field): FormInput["fields"][number] {
  const base = {
    key: field.id, title: field.title, required: field.required,
    ...(field.description ? { description: field.description } : {}),
  }
  if (field.type === "array") {
    return {
      ...base,
      type: "string",
      multiple: true,
      options: field.choices.map((option, index) => ({
        value: String(index), label: option.title,
        ...(option.description ? { description: option.description } : {}),
      })),
    } as FormInput["fields"][number]
  }
  if (!field.choices) return { ...base, type: field.type }
  return {
    ...base, type: "string",
    options: field.choices.map((option, index) => ({
      value: String(index), label: option.title,
      ...(option.description ? { description: option.description } : {}),
    })),
  }
}

export function nativeQuestion(sessionID: string, question: Question): NativeQuestion {
  const [first, ...rest] = question.fields
  return {
    id: `frm_${crypto.randomUUID()}`,
    sessionID,
    title: "Questions",
    metadata: { kind: "question", source: questionSource, message: question.title },
    fields: [nativeField(first), ...rest.map(nativeField)],
  }
}

export function readAnswers(question: Question, values: Readonly<Record<string, unknown>>): Answers | undefined {
  const answers: Array<[string, Value]> = []
  for (const field of question.fields) {
    if (!Object.hasOwn(values, field.id) || values[field.id] === undefined) {
      if (field.required) return
      continue
    }
    const raw = values[field.id]
    if (field.type === "array") {
      const selected = Array.isArray(raw) ? raw : typeof raw === "string" && raw !== "" ? [raw] : undefined
      if (!selected) {
        if (field.required) return
        continue
      }
      const mapped: Scalar[] = []
      for (const entry of selected) {
        const option = field.choices.find((_, index) => String(index) === String(entry))
        if (!option || !matchesScalar(field.itemType, option.value)) return
        mapped.push(option.value)
      }
      if (!mapped.length && field.required) return
      answers.push([field.id, mapped])
      continue
    }
    // OpenCode represents choice values as strings. Restore the ACP option's original value.
    const value = field.choices ? field.choices.find((_, index) => String(index) === raw)?.value : raw
    if (!matchesScalar(field.type, value)) return
    answers.push([field.id, value])
  }
  return Object.fromEntries(answers)
}
