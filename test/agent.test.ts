import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, SandboxError } from "../src/client.js";
import { parse, plain, run, target } from "../src/cli.js";
import { TOOLS, createMcp } from "../src/mcp.js";
import { GRAPH_VERSION } from "../src/meta.js";
import { ROOT } from "../src/root.js";
import { startSandbox } from "../src/testing.js";
import type { StartOptions } from "../src/testing.js";
import type { Json } from "../src/types.js";

const BIN = join(ROOT, "dist", "bin", "wa-cloud-simulator.js");
const open: Array<{ stop: () => Promise<unknown> }> = [];
afterEach(async () => { for (const wa of open.splice(0)) await wa.stop(); });

/** A sandbox with a bot in the same process: "hi" gets two buttons, a tap gets a text, a picture gets a text. */
async function withBot(options: StartOptions = {}) {
  const say = (wa: { graphBase: string; phoneNumberId: string }, to: string, body: Json) => fetch(`${wa.graphBase}/${GRAPH_VERSION}/${wa.phoneNumberId}/messages`, { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", to, ...body }) });
  const wa = await startSandbox({
    appSecret: "secret",
    ...options,
    handler: async (request) => {
      for (const m of ((await request.json()) as Json).entry[0].changes[0].value.messages ?? []) {
        if (m.type === "text" && m.text.body === "hi") await say(wa, m.from, { type: "interactive", interactive: { type: "button", body: { text: "Are you coming?" }, action: { buttons: [{ type: "reply", reply: { id: "yes", title: "Going" } }, { type: "reply", reply: { id: "no", title: "Not going" } }] } } });
        else if (m.type === "interactive") await say(wa, m.from, { type: "text", text: { body: `Noted: ${m.interactive.button_reply.title}` } });
        else if (m.type === "image") await say(wa, m.from, { type: "text", text: { body: `Got a picture: ${m.image.caption ?? ""}` } });
      }
      return new Response("ok");
    },
  });
  open.push(wa);
  return { wa, client: connect({ url: wa.graphBase, token: options.token }) };
}

const fast = { waitMs: 2000, quietMs: 60 };

test("the client: add a contact, send, tap, read the chat, and clear errors", async () => {
  const { client } = await withBot();
  assert.deepEqual(await client.add({ name: "Alice Carter", number: "14155550101" }), { name: "Alice Carter", number: "14155550101" });
  await client.add({ name: "Alice Stone" });
  const hi = await client.send("alice carter", "hi", fast);
  assert.deepEqual(hi.contact, { name: "Alice Carter", number: "14155550101" });
  assert.deepEqual(hi.replies.map((m) => [m.from, m.text, m.buttons]), [["business", "Are you coming?", ["Going", "Not going"]]]);
  // A part of a name, a number, and a title with different capital letters.
  const tap = await client.tap("carter", "going", fast);
  assert.equal(tap.replies[0].text, "Noted: Going");
  const chat = await client.chat("14155550101");
  assert.deepEqual(chat.messages.map((m) => m.from), ["contact", "business", "contact", "business"]);
  assert.equal((await client.chat("carter", { last: 1 })).messages.length, 1);
  const picture = await client.sendMedia("carter", { caption: "the cake" }, fast);
  assert.equal(picture.replies[0].text, "Got a picture: the cake");
  assert.equal((await client.expect("carter", /noted: going/i, { waitMs: 300 })).found?.text, "Noted: Going");
  assert.equal((await client.expect("carter", "never", { waitMs: 150 })).found, null);
  // No wait, and a text with no answer.
  assert.deepEqual((await client.send("carter", "silence", { waitMs: 0 })).replies, []);
  assert.deepEqual((await client.send("carter", "silence", { waitMs: 200 })).replies, []);

  await assert.rejects(client.send("alice", "hi"), (e) => e instanceof SandboxError && /2 contacts fit "alice".*Use the number/.test(e.message));
  await assert.rejects(client.send("bob", "hi"), /No contact has the name "bob". The contacts: Alice Carter/);
  await assert.rejects(client.send("19995550100", "hi"), /No contact has the number 19995550100/);
  await assert.rejects(client.tap("carter", "Maybe"), /has the button "Maybe". The newest buttons: \[Going\] \[Not going\]/);
  await assert.rejects(client.sendMedia("carter", { path: "/no/such/file.png" }), /is not there/);
  await assert.rejects(connect({ url: "http://127.0.0.1:1" }).status(), (e) => e instanceof SandboxError && /No sandbox answers at http:\/\/127.0.0.1:1/.test(e.message));
});

test("the client: the status, the clock, the window, the faults, the webhooks and the reset", async () => {
  const { client } = await withBot();
  await client.add({ name: "Ben" });
  await client.send("ben", "hi", fast);
  const status = await client.status();
  assert.equal(status.signed, true);
  assert.equal(status.contacts[0].windowOpen, true);
  assert.deepEqual(status.faults, []);
  assert.equal((await client.clock({ advanceHours: 25 })).clockAheadHours, 25);
  assert.equal((await client.status()).contacts[0].windowOpen, false);
  assert.equal((await client.clock({ reset: true })).clockAheadHours, 0);
  await client.closeWindow("ben");
  assert.equal((await client.status()).contacts[0].windowOpen, false);
  assert.equal((await client.faults({ duplicate: 0.5, retry: true })).duplicate, 0.5);
  assert.deepEqual((await client.status()).faults, ["duplicate=0.5", "retry=true"]);
  const hooks = await client.webhooks({ last: 50 });
  assert.ok(hooks.some((h) => h.kind === "message" && h.status === 200));
  await client.read("ben");
  await client.reset();
  assert.deepEqual((await client.status()).contacts, []);
});

test("the client sends the token of a sandbox that has one", async () => {
  const { wa } = await withBot({ token: "s3cret" });
  await assert.rejects(connect({ url: wa.graphBase, token: "" }).status(), /has a token. Set WACS_TOKEN or --token/);
  await assert.rejects(connect({ url: wa.graphBase, token: "wrong" }).status(), /has a token/);
  assert.equal((await connect({ url: wa.graphBase, token: "s3cret" }).status()).contacts.length, 0);
});

test("the command line: the options, the text and JSON results, and the exit codes", async () => {
  assert.deepEqual(parse(["send", "alice", "hi there", "--wait", "100", "--json", "--url=http://x"]), { words: ["send", "alice", "hi there"], options: { wait: "100", json: true, url: "http://x" } });
  assert.deepEqual(parse(["clock", "+25"]).words, ["clock", "+25"]);
  assert.throws(() => parse(["chat", "a", "--last"]), /--last needs a value/);
  assert.deepEqual(target({}, {}), { url: "http://localhost:8790", token: "" });
  assert.deepEqual(target({ port: "9000" }, { WACS_TOKEN: "t" }), { url: "http://localhost:9000", token: "t" });
  assert.deepEqual(target({ url: "http://a" }, { WACS_URL: "http://b" }), { url: "http://a", token: "" });

  const { wa } = await withBot();
  const cli = async (...argv: string[]) => (await run([...argv, "--url", wa.graphBase, "--wait", "1500"], {})) as { code: number; text: string; json: Json };
  assert.match((await cli("add", "Alice", "Carter", "--number", "14155550101")).text, /^Added Alice Carter, \+14155550101$/);
  assert.match((await cli("contacts")).text, /^Alice Carter {2}\+14155550101 {2}0 messages/);
  const hi = await cli("send", "alice", "hi");
  assert.equal(hi.code, 0);
  assert.equal(hi.text, "business: Are you coming? [Going] [Not going]");
  assert.equal(hi.json.replies[0].buttons[0], "Going");
  assert.equal((await cli("tap", "alice", "Not", "going")).text, "business: Noted: Not going");
  assert.equal((await cli("chat", "alice", "--last", "2")).text, "Alice Carter, +14155550101\ncontact : Not going\nbusiness: Noted: Not going");
  assert.equal((await cli("media", "alice", "--caption", "cake")).text, "business: Got a picture: cake");
  assert.match((await cli("chat", "alice")).text, /contact : \[image\] cake/);
  const found = await run(["expect", "alice", "/noted: \\w+/i", "--url", wa.graphBase, "--wait", "200"], {});
  assert.equal(found.code, 0);
  const missing = await run(["expect", "alice", "a refund", "--url", wa.graphBase, "--wait", "150"], {});
  assert.equal(missing.code, 1);
  assert.match(missing.text, /^No message of the business to Alice Carter has a refund. The chat:\ncontact : hi/);
  assert.match((await cli("status")).text, /Webhooks to: {2}http:\/\/app.test\/webhook \(signed\)/);
  assert.match((await cli("clock", "+25")).text, /25 hours ahead of the real time/);
  assert.match((await cli("clock", "reset")).text, /the real time/);
  await assert.rejects(cli("clock", "-3"), /does not go back/);
  assert.match((await cli("faults", "duplicate=0.25", "retry=true")).text, /duplicate=0.25 .*retry=true/);
  assert.match((await cli("faults", "off")).text, /duplicate=0 .*retry=false/);
  await assert.rejects(cli("faults", "speed=9"), /"speed=9" is not a fault/);
  assert.match((await cli("webhooks", "--last", "2")).text, /message {2}-> 200|status {3}-> 200/);
  assert.match((await cli("close-window", "alice")).text, /The window of Alice Carter is closed/);
  assert.match((await cli("read", "alice")).text, /Alice Carter read the chat/);
  await assert.rejects(cli("reset"), /Add --yes/);
  await assert.rejects(cli("send", "alice"), /send needs a text/);
  await assert.rejects(cli("fly"), /"fly" is not a command/);
  assert.equal((await cli("reset", "--yes")).json.ok, true);
  assert.equal((await cli("contacts")).text, 'No contacts. Add one: add "Alice"');
});

test("the command line: a webhook that failed is in the text, and gives code 1 when no answer came", async () => {
  let answer: () => Response = () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); };
  // The app answers only the messages. An answer to a status would make the next status, with no end.
  const wa = await startSandbox({ handler: async (request) => (((await request.json()) as Json).entry[0].changes[0].value.messages ? answer() : new Response("ok")) });
  open.push(wa);
  const alice = wa.contact("Alice");
  const cli = (...argv: string[]) => run([...argv, "--url", wa.graphBase], {});
  for (const wait of ["0", "150"]) {
    const down = await cli("send", "alice", "hi", "--wait", wait);
    assert.equal(down.code, 1);
    assert.equal(down.text, "The webhook failed: No answer from http://app.test/webhook: ECONNREFUSED");
  }
  answer = () => new Response("wrong signature", { status: 401 });
  const refused = await cli("media", "alice", "--wait", "150");
  assert.deepEqual([refused.code, refused.text], [1, "The webhook failed with status 401: wrong signature"]);
  // The app sent its answer, and then failed. The text has the two.
  answer = () => { wa.sandbox.businessSends(wa.phoneNumberId, { messaging_product: "whatsapp", to: alice.waId, type: "text", text: { body: "hello" } }); return new Response("crash", { status: 500 }); };
  const half = await cli("send", "alice", "hi", "--wait", "1500");
  assert.deepEqual([half.code, half.text], [0, "business: hello\nThe webhook failed with status 500: crash"]);
  answer = () => new Response("ok");
  const quiet = await cli("send", "alice", "hi", "--wait", "150");
  assert.deepEqual([quiet.code, quiet.text], [0, "(no answer of the business in this time)"]);
  assert.deepEqual((await cli("send", "alice", "hi", "--wait", "0")).text, "Sent as Alice.");
});

