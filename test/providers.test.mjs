// The providers that are not Meta: the paths, the keys, the signatures and the webhook bodies.
// The facts come from the documents and the libraries that docs/COVERAGE.md names.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { startSandbox } from "../src/testing.mjs";

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** A sandbox of one provider, and the webhooks that it sent: { url, headers, raw, body }. */
async function start(t, options) {
  const hooks = [];
  const wa = await startSandbox({
    appSecret: "s3cret",
    ...options,
    handler: async (request) => {
      const raw = await request.text();
      let body = raw;
      try {
        body = JSON.parse(raw);
      } catch {
        // Not JSON: a form.
      }
      hooks.push({ url: request.url, headers: Object.fromEntries(request.headers), raw, body });
      return options.answer?.(hooks.at(-1)) ?? new Response("", { status: 200 });
    },
  });
  t.after(() => wa.stop());
  const call = async (method, path, { headers = {}, json, body } = {}) => {
    const res = await fetch(`${wa.base}${path}`, { method, redirect: "manual", headers: { ...(json ? { "content-type": "application/json" } : {}), ...headers }, body: json ? JSON.stringify(json) : body });
    const text = await res.text();
    let parsed = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON.
    }
    return { status: res.status, headers: res.headers, body: parsed, res };
  };
  /** Waits until the sandbox sent `count` webhooks. */
  const until = async (count) => {
    for (let i = 0; i < 200 && hooks.length < count; i++) await sleep(10);
    assert.ok(hooks.length >= count, `expected ${count} webhooks, got ${hooks.length}`);
  };
  return { wa, hooks, call, until };
}
const hex = (raw, secret = "s3cret") => createHmac("sha256", secret).update(raw).digest("hex");

test("an unknown provider is an error that lists the providers", async () => {
  await assert.rejects(startSandbox({ provider: "nope" }), /Unknown provider "nope". Use one of: meta, /);
});

test("360dialog: paths with no version, the key header, the Meta bodies and its own signature", async (t) => {
  const { wa, hooks, call, until } = await start(t, { provider: "360dialog" });
  const alice = wa.contact({ name: "Alice", waId: "14155550101" });
  const key = { "d360-api-key": "key" };

  await alice.send("hi");
  assert.equal(hooks[0].body.object, "whatsapp_business_account");
  assert.equal(hooks[0].body.entry[0].changes[0].value.messages[0].text.body, "hi");
  assert.equal(hooks[0].headers["x-360dialog-signature"], hex(hooks[0].raw));
  assert.equal(hooks[0].headers["x-hub-signature-256"], undefined);

  // The path has no version and no phone number id. A Bearer token is not the key.
  const text = { messaging_product: "whatsapp", to: "14155550101", type: "text", text: { body: "Hello" } };
  assert.deepEqual((await call("POST", "/messages", { json: text, headers: { authorization: "Bearer x" } })).body, { error: "Invalid API key" });
  const sent = await call("POST", "/messages", { json: text, headers: key });
  assert.equal(sent.status, 200);
  assert.deepEqual(sent.body.contacts, [{ input: "14155550101", wa_id: "14155550101" }]);
  assert.match(sent.body.messages[0].id, /^wamid\./);
  assert.equal(alice.last.text, "Hello");
  assert.equal((await call("POST", `/v25.0/${wa.phoneNumberId}/messages`, { json: text, headers: key })).status, 404);
  await until(3);
  assert.deepEqual(hooks.slice(1, 3).map((h) => h.body.entry[0].changes[0].value.statuses[0].status), ["sent", "delivered"]);

  // An error of Meta passes through as the Meta object.
  const bad = await call("POST", "/messages", { json: { ...text, text: {} }, headers: key });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 100);

  // Mark as read with the typing indicator.
  const inId = alice.messages[0].id;
  assert.deepEqual((await call("POST", "/messages", { json: { messaging_product: "whatsapp", status: "read", message_id: inId, typing_indicator: { type: "text" } }, headers: key })).body, { success: true });

  // The phone number id comes from the health status.
  const health = await call("GET", "/health_status?fields=display_phone_number", { headers: key });
  assert.equal(health.body.id, wa.phoneNumberId);
  assert.equal(health.body.display_phone_number, "15550001000");
  assert.equal(health.body.health_status.entities[0].entity_type, "PHONE_NUMBER");
  assert.equal((await call("GET", "/health_status")).status, 401);
});

