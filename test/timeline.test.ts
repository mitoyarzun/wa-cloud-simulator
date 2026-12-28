// The timeline: the requests in order, the chats at a moment, the replay of one chat, and the saved file.

import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { startSandbox } from "../src/testing.js";
import type { StartOptions } from "../src/testing.js";
import { TIMELINE_LIMIT, chatsAt, readable, safeUrl } from "../src/timeline.js";
import type { Json } from "../src/types.js";

const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
const open: Array<{ stop: () => Promise<unknown> }> = [];
afterEach(async () => { for (const wa of open.splice(0)) await wa.stop(); });

/** A bot that greets each contact by name one time, and then repeats its texts. It has a memory, as real bots do. */
async function withBot(options: StartOptions = {}) {
  const raws: Array<{ raw: string; signature: string | null }> = [];
  const known = new Set<string>();
  const wa = await startSandbox({
    appSecret: "secret",
    webhookUrl: "http://app.test/webhook?key=url-secret",
    ...options,
    handler: async (request) => {
      const raw = await request.text();
      raws.push({ raw, signature: request.headers.get("x-hub-signature-256") });
      const value = (JSON.parse(raw) as Json).entry[0].changes[0].value;
      for (const m of value.messages ?? []) {
        if (m.type !== "text") continue;
        const body = known.has(m.from) ? `You said ${m.text.body}` : `Welcome, ${value.contacts[0].profile.name}`;
        known.add(m.from);
        await say(m.from, { type: "text", text: { body } });
      }
      return new Response("thanks");
    },
  });
  open.push(wa);
  const say = (to: string, body: Json) => fetch(`${wa.graphBase}/v27.0/${wa.phoneNumberId}/messages?access_token=query-secret`, { method: "POST", headers: { authorization: "Bearer header-secret", "content-type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", to, ...body }) });
  const get = async (path: string) => (await fetch(`${wa.base}${path}`)).json() as Promise<Json>;
  const post = async (path: string, body: Json) => { const res = await fetch(`${wa.base}${path}`, { method: "POST", body: JSON.stringify(body) }); return { status: res.status, body: (await res.json()) as Json }; };
  return { wa, raws, say, get, post };
}

test("the timeline has the webhooks and the API calls in order, with bodies and no secret", async () => {
  const { wa, get } = await withBot();
  const alice = wa.contact("Alice");
  await alice.send("hello");
  await settle();
  const view = await get("/api/timeline");
  assert.deepEqual(view.entries.map((e: Json) => [e.n, e.dir, e.kind, e.label, e.status]), [
    [1, "webhook", "message", "hello", 200],
    [2, "api", "request", "Welcome, Alice", 200],
    [3, "webhook", "status", "status: sent", 200],
    [4, "webhook", "status", "status: delivered", 200],
  ]);
  assert.ok(view.entries.every((e: Json) => e.contact === alice.waId));
  const [hook, call] = view.entries;
  assert.equal(hook.request.entry[0].changes[0].value.messages[0].text.body, "hello");
  assert.equal(hook.response, "thanks");
  assert.match(hook.headers["x-hub-signature-256"], /^sha256=/);
  assert.equal(call.request.text.body, "Welcome, Alice");
  assert.match(call.response.messages[0].id, /^wamid\./);
  for (const text of [JSON.stringify(view), JSON.stringify(wa.sandbox.session())]) assert.doesNotMatch(text, /url-secret|query-secret|header-secret/);
  // Only what changed comes after a revision.
  assert.deepEqual((await get(`/api/timeline?since=${view.rev}`)).entries, []);
});