const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" } };

test("MCP with the initialize step: the versions, the tools and a conversation", async () => {
  const { client } = await withBot();
  const mcp = createMcp({ client, version: "9.9.9" });
  const call = (id: unknown, method: string, params?: Json): Promise<Json> => mcp.handle({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });

  const init = await call(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.deepEqual(init.result.serverInfo, { name: "wa-cloud-simulator", title: "wa-cloud-simulator", version: "9.9.9" });
  assert.equal(init.result.resultType, undefined);
  // A version that this server does not know gets the newest version with the initialize step.
  assert.equal((await call(2, "initialize", { protocolVersion: "2099-01-01", capabilities: {} })).result.protocolVersion, "2025-11-25");
  assert.equal(await mcp.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.equal(await mcp.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 9 } }), null);
  assert.deepEqual(await call("p", "ping"), { jsonrpc: "2.0", id: "p", result: {} });

  const list = (await call(3, "tools/list")).result;
  assert.deepEqual(list.tools.map((t: Json) => t.name), TOOLS.map((t) => t.name));
  assert.equal(list.ttlMs, undefined);
  for (const tool of list.tools) {
    assert.match(tool.name, /^[A-Za-z0-9_.-]{1,128}$/);
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.run, undefined);
    assert.ok(tool.description.length > 20);
    assert.equal(typeof tool.annotations.readOnlyHint, "boolean");
  }
  assert.equal(new Set(list.tools.map((t: Json) => t.name)).size, list.tools.length);

  const tool = async (name: string, args: Json): Promise<Json> => (await call(10, "tools/call", { name, arguments: args })).result;
  const added = await tool("add_contact", { name: "Alice Carter" });
  assert.equal(added.isError, false);
  assert.equal(added.structuredContent.name, "Alice Carter");
  assert.deepEqual(JSON.parse(added.content[0].text), added.structuredContent);
  const hi = await tool("send_message", { contact: "alice", text: "hi", wait_ms: 2000 });
  assert.deepEqual(hi.structuredContent.replies[0].buttons, ["Going", "Not going"]);
  assert.match(hi.content[0].text, /^business: Are you coming\? \[Going\] \[Not going\]\n\n\{/);
  assert.equal((await tool("tap_button", { contact: "alice", title: "Going", wait_ms: 2000 })).structuredContent.replies[0].text, "Noted: Going");
  assert.equal((await tool("get_chat", { contact: "alice" })).structuredContent.messages.length, 4);
  assert.equal((await tool("wait_for_message", { contact: "alice", text: "noted", wait_ms: 300 })).structuredContent.found.text, "Noted: Going");
  assert.equal((await tool("send_media", { contact: "alice", caption: "cake", wait_ms: 2000 })).structuredContent.replies[0].text, "Got a picture: cake");
  assert.equal((await tool("status", {})).structuredContent.contacts.length, 1);
  assert.ok((await tool("list_webhooks", { last: 3 })).structuredContent.webhooks.length <= 3);
  assert.equal((await tool("set_clock", { advance_hours: 25 })).structuredContent.clockAheadHours, 25);
  assert.equal((await tool("set_clock", { reset: true })).structuredContent.clockAheadHours, 0);
  assert.equal((await tool("set_faults", { duplicate: 0.5, shuffle_statuses: true })).structuredContent.shuffleStatuses, true);
  assert.equal((await tool("set_faults", { all_off: true })).structuredContent.duplicate, 0);
  assert.equal((await tool("close_window", { contact: "alice" })).isError, false);
  assert.equal((await tool("mark_read", { contact: "alice" })).isError, false);

  // An error of a tool is a result that the model can read. An error of the protocol is a JSON-RPC error.
  const noOne = await tool("send_message", { contact: "bob", text: "hi" });
  assert.equal(noOne.isError, true);
  assert.match(noOne.content[0].text, /No contact has the name "bob"/);
  assert.match((await tool("send_message", { contact: "alice" })).content[0].text, /The argument "text" is necessary/);
  assert.match((await tool("send_message", { contact: "alice", text: "x", wait: 5 })).content[0].text, /"wait" is not an argument of send_message/);
  assert.match((await tool("get_chat", { contact: "alice", last: "2" })).content[0].text, /"last" must be an integer/);
  assert.match((await tool("set_faults", { graph: "slow" })).content[0].text, /must be one of: none, rateLimit, server/);
  assert.match((await tool("set_clock", {})).content[0].text, /advance_hours above 0, or reset/);
  assert.equal((await tool("reset_sandbox", { confirm: false })).isError, true);
  assert.equal((await tool("status", {})).structuredContent.contacts.length, 1);
  assert.equal((await tool("reset_sandbox", { confirm: true })).isError, false);
  assert.deepEqual((await call(11, "tools/call", { name: "fly", arguments: {} })).error, { code: -32602, message: "Unknown tool: fly" });
  assert.equal((await call(12, "resources/list")).error.code, -32601);
  assert.equal(((await mcp.handle([{ jsonrpc: "2.0", id: 1, method: "ping" }])) as Json).error.code, -32600);
  assert.equal(((await mcp.handle({ id: 5, method: "ping" })) as Json).error.code, -32600);
  assert.equal((await call(13, "tools/call", [])).error.code, -32602);
});

