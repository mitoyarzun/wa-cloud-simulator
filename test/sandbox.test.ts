import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMultipart } from "../src/multipart.js";
import { ROOT } from "../src/root.js";
import { NAME_SETS, createSandbox } from "../src/sandbox.js";
import { SESSION_FORMAT } from "../src/session.js";
import type { Json, SandboxOptions } from "../src/types.js";

/** A webhook that the fake app got. */
interface Hook { url: string; signature: string; raw: string; json: Json }

/** A sandbox on a free port, with a fake app that records each webhook. */
async function start(options: SandboxOptions = {}) {
  const hooks: Hook[] = [];
  let clock = 1_800_000_000_000;
  const sandbox = createSandbox({
    appSecret: "secret",
    webhookUrl: "http://app.test/webhook",
    now: () => clock,
    fetch: async (url, init) => {
      hooks.push({ url, signature: init.headers["x-hub-signature-256"], raw: init.body, json: JSON.parse(init.body) });
      return new Response("ok");
    },
    ...options,
  });
  await new Promise<void>((resolve) => sandbox.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(sandbox.server.address() as AddressInfo).port}`;
  const graph = (path: string, body?: Json, token = "Bearer t") =>
    fetch(`${base}/v25.0/${path}`, { method: body ? "POST" : "GET", headers: { authorization: token, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  return { sandbox, hooks, base, graph, settle, advance: (ms: number) => (clock += ms), stop: () => new Promise((resolve) => sandbox.server.close(resolve)) };
}

const PHONE = "100000000000001";
const value = (hook: Hook | undefined): Json => hook!.json.entry[0].changes[0].value;

test("a text of a contact arrives as a signed webhook", async () => {
  const t = await start();
  const contact = t.sandbox.addContact({ name: "Alice", waId: "14155550101" });
  await t.sandbox.contactSends(contact.waId, { type: "text", text: "hi" });
  const hook = t.hooks[0];
  assert.equal(hook.url, "http://app.test/webhook");
  assert.equal(hook.signature, `sha256=${createHmac("sha256", "secret").update(hook.raw).digest("hex")}`);
  assert.equal(hook.json.object, "whatsapp_business_account");
  assert.deepEqual(value(hook).metadata, { display_phone_number: "15550001000", phone_number_id: PHONE });
  assert.deepEqual(value(hook).contacts, [{ profile: { name: "Alice" }, wa_id: "14155550101" }]);
  assert.equal(value(hook).messages[0].from, "14155550101");
  assert.deepEqual(value(hook).messages[0].text, { body: "hi" });
  await t.stop();
});

test("the business answers inside the window, and the statuses follow", async () => {
  const t = await start();
  t.sandbox.addContact({ waId: "14155550101" });
  await t.sandbox.contactSends("14155550101", { type: "text", text: "hi" });
  const res = await t.graph(`${PHONE}/messages`, { messaging_product: "whatsapp", to: "14155550101", type: "text", text: { body: "Listo" } });
  assert.equal(res.status, 200);
  const json = (await res.json()) as Json;
  assert.equal(json.contacts[0].wa_id, "14155550101");
  assert.match(json.messages[0].id, /^wamid\./);
  await t.settle();
  const statuses = t.hooks.slice(1).map((h) => value(h).statuses[0]);
  assert.deepEqual(statuses.map((s) => s.status), ["sent", "delivered"]);
  assert.equal(statuses[0].id, json.messages[0].id);
  const contact = t.sandbox.snapshot().contacts[0];
  assert.equal(contact.counts.text, 1);
  assert.equal(contact.unread, 1);
  await t.stop();
});

test("a plain message outside the window fails with 131047, and a template passes", async () => {
  const t = await start();
  t.sandbox.addContact({ waId: "14155550101" });
  await t.sandbox.contactSends("14155550101", { type: "text", text: "hi" });
  t.advance(25 * 3600_000);
  const text = await t.graph(`${PHONE}/messages`, { messaging_product: "whatsapp", to: "14155550101", type: "text", text: { body: "tarde" } });
  assert.equal(text.status, 200);
  await t.settle();
  const failed = value(t.hooks.at(-1)).statuses[0];
  assert.equal(failed.status, "failed");
  assert.equal(failed.errors[0].code, 131047);
  const template = await t.graph(`${PHONE}/messages`, { messaging_product: "whatsapp", to: "14155550101", type: "template", template: { name: "notice", language: { code: "es" }, components: [{ type: "body", parameters: [{ type: "text", text: "Boda" }] }] } });
  assert.equal(template.status, 200);
  await t.settle();
  assert.equal(value(t.hooks.at(-1)).statuses[0].status, "delivered");
  const contact = t.sandbox.snapshot().contacts[0];
  assert.deepEqual([contact.counts.failed, contact.counts.template, contact.counts.text], [1, 1, 0]);
  await t.stop();
});

test("each status of a message has the callback data of its send request", async () => {
  const t = await start();
  t.sandbox.addContact({ waId: "14155550101" });
  await t.sandbox.contactSends("14155550101", { type: "text", text: "hi" });
  const send = async (extra: Json) => {
    const from = t.hooks.length;
    await t.graph(`${PHONE}/messages`, { messaging_product: "whatsapp", to: "14155550101", type: "text", text: { body: "x" }, ...extra });
    await t.settle();
    await t.sandbox.contactReads("14155550101");
    return t.hooks.slice(from).map((h) => value(h).statuses[0]);
  };
  const tracked = await send({ biz_opaque_callback_data: "order-77" });
  assert.deepEqual(tracked.map((s) => [s.status, s.biz_opaque_callback_data]), [["sent", "order-77"], ["delivered", "order-77"], ["read", "order-77"]]);
  // No value: no field.
  assert.ok((await send({})).every((s) => !("biz_opaque_callback_data" in s)));
  // A failure has it too.
  t.advance(25 * 3600_000);
  assert.deepEqual((await send({ biz_opaque_callback_data: "late" })).map((s) => [s.status, s.biz_opaque_callback_data]), [["failed", "late"]]);
  await t.stop();
});

test("a tap on a reply button arrives as an interactive message with its context", async () => {
  const t = await start();
  t.sandbox.addContact({ waId: "14155550101" });
  await t.sandbox.contactSends("14155550101", { type: "text", text: "hi" });
  const res = await t.graph(`${PHONE}/messages`, { messaging_product: "whatsapp", recipient_type: "individual", to: "14155550101", type: "interactive", interactive: { type: "button", body: { text: "Are you coming?" }, action: { buttons: [{ type: "reply", reply: { id: "yes", title: "Going" } }, { type: "reply", reply: { id: "no", title: "Not going" } }] } } });
  const sent = ((await res.json()) as Json).messages[0].id;
  await t.settle();
  await t.sandbox.contactSends("14155550101", { type: "button", id: "yes", title: "Going", contextId: sent });
  const message = value(t.hooks.at(-1)).messages[0];
  assert.equal(message.type, "interactive");
  assert.deepEqual(message.interactive, { type: "button_reply", button_reply: { id: "yes", title: "Going" } });
  assert.equal(message.context.id, sent);
  await t.stop();
});

test("the send request is checked: token, line, buttons", async () => {
  const t = await start();
  t.sandbox.addContact({ waId: "14155550101" });
  const body = { messaging_product: "whatsapp", to: "14155550101", type: "text", text: { body: "x" } };
  assert.equal((await t.graph(`${PHONE}/messages`, body, "")).status, 401);
  assert.equal((await t.graph("999/messages", body)).status, 400);
  // A wrong number gets the error object of the Graph API, and makes no contact.
  for (const to of ["12", "1234567890123456"]) {
    const wrong = await t.graph(`${PHONE}/messages`, { ...body, to });
    assert.equal(wrong.status, 400);
    const { error } = (await wrong.json()) as Json;
    assert.deepEqual([error.code, error.type], [100, "OAuthException"]);
    assert.match(error.error_data.details, /7 to 15 digits/);
  }
  assert.equal(t.sandbox.snapshot().contacts.length, 1);
  const four = [1, 2, 3, 4].map((n) => ({ type: "reply", reply: { id: `b${n}`, title: `B${n}` } }));
  const res = await t.graph(`${PHONE}/messages`, { messaging_product: "whatsapp", to: "14155550101", type: "interactive", interactive: { type: "button", body: { text: "x" }, action: { buttons: four } } });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as Json).error.code, 100);
  await t.stop();
});

test("a picture of a contact downloads in two steps", async () => {
  const t = await start();
  t.sandbox.addContact({ waId: "14155550101" });
  const upload = await fetch(`${t.base}/api/contacts/14155550101/media?caption=foto`, { method: "POST", headers: { "content-type": "image/jpeg" }, body: Buffer.from("fake-jpeg") });
  assert.equal(upload.status, 200);
  const image = value(t.hooks[0]).messages[0];
  assert.equal(image.type, "image");
  assert.equal(image.image.caption, "foto");
  const info = (await (await t.graph(image.image.id)).json()) as Json;
  assert.equal(info.mime_type, "image/jpeg");
  assert.equal(info.file_size, 9);
  const bytes = await (await fetch(info.url, { headers: { authorization: "Bearer t" } })).text();
  assert.equal(bytes, "fake-jpeg");
  // The second step needs the access token too. The page uses the address with no end time, and needs none.
  const bare = await fetch(info.url);
  assert.equal(bare.status, 401);
  assert.equal(((await bare.json()) as Json).error.code, 190);
  assert.equal((await fetch(info.url.split("?")[0])).status, 200);
  await t.stop();
});

test("mark as read with the typing indicator, and many contacts at one time", async () => {
  const t = await start();
  const made = (await (await fetch(`${t.base}/api/contacts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ names: ["Alice", "Ben", "Chloe"], prefix: "549" }) })).json()) as Json;
  assert.equal(made.contacts.length, 3);
  assert.ok(made.contacts.every((id: string) => id.startsWith("549")));
  const sent = (await (await fetch(`${t.base}/api/broadcast`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "PARTY10" }) })).json()) as Json;
  assert.equal(sent.sent, 3);
  assert.equal(t.hooks.length, 3);
  const id = value(t.hooks[0]).messages[0].id;
  const res = await t.graph(`${PHONE}/messages`, { messaging_product: "whatsapp", status: "read", message_id: id, typing_indicator: { type: "text" } });
  assert.deepEqual(await res.json(), { success: true });
  assert.equal(t.sandbox.snapshot().contacts.filter((g) => g.typing).length, 1);
  await t.stop();
});

