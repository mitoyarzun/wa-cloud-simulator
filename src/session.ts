// A session file: the actions of the contacts, and the messages of the business that came between them.
// A replay does the same actions again and reports each message of the business that is different.

import type { Action, Difference, ErrorLike, Mask, MessageRecord, ReplayOptions, ReplayReport, Sandbox, Session, SessionStep, Shape } from "./types.js";

export const SESSION_FORMAT = "wa-cloud-simulator/session";

/**
 * Parts of a text that change between two runs. Each mask replaces its matches before the comparison.
 * A session file has its own list. Edit that list when a text of your bot has a part that changes.
 */
export const DEFAULT_MASKS: Mask[] = [
  { pattern: "[A-Za-z0-9_-]{20,}", replace: "<token>" },
  { pattern: "\\d{4,}", replace: "<number>" },
  { pattern: "\\b\\d{1,2}:\\d{2}\\b", replace: "<time>" },
];

const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** The parts of a message of the business that a replay compares. */
export function shapeOf(record: MessageRecord): Shape {
  const shape: Shape = { type: record.type };
  if (record.status === "failed") shape.failed = true;
  if (record.header) shape.header = record.header;
  if (record.text) shape.text = record.text;
  if (record.footer) shape.footer = record.footer;
  if (record.buttons) shape.buttons = record.buttons.map((b) => b.title);
  if (record.list) shape.list = { button: record.list.button, rows: (record.buttons ?? []).map((b) => ({ title: b.title, ...(b.description ? { description: b.description } : {}), ...(b.section ? { section: b.section } : {}) })) };
  if (record.link) shape.link = { label: record.link.label, url: record.link.url };
  if (record.template) shape.template = { name: record.template.name, language: record.template.language, params: record.template.params.map((p) => `${p.component}: ${p.value}`) };
  if (record.location) shape.location = record.location;
  if (record.quote) shape.quote = true;
  return shape;
}

/** The masks of a session file are patterns that run on this computer. Open only a session file that you trust. */
function compile(masks: readonly Mask[] | undefined): Array<{ re: RegExp; replace: string }> {
  const list = Array.isArray(masks) ? masks : [];
  if (list.length > 50) throw new Error("A session file has 50 masks at most.");
  return list.map((m) => {
    const pattern = String(m?.pattern ?? "");
    if (pattern.length === 0 || pattern.length > 200) throw new Error("A mask pattern has 1 to 200 characters.");
    return { re: new RegExp(pattern, /^[gimsu]*$/.test(String(m.flags ?? "")) ? String(m.flags ?? "g") : "g"), replace: String(m.replace ?? "").slice(0, 200) };
  });
}
function masked(value: unknown, masks: Array<{ re: RegExp; replace: string }>): unknown {
  if (typeof value === "string") return masks.reduce((text, m) => text.replace(m.re, m.replace), value.slice(0, 20_000));
  if (Array.isArray(value)) return value.map((v) => masked(v, masks));
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((k) => [k, masked((value as Record<string, unknown>)[k], masks)]));
  return value;
}

/** The id of a message of one direction, counted from the end of the chat. 0: the last one. */
function idBack(sandbox: Sandbox, waId: string, dir: "in" | "out", back: unknown): string {
  const list = sandbox.contact(waId)!.messages.filter((m) => m.dir === dir);
  const found = list[list.length - 1 - (Number(back) || 0)];
  if (!found) throw new Error(`The chat has no message ${Number(back) || 0} from the end.`);
  return found.id;
}

