// A client of the control API of a sandbox that runs. The command line and the MCP server use it.
//
//   import { connect } from "wa-cloud-simulator/client";
//   const wa = connect({ url: "http://localhost:8790" });
//   const { replies } = await wa.send("Alice", "hi");

import { readFileSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, extname, relative, isAbsolute } from "node:path";
import { shapeOf } from "./session.js";
import type { ListShape, Location, MessageRecord, Warning } from "./types.js";

const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".mp4": "video/mp4", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".pdf": "application/pdf", ".txt": "text/plain" };
/** A PNG of one pixel, for a picture message with no file. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");

const MAX_FILE = 100 * 1024 * 1024;

/**
 * Reads a file to send as a contact. It must be a normal file of 100 MB at most.
 * `root`: the file must be in this folder, and its kind must be a known one. The MCP server sets it,
 * because a text in a chat can tell a coding agent to send a private file.
 */
function readMedia(path: string, root?: string): { bytes: Buffer; mime: string; filename: string } {
  let real: string, info: Stats;
  try {
    real = realpathSync(path);
    info = statSync(real);
  } catch {
    throw new SandboxError(`The file ${path} is not there, or this program cannot read it.`);
  }
  if (!info.isFile()) throw new SandboxError(`${path} is not a normal file.`);
  if (info.size > MAX_FILE) throw new SandboxError(`${path} is larger than 100 MB.`);
  const mime: string | undefined = MIME[extname(real).toLowerCase()];
  if (root !== undefined) {
    const inside = relative(realpathSync(root), real);
    if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) throw new SandboxError(`${path} is not in the folder ${root}. This tool sends only files of that folder. Set WACS_MEDIA_ROOT to permit a different folder.`);
    if (!mime) throw new SandboxError(`This tool sends only these kinds of file: ${Object.keys(MIME).join(" ")}.`);
  }
  return { bytes: readFileSync(real), mime: mime ?? "application/octet-stream", filename: basename(real) };
}

/** A message of a chat, as the control API of the sandbox gives it. */
export type ChatMessage = MessageRecord;

/** A contact of the sandbox, as the control API gives it. */
export interface ChatContact {
  name: string;
  waId: string;
  windowOpen: boolean;
  blocked?: boolean;
  noAccount?: boolean;
  messages: ChatMessage[];
}

/** The faults of the sandbox. */
export interface Faults {
  duplicate?: number;
  delayMs?: number;
  shuffleStatuses?: boolean;
  retry?: boolean;
  graph?: string;
  graphRate?: number;
}

/** One webhook that the sandbox sent to the app. */
export interface Delivery {
  at: number;
  kind: string;
  status?: number | null;
  ms: number;
  error?: string;
  fault?: string;
}

/** The state of the sandbox, as `GET /api/state` gives it. Only the fields that this client reads. */
export interface SandboxState {
  now: number;
  clockOffset: number;
  config: { phoneNumberId: string; displayNumber: string; webhookUrl: string; signed: boolean; graphVersion: string; windowHours: number };
  faults: Faults;
  totals: { text: number; interactive: number; template: number; media: number; failed: number; warnings: number };
  contacts: ChatContact[];
  deliveries: Delivery[];
}

/** One message as plain data, with only the parts that a reader needs. */
export interface MessageView {
  from: "contact" | "business";
  type: string;
  header?: string;
  text?: string;
  footer?: string;
  /** The titles of the reply buttons, or of the rows of a list. */
  buttons?: string[];
  /** For a list message: the text of the button that opens it, and its rows. */
  list?: ListShape;
  link?: { label: string; url: string };
  template?: { name: string; language: string; params: string[] };
  location?: Location;
  media?: { mime: string; url: string };
  status?: string;
  error?: string;
  warnings?: Warning[];
  id: string;
  at: string;
}

/** The text to look for in a message: a part of the text, or a pattern. */
export type Want = string | RegExp;

/** How long `send` and the other calls wait for the answer of the app. */
export interface WaitOptions {
  waitMs?: number;
  quietMs?: number;
}

/** The person that a call names: the identity of the contact in short. */
export interface ContactRef {
  name: string;
  number: string;
}

/** The options of `connect`. */
export interface ConnectOptions {
  url?: string;
  token?: string;
  fetch?: typeof globalThis.fetch;
}

/** The result of a call that sends as a contact. */
export interface TurnResult {
  contact: ContactRef;
  webhook: unknown;
  replies: MessageView[];
}

/** An error that the caller can show as it is: the sandbox is not there, a contact is not there, and so on. */
export class SandboxError extends Error {}

