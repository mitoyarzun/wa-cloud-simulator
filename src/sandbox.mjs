// wa-cloud-simulator: a local stand-in for the WhatsApp Cloud API, with fake contacts that a person controls.
// It is an independent project. It is not affiliated with Meta or WhatsApp.
//
// The payloads follow the public Cloud API documents as the authors read them. docs/COVERAGE.md
// records each payload and the date of the last check. Agreement with this sandbox does not
// prove agreement with Meta.

import { createServer } from "node:http";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CATEGORIES, CHECKED, GRAPH_VERSION, LIMITS, REQUEST_ERRORS, UNSUPPORTED, statusError } from "./meta.mjs";
import { lint } from "./lint.mjs";
import { DEFAULT_MASKS, SESSION_FORMAT, replay, shapeOf } from "./session.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const MAX_BODY = 100 * 1024 * 1024;
const TYPING_MS = 25_000;

/** The sets of names for a random contact. `--names` selects one. */
export const NAME_SETS = {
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
function nameSet(value) {
  const key = String(value ?? DEFAULT_NAMES).trim().toLowerCase();
  if (!Object.hasOwn(NAME_SETS, key)) throw new Error(`Unknown name set "${value}". Use one of: ${Object.keys(NAME_SETS).join(", ")}.`);
  return key;
}

/** The Graph error envelope. */
function graphError(status, code, message, details) {
  return {
    status,
    json: {
      error: {
        message,
        type: "OAuthException",
        code,
        ...(details ? { error_data: { messaging_product: "whatsapp", details } } : {}),
        fbtrace_id: randomBytes(8).toString("base64url"),
      },
    },
  };
}

function digits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

/**
 * Makes one sandbox. `options`:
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
 * - token: a secret for the control API and the page. No value: no check, which is correct when only you
 *   can reach the port. With a value, a request to /api/ needs the header `authorization: Bearer <token>`,
 *   and a browser opens `/?token=<token>` one time to get a cookie.
 * - retryDelays: the pauses in milliseconds before each new try of a failed webhook, when the retry fault is on. Default [0, 3000, 12000]. Meta tries again at once, then less and less often for 7 days.
 * - now, fetch, random: replaceable for tests.
 */
export function createSandbox(options = {}) {
  const cfg = {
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
    retryDelays: Array.isArray(options.retryDelays) ? options.retryDelays.map(Number) : [0, 3000, 12000],
    realNow: options.now ?? (() => Date.now()),
    random: options.random ?? Math.random,
    fetch: options.fetch ?? ((...args) => globalThis.fetch(...args)),
  };

  const noPrices = () => ({ currency: "USD", freeServicePerMonth: LIMITS.freeServicePerMonth, rows: [], templates: {} });
  /** @type {{ contacts: Record<string, any>, order: string[], deliveries: any[], seq: number, prices: any }} */
  let state = { contacts: {}, order: [], deliveries: [], seq: 0, prices: noPrices() };

  // The clock of the sandbox: the real time plus the hours that a person added.
  let clockOffset = 0;
  cfg.now = () => cfg.realNow() + clockOffset;
  const chance = (p) => p > 0 && cfg.random() < p;

  /** Failures that production causes. All are off at the start. */
  const faults = { duplicate: 0, delayMs: 0, shuffleStatuses: false, retry: false, graph: "none", graphRate: 1 };
  /** The Graph API versions in the paths of the send requests. The page shows them next to the version of the sandbox. */
  const versions = new Set();
  /** The steps of the session in record, or null. */
  let recording = null;
  /** Media bytes stay in memory. They are not saved to the data file. */
  const media = new Map();
  const listeners = new Set();
  const typingTimers = new Map();

  /** The autosave choice in the data file, or undefined. */
  let loaded;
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

  /** True while each change goes to the data file. */
  let saving = Boolean(cfg.dataFile) && (options.autosave ?? loaded !== false);
  const mediaDir = cfg.dataFile ? `${cfg.dataFile}.media` : null;
  let saveTimer = null;
  function writeNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!saving) return;
    try {
      mkdirSync(dirname(cfg.dataFile), { recursive: true });
      writeFileSync(cfg.dataFile, JSON.stringify({ autosave: true, clockOffset, ...state }));
    } catch {
      // The sandbox continues in memory.
    }
  }
  function writeMedia(file) {
    if (!saving) return;
    try {
      mkdirSync(mediaDir, { recursive: true });
      writeFileSync(join(mediaDir, file.id), file.bytes);
      writeFileSync(join(mediaDir, `${file.id}.json`), JSON.stringify({ id: file.id, at: file.at, mime: file.mime, sha256: file.sha256 }));
    } catch {
      // The file stays in memory.
    }
  }
  /** A media file: from memory, or from the folder of the data file after a restart. */
  function getMedia(id) {
    const key = String(id);
    if (media.has(key) || !mediaDir || !/^\d+$/.test(key)) return media.get(key);
    try {
      const file = { ...JSON.parse(readFileSync(join(mediaDir, `${key}.json`), "utf8")), bytes: readFileSync(join(mediaDir, key)) };
      media.set(key, file);
      return file;
    } catch {
      return undefined;
    }
  }
  /** Sets the save of each change on or off. Off deletes the saved state: the next start is empty. */
  function setAutosave(on) {
    if (!cfg.dataFile) throw new Error("This sandbox has no data file. Start it with the option dataFile.");
    saving = Boolean(on);
    if (saving) {
      writeNow();
      for (const file of media.values()) writeMedia(file);
    } else {
      clearTimeout(saveTimer);
      saveTimer = null;
      try {
        // The file keeps only the choice, so that the next start does not save again.
        writeFileSync(cfg.dataFile, JSON.stringify({ autosave: false }));
        rmSync(mediaDir, { recursive: true, force: true });
      } catch {
        // No file to delete.
      }
    }
    changed();
    return saving;
  }
  function onChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  /** Waits until `test()` gives a value that is not false, or until the time is over. Gives that value, or null. */
  function waitFor(test, timeoutMs = 5000) {
    return new Promise((resolve) => {
      const first = test();
      if (first) return resolve(first);
      const done = (value) => { clearTimeout(timer); off(); resolve(value); };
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

  function wamid() {
    state.seq += 1;
    return `wamid.SIM${String(state.seq).padStart(6, "0")}${randomBytes(9).toString("base64url")}`;
  }

  function seconds() {
    return String(Math.floor(cfg.now() / 1000));
  }

  // ---- Contacts ----

  function randomContact() {
    const { first, last } = NAME_SETS[cfg.names];
    const pick = (list) => list[Math.floor(Math.random() * list.length)];
    return { name: `${pick(first)} ${pick(last)}` };
  }

  function freeNumber(prefix) {
    const tail = (n) => String(Math.floor(Math.random() * 10 ** n)).padStart(n, "0");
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

  function addContact(input = {}) {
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
    };
    state.order.push(waId);
    changed();
    return state.contacts[waId];
  }

  /** Many contacts: `contacts` (a list of { name, waId }), or `names`, or `count`. A wrong or used number stops the call before a contact is made. */
  function addContacts(input = {}) {
    const out = [];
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

  function removeContact(waId) {
    if (!state.contacts[waId]) return false;
    delete state.contacts[waId];
    state.order = state.order.filter((id) => id !== waId);
    changed();
    return true;
  }

  function reset() {
    state = { contacts: {}, order: [], deliveries: [], seq: 0, prices: state.prices };
    media.clear();
    if (saving) rmSync(mediaDir, { recursive: true, force: true });
    clockOffset = 0;
    recording = null;
    changed();
  }

  function windowOpen(contact) {
    return contact.lastInboundAt > 0 && cfg.now() - contact.lastInboundAt < cfg.windowHours * 3600_000;
  }

  // ---- Webhooks to the app under test ----

  function envelope(value) {
    return {
      object: "whatsapp_business_account",
      entry: [
        {
          id: cfg.businessAccountId,
          changes: [
            {
              value: {
                messaging_product: "whatsapp",
                metadata: { display_phone_number: cfg.displayNumber, phone_number_id: cfg.phoneNumberId },
                ...value,
              },
              field: "messages",
            },
          ],
        },
      ],
    };
  }

  // Webhooks in flight. A burst of contacts must not open more connections than a local app accepts.
  let inFlight = 0;
  const line = [];
  async function takeSlot() {
    if (cfg.concurrency > 0 && inFlight >= cfg.concurrency) await new Promise((resolve) => line.push(resolve));
    else inFlight += 1;
  }
  function freeSlot() {
    const next = line.shift();
    if (next) next();
    else inFlight -= 1;
  }
  /** Selects the set of names for the next random contacts. */
  function setNames(value) {
    cfg.names = nameSet(value);
    changed();
    return cfg.names;
  }

  function setConcurrency(value) {
    cfg.concurrency = Math.max(0, Math.floor(Number(value)) || 0);
    while (line.length > 0 && (cfg.concurrency === 0 || inFlight < cfg.concurrency)) {
      inFlight += 1;
      line.shift()();
    }
    changed();
  }

  /** One webhook, with the faults that are on: a pause, a second copy, new tries after a failure. */
  async function deliver(kind, payload) {
    if (faults.delayMs > 0) await sleep(faults.delayMs);
    const entry = await post(kind, payload, faults.delayMs > 0 ? "late" : null);
    if (entry.error && faults.retry) {
      (async () => {
        for (let i = 0; i < cfg.retryDelays.length; i++) {
          await sleep(cfg.retryDelays[i]);
          if (!faults.retry) return;
          const again = await post(kind, payload, `retry ${i + 1}`);
          if (!again.error) return;
        }
      })();
    } else if (!entry.error && chance(faults.duplicate)) {
      const timer = setTimeout(() => post(kind, payload, "duplicate"), 250);
      timer.unref?.();
    }
    return entry;
  }

  async function post(kind, payload, fault) {
    await takeSlot();
    const raw = JSON.stringify(payload);
    const signature = `sha256=${createHmac("sha256", cfg.appSecret).update(raw).digest("hex")}`;
    const entry = { at: cfg.now(), kind, status: 0, error: null, ms: 0, fault, payload };
    const started = Date.now();
    try {
      const res = await cfg.fetch(cfg.webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": signature, "user-agent": "wa-cloud-simulator" },
        body: raw,
      });
      entry.status = res.status;
      // Meta accepts only the status 200 as a success.
      if (res.status !== 200) entry.error = (await res.text()).slice(0, 300) || `status ${res.status}`;
      else await res.body?.cancel?.();
    } catch (error) {
      entry.error = `No answer from ${cfg.webhookUrl}: ${error?.cause?.code ?? error?.message ?? error}`;
    }
    freeSlot();
    entry.ms = Date.now() - started;
    state.deliveries.push(entry);
    if (state.deliveries.length > 200) state.deliveries.splice(0, state.deliveries.length - 200);
    changed();
    return entry;
  }

  // ---- Prices ----

  function categoryOf(record) {
    if (record.type !== "template") return "service";
    const set = state.prices.templates[record.template?.name];
    return CATEGORIES.includes(set) ? set : "utility";
  }
  /** The price row of a number: the row with the longest start that fits. A row with an empty start fits all numbers. */
  function priceRow(waId) {
    let best = null;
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
    const free = new Set();
    const limit = Number(state.prices.freeServicePerMonth ?? LIMITS.freeServicePerMonth);
    const all = [];
    for (const g of Object.values(state.contacts)) for (const m of g.messages) if (m.dir === "out" && m.status !== "failed" && categoryOf(m) === "service") all.push(m);
    all.sort((a, b) => a.at - b.at);
    const used = new Map();
    for (const m of all) {
      const month = new Date(m.at).toISOString().slice(0, 7);
      const n = used.get(month) ?? 0;
      if (n < limit) free.add(m.id);
      used.set(month, n + 1);
    }
    return free;
  }
  function pricingOf(record) {
    const category = categoryOf(record);
    if (category === "service" && freeIds().has(record.id)) return { billable: false, pricing_model: "PMP", type: "free_customer_service", category, subtype: "free_tier" };
    return { billable: true, pricing_model: "PMP", type: "regular", category };
  }
  function costOf(record, contact, free) {
    if (record.dir !== "out" || record.status === "failed" || free?.has(record.id)) return 0;
    return Number(priceRow(contact.waId)?.[categoryOf(record)]) || 0;
  }
  function setPrices(input = {}) {
    const rows = [];
    for (const row of Array.isArray(input.rows) ? input.rows.slice(0, 300) : state.prices.rows) {
      const clean = { prefix: digits(row?.prefix), label: String(row?.label ?? "").slice(0, 40) };
      for (const c of CATEGORIES) clean[c] = Math.max(0, Number(row?.[c]) || 0);
      rows.push(clean);
    }
    const templates = {};
    for (const [name, category] of Object.entries(input.templates ?? state.prices.templates)) if (CATEGORIES.includes(category)) templates[String(name)] = category;
    const free = input.freeServicePerMonth ?? state.prices.freeServicePerMonth ?? LIMITS.freeServicePerMonth;
    state.prices = { currency: String(input.currency ?? state.prices.currency).slice(0, 8) || "USD", freeServicePerMonth: Math.max(0, Math.floor(Number(free)) || 0), rows, templates };
    changed();
    return state.prices;
  }

  // ---- The record of a session ----

  function note(waId, step) {
    if (!recording) return;
    let key = null;
    if (waId) {
      key = recording.keys.get(waId);
      if (!key) {
        key = `c${recording.keys.size + 1}`;
        recording.keys.set(waId, key);
        recording.contacts.push({ key, name: state.contacts[waId]?.name ?? "", waId });
      }
    }
    recording.steps.push({ at: cfg.realNow() - recording.startedAt, ...(key ? { contact: key } : {}), ...step });
    changed();
  }
  /** How many messages of the same direction came after this one. 0: it is the last one. */
  function backOf(contact, id, dir) {
    const list = contact.messages.filter((m) => m.dir === dir);
    const i = list.findIndex((m) => m.id === id);
    return i < 0 ? 0 : list.length - 1 - i;
  }
  function startRecording() {
    recording = { startedAt: cfg.realNow(), steps: [], keys: new Map(), contacts: [] };
    changed();
    return true;
  }
  function stopRecording() {
    if (!recording) return null;
    const session = { format: SESSION_FORMAT, version: 1, graphVersion: GRAPH_VERSION, recordedAt: new Date(recording.startedAt).toISOString(), masks: DEFAULT_MASKS, contacts: recording.contacts, steps: recording.steps };
    recording = null;
    changed();
    return session;
  }

  // ---- A contact writes to the business ----

  /**
   * `message` is one of:
   * - { type: "text", text, replyTo? }: replyTo is the id of a message of the business that the contact quotes.
   * - { type: "button", id, title, contextId }: a tap on a reply button of the business.
   * - { type: "image" | "video" | "audio" | "document", mediaId, caption?, filename?, voice?, replyTo? }
   * - { type: "reaction", messageId, emoji }: an empty emoji removes the reaction.
   * - { type: "location", latitude, longitude, name?, address? }
   * - { type: "unsupported", kind? }: a message of a kind that the Cloud API does not pass on. Default kind: "poll_creation".
   */
  async function contactSends(waId, message) {
    const contact = state.contacts[waId];
    if (!contact) throw new Error("No contact with that number.");
    if (contact.noAccount) throw new Error("This number has no WhatsApp account. It cannot send a message.");
    if (contact.blocked) throw new Error("This contact blocked the business. Remove the block first.");
    const id = wamid();
    const wire = { from: waId, id, timestamp: seconds(), type: message.type };
    const record = { id, dir: "in", at: cfg.now(), type: message.type, status: "sent" };
    let action = { type: message.type };
    let inChat = true;

    if (message.type === "text") {
      const text = String(message.text ?? "");
      if (!text) throw new Error("The text is empty.");
      wire.text = { body: text };
      record.text = text;
      action.text = text;
    } else if (message.type === "button") {
      wire.type = "interactive";
      wire.interactive = { type: "button_reply", button_reply: { id: String(message.id), title: String(message.title) } };
      if (message.contextId) wire.context = { from: cfg.displayNumber, id: String(message.contextId) };
      record.type = "button";
      record.text = String(message.title);
      action.title = String(message.title);
    } else if (["image", "video", "audio", "document"].includes(message.type)) {
      const file = getMedia(message.mediaId);
      if (!file) throw new Error("No media with that id.");
      const part = { mime_type: file.mime, sha256: file.sha256, id: file.id };
      if (message.caption) part.caption = String(message.caption);
      if (message.type === "document" && message.filename) part.filename = String(message.filename);
      if (message.type === "audio" && message.voice) part.voice = true;
      wire[message.type] = part;
      record.media = { id: file.id, mime: file.mime, url: `/media/${file.id}`, ...(part.voice ? { voice: true } : {}) };
      if (message.caption) record.text = String(message.caption);
      action = { ...action, mime: file.mime, size: file.bytes.length, ...(part.caption ? { caption: part.caption } : {}), ...(part.filename ? { filename: part.filename } : {}), ...(part.voice ? { voice: true } : {}) };
      if (file.bytes.length <= 200_000) action.data = file.bytes.toString("base64");
    } else if (message.type === "reaction") {
      const target = contact.messages.find((m) => m.id === String(message.messageId) && m.dir === "out");
      if (!target) throw new Error("No message of the business with that id.");
      const emoji = String(message.emoji ?? "");
      wire.reaction = { message_id: target.id, ...(emoji ? { emoji } : {}) };
      if (emoji) target.reactionIn = emoji;
      else delete target.reactionIn;
      action = { type: "reaction", emoji, back: backOf(contact, target.id, "out") };
      inChat = false;
    } else if (message.type === "location") {
      const latitude = Number(message.latitude), longitude = Number(message.longitude);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new Error("A location needs a latitude and a longitude.");
      wire.location = { latitude, longitude, ...(message.name ? { name: String(message.name) } : {}), ...(message.address ? { address: String(message.address) } : {}) };
      record.location = wire.location;
      action = { type: "location", ...wire.location };
    } else if (message.type === "unsupported") {
      const kind = String(message.kind ?? "poll_creation");
      wire.errors = [{ code: UNSUPPORTED.code, title: UNSUPPORTED.title, message: UNSUPPORTED.title, error_data: { details: UNSUPPORTED.details } }];
      wire.unsupported = { type: kind };
      record.text = `A message of a kind that the Cloud API does not pass on (${kind})`;
      record.note = true;
      action.kind = kind;
    } else {
      throw new Error("Unknown message type.");
    }

    if (message.replyTo && message.type !== "button" && message.type !== "reaction") {
      const quoted = contact.messages.find((m) => m.id === String(message.replyTo) && m.dir === "out");
      if (!quoted) throw new Error("No message of the business with that id.");
      wire.context = { from: cfg.displayNumber, id: quoted.id };
      record.quote = { id: quoted.id, text: quoted.text || `[${quoted.type}]` };
      action.quote = backOf(contact, quoted.id, "out");
    }

    note(waId, { do: action });
    if (inChat) contact.messages.push(record);
    contact.lastInboundAt = cfg.now();
    changed();
    const delivery = await deliver("message", envelope({ contacts: [{ profile: { name: contact.name }, wa_id: waId }], messages: [wire] }));
    record.webhook = delivery.error ? { ok: false, error: delivery.error, status: delivery.status } : { ok: true };
    changed();
    return record;
  }

  /**
   * The contact deletes one of its messages for all. The business gets a `revoke` webhook. Meta sends this
   * webhook only to a number that also uses the WhatsApp Business app. No document says what other numbers get.
   */
  async function contactDeletes(waId, messageId) {
    const contact = state.contacts[waId];
    const record = contact?.messages.find((m) => m.id === String(messageId) && m.dir === "in");
    if (!record) throw new Error("No message of the contact with that id.");
    note(waId, { do: { type: "delete", back: backOf(contact, record.id, "in") } });
    record.deleted = true;
    changed();
    const wire = { from: waId, id: wamid(), timestamp: seconds(), type: "revoke", revoke: { original_message_id: record.id } };
    await deliver("message", envelope({ contacts: [{ profile: { name: contact.name }, wa_id: waId }], messages: [wire] }));
    return true;
  }

  function addMedia(bytes, mime) {
    const id = String(1_000_000_000_000 + Math.floor(Math.random() * 9e12));
    const file = { id, at: cfg.now(), mime: String(mime || "application/octet-stream").split(";")[0].trim(), bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
    media.set(id, file);
    writeMedia(file);
    // Keep the memory use bounded: the oldest files go first.
    while (media.size > 300) media.delete(media.keys().next().value);
    return file;
  }

  function closeWindow(waId) {
    const contact = state.contacts[waId];
    if (!contact) return false;
    note(waId, { do: { type: "close-window" } });
    contact.lastInboundAt = 0;
    changed();
    return true;
  }

  /** `flags`: { blocked?, noAccount? }. A blocked business and a number with no account get no message. */
  function setContact(waId, flags = {}) {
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
  function advanceClock(ms) {
    clockOffset += Number(ms) || 0;
    note(null, { do: { type: "advance", hours: (Number(ms) || 0) / 3600_000 } });
    changed();
    return clockOffset;
  }
  function resetClock() {
    clockOffset = 0;
    changed();
  }

  function setFaults(input = {}) {
    if (input.duplicate !== undefined) faults.duplicate = Math.max(0, Math.min(1, Number(input.duplicate) || 0));
    if (input.delayMs !== undefined) faults.delayMs = Math.max(0, Math.min(600_000, Number(input.delayMs) || 0));
    if (input.shuffleStatuses !== undefined) faults.shuffleStatuses = Boolean(input.shuffleStatuses);
    if (input.retry !== undefined) faults.retry = Boolean(input.retry);
    if (input.graph !== undefined) faults.graph = ["rateLimit", "server"].includes(input.graph) ? input.graph : "none";
    if (input.graphRate !== undefined) faults.graphRate = Math.max(0, Math.min(1, Number(input.graphRate) || 0));
    changed();
    return { ...faults };
  }

  /** The person at the sandbox opened the chat: the messages of the business become read. */
  async function contactReads(waId) {
    const contact = state.contacts[waId];
    if (!contact) return false;
    contact.unread = 0;
    const unread = contact.messages.filter((m) => m.dir === "out" && m.status === "delivered");
    for (const m of unread) m.status = "read";
    changed();
    for (const m of unread) await deliver("status", envelope({ statuses: [statusOf(m, contact, "read")] }));
    return true;
  }

  function statusOf(record, contact, status, errors) {
    return {
      id: record.id,
      status,
      timestamp: seconds(),
      recipient_id: contact.waId,
      ...(status === "failed" ? { errors } : status === "read" ? {} : { pricing: pricingOf(record) }),
    };
  }

  // ---- Contacts on autopilot ----

  /**
   * `auto`: { buttons: "first" | "random" | "none", text, minSeconds, maxSeconds, silent, limit }, or null for off.
   * The contact reads each message of the business after a pause. Then it taps a button, or it sends `text`
   * when the message has no button. A silent contact does nothing. `limit` stops a loop with a bot.
   */
  function setAuto(waId, auto) {
    const contact = state.contacts[waId];
    if (!contact) return false;
    if (!auto) contact.auto = null;
    else {
      const min = Math.max(0, Number(auto.minSeconds) || 0);
      contact.auto = {
        buttons: ["first", "random", "none"].includes(auto.buttons) ? auto.buttons : "first",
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
  function setAutoMany(input = {}) {
    const ids = (Array.isArray(input.waIds) ? input.waIds.map(digits) : [...state.order]).filter((id) => state.contacts[id]);
    for (const id of ids) setAuto(id, input.auto ? { ...input.auto, silent: chance(Number(input.silentShare) || 0) } : null);
    return ids.length;
  }
  function autoAnswer(contact, record) {
    const auto = contact.auto;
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

  function setTyping(contact, on) {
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

  function businessSends(phoneNumberId, body, version) {
    if (phoneNumberId !== cfg.phoneNumberId) {
      return graphError(400, 100, `Unsupported post request. Object with ID '${phoneNumberId}' does not exist.`);
    }
    if (!body || typeof body !== "object" || body.messaging_product !== "whatsapp") {
      return graphError(400, 100, "(#100) The parameter messaging_product is required.");
    }

    // Mark as read, with or without the typing indicator.
    if (body.status === "read") {
      const target = String(body.message_id ?? "");
      const contact = Object.values(state.contacts).find((g) => g.messages.some((m) => m.id === target && m.dir === "in"));
      if (!contact) return graphError(400, 100, "(#100) Invalid parameter", "The message_id is not a received message.");
      for (const m of contact.messages) if (m.dir === "in") m.status = "read";
      if (body.typing_indicator) setTyping(contact, true);
      changed();
      return { status: 200, json: { success: true } };
    }

    const to = digits(body.to);
    if (!to) return graphError(400, 100, "(#100) The parameter to is required.");
    const type = String(body.type ?? "text");
    const record = { id: wamid(), dir: "out", at: cfg.now(), type, status: "sent" };
    let kind = "text";

    if (type === "text") {
      const text = body.text?.body;
      if (typeof text !== "string" || !text) return graphError(400, 100, "(#100) Invalid parameter", "text.body is required.");
      if (text.length > LIMITS.textBody) return graphError(400, 100, "(#100) Invalid parameter", `text.body has more than ${LIMITS.textBody} characters.`);
      record.text = text;
      record.preview = body.text.preview_url === true;
    } else if (type === "interactive") {
      kind = "interactive";
      const it = body.interactive ?? {};
      const text = it.body?.text;
      if (typeof text !== "string" || !text) return graphError(400, 100, "(#100) Invalid parameter", "interactive.body.text is required.");
      record.text = text;
      if (it.header?.type === "text" && it.header.text) record.header = String(it.header.text);
      if (it.footer?.text) record.footer = String(it.footer.text);
      if (it.type === "button") {
        const buttons = Array.isArray(it.action?.buttons) ? it.action.buttons : [];
        if (buttons.length < 1 || buttons.length > LIMITS.buttons) return graphError(400, 100, "(#100) Invalid parameter", `A button message has 1 to ${LIMITS.buttons} buttons.`);
        record.buttons = [];
        for (const b of buttons) {
          const id = b?.reply?.id;
          const title = b?.reply?.title;
          if (b?.type !== "reply" || typeof id !== "string" || typeof title !== "string" || !title) return graphError(400, 100, "(#100) Invalid parameter", "Each button needs type reply, reply.id and reply.title.");
          if (title.length > LIMITS.buttonTitle) return graphError(400, 100, "(#100) Invalid parameter", `A button title has ${LIMITS.buttonTitle} characters at most.`);
          record.buttons.push({ id, title });
        }
      } else if (it.type === "cta_url") {
        const p = it.action?.parameters ?? {};
        if (it.action?.name !== "cta_url" || typeof p.display_text !== "string" || typeof p.url !== "string") return graphError(400, 100, "(#100) Invalid parameter", "A cta_url message needs action.name, parameters.display_text and parameters.url.");
        record.link = { label: p.display_text, url: p.url };
      } else {
        return graphError(400, 100, "(#100) Invalid parameter", `wa-cloud-simulator does not support interactive type '${it.type}'.`);
      }
    } else if (type === "image" || type === "video" || type === "audio" || type === "document") {
      kind = "media";
      const part = body[type] ?? {};
      if (typeof part.link !== "string" && typeof part.id !== "string") return graphError(400, 100, "(#100) Invalid parameter", `${type}.link or ${type}.id is required.`);
      record.media = { url: part.link ?? `/media/${part.id}`, mime: type };
      if (part.caption) record.text = String(part.caption);
    } else if (type === "template") {
      kind = "template";
      const t = body.template ?? {};
      if (typeof t.name !== "string" || typeof t.language?.code !== "string") return graphError(400, 100, "(#100) Invalid parameter", "template.name and template.language.code are required.");
      record.template = {
        name: t.name,
        language: t.language.code,
        params: (Array.isArray(t.components) ? t.components : []).flatMap((c) => (Array.isArray(c?.parameters) ? c.parameters.map((p) => ({ component: c.type, value: p?.text ?? p?.type })) : [])),
      };
    } else if (type === "location") {
      kind = "other";
      const latitude = Number(body.location?.latitude), longitude = Number(body.location?.longitude);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return graphError(400, 100, "(#100) Invalid parameter", "location.latitude and location.longitude are required.");
      record.location = { latitude, longitude, ...(body.location.name ? { name: String(body.location.name) } : {}), ...(body.location.address ? { address: String(body.location.address) } : {}) };
    } else if (type === "reaction") {
      // A reaction changes a message of the contact. It is not a new row of the chat.
      const target = String(body.reaction?.message_id ?? "");
      const contact = state.contacts[to];
      const message = contact?.messages.find((m) => m.id === target && m.dir === "in");
      if (!message) return graphError(400, 100, "(#100) Invalid parameter", "reaction.message_id is not a message of this contact.");
      const emoji = String(body.reaction.emoji ?? "");
      if (emoji) message.reactionOut = emoji;
      else delete message.reactionOut;
      note(to, { expect: { type: "reaction", text: emoji } });
      changed();
      // Only the sent status follows a reaction.
      setImmediate(() => deliver("status", envelope({ statuses: [{ id: record.id, status: "sent", timestamp: seconds(), recipient_id: to }] })));
      return { status: 200, json: { messaging_product: "whatsapp", contacts: [{ input: String(body.to), wa_id: to }], messages: [{ id: record.id }] } };
    } else {
      return graphError(400, 100, "(#100) Invalid parameter", `wa-cloud-simulator does not support message type '${type}'.`);
    }

    // Meta accepts a message to a number that has no chat with the business. The sandbox makes
    // that contact, so that a template to a new number is visible.
    const contact = state.contacts[to] ?? addContact({ waId: to, name: `+${to}` });
    if (body.context?.message_id) {
      const quoted = contact.messages.find((m) => m.id === String(body.context.message_id));
      if (quoted) record.quote = { id: quoted.id, text: quoted.text || `[${quoted.type}]` };
    }
    const warnings = lint(body);
    if (warnings.length > 0) record.warnings = warnings;
    if (version) {
      record.version = version;
      versions.add(version);
    }

    const lost = contact.blocked || contact.noAccount;
    const outside = type !== "template" && !windowOpen(contact);
    contact.messages.push(record);
    setTyping(contact, false);
    if (lost) {
      record.status = "failed";
      record.error = `131026: ${contact.noAccount ? "the number has no WhatsApp account" : "the contact blocked the business"}. Meta gives the same error for the two causes.`;
      contact.counts.failed += 1;
    } else if (outside) {
      record.status = "failed";
      record.error = `131047: more than ${cfg.windowHours} hours since the last message of the contact. Only a template is possible.`;
      contact.counts.failed += 1;
    } else {
      contact.counts[kind] = (contact.counts[kind] ?? 0) + 1;
      contact.unread += 1;
      record.status = "delivered";
    }
    note(to, { expect: shapeOf(record) });
    changed();

    // The statuses go out after the answer to the send request, as with Meta.
    setImmediate(async () => {
      if (lost || outside) {
        await deliver("status", envelope({ statuses: [statusOf(record, contact, "failed", [statusError(lost ? "undeliverable" : "outsideWindow")])] }));
        return;
      }
      const order = faults.shuffleStatuses ? ["delivered", "sent"] : ["sent", "delivered"];
      for (const status of order) await deliver("status", envelope({ statuses: [statusOf(record, contact, status)] }));
      autoAnswer(contact, record);
    });

    return { status: 200, json: { messaging_product: "whatsapp", contacts: [{ input: String(body.to), wa_id: to }], messages: [{ id: record.id }] } };
  }

  // ---- The view of the state for an interface ----

  function snapshot() {
    const totals = { text: 0, interactive: 0, template: 0, media: 0, other: 0, failed: 0, cost: 0, free: 0, warnings: 0 };
    const categories = Object.fromEntries(CATEGORIES.map((c) => [c, { count: 0, cost: 0 }]));
    const templates = new Set(Object.keys(state.prices.templates));
    const free = freeIds();
    const contacts = state.order.map((id) => state.contacts[id]).filter(Boolean).map((g) => {
      let cost = 0;
      const messages = g.messages.map((m) => {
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
      for (const k of ["text", "interactive", "template", "media", "other", "failed"]) totals[k] += g.counts[k] ?? 0;
      totals.cost += cost;
      return { ...g, messages, cost, windowOpen: windowOpen(g) };
    });
    return {
      config: { webhookUrl: cfg.webhookUrl, phoneNumberId: cfg.phoneNumberId, displayNumber: cfg.displayNumber, windowHours: cfg.windowHours, concurrency: cfg.concurrency, numberPrefix: cfg.numberPrefix, names: cfg.names, token: cfg.token !== "", nameSets: Object.keys(NAME_SETS), signed: cfg.appSecret !== "", autosave: saving, dataFile: cfg.dataFile, graphVersion: GRAPH_VERSION, checked: CHECKED },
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

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          reject(new Error("The body is too large."));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }

  function send(res, status, json) {
    const body = JSON.stringify(json);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(body);
  }

  async function jsonBody(req) {
    const raw = await readBody(req);
    if (raw.length === 0) return {};
    return JSON.parse(raw.toString("utf8"));
  }

  /** True when `given` is the token. The compare takes the same time for each wrong value. */
  function isToken(given) {
    const a = createHash("sha256").update(String(given ?? "")).digest();
    const b = createHash("sha256").update(cfg.token).digest();
    return timingSafeEqual(a, b);
  }
  /** True when the request has the token, as a header or as the cookie of the page. No token set: each request passes. */
  function allowed(req) {
    if (!cfg.token) return true;
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    if (bearer && isToken(bearer[1])) return true;
    const cookie = /(?:^|;\s*)wacs_token=([^;]+)/.exec(req.headers.cookie ?? "");
    return Boolean(cookie) && isToken(decodeURIComponent(cookie[1]));
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";

    // The interface.
    if (method === "GET" && (path === "/" || path === "/plain")) {
      if (cfg.token) {
        // The address with the token gives the cookie, then goes to the address with no token, so that
        // the token does not stay in the address bar and in the history.
        if (url.searchParams.has("token")) {
          if (!isToken(url.searchParams.get("token"))) return send(res, 401, { error: "The token is wrong." });
          res.writeHead(302, { location: path, "set-cookie": `wacs_token=${encodeURIComponent(cfg.token)}; HttpOnly; SameSite=Strict; Path=/`, "cache-control": "no-store" });
          res.end();
          return;
        }
        if (!allowed(req)) {
          res.writeHead(401, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
          res.end("This sandbox has a token. Open the address that the sandbox printed at its start: it ends with ?token=...\n");
          return;
        }
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(readFileSync(join(HERE, path === "/" ? "ui.html" : "plain.html")));
      return;
    }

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
      if (!found || (until && cfg.now() > until)) return send(res, 404, { error: found ? "The address of this media file is too old. Ask for a new one with GET /<media id>." : "no media" });
      res.writeHead(200, { "content-type": found.mime, "content-length": found.bytes.length, "cache-control": "no-store" });
      res.end(found.bytes);
      return;
    }

    // The Graph API.
    const graph = /^\/(v\d+\.\d+)\/(.+)$/.exec(path);
    if (graph) {
      if (!/^Bearer \S+/.test(req.headers.authorization ?? "")) {
        const e = graphError(401, 190, "Invalid OAuth access token - Cannot parse access token");
        return send(res, e.status, e.json);
      }
      const parts = graph[2].split("/");
      if (method === "POST" && parts.length === 2 && parts[1] === "messages") {
        let body;
        try {
          body = await jsonBody(req);
        } catch {
          const e = graphError(400, 100, "(#100) The request body is not valid JSON.");
          return send(res, e.status, e.json);
        }
        if (faults.graph !== "none" && chance(faults.graphRate)) {
          const f = REQUEST_ERRORS[faults.graph];
          const e = graphError(f.status, f.code, f.message, f.details);
          return send(res, e.status, e.json);
        }
        const out = businessSends(parts[0], body, graph[1]);
        return send(res, out.status, out.json);
      }
      if (parts.length === 2 && parts[1] === "subscribed_apps") {
        if (method === "GET") return send(res, 200, { data: [{ whatsapp_business_api_data: { id: "300000000000001", name: "wa-cloud-simulator", link: "http://localhost/" } }] });
        if (method === "POST") return send(res, 200, { success: true });
      }
      if (method === "GET" && parts.length === 1 && /^\d+$/.test(parts[0])) {
        const found = getMedia(parts[0]);
        if (!found || cfg.now() - found.at > LIMITS.inboundMediaDays * 86_400_000) {
          const e = graphError(400, 100, `Unsupported get request. Object with ID '${parts[0]}' does not exist.`);
          return send(res, e.status, e.json);
        }
        return send(res, 200, { url: `http://${req.headers.host}/media/${found.id}?until=${cfg.now() + LIMITS.mediaUrlSeconds * 1000}`, mime_type: found.mime, sha256: found.sha256, file_size: found.bytes.length, id: found.id, messaging_product: "whatsapp" });
      }
      const e = graphError(400, 100, `wa-cloud-simulator does not support ${method} ${path}.`);
      return send(res, e.status, e.json);
    }

    // The control API, for the interface and for scripts. A page of a different site in the browser must
    // not use it: the request must name this computer as the host, and a browser must send it from this page.
    if (path.startsWith("/api/")) {
      const host = String(req.headers.host ?? "");
      const origin = req.headers.origin;
      if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return send(res, 403, { error: "The control API answers only to localhost." });
      if (origin && origin !== `http://${host}`) return send(res, 403, { error: "The control API does not answer to a page of a different site." });
      if (!allowed(req)) return send(res, 401, { error: "This sandbox has a token. Send it in the header: authorization: Bearer <token>." });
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
      const ids = (Array.isArray(body.waIds) ? body.waIds.map(digits) : [...state.order]).filter((id) => state.contacts[id] && !state.contacts[id].noAccount && !state.contacts[id].blocked);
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

  const self = {
    server, config: cfg, snapshot, onChange, waitFor,
    addContact, addContacts, removeContact, setContact, contact: (waId) => state.contacts[digits(waId)] ?? null,
    contactSends, contactReads, contactDeletes, addMedia, closeWindow, businessSends, reset,
    advanceClock, resetClock, setAutosave, setNames, flush: writeNow, setFaults, setPrices, setAuto, setAutoMany, startRecording, stopRecording,
    replay: (session, options) => replay(self, session, options),
  };
  return self;
}
