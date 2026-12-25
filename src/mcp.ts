// An MCP server on standard input and output. A coding agent uses it to write to an app as a
// contact and to read the answers, so that the agent can check its own change of the app.
//
// The server speaks two forms of the Model Context Protocol, read on 17 December 2026 at
// https://modelcontextprotocol.io/specification:
// - Revisions up to 2025-11-25: the client sends `initialize` first.
// - Revision 2026-07-28: no first step. Each request has its version in `params._meta`.
// It has tools only. It writes only protocol messages to standard output.

import { createInterface } from "node:readline";
import { SandboxError, line } from "./client.js";
import type { Client, MessageView } from "./client.js";

const MODERN = "2026-07-28";
const LEGACY: string[] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const SERVER_INFO_KEY = "io.modelcontextprotocol/serverInfo";

const INSTRUCTIONS =
  "wa-cloud-simulator is a local stand-in for the WhatsApp Cloud API. The app under test sends its messages to the sandbox " +
  "and gets its webhooks from the sandbox. Use these tools to act as a person who writes to the app on WhatsApp: add a contact, " +
  "send a text or tap a button with send_message or tap_button, and read the answer of the app in the result. " +
  "Call status first: it shows where the webhooks go and the Graph API base address that the app must use. " +
  "No answer after send_message usually means that the app does not run, does not listen at the webhook address, or refused the signature: " +
  "list_webhooks shows the answer of the app to each webhook. All contacts and numbers are fake.";

/** The JSON schema of one argument of a tool. Only the keys that this server checks. */
interface PropertySpec {
  type: "string" | "integer" | "number" | "boolean";
  description?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  enum?: string[];
}

interface InputSchema {
  type: "object";
  properties: Record<string, PropertySpec>;
  required: string[];
  additionalProperties: false;
}

interface Annotations {
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint: boolean;
}

/** A tool. `run` gets the client and the arguments, which the schema already checked, and gives plain data. */
export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: InputSchema;
  annotations: Annotations;
  // Any: the arguments are JSON that `check` validated against `inputSchema`. Each tool types its own arguments.
  run: (wa: Client, args: any) => unknown;
}