test("MCP of 2026-07-28: no first step, the version in each request", async () => {
  const { client } = await withBot();
  const mcp = createMcp({ client, version: "9.9.9" });
  const call = (id: unknown, method: string, params: Json = {}, meta: Json = META): Promise<Json> => mcp.handle({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } });

  const found = (await call("d", "server/discover")).result;
  assert.equal(found.resultType, "complete");
  assert.deepEqual(found.supportedVersions, ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]);
  assert.deepEqual(found.capabilities, { tools: {} });
  assert.equal(typeof found.ttlMs, "number");
  assert.equal(found.cacheScope, "public");
  assert.equal(found._meta["io.modelcontextprotocol/serverInfo"].version, "9.9.9");

  const list = (await call(1, "tools/list")).result;
  assert.equal(list.resultType, "complete");
  assert.equal(list.cacheScope, "public");
  assert.ok(list.ttlMs > 0);
  assert.equal(list.tools.length, TOOLS.length);

  const added = (await call(2, "tools/call", { name: "add_contact", arguments: { name: "Ben" } })).result;
  assert.equal(added.resultType, "complete");
  assert.equal(added.isError, false);
  assert.equal(added.structuredContent.name, "Ben");

  const old = await call(3, "tools/list", {}, { ...META, "io.modelcontextprotocol/protocolVersion": "1900-01-01" });
  assert.equal(old.error.code, -32022);
  assert.equal(old.error.data.requested, "1900-01-01");
  assert.ok(old.error.data.supported.includes("2026-07-28"));
  const bare = await call(4, "tools/list", {}, { "io.modelcontextprotocol/protocolVersion": "2026-07-28" });
  assert.equal(bare.error.code, -32602);
});

