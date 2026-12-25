// The wire format of the WhatsApp Cloud API of Meta: the Graph API requests of the app, and the webhooks to it.
// The core of the sandbox (contacts, chats, the clock, the window, the faults) is in ../sandbox.ts.
//
// Some providers sell the Cloud API with the same format behind a different address and a different key.
// `metaProvider(options)` makes such a variant: see ./index.ts.

import { createHmac, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { BAD_MEDIA_ID, LIMITS, REQUEST_ERRORS, UNSUPPORTED, UPLOAD_MAX_BODY, UPLOAD_TYPES, statusError } from "../meta.js";
import { check } from "../lint.js";
import { parseMultipart } from "../multipart.js";
import type { Contact, GraphReply, InboundEvent, Json, MediaFile, MessageKind, MetaProvider, MetaProviderOptions, ProviderContext, StatusInput } from "../types.js";

/** The Graph error envelope. */
export function graphError(status: number, code: number, message: string, details?: string): GraphReply {
  return {
    status,
    json: {
      error: {
        message,
        type: "OAuthException",
        code,
        ...(details ? { error_data: { messaging_product: "whatsapp", details } } : {}),
        fbtrace_id: randomBytes(8).toString("base64url"),
      },
    },
  };
}

const MEDIA_TYPES = ["image", "video", "audio", "document"];

/** The file of a media id, or undefined when the id does not exist or is too old. */
function liveMedia(ctx: ProviderContext, id: string): MediaFile | undefined {
  const file = ctx.getMedia(id);
  const days = file?.uploaded ? LIMITS.uploadMediaDays : LIMITS.inboundMediaDays;
  return file && ctx.now() - file.at <= days * 86_400_000 ? file : undefined;
}

/** One upload of the app: `POST /<phone number id>/media`, a form with `messaging_product`, `type` and `file`. */
async function upload(ctx: ProviderContext, req: IncomingMessage, phoneNumberId: string): Promise<GraphReply> {
  const bad = (details: string) => graphError(400, 100, "(#100) Invalid parameter", details);
  const tooLarge = Number(req.headers["content-length"]) > UPLOAD_MAX_BODY;
  // Read the request to its end before each answer: a client that still sends does not see the answer.
  if (tooLarge) for await (const _ of req);
  const body = tooLarge ? null : await ctx.readBody(req, UPLOAD_MAX_BODY);
  if (phoneNumberId !== ctx.cfg.phoneNumberId) return graphError(400, 100, `Unsupported post request. Object with ID '${phoneNumberId}' does not exist.`);
  if (!body) return bad("The file is too large. The limit for a document is 100 MB, and the other kinds have a lower one.");
  const parts = parseMultipart(req.headers["content-type"], body);
  if (!parts) return bad("The request body is not a correct multipart/form-data form.");
  const field = (name: string) => parts.find((p) => p.name === name);
  if (field("messaging_product")?.bytes.toString("utf8") !== "whatsapp") return graphError(400, 100, "(#100) The parameter messaging_product is required.");
  const file = field("file");
  if (!file) return graphError(400, 100, "(#100) The parameter file is required.");
  if (!file.isFile) return bad("file is a text, not a file. Send the bytes of the file, with a file name.");
  const mime = (field("type")?.bytes.toString("utf8") ?? "").split(";")[0].trim().toLowerCase();
  if (!mime) return graphError(400, 100, "(#100) The parameter type is required.");
  if (!Object.hasOwn(UPLOAD_TYPES, mime)) return bad(`type is '${mime}'. The supported types are: ${Object.keys(UPLOAD_TYPES).join(", ")}.`);
  if (file.mime !== mime && Object.hasOwn(UPLOAD_TYPES, file.mime)) return bad(`type is '${mime}', but the content type of the file part is '${file.mime}'.`);
  if (file.bytes.length === 0) return bad("The file is empty.");
  const { kind, maxBytes } = UPLOAD_TYPES[mime];
  if (file.bytes.length > maxBytes) return bad(`The file has ${file.bytes.length} bytes. The limit for ${kind} files of the type ${mime} is ${maxBytes}.`);
  // A copy: the part is a view that keeps the full request in memory.
  return { status: 200, json: { id: ctx.addMedia(Buffer.from(file.bytes), mime, true).id } };
}

/** The outer part of a webhook in the Meta format. */
export function envelope(ctx: ProviderContext, value: Record<string, unknown>) {
  const { cfg } = ctx;
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: cfg.businessAccountId,
        changes: [
          {
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: cfg.displayNumber, phone_number_id: cfg.phoneNumberId },
              ...value,
            },
            field: "messages",
          },
        ],
      },
    ],
  };
}

