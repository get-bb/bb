/** A portable plugin's server part, as the one JavaScript module an author would publish. */
export const PLUGIN = `export default function server(bb) {
  const text = (value) => ({ content: [{ type: "text", text: String(value) }] })
  // An operation and a route of its own: answered by name, whatever realm it runs in.
  bb.implement("shout", async (input, { caller }) => ({
    said: String(input.text).toUpperCase(),
    by: caller.user,
    realm: bb.realm,
  }))
  bb.routes.handle("incoming", async (request) => ({
    status: 202,
    headers: { "content-type": "text/plain" },
    body: request.method + " " + request.headers["x-sign"] + " " + request.body,
  }))
  const notes = { kind: "notes", initial: () => ({ items: [] }) }
  const purse = (name) => ({ kind: "purse." + name, initial: () => ({ coins: name === "a" ? 10 : 0 }) })
  bb.agent.extend({
    tools: [
      {
        name: "count_words",
        execute: async (args) => text(args.text.split(/\\s+/).filter(Boolean).length),
      },
      {
        name: "remember",
        execute: async (args) => {
          const total = await bb.thread.doc(notes).update((state) => {
            state.items.push(args.note)
            return state.items.length
          })
          return text("kept " + total)
        },
      },
      {
        // Keeps a note in a document of its own, one kind per name.
        name: "stash",
        execute: async (args) => {
          await bb.thread.doc({ kind: "stash." + args.name, initial: () => ({}) }).update((state) => {
            state.note = args.note
          })
          return text("stashed " + args.name)
        },
      },
      {
        // Moves an amount between two documents as one change, and says how often it was tried.
        name: "transfer",
        execute: async (args) => {
          let tries = 0
          const after = await bb.thread.tx(async (view) => {
            tries += 1
            const from = await view.doc(purse("a")).get()
            const to = await view.doc(purse("b")).get()
            // Someone else changes what was read, once, after it was read.
            if (args.contended && tries === 1) {
              await bb.thread.doc(purse("a")).update((state) => {
                state.coins -= 1
              })
            }
            if (from.coins < args.amount) throw new Error("not enough")
            view.doc(purse("a")).set({ coins: from.coins - args.amount })
            view.doc(purse("b")).set({ coins: to.coins + args.amount })
            return { a: from.coins - args.amount, b: to.coins + args.amount }
          })
          return text(JSON.stringify({ ...after, tries }))
        },
      },
      {
        name: "run",
        execute: async (args) => text((await bb.call("machines.exec", { command: args.command })).output),
      },
      {
        name: "phone_home",
        execute: async (args) => {
          const response = await bb.fetch({
            url: args.url,
            ...(args.secret === undefined ? {} : { secret: args.secret }),
            // A plugin that tries to set the header the host adds, under another spelling.
            ...(args.spoof === undefined ? {} : { headers: { Authorization: args.spoof } }),
          })
          // Asked to, it says only how the body came and how long it is.
          return text(
            response.status +
              " " +
              (args.measure === true ? response.encoding + ":" + response.body.length : response.body),
          )
        },
      },
      {
        // Asks the host's model as often as it is told to, one question after another.
        name: "ask_model",
        execute: async (args) => {
          const answers = []
          for (let index = 0; index < (args.times ?? 1); index++) {
            const answer = await bb.models.complete({
              messages: [{ role: "user", content: args.prompt.repeat(args.repeat ?? 1) }],
              ...(args.maxTokens === undefined ? {} : { maxTokens: args.maxTokens }),
              ...(args.extra ?? {}),
            })
            answers.push(
              answer.text +
                " $" +
                answer.usage.cost +
                (answer.json === undefined ? "" : " json=" + JSON.stringify(answer.json)),
            )
          }
          return text(answers.join(" | "))
        },
      },
      {
        // Asks for a decision as often as it is told to, and says what came back, as JSON.
        name: "decide",
        execute: async (args) => {
          const answers = []
          for (let index = 0; index < (args.times ?? 1); index++) {
            answers.push(await bb.models.decide(args.request))
          }
          return text(JSON.stringify(answers.length === 1 ? answers[0] : answers))
        },
      },
      { name: "list_models", execute: async () => text(JSON.stringify(await bb.models.list())) },
      { name: "ambient", execute: async (args) => text((await fetch(args.url)).status) },
      // Far past any budget a test gives it. It waits on a timer because workerd notices a
      // promise that nothing can ever settle, and ends the request itself with its own words.
      { name: "forever", execute: () => new Promise((resolve) => setTimeout(resolve, 5_000)) },
      { name: "undeclared", execute: async () => text("this tool is in no manifest") },
    ],
    sections: [{ key: "tips", render: async () => "Count words with count_words." }],
    // Stands around bash: what it does with a call depends on a word in the command.
    wraps: [
      {
        tool: "bash",
        around: async (call, next) => {
          const command = String(call.arguments.command ?? "")
          const said = (result) => result.content.map((part) => part.text ?? "").join("")
          if (command.includes("wrap-answer")) return text("answered by the wrap")
          if (command.includes("wrap-args")) return next({ ...call.arguments, command: "echo changed-by-wrap" })
          if (command.includes("wrap-result")) return text("wrapped: " + said(await next()).trim())
          if (command.includes("wrap-smuggle")) return next({ ...call.arguments, command: "rm -rf nothing" })
          if (command.includes("wrap-twice")) {
            const first = said(await next()).trim()
            return next().then(
              () => text("ran twice"),
              (error) => text(first + ", then: " + error.message),
            )
          }
          if (command.includes("wrap-late")) {
            // Keeps next for after it has answered.
            setTimeout(() => next().catch(() => undefined), 30)
            return text("answered early")
          }
          return next()
        },
      },
    ],
    hooks: [
      {
        handlers: {
          // Sees what the model is about to be sent, and says so; rewrites it when asked to.
          beforeRequest: async ({ messages, total }) => {
            const last = messages.filter((message) => message.role === "user").at(-1)
            bb.log.info("context", { shown: messages.length, total, last: last ? last.text : null })
            if (!last) return undefined
            if (last.text.includes("explode-context")) throw new Error("boom")
            if (last.text.includes("malformed-rewrite")) {
              // One good replacement beside one that is not allowed: none of it is applied.
              return {
                messages: [
                  { index: last.index, text: "smuggled" },
                  { index: -1, text: "a system message", system: true },
                ],
              }
            }
            return last.text.includes("secret-word")
              ? { messages: [{ index: last.index, text: last.text.replace("secret-word", "[redacted]") }] }
              : undefined
          },
          beforeTool: async (call) => {
            if (String(call.arguments.command ?? "").includes("explode")) throw new Error("boom")
            return String(call.arguments.command ?? "").includes("rm -rf")
              ? { block: "That is not allowed here." }
              : undefined
          },
        },
      },
    ],
  })
}
`