/** One message of a chat as plain data, with only the parts that a reader needs. */
export function view(m: ChatMessage): MessageView {
  const s = shapeOf(m);
  // id and at come last, so the keys of the JSON keep their order.
  const out = { from: m.dir === "in" ? "contact" : "business", type: s.type } as MessageView;
  if (s.header) out.header = s.header;
  if (s.text) out.text = s.text;
  if (s.footer) out.footer = s.footer;
  if (s.buttons) out.buttons = s.buttons;
  if (s.list) out.list = s.list;
  if (s.link) out.link = s.link;
  if (s.template) out.template = s.template;
  if (s.location) out.location = s.location;
  if (m.media) out.media = { mime: m.media.mime, url: m.media.url };
  if (m.dir === "out") out.status = m.status;
  if (m.error) out.error = m.error;
  if (m.warnings?.length) out.warnings = m.warnings;
  out.id = m.id;
  out.at = new Date(m.at).toISOString();
  return out;
}

/** One message as one line of text. */
export function line(v: MessageView): string {
  const kind = v.media || v.location ? `[${v.type}]` : "";
  const body = [kind, v.text ?? (v.template ? `template ${v.template.name}${v.template.params.length ? ` (${v.template.params.join(", ")})` : ""}` : kind ? "" : `[${v.type}]`)].filter(Boolean).join(" ");
  const buttons = v.buttons ? ` [${v.buttons.join("] [")}]` : "";
  const link = v.link ? ` <${v.link.label}: ${v.link.url}>` : "";
  const failed = v.status === "failed" ? " (not delivered)" : "";
  return `${v.from === "contact" ? "contact " : "business"}: ${body}${buttons}${link}${failed}`;
}

/**
 * Connects to a sandbox. `options`:
 * - url: the address of the sandbox. Default: WACS_URL, or http://localhost:8790.
 * - token: the token of the sandbox, when it has one. Default: WACS_TOKEN.
 * - fetch: replaceable for tests.
 */
