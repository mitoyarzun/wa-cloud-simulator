// The test library: a sandbox inside a test, with contacts that send, tap and wait for answers.
//
//   import { startSandbox } from "wa-cloud-simulator/testing";
//   const wa = await startSandbox({ webhookUrl: "http://localhost:8787/webhook", appSecret: "secret" });
//   const alice = wa.contact("Alice");
//   await alice.send("hello");
//   await alice.expectReply(/welcome/i);
//   await alice.tap("Confirm");
//   await wa.stop();
//
// Point the app under test at `wa.graphBase` in place of https://graph.facebook.com.

import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createSandbox } from "./sandbox.js";
import { formatReport, shapeOf } from "./session.js";
import type { ContactMessage, FaultsInput, MessageRecord, NewContact, ReplayOptions, Sandbox, SandboxOptions, Session } from "./types.js";

/** A message of a chat, as the sandbox keeps it. */
type Message = MessageRecord;
/** What `expectReply` looks for: a part of the text, a pattern, or a function of the message. */
type ReplyMatcher = string | RegExp | ((message: Message) => unknown);

/** The options of `startSandbox`: the options of `createSandbox`, and three more. */
export type StartOptions = SandboxOptions & {
  port?: number;
  handler?: (request: Request) => Promise<Response>;
  timeoutMs?: number;
};

function describe(m: Message): string {
  const s = shapeOf(m);
  return `${s.failed ? "(not delivered) " : ""}${s.text ?? (s.template ? `template ${s.template.name}` : `[${s.type}]`)}${s.buttons ? ` [${s.buttons.join("] [")}]` : ""}${s.link ? ` <${s.link.label}: ${s.link.url}>` : ""}`;
}

/**
 * Starts a sandbox on a free port of this computer. `options` are the options of `createSandbox`, and:
 * - port: a fixed port. Default: a free one.
 * - handler: `async (request) => Response`. The webhooks go to this function, not to `webhookUrl`.
 *   Use it when the app under test runs in the same process.
 * - timeoutMs: the default wait of `expectReply`. Default 5000.
 */
