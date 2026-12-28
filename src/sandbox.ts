// wa-cloud-simulator: a local stand-in for the WhatsApp Cloud API, with fake contacts that a person controls.
// It is an independent project. It is not affiliated with Meta or WhatsApp.
//
// The payloads follow the public Cloud API documents as the authors read them. docs/COVERAGE.md
// records each payload and the date of the last check. Agreement with this sandbox does not
// prove agreement with Meta.

import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { CATEGORIES, CHECKED, GRAPH_VERSION, LIMITS, isCategory } from "./meta.js";
import { providerOf } from "./providers/index.js";
import { graphError } from "./providers/meta.js";
import { ROOT } from "./root.js";
import { DEFAULT_MASKS, SESSION_FORMAT, replay, selectContacts, shapeOf } from "./session.js";
import { TIMELINE_LIMIT, createTimeline, describe, readable, safeHeaders, safeUrl } from "./timeline.js";
import type {
  Action, Auto, AutoInput, AutoManyInput, BusinessMessageInput, Config, Contact, ContactFlags, ContactMessage, Delivery, DeliveryExtra,
  ErrorLike, Faults, FaultsInput, FetchLike, IdHint, InboundEvent, Json, MediaFile, MessageRecord, MessageView, NewContact, NewContacts, PriceRow,
  Prices, PricesInput, ProviderContext, RecordStatus, ReplayOptions, Sandbox, SandboxOptions, SandboxState, Session, SessionContact, SessionStep, Shape,
  StatusReason, WebhookKind, WebhookRequest,
} from "./types.js";

export type { Sandbox, SandboxOptions } from "./types.js";

/** The state that the data file keeps. */
interface State {
  contacts: Record<string, Contact>;
  order: string[];
  deliveries: Delivery[];
  seq: number;
  prices: Prices;
}

/** A session in record. */
interface Recording {
  startedAt: number;
  steps: SessionStep[];
  /** The key of each number in the session file. */
  keys: Map<string, string>;
  contacts: SessionContact[];
  /** The number in the last key. */
  lastKey: number;
  /** The bytes of the media files in the steps, in Base64. */
  dataSize: number;
  /** True when the first steps are gone. */
  cut: boolean;
}

/** The limits of the record that is always on. */
const HISTORY_STEPS = 5000;
const HISTORY_DATA = 20_000_000;

/** What `resend` needs to send a webhook again. It can have a secret in it, so it never leaves the sandbox. */
interface SentWebhook {
  kind: WebhookKind;
  payload: Json;
  extra: DeliveryExtra;
  request: WebhookRequest;
}

/** The names of this computer in a Host header. */
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** A page with its compiled script in it. The script is in dist/pages after a build. */
const pages = new Map<string, string>();
function page(name: string): string {
  if (!pages.has(name)) {
    const script = readFileSync(join(ROOT, "dist", "pages", `${name}.js`), "utf8").replace(/<\/script/gi, "<\\/script");
    pages.set(name, readFileSync(join(ROOT, "pages", `${name}.html`), "utf8").replace("/*PAGE_SCRIPT*/", () => script));
  }
  return pages.get(name)!;
}
const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const MAX_BODY = 100 * 1024 * 1024;
const TYPING_MS = 25_000;

/** The sets of names for a random contact. `--names` selects one. */
export const NAME_SETS: Record<string, { first: string[]; last: string[] }> = {
  en: {
    first: ["Alice", "Ben", "Chloe", "Daniel", "Emma", "Frank", "Grace", "Henry", "Isla", "Jack", "Kate", "Liam", "Mia", "Noah", "Olivia", "Paul", "Quinn", "Ruby", "Sam", "Tessa", "Uma", "Victor", "Wendy", "Xavier", "Yara", "Zoe", "Adam", "Clara", "Ethan", "Lucy"],
    last: ["Adams", "Baker", "Carter", "Davis", "Evans", "Foster", "Green", "Hall", "Irwin", "Jones", "King", "Lewis", "Miller", "Nelson", "Owens", "Parker", "Reed", "Stone", "Turner", "Walker"],
  },
  es: {
    first: ["Ana", "Beto", "Carla", "Diego", "Elena", "Fabián", "Gabriela", "Hugo", "Inés", "Julián", "Karina", "Luis", "Marta", "Nicolás", "Olga", "Pablo", "Rocío", "Sergio", "Teresa", "Ulises", "Valeria", "Walter", "Ximena", "Yolanda", "Zoe", "Andrés", "Camila", "Tomás", "Lucía", "Mateo"],
    last: ["Rojas", "Soto", "Pérez", "Muñoz", "Díaz", "Silva", "Torres", "Vargas", "Castro", "Romero", "Herrera", "Medina", "Aguilar", "Flores", "Reyes", "Morales", "Ortiz", "Gómez", "Núñez", "Vega"],
  },
};
const DEFAULT_NAMES = "en";
/**
 * Area codes of country code 1 for a random number. No area code is kept for tests. The numbering plan keeps
 * the numbers 555-0100 to 555-0199 of each area code for numbers that are not real.
 */
const AREA_CODES = ["202", "206", "212", "213", "214", "216", "303", "305", "312", "313", "314", "404", "412", "415", "503", "504", "512", "602", "612", "615", "617", "619", "702", "713", "801", "808", "816", "901", "907", "916"];

/** The key of a name set, or an error that lists the keys. */
function nameSet(value: unknown): string {
  const key = String(value ?? DEFAULT_NAMES).trim().toLowerCase();
  if (!Object.hasOwn(NAME_SETS, key)) throw new Error(`Unknown name set "${value}". Use one of: ${Object.keys(NAME_SETS).join(", ")}.`);
  return key;
}

function digits(value: unknown): string {
  return String(value ?? "").replace(/\D/g, "");
}

/**
 * Makes one sandbox. `options`:
 * - provider: the provider that the sandbox stands in for. Default "meta": the WhatsApp Cloud API of Meta.
 *   See src/providers/index.ts for the others.
 * - webhookUrl: where the app under test gets its webhooks.
 * - appSecret: the key of the X-Hub-Signature-256 signature.
 * - phoneNumberId, displayNumber, businessAccountId: the identity of the business line.
 * - windowHours: the length of the customer service window. Default 24.
 * - concurrency: the largest number of webhooks in flight at one time. The others wait in a line. Default 4. 0: no limit.
 * - dataFile: a JSON file that keeps the contacts, the chats, the prices and the clock between runs. The media files
 *   go to the folder `<dataFile>.media`. No value: memory only.
 * - autosave: true saves each change to dataFile. false does not save. No value: as the file says, and on when
 *   there is no file.
 * - numberPrefix: the start of a generated contact number. Default "1": country code 1. Such a number is
 *   <area code> 555 01XX, the range that the numbering plan keeps for numbers that are not real.
 * - names: the set of names for a random contact: "en" or "es". Default "en".
 * - allowHosts: more host names that the sandbox answers to. It answers to localhost and to
 *   host.docker.internal. A request with a different Host header gets status 403, because a page of a hostile
 *   site can point its own name at this computer. Give the name of a tunnel here.
 * - token: a secret for the control API. No value: no check, which is correct when only you can reach the
 *   port. With a value, a request to /api/ needs the header `authorization: Bearer <token>`. The page gets
 *   the token from its address, `/#token=<token>`, and keeps it for that tab.
 * - strict: true refuses a send request that breaks a documented limit, with error 100: a length over its limit,
 *   two buttons with the same id or title, or two list rows with the same id. Default: the message passes with a warning. Not for "twilio".
 * - statusUrl, signBase, accountSid: for the provider "twilio" only. statusUrl: where the status callbacks go
 *   when a message has no StatusCallback. No value: no status callback. signBase: the public address of the
 *   app, for example "https://bot.example.com", when the app checks the signature with that address and not
 *   with the address that the sandbox posts to. accountSid: the Account SID in the webhooks.
 * - retryDelays: the pauses in milliseconds before each new try of a failed webhook, when the retry fault is on. Default [0, 3000, 12000]. Meta tries again at once, then less and less often for 7 days.
 * - now, fetch, random: replaceable for tests.
 */