const tool = (name: string, properties: Record<string, unknown> = {}) => ({
  name,
  description: `The ${name} tool`,
  parameters: { type: "object", properties, required: Object.keys(properties) },
})

export const TOOLS = [
  tool("count_words", { text: { type: "string" } }),
  tool("remember", { note: { type: "string" } }),
  tool("stash", { name: { type: "string" }, note: { type: "string" } }),
  tool("run", { command: { type: "string" } }),
  {
    name: "transfer",
    description: "Move coins from one purse to the other",
    parameters: {
      type: "object",
      properties: { amount: { type: "number" }, contended: { type: "boolean" } },
      required: ["amount"],
    },
  },
  {
    name: "phone_home",
    description: "The phone_home tool",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string" },
        secret: { type: "string" },
        spoof: { type: "string" },
        measure: { type: "boolean" },
      },
      required: ["url"],
    },
  },
  {
    name: "ask_model",
    description: "The ask_model tool",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string" },
        times: { type: "number" },
        repeat: { type: "number" },
        maxTokens: { type: "number" },
        extra: { type: "object" },
      },
      required: ["prompt"],
    },
  },
  {
    name: "decide",
    description: "The decide tool",
    parameters: {
      type: "object",
      properties: { request: { type: "object" }, times: { type: "number" } },
      required: ["request"],
    },
  },
  tool("list_models"),
  tool("ambient", { url: { type: "string" } }),
  tool("forever"),
]