export async function startSandbox(options: StartOptions = {}) {
  const { port = 0, handler, timeoutMs = 5000, ...rest } = options;
  if (handler) {
    rest.webhookUrl ??= "http://app.test/webhook";
    rest.fetch = (url, init) => handler(new Request(url, init));
  }
  const sandbox: Sandbox = createSandbox(rest);
  await new Promise<void>((resolve) => sandbox.server.listen(port, "127.0.0.1", resolve));
  const graphBase = `http://127.0.0.1:${(sandbox.server.address() as AddressInfo).port}`;

  function contact(input: string | NewContact = {}) {
    const made = sandbox.addContact(typeof input === "string" ? { name: input } : input);
    const waId = made.waId;
    // The contact exists: `addContact` made it, and nothing removes it here.
    const mine = () => sandbox.contact(waId)!;
    const outs = () => mine().messages.filter((m) => m.dir === "out");
    let cursor = 0;
    const transcript = () => mine().messages.map((m) => `  ${m.dir === "in" ? "contact " : "business"}: ${describe(m)}`).join("\n") || "  (no message)";
    const matches = (m: Message, want?: ReplyMatcher) => {
      if (want === undefined) return true;
      if (typeof want === "function") return Boolean(want(m));
      const text = [m.header, m.text, m.footer, m.template?.name, ...(m.template?.params ?? []).map((p) => p.value)].filter(Boolean).join("\n");
      return want instanceof RegExp ? want.test(text) : text.includes(String(want));
    };
    const self = {
      waId,
      name: made.name,
      /** All messages of the chat, of the two directions. */
      get messages() { return mine().messages; },
      /** The last message of the business, or undefined. */
      get last() { return outs().at(-1); },
      send: (text: string, extra: Omit<ContactMessage, "type"> = {}) => sandbox.contactSends(waId, { type: "text", text, ...extra }),
      /** Taps the reply button with this title, or picks the row of a list, on the newest message that has it. */
      async tap(title: string) {
        const from = [...outs()].reverse().find((m) => m.buttons?.some((b) => b.title === title));
        if (!from) throw new Error(`${made.name}: no message of the business has the button "${title}".\n${transcript()}`);
        const button = from.buttons!.find((b) => b.title === title)!;
        return sandbox.contactSends(waId, { type: "button", id: button.id, title: button.title, contextId: from.id });
      },
      /** Sends a file. `bytes` is a Buffer. `options`: { kind, caption, filename, voice }. */
      sendMedia(bytes: Uint8Array, mime: string, options: { kind?: string; caption?: string; filename?: string; voice?: boolean } = {}) {
        const file = sandbox.addMedia(Buffer.from(bytes), mime);
        const kind = options.kind ?? (file.mime.startsWith("image/") ? "image" : file.mime.startsWith("video/") ? "video" : file.mime.startsWith("audio/") ? "audio" : "document");
        return sandbox.contactSends(waId, { type: kind, mediaId: file.id, ...options });
      },
      sendLocation: (latitude: number, longitude: number, extra: Omit<ContactMessage, "type"> = {}) => sandbox.contactSends(waId, { type: "location", latitude, longitude, ...extra }),
      /** Reacts to the last message of the business, or to `message`. An empty emoji removes the reaction. */
      react: (emoji: string, message?: Message) => sandbox.contactSends(waId, { type: "reaction", emoji, messageId: (message ?? outs().at(-1))?.id }),
      read: () => sandbox.contactReads(waId),
      block: () => sandbox.setContact(waId, { blocked: true }),
      unblock: () => sandbox.setContact(waId, { blocked: false }),
      closeWindow: () => sandbox.closeWindow(waId),
      /**
       * Waits for the next message of the business that this contact did not get from `expectReply` before.
       * `want`: a part of the text, a RegExp, a function of the message, or nothing for the next message of any kind.
       * A message that does not fit is skipped. The error of a timeout shows the chat.
       */
      async expectReply(want?: ReplyMatcher, options: { timeoutMs?: number } = {}) {
        const found = await sandbox.waitFor(() => {
          const list = outs();
          for (let i = cursor; i < list.length; i++) if (matches(list[i], want)) { cursor = i + 1; return list[i]; }
          return null;
        }, options.timeoutMs ?? timeoutMs);
        if (!found) throw new Error(`${made.name}: no message of the business ${want === undefined ? "" : `with ${want} `}in ${options.timeoutMs ?? timeoutMs} ms.\n${transcript()}`);
        return found;
      },
      /** Waits `ms` and fails when the business sent a message that `expectReply` did not take. */
      async expectNoReply(ms = 300) {
        await new Promise((resolve) => { setTimeout(resolve, ms); });
        const extra = outs().slice(cursor);
        if (extra.length > 0) throw new Error(`${made.name}: the business sent ${extra.length} message(s) that the test did not expect.\n${transcript()}`);
      },
    };
    return self;
  }

  return {
    sandbox,
    graphBase,
    /** The address of the sandbox, for an app that uses a provider that is not Meta. The same value as graphBase. */
    base: graphBase,
    phoneNumberId: sandbox.config.phoneNumberId,
    contact,
    /** Many contacts with random names. */
    contacts: (count: number) => Array.from({ length: count }, () => contact()),
    advance: (hours: number) => sandbox.advanceClock(hours * 3600_000),
    faults: (faults?: FaultsInput) => sandbox.setFaults(faults),
    /** Runs a session file, or a session object. Gives the report. `report.text` is the report as text. */
    async replay(session: string | Session, options?: ReplayOptions) {
      const report = await sandbox.replay(typeof session === "string" ? JSON.parse(readFileSync(session, "utf8")) : session, options);
      return { ...report, text: formatReport(report) };
    },
    /** All that the sandbox recorded, with the webhooks and the API calls, for a file or for `replay`. `waId`: only this contact. */
    session: (waId?: string) => sandbox.session(waId),
    /** The webhooks and the API calls in order, each with its body and its answer. */
    get timeline() { return sandbox.timeline().entries; },
    /** The webhooks that the sandbox sent, oldest first: { at, kind, status, error, ms, fault }. */
    get deliveries() { return sandbox.snapshot().deliveries; },
    stop: () => new Promise<Error | undefined>((resolve) => { sandbox.server.closeAllConnections?.(); sandbox.server.close(resolve); }),
  };
}
