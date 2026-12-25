// The commands that drive a sandbox that runs: add a contact, write as a contact, read a chat.
// Each command is one call of the client, so a shell script or a coding agent can test an app with them.

import { SandboxError, connect, line } from "./client.js";
import { notAnOption } from "./options.js";
import type { Client, ConnectOptions, Faults, TurnResult } from "./client.js";

/** The options of a command line: a text, or `true` for an option that has no value. */
export type CliOptions = Record<string, string | true | undefined>;

/** What a command gives: a code for the process, a text for a person, and data for a program. */
export interface CommandResult {
  code: number;
  text: string;
  json: unknown;
}

export const CLIENT_HELP = `Commands for a sandbox that runs. Each one takes --url, --token and --json.

  status                         The settings, the clock, the faults and the contacts.
  contacts                       The contacts.
  add [name] [--number <n>]      Add a contact. No name: a random name.
  remove <contact>               Remove a contact.
  send <contact> <text>          Write to the app as the contact, then print the answer of the app.
                                 Code 1 when the webhook failed and no answer came. The same for tap and media.
  tap <contact> <button title>   Tap a reply button, or pick the row of a list with this title, then print
                                 the answer of the app.
  media <contact> [file] [--caption <text>]
                                 Send a file as the contact. No file: a picture of one pixel.
  chat <contact> [--last <n>]    Print the chat.
  expect <contact> <text>        Wait for a message of the app with this text. /text/ is a pattern.
                                 Code 1 when no such message arrives.
  read <contact>                 The contact reads the chat: the app gets the "read" statuses.
  close-window <contact>         Close the customer service window of the contact.
  webhooks [--last <n>]          The last webhooks and the answers of the app.
  clock <+hours | reset>         Move the clock of the sandbox, for example: clock +25
  faults [name=value ...]        Show or set faults: duplicate=0.5 delayMs=2000 shuffleStatuses=true
                                 retry=true graph=rateLimit|server|none graphRate=1. "faults off": all off.
  reset --yes                    Delete all contacts and chats.
  mcp [--start]                  An MCP server on standard input and output, for a coding agent.
                                 --start: start a sandbox in the same process when none runs at --url.

  <contact> is a number, a name or a part of a name.
  --url <address>   The sandbox. Default http://localhost:8790, or the port of --port. (WACS_URL)
  --token <text>    The token of the sandbox, when it has one.                       (WACS_TOKEN)
  --wait <ms>       send, tap, media: the longest wait for the answer. Default 5000. 0: no wait.
                    expect: the longest wait. Default 5000.
  --json            Print the result as JSON.
`;

export const CLIENT_COMMANDS = ["status", "contacts", "add", "remove", "send", "tap", "media", "chat", "expect", "read", "close-window", "webhooks", "clock", "faults", "reset"];

/** The options of the commands for a sandbox that runs: those with no value, and all of them. */
const CLIENT_FLAGS = ["json", "yes", "start", "no-wait", "help"];
const CLIENT_OPTIONS = [...CLIENT_FLAGS, "url", "port", "token", "wait", "number", "caption", "kind", "last"];

/** Splits the arguments into words and options. An option in `flags` has no value. With `known`, a different name is an error. */
export function parse(argv: string[], flags: string[] = CLIENT_FLAGS, known?: string[]): { words: string[]; options: CliOptions } {
  const words: string[] = [], options: CliOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") { words.push(...argv.slice(i + 1)); break; }
    // "+25" and "-5" are words, not options.
    if (!arg.startsWith("--")) { words.push(arg); continue; }
    const [key, inline] = arg.slice(2).split(/=(.*)/s) as [string, string | undefined];
    if (known && !known.includes(key)) throw new SandboxError(notAnOption(`--${key}`, known));
    if (inline !== undefined) options[key] = inline;
    else if (flags.includes(key)) options[key] = true;
    else if (argv[i + 1] !== undefined) options[key] = argv[++i];
    else throw new SandboxError(`The option --${key} needs a value.`);
  }
  return { words, options };
}

/** The address of the sandbox from the options and the environment. */
export function target(options: CliOptions, env: NodeJS.ProcessEnv = process.env): { url: string; token: string } {
  return {
    url: String(options.url ?? env.WACS_URL ?? `http://localhost:${options.port ?? env.WACS_PORT ?? 8790}`),
    token: String(options.token ?? env.WACS_TOKEN ?? ""),
  };
}

const FAULT_KEYS: Record<keyof Faults, (value: string) => number | boolean | string> = { duplicate: Number, delayMs: Number, graphRate: Number, shuffleStatuses: (v) => v === "true" || v === "1", retry: (v) => v === "true" || v === "1", graph: String };
const ALL_OFF: Faults = { duplicate: 0, delayMs: 0, shuffleStatuses: false, retry: false, graph: "none", graphRate: 1 };

