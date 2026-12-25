import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { startSandbox } from "../src/testing.js";
import type { StartOptions } from "../src/testing.js";
import type { Json } from "../src/types.js";
import { lint } from "../src/lint.js";
import { GRAPH_VERSION } from "../src/meta.js";

const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

// A failed test must not leave a server open: the test run would not end.
const open: Array<{ stop: () => Promise<unknown> }> = [];
afterEach(async () => { for (const wa of open.splice(0)) await wa.stop(); });

/**
 * A sandbox with a small bot in the same process. The bot answers "hi" with two buttons, a tap with a
 * text that has a time and a code, and each other text with the same text.
 */
async function withBot(options: { sandbox?: StartOptions; failFirst?: number; version?: string; quiet?: boolean } = {}, variant: { question?: string } = {}) {
  const hooks: Json[] = [];
  let failures = options.failFirst ?? 0;
  const say = (wa: { graphBase: string; phoneNumberId: string }, to: string, body: Json) => fetch(`${wa.graphBase}/${options.version ?? GRAPH_VERSION}/${wa.phoneNumberId}/messages`, { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", to, ...body }) });
  const wa = await startSandbox({
    appSecret: "secret",
    retryDelays: [5, 5],
    ...options.sandbox,
    handler: async (request) => {
      const json = (await request.json()) as Json;
      hooks.push(json);
      if (failures > 0) { failures -= 1; return new Response("busy", { status: 503 }); }
      const value = json.entry[0].changes[0].value;
      for (const m of value.messages ?? []) {
        if (options.quiet) continue;
        if (m.type === "text" && m.text.body === "hi") await say(wa, m.from, { type: "interactive", interactive: { type: "button", body: { text: variant.question ?? "Are you coming?" }, action: { buttons: [{ type: "reply", reply: { id: "yes", title: "Going" } }, { type: "reply", reply: { id: "no", title: "Not going" } }] } } });
        else if (m.type === "interactive") await say(wa, m.from, { type: "text", text: { body: `Noted: ${m.interactive.button_reply.title} at ${new Date().toTimeString().slice(0, 5)}, code ${Math.floor(100000 + Math.random() * 900000)}` } });
        else if (m.type === "text") await say(wa, m.from, { type: "text", text: { body: m.text.body } });
      }
      return new Response("ok");
    },
  });
  open.push(wa);
  const values = (): Json[] => hooks.map((h) => h.entry[0].changes[0].value);
  return { wa, hooks, values, say: (to: string, body: Json) => say(wa, to, body) };
}

test("the test library: send, wait for the answer, tap a button", async () => {
  const { wa } = await withBot();
  const alice = wa.contact("Alice");
  await alice.send("hi");
  const question = await alice.expectReply("Are you coming?");
  assert.deepEqual(question.buttons?.map((b) => b.title), ["Going", "Not going"]);
  await alice.tap("Going");
  const answer = await alice.expectReply(/^Noted: Going/);
  assert.equal(answer.type, "text");
  await alice.expectNoReply(60);
  await assert.rejects(alice.expectReply("never", { timeoutMs: 60 }), /no message of the business with never[\s\S]*business: Are you coming\? \[Going\] \[Not going\]/);
  await assert.rejects(alice.tap("Maybe"), /no message of the business has the button "Maybe"/);
  await wa.stop();
});

test("faults: a second copy, new tries after a failure, statuses in the wrong order", async () => {
  const dup = await withBot({ quiet: true });
  dup.wa.faults({ duplicate: 1 });
  const alice = dup.wa.contact("Alice");
  await alice.send("uno");
  await settle(320);
  const copies = dup.values().filter((v) => v.messages);
  assert.equal(copies.length, 2);
  assert.equal(copies[0].messages[0].id, copies[1].messages[0].id);
  assert.deepEqual(dup.wa.deliveries.map((d) => d.fault), [null, "duplicate"]);
  await dup.wa.stop();

  const retry = await withBot({ quiet: true, failFirst: 2 });
  retry.wa.faults({ retry: true });
  await retry.wa.contact("Ben").send("two");
  await settle(80);
  assert.deepEqual(retry.wa.deliveries.map((d) => [d.status, d.fault]), [[503, null], [503, "retry 1"], [200, "retry 2"]]);
  await retry.wa.stop();

  const shuffle = await withBot({ quiet: true });
  shuffle.wa.faults({ shuffleStatuses: true });
  const chloe = shuffle.wa.contact("Chloe");
  await chloe.send("tres");
  await shuffle.say(chloe.waId, { type: "text", text: { body: "ok" } });
  await settle();
  assert.deepEqual(shuffle.values().filter((v) => v.statuses).map((v) => v.statuses[0].status), ["delivered", "sent"]);
  await shuffle.wa.stop();
});

test("faults: the Graph API answers with a rate limit or a server error", async () => {
  const { wa, say } = await withBot({ quiet: true });
  const alice = wa.contact("Alice");
  await alice.send("hi");
  wa.faults({ graph: "rateLimit" });
  const limited = await say(alice.waId, { type: "text", text: { body: "x" } });
  assert.equal(((await limited.json()) as Json).error.code, 130429);
  wa.faults({ graph: "server" });
  assert.equal((await say(alice.waId, { type: "text", text: { body: "x" } })).status, 500);
  wa.faults({ graph: "none" });
  assert.equal((await say(alice.waId, { type: "text", text: { body: "x" } })).status, 200);
  assert.equal(alice.messages.filter((m) => m.dir === "out").length, 1);
  await wa.stop();
});

test("one clock: the window closes and the media address gets too old", async () => {
  const { wa, say, values } = await withBot({ quiet: true });
  const alice = wa.contact("Alice");
  await alice.sendMedia(Buffer.from("fake"), "image/jpeg");
  const id = values()[0].messages[0].image.id;
  const info = (await (await fetch(`${wa.graphBase}/${GRAPH_VERSION}/${id}`, { headers: { authorization: "Bearer t" } })).json()) as Json;
  const download = async () => (await fetch(info.url, { headers: { authorization: "Bearer t" } })).status;
  assert.equal(await download(), 200);
  wa.advance(25);
  assert.equal(await download(), 404);
  await say(alice.waId, { type: "text", text: { body: "tarde" } });
  await settle();
  assert.equal(alice.last?.status, "failed");
  assert.equal(values().at(-1).statuses[0].errors[0].code, 131047);
  assert.ok(alice.last!.at - alice.messages[0].at >= 25 * 3600_000);
  await wa.stop();
});

test("a contact on autopilot taps a button, a silent one does not, and the limit stops a loop", async () => {
  const { wa } = await withBot();
  const [alice, ben, chloe] = [wa.contact("Alice"), wa.contact("Ben"), wa.contact("Chloe")];
  wa.sandbox.setAuto(alice.waId, { buttons: "first", minSeconds: 0, maxSeconds: 0.01 });
  wa.sandbox.setAuto(ben.waId, { buttons: "first", silent: true });
  // The bot repeats each text, and Chloe answers each text: a loop. The limit stops it.
  wa.sandbox.setAuto(chloe.waId, { text: "otra vez", limit: 3 });
  await Promise.all([alice.send("hi"), ben.send("hi"), chloe.send("start")]);
  await alice.expectReply(/^Noted: Going/);
  await settle(120);
  assert.equal(alice.messages.filter((m) => m.dir === "out").every((m) => m.status === "read"), true);
  assert.equal(ben.messages.length, 2);
  assert.equal(chloe.messages.filter((m) => m.dir === "in" && m.text === "otra vez").length, 3);
  await wa.stop();
});

test("record a session, replay it, and see the message that changed", async () => {
  const first = await withBot();
  first.wa.sandbox.startRecording();
  const alice = first.wa.contact({ name: "Alice", waId: "14155550101" });
  await alice.send("hi");
  await alice.expectReply();
  await alice.tap("Going");
  await alice.expectReply(/Noted/);
  await alice.react("👍");
  const session = JSON.parse(JSON.stringify(first.wa.sandbox.stopRecording()));
  await first.wa.stop();
  assert.equal(session.format, "wa-cloud-simulator/session");
  assert.deepEqual(session.steps.map((s: Json) => (s.do ? `do ${s.do.type}` : `expect ${s.expect.type}`)), ["do text", "expect interactive", "do button", "expect text", "do reaction"]);

  // The same bot: the time and the code in its answer are different, and the masks hide them.
  const same = await withBot();
  const good = await same.wa.replay(session, { settleMs: 60 });
  assert.equal(good.ok, true, good.text);
  assert.equal(good.compared, 2);
  await same.wa.stop();

  const changed = await withBot({}, { question: "Will you be there?" });
  const bad = await changed.wa.replay(session, { settleMs: 60, timeoutMs: 500 });
  assert.equal(bad.ok, false);
  assert.equal(bad.differences.length, 1);
  assert.equal(bad.differences[0].kind, "different");
  assert.equal((bad.differences[0].expected as Json).text, "Are you coming?");
  assert.equal((bad.differences[0].got as Json).text, "Will you be there?");
  assert.match(bad.text, /DIFFERENT: 2 messages/);
  await changed.wa.stop();

  const silent = await withBot({ quiet: true });
  const none = await silent.wa.replay(session, { settleMs: 20, timeoutMs: 80 });
  assert.deepEqual(none.differences.map((d) => d.kind), ["missing", "action failed", "missing", "action failed"]);
  await silent.wa.stop();
});

test("the lint warns, and the message still passes", async () => {
  const { wa, say } = await withBot({ quiet: true, version: "v19.0" });
  const alice = wa.contact("Alice");
  await alice.send("hi");
  const res = await say(`+${alice.waId.slice(0, 2)} ${alice.waId.slice(2)}`, { type: "text", color: "red", text: { body: "sin enlace", preview_url: true } });
  assert.equal(res.status, 200);
  assert.deepEqual(alice.last?.warnings?.map((w) => w.field), ["color", "to", "text.preview_url"]);
  assert.equal(alice.last?.version, "v19.0");
  assert.equal(wa.sandbox.snapshot().totals.warnings, 3);
  assert.deepEqual(wa.sandbox.snapshot().versions, ["v19.0"]);
  const twins = lint({ messaging_product: "whatsapp", to: "1", type: "interactive", interactive: { type: "button", body: { text: "x".repeat(1025) }, footer: { text: "y".repeat(61) }, action: { buttons: [{ type: "reply", reply: { id: "a", title: "Sí" } }, { type: "reply", reply: { id: "a", title: "Sí" } }] } } });
  assert.deepEqual(twins.map((w) => w.field), ["interactive.body.text", "interactive.footer.text", "interactive.action.buttons", "interactive.action.buttons"]);
  assert.deepEqual(lint({ messaging_product: "whatsapp", recipient_type: "individual", to: "14155550101", type: "text", text: { body: "ok" } }), []);
  await wa.stop();
});

test("strict: a request that breaks a documented limit gets error 100, and a warning of a different kind passes", async () => {
  const buttons = (...titles: string[]) => ({ buttons: titles.map((title, i) => ({ type: "reply", reply: { id: `b${i}`, title } })) });
  const question = (text: string, action: Json) => ({ type: "interactive", interactive: { type: "button", body: { text }, action } });
  const broken: Array<[string, Json]> = [
    ["interactive.body.text", question("x".repeat(1025), buttons("Yes"))],
    ["interactive.action.buttons", question("Sure?", buttons("Yes", "Yes"))],
    ["image.caption", { type: "image", image: { link: "https://a.test/b.jpg", caption: "x".repeat(1025) } }],
    ["biz_opaque_callback_data", { type: "text", text: { body: "x" }, biz_opaque_callback_data: "x".repeat(513) }],
  ];
  for (const strict of [true, false]) {
    const { wa, say } = await withBot({ quiet: true, sandbox: { strict } });
    const alice = wa.contact("Alice");
    await alice.send("hi");
    for (const [field, body] of broken) {
      const res = await say(alice.waId, body);
      assert.equal(res.status, strict ? 400 : 200, field);
      if (!strict) { assert.equal(alice.last?.warnings?.[0].field, field); continue; }
      const { error } = (await res.json()) as Json;
      assert.equal(error.code, 100);
      assert.ok(error.error_data.details.startsWith(`${field}: `), error.error_data.details);
    }
    assert.equal(alice.messages.filter((m) => m.dir === "out").length, strict ? 0 : broken.length);
    // At the limit, and with a warning that is only an advice.
    assert.equal((await say(alice.waId, question("x".repeat(1024), buttons("Yes", "No")))).status, 200);
    assert.equal((await say(alice.waId, { type: "text", color: "red", text: { body: "x" } })).status, 200);
    assert.equal(alice.last?.warnings?.[0].field, "color");
  }
  await assert.rejects(startSandbox({ provider: "twilio", strict: true }), /strict is for the Meta format only/);
});

test("the cost meter: a price for each category and each start of a number", async () => {
  const { wa, say, values } = await withBot({ quiet: true });
  wa.sandbox.setPrices({ currency: "USD", freeServicePerMonth: 0, rows: [{ prefix: "", service: 0.01, utility: 0.02, marketing: 0.1 }, { prefix: "44", label: "United Kingdom", service: 0.03, utility: 0.05, marketing: 0.09 }], templates: { promo: "marketing" } });
  const alice = wa.contact({ name: "Alice", waId: "447700900101" });
  const bob = wa.contact({ name: "Bob", waId: "15550002222" });
  await Promise.all([alice.send("hi"), bob.send("hello")]);
  await say(alice.waId, { type: "text", text: { body: "first" } });
  await say(alice.waId, { type: "template", template: { name: "promo", language: { code: "es" } } });
  await say(alice.waId, { type: "template", template: { name: "notice", language: { code: "es" } } });
  await say(bob.waId, { type: "text", text: { body: "one" } });
  await settle();
  const snap = wa.sandbox.snapshot();
  assert.deepEqual(snap.contacts.map((c) => Number(c.cost.toFixed(2))), [0.17, 0.01]);
  assert.equal(Number(snap.totals.cost.toFixed(2)), 0.18);
  assert.deepEqual(snap.categories.marketing, { count: 1, cost: 0.09 });
  assert.deepEqual(snap.templates, ["notice", "promo"]);
  assert.equal(snap.contacts[0].messages.find((m) => m.template?.name === "promo")?.category, "marketing");
  // With the free number of Meta, the service messages have no charge and say so in the status webhook.
  wa.sandbox.setPrices({ freeServicePerMonth: 1000 });
  assert.equal(Number(wa.sandbox.snapshot().totals.cost.toFixed(2)), 0.14);
  assert.equal(wa.sandbox.snapshot().totals.free, 2);
  await say(bob.waId, { type: "text", text: { body: "two" } });
  await settle();
  const pricing = values().filter((v) => v.statuses).at(-1).statuses[0].pricing;
  assert.deepEqual(pricing, { billable: false, pricing_model: "PMP", type: "free_customer_service", category: "service", subtype: "free_tier" });
  await wa.stop();
});

test("contact actions: a reaction, a quoted reply, a location, a voice note, an unknown kind, a block", async () => {
  const { wa, say, values } = await withBot({ quiet: true });
  const alice = wa.contact("Alice");
  await alice.send("hi");
  await say(alice.waId, { type: "text", text: { body: "Bienvenida" } });
  const welcome = await alice.expectReply("Bienvenida");
  const last = () => values().filter((v) => v.messages).at(-1).messages[0];

  await alice.react("❤️");
  assert.deepEqual([last().type, last().reaction], ["reaction", { message_id: welcome.id, emoji: "❤️" }]);
  assert.equal(alice.last?.reactionIn, "❤️");
  await alice.react("");
  assert.deepEqual(last().reaction, { message_id: welcome.id });
  assert.equal(alice.messages.length, 2);

  await alice.send("gracias", { replyTo: welcome.id });
  assert.equal(last().context.id, welcome.id);
  await alice.sendLocation(-41.32, -72.98, { name: "Plaza" });
  assert.deepEqual(last().location, { latitude: -41.32, longitude: -72.98, name: "Plaza" });
  await alice.sendMedia(Buffer.from("fake"), "audio/ogg", { voice: true });
  assert.equal(last().audio.voice, true);
  await wa.sandbox.contactSends(alice.waId, { type: "unsupported" });
  assert.deepEqual([last().type, last().errors[0].code], ["unsupported", 131051]);

  // The business reacts and quotes.
  const thanks = alice.messages.find((m) => m.text === "gracias");
  assert.equal((await say(alice.waId, { type: "reaction", reaction: { message_id: thanks!.id, emoji: "👍" } })).status, 200);
  assert.equal(thanks!.reactionOut, "👍");
  await say(alice.waId, { type: "text", context: { message_id: thanks!.id }, text: { body: "De nada" } });
  assert.equal(alice.last?.quote?.id, thanks!.id);

  alice.block();
  assert.equal((await say(alice.waId, { type: "text", text: { body: "Are you still there?" } })).status, 200);
  await settle();
  assert.equal(alice.last?.status, "failed");
  assert.equal(values().at(-1).statuses[0].errors[0].code, 131026);
  await assert.rejects(alice.send("x"), /blocked the business/);
  await wa.stop();
});
