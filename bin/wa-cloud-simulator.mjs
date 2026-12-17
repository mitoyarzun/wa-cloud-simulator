#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSandbox } from "../src/sandbox.mjs";
import { formatReport } from "../src/session.mjs";

const HELP = `wa-cloud-simulator: a local stand-in for the WhatsApp Cloud API, with fake contacts.

Usage: wa-cloud-simulator [options]
       wa-cloud-simulator demo [options]
       wa-cloud-simulator replay <session file> [options]

  demo                    Start the sandbox with the example bot and two contacts: a first look
                          with no app of yours. It does not read or write the autosave file.
  replay <file>           Run a recorded session against your app, print each difference,
                          and end with code 1 when a message of the business is different.

  --port <n>              Port of the sandbox. Default 8790.            (WACS_PORT)
  --webhook-url <url>     Where your app gets its webhooks.              (WACS_WEBHOOK_URL)
  --app-secret <text>     Key of the webhook signature.                  (WACS_APP_SECRET)
  --phone-number-id <id>  Id of the business line. Default 100000000000001. (WACS_PHONE_NUMBER_ID)
  --display-number <n>    Number of the business line. Default 15550001000. (WACS_DISPLAY_NUMBER)
  --window-hours <n>      Customer service window. Default 24.          (WACS_WINDOW_HOURS)
  --concurrency <n>       Webhooks at one time. Default 4. 0: no limit. (WACS_CONCURRENCY)
  --number-prefix <n>     Start of a generated contact number. Default 1. (WACS_NUMBER_PREFIX)
  --names <set>           Names of the random contacts: en or es. Default en. (WACS_NAMES)
  --data <file>           File of the autosave. Default: ~/.wa-cloud-simulator/port-<port>.json. (WACS_DATA)
  --autosave / --no-autosave  Save each change to that file, or do not. Default: as the checkbox
                          of the page was at the last run. The first run does not save.
  --timeout <ms>          replay: the longest wait for a message of the business. Default 10000.
  --help
`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(HELP);
  process.exit(0);
}
function option(flag, env) {
  const i = args.indexOf(flag);
  if (i >= 0 && args[i + 1] !== undefined) return args[i + 1];
  return process.env[env];
}

const port = Number(option("--port", "WACS_PORT") ?? 8790);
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
  const botPort = await new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const free = probe.address().port;
      probe.close(() => resolve(free));
    });
  });
  const bot = join(dirname(fileURLToPath(import.meta.url)), "..", "examples", "demo-bot.mjs");
  const env = { ...process.env, PORT: String(botPort), WA_APP_SECRET: "demo-secret", WA_API_BASE: `http://localhost:${port}`, WA_PHONE_NUMBER_ID: option("--phone-number-id", "WACS_PHONE_NUMBER_ID") ?? "100000000000001" };
  const child = spawn(process.execPath, [bot], { env, stdio: ["ignore", "ignore", "inherit"] });
  process.on("exit", () => child.kill());
  demo = { webhookUrl: `http://localhost:${botPort}/webhook`, appSecret: "demo-secret", bot };
}

const sandbox = createSandbox({
  webhookUrl: demo?.webhookUrl ?? option("--webhook-url", "WACS_WEBHOOK_URL"),
  appSecret: demo?.appSecret ?? option("--app-secret", "WACS_APP_SECRET"),
  phoneNumberId: option("--phone-number-id", "WACS_PHONE_NUMBER_ID"),
  displayNumber: option("--display-number", "WACS_DISPLAY_NUMBER"),
  windowHours: option("--window-hours", "WACS_WINDOW_HOURS"),
  concurrency: option("--concurrency", "WACS_CONCURRENCY"),
  numberPrefix: option("--number-prefix", "WACS_NUMBER_PREFIX"),
  names: option("--names", "WACS_NAMES"),
  dataFile: option("--data", "WACS_DATA") ?? join(homedir(), ".wa-cloud-simulator", `port-${port}.json`),
  // The checkbox of the page decides, and the file keeps that choice. A new --data file saves from the start.
  autosave: args.includes("--no-autosave") || args[0] === "replay" || demo ? false : args.includes("--autosave") ? true : option("--data", "WACS_DATA") !== undefined ? undefined : fromFile(),
});

if (args[0] === "replay") {
  if (!args[1]) {
    process.stderr.write("replay needs a session file.\n");
    process.exit(2);
  }
  const session = JSON.parse(readFileSync(args[1], "utf8"));
  sandbox.server.listen(port, "127.0.0.1", async () => {
    const report = await sandbox.replay(session, { timeoutMs: Number(option("--timeout", "WACS_TIMEOUT") ?? 10_000) });
    process.stdout.write(formatReport(report) + "\n");
    process.exit(report.ok ? 0 : 1);
  });
}

else if (demo) sandbox.server.listen(port, "127.0.0.1", () => {
  for (const name of ["Alice Carter", "Ben Stone"]) sandbox.addContact({ name });
  process.stdout.write(
    `wa-cloud-simulator demo: open http://localhost:${port}\n` +
      `  Send "hi" as a contact. The example bot is a restaurant that takes a booking.\n` +
      `  The code of the bot: ${demo.bot}\n` +
      `  Ctrl+C stops the sandbox and the bot.\n`,
  );
});

// The sandbox accepts each request with no check of the caller. Listen on this computer only.
else sandbox.server.listen(port, "127.0.0.1", () => {
  const c = sandbox.config;
  process.stdout.write(
    `wa-cloud-simulator is at http://localhost:${port}\n` +
      `  Graph API base:   http://localhost:${port}\n` +
      `  Webhooks go to:   ${c.webhookUrl}\n` +
      `  Signature:        ${c.appSecret ? "on" : "OFF: set --app-secret to the app secret of your app"}\n` +
      `  Business line:    +${c.displayNumber} (phone number id ${c.phoneNumberId})\n` +
      `  Autosave:         ${sandbox.snapshot().config.autosave ? `on, to ${c.dataFile}` : "off"}\n`,
  );
});
// Write the last changes before the end.
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { sandbox.flush(); process.exit(0); });
