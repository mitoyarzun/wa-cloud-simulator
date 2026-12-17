// The providers that are not Meta: the paths, the keys, the signatures and the webhook bodies.
// The facts come from the documents and the libraries that docs/COVERAGE.md names.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import type { TestContext } from "node:test";

import { parseTwiml, twilioSignature } from "../src/providers/twilio.js";
import { startSandbox } from "../src/testing.js";
import type { StartOptions } from "../src/testing.js";
import type { Json } from "../src/types.js";

const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** A sandbox of one provider, and the webhooks that it sent: { url, headers, raw, body }. */
/** A webhook that the fake app got. */
interface Hook { url: string; headers: Record<string, string>; raw: string; body: Json }

async function start(t: TestContext, options: StartOptions & { answer?: (hook: Hook) => Response | undefined }) {
  const hooks: Hook[] = [];
  const wa = await startSandbox({
    appSecret: "s3cret",
    ...options,
    handler: async (request) => {
      const raw = await request.text();
      let body: Json = raw;
      try {
        body = JSON.parse(raw);
      } catch {
        // Not JSON: a form.
      }
      hooks.push({ url: request.url, headers: Object.fromEntries(request.headers), raw, body });
      return options.answer?.(hooks.at(-1)!) ?? new Response("", { status: 200 });
    },
  });
  t.after(() => wa.stop());
  const call = async (method: string, path: string, { headers = {}, json, body }: { headers?: Record<string, string>; json?: Json; body?: string } = {}) => {
    const res = await fetch(`${wa.base}${path}`, { method, redirect: "manual", headers: { ...(json ? { "content-type": "application/json" } : {}), ...headers }, body: json ? JSON.stringify(json) : body });
    const text = await res.text();
    let parsed: Json = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON.
    }
    return { status: res.status, headers: res.headers, body: parsed, res };
  };
  /** Waits until the sandbox sent `count` webhooks. */
  const until = async (count: number) => {
    for (let i = 0; i < 200 && hooks.length < count; i++) await sleep(10);
    assert.ok(hooks.length >= count, `expected ${count} webhooks, got ${hooks.length}`);
  };
  return { wa, hooks, call, until };
}
const hex = (raw: string, secret: string = "s3cret") => createHmac("sha256", secret).update(raw).digest("hex");

