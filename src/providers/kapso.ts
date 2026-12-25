// Kapso: a proxy for the WhatsApp Cloud API of Meta, with its own webhooks.
// The send requests are those of Meta under a different path, with the header X-API-Key. A webhook is in the
// format of Kapso (one event for each request, the event name in a header), or in the format of Meta.
// docs/COVERAGE.md has the sources.

import { createHmac, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { messageWire, metaProvider, statusWire } from "./meta.js";
import type { Contact, Json, MessageRecord, MetaProvider, ProviderContext } from "../types.js";

/** The event name of a webhook. A symbol key does not go into the JSON body: Kapso sends the name in a header. */
const EVENT = Symbol("event");
const MEDIA_TYPES = ["image", "video", "audio", "document"];
const KEEP = 2000;

/** `kind`: "kapso" for the webhooks of Kapso, "meta" for the Meta payload that Kapso forwards. */
export function kapsoProvider(kind: "kapso" | "meta" = "kapso"): MetaProvider {
  let webhookKind = kind;
  let webhookId = randomUUID();
  /** The send bodies and the status history of the last messages. Kapso puts them into each status webhook. */
  const bodies = new Map<string, { type: string; part: Json }>();
  const history = new Map<string, Json[]>();
  const keep = <V>(map: Map<string, V>, id: string, value: V) => {
    map.set(id, value);
    while (map.size > KEEP) map.delete(map.keys().next().value!);
  };

  const key = (req: IncomingMessage) => String(req.headers["x-api-key"] ?? "").trim() !== "" || /^Bearer \S+/.test(req.headers.authorization ?? "");
  const flat = (status: number, error: string, code?: number) => ({ status, json: { error, ...(code ? { code } : {}) } });
  /** Kapso has three time forms. This is the one with an offset, and `micro` is the one with microseconds. */
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "+00:00");
  const micro = (ms: number | undefined) => (ms ? new Date(ms).toISOString().replace(/\.(\d+)Z$/, ".$1000Z") : null);

  function conversation(ctx: ProviderContext, contact: Contact, full: boolean) {
    const last = contact.messages.at(-1);
    const first = contact.messages[0];
    const lastOut = contact.messages.findLast((m) => m.dir === "out");
    const lastIn = contact.messages.findLast((m) => m.dir === "in");
    return {
      id: `conv_${contact.waId}`,
      contact_name: contact.name,
      phone_number: contact.waId,
      status: "active",
      last_active_at: iso(last?.at ?? ctx.now()),
      created_at: iso(first?.at ?? ctx.now()),
      updated_at: iso(ctx.now()),
      metadata: {},
      phone_number_id: ctx.cfg.phoneNumberId,
      ...(full
        ? {
            kapso: {
              messages_count: contact.messages.length,
              last_message_id: last?.id ?? null,
              last_message_type: last?.type === "button" ? "interactive" : last?.type ?? null,
              last_message_timestamp: micro(last?.at),
              last_message_text: last?.text ?? null,
              last_inbound_at: micro(lastIn?.at),
              last_outbound_at: micro(lastOut?.at),
            },
          }
        : {}),
    };
  }
  const event = <T extends object>(name: string, body: T) => Object.defineProperty(body, EVENT, { value: name });

  /** A message of the business in the Meta form, from the send body when the sandbox has it. */
  function outbound(ctx: ProviderContext, record: MessageRecord, contact: Contact) {
    const sent = bodies.get(record.id);
    const type = sent?.type ?? (record.type === "button" ? "interactive" : record.type);
    return { id: record.id, timestamp: String(Math.floor(record.at / 1000)), type, to: contact.waId, ...(sent ? { [sent.type]: sent.part } : record.text ? { text: { body: record.text } } : {}) };
  }

  const provider = metaProvider({
    name: kind === "meta" ? "kapso-meta" : "kapso",
    label: kind === "meta" ? "Kapso (Meta webhooks)" : "Kapso",
    docs: "https://docs.kapso.ai/docs/introduction",
    // The path of today and the older one. Kapso accepts each Graph version in the path.
    route(path) {
      const found = /^\/(?:meta\/whatsapp|api\/meta)\/(v\d+\.\d+)\/(.+)$/.exec(path);
      return found ? { version: found[1], parts: found[2].split("/") } : null;
    },
    authorized: key,
    unauthorized: () => flat(401, "Authorization header missing"),
    unsupported: (method, path) => flat(404, `wa-cloud-simulator does not support ${method} ${path} for Kapso.`),
    // Kapso refuses a message outside of the window itself. Meta accepts it and sends a failed status later.
    closedWindow: () => ({ status: 422, json: { error: { message: "Cannot send non-template messages outside the 24-hour window.", type: "MessageError", code: 131047, error_subcode: 131047, fbtrace_id: randomUUID().replaceAll("-", "").slice(0, 16) } } }),
    onSent(ctx, record, body) {
      const type = String(body.type ?? "text");
      keep(bodies, record.id, { type, part: body[type] });
    },
    // The signature of Kapso for the two kinds of webhook: plain hex, no prefix, the key is the secret of the webhook.
    sign: (ctx, body, extra, hookKind) => ({
      "x-webhook-signature": createHmac("sha256", ctx.cfg.appSecret).update(body).digest("hex"),
      "x-idempotency-key": extra?.deliveryId ?? randomUUID(),
      ...(webhookKind === "kapso" ? { "x-webhook-event": extra?.event ?? `whatsapp.message.${hookKind === "message" ? "received" : "sent"}`, "x-webhook-payload-version": "v2" } : {}),
    }),
    // `url` is the address at Meta, which an app with a Kapso key cannot use. `download_url` needs no header.
    mediaFields(ctx, req, file, until) {
      const kapsoUntil = Math.min(until, ctx.now() + 240_000);
      return {
        url: `https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=${file.id}&ext=${Math.floor(until / 1000)}&hash=SIM`,
        file_size: String(file.bytes.length),
        download_url: `http://${req.headers.host}/meta/whatsapp/media_download?token=${file.id}.${kapsoUntil}`,
        download_url_expires_at: new Date(kapsoUntil).toISOString().replace(/\.\d+Z$/, "Z"),
      };
    },

    async routes(ctx, { req, res, url, path, method }) {
      const reply = (status: number, json: unknown) => { ctx.send(res, status, json); return true; };

      // The bytes of a media file. The token in the address is the key.
      if (path === "/meta/whatsapp/media_download" && method === "GET") {
        const [id, until] = String(url.searchParams.get("token") ?? "").split(".");
        const file = ctx.getMedia(id);
        if (!file || !(Number(until) > ctx.now())) return reply(404, { error: "Media not found or the address is too old" });
        res.writeHead(200, { "content-type": file.mime, "content-length": file.bytes.length, "content-disposition": "attachment", "cache-control": "no-store" });
        res.end(file.bytes);
        return true;
      }

      // The app sets its webhook for the business line: the address, the secret and the kind.
      const hooks = /^\/platform\/v1\/whatsapp\/phone_numbers\/([^/]+)\/webhooks(?:\/([^/]+))?$/.exec(path);
      if (!hooks) return false;
      if (!String(req.headers["x-api-key"] ?? "").trim()) return reply(401, { error: "Invalid or missing API key" });
      const { cfg } = ctx;
      const view = () => ({
        id: webhookId, url: cfg.webhookUrl, kind: webhookKind, events: webhookKind === "kapso" ? ["whatsapp.message.received", "whatsapp.message.sent", "whatsapp.message.delivered", "whatsapp.message.read", "whatsapp.message.failed"] : [],
        active: true, phone_number_id: cfg.phoneNumberId, secret_key: cfg.appSecret, headers: { ...cfg.webhookHeaders }, buffer_enabled: false, payload_version: "v2",
      });
      if (hooks[1] !== cfg.phoneNumberId) return reply(404, { error: "Phone number not found" });
      if (method === "GET") return reply(200, hooks[2] ? { data: view() } : { data: [view()] });
      if (method === "POST" && !hooks[2]) {
        let body: Json;
        try {
          body = (await ctx.jsonBody(req)).whatsapp_webhook ?? {};
        } catch {
          return reply(422, { error: "The request body is not valid JSON." });
        }
        if (typeof body.url !== "string" || !/^https?:\/\//.test(body.url)) return reply(422, { error: "url is required" });
        if (typeof body.secret_key !== "string" || !body.secret_key) return reply(422, { error: "secret_key is required" });
        if (body.kind !== "meta" && !(Array.isArray(body.events) && body.events.length > 0)) return reply(422, { error: "events is required" });
        // The sandbox has one webhook. A new one replaces it, and sends each message event.
        webhookKind = body.kind === "meta" ? "meta" : "kapso";
        webhookId = randomUUID();
        cfg.webhookUrl = body.url;
        cfg.appSecret = body.secret_key;
        cfg.webhookHeaders = Object.fromEntries(Object.entries(body.headers && typeof body.headers === "object" ? body.headers : {}).map(([name, value]) => [String(name).toLowerCase(), String(value)]));
        ctx.changed();
        return reply(201, { data: view() });
      }
      return reply(404, { error: `wa-cloud-simulator does not support ${method} ${path} for Kapso.` });
    },

    lines: (ctx, port) => [
      ["Provider", webhookKind === "meta" ? "Kapso, with webhooks in the Meta format" : "Kapso, with webhooks in the Kapso format (v2)"],
      ["API base", `http://localhost:${port}/meta/whatsapp  (in place of https://api.kapso.ai/meta/whatsapp)`],
      ["Key", "each value of the header X-API-Key passes"],
      ["Webhooks go to", ctx.cfg.webhookUrl],
      ["Signature", ctx.cfg.appSecret ? "on: X-Webhook-Signature" : "OFF: set --app-secret to the secret_key of your webhook"],
      ["Business line", `+${ctx.cfg.displayNumber} (phone number id ${ctx.cfg.phoneNumberId})`],
    ],
  });

  const meta = { inbound: provider.inbound, status: provider.status };

  /** The webhook for a message of a contact: `whatsapp.message.received`. */
  provider.inbound = (ctx, e) => {
    if (webhookKind === "meta") return meta.inbound(ctx, e);
    const wire = messageWire(ctx, e);
    const media = MEDIA_TYPES.includes(e.type);
    const address = media ? `${ctx.origin()}/media/${e.file!.id}` : null;
    const kapso = {
      direction: "inbound",
      status: "received",
      processing_status: "pending",
      origin: "cloud_api",
      has_media: media,
      ...(e.text || e.caption || e.button ? { content: e.text ?? e.caption ?? e.button!.title } : {}),
      ...(media
        ? {
            media_url: address,
            media_data: { url: address, filename: e.filename ?? `${e.file!.id}.${e.file!.mime.split("/")[1] ?? "bin"}`, content_type: e.file!.mime, byte_size: e.file!.bytes.length },
            ...(e.caption ? { message_type_data: { caption: e.caption } } : {}),
          }
        : {}),
    };
    // The message is not in the chat at this moment: the sandbox adds it after the provider made the webhook.
    const first = e.contact.messages.length === 0;
    const talk = conversation(ctx, e.contact, true);
    if (e.type !== "reaction") {
      // A full conversation always has the kapso part.
      const summary = talk.kapso!;
      summary.messages_count += 1;
      Object.assign(summary, { last_message_id: e.id, last_message_type: wire.type, last_message_timestamp: micro(ctx.now()), last_message_text: e.text ?? e.caption ?? e.button?.title ?? null, last_inbound_at: micro(ctx.now()) });
      talk.last_active_at = iso(ctx.now());
      if (first) talk.created_at = iso(ctx.now());
    }
    return event("whatsapp.message.received", { message: { ...wire, kapso }, conversation: talk, is_new_conversation: first, phone_number_id: ctx.cfg.phoneNumberId });
  };

  /** The webhook for a status: `whatsapp.message.sent`, `.delivered`, `.read` or `.failed`, with the status history. */
  provider.status = (ctx, input) => {
    if (webhookKind === "meta") return meta.status(ctx, input);
    const { record, contact, status } = input;
    const list = [...(history.get(record.id) ?? []), statusWire(ctx, input)];
    keep(history, record.id, list);
    const message = { ...outbound(ctx, record, contact), kapso: { direction: "outbound", status, processing_status: "completed", origin: "cloud_api", has_media: Boolean(record.media), statuses: list } };
    return event(`whatsapp.message.${status}`, { message, conversation: conversation(ctx, contact, status === "sent"), is_new_conversation: false, phone_number_id: ctx.cfg.phoneNumberId });
  };

  // Kapso has no event for a message that the contact deleted. The Meta format has one.
  const revoke = provider.revoke;
  provider.revoke = (ctx, input) => {
    if (webhookKind === "meta") return revoke(ctx, input);
    throw new Error("Kapso has no webhook event for a message that the contact deleted. Use the provider kapso-meta for the Meta payload.");
  };

  const request = provider.request;
  provider.request = (ctx, hookKind, payload, extra) => request(ctx, hookKind, payload, { ...extra, event: payload[EVENT] });
  return provider;
}