export function createSandbox(options: SandboxOptions = {}): Sandbox {
  const provider = providerOf(options.provider);
  if (options.strict && provider.name === "twilio") throw new Error("The option strict is for the Meta format only. The provider twilio does not have it.");
  const cfg: Config = {
    provider: provider.name,
    webhookUrl: options.webhookUrl ?? "http://localhost:8787/webhook",
    appSecret: options.appSecret ?? "",
    phoneNumberId: options.phoneNumberId ?? "100000000000001",
    displayNumber: digits(options.displayNumber ?? "15550001000"),
    businessAccountId: options.businessAccountId ?? "200000000000001",
    windowHours: Number(options.windowHours ?? 24),
    concurrency: Math.max(0, Math.floor(Number(options.concurrency ?? 4)) || 0),
    dataFile: options.dataFile ?? null,
    numberPrefix: digits(options.numberPrefix ?? "1"),
    names: nameSet(options.names),
    token: String(options.token ?? ""),
    allowHosts: (options.allowHosts ?? []).map((name) => String(name).trim().toLowerCase()).filter(Boolean),
    strict: options.strict === true,
    retryDelays: Array.isArray(options.retryDelays) ? options.retryDelays.map(Number) : [0, 3000, 12000],
    /** More headers for each webhook. Some providers let the app set them. */
    webhookHeaders: {},
    statusUrl: options.statusUrl ?? "",
    signBase: String(options.signBase ?? "").replace(/\/+$/, ""),
    accountSid: options.accountSid ?? "AC00000000000000000000000000000001",
    realNow: options.now ?? (() => Date.now()),
    random: options.random ?? Math.random,
    fetch: options.fetch ?? ((...args: Parameters<FetchLike>) => globalThis.fetch(...args)),
    now: () => cfg.realNow() + clockOffset,
  };

  const noPrices = (): Prices => ({ currency: "USD", freeServicePerMonth: LIMITS.freeServicePerMonth, rows: [], templates: {} });
  let state: State = { contacts: {}, order: [], deliveries: [], seq: 0, prices: noPrices() };

  // The clock of the sandbox: the real time plus the hours that a person added.
  // `cfg.now` reads it.
  let clockOffset = 0;
  const chance = (p: number) => p > 0 && cfg.random() < p;

  /** Failures that production causes. All are off at the start. */
  const faults: Faults = { duplicate: 0, delayMs: 0, shuffleStatuses: false, retry: false, graph: "none", graphRate: 1 };
  /** The Graph API versions in the paths of the send requests. The page shows them next to the version of the sandbox. */
  const versions = new Set<string>();
  /** The steps of the session in record, or null. */
  let recording: Recording | null = null;
  const newRecording = (): Recording => ({ startedAt: cfg.realNow(), steps: [], keys: new Map(), contacts: [], lastKey: 0, dataSize: 0, cut: false });
  /** The record that is always on, from the start or the last reset. */
  let history = newRecording();
  const timeline = createTimeline((waId) => state.contacts[waId]);
  /** The webhooks of the timeline, by their place in it. */
  const sent = new Map<number, SentWebhook>();
  /** Media bytes stay in memory. They are not saved to the data file. */
  const media = new Map<string, MediaFile>();
  const listeners = new Set<() => void>();
  const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** The autosave choice in the data file, or undefined. */
  let loaded: unknown;
  if (cfg.dataFile && existsSync(cfg.dataFile)) {
    try {
      const { autosave, clockOffset: offset, ...saved } = JSON.parse(readFileSync(cfg.dataFile, "utf8"));
      loaded = autosave;
      if (saved.contacts && typeof saved.contacts === "object" && options.autosave !== false) {
        state = { deliveries: [], seq: 0, order: Object.keys(saved.contacts), prices: noPrices(), ...saved };
        clockOffset = Number(offset) || 0;
      }
    } catch {
      // A damaged file starts an empty sandbox. The next save replaces it.
    }
  }

  // The chats of the data file are from before the timeline.
  for (const id of Object.keys(state.contacts)) timeline.capture(id);

  /** True while each change goes to the data file. */
  let saving = Boolean(cfg.dataFile) && (options.autosave ?? loaded !== false);
  const mediaDir = cfg.dataFile ? `${cfg.dataFile}.media` : null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  function writeNow() {
    clearTimeout(saveTimer ?? undefined);
    saveTimer = null;
    if (!saving) return;
    try {
      mkdirSync(dirname(cfg.dataFile!), { recursive: true });
      writeFileSync(cfg.dataFile!, JSON.stringify({ autosave: true, clockOffset, ...state }));
    } catch {
      // The sandbox continues in memory.
    }
  }
  function writeMedia(file: MediaFile) {
    if (!saving) return;
    try {
      mkdirSync(mediaDir!, { recursive: true });
      writeFileSync(join(mediaDir!, file.id), file.bytes);
      writeFileSync(join(mediaDir!, `${file.id}.json`), JSON.stringify({ id: file.id, at: file.at, mime: file.mime, sha256: file.sha256, uploaded: file.uploaded }));
    } catch {
      // The file stays in memory.
    }
  }
  /** A media file: from memory, or from the folder of the data file after a restart. */
  function getMedia(id: unknown): MediaFile | undefined {
    const key = String(id);
    if (media.has(key) || !mediaDir || !/^\d+$/.test(key)) return media.get(key);
    try {
      const file: MediaFile = { ...JSON.parse(readFileSync(join(mediaDir, `${key}.json`), "utf8")), bytes: readFileSync(join(mediaDir, key)) };
      media.set(key, file);
      return file;
    } catch {
      return undefined;
    }
  }
  /** Sets the save of each change on or off. Off deletes the saved state: the next start is empty. */
  function setAutosave(on: unknown): boolean {
    if (!cfg.dataFile) throw new Error("This sandbox has no data file. Start it with the option dataFile.");
    saving = Boolean(on);
    if (saving) {
      writeNow();
      for (const file of media.values()) writeMedia(file);
    } else {
      clearTimeout(saveTimer ?? undefined);
      saveTimer = null;
      try {
        // The file keeps only the choice, so that the next start does not save again.
        writeFileSync(cfg.dataFile, JSON.stringify({ autosave: false }));
        rmSync(mediaDir!, { recursive: true, force: true });
      } catch {
        // No file to delete.
      }
    }
    changed();
    return saving;
  }
  function onChange(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  /** Waits until `test()` gives a value that is not false, or until the time is over. Gives that value, or null. */
  function waitFor<T>(test: () => T, timeoutMs = 5000): Promise<T | null> {
    return new Promise<T | null>((resolve) => {
      const first = test();
      if (first) return resolve(first);
      const done = (value: T | null) => { clearTimeout(timer); off(); resolve(value); };
      const off = onChange(() => { const v = test(); if (v) done(v); });
      const timer = setTimeout(() => done(null), timeoutMs);
    });
  }
  function changed() {
    for (const listener of [...listeners]) listener();
    if (!saving || saveTimer) return;
    saveTimer = setTimeout(writeNow, 200);
    saveTimer.unref?.();
  }

  /** A new message id, in the form of the provider. */
  const newId = (hint?: IdHint) => provider.messageId(ctx, hint);

  function seconds() {
    return String(Math.floor(cfg.now() / 1000));
  }

  // ---- Contacts ----

  function randomContact() {
    const { first, last } = NAME_SETS[cfg.names];
    const pick = (list: string[]) => list[Math.floor(Math.random() * list.length)];
    return { name: `${pick(first)} ${pick(last)}` };
  }

  function freeNumber(prefix: string): string {
    const tail = (n: number) => String(Math.floor(Math.random() * 10 ** n)).padStart(n, "0");
    for (let i = 0; i < 1000; i++) {
      let waId = `${prefix}${tail(8)}`;
      if (prefix.startsWith("1")) {
        // Country code 1: 11 digits. With an area code or less in the start, the number is <area code> 555 01XX.
        const start = prefix === "1" ? `1${AREA_CODES[Math.floor(Math.random() * AREA_CODES.length)]}` : prefix;
        waId = start.length <= 4 ? `${start.padEnd(4, "0")}55501${tail(2)}` : `${start}${tail(Math.max(2, 11 - start.length))}`;
      }
      if (!state.contacts[waId]) return waId;
    }
    throw new Error("no free number");
  }

  function addContact(input: NewContact = {}): Contact {
    const waId = digits(input.waId) || freeNumber(digits(input.prefix) || cfg.numberPrefix);
    if (waId.length < 7 || waId.length > 15) throw new Error("A number has 7 to 15 digits.");
    if (state.contacts[waId]) throw new Error("That number is in use.");
    const name = String(input.name ?? "").trim().slice(0, 60) || randomContact().name;
    state.contacts[waId] = {
      waId,
      name,
      messages: [],
      lastInboundAt: 0,
      unread: 0,
      typing: false,
      counts: { text: 0, interactive: 0, template: 0, media: 0, failed: 0 },
      blocked: false,
      noAccount: false,
      auto: null,
      ...(input.replayOf ? { replayOf: digits(input.replayOf) } : {}),
    };
    state.order.push(waId);
    changed();
    return state.contacts[waId];
  }

  /** Many contacts: `contacts` (a list of { name, waId }), or `names`, or `count`. A wrong or used number stops the call before a contact is made. */
  function addContacts(input: NewContacts = {}): Contact[] {
    const out: Contact[] = [];
    if (Array.isArray(input.contacts)) {
      const list = input.contacts.slice(0, 500);
      const seen = new Set();
      for (const entry of list) {
        const waId = digits(entry?.waId);
        if (!waId) continue;
        if (waId.length < 7 || waId.length > 15) throw new Error(`A number has 7 to 15 digits: ${waId}`);
        if (state.contacts[waId] || seen.has(waId)) throw new Error(`That number is in use: ${waId}`);
        seen.add(waId);
      }
      for (const entry of list) out.push(addContact({ name: entry?.name, waId: entry?.waId, prefix: input.prefix }));
      return out;
    }
    const names = Array.isArray(input.names) ? input.names : [];
    const count = Math.max(0, Math.min(500, names.length || Number(input.count) || 0));
    for (let i = 0; i < count; i++) out.push(addContact({ name: names[i], prefix: input.prefix }));
    return out;
  }

  function removeContact(waId: string): boolean {
    if (!state.contacts[waId]) return false;
    delete state.contacts[waId];
    state.order = state.order.filter((id) => id !== waId);
    timeline.forget(waId);
    // The record that is always on has only the contacts that exist.
    const key = history.keys.get(waId);
    if (key) {
      history.keys.delete(waId);
      history.contacts = history.contacts.filter((c) => c.key !== key);
      history.steps = history.steps.filter((s) => s.contact !== key);
    }
    changed();
    return true;
  }

  function reset() {
    state = { contacts: {}, order: [], deliveries: [], seq: 0, prices: state.prices };
    media.clear();
    if (saving) rmSync(mediaDir!, { recursive: true, force: true });
    clockOffset = 0;
    recording = null;
    history = newRecording();
    timeline.clear();
    sent.clear();
    changed();
  }

  function windowOpen(contact: Contact): boolean {
    return contact.lastInboundAt > 0 && cfg.now() - contact.lastInboundAt < cfg.windowHours * 3600_000;
  }

  // ---- Webhooks to the app under test ----

  // Webhooks in flight. A burst of contacts must not open more connections than a local app accepts.
  let inFlight = 0;
  const line: Array<() => void> = [];
  async function takeSlot() {
    if (cfg.concurrency > 0 && inFlight >= cfg.concurrency) await new Promise<void>((resolve) => line.push(resolve));
    else inFlight += 1;
  }
  function freeSlot() {
    const next = line.shift();
    if (next) next();
    else inFlight -= 1;
  }
  /** Selects the set of names for the next random contacts. */
  function setNames(value: unknown): string {
    cfg.names = nameSet(value);
    changed();
    return cfg.names;
  }

  function setConcurrency(value: unknown) {
    cfg.concurrency = Math.max(0, Math.floor(Number(value)) || 0);
    while (line.length > 0 && (cfg.concurrency === 0 || inFlight < cfg.concurrency)) {
      inFlight += 1;
      line.shift()!();
    }
    changed();
  }

  /** Reads the start of an answer. The webhook does not wait for it: an app can keep its answer open. */
  function startOf(res: Response, got: (text: string) => void) {
    (async () => {
      const reader = res.body?.getReader?.();
      if (!reader) return;
      const chunks: Uint8Array[] = [];
      let size = 0;
      const timer = setTimeout(() => reader.cancel().catch(() => {}), 1000);
      timer.unref?.();
      while (size < 4000) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.length;
      }
      clearTimeout(timer);
      reader.cancel().catch(() => {});
      if (size > 0) got(Buffer.concat(chunks).toString("utf8"));
    })().catch(() => {
      // The app closed the connection. The status is in the timeline.
    });
  }

  /** Sends one webhook of the timeline again, with the same bytes and the same signature. */
  async function resend(n: number): Promise<Delivery> {
    const old = sent.get(Number(n));
    if (!old) throw new Error(`The timeline has no webhook ${n}.`);
    return post(old.kind, old.payload, "sent again", old.extra, old.request);
  }

  /**
   * One webhook, with the faults that are on: a pause, a second copy, new tries after a failure.
   * `extra` goes to the provider with the payload: the contact and the message that the webhook is about.
   */
  async function deliver(kind: WebhookKind, payload: Json, given: DeliveryExtra = {}): Promise<Delivery> {
    // One id for the webhook and for each copy and new try of it.
    const extra = { ...given, deliveryId: randomUUID() };
    if (faults.delayMs > 0) await sleep(faults.delayMs);
    const entry = await post(kind, payload, faults.delayMs > 0 ? "late" : null, extra);
    if (entry.error && faults.retry) {
      (async () => {
        for (let i = 0; i < cfg.retryDelays.length; i++) {
          await sleep(cfg.retryDelays[i]);
          if (!faults.retry) return;
          const again = await post(kind, payload, `retry ${i + 1}`, extra);
          if (!again.error) return;
        }
      })();
    } else if (!entry.error && chance(faults.duplicate)) {
      const timer = setTimeout(() => post(kind, payload, "duplicate", extra), 250);
      timer.unref?.();
    }
    return entry;
  }

  /** `copy`: the bytes of an earlier webhook, to send it again as it was. */
  async function post(kind: WebhookKind, payload: Json, fault: string | null, extra: DeliveryExtra, copy?: WebhookRequest): Promise<Delivery> {
    await takeSlot();
    const request = copy ?? provider.request(ctx, kind, payload, extra);
    const { entry: item } = timeline.add({
      at: cfg.now(), realAt: cfg.realNow(), dir: "webhook", kind, contact: extra.contact?.waId ?? null,
      label: extra.label ?? (kind === "status" ? `status: ${extra.status ?? "unknown"}` : extra.record ? describe(extra.record) : kind),
      method: "POST", url: safeUrl(request.url, true), headers: safeHeaders(request.headers), request: readable(request.body, request.headers["content-type"]),
      status: null, response: null, error: null, ms: 0, fault,
    });
    sent.set(item.n, { kind, payload, extra, request });
    sent.delete(item.n - TIMELINE_LIMIT);
    changed();
    const entry: Delivery = { at: cfg.now(), kind, status: 0, error: null, ms: 0, fault, payload };
    const started = Date.now();
    try {
      const res = await cfg.fetch(request.url, { method: "POST", headers: request.headers, body: request.body });
      entry.status = res.status;
      const type = res.headers?.get("content-type");
      if (!provider.accepted(res.status)) {
        const text = await res.text();
        timeline.update(item, { response: readable(text, type) });
        entry.error = text.slice(0, 300) || `status ${res.status}`;
      }
      // Some providers take the answer of the app as its next message. A copy of a webhook must not send it again.
      else if (provider.answer && fault !== "duplicate" && !copy) {
        startOf(res.clone(), (text) => timeline.update(item, { response: readable(text, type) }));
        entry.error = (await provider.answer(ctx, kind, res, extra)) || null;
      } else startOf(res, (text) => { timeline.update(item, { response: readable(text, type) }); changed(); });
    } catch (error) {
      const e = error as ErrorLike;
      entry.error = `No answer from ${request.url}: ${e?.cause?.code ?? e?.message ?? error}`;
    }
    freeSlot();
    entry.ms = Date.now() - started;
    timeline.update(item, { status: entry.status, error: entry.error, ms: entry.ms });
    timeline.capture(item.contact);
    state.deliveries.push(entry);
    if (state.deliveries.length > 200) state.deliveries.splice(0, state.deliveries.length - 200);
    changed();
    return entry;
  }

  // ---- Prices ----

  function categoryOf(record: MessageRecord) {
    if (record.type !== "template") return "service";
    // A missing name reads the key "undefined", as before.
    const set = state.prices.templates[String(record.template?.name)];
    return isCategory(set) ? set : "utility";
  }
  /** The price row of a number: the row with the longest start that fits. A row with an empty start fits all numbers. */
  function priceRow(waId: string): PriceRow | null {
    let best: PriceRow | null = null;
    for (const row of state.prices.rows) {
      const prefix = digits(row.prefix);
      if (waId.startsWith(prefix) && (!best || prefix.length > digits(best.prefix).length)) best = row;
    }
    return best;
  }
  /**
   * The ids of the service messages with no charge: the first ones of each month, for the business number.
   * Since 1 October 2026 Meta charges a service message, after this free number.
   */
  function freeIds() {
    const free = new Set<string>();
    const limit = Number(state.prices.freeServicePerMonth ?? LIMITS.freeServicePerMonth);
    const all: MessageRecord[] = [];
    for (const g of Object.values(state.contacts)) for (const m of g.messages) if (m.dir === "out" && m.status !== "failed" && categoryOf(m) === "service") all.push(m);
    all.sort((a, b) => a.at - b.at);
    const used = new Map<string, number>();
    for (const m of all) {
      const month = new Date(m.at).toISOString().slice(0, 7);
      const n = used.get(month) ?? 0;
      if (n < limit) free.add(m.id);
      used.set(month, n + 1);
    }
    return free;
  }
  function pricingOf(record: MessageRecord) {
    const category = categoryOf(record);
    if (category === "service" && freeIds().has(record.id)) return { billable: false, pricing_model: "PMP", type: "free_customer_service", category, subtype: "free_tier" };
    return { billable: true, pricing_model: "PMP", type: "regular", category };
  }
  function costOf(record: MessageRecord, contact: Contact, free: Set<string> | undefined): number {
    if (record.dir !== "out" || record.status === "failed" || free?.has(record.id)) return 0;
    return Number(priceRow(contact.waId)?.[categoryOf(record)]) || 0;
  }
  function setPrices(input: PricesInput = {}): Prices {
    const rows: PriceRow[] = [];
    for (const row of Array.isArray(input.rows) ? input.rows.slice(0, 300) : state.prices.rows) {
      const clean: PriceRow = { prefix: digits(row?.prefix), label: String(row?.label ?? "").slice(0, 40) };
      for (const c of CATEGORIES) clean[c] = Math.max(0, Number(row?.[c]) || 0);
      rows.push(clean);
    }
    const templates: Prices["templates"] = {};
    for (const [name, category] of Object.entries(input.templates ?? state.prices.templates)) if (isCategory(category)) templates[String(name)] = category;
    const free = input.freeServicePerMonth ?? state.prices.freeServicePerMonth ?? LIMITS.freeServicePerMonth;
    state.prices = { currency: String(input.currency ?? state.prices.currency).slice(0, 8) || "USD", freeServicePerMonth: Math.max(0, Math.floor(Number(free)) || 0), rows, templates };
    changed();
    return state.prices;
  }

  // ---- The record of a session ----

  function note(waId: string | null, step: { do: Action } | { expect: Shape }) {
    if (recording) addStep(recording, waId, step);
    const data = "do" in step ? step.do.data : undefined;
    if (data && history.dataSize + data.length > HISTORY_DATA) {
      // Too many files: the step keeps the size of the file, and a replay sends a file with other bytes.
      const { data: _, ...rest } = (step as { do: Action }).do;
      addStep(history, waId, { do: rest });
    } else {
      history.dataSize += data?.length ?? 0;
      addStep(history, waId, step);
    }
    if (history.steps.length > HISTORY_STEPS) {
      history.dataSize -= history.steps.shift()!.do?.data?.length ?? 0;
      history.cut = true;
    }
    changed();
  }
  function addStep(to: Recording, waId: string | null, step: { do: Action } | { expect: Shape }) {
    let key: string | null | undefined = null;
    if (waId) {
      key = to.keys.get(waId);
      if (!key) {
        key = `c${(to.lastKey += 1)}`;
        to.keys.set(waId, key);
        to.contacts.push({ key, name: state.contacts[waId]?.name ?? "", waId });
      }
    }
    to.steps.push({ at: cfg.realNow() - to.startedAt, ...(key ? { contact: key } : {}), ...step });
  }
  /** How many messages of the same direction came after this one. 0: it is the last one. */
  function backOf(contact: Contact, id: string, dir: "in" | "out"): number {
    const list = contact.messages.filter((m) => m.dir === dir);
    const i = list.findIndex((m) => m.id === id);
    return i < 0 ? 0 : list.length - 1 - i;
  }
  function startRecording() {
    recording = newRecording();
    changed();
    return true;
  }
  const sessionOf = (from: Recording): Session => ({ format: SESSION_FORMAT, version: 1, graphVersion: GRAPH_VERSION, recordedAt: new Date(from.startedAt).toISOString(), masks: DEFAULT_MASKS, contacts: from.contacts, steps: from.steps, ...(from.cut ? { cut: true } : {}) });
  /** The record that is always on, with its requests. With no number: all contacts but those that a replay made. */
  function session(waId?: string): Session {
    const all = sessionOf(history);
    const one = waId === undefined ? undefined : digits(waId);
    if (one !== undefined && !history.keys.has(one)) throw new Error("The record has no step of that contact.");
    const who = one !== undefined ? [one] : history.contacts.filter((c) => !state.contacts[c.waId]?.replayOf).map((c) => c.waId);
    return { ...selectContacts(all, who), trace: timeline.trace(one) };
  }
  function stopRecording(): Session | null {
    if (!recording) return null;
    const session = sessionOf(recording);
    recording = null;
    changed();
    return session;
  }

  // ---- A contact writes to the business ----

  /**
   * `message` is one of:
   * - { type: "text", text, replyTo? }: replyTo is the id of a message of the business that the contact quotes.
   * - { type: "button", id, title, contextId }: a tap on a reply button of the business, or a pick of a list row
   *   when `contextId` is a list message.
   * - { type: "image" | "video" | "audio" | "document", mediaId, caption?, filename?, voice?, replyTo? }
   * - { type: "reaction", messageId, emoji }: an empty emoji removes the reaction.
   * - { type: "location", latitude, longitude, name?, address? }
   * - { type: "unsupported", kind? }: a message of a kind that the Cloud API does not pass on. Default kind: "poll_creation".
   */
  async function contactSends(waId: string, message: ContactMessage): Promise<MessageRecord> {
    const contact = state.contacts[waId];
    if (!contact) throw new Error("No contact with that number.");
    if (contact.noAccount) throw new Error("This number has no WhatsApp account. It cannot send a message.");
    if (contact.blocked) throw new Error("This contact blocked the business. Remove the block first.");
    const record: MessageRecord = { id: "", dir: "in", at: cfg.now(), type: message.type, status: "sent" };
    /** The message in a form that each provider can read. The core sets its id below. */
    const event: InboundEvent = { contact, type: message.type, id: "" };
    let action: Action = { type: message.type };
    let inChat = true;

    if (message.type === "text") {
      const text = String(message.text ?? "");
      if (!text) throw new Error("The text is empty.");
      event.text = text;
      record.text = text;
      action.text = text;
    } else if (message.type === "button") {
      event.button = { id: String(message.id), title: String(message.title), ...(message.contextId ? { contextId: String(message.contextId) } : {}) };
      const source = message.contextId ? contact.messages.find((m) => m.id === String(message.contextId) && m.dir === "out") : undefined;
      if (source?.list) {
        // The webhook has the title and the description of the row as the business sent them.
        const row = source.buttons?.find((b) => b.id === event.button!.id);
        if (!row) throw new Error(`The list has no row with the id "${event.button.id}".`);
        Object.assign(event.button, { title: row.title, list: true, ...(row.description ? { description: row.description } : {}) });
      }
      record.type = "button";
      record.text = event.button.title;
      action.title = event.button.title;
    } else if (["image", "video", "audio", "document"].includes(message.type)) {
      const file = getMedia(message.mediaId);
      if (!file) throw new Error("No media with that id.");
      event.file = file;
      if (message.caption) event.caption = String(message.caption);
      if (message.type === "document" && message.filename) event.filename = String(message.filename);
      if (message.type === "audio" && message.voice) event.voice = true;
      record.media = { id: file.id, mime: file.mime, url: `/media/${file.id}`, ...(event.voice ? { voice: true } : {}) };
      if (message.caption) record.text = String(message.caption);
      action = { ...action, mime: file.mime, size: file.bytes.length, ...(event.caption ? { caption: event.caption } : {}), ...(event.filename ? { filename: event.filename } : {}), ...(event.voice ? { voice: true } : {}) };
      if (file.bytes.length <= 200_000) action.data = file.bytes.toString("base64");
    } else if (message.type === "reaction") {
      const target = contact.messages.find((m) => m.id === String(message.messageId) && m.dir === "out");
      if (!target) throw new Error("No message of the business with that id.");
      event.target = target;
      event.emoji = String(message.emoji ?? "");
      action = { type: "reaction", emoji: event.emoji, back: backOf(contact, target.id, "out") };
      inChat = false;
    } else if (message.type === "location") {
      const latitude = Number(message.latitude), longitude = Number(message.longitude);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new Error("A location needs a latitude and a longitude.");
      event.location = { latitude, longitude, ...(message.name ? { name: String(message.name) } : {}), ...(message.address ? { address: String(message.address) } : {}) };
      record.location = event.location;
      action = { type: "location", ...event.location };
    } else if (message.type === "unsupported") {
      event.kind = String(message.kind ?? "poll_creation");
      record.text = `A message of a kind that the Cloud API does not pass on (${event.kind})`;
      record.note = true;
      action.kind = event.kind;
    } else {
      throw new Error("Unknown message type.");
    }

    if (message.replyTo && message.type !== "button" && message.type !== "reaction") {
      const quoted = contact.messages.find((m) => m.id === String(message.replyTo) && m.dir === "out");
      if (!quoted) throw new Error("No message of the business with that id.");
      event.quoted = quoted;
      record.quote = { id: quoted.id, text: quoted.text || `[${quoted.type}]` };
      action.quote = backOf(contact, quoted.id, "out");
    }

    // The provider makes the webhook before the chat changes: a provider that cannot carry this kind of message stops here.
    record.id = event.id = newId({ media: Boolean(event.file) });
    const payload = provider.inbound(ctx, event);
    if (event.target) {
      if (event.emoji) event.target.reactionIn = event.emoji;
      else delete event.target.reactionIn;
    }
    note(waId, { do: action });
    if (inChat) contact.messages.push(record);
    contact.lastInboundAt = cfg.now();
    changed();
    const delivery = await deliver("message", payload, { contact, record, ...(event.target ? { label: event.emoji ? `reaction ${event.emoji}` : "reaction removed" } : {}) });
    record.webhook = delivery.error ? { ok: false, error: delivery.error, status: delivery.status } : { ok: true };
    timeline.capture(waId);
    changed();
    return record;
  }

  /**
   * The contact deletes one of its messages for all. The business gets a `revoke` webhook. Meta sends this
   * webhook only to a number that also uses the WhatsApp Business app. No document says what other numbers get.
   */
  async function contactDeletes(waId: string, messageId: unknown): Promise<boolean> {
    const contact = state.contacts[waId];
    const record = contact?.messages.find((m) => m.id === String(messageId) && m.dir === "in");
    if (!record) throw new Error("No message of the contact with that id.");
    if (!provider.revoke) throw new Error(`${provider.label} has no webhook for a deleted message.`);
    const payload = provider.revoke(ctx, { id: newId(), contact, record });
    note(waId, { do: { type: "delete", back: backOf(contact!, record.id, "in") } });
    record.deleted = true;
    changed();
    await deliver("message", payload, { contact: contact!, record });
    return true;
  }

  function addMedia(bytes: Buffer, mime: unknown, uploaded = false): MediaFile {
    const id = String(1_000_000_000_000 + Math.floor(Math.random() * 9e12));
    const file: MediaFile = { id, at: cfg.now(), mime: String(mime || "application/octet-stream").split(";")[0].trim(), bytes, sha256: createHash("sha256").update(bytes).digest("hex"), ...(uploaded ? { uploaded } : {}) };
    media.set(id, file);
    writeMedia(file);
    // Keep the memory use bounded: the oldest files go first.
    while (media.size > 300) media.delete(media.keys().next().value!);
    return file;
  }

  function closeWindow(waId: string): boolean {
    const contact = state.contacts[waId];
    if (!contact) return false;
    note(waId, { do: { type: "close-window" } });
    contact.lastInboundAt = 0;
    changed();
    return true;
  }

  /** `flags`: { blocked?, noAccount? }. A blocked business and a number with no account get no message. */
  function setContact(waId: string, flags: ContactFlags = {}): boolean {
    const contact = state.contacts[waId];
    if (!contact) return false;
    if (flags.blocked !== undefined && Boolean(flags.blocked) !== contact.blocked) {
      contact.blocked = Boolean(flags.blocked);
      note(waId, { do: { type: contact.blocked ? "block" : "unblock" } });
    }
    if (flags.noAccount !== undefined) contact.noAccount = Boolean(flags.noAccount);
    changed();
    return true;
  }

  /** Moves the clock of the sandbox. All time rules use this clock: the window, the media addresses, the message times. */
  function advanceClock(ms: number): number {
    clockOffset += Number(ms) || 0;
    note(null, { do: { type: "advance", hours: (Number(ms) || 0) / 3600_000 } });
    changed();
    return clockOffset;
  }
  function resetClock() {
    clockOffset = 0;
    changed();
  }

  function setFaults(input: FaultsInput = {}): Faults {
    if (input.duplicate !== undefined) faults.duplicate = Math.max(0, Math.min(1, Number(input.duplicate) || 0));
    if (input.delayMs !== undefined) faults.delayMs = Math.max(0, Math.min(600_000, Number(input.delayMs) || 0));
    if (input.shuffleStatuses !== undefined) faults.shuffleStatuses = Boolean(input.shuffleStatuses);
    if (input.retry !== undefined) faults.retry = Boolean(input.retry);
    if (input.graph !== undefined) faults.graph = input.graph === "rateLimit" || input.graph === "server" ? input.graph : "none";
    if (input.graphRate !== undefined) faults.graphRate = Math.max(0, Math.min(1, Number(input.graphRate) || 0));
    changed();
    return { ...faults };
  }

  /** The person at the sandbox opened the chat: the messages of the business become read. */
  async function contactReads(waId: string): Promise<boolean> {
    const contact = state.contacts[waId];
    if (!contact) return false;
    contact.unread = 0;
    const unread = contact.messages.filter((m) => m.dir === "out" && m.status === "delivered");
    for (const m of unread) m.status = "read";
    changed();
    for (const m of unread) await emitStatus(m, contact, "read");
    return true;
  }

  /** One status webhook, when the provider has one for this status. `extra`: { reason, bare }. */
  async function emitStatus(record: MessageRecord, contact: Contact, status: RecordStatus, extra: { reason?: StatusReason; bare?: boolean } = {}) {
    const payload = provider.status(ctx, { record, contact, status, ...extra });
    if (payload) await deliver("status", payload, { contact, record, status });
  }

  // ---- Contacts on autopilot ----

  /**
   * `auto`: { buttons: "first" | "random" | "none", text, minSeconds, maxSeconds, silent, limit }, or null for off.
   * The contact reads each message of the business after a pause. Then it taps a button, or it sends `text`
   * when the message has no button. A silent contact does nothing. `limit` stops a loop with a bot.
   */
  function setAuto(waId: string, auto: AutoInput | null | undefined): boolean {
    const contact = state.contacts[waId];
    if (!contact) return false;
    if (!auto) contact.auto = null;
    else {
      const min = Math.max(0, Number(auto.minSeconds) || 0);
      contact.auto = {
        buttons: auto.buttons === "first" || auto.buttons === "random" || auto.buttons === "none" ? auto.buttons : "first",
        text: String(auto.text ?? "").slice(0, 1000),
        minSeconds: min,
        maxSeconds: Math.max(min, Number(auto.maxSeconds) || 0),
        silent: Boolean(auto.silent),
        limit: Math.max(1, Math.min(1000, Number(auto.limit) || 20)),
        done: 0,
      };
    }
    changed();
    return true;
  }
  /** The same autopilot for many contacts. `silentShare` (0 to 1) of them become silent. */
  function setAutoMany(input: AutoManyInput = {}): number {
    const ids = (Array.isArray(input.waIds) ? input.waIds.map(digits) : [...state.order]).filter((id) => state.contacts[id]);
    for (const id of ids) setAuto(id, input.auto ? { ...input.auto, silent: chance(Number(input.silentShare) || 0) } : null);
    return ids.length;
  }
  function autoAnswer(contact: Contact, record: MessageRecord) {
    const auto: Auto | null = contact.auto;
    if (!auto || auto.silent || auto.done >= auto.limit) return;
    const wait = (auto.minSeconds + cfg.random() * (auto.maxSeconds - auto.minSeconds)) * 1000;
    const timer = setTimeout(async () => {
      if (state.contacts[contact.waId] !== contact || contact.auto !== auto || contact.blocked) return;
      try {
        await contactReads(contact.waId);
        if (record.buttons?.length && auto.buttons !== "none") {
          const b = record.buttons[auto.buttons === "random" ? Math.floor(cfg.random() * record.buttons.length) : 0];
          auto.done += 1;
          await contactSends(contact.waId, { type: "button", id: b.id, title: b.title, contextId: record.id });
        } else if (!record.buttons?.length && auto.text) {
          auto.done += 1;
          await contactSends(contact.waId, { type: "text", text: auto.text });
        }
      } catch {
        // The contact was removed or changed in the pause.
      }
    }, wait);
    timer.unref?.();
  }

  // ---- The business writes to a contact (the Graph API) ----

  function setTyping(contact: Contact, on: boolean) {
    clearTimeout(typingTimers.get(contact.waId));
    typingTimers.delete(contact.waId);
    contact.typing = on;
    if (on) {
      const timer = setTimeout(() => {
        contact.typing = false;
        changed();
      }, TYPING_MS);
      timer.unref?.();
      typingTimers.set(contact.waId, timer);
    }
  }

  /** A new message of the business, before the provider fills it. */
  const newRecord = (type: string, hint?: IdHint): MessageRecord => ({ id: newId(hint), dir: "out", at: cfg.now(), type, status: "sent" });

  /** The kind of request failure that is on, when this request gets it. If not: null. */
  const requestFault = () => (faults.graph !== "none" && chance(faults.graphRate) ? faults.graph : null);

  /** The business marks a message of a contact as read. `typing` also shows the typing indicator. False: no such message. */
  function businessReads(messageId: unknown, typing: unknown): boolean {
    const target = String(messageId ?? "");
    const contact = Object.values(state.contacts).find((g) => g.messages.some((m) => m.id === target && m.dir === "in"));
    if (!contact) return false;
    for (const m of contact.messages) if (m.dir === "in") m.status = "read";
    if (typing) setTyping(contact, true);
    changed();
    return true;
  }

  /** The business puts a reaction on a message of a contact. An empty emoji removes it. False: no such message. */
  function businessReacts(to: string, messageId: unknown, emojiInput: unknown, record: MessageRecord): boolean {
    const contact = state.contacts[to];
    const message = contact?.messages.find((m) => m.id === String(messageId ?? "") && m.dir === "in");
    if (!message) return false;
    const emoji = String(emojiInput ?? "");
    if (emoji) message.reactionOut = emoji;
    else delete message.reactionOut;
    note(to, { expect: { type: "reaction", text: emoji } });
    changed();
    setImmediate(() => emitStatus(record, contact!, "sent", { bare: true }));
    return true;
  }

  /**
   * The business sends `record` to the number `to`. The provider made the record from a request of the app.
   * `kind`: the counter of the contact. `template`: true passes outside of the window.
   * `quiet`: no status webhook for a failure, for a provider that refuses the request itself.
   * Gives `{ contact, record, outcome }`. The outcome is "ok", "lost" or "outside". The statuses go out later.
   */
  function businessMessage({ to, record, kind = "text", template = false, quoteId, warnings, version, quiet = false }: BusinessMessageInput) {
    // Meta accepts a message to a number that has no chat with the business. The sandbox makes
    // that contact, so that a template to a new number is visible.
    const contact = state.contacts[to] ?? addContact({ waId: to, name: `+${to}` });
    if (quoteId) {
      const quoted = contact.messages.find((m) => m.id === String(quoteId));
      if (quoted) record.quote = { id: quoted.id, text: quoted.text || `[${quoted.type}]` };
    }
    if ((warnings?.length ?? 0) > 0) record.warnings = warnings;
    if (version) {
      record.version = version;
      versions.add(version);
    }

    const lost = contact.blocked || contact.noAccount;
    const outside = !template && !windowOpen(contact);
    contact.messages.push(record);
    setTyping(contact, false);
    if (lost || outside) {
      record.status = "failed";
      record.error = provider.failText(ctx, outside && !lost ? "outside" : contact.noAccount ? "noAccount" : "blocked");
      contact.counts.failed += 1;
    } else {
      contact.counts[kind] = (contact.counts[kind] ?? 0) + 1;
      contact.unread += 1;
      record.status = "delivered";
    }
    note(to, { expect: shapeOf(record) });
    changed();

    // The statuses go out after the answer to the send request.
    setImmediate(async () => {
      if (lost || outside) {
        if (!quiet) await emitStatus(record, contact, "failed", { reason: lost ? "undeliverable" : "outsideWindow" });
        return;
      }
      const order: RecordStatus[] = faults.shuffleStatuses ? ["delivered", "sent"] : ["sent", "delivered"];
      for (const status of order) await emitStatus(record, contact, status);
      autoAnswer(contact, record);
    });
    return { contact, record, outcome: lost ? "lost" : outside ? "outside" : "ok" } as const;
  }

  // ---- The view of the state for an interface ----

  function snapshot(): SandboxState {
    const totals = { text: 0, interactive: 0, template: 0, media: 0, other: 0, failed: 0, cost: 0, free: 0, warnings: 0 };
    const categories = Object.fromEntries(CATEGORIES.map((c) => [c, { count: 0, cost: 0 }]));
    const templates = new Set(Object.keys(state.prices.templates));
    const free = freeIds();
    const contacts = state.order.map((id) => state.contacts[id]).filter(Boolean).map((g) => {
      let cost = 0;
      const messages = g.messages.map((m): MessageView => {
        if (m.dir !== "out") return m;
        if (m.template) templates.add(m.template.name);
        if (m.warnings) totals.warnings += m.warnings.length;
        if (m.status === "failed") return m;
        const category = categoryOf(m), price = costOf(m, g, free);
        cost += price;
        categories[category].count += 1;
        categories[category].cost += price;
        if (free.has(m.id)) totals.free += 1;
        return { ...m, category, cost: price, ...(free.has(m.id) ? { free: true } : {}) };
      });
      for (const k of ["text", "interactive", "template", "media", "other", "failed"] as const) totals[k] += g.counts[k] ?? 0;
      totals.cost += cost;
      return { ...g, messages, cost, windowOpen: windowOpen(g) };
    });
    return {
      config: { provider: provider.name, providerLabel: provider.label, providerDocs: provider.docs, webhookUrl: cfg.webhookUrl, phoneNumberId: cfg.phoneNumberId, displayNumber: cfg.displayNumber, windowHours: cfg.windowHours, concurrency: cfg.concurrency, numberPrefix: cfg.numberPrefix, names: cfg.names, token: cfg.token !== "", nameSets: Object.keys(NAME_SETS), signed: cfg.appSecret !== "", autosave: saving, dataFile: cfg.dataFile, graphVersion: GRAPH_VERSION, checked: CHECKED },
      versions: [...versions].sort(),
      now: cfg.now(),
      clockOffset,
      faults: { ...faults },
      recording: recording ? { steps: recording.steps.length, startedAt: recording.startedAt } : null,
      prices: state.prices,
      templates: [...templates].sort(),
      categories,
      totals,
      contacts,
      deliveries: state.deliveries.slice(-50).map(({ payload, ...rest }) => rest),
    };
  }

  // ---- HTTP ----

  /** The API calls that go to the timeline, with their bodies. */
  const watched = new WeakMap<IncomingMessage, Buffer | null>();
  function readBody(req: IncomingMessage, max = MAX_BODY): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > max) {
          reject(new Error("The body is too large."));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        if (watched.has(req)) watched.set(req, body);
        resolve(body);
      });
      req.on("error", reject);
    });
  }

  /** The number of the contact that an API call is about, or null. */
  function contactOfCall(body: Json, path: string): string | null {
    const fields = body && typeof body === "object" ? body : {};
    const to = digits(fields.to ?? fields.To);
    if (to) return to;
    // The id of a message or of a media file: in the body, or a part of the path.
    const ids = new Set([fields.message_id, fields.messageId, ...path.split("/").map((part) => part.replace(/\.json$/, ""))].filter(Boolean).map(String));
    return Object.values(state.contacts).find((c) => c.messages.some((m) => ids.has(m.id) || (m.media?.id !== undefined && ids.has(m.media.id))))?.waId ?? null;
  }
  /** Puts an API call into the timeline when its answer goes out. Gives the function that stops the watch. */
  function watch(req: IncomingMessage, res: ServerResponse, path: string): () => void {
    const started = Date.now();
    const { writeHead, end } = res;
    let type: unknown;
    watched.set(req, null);
    const stop = () => { watched.delete(req); res.writeHead = writeHead; res.end = end; };
    res.writeHead = ((status: number, headers?: Record<string, unknown>) => {
      type = headers?.["content-type"];
      return Reflect.apply(writeHead, res, [status, headers]);
    }) as typeof res.writeHead;
    res.end = ((chunk?: string | Buffer) => {
      const request = readable(watched.get(req), req.headers["content-type"]);
      stop();
      const method = req.method ?? "GET";
      const { entry, fresh } = timeline.add({
        at: cfg.now(), realAt: cfg.realNow(), dir: "api", kind: "request", contact: contactOfCall(request, path), label: `${method} ${path}`,
        method, url: safeUrl(req.url ?? "/"), headers: safeHeaders(req.headers), request,
        status: res.statusCode, response: readable(chunk, type), error: null, ms: Date.now() - started, fault: null,
      });
      const made = fresh.findLast((m) => m.dir === "out");
      if (made) timeline.update(entry, { label: describe(made), error: made.error ?? null });
      else if (res.statusCode < 300 && request?.reaction) timeline.update(entry, { label: `reaction ${request.reaction.emoji ?? ""}`.trim() });
      else if (res.statusCode < 300 && request?.status === "read") timeline.update(entry, { label: request.typing_indicator ? "read, and typing" : "read" });
      changed();
      return Reflect.apply(end, res, [chunk]);
    }) as typeof res.end;
    return stop;
  }

  function send(res: ServerResponse, status: number, json: unknown) {
    const body = JSON.stringify(json);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(body);
  }

  async function jsonBody(req: IncomingMessage): Promise<Json> {
    const raw = await readBody(req);
    if (raw.length === 0) return {};
    return JSON.parse(raw.toString("utf8"));
  }

  /** True when `given` is the token. The compare takes the same time for each wrong value. */
  function isToken(given: unknown): boolean {
    const a = createHash("sha256").update(String(given ?? "")).digest();
    const b = createHash("sha256").update(cfg.token).digest();
    return timingSafeEqual(a, b);
  }
  /**
   * True when the request has the token in its header. No token set: each request passes.
   * A cookie is not used: a browser sends a cookie of localhost to each port of localhost.
   */
  function allowed(req: IncomingMessage): boolean {
    if (!cfg.token) return true;
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    return !!bearer && isToken(bearer[1]);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";

    // A page of a hostile site can point its own name at 127.0.0.1, and then its requests arrive here with
    // that name. The sandbox answers only to the names of this computer, and to the names that the user permits.
    const host = String(req.headers.host ?? "").toLowerCase();
    const name = host.replace(/:\d+$/, "");
    if (!LOCAL_HOST.test(host) && name !== "host.docker.internal" && !cfg.allowHosts.includes(name)) {
      return send(res, 403, { error: `This sandbox does not answer to the host name "${name}". It answers to localhost. To permit one more name, start it with --allow-host <name>.` });
    }

    // The interface. A page of a different site must not put it in a frame.
    if (method === "GET" && (path === "/" || path === "/plain")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'", "x-content-type-options": "nosniff" });
      res.end(page(path === "/" ? "ui" : "plain"));
      return;
    }

    // The API of the provider, for the app under test.
    const stopWatch = watch(req, res, path);
    if (await provider.handle(ctx, { req, res, url, path, method })) return;
    stopWatch();

    // A chat link, in the form of wa.me: /<number>?text=<text>. It opens the interface with the text filled in.
    const chat = /^\/(\d{5,15})$/.exec(path);
    if (method === "GET" && chat) {
      res.writeHead(302, { location: `/#text=${encodeURIComponent(url.searchParams.get("text") ?? "")}` });
      res.end();
      return;
    }

    // The bytes of a media file. This is the second step of the download, as with Meta.
    // An address from `GET /<media id>` has an end time. The page uses the address with no end time.
    const file = /^\/media\/(\d+)$/.exec(path);
    if (method === "GET" && file) {
      const found = getMedia(file[1]);
      const until = Number(url.searchParams.get("until"));
      // Only the app uses an address with an end time.
      if (until) watch(req, res, path);
      // Meta refuses this download with no access token, and a bot that forgets the header must fail here too.
      if (until && !/^Bearer \S+/.test(req.headers.authorization ?? "")) {
        const out = graphError(401, 190, "Invalid OAuth access token - Cannot parse access token", "The download of a media file needs the same header as GET /<media id>: authorization: Bearer <access token>.");
        return send(res, out.status, out.json);
      }
      if (!found || (until && cfg.now() > until)) return send(res, 404, { error: found ? "The address of this media file is too old. Ask for a new one with GET /<media id>." : "no media" });
      // A file can be HTML or SVG with a script in it. The browser must not run it with the rights of
      // this page: only a picture, a video, an audio file and a PDF open as they are.
      const plain = /^(image\/(?!svg)|video\/|audio\/|application\/pdf$)/i.test(found.mime);
      res.writeHead(200, {
        "content-type": found.mime,
        "content-length": found.bytes.length,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        ...(plain ? {} : { "content-security-policy": "sandbox; default-src 'none'", "content-disposition": "attachment" }),
      });
      res.end(found.bytes);
      return;
    }

    // The control API, for the interface and for scripts. A page of a different site in the browser must
    // not use it: the request must name this computer as the host, and a browser must send it from this page.
    if (path.startsWith("/api/")) {
      const origin = req.headers.origin;
      if (!LOCAL_HOST.test(host)) return send(res, 403, { error: "The control API answers only to localhost." });
      if (origin && origin !== `http://${host}`) return send(res, 403, { error: "The control API does not answer to a page of a different site." });
      if (!allowed(req)) return send(res, 401, { error: "This sandbox has a token. A program sends it in the header authorization: Bearer <token>. In the browser, open the address that the sandbox printed at its start: it ends with #token=..." });
    }
    if (path === "/api/events" && method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write("data: hello\n\n");
      let pending = false;
      const listener = () => {
        if (pending) return;
        pending = true;
        setTimeout(() => {
          pending = false;
          res.write("data: change\n\n");
        }, 30);
      };
      listeners.add(listener);
      req.on("close", () => listeners.delete(listener));
      return;
    }
    if (path === "/api/state" && method === "GET") return send(res, 200, snapshot());
    if (path === "/api/config" && method === "POST") {
      const body = await jsonBody(req);
      if (body.concurrency !== undefined) setConcurrency(body.concurrency);
      if (body.names !== undefined) setNames(body.names);
      if (body.autosave !== undefined) setAutosave(body.autosave);
      return send(res, 200, { concurrency: cfg.concurrency, autosave: saving });
    }
    if (path === "/api/faults" && method === "POST") return send(res, 200, setFaults(await jsonBody(req)));
    if (path === "/api/prices" && method === "POST") return send(res, 200, setPrices(await jsonBody(req)));
    if (path === "/api/clock" && method === "POST") {
      const body = await jsonBody(req);
      if (body.reset) resetClock();
      else advanceClock((Number(body.advanceHours) || 0) * 3600_000);
      return send(res, 200, { clockOffset, now: cfg.now() });
    }
    if (path === "/api/auto" && method === "POST") return send(res, 200, { contacts: setAutoMany(await jsonBody(req)) });
    if (path === "/api/recording/start" && method === "POST") return send(res, 200, { ok: startRecording() });
    if (path === "/api/recording/stop" && method === "POST") return send(res, 200, { session: stopRecording() });
    if (path === "/api/timeline" && method === "GET") return send(res, 200, timeline.view(Number(url.searchParams.get("since")) || 0));
    if (path === "/api/timeline/session" && method === "GET") return send(res, 200, session(url.searchParams.get("contact") ?? undefined));
    if (path === "/api/timeline/replay" && method === "POST") {
      const body = await jsonBody(req);
      const { trace, ...rest } = session(body.contact ?? undefined);
      if (rest.steps.length === 0) return send(res, 400, { error: "There is nothing to replay. Write as a contact first." });
      return send(res, 200, await replay(self, rest, { newContacts: true, ...body.options }));
    }
    if (path === "/api/timeline/resend" && method === "POST") {
      const { payload, ...rest } = await resend((await jsonBody(req)).n);
      return send(res, 200, rest);
    }
    if (path === "/api/replay" && method === "POST") {
      const body = await jsonBody(req);
      return send(res, 200, await replay(self, body.session ?? body, body.options ?? {}));
    }
    if (path === "/api/reset" && method === "POST") {
      reset();
      return send(res, 200, { ok: true });
    }
    if (path === "/api/contacts" && method === "POST") {
      const body = await jsonBody(req);
      if (body.count || Array.isArray(body.names) || Array.isArray(body.contacts)) return send(res, 200, { contacts: addContacts(body).map((g) => g.waId) });
      return send(res, 200, { contact: addContact(body).waId });
    }
    // One text as many contacts: { text, waIds?, spreadSeconds? }. No waIds: all contacts.
    // With spreadSeconds, each contact sends at a random moment of that time, and the call answers at once.
    if (path === "/api/broadcast" && method === "POST") {
      const body = await jsonBody(req);
      const ids: string[] = (Array.isArray(body.waIds) ? body.waIds.map(digits) : [...state.order]).filter((id: string) => state.contacts[id] && !state.contacts[id].noAccount && !state.contacts[id].blocked);
      const spread = Math.max(0, Number(body.spreadSeconds) || 0) * 1000;
      if (!String(body.text ?? "")) return send(res, 400, { error: "The text is empty." });
      if (spread > 0) {
        for (const id of ids) setTimeout(() => contactSends(id, { type: "text", text: body.text }).catch(() => {}), cfg.random() * spread).unref?.();
        return send(res, 200, { scheduled: ids.length });
      }
      const results = await Promise.all(ids.map((id) => contactSends(id, { type: "text", text: body.text })));
      return send(res, 200, { sent: results.length });
    }
    const contactPath = /^\/api\/contacts\/(\d+)(?:\/(messages|media|read|close-window|auto|flags|delete-message))?$/.exec(path);
    if (contactPath) {
      const [, waId, action] = contactPath;
      if (!state.contacts[waId]) return send(res, 404, { error: "No contact with that number." });
      if (!action && method === "DELETE") return send(res, 200, { ok: removeContact(waId) });
      if (action === "messages" && method === "POST") {
        const record = await contactSends(waId, await jsonBody(req));
        return send(res, 200, { id: record.id, webhook: record.webhook });
      }
      // The raw bytes of a file, with its content type. Query: kind (image, video, audio, document), caption, filename, voice.
      if (action === "media" && method === "POST") {
        const bytes = await readBody(req);
        if (bytes.length === 0) return send(res, 400, { error: "The file is empty." });
        const stored = addMedia(bytes, req.headers["content-type"]);
        const kind = url.searchParams.get("kind") ?? (stored.mime.startsWith("image/") ? "image" : stored.mime.startsWith("video/") ? "video" : stored.mime.startsWith("audio/") ? "audio" : "document");
        const record = await contactSends(waId, { type: kind, mediaId: stored.id, caption: url.searchParams.get("caption") ?? "", filename: url.searchParams.get("filename") ?? "", voice: url.searchParams.get("voice") === "1", replyTo: url.searchParams.get("replyTo") || undefined });
        return send(res, 200, { id: record.id, mediaId: stored.id, webhook: record.webhook });
      }
      if (action === "read" && method === "POST") return send(res, 200, { ok: await contactReads(waId) });
      if (action === "close-window" && method === "POST") return send(res, 200, { ok: closeWindow(waId) });
      if (action === "auto" && method === "POST") return send(res, 200, { ok: setAuto(waId, (await jsonBody(req)).auto) });
      if (action === "flags" && method === "POST") return send(res, 200, { ok: setContact(waId, await jsonBody(req)) });
      if (action === "delete-message" && method === "POST") return send(res, 200, { ok: await contactDeletes(waId, (await jsonBody(req)).messageId) });
    }

    send(res, 404, { error: "not found" });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (!res.headersSent) send(res, 400, { error: String(error?.message ?? error) });
      else res.end();
    });
  });

  /** What a provider can use of the core. */
  const ctx: ProviderContext = {
    cfg, faults, digits, seconds, now: () => cfg.now(), random: () => cfg.random(),
    nextSeq: () => { state.seq += 1; return state.seq; },
    contact: (waId: unknown) => state.contacts[digits(waId)] ?? null,
    contacts: () => Object.values(state.contacts),
    /** True when a message that is not a template can go to this number now. */
    windowOpen: (waId: unknown) => { const contact = state.contacts[digits(waId)]; return Boolean(contact) && windowOpen(contact); },
    /** The address of this sandbox, for an address in a webhook. */
    origin: () => {
      // A pipe address is a string, and has no port.
      const address = server.address();
      return `http://localhost:${(address && typeof address === "object" ? address.port : undefined) ?? 8790}`;
    },
    getMedia, addMedia, pricingOf, newRecord, requestFault, businessReads, businessReacts, businessMessage, setTyping, changed,
    readBody, jsonBody, send,
  };

  const self: Sandbox = {
    server, config: cfg, snapshot, onChange, waitFor, provider,
    /** The lines of the start text that say how the app under test connects: a list of [label, value]. */
    lines: (port: number) => provider.lines(ctx, port),
    addContact, addContacts, removeContact, setContact, contact: (waId: unknown) => state.contacts[digits(waId)] ?? null,
    contactSends, contactReads, contactDeletes, addMedia: (bytes: Buffer, mime: unknown) => addMedia(bytes, mime), closeWindow, reset,
    /** One send request in the Meta format. Only for a provider with that format. */
    // A provider with no `send` throws a TypeError here, as before.
    businessSends: (phoneNumberId: string, body: Json, version?: string | null) => {
      if (!provider.send) throw new Error(`businessSends has the format of Meta, and the provider ${provider.label} has a different one. Send the request to the API of the sandbox.`);
      return provider.send(ctx, phoneNumberId, body, version);
    },
    advanceClock, resetClock, setAutosave, setNames, flush: writeNow, setFaults, setPrices, setAuto, setAutoMany, startRecording, stopRecording,
    replay: (session: Session, options?: ReplayOptions) => replay(self, session, options),
    timeline: (since?: number) => structuredClone(timeline.view(since)),
    session: (waId?: string) => structuredClone(session(waId)), resend,
  };
  return self;
}