/**
 * Runs the real command with the MCP server and sends the lines one after the other: a request waits
 * for the answer of the request before it. Gives the answers by id.
 */
function stdio(args: string[], env: Record<string, string>, lines: Array<string | Json>) {
  return new Promise<{ code: number | null; out: string; err: string; answers: Record<string, Json> }>((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, "mcp", ...args], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "", next = 0, seen = 0;
    const messages = (): Json[] => out.split("\n").slice(0, -1).filter(Boolean).map((l) => JSON.parse(l));
    const step = () => {
      while (next < lines.length) {
        const line = lines[next++];
        child.stdin.write(`${typeof line === "string" ? line : JSON.stringify(line)}\n`);
        // A request and a line that is not JSON get an answer. A notification and an empty line get none.
        if (typeof line === "string" ? line.trim() !== "" : line.id !== undefined) return;
      }
      child.stdin.end();
    };
    child.stdout.on("data", (d) => {
      out += d;
      const count = messages().length;
      if (count > seen) { seen = count; step(); }
    });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out, err, answers: Object.fromEntries(messages().map((m) => [m.id, m])) }));
    step();
  });
}

test("the mcp command: lines of JSON on the two streams, and nothing else on the output", async () => {
  const { wa } = await withBot();
  const run = await stdio([], { WACS_URL: wa.graphBase, WACS_TOKEN: "" }, [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    "this is not JSON",
    "",
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "add_contact", arguments: { name: "Zoe Hall" } } },
    { jsonrpc: "2.0", id: 3, method: "tools/list" },
  ]);
  assert.equal(run.code, 0);
  assert.equal(run.err, "");
  assert.equal(run.answers[1].result.protocolVersion, "2025-11-25");
  assert.match(run.answers[1].result.serverInfo.version, /^\d+\.\d+\.\d+/);
  assert.equal(run.answers[3].result.tools.length, TOOLS.length);
  assert.equal(run.answers.null.error.code, -32700);
  // Each line of the output is one JSON message with no line break inside.
  const outLines = run.out.split("\n").filter(Boolean);
  assert.equal(outLines.length, 4);
  for (const l of outLines) assert.equal(JSON.parse(l).jsonrpc, "2.0");
  assert.equal(run.answers[2].result.isError, false);
  assert.deepEqual(wa.sandbox.snapshot().contacts.map((c) => c.name), ["Zoe Hall"]);
});