test("360dialog: the app sets its webhook and its headers, and downloads media through the host of 360dialog", async (t) => {
  const { wa, hooks, call } = await start(t, { provider: "360dialog", appSecret: "" });
  const key = { "d360-api-key": "key" };
  const set = await call("POST", "/v1/configs/webhook", { json: { url: "http://app.test/new", headers: { Authorization: "Basic abc" } }, headers: key });
  assert.equal(set.status, 200);
  assert.deepEqual(set.body, { url: "http://app.test/new", headers: { authorization: "Basic abc" } });
  assert.deepEqual((await call("GET", "/v1/configs/webhook", { headers: key })).body, set.body);

  const alice = wa.contact({ name: "Alice" });
  const file = wa.sandbox.addMedia(Buffer.from("png-bytes"), "image/png");
  await wa.sandbox.contactSends(alice.waId, { type: "image", mediaId: file.id, caption: "cake" });
  assert.equal(hooks[0].url, "http://app.test/new");
  assert.equal(hooks[0].headers.authorization, "Basic abc");
  // No secret: no signature header.
  assert.equal(hooks[0].headers["x-360dialog-signature"], undefined);
  const part = hooks[0].body.entry[0].changes[0].value.messages[0].image;
  assert.equal(part.id, file.id);

  // With no key, a path of digits is a chat link of the page.
  assert.equal((await call("GET", `/${file.id}`)).status, 302);
  const info = await call("GET", `/${file.id}`, { headers: key });
  assert.equal(info.body.mime_type, "image/png");
  const address = new URL(info.body.url);
  assert.equal(address.origin, "https://lookaside.fbsbx.com");
  assert.equal(address.pathname, "/whatsapp_business/attachments/");
  // The rule of the documents: replace the origin, keep the path and the query, send the key.
  const local = `${address.pathname}${address.search}`;
  assert.equal((await call("GET", local)).status, 401);
  const bytes = await call("GET", local, { headers: key });
  assert.equal(bytes.status, 200);
  assert.equal(bytes.headers.get("content-type"), "image/png");
  assert.equal(bytes.body, "png-bytes");
  wa.advance(1);
  assert.equal((await call("GET", local, { headers: key })).status, 404);
});

test("Kapso: the proxy paths, the key, and a refusal at once outside of the window", async (t) => {
  const { wa, hooks, call, until } = await start(t, { provider: "kapso" });
  const alice = wa.contact({ name: "Alice", waId: "14155550101" });
  const key = { "x-api-key": "key" };
  const text = { messaging_product: "whatsapp", to: "14155550101", type: "text", text: { body: "On my way" } };
  const path = `/meta/whatsapp/v24.0/${wa.phoneNumberId}/messages`;

  assert.deepEqual(await call("POST", path, { json: text }).then((r) => [r.status, r.body]), [401, { error: "Authorization header missing" }]);

  // Outside of the window Kapso refuses the request. Meta accepts it and sends a failed status later.
  const closed = await call("POST", path, { json: text, headers: key });
  assert.equal(closed.status, 422);
  assert.deepEqual({ ...closed.body.error, fbtrace_id: "" }, { message: "Cannot send non-template messages outside the 24-hour window.", type: "MessageError", code: 131047, error_subcode: 131047, fbtrace_id: "" });
  assert.equal(alice.last.status, "failed");
  await sleep(50);
  assert.equal(hooks.length, 0);

  await alice.send("Hello");
  // Each Graph version passes, in the path of today and in the older one. A Bearer token also passes.
  assert.equal((await call("POST", `/meta/whatsapp/v23.0/${wa.phoneNumberId}/messages`, { json: text, headers: key })).status, 200);
  assert.equal((await call("POST", `/api/meta/v24.0/${wa.phoneNumberId}/messages`, { json: text, headers: { authorization: "Bearer key" } })).status, 200);
  // The path of Meta is not a path of Kapso.
  assert.equal((await call("POST", `/v24.0/${wa.phoneNumberId}/messages`, { json: text, headers: key })).status, 404);
  await until(5);
});