test("a chat link opens the interface with the text", async () => {
  const t = await start();
  const res = await fetch(`${t.base}/15550001000?text=${encodeURIComponent("subir RYM10")}`, { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/#text=subir%20RYM10");
  await t.stop();
});

test("many contacts with a name and a number each, and no contact when one number is wrong", async () => {
  const t = await start();
  const post = (body: Json) => fetch(`${t.base}/api/contacts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const made = (await (await post({ contacts: [{ name: "Alice Carter", waId: "14155550101" }, { name: "Ben Stone" }, { waId: "14155550102" }], prefix: "549" })).json()) as Json;
  assert.equal(made.contacts.length, 3);
  assert.equal(made.contacts[0], "14155550101");
  assert.ok(made.contacts[1].startsWith("549"));
  const names = t.sandbox.snapshot().contacts.map((g) => g.name);
  assert.deepEqual(names.slice(0, 2), ["Alice Carter", "Ben Stone"]);
  const refused = await post({ contacts: [{ name: "Eva", waId: "14155550103" }, { name: "Alice again", waId: "14155550101" }] });
  assert.equal(refused.status, 400);
  assert.equal(t.sandbox.snapshot().contacts.length, 3);
  await t.stop();
});

test("the window interface and the plain interface", async () => {
  const t = await start();
  const desk = await (await fetch(`${t.base}/`)).text();
  const plain = await (await fetch(`${t.base}/plain`)).text();
  assert.match(desk, /id="desk"/);
  assert.match(plain, /id="contacts"/);
  await t.stop();
});

test("a burst of contacts sends a limited number of webhooks at one time", async () => {
  let now = 0;
  let most = 0;
  const t = await start({
    concurrency: 2,
    fetch: async () => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((resolve) => setTimeout(resolve, 15));
      now -= 1;
      return new Response("ok");
    },
  });
  const post = (path: string, body: Json) => fetch(`${t.base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  await post("/api/contacts", { count: 9 });
  assert.equal(((await (await post("/api/broadcast", { text: "hi" })).json()) as Json).sent, 9);
  assert.equal(most, 2);
  most = 0;
  assert.deepEqual(await (await post("/api/config", { concurrency: 0 })).json(), { concurrency: 0, autosave: false });
  await post("/api/broadcast", { text: "hi" });
  assert.equal(most, 9);
  await t.stop();
});

test("the control API refuses a page of a different site and a foreign host name", async () => {
  const t = await start();
  const post = (headers: Record<string, string>) => fetch(`${t.base}/api/contacts`, { method: "POST", headers, body: JSON.stringify({ count: 1 }) });
  assert.equal((await post({ origin: "https://example.com", "content-type": "text/plain" })).status, 403);
  assert.equal((await post({ origin: t.base })).status, 200);
  assert.equal((await post({})).status, 200);
  const rebound = await new Promise((resolve) => {
    import("node:http").then(({ request }) => request(`${t.base}/api/state`, { headers: { host: "evil.example" } }, (res) => { res.resume(); resolve(res.statusCode); }).end());
  });
  assert.equal(rebound, 403);
  assert.equal(t.sandbox.snapshot().contacts.length, 2);
  await t.stop();
});

test("autosave keeps the chats, the media, the prices and the clock between two runs, and off deletes them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wacs-"));
  const dataFile = join(dir, "state.json");
  const options = { dataFile, fetch: async () => new Response("ok") };
  const first = createSandbox(options);
  first.addContact({ name: "Alice", waId: "14155550101" });
  const file = first.addMedia(Buffer.from("fake-jpeg"), "image/jpeg");
  await first.contactSends("14155550101", { type: "image", mediaId: file.id });
  first.setPrices({ rows: [{ prefix: "", service: 0.02 }] });
  first.advanceClock(3600_000);
  first.flush();

  const second = createSandbox(options);
  const snap = second.snapshot();
  assert.equal(snap.config.autosave, true);
  assert.deepEqual(snap.contacts.map((c) => [c.name, c.messages.length]), [["Alice", 1]]);
  assert.equal(snap.prices.rows[0].service, 0.02);
  assert.equal(snap.clockOffset, 3600_000);
  await new Promise<void>((resolve) => second.server.listen(0, "127.0.0.1", resolve));
  const picture = await fetch(`http://127.0.0.1:${(second.server.address() as AddressInfo).port}/media/${file.id}`);
  assert.equal(await picture.text(), "fake-jpeg");
  await new Promise((resolve) => second.server.close(resolve));

  second.setAutosave(false);
  assert.deepEqual(JSON.parse(readFileSync(dataFile, "utf8")), { autosave: false });
  assert.equal(existsSync(`${dataFile}.media`), false);
  const third = createSandbox(options);
  assert.equal(third.snapshot().config.autosave, false);
  assert.equal(third.snapshot().contacts.length, 0);
  third.addContact({ name: "Ben" });
  third.flush();
  assert.deepEqual(JSON.parse(readFileSync(dataFile, "utf8")), { autosave: false });
  rmSync(dir, { recursive: true, force: true });
});

test("a random contact gets a name of the selected set", async () => {
  const full = (key: keyof typeof NAME_SETS) => (name: string) => {
    const [first, last] = name.split(" ");
    return NAME_SETS[key].first.includes(first) && NAME_SETS[key].last.includes(last);
  };
  const t = await start();
  const post = (body: Json) => fetch(`${t.base}/api/config`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal(t.sandbox.snapshot().config.names, "en");
  assert.ok(Array.from({ length: 20 }, () => t.sandbox.addContact().name).every(full("en")));
  assert.equal((await post({ names: "es" })).status, 200);
  assert.ok(Array.from({ length: 20 }, () => t.sandbox.addContact().name).every(full("es")));
  assert.equal((await post({ names: "xx" })).status, 400);
  assert.equal(t.sandbox.snapshot().config.names, "es");
  await t.stop();
  assert.throws(() => createSandbox({ names: "xx" }), /Unknown name set/);
  assert.equal(createSandbox({ names: "ES" }).snapshot().config.names, "es");
});

test("a random number of country code 1 is in the 555-01XX range, and a different start gets 8 more digits", async () => {
  const t = await start();
  for (let i = 0; i < 50; i++) assert.match(t.sandbox.addContact().waId, /^1[2-9]\d{2}55501\d{2}$/);
  assert.match(t.sandbox.addContact({ prefix: "1415" }).waId, /^141555501\d{2}$/);
  assert.match(t.sandbox.addContact({ prefix: "141577" }).waId, /^141577\d{5}$/);
  assert.match(t.sandbox.addContact({ prefix: "569" }).waId, /^569\d{8}$/);
  await t.stop();
});

test("a token protects the control API, and the Graph API stays open for the app", async () => {
  const t = await start({ token: "s3cret" });
  const get = (path: string, headers: Record<string, string> = {}) => fetch(`${t.base}${path}`, { headers, redirect: "manual" });
  assert.equal((await get("/api/state")).status, 401);
  assert.equal((await get("/api/events")).status, 401);
  assert.equal((await get("/api/state", { authorization: "Bearer wrong" })).status, 401);
  assert.equal((await get("/api/state", { authorization: "Bearer s3cret" })).status, 200);
  // A cookie is not a way in: a browser sends a cookie of localhost to each port of localhost.
  assert.equal((await get("/api/state", { cookie: "wacs_token=s3cret" })).status, 401);
  // The page has no secret. It gets the token from its address and sends it as a header.
  const page = await get("/");
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("set-cookie"), null);
  const html = await page.text();
  assert.match(html, /#token=/);
  assert.match(html, /sessionStorage/);
  assert.doesNotMatch(html, /EventSource\(/);
  assert.doesNotMatch(html, /s3cret/);
  assert.match(await (await get("/plain")).text(), /sessionStorage/);
  // The state says that a token is set, and does not give it.
  assert.equal(t.sandbox.snapshot().config.token, true);
  // The app under test does not know the token of the sandbox.
  t.sandbox.addContact({ name: "Alice", waId: "14155550101" });
  await t.sandbox.contactSends("14155550101", { type: "text", text: "hi" });
  assert.equal((await t.graph(`${PHONE}/messages`, { messaging_product: "whatsapp", to: "14155550101", type: "text", text: { body: "ok" } })).status, 200);
  await t.stop();
  const open = await start();
  assert.equal((await fetch(`${open.base}/api/state`)).status, 200);
  assert.equal(open.sandbox.snapshot().config.token, false);
  await open.stop();
});

test("the change log has a section for the version of the package, as its newest section", async () => {
  const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
  const sections = [...readFileSync(join(ROOT, "CHANGELOG.md"), "utf8").matchAll(/^## (\S+) \(\d{4}-\d{2}-\d{2}\)$/gm)];
  assert.ok(sections.length > 0, "CHANGELOG.md has no section of the form: ## 1.2.3 (2026-01-31)");
  assert.equal(sections[0][1], version, `Add a section for ${version} at the top of CHANGELOG.md.`);
});

/** A GET request with a Host header of our choice. `fetch` does not let a program set it. */
async function getAs(base: string, path: string, host: string): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  const { request } = await import("node:http");
  return new Promise((resolve, reject) => {
    request(`${base}${path}`, { headers: { host } }, (res) => {
      let body = "";
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    }).on("error", reject).end();
  });
}

test("the sandbox answers only to the names of this computer, and to the names that the user permits", async () => {
  const t = await start({ allowHosts: ["Tunnel.Example"] });
  const port = new URL(t.base).port;
  // A hostile page can point its own name at 127.0.0.1. The page, the media and the provider API refuse that name.
  for (const path of ["/", "/plain", "/media/1", "/v25.0/100000000000001/messages", "/api/state"]) {
    const refused = await getAs(t.base, path, `evil.example:${port}`);
    assert.equal(refused.status, 403, path);
    assert.match(refused.body, /--allow-host/);
  }
  for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, `host.docker.internal:${port}`, `tunnel.example`, `TUNNEL.example:${port}`]) {
    assert.equal((await getAs(t.base, "/", host)).status, 200, host);
  }
  // A permitted name does not open the control API: that one stays with localhost.
  assert.equal((await getAs(t.base, "/api/state", "tunnel.example")).status, 403);
  await t.stop();
});

test("the page refuses a frame, and a media file with a script does not run in the page", async () => {
  const t = await start();
  const page = await fetch(`${t.base}/`);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.equal(page.headers.get("content-security-policy"), "frame-ancestors 'none'");
  assert.equal((await fetch(`${t.base}/plain`)).headers.get("x-frame-options"), "DENY");

  const headers = async (mime: string) => {
    const file = t.sandbox.addMedia(Buffer.from("<script>alert(1)</script>"), mime);
    const res = await fetch(`${t.base}/media/${file.id}`);
    await res.arrayBuffer();
    return [res.headers.get("x-content-type-options"), res.headers.get("content-security-policy"), res.headers.get("content-disposition")];
  };
  const locked = ["nosniff", "sandbox; default-src 'none'", "attachment"];
  assert.deepEqual(await headers("text/html"), locked);
  assert.deepEqual(await headers("image/svg+xml"), locked);
  assert.deepEqual(await headers("application/xhtml+xml"), locked);
  assert.deepEqual(await headers("image/jpeg"), ["nosniff", null, null]);
  assert.deepEqual(await headers("video/mp4"), ["nosniff", null, null]);
  assert.deepEqual(await headers("application/pdf"), ["nosniff", null, null]);
  await t.stop();
});

test("a replay step with no contact, and businessSends on a different provider, give a clear error", async () => {
  const t = await start();
  const session = { format: SESSION_FORMAT, contacts: [], steps: [{ at: 0, expect: { type: "text" } }] };
  await assert.rejects(t.sandbox.replay(session as Json), /Step 1 has "expect" and no contact/).catch(async (error) => { await t.stop(); throw error; });
  const act = { format: SESSION_FORMAT, contacts: [], steps: [{ at: 0, do: { type: "text", text: "hi" } }] };
  // A failed action is a difference in the report, with a clear text.
  const report = await t.sandbox.replay(act as Json).finally(() => t.stop());
  assert.equal(report.ok, false);
  assert.deepEqual(report.differences.map((d) => [d.step, d.kind, d.message]), [[1, "action failed", 'The action "text" needs a contact.']]);

  const twilio = await start({ provider: "twilio" });
  assert.throws(() => twilio.sandbox.businessSends("1", { to: "1", type: "text", text: { body: "x" } }), /businessSends has the format of Meta, and the provider Twilio/);
  await twilio.stop();
});

/** An upload form as a bot makes it. A value of null leaves the field out. */
function uploadForm(bytes: Uint8Array<ArrayBuffer> | string, mime: string, fields: Record<string, string | null> = {}, partMime = mime) {
  const form = new FormData();
  for (const [name, value] of Object.entries({ messaging_product: "whatsapp", type: mime, ...fields })) if (value !== null) form.append(name, value);
  form.append("file", new Blob([bytes], { type: partMime }), "file.bin");
  return form;
}
const postMedia = (base: string, body: FormData | string, { headers = {}, phone = PHONE }: { headers?: Record<string, string>; phone?: string } = {}) =>
  fetch(`${base}/v25.0/${phone}/media`, { method: "POST", headers: { authorization: "Bearer t", ...headers }, body });

test("a bot uploads a file, sends it by id, and downloads it", async () => {
  const t = await start();
  t.sandbox.addContact({ waId: "14155550101" });
  await t.sandbox.contactSends("14155550101", { type: "text", text: "hi" });
  // Bytes that are not text, with a new line and two dashes: the form reader must not change them.
  const bytes = Buffer.from([0x89, 0x50, 0, 0xff, 13, 10, 45, 45, 13, 10]);
  for (const [type, mime, extra] of [["image", "image/png", { caption: "cake" }], ["video", "video/mp4", {}], ["audio", "audio/ogg", {}], ["document", "application/pdf", { filename: "menu.pdf" }]] as const) {
    const res = await postMedia(t.base, uploadForm(bytes, mime));
    assert.equal(res.status, 200, mime);
    const answer = (await res.json()) as Json;
    assert.deepEqual(Object.keys(answer), ["id"]);
    const sent = await t.graph(`${PHONE}/messages`, { messaging_product: "whatsapp", to: "14155550101", type, [type]: { id: answer.id, ...extra } });
    assert.equal(sent.status, 200, type);
    const record = t.sandbox.contact("14155550101")!.messages.at(-1)!;
    assert.deepEqual(record.media, { id: answer.id, mime, url: `/media/${answer.id}`, ...("filename" in extra ? extra : {}) });
    assert.equal(record.warnings, undefined);
    // The address of the page, with no token.
    assert.deepEqual(Buffer.from(await (await fetch(`${t.base}${record.media!.url}`)).arrayBuffer()), bytes);

    const info = (await (await t.graph(answer.id)).json()) as Json;
    assert.deepEqual([info.mime_type, info.file_size, info.id], [mime, bytes.length, answer.id]);
    assert.equal((await fetch(info.url)).status, 401);
    const down = await fetch(info.url, { headers: { authorization: "Bearer t" } });
    assert.equal(down.headers.get("content-type"), mime);
    assert.deepEqual(Buffer.from(await down.arrayBuffer()), bytes);
  }
  assert.equal(t.sandbox.snapshot().contacts[0].counts.media, 4);
  await t.stop();
});

test("the address of an upload is valid for 5 minutes, and its id for 30 days, also after a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wacs-upload-"));
  const options = { dataFile: join(dir, "state.json"), autosave: true };
  const first = await start(options);
  const { id } = (await (await postMedia(first.base, uploadForm("x", "image/png"))).json()) as Json;
  const info = (await (await first.graph(id)).json()) as Json;
  first.advance(301_000);
  assert.equal((await fetch(info.url, { headers: { authorization: "Bearer t" } })).status, 404);
  await first.stop();

  const t = await start(options);
  const send = () => t.graph(`${PHONE}/messages`, { messaging_product: "whatsapp", to: "14155550101", type: "image", image: { id } });
  t.advance(29 * 86_400_000);
  assert.equal((await t.graph(id)).status, 200);
  assert.equal((await send()).status, 200);
  t.advance(2 * 86_400_000);
  assert.equal((await t.graph(id)).status, 400);
  const old = await send();
  assert.equal(old.status, 400);
  assert.equal(((await old.json()) as Json).error.code, 131009);
  await t.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("a wrong upload gets an error of the Graph API, and no media id", async () => {
  const t = await start();
  const refused = async (res: Response, pattern: RegExp, code = 100, status = 400) => {
    const { error } = (await res.json()) as Json;
    assert.deepEqual([res.status, error.code], [status, code], String(pattern));
    assert.match(`${error.message} ${error.error_data?.details ?? ""}`, pattern);
  };
  await refused(await postMedia(t.base, uploadForm("x", "image/png"), { headers: { authorization: "" } }), /access token/, 190, 401);
  await refused(await postMedia(t.base, uploadForm("x", "image/png"), { phone: "999" }), /'999' does not exist/);
  await refused(await postMedia(t.base, "{}", { headers: { "content-type": "application/json" } }), /multipart/);
  await refused(await postMedia(t.base, "--b\r\nContent-Dispo", { headers: { "content-type": "multipart/form-data; boundary=b" } }), /multipart/);
  await refused(await postMedia(t.base, uploadForm("x", "image/png", { messaging_product: null })), /messaging_product is required/);
  await refused(await postMedia(t.base, uploadForm("x", "image/png", { type: null })), /type is required/);
  const noFile = uploadForm("x", "image/png");
  noFile.delete("file");
  await refused(await postMedia(t.base, noFile), /file is required/);
  noFile.append("file", "@/tmp/a.png");
  await refused(await postMedia(t.base, noFile), /file is a text/);
  await refused(await postMedia(t.base, uploadForm("", "image/png")), /empty/);
  await refused(await postMedia(t.base, uploadForm("x", "image/png", {}, "image/jpeg")), /content type of the file part is 'image\/jpeg'/);
  // The kinds that can run a script are not in the list of Meta.
  for (const mime of ["text/html", "image/svg+xml", "application/xhtml+xml", "constructor"]) await refused(await postMedia(t.base, uploadForm("<script>", mime)), /supported types/);
  const limit = 5 * 1024 * 1024;
  await refused(await postMedia(t.base, uploadForm(new Uint8Array(limit + 1), "image/png")), /The limit for image files/);
  assert.equal((await postMedia(t.base, uploadForm(new Uint8Array(limit), "image/png"))).status, 200);
  // More than the limit of each kind: the answer still arrives.
  await refused(await postMedia(t.base, uploadForm(new Uint8Array(102 * 1024 * 1024), "application/pdf")), /too large/);
  await t.stop();
});

test("a message with a wrong media id is refused, and a file of a different kind gets a warning", async () => {
  const t = await start();
  t.sandbox.addContact({ waId: "14155550101" });
  const send = (type: string, id: string) => t.graph(`${PHONE}/messages`, { messaging_product: "whatsapp", to: "14155550101", type, [type]: { id } });
  const res = await send("image", "123");
  assert.deepEqual([res.status, ((await res.json()) as Json).error.code], [400, 131009]);
  assert.equal(t.sandbox.contact("14155550101")!.messages.length, 0);
  const { id } = (await (await postMedia(t.base, uploadForm("%PDF", "application/pdf"))).json()) as Json;
  assert.equal((await send("image", id)).status, 200);
  assert.deepEqual(t.sandbox.contact("14155550101")!.messages.at(-1)!.warnings!.map((w) => w.field), ["image.id"]);
  await t.stop();
});

test("an uploaded text file is a download with no rights in the page", async () => {
  const t = await start();
  const { id } = (await (await postMedia(t.base, uploadForm("<script>alert(1)</script>", "text/plain"))).json()) as Json;
  const res = await fetch(`${t.base}/media/${id}`);
  assert.deepEqual(["x-content-type-options", "content-security-policy", "content-disposition"].map((h) => res.headers.get(h)), ["nosniff", "sandbox; default-src 'none'", "attachment"]);
  await t.stop();
});

test("the form reader accepts the forms of different HTTP clients", () => {
  // Names with no quotes and a boundary in quotes, as .NET sends them, and a file name in the form of RFC 5987.
  const body = Buffer.from("preamble\r\n--a b\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Disposition: form-data; name=type\r\n\r\nimage/png\r\n--a b\r\ncontent-disposition: form-data; name=file; filename=x.png; filename*=utf-8''%C3%B1.png\r\n\r\n\r\n--a b--\r\n");
  const parts = parseMultipart('multipart/form-data; charset=utf-8; boundary="a b"', body)!;
  assert.deepEqual(parts.map((p) => [p.name, p.isFile, p.mime, p.bytes.toString()]), [["type", false, "text/plain", "image/png"], ["file", true, "", ""]]);
  assert.equal(parseMultipart("multipart/form-data", body), null);
  assert.equal(parseMultipart("multipart/form-data; boundary=other", body), null);
});