test("the mcp command with no sandbox: the tool says how to start one, and --start starts one", async () => {
  const none = await stdio([], { WACS_URL: "http://127.0.0.1:1", WACS_TOKEN: "" }, [{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "status", arguments: {} } }]);
  assert.equal(none.answers[1].result.isError, true);
  assert.match(none.answers[1].result.content[0].text, /No sandbox answers at http:\/\/127.0.0.1:1. Start one: npx wa-cloud-simulator/);

  // A free port: open one, read its number, close it.
  const probe = await startSandbox();
  const port = new URL(probe.graphBase).port;
  await probe.stop();
  const started = await stdio(["--start", "--port", port, "--no-autosave", "--webhook-url", "http://127.0.0.1:1/webhook"], { WACS_URL: "", WACS_TOKEN: "", WACS_DATA: "" }, [
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_contact", arguments: { name: "Zoe Hall" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "status", arguments: {} } },
  ]);
  assert.equal(started.code, 0);
  assert.equal(started.answers[1].result.isError, false);
  assert.deepEqual(started.answers[2].result.structuredContent.contacts.map((c: Json) => c.name), ["Zoe Hall"]);
  assert.equal(started.answers[2].result.structuredContent.webhookUrl, "http://127.0.0.1:1/webhook");
  // The start text of the sandbox goes to the error stream, not to the output.
  assert.match(started.err, /wa-cloud-simulator is at http:\/\/localhost:/);
  assert.equal(started.out.split("\n").filter(Boolean).length, 2);
});