test("Kapso: the webhooks in the Kapso format", async (t) => {
  const { wa, hooks, call, until } = await start(t, { provider: "kapso" });
  const alice = wa.contact({ name: "John Doe", waId: "16315551181" });

  await alice.send("Hello");
  const got = hooks[0];
  assert.equal(got.headers["x-webhook-event"], "whatsapp.message.received");
  assert.equal(got.headers["x-webhook-payload-version"], "v2");
  assert.equal(got.headers["x-webhook-signature"], hex(got.raw));
  assert.match(got.headers["x-webhook-signature"], /^[a-f0-9]{64}$/);
  assert.match(got.headers["x-idempotency-key"], /^[0-9a-f-]{36}$/);
  assert.equal(got.headers["x-hub-signature-256"], undefined);
  // The event name is in the header only.
  assert.deepEqual(Object.keys(got.body), ["message", "conversation", "is_new_conversation", "phone_number_id"]);
  assert.equal(got.body.is_new_conversation, true);
  assert.equal(got.body.phone_number_id, wa.phoneNumberId);
  const { kapso, ...message } = got.body.message;
  assert.deepEqual(message, { from: "16315551181", id: alice.messages[0].id, timestamp: message.timestamp, type: "text", text: { body: "Hello" } });
  assert.match(message.timestamp, /^\d{10}$/);
  assert.deepEqual(kapso, { direction: "inbound", status: "received", processing_status: "pending", origin: "cloud_api", has_media: false, content: "Hello" });
  const talk = got.body.conversation;
  assert.equal(talk.contact_name, "John Doe");
  assert.equal(talk.phone_number, "16315551181");
  assert.equal(talk.status, "active");
  assert.match(talk.last_active_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00$/);
  assert.equal(talk.kapso.messages_count, 1);
  assert.equal(talk.kapso.last_message_text, "Hello");
  assert.match(talk.kapso.last_inbound_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);
  assert.equal(talk.kapso.last_outbound_at, null);

  const sent = await call("POST", `/meta/whatsapp/v24.0/${wa.phoneNumberId}/messages`, { json: { messaging_product: "whatsapp", to: "16315551181", type: "text", text: { body: "On my way" } }, headers: { "x-api-key": "key" } });
  const id = sent.body.messages[0].id;
  await until(3);
  assert.deepEqual(hooks.slice(1, 3).map((h) => h.headers["x-webhook-event"]), ["whatsapp.message.sent", "whatsapp.message.delivered"]);
  const delivered = hooks[2].body;
  assert.equal(delivered.is_new_conversation, false);
  assert.deepEqual({ ...delivered.message, kapso: null, timestamp: "" }, { id, timestamp: "", type: "text", to: "16315551181", text: { body: "On my way" }, kapso: null });
  assert.equal(delivered.message.kapso.direction, "outbound");
  assert.equal(delivered.message.kapso.status, "delivered");
  // The history of the raw statuses of Meta, in the order of time.
  assert.deepEqual(delivered.message.kapso.statuses.map((s) => [s.id, s.status, s.recipient_id]), [[id, "sent", "16315551181"], [id, "delivered", "16315551181"]]);
  assert.equal(hooks[1].body.conversation.kapso.last_message_text, "On my way");

  // A button tap is an interactive message, and a second message is not a new conversation.
  await wa.sandbox.contactSends(alice.waId, { type: "button", id: "btn_1", title: "Confirm" });
  const tap = hooks.at(-1).body;
  assert.deepEqual(tap.message.interactive, { type: "button_reply", button_reply: { id: "btn_1", title: "Confirm" } });
  assert.equal(tap.is_new_conversation, false);

  // The read event after the contact opens the chat.
  await wa.sandbox.contactReads(alice.waId);
  assert.equal(hooks.at(-1).headers["x-webhook-event"], "whatsapp.message.read");
  assert.equal(hooks.at(-1).body.message.kapso.statuses.at(-1).status, "read");

  // Kapso has no event for a deleted message.
  await assert.rejects(wa.sandbox.contactDeletes(alice.waId, alice.messages[0].id), /Kapso has no webhook event/);
});

