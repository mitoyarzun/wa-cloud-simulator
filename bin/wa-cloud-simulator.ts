#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLIENT_COMMANDS, CLIENT_HELP, main as clientMain, parse, target } from "../src/cli.js";
import { connect } from "../src/client.js";
import { serve } from "../src/mcp.js";
import { notAnOption } from "../src/options.js";
import { ROOT } from "../src/root.js";
import { createSandbox } from "../src/sandbox.js";
import type { SandboxOptions } from "../src/sandbox.js";
import { providerOf } from "../src/providers/index.js";
import { formatReport } from "../src/session.js";

/** The options of a new sandbox. Those in FLAGS have no value. "url" and "start" are for the command mcp. */
const FLAGS = ["new-contacts", "strict", "autosave", "no-autosave"];
const VALUES = ["contact", "port", "provider", "webhook-url", "app-secret", "status-url", "sign-base", "account-sid", "phone-number-id", "display-number", "window-hours", "concurrency", "number-prefix", "names", "allow-host", "token", "data", "timeout"];
const MCP_FLAGS = ["start", "json"], MCP_VALUES = ["url"];

const HELP = `wa-cloud-simulator: a local stand-in for the WhatsApp Cloud API, with fake contacts.

Usage: wa-cloud-simulator [options]
       wa-cloud-simulator demo [options]
       wa-cloud-simulator replay <session file> [options]

  demo                    Start the sandbox with the example bot and two contacts: a first look
                          with no app of yours. It does not read or write the autosave file.
  replay <file>           Run a recorded session against your app, print each difference,
                          and end with code 1 when a message of the business is different.

  --port <n>              Port of the sandbox. Default 8790.            (WACS_PORT)
  --provider <name>       The provider to stand in for: meta, twilio, 360dialog, kapso,
                          kapso-meta. Default meta. See docs/PROVIDERS.md. (WACS_PROVIDER)
  --webhook-url <url>     Where your app gets its webhooks.              (WACS_WEBHOOK_URL)
  --app-secret <text>     Key of the webhook signature. For Twilio: the Auth Token. For 360dialog:
                          the platform secret. For Kapso: the secret_key. (WACS_APP_SECRET)
  --status-url <url>      Twilio only: where the status callbacks go when a message has no
                          StatusCallback. Default: none.                 (WACS_STATUS_URL)
  --sign-base <url>       Twilio only: the public address of your app, when it checks the
                          signature with that address.                   (WACS_SIGN_BASE)
  --account-sid <sid>     Twilio only: the Account SID in the webhooks.  (WACS_ACCOUNT_SID)
  --phone-number-id <id>  Id of the business line. Default 100000000000001. (WACS_PHONE_NUMBER_ID)
  --display-number <n>    Number of the business line. Default 15550001000. (WACS_DISPLAY_NUMBER)
  --window-hours <n>      Customer service window. Default 24.          (WACS_WINDOW_HOURS)
  --concurrency <n>       Webhooks at one time. Default 4. 0: no limit. (WACS_CONCURRENCY)
  --number-prefix <n>     Start of a generated contact number. Default 1. (WACS_NUMBER_PREFIX)
  --names <set>           Names of the random contacts: en or es. Default en. (WACS_NAMES)
  --allow-host <names>    More host names that the sandbox answers to, with commas between them,
                          for example the name of a tunnel. Default: localhost and
                          host.docker.internal only.                     (WACS_ALLOW_HOST)
  --strict                Refuse a send request that breaks a documented limit, with error 100: a text
                          that is too long, two buttons with the same id or title, or two list
                          rows with the same id. Default: the message passes with a warning. Not
                          for Twilio.                                    (WACS_STRICT=1)
  --token <text>          A secret for the control API and the page. Default: none, which is correct
                          when only you can reach the port. Set it on a shared computer and
                          with a forwarded port. Prefer the variable: other users of the
                          computer can see the options of a command.     (WACS_TOKEN)
  --data <file>           File of the autosave. Default: ~/.wa-cloud-simulator/port-<port>.json. (WACS_DATA)
  --autosave / --no-autosave  Save each change to that file, or do not. Default: as the checkbox
                          of the page was at the last run. The first run does not save.
  --timeout <ms>          replay: the longest wait for a message of the business. Default 10000.
  --contact <who>         replay: only this contact of the file, by its number or its name.
  --new-contacts          replay: use new contacts with new numbers, that your app does not know.
  --help

`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(HELP + CLIENT_HELP);
  process.exit(0);
}
// A command for a sandbox that runs. It starts no sandbox.
if (CLIENT_COMMANDS.includes(args[0])) {
  await clientMain(args);
  process.exit(process.exitCode ?? 0);
}
// A first word that is not a command is an error. Without this check, a wrong word starts a sandbox.
if (args[0] !== undefined && !args[0].startsWith("-") && !["demo", "replay", "mcp"].includes(args[0])) {
  process.stderr.write(`"${args[0]}" is not a command. See --help.\n`);
  process.exit(2);
}
/** Stops with a clear line, not with a stack trace. */
function stop(text: string, code = 2): never {
  process.stderr.write(`${text}\n`);
  process.exit(code);
}
{
  const flags = args[0] === "mcp" ? [...FLAGS, ...MCP_FLAGS] : FLAGS;
  const values = args[0] === "mcp" ? [...VALUES, ...MCP_VALUES] : VALUES;
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith("-")) continue;
    const [name, inline] = args[i].split(/=(.*)/s) as [string, string | undefined];
    const key = name.startsWith("--") ? name.slice(2) : "";
    if (flags.includes(key)) {
      if (inline !== undefined) stop(`The option ${name} takes no value.`);
    } else if (!values.includes(key)) stop(notAnOption(name, [...flags, ...values, "help"]));
    // The next argument is the value. `option` reports a value that is not there.
    else if (inline === undefined && args[i + 1] !== undefined && !args[i + 1].startsWith("--")) i += 1;
  }
}
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
/** mcp: standard output has only protocol messages, so each other line goes to standard error. */
const mcp = args[0] === "mcp";
/** mcp: the address and the token of the sandbox that it drives. */
function mcpTarget() {
  try {
    return target(parse(args.slice(1), [...FLAGS, ...MCP_FLAGS]).options);
  } catch (error) {
    return stop((error as Error).message);
  }
}
const say = (text: string) => (mcp ? process.stderr : process.stdout).write(text);
if (mcp && !args.includes("--start")) {
  await serve({ client: connect(mcpTarget()), version: VERSION });
  process.exit(0);
}
if (mcp) {
  // --start: use the sandbox that runs at the address. Start one in this process only when none answers.
  const client = connect(mcpTarget());
  const there = await client.state().then(() => true, (error: Error) => /has a token/.test(error.message));
  if (there) {
    await serve({ client, version: VERSION });
    process.exit(0);
  }
}
/** The value of an option, as `--flag value` or `--flag=value`, or the environment variable. */
function option(flag: string, env: string): string | undefined {
  const joined = args.find((arg) => arg.startsWith(`${flag}=`));
  if (joined !== undefined) return joined.slice(flag.length + 1);
  const i = args.indexOf(flag);
  if (i < 0) return process.env[env];
  // A missing value must not pass in silence: "--token" with no value would start a sandbox with no token.
  if (args[i + 1] === undefined || args[i + 1].startsWith("--")) {
    stop(`The option ${flag} needs a value.`);
  }
  return args[i + 1];
}