test("send_media of the MCP server sends only a test file of its folder", async () => {
  const { client } = await withBot();
  const mcp = createMcp({ client, version: "1.0.0" });
  const dir = mkdtempSync(join(tmpdir(), "wacs-media-"));
  const outside = mkdtempSync(join(tmpdir(), "wacs-secret-"));
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "cake.png"), "png-bytes");
  writeFileSync(join(dir, "notes.key"), "private");
  writeFileSync(join(outside, "id.txt"), "private");
  symlinkSync(join(outside, "id.txt"), join(dir, "link.txt"));
  const before = process.env.WACS_MEDIA_ROOT;
  process.env.WACS_MEDIA_ROOT = dir;
  try {
    const send = async (path: string): Promise<Json> => ((await mcp.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_media", arguments: { contact: "alice", path, caption: "cake", wait_ms: 1500 } } })) as Json).result;
    await client.add({ name: "Alice" });
    const ok = await send(join(dir, "sub", "cake.png"));
    assert.equal(ok.isError, false);
    assert.equal(ok.structuredContent.replies[0].text, "Got a picture: cake");
    assert.match((await send(join(outside, "id.txt"))).content[0].text, /is not in the folder/);
    // A link in the folder to a file outside of it.
    assert.match((await send(join(dir, "link.txt"))).content[0].text, /is not in the folder/);
    assert.match((await send(join(dir, "sub", "..", "..", "x.png"))).content[0].text, /is not there/);
    assert.match((await send(join(dir, "notes.key"))).content[0].text, /only these kinds of file/);
    assert.match((await send(dir)).content[0].text, /is not a normal file/);
    assert.match((await send("/dev/zero")).content[0].text, /is not a normal file/);
    // The command line of a person has no such limit of the folder, but a folder is still not a file.
    assert.equal((await client.sendMedia("alice", { path: join(outside, "id.txt") }, { waitMs: 0 })).contact.name, "Alice");
    await assert.rejects(client.sendMedia("alice", { path: dir }), /is not a normal file/);
    // A name of the prototype is not an argument.
    const proto = (await mcp.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "status", arguments: JSON.parse('{"__proto__": 1, "constructor": 2}') } })) as Json;
    assert.match(proto.result.content[0].text, /is not an argument of status/);
  } finally {
    if (before === undefined) delete process.env.WACS_MEDIA_ROOT; else process.env.WACS_MEDIA_ROOT = before;
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("the command line removes control characters of an app, and checks its options", async () => {
  assert.equal(plain("ok\u001b]0;title\u0007 \u001b[31mred\nline\ttab"), "ok\uFFFD]0;title\uFFFD \uFFFD[31mred\nline\ttab");
  const { wa } = await withBot();
  await assert.rejects(run(["contacts", "--url", wa.graphBase, "--wait", "abc"], {}), /--wait needs a number of milliseconds/);

  const bin = (args: string[], env: Record<string, string> = {}) => new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, WACS_TOKEN: "", WACS_URL: "", ...env } });
    let err = "", out = "";
    child.stdout.on("data", (d) => { out += d; if (/wa-cloud-simulator is at/.test(out)) child.kill(); });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, out, err }));
  });
  // A token with no value must not start a sandbox with no token.
  assert.deepEqual(await bin(["--token"]), { code: 2, out: "", err: "The option --token needs a value.\n" });
  assert.equal((await bin(["--token", "--no-autosave"])).code, 2);
  assert.deepEqual(await bin(["sned", "alice", "hi"]), { code: 2, out: "", err: '"sned" is not a command. See --help.\n' });
  // A wrong option must not start a sandbox with the default value.
  assert.deepEqual(await bin(["--webhok-url", "http://localhost:9999/x"]), { code: 2, out: "", err: "--webhok-url is not an option. Did you mean --webhook-url? See --help.\n" });
  assert.deepEqual(await bin(["demo", "--prot=9000"]), { code: 2, out: "", err: "--prot is not an option. Did you mean --port? See --help.\n" });
  assert.equal((await bin(["-p", "9000"])).err, "-p is not an option. See --help.\n");
  assert.equal((await bin(["--url", "http://localhost:1"])).code, 2);
  assert.equal((await bin(["--strict=no"])).err, "The option --strict takes no value.\n");
  assert.equal((await bin(["send", "alice", "hi", "--wiat", "100"])).err, "--wiat is not an option. Did you mean --wait? See --help.\n");
  assert.equal((await bin(["--names", "fr"])).err, 'Unknown name set "fr". Use one of: en, es.\n');
  for (const wrong of ["abc", "0", "70000", "80.5"]) assert.deepEqual(await bin(["--port", wrong]), { code: 2, out: "", err: `The port is a number from 1 to 65535. "${wrong}" is not one.\n` });

  const probe = await startSandbox();
  open.push(probe);
  const port = new URL(probe.graphBase).port;
  // The port is in use: one line, for each way to start.
  for (const first of [[], ["demo"]]) {
    const busy = await bin([...first, "--port", port, "--no-autosave"]);
    assert.equal(busy.code, 1);
    assert.match(busy.err, new RegExp(`^Port ${port} is in use\\. If a sandbox runs there, open http://localhost:${port}\\. .*\\n$`));
  }
  await open.pop()!.stop();
  const joined = await bin([`--port=${port}`, "--token=s3 cret", "--no-autosave"]);
  assert.match(joined.out, new RegExp(`wa-cloud-simulator is at http://localhost:${port}/#token=s3%20cret\\n`));
  assert.match(joined.out, /Token: {12}on/);
});