/** Does one recorded action as the contact `waId`. */
export async function perform(sandbox: Sandbox, waId: string | null, action: Action | null | undefined): Promise<unknown> {
  // No action: an empty object, which ends at the "Unknown action" error.
  const a = action ?? ({} as Action);
  if (waId == null && a.type !== "advance") throw new Error(`The action "${a.type ?? "none"}" needs a contact.`);
  const id = waId as string;
  const quote = a.quote !== undefined ? idBack(sandbox, id, "out", a.quote) : undefined;
  if (a.type === "advance") return sandbox.advanceClock((Number(a.hours) || 0) * 3600_000);
  if (a.type === "text") return sandbox.contactSends(id, { type: "text", text: a.text, replyTo: quote });
  if (a.type === "button") {
    const from = [...sandbox.contact(id)!.messages].reverse().find((m) => m.dir === "out" && m.buttons?.some((b) => b.title === a.title));
    if (!from) throw new Error(`No message of the business has the button "${a.title}".`);
    const button = from.buttons!.find((b) => b.title === a.title);
    return sandbox.contactSends(id, { type: "button", id: button!.id, title: button!.title, contextId: from.id });
  }
  if (["image", "video", "audio", "document"].includes(a.type)) {
    const bytes = a.data ? Buffer.from(a.data, "base64") : Buffer.alloc(Math.max(1, Math.min(Number(a.size) || 1, 1024)), 1);
    const file = sandbox.addMedia(bytes, a.mime);
    return sandbox.contactSends(id, { type: a.type, mediaId: file.id, caption: a.caption, filename: a.filename, voice: a.voice, replyTo: quote });
  }
  if (a.type === "reaction") return sandbox.contactSends(id, { type: "reaction", messageId: idBack(sandbox, id, "out", a.back), emoji: a.emoji });
  if (a.type === "location") return sandbox.contactSends(id, { ...a, replyTo: quote });
  if (a.type === "unsupported") return sandbox.contactSends(id, { type: "unsupported" });
  if (a.type === "delete") return sandbox.contactDeletes(id, idBack(sandbox, id, "in", a.back));
  if (a.type === "block" || a.type === "unblock") return sandbox.setContact(id, { blocked: a.type === "block" });
  if (a.type === "close-window") return sandbox.closeWindow(id);
  throw new Error(`Unknown action "${a.type}".`);
}

/** The part of a session with only these contacts: a number, a name, a part of a name or a key. The clock moves only between their first and last steps. */
export function selectContacts(session: Session, who: readonly string[]): Session {
  const all = session.contacts ?? [];
  const keys = new Set(who.map((w) => {
    const digits = w.replace(/^\+/, "");
    const found = all.find((c) => c.key === w || c.waId === digits) ?? all.find((c) => c.name.toLowerCase() === w.toLowerCase()) ?? all.find((c) => w !== "" && c.name.toLowerCase().includes(w.toLowerCase()));
    if (!found) throw new Error(`The session has no contact "${w}". It has: ${all.map((c) => c.name || c.waId).join(", ") || "none"}.`);
    return found.key;
  }));
  const mine = (s: SessionStep) => s.contact !== undefined && keys.has(s.contact);
  const first = session.steps.findIndex(mine), last = session.steps.findLastIndex(mine);
  const steps = first < 0 ? [] : session.steps.slice(first, last + 1).filter((s) => s.contact === undefined || mine(s));
  const start = steps[0]?.at ?? 0;
  return { ...session, contacts: all.filter((c) => keys.has(c.key)), steps: steps.map((s) => ({ ...s, at: s.at - start })) };
}

/** A start for a new number that is like `waId`: the same country, and the same length where that is possible. */
const startLike = (waId: string) => (waId.startsWith("1") ? waId.slice(0, 4) : waId.slice(0, Math.max(1, waId.length - 8)));

/**
 * Runs a session against the app under test. `options`:
 * - timeoutMs: the longest wait for a message of the business. Default 10000.
 * - settleMs: the wait at the end for a message that the record does not have. Default 400.
 * - pace: "answers" (default) does each action as soon as the expected messages are there. "recorded" keeps the pauses of the record.
 * - contacts: only these contacts of the session. Default: all.
 * - newContacts: true makes a new contact, with a new number, for each contact of the session.
 * The result: { ok, steps, compared, differences: [{ step, contact, kind, expected?, got?, message? }], ms, contacts }.
 */