const portText = option("--port", "WACS_PORT") ?? "8790";
const port = Number(portText);
if (!/^\d+$/.test(portText) || port < 1 || port > 65535) stop(`The port is a number from 1 to 65535. "${portText}" is not one.`);
/** The choice of the last run, in the default data file. No file: do not save. */
function fromFile() {
  try {
    return JSON.parse(readFileSync(join(homedir(), ".wa-cloud-simulator", `port-${port}.json`), "utf8")).autosave === true;
  } catch {
    return false;
  }
}

/** demo: the example bot as a second process on a free port. It gets the webhooks of this sandbox. */
let demo = null;
if (args[0] === "demo") {
  const botPort = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const free = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(free));
    });
  });
  const bot = join(ROOT, "dist", "examples", "demo-bot.js");
  const env = { ...process.env, PORT: String(botPort), WA_APP_SECRET: "demo-secret", WA_API_BASE: `http://localhost:${port}`, WA_PHONE_NUMBER_ID: option("--phone-number-id", "WACS_PHONE_NUMBER_ID") ?? "100000000000001" };
  const child = spawn(process.execPath, [bot], { env, stdio: ["ignore", "ignore", "inherit"] });
  process.on("exit", () => child.kill());
  demo = { webhookUrl: `http://localhost:${botPort}/webhook`, appSecret: "demo-secret", bot: join(ROOT, "examples", "demo-bot.ts") };
}

try {
  providerOf(option("--provider", "WACS_PROVIDER"));
} catch (error) {
  stop((error as Error).message);
}