function parseFaults(words: string[]): Faults {
  if (words.length === 1 && words[0] === "off") return ALL_OFF;
  const out: Record<string, number | boolean | string> = {};
  for (const word of words) {
    const [key, value] = word.split(/=(.*)/s) as [string, string | undefined];
    if (!Object.hasOwn(FAULT_KEYS, key) || value === undefined) throw new SandboxError(`"${word}" is not a fault. Use name=value with one of: ${Object.keys(FAULT_KEYS).join(", ")}. Or: faults off.`);
    out[key] = FAULT_KEYS[key as keyof Faults](value);
  }
  return out;
}

function pattern(text: string): string | RegExp {
  const m = /^\/(.+)\/([a-z]*)$/s.exec(text);
  if (!m) return text;
  try {
    return new RegExp(m[1]!, m[2]);
  } catch (error) {
    throw new SandboxError(`"${text}" is not a correct pattern: ${(error as Error).message}`);
  }
}

const contactLine = (c: { name: string; number: string; messages: number; windowOpen: boolean; blocked?: boolean; noAccount?: boolean }) => `${c.name}  +${c.number}  ${c.messages} message${c.messages === 1 ? "" : "s"}${c.windowOpen ? "" : "  window closed"}${c.blocked ? "  blocked the business" : ""}${c.noAccount ? "  no account" : ""}`;

/**
 * The result of an action of a contact: the answer of the app, or `done` when there was no wait. A webhook that
 * failed is a line of the text. Code 1 when it failed and no answer came: the app does not run, or refused it.
 */
function turnResult(out: TurnResult, waited: boolean, done: string): CommandResult {
  const hook = out.webhook as { ok?: boolean; error?: string; status?: number } | null;
  const failed = hook?.ok === false;
  const text = [
    ...(waited ? out.replies.map(line) : failed ? [] : [done]),
    ...(failed ? [`The webhook failed${hook.status ? ` with status ${hook.status}` : ""}: ${hook.error}`] : waited && out.replies.length === 0 ? ["(no answer of the business in this time)"] : []),
  ].join("\n");
  return { code: failed && out.replies.length === 0 ? 1 : 0, text, json: out };
}

/**
 * Runs one command. The result: { code, text, json }. `text` is for a person, `json` for a program.
 */