export async function replay(sandbox: Sandbox, given: Session, options: ReplayOptions = {}): Promise<ReplayReport> {
  if (!given || given.format !== SESSION_FORMAT || !Array.isArray(given.steps)) throw new Error("This is not a session file of wa-cloud-simulator.");
  const session = Array.isArray(options.contacts) && options.contacts.length > 0 ? selectContacts(given, options.contacts.map(String)) : given;
  const timeoutMs = Number(options.timeoutMs ?? 10_000);
  const settleMs = Number(options.settleMs ?? 400);
  const masks = compile(session.masks ?? DEFAULT_MASKS);
  const started = Date.now();
  const ids = new Map<string, string>(), names = new Map<string, string>(), cursor = new Map<string, number>(), pending = new Map<string, Array<{ step: number; expect: Shape }>>();
  const outs = (key: string) => sandbox.contact(ids.get(key))!.messages.filter((m) => m.dir === "out");

  for (const c of session.contacts ?? []) {
    const contact = options.newContacts
      ? sandbox.addContact({ name: c.name, prefix: startLike(c.waId), replayOf: c.waId })
      : sandbox.contact(c.waId) ?? sandbox.addContact({ name: c.name, waId: c.waId });
    ids.set(c.key, contact.waId);
    names.set(c.key, c.name || contact.name);
    cursor.set(c.key, outs(c.key).length);
    pending.set(c.key, []);
  }

  const differences: Difference[] = [];
  let compared = 0;
  async function settle(key: string, last: boolean) {
    const want = pending.get(key)!;
    const start = cursor.get(key)!;
    if (want.length > 0) await sandbox.waitFor(() => outs(key).length >= start + want.length, timeoutMs);
    if (last) await sleep(settleMs);
    const got = outs(key).slice(start);
    want.forEach((w, i) => {
      compared += 1;
      const expected = masked(w.expect, masks);
      if (!got[i]) return differences.push({ step: w.step, contact: names.get(key), kind: "missing", expected });
      const have = masked(shapeOf(got[i]), masks);
      if (JSON.stringify(have) !== JSON.stringify(expected)) differences.push({ step: w.step, contact: names.get(key), kind: "different", expected, got: have });
    });
    // A message that came early for a later step stays for that step. Only the end reports a message with no step.
    if (last) for (const extra of got.slice(want.length)) differences.push({ step: session.steps.length, contact: names.get(key), kind: "extra", got: masked(shapeOf(extra), masks) });
    cursor.set(key, start + Math.min(got.length, want.length));
    pending.set(key, []);
  }

  let before = 0;
  for (const [i, step] of session.steps.entries()) {
    const key = step.contact;
    if (key && !ids.has(key)) throw new Error(`Step ${i + 1} names the contact "${key}", and the file does not have it.`);
    if (step.expect) {
      if (!key) throw new Error(`Step ${i + 1} has "expect" and no contact.`);
      // A reaction of the business changes a message. It is not a row of the chat, and the replay does not compare it.
      if (step.expect.type !== "reaction") pending.get(key!)!.push({ step: i + 1, expect: step.expect });
      continue;
    }
    if (key) await settle(key, false);
    else for (const k of ids.keys()) await settle(k, false);
    if (options.pace === "recorded") await sleep(Math.max(0, (Number(step.at) || 0) - before));
    before = Number(step.at) || 0;
    try {
      await perform(sandbox, key ? ids.get(key)! : null, step.do);
    } catch (error) {
      differences.push({ step: i + 1, contact: key ? names.get(key) : "", kind: "action failed", message: String((error as ErrorLike)?.message ?? error) });
    }
  }
  for (const k of ids.keys()) await settle(k, true);
  return { ok: differences.length === 0, steps: session.steps.length, compared, differences, ms: Date.now() - started, contacts: [...ids].map(([key, waId]) => ({ name: names.get(key)!, waId })) };
}

/** The result of a replay as text. */
export function formatReport(report: ReplayReport): string {
  const lines = [`${report.ok ? "Same" : "DIFFERENT"}: ${report.compared} messages of the business compared, ${report.differences.length} differences, ${report.ms} ms.`];
  for (const d of report.differences) {
    lines.push(`- Step ${d.step}, ${d.contact || "the sandbox"}: ${d.kind}${d.message ? `: ${d.message}` : ""}`);
    if (d.expected) lines.push(`    in the record: ${JSON.stringify(d.expected)}`);
    if (d.got) lines.push(`    now:           ${JSON.stringify(d.got)}`);
  }
  return lines.join("\n");
}