/** A JSON-RPC answer: a result or an error. */
interface Answer {
  jsonrpc: "2.0";
  id: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** What a thrown value can have. A tool can throw a value that is not an Error. */
type Thrown = { stack?: string; message?: string } | null | undefined;

const contact: PropertySpec = { type: "string", description: "The contact: a number, a name, or a part of a name. Capital letters do not count." };
const waitMs: PropertySpec = { type: "integer", minimum: 0, maximum: 60000, description: "The longest wait for the answer of the app, in milliseconds. Default 5000. 0: no wait." };
const schema = (properties: Record<string, PropertySpec> = {}, required: string[] = []): InputSchema => ({ type: "object", properties, required, additionalProperties: false });

/** The tools, in a fixed order. `run` gets the client and the arguments and gives plain data. */
export const TOOLS: Tool[] = [
  {
    name: "status",
    title: "Sandbox status",
    description: "The sandbox in short: the webhook address of the app, the Graph API base address for the app, the business number, the clock, the faults that are on, and the contacts. Call it first.",
    inputSchema: schema(),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: (wa) => wa.status(),
  },
  {
    name: "add_contact",
    title: "Add a contact",
    description: "Adds a fake person who can write to the app. No name: a random name. No number: a random number that is not real.",
    inputSchema: schema({ name: { type: "string", description: "The WhatsApp profile name of the contact." }, number: { type: "string", description: "The number with the country code, 7 to 15 digits." } }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: (wa, a: { name?: string; number?: string }) => wa.add({ name: a.name, number: a.number }),
  },
  {
    name: "send_message",
    title: "Send a text as a contact",
    description: "The contact writes a text to the app. The app gets a signed webhook. The result has the messages that the app sent as its answer, with their texts and buttons. An empty `replies` means that the app did not answer in the wait time.",
    inputSchema: schema({ contact, text: { type: "string", description: "The text of the message." }, wait_ms: waitMs }, ["contact", "text"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: (wa, a: { contact: string; text: string; wait_ms?: number }) => wa.send(a.contact, a.text, { waitMs: a.wait_ms }),
  },
  {
    name: "tap_button",
    title: "Tap a reply button or pick a list row as a contact",
    description: "The contact taps a reply button of a message of the app, or picks a row of a list message. Give the title of the button or of the row as the chat shows it. The result has the answer of the app.",
    inputSchema: schema({ contact, title: { type: "string", description: "The title of the button or of the list row." }, wait_ms: waitMs }, ["contact", "title"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: (wa, a: { contact: string; title: string; wait_ms?: number }) => wa.tap(a.contact, a.title, { waitMs: a.wait_ms }),
  },
  {
    name: "send_media",
    title: "Send a file as a contact",
    description: "The contact sends a picture, a video, an audio file or a document. `path` is a file in the folder where this server started, of the kind png, jpg, webp, gif, mp4, mp3, ogg, wav, pdf or txt. No `path`: a PNG picture of one pixel. The app under test and the sandbox get the bytes of the file, so send only a file that is made for a test. The app gets a webhook with a media id and can download the bytes from the sandbox. The result has the answer of the app.",
    inputSchema: schema({ contact, path: { type: "string", description: "The absolute path of the file." }, caption: { type: "string" }, kind: { type: "string", enum: ["image", "video", "audio", "document"], description: "Default: from the kind of the file." }, wait_ms: waitMs }, ["contact"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: (wa, a: { contact: string; path?: string; caption?: string; kind?: string; wait_ms?: number }) => wa.sendMedia(a.contact, { path: a.path, caption: a.caption, kind: a.kind, root: process.env.WACS_MEDIA_ROOT || process.cwd() }, { waitMs: a.wait_ms }),
  },
  {
    name: "get_chat",
    title: "Read a chat",
    description: "The messages between one contact and the app, oldest first, with the delivery status of each message of the app and the lint warnings of the sandbox.",
    inputSchema: schema({ contact, last: { type: "integer", minimum: 1, description: "Only this number of the newest messages." } }, ["contact"]),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: (wa, a: { contact: string; last?: number }) => wa.chat(a.contact, { last: a.last }),
  },
  {
    name: "wait_for_message",
    title: "Wait for a message of the app",
    description: "Waits until the app sent this contact a message that has the text, for a message that arrives later, such as a reminder. Capital letters do not count. `found` is the message, or null when the time is over.",
    inputSchema: schema({ contact, text: { type: "string", description: "A part of the text, of a button title or of a template name." }, wait_ms: { ...waitMs, description: "The longest wait in milliseconds. Default 5000." } }, ["contact", "text"]),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: (wa, a: { contact: string; text: string; wait_ms?: number }) => wa.expect(a.contact, a.text, { waitMs: a.wait_ms ?? 5000 }),
  },
  {
    name: "list_webhooks",
    title: "List the webhooks",
    description: "The last webhooks that the sandbox sent to the app, oldest first, with the HTTP status of the answer of the app, the time, and the error when the app did not answer. Use it when the app gives no answer.",
    inputSchema: schema({ last: { type: "integer", minimum: 1, maximum: 50, description: "Default 20." } }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (wa, a: { last?: number }) => ({ webhooks: await wa.webhooks({ last: a.last ?? 20 }) }),
  },
  {
    name: "mark_read",
    title: "Read the chat as a contact",
    description: "The contact opens the chat. The app gets the `read` status of each of its messages.",
    inputSchema: schema({ contact }, ["contact"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (wa, a: { contact: string }) => wa.read(a.contact),
  },
  {
    name: "set_clock",
    title: "Move the clock",
    description: "Moves the clock of the sandbox forward, to test rules of time: after 24 hours with no message of a contact, the customer service window closes and a message of the app that is not a template fails with error 131047. `reset` goes back to the real time.",
    inputSchema: schema({ advance_hours: { type: "number", exclusiveMinimum: 0 }, reset: { type: "boolean" } }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: (wa, a: { advance_hours?: number; reset?: boolean }) => {
      if (!a.reset && !((a.advance_hours ?? 0) > 0)) throw new SandboxError("Give advance_hours above 0, or reset: true.");
      return wa.clock({ advanceHours: a.advance_hours, reset: a.reset });
    },
  },
  {
    name: "close_window",
    title: "Close the 24-hour window of a contact",
    description: "Closes the customer service window of one contact at once. The next message of the app that is not a template fails with error 131047.",
    inputSchema: schema({ contact }, ["contact"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (wa, a: { contact: string }) => wa.closeWindow(a.contact),
  },
  {
    name: "set_faults",
    title: "Set faults",
    description: "Causes failures that production has, to test that the app is robust. Each fault stays on until you set it off. Give only the faults to change. The result has all faults.",
    inputSchema: schema({
      duplicate: { type: "number", minimum: 0, maximum: 1, description: "The share of the webhooks that arrive a second time." },
      delay_ms: { type: "integer", minimum: 0, maximum: 600000, description: "A pause before each webhook." },
      shuffle_statuses: { type: "boolean", description: "The status `delivered` arrives before `sent`." },
      retry: { type: "boolean", description: "A webhook with an answer that is not 200 goes out again." },
      graph: { type: "string", enum: ["none", "rateLimit", "server"], description: "The Graph API answers a send request with a rate limit error or a server error." },
      graph_rate: { type: "number", minimum: 0, maximum: 1, description: "The share of the send requests that fail." },
      all_off: { type: "boolean", description: "Sets all faults off." },
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (wa, a: { duplicate?: number; delay_ms?: number; shuffle_statuses?: boolean; retry?: boolean; graph?: string; graph_rate?: number; all_off?: boolean }) =>
      wa.faults(
        a.all_off
          ? { duplicate: 0, delayMs: 0, shuffleStatuses: false, retry: false, graph: "none", graphRate: 1 }
          : { duplicate: a.duplicate, delayMs: a.delay_ms, shuffleStatuses: a.shuffle_statuses, retry: a.retry, graph: a.graph, graphRate: a.graph_rate },
      ),
  },
  {
    name: "reset_sandbox",
    title: "Delete all contacts and chats",
    description: "Deletes all contacts and chats of the sandbox. It does not change the app under test. Call it only when the person asked for an empty sandbox.",
    inputSchema: schema({ confirm: { type: "boolean", description: "Must be true." } }, ["confirm"]),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run: (wa, a: { confirm?: boolean }) => {
      if (a.confirm !== true) throw new SandboxError("reset_sandbox needs confirm: true.");
      return wa.reset();
    },
  },
];

/** A result as text for a model: the chat lines first, when there are some, then the data. */
function asText(data: unknown): string {
  const found = data as { replies?: unknown; messages?: unknown } | null | undefined;
  const lines = Array.isArray(found?.replies) ? (found.replies as MessageView[]) : Array.isArray(found?.messages) ? (found.messages as MessageView[]) : null;
  const head = lines ? (lines.length ? lines.map(line).join("\n") : "(no message of the business)") + "\n\n" : "";
  return head + JSON.stringify(data, null, 2);
}

/** Checks the arguments of a tool against its schema: the names, the required ones and the simple types. */
function check(tool: Tool, input: unknown): string | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return "The arguments must be an object.";
  const args = input as Record<string, unknown>;
  const { properties, required } = tool.inputSchema;
  for (const key of required) if (args[key] === undefined || args[key] === null || args[key] === "") return `The argument "${key}" is necessary.`;
  for (const [key, value] of Object.entries(args)) {
    const spec = Object.hasOwn(properties, key) ? properties[key] : undefined;
    if (!spec) return `"${key}" is not an argument of ${tool.name}. The arguments: ${Object.keys(properties).join(", ") || "none"}.`;
    if (value === undefined || value === null) continue;
    const kind = spec.type === "integer" ? "number" : spec.type;
    if (typeof value !== kind || (spec.type === "integer" && !Number.isInteger(value)) || (kind === "number" && !Number.isFinite(value))) return `The argument "${key}" must be ${spec.type === "integer" ? "an integer" : `a ${spec.type}`}.`;
    if (spec.enum && !spec.enum.includes(value as string)) return `The argument "${key}" must be one of: ${spec.enum.join(", ")}.`;
    if (spec.minimum !== undefined && (value as number) < spec.minimum) return `The argument "${key}" must be ${spec.minimum} or more.`;
    if (spec.maximum !== undefined && (value as number) > spec.maximum) return `The argument "${key}" must be ${spec.maximum} or less.`;
  }
  return null;
}

/**
 * Makes the handler of the protocol. `handle(message)` gives the answer, or null when the message needs none.
 * `options`: { client, version } where `client` is a client of the sandbox and `version` the version of this package.
 */
export function createMcp({ client, version = "0.0.0" }: { client: Client; version?: string }) {
  const serverInfo = { name: "wa-cloud-simulator", title: "wa-cloud-simulator", version };
  const error = (id: unknown, code: number, message: string, data?: unknown): Answer => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });

  async function handle(input: unknown): Promise<Answer | null> {
    if (input === null || typeof input !== "object" || Array.isArray(input)) return error(null, -32600, "A message must be one JSON object. Batches are not supported.");
    const message = input as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
    const { id, method } = message;
    const isRequest = id !== undefined && id !== null;
    if (message.jsonrpc !== "2.0" || typeof method !== "string") return isRequest || method === undefined ? error(id, -32600, "Not a JSON-RPC 2.0 request.") : null;
    // A notification gets no answer. This server needs none of them.
    if (!isRequest) return null;
    if (typeof id !== "string" && typeof id !== "number") return error(null, -32600, "The id must be a string or a number.");
    const rawParams = message.params ?? {};
    if (typeof rawParams !== "object" || Array.isArray(rawParams)) return error(id, -32602, "The params must be an object.");
    const params = rawParams as Record<string, unknown>;

    // The form of 2026-07-28 has its version in each request. The older form has no such field.
    const meta: Record<string, unknown> = params._meta && typeof params._meta === "object" ? (params._meta as Record<string, unknown>) : {};
    const asked = meta[VERSION_KEY];
    const modern = asked !== undefined;
    if (modern) {
      if (asked !== MODERN) return error(id, -32022, "Unsupported protocol version", { supported: [MODERN, ...LEGACY], requested: asked });
      if (meta[CAPABILITIES_KEY] === null || typeof meta[CAPABILITIES_KEY] !== "object") return error(id, -32602, `The request needs ${CAPABILITIES_KEY} in params._meta.`);
    }
    const ok = (result: Record<string, unknown>): Answer => ({ jsonrpc: "2.0", id, result: modern ? { resultType: "complete", ...result, _meta: { [SERVER_INFO_KEY]: serverInfo } } : result });

    switch (method) {
      case "initialize": {
        const want = params.protocolVersion;
        return ok({ protocolVersion: LEGACY.includes(want as string) ? want : LEGACY[0], capabilities: { tools: {} }, serverInfo, instructions: INSTRUCTIONS });
      }
      case "server/discover":
        return ok({ supportedVersions: [MODERN, ...LEGACY], capabilities: { tools: {} }, instructions: INSTRUCTIONS, ttlMs: 3600_000, cacheScope: "public" });
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: TOOLS.map(({ run, ...tool }) => tool), ...(modern ? { ttlMs: 3600_000, cacheScope: "public" } : {}) });
      case "tools/call": {
        const tool = TOOLS.find((t) => t.name === params.name);
        if (!tool) return error(id, -32602, `Unknown tool: ${params.name}`);
        const args = params.arguments ?? {};
        const wrong = check(tool, args);
        // A wrong argument is an error of the tool, so that the model sees it and can correct the call.
        if (wrong) return ok({ content: [{ type: "text", text: wrong }], isError: true });
        try {
          const data = await tool.run(client, args);
          return ok({ content: [{ type: "text", text: asText(data) }], structuredContent: data, isError: false });
        } catch (caught) {
          const e = caught as Thrown;
          if (!(e instanceof SandboxError)) process.stderr.write(`wa-cloud-simulator mcp: ${e?.stack ?? e}\n`);
          return ok({ content: [{ type: "text", text: e instanceof SandboxError ? e.message : `The tool failed: ${e?.message ?? e}` }], isError: true });
        }
      }
      default:
        return error(id, -32601, `Method not found: ${method}`);
    }
  }

  return { handle, serverInfo };
}

/**
 * Runs the server on two streams until the input ends. Each message is one line of JSON.
 * The answers go out in the order of their end, so a slow tool does not hold a fast one.
 */
export function serve({ client, version, input = process.stdin, output = process.stdout }: { client: Client; version?: string; input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream }): Promise<void> {
  const mcp = createMcp({ client, version });
  const write = (message: unknown) => { output.write(`${JSON.stringify(message)}\n`); };
  const pending = new Set<Promise<void>>();
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on("line", (text: string) => {
    if (!text.trim()) return;
    // Any: raw JSON of unknown shape. `handle` checks it.
    let message: any;
    try {
      message = JSON.parse(text);
    } catch {
      write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const work = mcp
      .handle(message)
      .then((answer) => { if (answer) write(answer); })
      .catch((e: Thrown) => { write({ jsonrpc: "2.0", id: message?.id ?? null, error: { code: -32603, message: `Internal error: ${e?.message ?? e}` } }); })
      .finally(() => pending.delete(work));
    pending.add(work);
  });
  /** Ends when the input ended and each answer is written. */
  return new Promise<void>((resolve) => {
    lines.on("close", () => { Promise.allSettled([...pending]).then(() => resolve()); });
  });
}