test("an API call that fails, one that only reads, and a media download are in the timeline", async () => {
  const { wa, say } = await withBot();
  const alice = wa.contact("Alice");
  const picture = await alice.sendMedia(Buffer.from([1, 2, 3]), "image/png");
  const call = (path: string, body?: Json) => fetch(path.startsWith("http") ? path : `${wa.base}/v27.0/${path}`, { method: body ? "POST" : "GET", headers: { authorization: "Bearer t", ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
  await say(alice.waId, { type: "text", text: {} });
  await call(`${wa.phoneNumberId}/messages`, { messaging_product: "whatsapp", status: "read", message_id: picture.id });
  const { url } = (await (await call(picture.media!.id!)).json()) as Json;
  await (await call(url)).arrayBuffer();
  await fetch(`${wa.base}/v27.0/${wa.phoneNumberId}/messages`, { method: "POST" });
  await wa.sandbox.snapshot();
  await fetch(`${wa.base}/api/state`);
  const calls = wa.sandbox.timeline().entries.filter((e) => e.dir === "api");
  assert.deepEqual(calls.map((e) => [e.status, e.contact]), [[400, alice.waId], [200, alice.waId], [200, alice.waId], [200, alice.waId], [401, null]]);
  assert.equal(calls[1].label, "read");
  assert.equal(calls[3].response, "<3 bytes of image/png>");
});

test("the chats at each step are the chats of that moment", async () => {
  const { wa } = await withBot();
  const alice = wa.contact("Alice"), ben = wa.contact("Ben");
  await alice.send("one");
  await settle();
  await ben.send("two");
  await alice.read();
  await settle();
  const { base, entries } = wa.sandbox.session().trace!;
  const texts = (n: number) => Object.fromEntries(Object.entries(chatsAt({ base, entries }, n)).map(([id, c]) => [id, c.messages.map((m) => `${m.text} ${m.status}`)]));
  assert.deepEqual(texts(0), {});
  assert.deepEqual(texts(1), { [alice.waId]: ["one sent"] });
  assert.deepEqual(texts(2), { [alice.waId]: ["one sent", "Welcome, Alice delivered"] });
  assert.deepEqual(texts(entries.length), { [alice.waId]: ["one sent", "Welcome, Alice read"], [ben.waId]: ["two sent", "Welcome, Ben delivered"] });

  const mine = wa.sandbox.session(ben.waId);
  assert.ok(mine.trace!.entries.every((e) => e.contact === ben.waId && e.changes.every((c) => c.contact === ben.waId)));
  assert.deepEqual(mine.contacts!.map((c) => c.name), ["Ben"]);
  assert.doesNotMatch(JSON.stringify(mine), /Alice/);
});

test("the timeline keeps its limit, and the chats stay complete", async () => {
  const wa = await startSandbox({ fetch: async () => new Response("") });
  open.push(wa);
  const alice = wa.contact("Alice");
  for (let i = 1; i <= TIMELINE_LIMIT + 5; i++) await alice.send(`text ${i}`);
  const { base, entries } = wa.sandbox.timeline();
  assert.equal(entries.length, TIMELINE_LIMIT);
  assert.equal(entries[0].n, 6);
  assert.equal(chatsAt({ base: base!, entries }, 6)[alice.waId].messages.length, 6);
  await assert.rejects(wa.sandbox.resend(1), /no webhook 1/);
});

test("a replay of one chat uses a new contact, and the record does not grow with it", async () => {
  const { wa, post } = await withBot();
  const alice = wa.contact({ name: "Alice", waId: "56912345678" }), ben = wa.contact("Ben");
  await alice.send("one");
  await alice.expectReply("Welcome, Alice");
  await ben.send("hi from Ben");
  await ben.expectReply("Welcome, Ben");
  wa.advance(1);
  await alice.send("two");
  await alice.expectReply("You said two");

  const { status, body: report } = await post("/api/timeline/replay", { contact: alice.waId, options: { settleMs: 50 } });
  assert.equal(status, 200);
  assert.equal(report.ok, true, JSON.stringify(report.differences));
  assert.equal(report.compared, 2);
  assert.equal(report.contacts.length, 1);
  const copy = wa.sandbox.contact(report.contacts[0].waId)!;
  assert.equal(copy.name, "Alice");
  assert.equal(copy.replayOf, alice.waId);
  assert.match(copy.waId, /^569\d{8}$/);
  assert.notEqual(copy.waId, alice.waId);
  assert.equal(copy.messages.length, 4);
  assert.equal(alice.messages.length, 4);

  const all = await post("/api/timeline/replay", { options: { settleMs: 50 } });
  assert.equal(all.body.ok, true, JSON.stringify(all.body.differences));
  assert.deepEqual(all.body.contacts.map((c: Json) => c.name), ["Alice", "Ben"]);
  assert.equal(wa.sandbox.session().contacts!.length, 2);
  // The replayed contact can be replayed too: four messages, and the hour between them.
  assert.equal(wa.sandbox.session(copy.waId).steps.length, 5);
});

test("a saved file replays, with one contact or all, and an older file with no requests too", async () => {
  const first = await withBot();
  for (const name of ["Alice", "Ben"]) {
    const c = first.wa.contact(name);
    await c.send("one");
    await c.expectReply();
  }
  const file = JSON.parse(JSON.stringify(first.wa.session()));
  const second = await withBot();
  const one = await second.wa.replay(file, { settleMs: 40, contacts: ["ben"] });
  assert.equal(one.ok, true, one.text);
  assert.deepEqual(one.contacts.map((c) => c.name), ["Ben"]);
  await assert.rejects(second.wa.replay(file, { contacts: ["Chloe"] }), /no contact "Chloe". It has: Alice, Ben/);
  delete file.trace;
  const both = await second.wa.replay(file, { settleMs: 40, newContacts: true });
  assert.equal(both.compared, 2);
  assert.equal(both.ok, true, both.text);
});

test("send again: the same bytes and the same signature", async () => {
  const { wa, raws, post } = await withBot();
  const alice = wa.contact("Alice");
  await alice.send("hello");
  await settle();
  const before = raws.length;
  const { status, body } = await post("/api/timeline/resend", { n: 1 });
  assert.equal(status, 200);
  assert.equal(body.fault, "sent again");
  assert.deepEqual(raws[before], raws[0]);
  assert.equal(raws[0].signature, `sha256=${createHmac("sha256", "secret").update(raws[0].raw).digest("hex")}`);
  // An API call is not a webhook.
  assert.equal((await post("/api/timeline/resend", { n: 2 })).status, 400);
});

test("a removed contact leaves the record, and a reset empties the timeline", async () => {
  const { wa, post, get } = await withBot();
  const alice = wa.contact("Alice"), ben = wa.contact("Ben");
  await alice.send("one");
  await ben.send("one");
  await settle();
  wa.sandbox.removeContact(alice.waId);
  assert.deepEqual(wa.sandbox.session().contacts!.map((c) => c.name), ["Ben"]);
  const trace = wa.sandbox.session().trace!;
  assert.deepEqual(Object.keys(chatsAt(trace, 1)), [alice.waId]);
  assert.deepEqual(Object.keys(chatsAt(trace, trace.entries.at(-1)!.n)), [ben.waId]);
  const { id } = await get("/api/timeline");
  await post("/api/reset", {});
  const after = await get("/api/timeline");
  assert.notEqual(after.id, id);
  assert.deepEqual([after.entries, after.base], [[], {}]);
  assert.equal((await post("/api/timeline/replay", {})).status, 400);
});

test("Twilio: the answer of the app is in the timeline, and a webhook sent again makes no second message", async () => {
  const wa = await startSandbox({ provider: "twilio", appSecret: "s", handler: async () => new Response("<Response><Message>Hi there</Message></Response>", { headers: { "content-type": "text/xml" } }) });
  open.push(wa);
  const alice = wa.contact("Alice");
  await alice.send("hello");
  await alice.expectReply("Hi there");
  await settle();
  const { base, entries } = wa.sandbox.timeline();
  assert.equal(entries[0].request.Body, "hello");
  assert.match(entries[0].response, /Hi there/);
  assert.equal(chatsAt({ base: base!, entries }, 1)[alice.waId].messages.length, 2);
  await wa.sandbox.resend(1);
  await alice.expectNoReply(50);
});

test("the real time of a request does not move with the clock of the sandbox", async () => {
  const { wa } = await withBot();
  const alice = wa.contact("Alice");
  await alice.send("one");
  wa.advance(25);
  await alice.send("two");
  await settle();
  const [first, last] = [wa.timeline[0], wa.timeline.at(-1)!];
  assert.ok(last.at - first.at >= 25 * 3600_000);
  assert.ok(last.realAt - first.realAt < 5000);
});

test("an app that keeps its answer open does not hold the webhook", async () => {
  const wa = await startSandbox({ fetch: async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("part")); } })) });
  open.push(wa);
  const started = Date.now();
  await wa.contact("Alice").send("hello");
  assert.ok(Date.now() - started < 500);
  await settle(1100);
  assert.equal(wa.timeline[0].response, "part");
});

test("the timeline hides secrets in bodies and addresses", () => {
  assert.deepEqual(readable(JSON.stringify({ url: "x", headers: { "X-My-Key": "k", "content-type": "a" }, secret_key: "s", text: { body: "password" } }), "application/json"), { url: "x", headers: { "content-type": "a" }, secret_key: "<hidden>", text: { body: "password" } });
  assert.equal(safeUrl("https://me:pw@app.test/hook?a=1", true), "https://app.test/hook?a=%3Chidden%3E");
  assert.equal(safeUrl("/v27.0/1?fields=id&access_token=t"), "/v27.0/1?fields=id&access_token=%3Chidden%3E");
});
