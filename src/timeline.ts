// The timeline: each webhook and each API call of the app in order, and the messages that changed with each one.
// With it, the page shows the chats as they were at a moment, and a session file has the requests in it.

import { randomUUID } from "node:crypto";
import type { ChatChange, Contact, Json, MessageRecord, TimelineEntry, TimelineView, Trace, TraceChats } from "./types.js";

/** The number of requests that the timeline keeps. */
export const TIMELINE_LIMIT = 1000;
/** The longest text of a request or an answer that the timeline keeps. */
const TEXT_LIMIT = 20_000;
/** The headers that the timeline shows. A different header can have a secret in it: `authorization`, or one that the app set for its webhooks. */
const SAFE_HEADER = /^(content-type|user-agent|x-hub-signature(-256)?|x-twilio-signature|x-webhook-(signature|event)|x-idempotency-key|i-twilio-idempotency-token)$/i;
const SECRET_FIELD = /^(access_?token|appsecret_proof|client_secret|app_secret|auth_?token|secret_key|api_?key|verify_token|password)$/i;
const HIDDEN = "<hidden>";

export function safeHeaders(headers: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name, value]) => value !== undefined && SAFE_HEADER.test(name)).map(([name, value]) => [name.toLowerCase(), String(value)]));
}
/** An address with no user, no password and no secret. `all`: hides each value of the query. */
export function safeUrl(raw: string, all = false): string {
  try {
    const relative = raw.startsWith("/");
    const url = new URL(raw, "http://localhost");
    url.username = "";
    url.password = "";
    for (const name of [...url.searchParams.keys()]) if (all || SECRET_FIELD.test(name)) url.searchParams.set(name, HIDDEN);
    return relative ? url.pathname + url.search : url.href;
  } catch {
    return raw.split("?")[0];
  }
}
function hide(value: Json): Json {
  if (Array.isArray(value)) return value.map(hide);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_FIELD.test(k) ? HIDDEN : k === "headers" && v && typeof v === "object" ? safeHeaders(v as Record<string, unknown>) : hide(v)]));
  return value;
}
/** A body in a form to read: JSON and forms as an object, a text as it is, and only the size of a file. */
export function readable(body: string | Uint8Array | null | undefined, type: unknown): Json {
  if (body == null || body.length === 0) return null;
  const kind = String(type ?? "").split(";")[0].trim().toLowerCase();
  if (typeof body !== "string" && kind !== "" && !/json|text|xml|urlencoded/.test(kind)) return `<${body.length} bytes of ${kind}>`;
  const text = typeof body === "string" ? body : Buffer.from(body).toString("utf8");
  if (text.length > TEXT_LIMIT) return `${text.slice(0, TEXT_LIMIT)}… <${text.length} characters>`;
  if (kind.includes("urlencoded")) {
    const out: Record<string, string | string[]> = {};
    for (const [name, value] of new URLSearchParams(text)) out[name] = Object.hasOwn(out, name) ? [out[name], value].flat() : value;
    return hide(out);
  }
  try {
    return hide(JSON.parse(text));
  } catch {
    return text;
  }
}

/** One message as one line of text. */
export function describe(m: MessageRecord): string {
  const text = m.deleted ? "deleted a message" : m.text || (m.template ? `template ${m.template.name}` : m.location ? "location" : `[${m.type}]`);
  return `${text}${m.buttons ? ` [${m.buttons.map((b) => b.title).join("] [")}]` : ""}${m.link ? ` [${m.link.label}]` : ""}`;
}

/** Puts one change into the chats. */
function apply(chats: TraceChats, change: ChatChange) {
  if (!change.message) {
    delete chats[change.contact];
    return;
  }
  const chat = (chats[change.contact] ??= { name: "", messages: [] });
  if (change.name) chat.name = change.name;
  const i = chat.messages.findIndex((m) => m.id === change.message!.id);
  if (i < 0) chat.messages.push(change.message);
  else chat.messages[i] = change.message;
}

/** The chats as they were just after the request `n`. */
export function chatsAt(trace: Trace, n: number): TraceChats {
  const chats: TraceChats = Object.fromEntries(Object.entries(trace.base).map(([id, chat]) => [id, { name: chat.name, messages: [...chat.messages] }]));
  for (const entry of trace.entries) if (entry.n <= n) for (const change of entry.changes) apply(chats, change);
  return chats;
}

export type Timeline = ReturnType<typeof createTimeline>;

export function createTimeline(contactOf: (waId: string) => Contact | null | undefined) {
  /** A new id after each reset: a page then forgets the entries that it has. */
  let id = randomUUID();
  let rev = 0;
  let count = 0;
  let base: TraceChats = {};
  let entries: TimelineEntry[] = [];
  /** The last form of each message, to find the messages that changed. */
  let known = new Map<string, Map<string, string>>();

  function attach(change: ChatChange) {
    const last = entries.at(-1);
    if (!last) return apply(base, change);
    last.changes.push(change);
    last.rev = ++rev;
  }

  /** Finds the messages of the contact that changed, and puts them at the newest request. Gives the new messages. */
  function capture(waId: string | null | undefined): MessageRecord[] {
    const contact = waId ? contactOf(waId) : null;
    if (!contact) return [];
    const seen = known.get(contact.waId) ?? new Map<string, string>();
    known.set(contact.waId, seen);
    const fresh: MessageRecord[] = [];
    for (const m of contact.messages) {
      const json = JSON.stringify(m);
      if (seen.get(m.id) === json) continue;
      const message: MessageRecord = JSON.parse(json);
      if (!seen.has(m.id)) fresh.push(message);
      seen.set(m.id, json);
      attach({ contact: contact.waId, name: contact.name, message });
    }
    return fresh;
  }

  /** A new request at the end of the timeline, with the messages that changed up to now. */
  function add(input: Omit<TimelineEntry, "n" | "rev" | "changes">): { entry: TimelineEntry; fresh: MessageRecord[] } {
    const entry: TimelineEntry = { ...input, n: ++count, rev: ++rev, changes: [] };
    entries.push(entry);
    if (entries.length > TIMELINE_LIMIT) for (const change of entries.shift()!.changes) apply(base, change);
    return { entry, fresh: capture(input.contact) };
  }
  function update(entry: TimelineEntry, more: Partial<TimelineEntry>) {
    Object.assign(entry, more, { rev: ++rev });
  }

  return {
    add, update, capture,
    /** The contact was removed: its chat ends at the newest request. */
    forget(waId: string) {
      known.delete(waId);
      attach({ contact: waId });
    },
    clear() {
      id = randomUUID();
      count = 0;
      base = {};
      entries = [];
      known = new Map();
    },
    /** The entries that changed after `since`. The chats before the first entry come only with `since` 0. */
    view(since = 0): TimelineView {
      return { id, rev, ...(since > 0 ? {} : { base }), entries: entries.filter((e) => e.rev > since) };
    },
    /** A copy of the timeline for a session file: of all contacts, or of one. */
    trace(waId?: string): Trace {
      if (!waId) return structuredClone({ base, entries });
      const out: Trace = { base: base[waId] ? { [waId]: { name: base[waId].name, messages: [...base[waId].messages] } } : {}, entries: [] };
      for (const entry of entries) {
        const changes = entry.changes.filter((c) => c.contact === waId);
        const last = out.entries.at(-1);
        if (entry.contact === waId) out.entries.push({ ...entry, changes });
        else if (last) last.changes.push(...changes);
        else for (const change of changes) apply(out.base, change);
      }
      return structuredClone(out);
    },
  };
}