/** A value that the sandbox refuses, for example an unknown set of names, is a clear line too. */
function make(options: SandboxOptions) {
  try {
    return createSandbox(options);
  } catch (error) {
    return stop((error as Error).message);
  }
}
const sandbox = make({
  webhookUrl: demo?.webhookUrl ?? option("--webhook-url", "WACS_WEBHOOK_URL"),
  appSecret: demo?.appSecret ?? option("--app-secret", "WACS_APP_SECRET"),
  phoneNumberId: option("--phone-number-id", "WACS_PHONE_NUMBER_ID"),
  displayNumber: option("--display-number", "WACS_DISPLAY_NUMBER"),
  windowHours: option("--window-hours", "WACS_WINDOW_HOURS"),
  concurrency: option("--concurrency", "WACS_CONCURRENCY"),
  numberPrefix: option("--number-prefix", "WACS_NUMBER_PREFIX"),
  names: option("--names", "WACS_NAMES"),
  token: option("--token", "WACS_TOKEN"),
  allowHosts: (option("--allow-host", "WACS_ALLOW_HOST") ?? "").split(","),
  provider: option("--provider", "WACS_PROVIDER"),
  strict: args.includes("--strict") || /^(1|true)$/i.test(process.env.WACS_STRICT ?? ""),
  statusUrl: option("--status-url", "WACS_STATUS_URL"),
  signBase: option("--sign-base", "WACS_SIGN_BASE"),
  accountSid: option("--account-sid", "WACS_ACCOUNT_SID"),
  dataFile: option("--data", "WACS_DATA") ?? join(homedir(), ".wa-cloud-simulator", `port-${port}.json`),
  // The checkbox of the page decides, and the file keeps that choice. A new --data file saves from the start.
  autosave: args.includes("--no-autosave") || args[0] === "replay" || demo ? false : args.includes("--autosave") ? true : option("--data", "WACS_DATA") !== undefined ? undefined : fromFile(),
});

sandbox.server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") stop(`Port ${port} is in use. If a sandbox runs there, open http://localhost:${port}. For a second one, use a different port: --port ${port < 65535 ? port + 1 : 8790}`, 1);
  if (error.code === "EACCES") stop(`This user cannot open port ${port}. Use a port above 1023, for example --port 8790.`, 1);
  stop(`The sandbox cannot listen on port ${port}: ${error.message}`, 1);
});

/** The address of the page. With a token, the address gives the token to the page of that tab. */
const pageUrl = () => `http://localhost:${port}${sandbox.config.token ? `/#token=${encodeURIComponent(sandbox.config.token)}` : ""}`;

if (args[0] === "replay") {
  if (!args[1]) {
    process.stderr.write("replay needs a session file.\n");
    process.exit(2);
  }
  const session = JSON.parse(readFileSync(args[1], "utf8"));
  sandbox.server.listen(port, "127.0.0.1", async () => {
    const report = await sandbox.replay(session, {
      timeoutMs: Number(option("--timeout", "WACS_TIMEOUT") ?? 10_000),
      newContacts: args.includes("--new-contacts"),
      contacts: args.some((a) => /^--contact(=|$)/.test(a)) ? [option("--contact", "") ?? ""] : undefined,
    }).catch((error: Error) => stop(error.message));
    process.stdout.write(formatReport(report) + "\n");
    process.exit(report.ok ? 0 : 1);
  });
}

else if (demo) sandbox.server.listen(port, "127.0.0.1", () => {
  for (const name of ["Alice Carter", "Ben Stone"]) sandbox.addContact({ name });
  process.stdout.write(
    `wa-cloud-simulator demo: open ${pageUrl()}\n` +
      `  Send "hi" as a contact. The example bot is a restaurant that takes a booking.\n` +
      `  The code of the bot: ${demo.bot}\n` +
      `  Ctrl+C stops the sandbox and the bot.\n`,
  );
});

// Listen on this computer only. With no token, the sandbox accepts each request with no check of the caller.
else sandbox.server.listen(port, "127.0.0.1", () => {
  const c = sandbox.config;
  say(
    `wa-cloud-simulator is at ${pageUrl()}\n` +
      sandbox.lines(port).map(([label, value]) => `  ${`${label}:`.padEnd(18)}${value}\n`).join("") +
      `  Autosave:         ${sandbox.snapshot().config.autosave ? `on, to ${c.dataFile}` : "off"}\n` +
      `  Limits:           ${c.strict ? "strict: a request over a documented limit gets error 100" : "a warning only. --strict refuses the request"}\n` +
      `  Token:            ${c.token ? "on: the control API and the page need it" : "off"}\n`,
  );
  // mcp --start: the sandbox and the MCP server are one process. The end of the input stops the two.
  if (mcp) serve({ client: connect({ url: `http://localhost:${port}`, token: c.token }), version: VERSION }).then(() => { sandbox.flush(); process.exit(0); });
});
// Write the last changes before the end.
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { sandbox.flush(); process.exit(0); });