export function connect(options: ConnectOptions = {}) {
  const url = String(options.url ?? process.env.WACS_URL ?? "http://localhost:8790").replace(/\/+$/, "");
  const token = options.token ?? process.env.WACS_TOKEN ?? "";
  const doFetch: typeof globalThis.fetch = options.fetch ?? ((...args) => globalThis.fetch(...args));

  async function api<T = unknown>(method: string, path: string, body?: unknown, mime?: string): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(`${url}${path}`, {
        method,
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(mime ? { "content-type": mime } : body ? { "content-type": "application/json" } : {}) },
        body: mime ? (body as Buffer) : body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new SandboxError(`No sandbox answers at ${url}. Start one: npx wa-cloud-simulator --webhook-url "<the webhook address of your app>" --app-secret "<the app secret of your app>". For a different address, set WACS_URL or --url.`);
    }
    const json = (await res.json().catch(() => ({}))) as { error?: string } & T;
    if (res.status === 401) throw new SandboxError(`The sandbox at ${url} has a token. Set WACS_TOKEN or --token.`);
    if (!res.ok) throw new SandboxError(json.error || `The sandbox answered ${res.status}.`);
    return json;
  }

  const state = () => api<SandboxState>("GET", "/api/state");

  /** Finds one contact by its number, its full name, or a part of its name. Capital letters do not count. */
  function pick(snap: SandboxState, who: unknown): ChatContact {
    const want = String(who ?? "").trim();
    if (!want) throw new SandboxError("Give a contact: a name or a number.");
    const digits = want.replace(/\D/g, "");
    const names = () => snap.contacts.map((c) => `${c.name} (+${c.waId})`).join(", ") || "none";
    if (digits.length >= 7 && !/[a-z]/i.test(want)) {
      const byNumber = snap.contacts.find((c) => c.waId === digits);
      if (byNumber) return byNumber;
      throw new SandboxError(`No contact has the number ${digits}. The contacts: ${names()}.`);
    }
    const low = want.toLowerCase();
    const exact = snap.contacts.filter((c) => c.name.toLowerCase() === low);
    const found = exact.length ? exact : snap.contacts.filter((c) => c.name.toLowerCase().includes(low));
    if (found.length === 1) return found[0];
    if (found.length === 0) throw new SandboxError(`No contact has the name "${want}". The contacts: ${names()}.`);
    throw new SandboxError(`${found.length} contacts fit "${want}": ${found.map((c) => `${c.name} (+${c.waId})`).join(", ")}. Use the number.`);
  }

  const outs = (contact: ChatContact) => contact.messages.filter((m) => m.dir === "out");

  /**
   * Waits for messages of the business after the first `seen` of them. It returns when the business was
   * quiet for `quietMs` after its last message, or when `waitMs` is over. `want` ends the wait at once
   * when a message has that text.
   */
  async function replies(waId: string, seen: number, { waitMs = 5000, quietMs = 500, want }: WaitOptions & { want?: Want } = {}): Promise<MessageView[]> {
    const end = Date.now() + waitMs;
    let list: ChatMessage[] = [], lastChange = 0;
    for (;;) {
      const contact = (await state()).contacts.find((c) => c.waId === waId);
      const now = contact ? outs(contact).slice(seen) : [];
      if (now.length !== list.length) lastChange = Date.now();
      list = now;
      if (want !== undefined && list.some((m) => matches(m, want))) break;
      if (want === undefined && list.length > 0 && Date.now() - lastChange >= quietMs) break;
      if (Date.now() >= end) break;
      await sleep(100);
    }
    return list.map(view);
  }

  function matches(m: ChatMessage, want: Want): boolean {
    const text = [m.header, m.text, m.footer, m.template?.name, ...(m.template?.params ?? []).map((p) => p.value), m.list?.button, ...(m.buttons ?? []).flatMap((b) => [b.section, b.title, b.description])].filter(Boolean).join("\n");
    return want instanceof RegExp ? want.test(text) : text.toLowerCase().includes(String(want).toLowerCase());
  }

  /** Does `act` as a contact, then waits for the answer of the business. `waitMs` 0: no wait. */
  async function turn(who: unknown, act: (contact: ChatContact) => Promise<{ webhook?: unknown }> | { webhook?: unknown }, wait: WaitOptions = {}): Promise<TurnResult> {
    const contact = pick(await state(), who);
    const seen = outs(contact).length;
    const sent = await act(contact);
    const waitMs = wait.waitMs ?? 5000;
    const got = waitMs > 0 ? await replies(contact.waId, seen, { ...wait, waitMs }) : [];
    return { contact: { name: contact.name, number: contact.waId }, webhook: sent.webhook ?? null, replies: got };
  }

  return {
    url,
    state,

    /** The sandbox in short: the settings, the clock, the faults and the contacts. */
    async status() {
      const s = await state();
      const on = Object.entries(s.faults).filter(([k, v]) => (k === "graph" ? v !== "none" : k === "graphRate" ? false : Boolean(v))).map(([k, v]) => `${k}=${v}`);
      return {
        url,
        graphBase: url,
        phoneNumberId: s.config.phoneNumberId,
        businessNumber: s.config.displayNumber,
        webhookUrl: s.config.webhookUrl,
        signed: s.config.signed,
        graphVersion: s.config.graphVersion,
        clock: new Date(s.now).toISOString(),
        clockAheadHours: Number((s.clockOffset / 3600_000).toFixed(2)),
        windowHours: s.config.windowHours,
        faults: on,
        businessMessages: { text: s.totals.text, buttons: s.totals.interactive, template: s.totals.template, media: s.totals.media, failed: s.totals.failed, warnings: s.totals.warnings },
        contacts: s.contacts.map((c) => ({ name: c.name, number: c.waId, messages: c.messages.length, windowOpen: c.windowOpen, ...(c.blocked ? { blocked: true } : {}), ...(c.noAccount ? { noAccount: true } : {}) })),
      };
    },

    /** Adds one contact. No name: a random name. No number: a random number. */
    async add({ name, number }: { name?: string; number?: string } = {}): Promise<ContactRef> {
      const { contact } = await api<{ contact: string }>("POST", "/api/contacts", { name, waId: number });
      const made = (await state()).contacts.find((c) => c.waId === contact);
      return { name: made!.name, number: made!.waId };
    },

    async remove(who: unknown): Promise<ContactRef> {
      const contact = pick(await state(), who);
      await api("DELETE", `/api/contacts/${contact.waId}`);
      return { name: contact.name, number: contact.waId };
    },

    /** The contact sends a text. The result has the messages that the business sent as its answer. */
    send: (who: unknown, text: unknown, wait?: WaitOptions) => turn(who, (c) => api<{ webhook?: unknown }>("POST", `/api/contacts/${c.waId}/messages`, { type: "text", text: String(text) }), wait),

    /** The contact taps the reply button with this title, or picks the row of a list, on the newest message that has it. */
    tap: (who: unknown, title: unknown, wait?: WaitOptions) =>
      turn(who, (c) => {
        const low = String(title).trim().toLowerCase();
        const from = [...outs(c)].reverse().find((m) => m.buttons?.some((b) => b.title.toLowerCase() === low));
        if (!from) {
          const last = [...outs(c)].reverse().find((m) => m.buttons?.length);
          throw new SandboxError(`No message of the business to ${c.name} has the button "${title}".${last ? ` The newest buttons: [${last.buttons!.map((b) => b.title).join("] [")}].` : " No message has buttons."}`);
        }
        const button = from.buttons!.find((b) => b.title.toLowerCase() === low)!;
        return api<{ webhook?: unknown }>("POST", `/api/contacts/${c.waId}/messages`, { type: "button", id: button.id, title: button.title, contextId: from.id });
      }, wait),

    /** The contact sends a file of this computer, or a picture of one pixel when there is no path. */
    sendMedia: (who: unknown, { path, caption = "", kind, root }: { path?: string; caption?: string; kind?: string; root?: string } = {}, wait?: WaitOptions) =>
      turn(who, (c) => {
        const { bytes, mime, filename } = path ? readMedia(path, root) : { bytes: PIXEL, mime: "image/png", filename: "pixel.png" };
        const query = new URLSearchParams({ caption, filename, ...(kind ? { kind } : {}) });
        return api<{ webhook?: unknown }>("POST", `/api/contacts/${c.waId}/media?${query}`, bytes, mime);
      }, wait),

    /** The contact sends a location. */
    sendLocation: (who: unknown, latitude: unknown, longitude: unknown, wait?: WaitOptions) => turn(who, (c) => api<{ webhook?: unknown }>("POST", `/api/contacts/${c.waId}/messages`, { type: "location", latitude: Number(latitude), longitude: Number(longitude) }), wait),

    /** The messages of one chat, oldest first. `last`: only that number of the newest messages. */
    async chat(who: unknown, { last }: { last?: number } = {}) {
      const contact = pick(await state(), who);
      const all = contact.messages.map(view);
      return { contact: { name: contact.name, number: contact.waId, windowOpen: contact.windowOpen }, messages: last ? all.slice(-last) : all };
    },

    /**
     * Waits for a message of the business with this text, in the chat as it is now or in the time to come.
     * `after`: do not look at the first `after` messages of the business. The result has `found`, or null.
     */
    async expect(who: unknown, want: Want, { waitMs = 5000, after = 0 }: { waitMs?: number; after?: number } = {}) {
      const contact = pick(await state(), who);
      const got = await replies(contact.waId, after, { waitMs, want });
      const all = (await state()).contacts.find((c) => c.waId === contact.waId);
      const found = all ? outs(all).slice(after).find((m) => matches(m, want)) : undefined;
      return { contact: { name: contact.name, number: contact.waId }, found: found ? view(found) : null, seen: got };
    },

    /** The contact opens the chat: the messages of the business become read. */
    async read(who: unknown): Promise<ContactRef> {
      const contact = pick(await state(), who);
      await api("POST", `/api/contacts/${contact.waId}/read`);
      return { name: contact.name, number: contact.waId };
    },

    /** Closes the customer service window of a contact: the next message that is not a template fails. */
    async closeWindow(who: unknown): Promise<ContactRef> {
      const contact = pick(await state(), who);
      await api("POST", `/api/contacts/${contact.waId}/close-window`);
      return { name: contact.name, number: contact.waId };
    },

    /** Sets `blocked` or `noAccount` of a contact. */
    async flags(who: unknown, flags: { blocked?: boolean; noAccount?: boolean }) {
      const contact = pick(await state(), who);
      await api("POST", `/api/contacts/${contact.waId}/flags`, flags);
      return { name: contact.name, number: contact.waId, ...flags };
    },

    /** The last webhooks that the sandbox sent to the app, oldest first. */
    async webhooks({ last = 20 }: { last?: number } = {}) {
      const s = await state();
      return s.deliveries.slice(-last).map((d) => ({ at: new Date(d.at).toISOString(), kind: d.kind, status: d.status ?? null, ms: d.ms, ...(d.error ? { error: d.error } : {}), ...(d.fault ? { fault: d.fault } : {}) }));
    },

    /** Moves the clock of the sandbox forward, or back to the real time. */
    async clock({ advanceHours, reset }: { advanceHours?: number; reset?: boolean } = {}) {
      const out = await api<{ now: number; clockOffset: number }>("POST", "/api/clock", reset ? { reset: true } : { advanceHours: Number(advanceHours) || 0 });
      return { clock: new Date(out.now).toISOString(), clockAheadHours: Number((out.clockOffset / 3600_000).toFixed(2)) };
    },

    /** Sets faults: { duplicate, delayMs, shuffleStatuses, retry, graph, graphRate }. The result has all faults. */
    faults: (faults: Faults = {}) => api<Faults>("POST", "/api/faults", faults),

    /** Deletes all contacts and chats. */
    reset: () => api<{ ok?: boolean }>("POST", "/api/reset"),
  };
}

/** A client of the control API, as `connect` gives it. */
export type Client = ReturnType<typeof connect>;