/**
 * A message of a contact in the Meta format. `e`: { id, contact, type, text, button, file, caption, filename,
 * voice, target, emoji, location, kind, quoted }.
 */
export function messageWire(ctx: ProviderContext, e: InboundEvent): Record<string, unknown> {
  const { cfg } = ctx;
  const wire: Record<string, unknown> = { from: e.contact.waId, id: e.id, timestamp: ctx.seconds(), type: e.type };
  if (e.type === "text") {
    wire.text = { body: e.text };
  } else if (e.type === "button") {
    wire.type = "interactive";
    const { id, title, description, list } = e.button!;
    wire.interactive = list ? { type: "list_reply", list_reply: { id, title, ...(description ? { description } : {}) } } : { type: "button_reply", button_reply: { id, title } };
    if (e.button!.contextId) wire.context = { from: cfg.displayNumber, id: e.button!.contextId };
  } else if (MEDIA_TYPES.includes(e.type)) {
    const part: Record<string, unknown> = { mime_type: e.file!.mime, sha256: e.file!.sha256, id: e.file!.id };
    if (e.caption) part.caption = e.caption;
    if (e.type === "document" && e.filename) part.filename = e.filename;
    if (e.type === "audio" && e.voice) part.voice = true;
    wire[e.type] = part;
  } else if (e.type === "reaction") {
    wire.reaction = { message_id: e.target!.id, ...(e.emoji ? { emoji: e.emoji } : {}) };
  } else if (e.type === "location") {
    wire.location = e.location;
  } else if (e.type === "unsupported") {
    wire.errors = [{ code: UNSUPPORTED.code, title: UNSUPPORTED.title, message: UNSUPPORTED.title, error_data: { details: UNSUPPORTED.details } }];
    wire.unsupported = { type: e.kind };
  }
  if (e.quoted) wire.context = { from: cfg.displayNumber, id: e.quoted.id };
  return wire;
}

/** A status of a message of the business in the Meta format. `reason`: the kind of failure. `bare`: no price part. */
export function statusWire(ctx: ProviderContext, { record, contact, status, reason, bare }: StatusInput) {
  return {
    id: record.id,
    status,
    timestamp: ctx.seconds(),
    recipient_id: contact.waId,
    ...(record.callbackData ? { biz_opaque_callback_data: record.callbackData } : {}),
    ...(bare ? {} : status === "failed" ? { errors: [statusError(reason!)] } : status === "read" ? {} : { pricing: ctx.pricingOf(record) }),
  };
}

/**
 * `options`:
 * - name, label: the key and the name of the provider.
 * - uploads: true when the app can upload a file with `POST /<phone number id>/media`. A message with a media id
 *   that does not exist is then an error. With no upload here, the app can have the id from a different place.
 * - route(path, ctx): the parts of a request path of this provider, `{ version, parts }`, or null when the path
 *   is not of this provider. `parts` is the path after the version, for example ["<phone number id>", "messages"].
 * - authorized(req): true when the request has the key of the app in the form of this provider.
 * - unauthorized(): the answer `{ status, json }` to a request with no key.
 * - sign(ctx, body, extra): the headers that sign a webhook. Default: X-Hub-Signature-256 with the app secret.
 * - mediaFields(ctx, req, file, until): the address part of the answer of `GET /<media id>`: `{ url, ... }`.
 * - closedWindow(ctx): the answer `{ status, json }` to a message outside of the window, for a provider that
 *   refuses the request itself. Meta accepts the request and sends a failed status later.
 * - unsupported(method, path): the answer to a request that the sandbox does not know.
 * - onSent(ctx, record, body): runs after each accepted message.
 * - routes(ctx, http): more routes. Gives true when it answered.
 * - lines(ctx, port): the lines of the start text that say how the app connects.
 * - overrides: functions that replace those of the provider object, for example `inbound`, `status`, `request`.
 */