test("each provider has a name and the address of its API documents for the page", async (t) => {
  for (const [provider, label, docs] of [["meta", "Meta Cloud API", /^https:\/\/developers\.facebook\.com\//], ["twilio", "Twilio", /^https:\/\/www\.twilio\.com\/docs\//], ["360dialog", "360dialog", /^https:\/\/docs\.360dialog\.com\//], ["kapso", "Kapso", /^https:\/\/docs\.kapso\.ai\//], ["kapso-meta", "Kapso (Meta webhooks)", /^https:\/\/docs\.kapso\.ai\//]] as const) {
    const { wa } = await start(t, { provider });
    const { config } = wa.sandbox.snapshot();
    assert.equal(config.providerLabel, label);
    assert.match(config.providerDocs, docs);
  }
});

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
  assert.equal(alice.last!.text, "Hello");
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
  assert.equal(alice.last!.status, "failed");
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
  assert.deepEqual(delivered.message.kapso.statuses.map((s: Json) => [s.id, s.status, s.recipient_id]), [[id, "sent", "16315551181"], [id, "delivered", "16315551181"]]);
  assert.equal(hooks[1].body.conversation.kapso.last_message_text, "On my way");

  // A button tap is an interactive message, and a second message is not a new conversation.
  await wa.sandbox.contactSends(alice.waId, { type: "button", id: "btn_1", title: "Confirm" });
  const tap = hooks.at(-1)!.body;
  assert.deepEqual(tap.message.interactive, { type: "button_reply", button_reply: { id: "btn_1", title: "Confirm" } });
  assert.equal(tap.is_new_conversation, false);

  // The read event after the contact opens the chat.
  await wa.sandbox.contactReads(alice.waId);
  assert.equal(hooks.at(-1)!.headers["x-webhook-event"], "whatsapp.message.read");
  assert.equal(hooks.at(-1)!.body.message.kapso.statuses.at(-1).status, "read");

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
  const got = hooks.at(-1)!;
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

// ---- Twilio ----

const AC = "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
/** The call function of `start`. */
type Call = Awaited<ReturnType<typeof start>>["call"];
const BASIC = { authorization: `Basic ${Buffer.from(`${AC}:s3cret`).toString("base64")}` };
const formOf = (raw: string) => Object.fromEntries(new URLSearchParams(raw));
/** A form request to the REST API. A list value repeats its key, as twilio-node does. */
const post = (call: Call, path: string, params: Record<string, unknown>, headers: Record<string, string> = BASIC) => {
  const body = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) for (const v of [value].flat()) body.append(name, v as string);
  return call("POST", path, { headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: body.toString() });
};
const MESSAGES = `/2010-04-01/Accounts/${AC}/Messages.json`;

test("Twilio: the signature agrees with the test values of the documents and of twilio-node", () => {
  // The test value of the Twilio page "Validating requests".
  assert.equal(twilioSignature("12345", "https://example.com/myapp.php?foo=1&bar=2", { Digits: "1234", To: "+18005551212", From: "+14158675310", Caller: "+14158675310", CallSid: "CA1234567890ABCDE" }), "L/OH5YylLD5NRKLltdqwSvS0BnU=");
  // The port is a part of the address that is signed.
  assert.equal(twilioSignature("12345", "http://localhost:3000/webhook", { Body: "Hola", From: "whatsapp:+15551234567" }), "qixw1rcfB2+I0Ry1RNWVnxT7PjY=");
  assert.equal(twilioSignature("12345", "http://localhost/webhook", { Body: "Hola", From: "whatsapp:+15551234567" }), "yAHaLQkp5ZonVSwqqA780pLX5DE=");
  // A parameter with an empty value adds its name.
  assert.notEqual(twilioSignature("t", "http://a/", { Body: "" }), twilioSignature("t", "http://a/", {}));
});

test("Twilio: a text of a contact is a signed form with the parameters of a real webhook", async (t) => {
  const { wa, hooks } = await start(t, { provider: "twilio" });
  const alice = wa.contact({ name: "Ana Perez", waId: "15551234567" });
  await alice.send("Hola");
  const got = hooks[0];
  assert.equal(got.headers["content-type"], "application/x-www-form-urlencoded; charset=UTF-8");
  const p = formOf(got.raw);
  const id = alice.messages[0].id;
  assert.match(id, /^SM[0-9a-f]{32}$/);
  // The parameter set and the order of a real WhatsApp text webhook of January 2026.
  assert.deepEqual(Object.keys(p), ["SmsMessageSid", "NumMedia", "ProfileName", "MessageType", "SmsSid", "WaId", "SmsStatus", "Body", "To", "NumSegments", "ReferralNumMedia", "MessageSid", "AccountSid", "ChannelMetadata", "From", "ApiVersion"]);
  assert.deepEqual(p, {
    SmsMessageSid: id, NumMedia: "0", ProfileName: "Ana Perez", MessageType: "text", SmsSid: id, WaId: "15551234567", SmsStatus: "received", Body: "Hola",
    To: "whatsapp:+15550001000", NumSegments: "1", ReferralNumMedia: "0", MessageSid: id, AccountSid: "AC00000000000000000000000000000001",
    ChannelMetadata: '{"type":"whatsapp","data":{"context":{"ProfileName":"Ana Perez","WaId":"15551234567"}}}', From: "whatsapp:+15551234567", ApiVersion: "2010-04-01",
  });
  assert.equal(got.headers["x-twilio-signature"], twilioSignature("s3cret", got.url, p));
  assert.ok(got.headers["i-twilio-idempotency-token"]);
});

test("Twilio: the REST API sends a message, and the status callbacks follow", async (t) => {
  const { wa, hooks, call, until } = await start(t, { provider: "twilio" });
  const alice = wa.contact({ name: "Alice", waId: "15557770006" });
  await alice.send("hi");

  const none = await post(call, MESSAGES, { To: "whatsapp:+15557770006", From: "whatsapp:+15550001000", Body: "x" }, {});
  assert.equal(none.status, 401);
  assert.deepEqual(none.body, { code: 20003, message: "Authentication Error - No credentials provided", more_info: "https://www.twilio.com/docs/errors/20003", status: 401 });
  assert.equal(none.headers.get("www-authenticate"), 'Basic realm="Twilio API"');
  assert.equal(none.headers.get("x-twilio-error-code"), "20003");

  const sent = await post(call, MESSAGES, { To: "whatsapp:+15557770006", From: "whatsapp:+15550001000", Body: "This is a WhatsApp message sent with Twilio.", StatusCallback: "http://app.test/status?x=1#rc=2" });
  assert.equal(sent.status, 201);
  const m = sent.body;
  assert.match(m.sid, /^SM[0-9a-f]{32}$/);
  assert.deepEqual(Object.keys(m).sort(), ["account_sid", "api_version", "body", "date_created", "date_sent", "date_updated", "direction", "error_code", "error_message", "from", "messaging_service_sid", "num_media", "num_segments", "price", "price_unit", "sid", "status", "subresource_uris", "to", "uri"]);
  assert.deepEqual({ ...m, date_created: "", date_sent: "", date_updated: "" }, {
    account_sid: AC, api_version: "2010-04-01", body: "This is a WhatsApp message sent with Twilio.", date_created: "", date_sent: "", date_updated: "", direction: "outbound-api",
    error_code: null, error_message: null, from: "whatsapp:+15550001000", num_media: "0", num_segments: "1", price: null, price_unit: null, messaging_service_sid: null,
    sid: m.sid, status: "queued", subresource_uris: { media: `/2010-04-01/Accounts/${AC}/Messages/${m.sid}/Media.json` }, to: "whatsapp:+15557770006", uri: `/2010-04-01/Accounts/${AC}/Messages/${m.sid}.json`,
  });
  assert.match(m.date_created, /^[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d \+0000$/);
  assert.equal(alice.last!.text, "This is a WhatsApp message sent with Twilio.");

  // No callback for the first status. Then sent and delivered, to the address of the message, with no fragment.
  await until(3);
  const [a, b] = hooks.slice(1, 3);
  assert.equal(a.url, "http://app.test/status?x=1");
  const p = formOf(a.raw);
  assert.deepEqual(p, {
    ChannelPrefix: "whatsapp", ApiVersion: "2010-04-01", MessageStatus: "sent", SmsSid: m.sid, SmsStatus: "sent", ChannelInstallSid: "XE00000000000000000000000000000001",
    To: "whatsapp:+15557770006", From: "whatsapp:+15550001000", MessageSid: m.sid, AccountSid: AC, StructuredMessage: "false", ChannelToAddress: "+1555777XXXX",
  });
  assert.equal(a.headers["x-twilio-signature"], twilioSignature("s3cret", "http://app.test/status?x=1", p));
  assert.equal(formOf(b.raw).MessageStatus, "delivered");
  assert.equal(formOf(b.raw).StructuredMessage, undefined);

  // The app reads the message again. The Account SID of the request is in the next webhook.
  const again = await call("GET", `/2010-04-01/Accounts/${AC}/Messages/${m.sid}.json`, { headers: BASIC });
  assert.equal(again.body.status, "delivered");
  assert.equal((await call("GET", `/2010-04-01/Accounts/${AC}/Messages/SM${"0".repeat(32)}.json`, { headers: BASIC })).body.code, 20404);
  const list = await call("GET", `${MESSAGES}?PageSize=1`, { headers: BASIC });
  assert.equal(list.body.messages.length, 1);
  assert.equal(list.body.messages[0].sid, m.sid);
  await alice.send("again");
  assert.equal(formOf(hooks.at(-1)!.raw).AccountSid, AC);

  // A message with a Messaging Service and no sender: the first status is "accepted", and `from` is null.
  const viaService = await post(call, MESSAGES, { To: "whatsapp:+15557770006", MessagingServiceSid: `MG${"a".repeat(32)}`, Body: "x" });
  assert.deepEqual([viaService.body.status, viaService.body.from, viaService.body.messaging_service_sid], ["accepted", null, `MG${"a".repeat(32)}`]);

  // With no StatusCallback and no default address, Twilio sends no status callback.
  const count = hooks.length;
  await sleep(60);
  assert.equal(hooks.length, count);
});

test("Twilio: the errors of a send request", async (t) => {
  const { wa, call } = await start(t, { provider: "twilio" });
  const from = "whatsapp:+15550001000", to = "whatsapp:+15557770006";
  const code = async (params: Record<string, unknown>) => { const r = await post(call, MESSAGES, params); return [r.status, r.body.code]; };
  assert.deepEqual(await code({ From: from, Body: "x" }), [400, 21604]);
  assert.deepEqual(await code({ To: to, Body: "x" }), [400, 21603]);
  assert.deepEqual(await code({ To: to, From: from }), [400, 21602]);
  assert.deepEqual(await code({ To: "+15557770006", From: from, Body: "x" }), [400, 21910]);
  assert.deepEqual(await code({ To: "whatsapp:+12", From: from, Body: "x" }), [400, 21211]);
  assert.deepEqual(await code({ To: to, From: from, Body: "x".repeat(1601) }), [400, 21617]);
  assert.deepEqual(await code({ To: to, From: from, ContentSid: `HX${"a".repeat(32)}`, ContentVariables: "{not json" }), [400, 21656]);
  const lost = await call("GET", "/2010-04-01/Nope.json", { headers: BASIC });
  assert.deepEqual([lost.status, lost.body.code, lost.body.message], [404, 20404, "The requested resource /2010-04-01/Nope.json was not found"]);
  wa.faults({ graph: "rateLimit", graphRate: 1 });
  assert.deepEqual(await code({ To: to, From: from, Body: "x" }), [429, 20429]);
  wa.faults({ graph: "server" });
  assert.deepEqual(await code({ To: to, From: from, Body: "x" }), [500, 20500]);
});

test("Twilio: outside of the window the request passes, and the failure arrives in a status callback", async (t) => {
  const { wa, hooks, call, until } = await start(t, { provider: "twilio", statusUrl: "http://app.test/status" });
  const alice = wa.contact({ name: "Alice", waId: "15557770006" });
  const sent = await post(call, MESSAGES, { To: "whatsapp:+15557770006", From: "whatsapp:+15550001000", Body: "Hello" });
  assert.deepEqual([sent.status, sent.body.status, sent.body.error_code], [201, "queued", null]);
  await until(1);
  assert.equal(hooks[0].url, "http://app.test/status");
  const p = formOf(hooks[0].raw);
  assert.deepEqual([p.MessageStatus, p.SmsStatus, p.ErrorCode, p.MessageSid], ["failed", "failed", "63016", sent.body.sid]);
  assert.match(alice.last!.error!, /^63016/);
  const read = await call("GET", `/2010-04-01/Accounts/${AC}/Messages/${sent.body.sid}.json`, { headers: BASIC });
  assert.deepEqual([read.body.status, read.body.error_code], ["failed", 63016]);

  // A Content template passes outside of the window. The sandbox does not know one that the app made at Twilio.
  const template = await post(call, MESSAGES, { To: "whatsapp:+15557770006", From: "whatsapp:+15550001000", ContentSid: `HX${"b".repeat(32)}`, ContentVariables: JSON.stringify({ 1: "Ana", 2: "12 Dec" }) });
  assert.equal(template.status, 201);
  assert.equal(template.body.body, "");
  assert.deepEqual(alice.last!.template, { name: `HX${"b".repeat(32)}`, language: "", params: [{ component: "1", value: "Ana" }, { component: "2", value: "12 Dec" }] });
  assert.equal(alice.last!.status, "delivered");
  await until(3);
  assert.equal(formOf(hooks[1].raw).StructuredMessage, "true");
});

test("Twilio: the app answers a webhook with TwiML, with plain text, or with nothing", async (t) => {
  let answer = () => new Response(null, { status: 204 });
  const { wa, hooks } = await start(t, { provider: "twilio", answer: () => answer() });
  const alice = wa.contact({ name: "Alice" });
  const xml = (body: string) => new Response(body, { headers: { "content-type": "text/xml" } });

  await alice.send("one");
  assert.equal(alice.messages.length, 1);
  assert.equal(wa.deliveries.at(-1)!.error, null);

  answer = () => xml('<?xml version="1.0" encoding="UTF-8"?><Response><Message>Hello &amp; welcome</Message></Response>');
  await alice.send("two");
  assert.equal(alice.last!.text, "Hello & welcome");

  // Two messages, one with a body element and a media file. The `action` attribute gets the status callbacks.
  answer = () => xml('<Response><Message action="http://app.test/reply-status"><Body>Here is the picture.</Body><Media>https://demo.twilio.com/owl.png</Media></Message><Message><![CDATA[a < b]]></Message></Response>');
  await alice.send("three");
  const [picture, text] = alice.messages.slice(-2);
  assert.deepEqual([picture.text, picture.media!.url, picture.type], ["Here is the picture.", "https://demo.twilio.com/owl.png", "image"]);
  assert.match(picture.id, /^MM/);
  assert.equal(text.text, "a < b");
  for (let i = 0; i < 100 && !hooks.some((h) => h.url === "http://app.test/reply-status"); i++) await sleep(10);
  assert.ok(hooks.some((h) => h.url === "http://app.test/reply-status"));

  // An empty TwiML answer sends nothing.
  let count = alice.messages.length;
  answer = () => xml("<Response></Response>");
  await alice.send("four");
  assert.equal(alice.messages.length, count + 1);

  // Twilio sends a plain text answer to the contact. An answer of "OK" is a common error.
  answer = () => new Response("OK", { headers: { "content-type": "text/plain" } });
  await alice.send("five");
  assert.equal(alice.last!.text, "OK");

  // A JSON answer is not TwiML: the page shows the problem, and no message goes out.
  count = alice.messages.length;
  answer = () => Response.json({ ok: true });
  await alice.send("six");
  assert.equal(alice.messages.length, count + 1);
  assert.match(wa.deliveries.at(-1)!.error!, /^12300/);

  // A status that is not 2xx is a failed webhook.
  answer = () => new Response("no", { status: 500 });
  await alice.send("seven");
  assert.equal(wa.deliveries.at(-1)!.status, 500);
  assert.ok(wa.deliveries.at(-1)!.error);

  assert.deepEqual(parseTwiml("<Response/>"), { messages: [] });
  assert.match(parseTwiml("hello").problem!, /no <Response>/);
  assert.match(parseTwiml("<Response><Redirect>http://x</Redirect></Response>").problem!, /Redirect/);
});

test("Twilio: media, a location, a quoted reply and the kinds with no webhook", async (t) => {
  const { wa, hooks, call } = await start(t, { provider: "twilio" });
  const alice = wa.contact({ name: "Alice", waId: "15551234567" });
  const file = wa.sandbox.addMedia(Buffer.from("jpeg-bytes"), "image/jpeg");
  await wa.sandbox.contactSends(alice.waId, { type: "image", mediaId: file.id, caption: "cake" });
  const p = formOf(hooks[0].raw);
  assert.match(p.MessageSid, /^MM[0-9a-f]{32}$/);
  assert.deepEqual([p.NumMedia, p.Body, p.MediaContentType0, p.SmsSid, p.SmsMessageSid], ["1", "cake", "image/jpeg", p.MessageSid, p.MessageSid]);
  const media = new URL(p.MediaUrl0);
  assert.match(media.pathname, new RegExp(`^/2010-04-01/Accounts/AC0{31}1/Messages/${p.MessageSid}/Media/ME[0-9a-f]{32}$`));
  // The media address needs Basic auth.
  assert.equal((await call("GET", media.pathname)).status, 401);
  const bytes = await call("GET", media.pathname, { headers: BASIC });
  assert.deepEqual([bytes.status, bytes.headers.get("content-type"), bytes.body], [200, "image/jpeg", "jpeg-bytes"]);
  const facts = await call("GET", `${media.pathname}.json`, { headers: BASIC });
  assert.deepEqual([facts.body.content_type, facts.body.parent_sid], ["image/jpeg", p.MessageSid]);
  const list = await call("GET", media.pathname.replace(/\/Media\/.*$/, "/Media.json"), { headers: BASIC });
  assert.equal(list.body.media_list.length, 1);

  await wa.sandbox.contactSends(alice.waId, { type: "location", latitude: 37.7879277, longitude: -122.3937508, name: "Twilio Inc", address: "375 Beale St" });
  const place = formOf(hooks.at(-1)!.raw);
  assert.deepEqual([place.Latitude, place.Longitude, place.Address, place.Label, place.Body, place.MessageType], ["37.7879277", "-122.3937508", "375 Beale St", "Twilio Inc", "", "location"]);

  // A location of the business.
  const out = await post(call, MESSAGES, { To: "whatsapp:+15551234567", From: "whatsapp:+15550001000", Body: "Here", PersistentAction: "geo:37.787890,-122.391664|375 Beale St" });
  assert.deepEqual(alice.last!.location, { latitude: 37.78789, longitude: -122.391664, name: "375 Beale St" });
  await wa.sandbox.contactSends(alice.waId, { type: "text", text: "thanks", replyTo: out.body.sid });
  const reply = formOf(hooks.at(-1)!.raw);
  assert.deepEqual([reply.OriginalRepliedMessageSid, reply.OriginalRepliedMessageSender], [out.body.sid, "whatsapp:+15550001000"]);

  // Two media addresses: one message with a warning.
  await post(call, MESSAGES, { To: "whatsapp:+15551234567", From: "whatsapp:+15550001000", MediaUrl: ["https://x.test/a.pdf", "https://x.test/b.png"] });
  assert.deepEqual([alice.last!.type, alice.last!.media!.url, alice.last!.warnings![0]!.field], ["document", "https://x.test/a.pdf", "MediaUrl"]);

  // A message of a kind that Twilio does not pass on: an empty body. A reaction and a deleted message have no webhook.
  await wa.sandbox.contactSends(alice.waId, { type: "unsupported" });
  const empty = formOf(hooks.at(-1)!.raw);
  assert.deepEqual([empty.Body, empty.NumMedia, empty.MessageType], ["", "0", undefined]);
  await assert.rejects(wa.sandbox.contactSends(alice.waId, { type: "reaction", messageId: out.body.sid, emoji: "👍" }), /Twilio has no webhook for a reaction/);
  assert.equal(alice.messages.find((m) => m.id === out.body.sid)?.reactionIn, undefined);
  await assert.rejects(wa.sandbox.contactDeletes(alice.waId, alice.messages[0].id), /Twilio has no webhook for a deleted message/);
});

test("Twilio: Content templates make the buttons, and a tap comes back with the payload", async (t) => {
  const { wa, hooks, call } = await start(t, { provider: "twilio" });
  const alice = wa.contact({ name: "Alice", waId: "15551234567" });
  await alice.send("hi");
  const json = (path: string, body: Json) => call("POST", path, { json: body, headers: BASIC });

  const made = await json("/v1/Content", { friendly_name: "owl_air_qr", language: "en", variables: { 1: "Owl Air Customer" }, types: { "twilio/quick-reply": { body: "Hi, {{1}}. How can I help?", actions: [{ title: "Check flight status", id: "flightid1" }, { title: "Speak with an agent", id: "agent" }] }, "twilio/text": { body: "Hi, {{1}}." } } });
  assert.equal(made.status, 201);
  assert.match(made.body.sid, /^HX[0-9a-f]{32}$/);
  assert.equal(made.body.url, `https://content.twilio.com/v1/Content/${made.body.sid}`);
  assert.match(made.body.date_created, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.equal((await call("GET", `/v1/Content/${made.body.sid}`, { headers: BASIC })).body.language, "en");
  assert.equal((await call("GET", "/v1/Content", { headers: BASIC })).body.contents.length, 1);
  assert.equal((await call("GET", `/v1/Content/${made.body.sid}/ApprovalRequests`, { headers: BASIC })).body.whatsapp.status, "unsubmitted");
  const approval = await json(`/v1/Content/${made.body.sid}/ApprovalRequests/whatsapp`, { name: "flight_replies", category: "UTILITY" });
  assert.deepEqual(approval.body, { category: "UTILITY", status: "received", rejection_reason: "", name: "flight_replies", content_type: "twilio/quick-reply" });
  assert.equal((await call("GET", `/v1/Content/${made.body.sid}/ApprovalRequests`, { headers: BASIC })).body.whatsapp.status, "approved");

  // The variable of the request replaces the default one.
  const sent = await post(call, MESSAGES, { To: "whatsapp:+15551234567", From: "whatsapp:+15550001000", ContentSid: made.body.sid, ContentVariables: JSON.stringify({ 1: "Ana" }) });
  assert.equal(sent.status, 201);
  assert.equal(alice.last!.text, "Hi, Ana. How can I help?");
  assert.deepEqual(alice.last!.buttons, [{ id: "flightid1", title: "Check flight status" }, { id: "agent", title: "Speak with an agent" }]);
  await alice.tap("Speak with an agent");
  const tap = formOf(hooks.at(-1)!.raw);
  assert.deepEqual([tap.Body, tap.ButtonText, tap.ButtonPayload, tap.OriginalRepliedMessageSid, tap.OriginalRepliedMessageSender], ["Speak with an agent", "Speak with an agent", "agent", sent.body.sid, "whatsapp:+15550001000"]);

  // A list: the selection comes back as ListId. A list cannot go outside of the window.
  const list = await json("/v1/Content", { language: "en", types: { "twilio/list-picker": { body: "Pick a day", button: "Days", items: [{ id: "mon", item: "Monday" }, { id: "tue", item: "Tuesday", description: "Half day" }] } } });
  await post(call, MESSAGES, { To: "whatsapp:+15551234567", From: "whatsapp:+15550001000", ContentSid: list.body.sid });
  await alice.tap("Tuesday");
  const pick = formOf(hooks.at(-1)!.raw);
  assert.deepEqual([pick.ListId, pick.Body, pick.ButtonPayload], ["tue", "Tuesday", undefined]);
  wa.sandbox.closeWindow(alice.waId);
  await post(call, MESSAGES, { To: "whatsapp:+15551234567", From: "whatsapp:+15550001000", ContentSid: list.body.sid });
  assert.match(alice.last!.error!, /^63016/);
  await post(call, MESSAGES, { To: "whatsapp:+15551234567", From: "whatsapp:+15550001000", ContentSid: made.body.sid });
  assert.equal(alice.last!.status, "delivered");

  assert.equal((await call("DELETE", `/v1/Content/${made.body.sid}`, { headers: BASIC })).status, 204);
  assert.equal((await call("GET", `/v1/Content/${made.body.sid}`, { headers: BASIC })).status, 404);
});

test("Twilio: the typing indicator in the two versions, and a public address for the signature", async (t) => {
  const { wa, hooks, call } = await start(t, { provider: "twilio", signBase: "https://bot.example.com/" });
  const alice = wa.contact({ name: "Alice" });
  await alice.send("hi");
  const p = formOf(hooks[0].raw);
  // The sandbox posts to one address and signs with the public one, as a tunnel does.
  assert.equal(hooks[0].url, "http://app.test/webhook");
  assert.equal(hooks[0].headers["x-twilio-signature"], twilioSignature("s3cret", "https://bot.example.com/webhook", p));

  const v3 = await call("POST", "/v3/Indicators/Typing.json", { json: { channel: "WHATSAPP", messageId: p.MessageSid }, headers: BASIC });
  assert.deepEqual([v3.status, v3.body], [200, { success: true }]);
  assert.equal(wa.sandbox.contact(alice.waId)!.typing, true);
  assert.equal(alice.messages[0].status, "read");
  const v2 = await post(call, "/v2/Indicators/Typing.json", { channel: "whatsapp", messageId: p.MessageSid });
  assert.deepEqual(v2.body, { success: true });
  assert.equal((await call("POST", "/v3/Indicators/Typing.json", { json: { channel: "WHATSAPP", messageId: `SM${"0".repeat(32)}` }, headers: BASIC })).status, 404);
  assert.equal((await call("POST", "/v3/Indicators/Typing.json", { json: { channel: "WHATSAPP", messageId: p.MessageSid } })).status, 401);
});
