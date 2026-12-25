// List messages: the send request, the pick of a row, the webhook and the limits.

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { startSandbox } from "../src/testing.js";
import type { StartOptions } from "../src/testing.js";
import { run } from "../src/cli.js";
import { SandboxError, connect } from "../src/client.js";
import { lint } from "../src/lint.js";
import { GRAPH_VERSION } from "../src/meta.js";
import type { Json } from "../src/types.js";

const open: Array<{ stop: () => Promise<unknown> }> = [];
afterEach(async () => { for (const wa of open.splice(0)) await wa.stop(); });

const row = (id: string, title: string, description?: string) => ({ id, title, ...(description ? { description } : {}) });
const SECTIONS = [
  { title: "Today", rows: [row("t-18", "18:00", "Two tables left"), row("t-20", "20:00")] },
  { title: "Tomorrow", rows: [row("m-19", "19:00", "Terrace")] },
];
const list = (sections: Json = SECTIONS, more: Json = {}): Json => ({ type: "interactive", interactive: { type: "list", body: { text: "Pick a time" }, action: { button: "Times", sections }, ...more } });
/** `count` rows with different ids. */
const rows = (count: number) => Array.from({ length: count }, (_, i) => row(`r${i}`, `Row ${i}`));

/** A sandbox with a bot that answers "hi" with a list, and a pick with a text. */
async function withBot(options: StartOptions = {}, path?: string, headers: Record<string, string> = { authorization: "Bearer t" }) {
  const hooks: Array<{ raw: string; headers: Headers; json: Json }> = [];
  const say = (to: string, body: Json) => fetch(`${wa.graphBase}${path ?? `/${GRAPH_VERSION}/${wa.phoneNumberId}/messages`}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ messaging_product: "whatsapp", to, ...body }) });
  const wa = await startSandbox({
    appSecret: "secret",
    ...options,
    handler: async (request) => {
      const raw = await request.text();
      const json = JSON.parse(raw) as Json;
      hooks.push({ raw, headers: request.headers, json });
      for (const m of json.entry?.[0].changes[0].value.messages ?? []) {
        if (m.type === "text" && m.text.body === "hi") await say(m.from, list());
        else if (m.interactive?.type === "list_reply") await say(m.from, { type: "text", text: { body: `Booked: ${m.interactive.list_reply.id}` } });
      }
      return new Response("ok");
    },
  });
  open.push(wa);
  const picks = () => hooks.filter((h) => h.raw.includes("list_reply"));
  return { wa, say, picks };
}

test("a list: the send, the pick from the test library, and the signed webhook with its context", async () => {
  const { wa, picks } = await withBot();
  const alice = wa.contact("Alice");
  await alice.send("hi");
  const sent = await alice.expectReply("Pick a time");
  assert.equal(sent.type, "interactive");
  assert.deepEqual(sent.list, { button: "Times" });
  assert.deepEqual(sent.buttons, [
    { id: "t-18", title: "18:00", list: true, description: "Two tables left", section: "Today" },
    { id: "t-20", title: "20:00", list: true, section: "Today" },
    { id: "m-19", title: "19:00", list: true, description: "Terrace", section: "Tomorrow" },
  ]);
  assert.equal(sent.warnings, undefined);
  assert.equal(wa.sandbox.snapshot().totals.interactive, 1);

  await alice.tap("18:00");
  await alice.expectReply("Booked: t-18");
  const hook = picks()[0];
  assert.equal(hook.headers.get("x-hub-signature-256"), `sha256=${createHmac("sha256", "secret").update(hook.raw).digest("hex")}`);
  const message = hook.json.entry[0].changes[0].value.messages[0];
  assert.equal(message.type, "interactive");
  assert.deepEqual(message.interactive, { type: "list_reply", list_reply: { id: "t-18", title: "18:00", description: "Two tables left" } });
  assert.deepEqual(message.context, { from: wa.sandbox.config.displayNumber, id: sent.id });

  // A row with no description.
  await alice.tap("20:00");
  assert.deepEqual(picks()[1].json.entry[0].changes[0].value.messages[0].interactive.list_reply, { id: "t-20", title: "20:00" });
  // The sandbox sends the row as the business wrote it, and refuses a row that the list does not have.
  await wa.sandbox.contactSends(alice.waId, { type: "button", id: "m-19", title: "wrong", contextId: sent.id });
  assert.deepEqual(picks()[2].json.entry[0].changes[0].value.messages[0].interactive.list_reply, { id: "m-19", title: "19:00", description: "Terrace" });
  await assert.rejects(wa.sandbox.contactSends(alice.waId, { type: "button", id: "x", title: "x", contextId: sent.id }), /The list has no row with the id "x"/);
  await assert.rejects(alice.tap("21:00"), /has the button "21:00"/);
});

test("a list: the pick from the client and the command line", async () => {
  const { wa } = await withBot();
  const client = connect({ url: wa.graphBase });
  await client.add({ name: "Alice", number: "14155550101" });
  const cli = (...argv: string[]) => run([...argv, "--url", wa.graphBase, "--wait", "1500"], {});
  const hi = await cli("send", "alice", "hi");
  assert.equal(hi.text, "business: Pick a time [18:00] [20:00] [19:00]");
  assert.deepEqual((hi.json as Json).replies[0].list, { button: "Times", rows: [{ title: "18:00", description: "Two tables left", section: "Today" }, { title: "20:00", section: "Today" }, { title: "19:00", description: "Terrace", section: "Tomorrow" }] });
  const pick = await cli("tap", "alice", "19:00");
  assert.deepEqual([pick.code, pick.text], [0, "business: Booked: m-19"]);
  assert.equal((await client.expect("alice", "terrace", { waitMs: 200 })).found?.text, "Pick a time");
  await assert.rejects(client.tap("alice", "21:00"), (e) => e instanceof SandboxError && /\[18:00\] \[20:00\] \[19:00\]/.test(e.message));
});

test("a list: a contact on autopilot picks a row, and a replay picks it again and sees a changed description", async () => {
  const { wa, picks } = await withBot();
  const alice = wa.contact("Alice");
  wa.sandbox.setAuto(alice.waId, { buttons: "first", limit: 1 });
  wa.sandbox.startRecording();
  await alice.send("hi");
  await alice.expectReply("Booked: t-18");
  const session = wa.sandbox.stopRecording()!;
  wa.sandbox.setAuto(alice.waId, null);
  assert.equal((await wa.replay(session, { settleMs: 50 })).ok, true);
  assert.equal(picks().length, 2);
  session.steps.find((s) => s.expect?.list)!.expect!.list!.rows[0].description = "Three tables left";
  const report = await wa.replay(session, { settleMs: 50 });
  assert.deepEqual(report.differences.map((d) => d.kind), ["different"]);
});

test("a list with a missing part, or with too many sections or rows, gets error 100", async () => {
  const { wa, say } = await withBot();
  const alice = wa.contact("Alice");
  await alice.send("hello");
  const bad: Array<[RegExp, Json]> = [
    [/interactive\.body\.text is required/, list(SECTIONS, { body: {} })],
    [/action\.button/, list(SECTIONS, { action: { sections: SECTIONS } })],
    [/1 to 10 sections/, list([])],
    [/1 to 10 sections/, list(rows(11).map((r) => ({ title: r.title, rows: [r] })))],
    [/one row or more/, list([{ title: "Empty", rows: [] }])],
    [/needs id and title/, list([{ title: "A", rows: [{ id: "a" }] }])],
    [/needs id and title/, list([{ title: "A", rows: [{ title: "a" }] }])],
    [/description of a row is a text/, list([{ title: "A", rows: [{ id: "a", title: "a", description: 5 }] }])],
    [/10 rows at most/, list([{ title: "A", rows: rows(6) }, { title: "B", rows: rows(5).map((r) => ({ ...r, id: `b${r.id}` })) }])],
  ];
  for (const [text, body] of bad) {
    const res = await say(alice.waId, body);
    const { error } = (await res.json()) as Json;
    assert.deepEqual([res.status, error?.code], [400, 100], String(text));
    assert.match(error.error_data.details, text);
  }
  assert.equal(alice.last, undefined);
  assert.equal((await say(alice.waId, list([{ title: "A", rows: rows(10) }]))).status, 200);
});

test("a list over a documented limit gets a warning, and error 100 with strict", async () => {
  const x = (n: number) => "x".repeat(n);
  const one = (r: Json, title = "A") => list([{ title, rows: [r] }]);
  const cases: Array<[string, Json, Json]> = [
    // The field of the warning, a request over the limit, and a request at the limit.
    ["interactive.body.text", list(SECTIONS, { body: { text: x(4097) } }), list(SECTIONS, { body: { text: x(4096) } })],
    ["interactive.footer.text", list(SECTIONS, { footer: { text: x(61) } }), list(SECTIONS, { footer: { text: x(60) } })],
    ["interactive.header.text", list(SECTIONS, { header: { type: "text", text: x(61) } }), list(SECTIONS, { header: { type: "text", text: x(60) } })],
    ["interactive.header", list(SECTIONS, { header: { type: "image", image: { id: "1" } } }), list(SECTIONS, { header: { type: "text", text: "Times" } })],
    ["interactive.action.button", list(SECTIONS, { action: { button: x(21), sections: SECTIONS } }), list(SECTIONS, { action: { button: x(20), sections: SECTIONS } })],
    ["interactive.action.sections", one(row("a", "a"), x(25)), one(row("a", "a"), x(24))],
    ["interactive.action.sections", one(row(x(201), "a")), one(row(x(200), "a"))],
    ["interactive.action.sections", one(row("a", x(25))), one(row("a", x(24)))],
    ["interactive.action.sections", one(row("a", "a", x(73))), one(row("a", "a", x(72)))],
    ["interactive.action.sections", list([{ title: "A", rows: [row("a", "a")] }, { title: "B", rows: [row("a", "b")] }]), list([{ title: "A", rows: [row("a", "a")] }, { title: "B", rows: [row("b", "a")] }])],
    ["interactive.action.sections", list([{ title: "A", rows: [row("a", "a")] }, { rows: [row("b", "b")] }]), list(SECTIONS)],
  ];
  for (const strict of [false, true]) {
    const { wa, say } = await withBot({ strict });
    const alice = wa.contact("Alice");
    await alice.send("hello");
    for (const [i, [field, over, at]] of cases.entries()) {
      const res = await say(alice.waId, over);
      assert.equal(res.status, strict ? 400 : 200, `case ${i}`);
      if (strict) {
        const { error } = (await res.json()) as Json;
        assert.equal(error.code, 100);
        assert.ok(error.error_data.details.startsWith(`${field}: `), error.error_data.details);
      } else assert.deepEqual(alice.last?.warnings?.map((w) => w.field), [field], `case ${i}`);
      assert.equal((await say(alice.waId, at)).status, 200, `case ${i} at the limit`);
      assert.equal(alice.last?.warnings, undefined, `case ${i} at the limit`);
    }
    // The documents do not agree on the title of an only section: a warning, also with strict.
    assert.equal((await say(alice.waId, list([{ rows: rows(2) }]))).status, 200);
    assert.deepEqual(alice.last?.warnings?.map((w) => w.field), ["interactive.action.sections"]);
  }
  // A button message keeps its own limit of the body.
  assert.equal(lint({ messaging_product: "whatsapp", to: "14155550101", type: "interactive", interactive: { type: "button", body: { text: x(1025) } } })[0].field, "interactive.body.text");
});

test("360dialog and Kapso share the list of the Meta format", async () => {
  const providers: Array<[string, string | undefined, Record<string, string>]> = [
    ["360dialog", "/messages", { "d360-api-key": "key" }],
    ["kapso-meta", `/meta/whatsapp/${GRAPH_VERSION}/100000000000001/messages`, { "x-api-key": "key" }],
    ["kapso", `/meta/whatsapp/${GRAPH_VERSION}/100000000000001/messages`, { "x-api-key": "key" }],
  ];
  for (const [provider, path, headers] of providers) {
    const { wa, say, picks } = await withBot({ provider, strict: true }, path, headers);
    const alice = wa.contact("Alice");
    await alice.send("hello");
    assert.equal((await say(alice.waId, list())).status, 200, provider);
    assert.equal((await say(alice.waId, list([{ title: "x".repeat(25), rows: rows(1) }]))).status, 400, provider);
    const sent = alice.last!;
    await alice.tap("18:00");
    const hook = picks().find((h) => h.raw.includes('"type":"list_reply"'))!.json;
    const message = provider === "kapso" ? hook.message : hook.entry[0].changes[0].value.messages[0];
    assert.deepEqual(message.interactive, { type: "list_reply", list_reply: { id: "t-18", title: "18:00", description: "Two tables left" } }, provider);
    assert.equal(message.context.id, sent.id, provider);
    if (provider === "kapso") assert.equal(message.kapso.content, "18:00");
  }
});