export function metaProvider(options: MetaProviderOptions = {}): MetaProvider {
  const route = options.route ?? ((path: string) => {
    const graph = /^\/(v\d+\.\d+)\/(.+)$/.exec(path);
    return graph ? { version: graph[1], parts: graph[2].split("/") } : null;
  });
  const authorized = options.authorized ?? ((req: IncomingMessage) => /^Bearer \S+/.test(req.headers.authorization ?? ""));
  const unauthorized = options.unauthorized ?? (() => graphError(401, 190, "Invalid OAuth access token - Cannot parse access token"));
  const sign = options.sign ?? ((ctx: ProviderContext, body: string) => ({ "x-hub-signature-256": `sha256=${createHmac("sha256", ctx.cfg.appSecret).update(body).digest("hex")}` }));
  const from = (contact: Contact) => [{ profile: { name: contact.name }, wa_id: contact.waId }];

  /** One send request of the app: `POST /<phone number id>/messages`. Gives `{ status, json }`. */
  function send(ctx: ProviderContext, phoneNumberId: string, body: Json, version?: string | null): GraphReply {
    const { cfg } = ctx;
    if (phoneNumberId !== cfg.phoneNumberId) {
      return graphError(400, 100, `Unsupported post request. Object with ID '${phoneNumberId}' does not exist.`);
    }
    if (!body || typeof body !== "object" || body.messaging_product !== "whatsapp") {
      return graphError(400, 100, "(#100) The parameter messaging_product is required.");
    }

    // Mark as read, with or without the typing indicator.
    if (body.status === "read") {
      if (!ctx.businessReads(body.message_id, Boolean(body.typing_indicator))) return graphError(400, 100, "(#100) Invalid parameter", "The message_id is not a received message.");
      return { status: 200, json: { success: true } };
    }

    const to = ctx.digits(body.to);
    if (!to) return graphError(400, 100, "(#100) The parameter to is required.");
    if (to.length < LIMITS.numberMin || to.length > LIMITS.numberMax) return graphError(400, 100, "(#100) Invalid parameter", `to is not a phone number. A number has ${LIMITS.numberMin} to ${LIMITS.numberMax} digits, with the country code.`);
    const { warnings, broken } = check(body);
    if (cfg.strict && broken.length > 0) return graphError(400, 100, "(#100) Invalid parameter", `${broken[0].field}: ${broken[0].message}`);
    const type = String(body.type ?? "text");
    const record = ctx.newRecord(type);
    if (typeof body.biz_opaque_callback_data === "string" && body.biz_opaque_callback_data) record.callbackData = body.biz_opaque_callback_data;
    let kind: MessageKind = "text";

    if (type === "text") {
      const text = body.text?.body;
      if (typeof text !== "string" || !text) return graphError(400, 100, "(#100) Invalid parameter", "text.body is required.");
      if (text.length > LIMITS.textBody) return graphError(400, 100, "(#100) Invalid parameter", `text.body has more than ${LIMITS.textBody} characters.`);
      record.text = text;
      record.preview = body.text.preview_url === true;
    } else if (type === "interactive") {
      kind = "interactive";
      const it = body.interactive ?? {};
      const text = it.body?.text;
      if (typeof text !== "string" || !text) return graphError(400, 100, "(#100) Invalid parameter", "interactive.body.text is required.");
      record.text = text;
      if (it.header?.type === "text" && it.header.text) record.header = String(it.header.text);
      if (it.footer?.text) record.footer = String(it.footer.text);
      if (it.type === "button") {
        const buttons = Array.isArray(it.action?.buttons) ? it.action.buttons : [];
        if (buttons.length < 1 || buttons.length > LIMITS.buttons) return graphError(400, 100, "(#100) Invalid parameter", `A button message has 1 to ${LIMITS.buttons} buttons.`);
        record.buttons = [];
        for (const b of buttons) {
          const id = b?.reply?.id;
          const title = b?.reply?.title;
          if (b?.type !== "reply" || typeof id !== "string" || typeof title !== "string" || !title) return graphError(400, 100, "(#100) Invalid parameter", "Each button needs type reply, reply.id and reply.title.");
          if (title.length > LIMITS.buttonTitle) return graphError(400, 100, "(#100) Invalid parameter", `A button title has ${LIMITS.buttonTitle} characters at most.`);
          record.buttons.push({ id, title });
        }
      } else if (it.type === "cta_url") {
        const p = it.action?.parameters ?? {};
        if (it.action?.name !== "cta_url" || typeof p.display_text !== "string" || typeof p.url !== "string") return graphError(400, 100, "(#100) Invalid parameter", "A cta_url message needs action.name, parameters.display_text and parameters.url.");
        record.link = { label: p.display_text, url: p.url };
      } else if (it.type === "list") {
        const label = it.action?.button;
        const sections = Array.isArray(it.action?.sections) ? it.action.sections : [];
        if (typeof label !== "string" || !label) return graphError(400, 100, "(#100) Invalid parameter", "A list message needs action.button, the text of the button that opens the list.");
        if (sections.length < 1 || sections.length > LIMITS.listSections) return graphError(400, 100, "(#100) Invalid parameter", `A list message has 1 to ${LIMITS.listSections} sections.`);
        record.list = { button: label };
        record.buttons = [];
        for (const s of sections) {
          if (!Array.isArray(s?.rows) || s.rows.length < 1) return graphError(400, 100, "(#100) Invalid parameter", "Each section of a list needs one row or more.");
          for (const row of s.rows) {
            if (typeof row?.id !== "string" || !row.id || typeof row.title !== "string" || !row.title) return graphError(400, 100, "(#100) Invalid parameter", "Each row of a list needs id and title.");
            if (row.description !== undefined && typeof row.description !== "string") return graphError(400, 100, "(#100) Invalid parameter", "The description of a row is a text.");
            record.buttons.push({ id: row.id, title: row.title, list: true, ...(row.description ? { description: row.description } : {}), ...(typeof s.title === "string" && s.title ? { section: s.title } : {}) });
          }
        }
        if (record.buttons.length > LIMITS.listRows) return graphError(400, 100, "(#100) Invalid parameter", `A list message has ${LIMITS.listRows} rows at most, in all sections together.`);
      } else {
        return graphError(400, 100, "(#100) Invalid parameter", `wa-cloud-simulator does not support interactive type '${it.type}'.`);
      }
    } else if (MEDIA_TYPES.includes(type)) {
      kind = "media";
      const part = body[type] ?? {};
      if (typeof part.link !== "string" && typeof part.id !== "string") return graphError(400, 100, "(#100) Invalid parameter", `${type}.link or ${type}.id is required.`);
      record.media = { url: part.link ?? `/media/${part.id}`, mime: type };
      if (typeof part.link !== "string") {
        const file = liveMedia(ctx, part.id);
        if (!file && options.uploads) return graphError(BAD_MEDIA_ID.status, BAD_MEDIA_ID.code, BAD_MEDIA_ID.message, `${type}.id: '${part.id}' is not a media id of this sandbox, or it is too old. Upload the file with POST /<phone number id>/media.`);
        if (file) {
          record.media = { id: file.id, url: `/media/${file.id}`, mime: file.mime };
          if (UPLOAD_TYPES[file.mime]?.kind !== type) warnings.push({ field: `${type}.id`, message: `The file has the type ${file.mime}, which is not in the documents for this kind of message. Meta can fail the message with error 131053.` });
        }
      }
      if (type === "document" && typeof part.filename === "string" && part.filename) record.media.filename = part.filename;
      if (part.caption) record.text = String(part.caption);
    } else if (type === "template") {
      kind = "template";
      const t = body.template ?? {};
      if (typeof t.name !== "string" || typeof t.language?.code !== "string") return graphError(400, 100, "(#100) Invalid parameter", "template.name and template.language.code are required.");
      record.template = {
        name: t.name,
        language: t.language.code,
        params: (Array.isArray(t.components) ? t.components : []).flatMap((c: Json) => (Array.isArray(c?.parameters) ? c.parameters.map((p: Json) => ({ component: c.type, value: p?.text ?? p?.type })) : [])),
      };
    } else if (type === "location") {
      kind = "other";
      const latitude = Number(body.location?.latitude), longitude = Number(body.location?.longitude);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return graphError(400, 100, "(#100) Invalid parameter", "location.latitude and location.longitude are required.");
      record.location = { latitude, longitude, ...(body.location.name ? { name: String(body.location.name) } : {}), ...(body.location.address ? { address: String(body.location.address) } : {}) };
    } else if (type === "reaction") {
      // A reaction changes a message of the contact. It is not a new row of the chat. Only the sent status follows it.
      if (!ctx.businessReacts(to, body.reaction?.message_id, body.reaction?.emoji, record)) return graphError(400, 100, "(#100) Invalid parameter", "reaction.message_id is not a message of this contact.");
      return { status: 200, json: { messaging_product: "whatsapp", contacts: [{ input: String(body.to), wa_id: to }], messages: [{ id: record.id }] } };
    } else {
      return graphError(400, 100, "(#100) Invalid parameter", `wa-cloud-simulator does not support message type '${type}'.`);
    }

    const closed = options.closedWindow && type !== "template" && !ctx.windowOpen(to);
    ctx.businessMessage({ to, record, kind, template: type === "template", quoteId: body.context?.message_id, warnings, version, quiet: Boolean(closed) });
    options.onSent?.(ctx, record, body);
    if (closed) return options.closedWindow!(ctx);
    return { status: 200, json: { messaging_product: "whatsapp", contacts: [{ input: String(body.to), wa_id: to }], messages: [{ id: record.id }] } };
  }

  return {
    name: options.name ?? "meta",
    label: options.label ?? "Meta Cloud API",
    docs: options.docs ?? "https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform",
    send,

    /** A new message id. */
    messageId: (ctx) => `wamid.SIM${String(ctx.nextSeq()).padStart(6, "0")}${randomBytes(9).toString("base64url")}`,

    /** The text that the page shows on a message that did not arrive. */
    failText(ctx, reason) {
      if (reason === "outside") return `131047: more than ${ctx.cfg.windowHours} hours since the last message of the contact. Only a template is possible.`;
      return `131026: ${reason === "noAccount" ? "the number has no WhatsApp account" : "the contact blocked the business"}. Meta gives the same error for the two causes.`;
    },

    /**
     * The webhook for a message of a contact. `e`: { id, contact, type, text, button, file, caption, filename,
     * voice, target, emoji, location, kind, quoted }.
     */
    inbound(ctx, e) {
      return envelope(ctx, { contacts: from(e.contact), messages: [messageWire(ctx, e)] });
    },

    /** The webhook for a message that the contact deleted for all. */
    revoke(ctx, { id, contact, record }) {
      const wire = { from: contact.waId, id, timestamp: ctx.seconds(), type: "revoke", revoke: { original_message_id: record.id } };
      return envelope(ctx, { contacts: from(contact), messages: [wire] });
    },

    /** The webhook for a status of a message of the business. `reason`: the kind of failure. `bare`: no price part. */
    status(ctx, { record, contact, status, reason, bare }) {
      return envelope(ctx, { statuses: [statusWire(ctx, { record, contact, status, reason, bare })] });
    },

    /** The HTTP request that carries one webhook. */
    request(ctx, kind, payload, extra) {
      const body = JSON.stringify(payload);
      return { url: ctx.cfg.webhookUrl, headers: { "content-type": "application/json", "user-agent": "wa-cloud-simulator", ...ctx.cfg.webhookHeaders, ...sign(ctx, body, extra, kind) }, body };
    },

    /** Meta accepts only the status 200 as a success. */
    accepted: (status) => status === 200,

    /** The requests of the app under test. Gives true when the path is of this provider. */
    async handle(ctx, http) {
      const { req, res, method, path } = http;
      if (await options.routes?.(ctx, http)) return true;
      const found = route(path, ctx, req);
      if (!found) return false;
      const reply = (out: GraphReply) => { ctx.send(res, out.status, out.json); return true; };
      if (!authorized(req)) return reply(unauthorized());
      const { parts, version } = found;
      if (method === "POST" && parts.length === 2 && parts[1] === "messages") {
        let body: Json;
        try {
          body = await ctx.jsonBody(req);
        } catch {
          return reply(graphError(400, 100, "(#100) The request body is not valid JSON."));
        }
        const fault = ctx.requestFault();
        if (fault) {
          const f = REQUEST_ERRORS[fault];
          return reply(graphError(f.status, f.code, f.message, f.details));
        }
        return reply(send(ctx, parts[0], body, version));
      }
      if (options.uploads && method === "POST" && parts.length === 2 && parts[1] === "media") return reply(await upload(ctx, req, parts[0]));
      if (parts.length === 2 && parts[1] === "subscribed_apps") {
        if (method === "GET") return reply({ status: 200, json: { data: [{ whatsapp_business_api_data: { id: "300000000000001", name: "wa-cloud-simulator", link: "http://localhost/" } }] } });
        if (method === "POST") return reply({ status: 200, json: { success: true } });
      }
      if (method === "GET" && parts.length === 1 && /^\d+$/.test(parts[0])) {
        const file = liveMedia(ctx, parts[0]);
        if (!file) return reply(graphError(400, 100, `Unsupported get request. Object with ID '${parts[0]}' does not exist.`));
        const until = ctx.now() + LIMITS.mediaUrlSeconds * 1000;
        const address = options.mediaFields?.(ctx, req, file, until) ?? { url: `http://${req.headers.host}/media/${file.id}?until=${until}` };
        return reply({ status: 200, json: { mime_type: file.mime, sha256: file.sha256, file_size: file.bytes.length, id: file.id, messaging_product: "whatsapp", ...address } });
      }
      return reply(options.unsupported?.(method, path) ?? graphError(400, 100, `wa-cloud-simulator does not support ${method} ${path}.`));
    },

    /** The lines of the start text that say how the app connects. */
    lines: options.lines ?? ((ctx, port) => [
      ["Graph API base", `http://localhost:${port}`],
      ["Webhooks go to", ctx.cfg.webhookUrl],
      ["Signature", ctx.cfg.appSecret ? "on" : "OFF: set --app-secret to the app secret of your app"],
      ["Business line", `+${ctx.cfg.displayNumber} (phone number id ${ctx.cfg.phoneNumberId})`],
    ]),
    ...options.overrides,
  };
}