test("Kapso: media, and a webhook that the app sets in the Meta format", async (t) => {
  const { wa, hooks, call } = await start(t, { provider: "kapso" });
  const key = { "x-api-key": "key" };
  const alice = wa.contact({ name: "Alice" });
  const file = wa.sandbox.addMedia(Buffer.from("png-bytes"), "image/png");
  await wa.sandbox.contactSends(alice.waId, { type: "image", mediaId: file.id, caption: "Photo description" });
  const { kapso, image } = hooks[0].body.message;
  assert.equal(image.id, file.id);
  assert.equal(image.caption, "Photo description");
  assert.equal(kapso.has_media, true);
  assert.deepEqual(kapso.media_data, { url: kapso.media_url, filename: `${file.id}.png`, content_type: "image/png", byte_size: 9 });
  assert.deepEqual(kapso.message_type_data, { caption: "Photo description" });
  assert.equal(await (await fetch(kapso.media_url)).text(), "png-bytes");

  // The download address needs no header: the token is the key.
  const info = await call("GET", `/meta/whatsapp/v24.0/${file.id}?phone_number_id=${wa.phoneNumberId}`, { headers: key });
  assert.equal(info.body.file_size, "9");
  assert.match(info.body.url, /^https:\/\/lookaside\.fbsbx\.com\//);
  assert.match(info.body.download_url_expires_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  const down = new URL(info.body.download_url);
  assert.equal(down.pathname, "/meta/whatsapp/media_download");
  const bytes = await call("GET", `${down.pathname}${down.search}`);
  assert.equal(bytes.body, "png-bytes");
  assert.equal(bytes.headers.get("content-disposition"), "attachment");

  // The app sets a webhook of the kind "meta": the Meta payload with the signature of Kapso.
  const hooksPath = `/platform/v1/whatsapp/phone_numbers/${wa.phoneNumberId}/webhooks`;
  assert.equal((await call("POST", hooksPath, { json: { whatsapp_webhook: { url: "http://app.test/meta" } }, headers: key })).status, 422);
  const made = await call("POST", hooksPath, { json: { whatsapp_webhook: { kind: "meta", url: "http://app.test/meta", secret_key: "other" } }, headers: key });
  assert.equal(made.status, 201);
  assert.equal(made.body.data.kind, "meta");
  assert.equal((await call("GET", hooksPath, { headers: key })).body.data[0].url, "http://app.test/meta");
  await alice.send("hi");
  const got = hooks.at(-1);
  assert.equal(got.url, "http://app.test/meta");
  assert.equal(got.body.object, "whatsapp_business_account");
  assert.equal(got.headers["x-webhook-signature"], hex(got.raw, "other"));
  assert.equal(got.headers["x-webhook-event"], undefined);
  assert.equal(got.headers["x-hub-signature-256"], undefined);
  assert.ok(got.headers["x-idempotency-key"]);
});

test("Kapso: a copy of a webhook has the same idempotency key", async (t) => {
  const { wa, hooks, until } = await start(t, { provider: "kapso-meta", random: () => 0 });
  wa.faults({ duplicate: 1 });
  await wa.contact({ name: "Alice" }).send("hi");
  await until(2);
  assert.equal(hooks[0].body.object, "whatsapp_business_account");
  assert.equal(hooks[0].headers["x-idempotency-key"], hooks[1].headers["x-idempotency-key"]);
});