export async function run(argv: string[], env: NodeJS.ProcessEnv = process.env, deps: { connect?: (options: ConnectOptions) => Client } = {}): Promise<CommandResult> {
  const { words, options } = parse(argv, CLIENT_FLAGS, CLIENT_OPTIONS);
  const [command, ...rest] = words;
  const wa = (deps.connect ?? connect)(target(options, env));
  const waitMs = Number(options.wait ?? 5000);
  if (!(waitMs >= 0)) throw new SandboxError(`--wait needs a number of milliseconds. "${options.wait}" is not one.`);
  const wait = { waitMs: options["no-wait"] ? 0 : waitMs };
  const need = (value: string | undefined, what: string): string => {
    if (value === undefined || value === "") throw new SandboxError(`${command} needs ${what}. See --help.`);
    return value;
  };

  switch (command) {
    case "status": {
      const s = await wa.status();
      const text = [
        `Sandbox:      ${s.url}`,
        `Webhooks to:  ${s.webhookUrl}${s.signed ? " (signed)" : " (NOT signed)"}`,
        `Business:     +${s.businessNumber}, phone number id ${s.phoneNumberId}, Graph API ${s.graphVersion}`,
        `Clock:        ${s.clock}${s.clockAheadHours ? ` (${s.clockAheadHours} hours ahead of the real time)` : ""}`,
        `Faults:       ${s.faults.length ? s.faults.join(", ") : "none"}`,
        `Sent by the business: ${s.businessMessages.text} text, ${s.businessMessages.buttons} with buttons, ${s.businessMessages.template} template, ${s.businessMessages.media} media, ${s.businessMessages.failed} failed`,
        `Contacts (${s.contacts.length}):`,
        ...s.contacts.map((c) => `  ${contactLine(c)}`),
      ].join("\n");
      return { code: 0, text, json: s };
    }
    case "contacts": {
      const { contacts } = await wa.status();
      return { code: 0, text: contacts.length ? contacts.map(contactLine).join("\n") : "No contacts. Add one: add \"Alice\"", json: contacts };
    }
    case "add": {
      const made = await wa.add({ name: rest.join(" ") || undefined, number: options.number as string | undefined });
      return { code: 0, text: `Added ${made.name}, +${made.number}`, json: made };
    }
    case "remove": {
      const gone = await wa.remove(need(rest.join(" "), "a contact"));
      return { code: 0, text: `Removed ${gone.name}, +${gone.number}`, json: gone };
    }
    case "send": {
      const out = await wa.send(need(rest[0], "a contact"), need(rest.slice(1).join(" "), "a text"), wait);
      return turnResult(out, wait.waitMs > 0, `Sent as ${out.contact.name}.`);
    }
    case "tap": {
      const out = await wa.tap(need(rest[0], "a contact"), need(rest.slice(1).join(" "), "the title of a button"), wait);
      return turnResult(out, wait.waitMs > 0, `Tapped as ${out.contact.name}.`);
    }
    case "media": {
      const out = await wa.sendMedia(need(rest[0], "a contact"), { path: rest[1], caption: String(options.caption ?? ""), kind: options.kind as string | undefined }, wait);
      return turnResult(out, wait.waitMs > 0, `Sent as ${out.contact.name}.`);
    }
    case "chat": {
      const out = await wa.chat(need(rest.join(" "), "a contact"), { last: options.last ? Number(options.last) : undefined });
      const head = `${out.contact.name}, +${out.contact.number}${out.contact.windowOpen ? "" : " (window closed)"}`;
      return { code: 0, text: [head, ...(out.messages.length ? out.messages.map(line) : ["(no message)"])].join("\n"), json: out };
    }
    case "expect": {
      const want = need(rest.slice(1).join(" "), "a text");
      const out = await wa.expect(need(rest[0], "a contact"), pattern(want), { waitMs });
      if (out.found) return { code: 0, text: line(out.found), json: out };
      const chat = await wa.chat(out.contact.number);
      return { code: 1, text: `No message of the business to ${out.contact.name} has ${want}. The chat:\n${chat.messages.map(line).join("\n") || "(no message)"}`, json: { ...out, chat: chat.messages } };
    }
    case "read": {
      const who = await wa.read(need(rest.join(" "), "a contact"));
      return { code: 0, text: `${who.name} read the chat.`, json: who };
    }
    case "close-window": {
      const who = await wa.closeWindow(need(rest.join(" "), "a contact"));
      return { code: 0, text: `The window of ${who.name} is closed.`, json: who };
    }
    case "webhooks": {
      const list = await wa.webhooks({ last: Number(options.last ?? 20) });
      return { code: 0, text: list.length ? list.map((d) => `${d.at}  ${d.kind.padEnd(8)} -> ${d.error ? `FAILED: ${d.error}` : d.status} (${d.ms} ms)${d.fault ? `  fault: ${d.fault}` : ""}`).join("\n") : "No webhooks.", json: list };
    }
    case "clock": {
      const arg = need(rest[0], "+hours or reset");
      const hours = Number(arg);
      if (arg !== "reset" && !(hours > 0)) throw new SandboxError(`clock needs a number of hours above 0, for example +25, or reset. "${arg}" is not one. The clock does not go back, only to the real time.`);
      const out = await wa.clock(arg === "reset" ? { reset: true } : { advanceHours: hours });
      return { code: 0, text: `The clock of the sandbox: ${out.clock}${out.clockAheadHours ? ` (${out.clockAheadHours} hours ahead of the real time)` : " (the real time)"}`, json: out };
    }
    case "faults": {
      const out = await wa.faults(parseFaults(rest));
      return { code: 0, text: Object.entries(out).map(([k, v]) => `${k}=${v}`).join("  "), json: out };
    }
    case "reset": {
      if (!options.yes) throw new SandboxError("reset deletes all contacts and chats of the sandbox. Add --yes to do it.");
      await wa.reset();
      return { code: 0, text: "All contacts and chats are deleted.", json: { ok: true } };
    }
    default:
      throw new SandboxError(`"${command}" is not a command. See --help.`);
  }
}

/** The text with no control characters, but with its line breaks and tabs. */
export const plain = (text: unknown): string => String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "\uFFFD");

/** Runs one command and writes the result. The process ends with the code of the command. */
export async function main(argv: string[]): Promise<void> {
  const json = argv.includes("--json");
  try {
    const out = await run(argv);
    // The text of an app can have control characters that change the terminal. JSON has them as escapes.
    process.stdout.write(`${json ? JSON.stringify(out.json, null, 2) : plain(out.text)}\n`);
    process.exitCode = out.code;
  } catch (error) {
    if (!(error instanceof SandboxError)) throw error;
    if (json) process.stdout.write(`${JSON.stringify({ error: error.message }, null, 2)}\n`);
    else process.stderr.write(`${plain(error.message)}\n`);
    process.exitCode = 2;
  }
}
