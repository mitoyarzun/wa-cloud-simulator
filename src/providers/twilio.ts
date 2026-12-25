// Twilio Programmable Messaging for WhatsApp: the REST API of the app, and the webhooks to it.
// Twilio has its own format: form bodies, Basic auth, TwiML answers, and Content templates in place of
// interactive messages. The facts come from the Twilio documents, the source of twilio-node and
// twilio-python, and public logs of real webhooks. docs/COVERAGE.md has the sources and the weak points.

import { createHmac, randomBytes } from "node:crypto";

import type { Contact, InboundEvent, Json, MediaFile, MessageKind, MessageRecord, Provider, ProviderContext, Reply, StatusReason, Warning } from "../types.js";

/** The parameters of a form body. A name that comes more than one time has a list. */
type Params = Record<string, string | string[] | undefined>;

/** What the app sent with one message. */
interface SentInfo {
  statusCallback: string | undefined;
  from: string | null;
  to: string;
  service: string | null;
  body: string;
  reply: boolean;
  template: boolean;
  /** The status of the REST answer, before the answer goes out. Then null. */
  fresh: string | null;
}

/** A Content template that the app made. */
interface Content {
  sid: string;
  friendly_name: unknown;
  language: string;
  variables: Record<string, unknown>;
  /** The kinds of content, from the request of the app. */
  types: Json;
  date: string;
  approval?: { name: string; category: string };
}

export interface TwimlMessage {
  body: string;
  media: string[];
  to: string | undefined;
  statusCallback: string | undefined;
}

const API = "2010-04-01";
const URL_OF = Symbol("url");
const KEEP = 5000;

/** The messages of the errors. Twilio documents the code and the title; the exact text of each answer is not public. */
const ERRORS: Record<number, string> = {
  20003: "Authentication Error - No credentials provided",
  20404: "The requested resource was not found",
  20429: "Too many requests",
  20500: "Internal Server Error",
  21211: "Invalid 'To' Phone Number",
  21602: "Message body is required",
  21603: "A 'From' or 'MessagingServiceSid' parameter is required to send a message",
  21604: "The destination 'To' phone number is required to send an SMS",
  21617: "The concatenated message body exceeds the 1600 character limit",
  21656: "The ContentVariables Parameter is invalid",
  21910: "Invalid 'From' and 'To' pair. 'From' and 'To' should be of the same channel",
};
/** The errors that arrive in a status callback. */
const STATUS_ERRORS: Record<StatusReason, { code: number; text: string }> = {
  outsideWindow: { code: 63016, text: "Outside messaging window. For WhatsApp, use a Message Template instead" },
  undeliverable: { code: 63024, text: "Invalid message recipient" },
};

const sid = (prefix: string) => `${prefix}${randomBytes(16).toString("hex")}`;
const address = (number: string) => `whatsapp:+${number}`;
/** The date form of the 2010 API: RFC 2822 in GMT. */
const rfc2822 = (ms: number) => new Date(ms).toUTCString().replace("GMT", "+0000");
const mediaSid = (file: MediaFile) => `ME${String(file.id).padStart(32, "0")}`;

/**
 * The signature of a webhook: the address, then each parameter name and value in the order of the sorted
 * names, HMAC-SHA1 with the Auth Token, in Base64. The same steps as getExpectedTwilioSignature of twilio-node.
 */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params).sort().reduce((text, name) => text + name + params[name], url);
  return createHmac("sha1", authToken).update(Buffer.from(data, "utf-8")).digest("base64");
}

/** The text of an XML node, with its entities and CDATA parts read. */
function xmlText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;"))
    .replace(/<[^>]+>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")
    .trim();
}

/**
 * Reads a TwiML answer. Gives `{ messages: [{ body, media, to, statusCallback }], problem }`.
 * Element names are case-sensitive, as in Twilio.
 */
export function parseTwiml(xml: string): { messages: TwimlMessage[]; problem?: string } {
  const response = /<Response\b[^>]*>([\s\S]*)<\/Response>/.exec(xml);
  if (!response) return /<Response\b[^>]*\/>/.test(xml) ? { messages: [] } : { messages: [], problem: "The answer has no <Response> element." };
  const messages: TwimlMessage[] = [];
  for (const [, attrs, inner] of response[1].matchAll(/<Message\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Message>)/g)) {
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(attrs)?.slice(2).find((v) => v !== undefined);
    const text = inner ?? "";
    const bodies = [...text.matchAll(/<Body\b[^>]*>([\s\S]*?)<\/Body>/g)].map((m) => xmlText(m[1]));
    const media = [...text.matchAll(/<Media\b[^>]*>([\s\S]*?)<\/Media>/g)].map((m) => xmlText(m[1]));
    // Text with no <Body> element is the body. Two <Body> elements are joined.
    const body = bodies.length > 0 ? bodies.join("") : xmlText(text.replace(/<Media\b[^>]*>[\s\S]*?<\/Media>/g, ""));
    // For WhatsApp, the `action` attribute is the address of the status callbacks.
    const to = attr("to");
    messages.push({ body, media, to: to ? xmlText(to) : undefined, statusCallback: xmlText(attr("action") ?? attr("statusCallback") ?? "") || undefined });
  }
  const problem = /<Redirect\b/.test(response[1]) ? "wa-cloud-simulator does not follow <Redirect>." : undefined;
  return { messages, problem };
}

/** The kind of a media file, from the end of its address. Twilio reads the content type of the file itself. */
function kindOf(url: string): string {
  const ext = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(url)?.[1]?.toLowerCase() ?? "";
  if (["jpg", "jpeg", "png", "gif", "webp"].includes(ext)) return "image";
  if (["mp4", "3gp", "mov"].includes(ext)) return "video";
  if (["mp3", "ogg", "opus", "wav", "amr", "m4a", "aac"].includes(ext)) return "audio";
  return ext ? "document" : "image";
}

export function twilioProvider(): Provider {
  /** What the app sent with each message: the address of its status callbacks, the sender, the service. */
  const sent = new Map<string, SentInfo>();
  /** The Content templates that the app made. They stay in memory only. */
  const contents = new Map<string, Content>();
  const keep = <V>(map: Map<string, V>, id: string, value: V) => {
    map.set(id, value);
    while (map.size > KEEP) map.delete(map.keys().next().value!);
  };
  /** The Account SID of the last request of the app, so that the webhooks have the same one. */
  let account: string | null = null;
  const accountSid = (ctx: ProviderContext) => account ?? ctx.cfg.accountSid;
  const senderSid = "XE00000000000000000000000000000001";

  const fail = (status: number, code: number, message = ERRORS[code]) => ({ status, json: { code, message, more_info: `https://www.twilio.com/docs/errors/${code}`, status }, headers: { "x-twilio-error-code": String(code) } });

  /** The Message resource of the REST API. */
  function resource(ctx: ProviderContext, record: MessageRecord, contact: Contact) {
    const info: Partial<SentInfo> = sent.get(record.id) ?? {};
    const out = record.dir === "out";
    const acc = accountSid(ctx);
    // The answer to the send request has no failure: Twilio accepts the message, and the channel refuses it later.
    const failure = out && !info.fresh && record.status === "failed" ? STATUS_ERRORS[/^63016/.test(record.error ?? "") ? "outsideWindow" : "undeliverable"] : null;
    const date = rfc2822(record.at);
    return {
      account_sid: acc,
      api_version: API,
      body: info.body ?? record.text ?? "",
      date_created: date,
      date_sent: date,
      date_updated: date,
      direction: out ? (info.reply ? "outbound-reply" : "outbound-api") : "inbound",
      error_code: failure?.code ?? null,
      error_message: failure?.text ?? null,
      from: out ? (info.from === undefined ? address(ctx.cfg.displayNumber) : info.from) : address(contact.waId),
      num_media: record.media ? "1" : "0",
      num_segments: "1",
      price: null,
      price_unit: null,
      messaging_service_sid: info.service ?? null,
      sid: record.id,
      status: out ? info.fresh || record.status : "received",
      subresource_uris: { media: `/${API}/Accounts/${acc}/Messages/${record.id}/Media.json` },
      to: out ? info.to ?? address(contact.waId) : address(ctx.cfg.displayNumber),
      uri: `/${API}/Accounts/${acc}/Messages/${record.id}.json`,
    };
  }
  const find = (ctx: ProviderContext, id: string) => {
    for (const contact of ctx.contacts()) {
      const record = contact.messages.find((m) => m.id === id);
      if (record) return { contact, record };
    }
    return null;
  };

  /** Puts the variables into a text of a Content template. */
  const fill = (text: unknown, vars: Record<string, unknown>) => String(text ?? "").replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (_, name: string) => String(vars[name] ?? ""));

  /** Fills `record` from a Content template. Gives the counter of the contact, and false for a kind that cannot go outside of the window. */
  function fromContent(record: MessageRecord, content: Content, given: Record<string, unknown>): { kind: MessageKind; window: boolean } {
    const vars = { ...content.variables, ...given };
    const types = content.types ?? {};
    const pick = ["twilio/quick-reply", "twilio/list-picker", "twilio/call-to-action", "whatsapp/card", "twilio/card", "twilio/media", "twilio/location", "twilio/text"].find((key) => types[key]);
    const t = types[pick as string] ?? {};
    record.content = { sid: content.sid, type: pick ?? Object.keys(types)[0] ?? "" };
    if (pick === "twilio/location") {
      record.type = "location";
      record.location = { latitude: Number(t.latitude), longitude: Number(t.longitude), ...(t.label ? { name: fill(t.label, vars) } : {}), ...(t.address ? { address: fill(t.address, vars) } : {}) };
      return { kind: "other", window: true };
    }
    record.text = fill(t.body ?? t.title ?? "", vars);
    if (t.header_text) record.header = fill(t.header_text, vars);
    if (t.footer ?? t.subtitle) record.footer = fill(t.footer ?? t.subtitle, vars);
    if (Array.isArray(t.media) && t.media[0]) record.media = { url: fill(t.media[0], vars), mime: kindOf(fill(t.media[0], vars)) };
    if (pick === "twilio/list-picker") {
      record.type = "interactive";
      record.buttons = (Array.isArray(t.items) ? t.items : []).map((item: Json) => ({ id: String(item.id), title: fill(item.item, vars), list: true }));
      return { kind: "interactive", window: true };
    }
    const actions = Array.isArray(t.actions) ? t.actions : [];
    const replies = actions.filter((a: Json) => (a.type ?? "QUICK_REPLY") === "QUICK_REPLY");
    const link = actions.find((a: Json) => a.type === "URL");
    if (replies.length > 0) record.buttons = replies.map((a: Json) => ({ id: String(a.id ?? a.title), title: fill(a.title, vars) }));
    if (link) record.link = { label: fill(link.title, vars), url: fill(link.url, vars) };
    record.type = record.buttons || record.link ? "interactive" : record.media ? kindOf(record.media.url) : "text";
    return { kind: record.buttons || record.link ? "interactive" : record.media ? "media" : "text", window: false };
  }

  /** One message of the business: from the REST API, or from a TwiML answer. Gives `{ status, json }`. */
  function create(ctx: ProviderContext, p: Params, extra: { reply?: boolean; statusCallback?: string } = {}) {
    const one = (name: string): string | undefined => (Array.isArray(p[name]) ? p[name][0] : p[name]);
    const to = String(one("To") ?? "");
    if (!to) return fail(400, 21604);
    const from = one("From"), service = one("MessagingServiceSid");
    if (!from && !service) return fail(400, 21603);
    const body = String(one("Body") ?? "");
    const mediaUrls = [p.MediaUrl ?? []].flat().map(String).filter(Boolean);
    const contentSid = one("ContentSid");
    const geo = /^geo:(-?[\d.]+),(-?[\d.]+)(?:\|(.*))?$/.exec(String([p.PersistentAction ?? []].flat()[0] ?? ""));
    if (!body && mediaUrls.length === 0 && !contentSid) return fail(400, 21602);
    if (!/^whatsapp:/i.test(to)) return fail(400, 21910);
    const number = ctx.digits(to);
    if (number.length < 7 || number.length > 15) return fail(400, 21211);
    if (body.length > 1600) return fail(400, 21617);
    let vars: Record<string, unknown> = {};
    const rawVars = one("ContentVariables");
    if (rawVars !== undefined) {
      try {
        vars = JSON.parse(rawVars);
        if (!vars || typeof vars !== "object" || Array.isArray(vars)) throw new Error("not an object");
      } catch {
        return fail(400, 21656);
      }
    }

    const record = ctx.newRecord("text", { media: mediaUrls.length > 0 });
    let kind: MessageKind = "text", template = false, warnings: Warning[] | undefined;
    if (contentSid) {
      const content = contents.get(contentSid);
      if (content) {
        const made = fromContent(record, content, vars);
        kind = made.kind;
        // A list and a location cannot go outside of the window. Each other kind is a template there.
        template = !made.window;
      } else {
        // A template that the app made at Twilio. The sandbox does not know its text.
        record.type = "template";
        record.template = { name: String(contentSid), language: "", params: Object.entries(vars).map(([key, value]) => ({ component: key, value: String(value) })) };
        kind = "template";
        template = true;
      }
    } else if (geo) {
      record.type = "location";
      record.location = { latitude: Number(geo[1]), longitude: Number(geo[2]), ...(geo[3] ? { name: geo[3] } : {}) };
      kind = "other";
    } else if (mediaUrls.length > 0) {
      record.type = kindOf(mediaUrls[0]);
      record.media = { url: mediaUrls[0], mime: record.type };
      if (body) record.text = body;
      kind = "media";
      if (mediaUrls.length > 1) warnings = [{ field: "MediaUrl", message: `${mediaUrls.length} values. WhatsApp has one media file for each message. The sandbox shows the first one.` }];
    } else {
      record.text = body;
    }

    const info: SentInfo = {
      statusCallback: one("StatusCallback") ?? extra.statusCallback,
      from: from ?? null,
      to,
      service: service ?? null,
      body: contentSid ? "" : body,
      reply: Boolean(extra.reply),
      template: Boolean(contentSid),
      // The first status of the REST answer. No status callback has it.
      fresh: service && !from ? "accepted" : "queued",
    };
    keep(sent, record.id, info);
    const { contact } = ctx.businessMessage({ to: number, record, kind, template, warnings });
    const json = resource(ctx, record, contact);
    info.fresh = null;
    return { status: 201, json };
  }

  /** The parameters that each webhook for a message of a contact has, in the order of a real request. */
  function inboundParams(ctx: ProviderContext, e: InboundEvent, more: { MessageType?: string; Body?: string; extra?: Record<string, string> }): Record<string, string> {
    const { contact } = e;
    return {
      SmsMessageSid: e.id,
      NumMedia: e.file ? "1" : "0",
      ProfileName: contact.name,
      ...(more.MessageType ? { MessageType: more.MessageType } : {}),
      SmsSid: e.id,
      WaId: contact.waId,
      SmsStatus: "received",
      Body: more.Body ?? "",
      To: address(ctx.cfg.displayNumber),
      NumSegments: "1",
      ReferralNumMedia: "0",
      MessageSid: e.id,
      AccountSid: accountSid(ctx),
      ChannelMetadata: JSON.stringify({ type: "whatsapp", data: { context: { ProfileName: contact.name, WaId: contact.waId } } }),
      From: address(contact.waId),
      ApiVersion: API,
      ...more.extra,
    };
  }
  const at = (params: Record<string, string>, url: string) => Object.defineProperty(params, URL_OF, { value: url });

  return {
    name: "twilio",
    label: "Twilio",
    docs: "https://www.twilio.com/docs/whatsapp/api",

    /** SM and 32 hexadecimal digits. A message with media has the prefix MM. */
    messageId: (ctx, hint) => sid(hint?.media ? "MM" : "SM"),

    failText(ctx, reason) {
      if (reason === "outside") return `63016: more than ${ctx.cfg.windowHours} hours since the last message of the contact. Only a Content template is possible.`;
      return `63024: ${reason === "noAccount" ? "the number has no WhatsApp account" : "the contact blocked the business"}.`;
    },

    inbound(ctx, e) {
      const replied = (record: string) => ({ OriginalRepliedMessageSender: address(ctx.cfg.displayNumber), OriginalRepliedMessageSid: record });
      const quote = e.quoted ? replied(e.quoted.id) : {};
      let params: Record<string, string>;
      if (e.type === "text") {
        params = inboundParams(ctx, e, { MessageType: "text", Body: e.text, extra: quote });
      } else if (e.type === "button") {
        const button = e.button!;
        const source = button.contextId ? find(ctx, button.contextId)?.record : null;
        const list = source?.buttons?.find((b) => b.id === button.id)?.list;
        params = inboundParams(ctx, e, {
          MessageType: list ? "interactive" : "button",
          Body: button.title,
          extra: { ...(list ? { ListId: button.id, ListTitle: button.title } : { ButtonText: button.title, ButtonPayload: button.id }), ...(button.contextId ? replied(button.contextId) : {}) },
        });
      } else if (e.file) {
        const url = `${ctx.origin()}/${API}/Accounts/${accountSid(ctx)}/Messages/${e.id}/Media/${mediaSid(e.file)}`;
        params = inboundParams(ctx, e, { MessageType: e.type, Body: e.caption ?? "", extra: { MediaContentType0: e.file.mime, MediaUrl0: url, ...quote } });
      } else if (e.type === "location") {
        params = inboundParams(ctx, e, {
          MessageType: "location",
          extra: { Latitude: String(e.location!.latitude), Longitude: String(e.location!.longitude), ...(e.location!.address ? { Address: e.location!.address } : {}), ...(e.location!.name ? { Label: e.location!.name } : {}), ...quote },
        });
      } else if (e.type === "unsupported") {
        // A message with no content that Twilio can pass on: an empty body and no other parameter.
        params = inboundParams(ctx, e, {});
      } else {
        throw new Error(`Twilio has no webhook for a ${e.type} of a contact.`);
      }
      return at(params, ctx.cfg.webhookUrl);
    },

    /** A status callback. Twilio sends one only when the message or the sender has an address for it. */
    status(ctx, { record, contact, status, reason }) {
      const info: Partial<SentInfo> = sent.get(record.id) ?? {};
      const url = info.statusCallback || ctx.cfg.statusUrl;
      if (!url) return null;
      const error = status === "failed" ? (reason ? STATUS_ERRORS[reason] : undefined) ?? STATUS_ERRORS.undeliverable : null;
      return at({
        ...(error ? { ErrorCode: String(error.code), ErrorMessage: error.text } : {}),
        ChannelPrefix: "whatsapp",
        ...(info.service ? { MessagingServiceSid: info.service } : {}),
        ApiVersion: API,
        MessageStatus: status,
        SmsSid: record.id,
        SmsStatus: status,
        ChannelInstallSid: senderSid,
        To: info.to ?? address(contact.waId),
        From: info.from ?? address(ctx.cfg.displayNumber),
        MessageSid: record.id,
        AccountSid: accountSid(ctx),
        ...(status === "sent" ? { StructuredMessage: info.template ? "true" : "false" } : {}),
        // Twilio hides the last four digits.
        ChannelToAddress: `+${contact.waId.slice(0, -4)}XXXX`,
      }, url);
    },

    request(ctx, kind, payload, extra) {
      const url = String(payload[URL_OF] ?? ctx.cfg.webhookUrl).replace(/#.*$/, "");
      // The app can check the signature with its public address, and not with the address that the sandbox posts to.
      const parsed = new URL(url);
      const signed = ctx.cfg.signBase ? `${ctx.cfg.signBase}${parsed.pathname}${parsed.search}` : url;
      return {
        url,
        headers: {
          "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
          "user-agent": "wa-cloud-simulator",
          "x-twilio-signature": twilioSignature(ctx.cfg.appSecret, signed, payload),
          "i-twilio-idempotency-token": extra?.deliveryId ?? sid(""),
          "x-home-region": "us1",
        },
        body: new URLSearchParams(payload).toString(),
      };
    },

    /** Each 2xx status is a success. A different status is error 11200 at Twilio. */
    accepted: (status) => status >= 200 && status < 300,

    /** The answer of the app to a message of a contact can be its next message: TwiML, or plain text. */
    async answer(ctx, kind, res, extra) {
      const text = (await res.text()).trim();
      if (kind !== "message" || !text || !extra.contact) return null;
      const type = String(res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      const reply = (p: Params, more?: { statusCallback?: string }) => create(ctx, { To: address(extra.contact!.waId), From: address(ctx.cfg.displayNumber), ...p }, { reply: true, ...more });
      if (type === "text/plain") {
        // Twilio sends a plain text answer to the contact as a message. An answer of "OK" is a common error.
        reply({ Body: text });
        return null;
      }
      if (!["text/xml", "application/xml", "text/html"].includes(type)) return `12300: the answer has the content type "${type || "none"}". Twilio reads TwiML (text/xml) or an empty answer. With a different type, Twilio probably sends no message and records an error.`;
      const { messages, problem } = parseTwiml(text);
      for (const m of messages) {
        if (!m.body && m.media.length === 0) continue;
        reply({ ...(m.to ? { To: m.to } : {}), ...(m.body ? { Body: m.body } : {}), ...(m.media.length > 0 ? { MediaUrl: m.media } : {}) }, { statusCallback: m.statusCallback });
      }
      return problem ?? null;
    },

    async handle(ctx, { req, res, url, path, method }) {
      const rest = new RegExp(`^/${API}(/.*)?$`).exec(path);
      const content = /^\/v[12]\/Content(?:\/(HX[0-9a-fA-F]{32}))?(\/ApprovalRequests(?:\/whatsapp)?)?$/.exec(path);
      const typing = /^\/v[23]\/Indicators\/Typing(?:\.json)?$/.exec(path);
      if (!rest && !content && !typing) return false;
      const reply = (out: Reply) => {
        res.writeHead(out.status, { "content-type": "application/json", "cache-control": "no-store", "twilio-request-id": sid("RQ"), ...out.headers });
        res.end(out.json === undefined ? "" : JSON.stringify(out.json));
        return true;
      };
      // Basic auth: the Account SID and the Auth Token, or an API key and its secret. The sandbox accepts each pair.
      if (!/^Basic \S+/.test(req.headers.authorization ?? "")) return reply({ ...fail(401, 20003), headers: { "x-twilio-error-code": "20003", "www-authenticate": 'Basic realm="Twilio API"' } });

      const form = async () => {
        const out: Record<string, string | string[]> = {};
        for (const [name, value] of new URLSearchParams((await ctx.readBody(req)).toString("utf8"))) out[name] = name in out ? [out[name], value].flat() : value;
        return out;
      };
      const fault = () => {
        const kind = ctx.requestFault();
        return kind ? (kind === "rateLimit" ? fail(429, 20429) : fail(500, 20500)) : null;
      };

      if (typing) {
        if (method !== "POST") return reply(fail(404, 20404, `The requested resource ${path} was not found`));
        // Version 3 has a JSON body, and version 2 has a form body.
        const type = String(req.headers["content-type"] ?? "");
        let body: Json;
        try {
          body = type.includes("json") ? await ctx.jsonBody(req) : await form();
        } catch {
          return reply(fail(400, 20001, "The request body is not valid JSON."));
        }
        if (String(body.channel ?? "").toLowerCase() !== "whatsapp") return reply(fail(400, 20001, "channel must be WHATSAPP"));
        // The indicator also marks the message as read.
        if (!ctx.businessReads(body.messageId, true)) return reply(fail(404, 20404, `The message ${body.messageId} was not found`));
        return reply({ status: 200, json: { success: true } });
      }

      if (content) {
        const [, id, approval] = content;
        const acc = accountSid(ctx);
        const base = `https://content.twilio.com/v1/Content`;
        const view = (c: Content) => ({ sid: c.sid, account_sid: acc, friendly_name: c.friendly_name ?? "", language: c.language, variables: c.variables ?? {}, types: c.types, url: `${base}/${c.sid}`, date_created: c.date, date_updated: c.date, links: { approval_create: `${base}/${c.sid}/ApprovalRequests/whatsapp`, approval_fetch: `${base}/${c.sid}/ApprovalRequests` } });
        const state = (c: Content) => ({ type: "whatsapp", name: c.approval?.name ?? "", category: c.approval?.category ?? "UTILITY", content_type: Object.keys(c.types)[0] ?? "", status: c.approval ? "approved" : "unsubmitted", rejection_reason: "", allow_category_change: true });
        if (!id) {
          if (method === "GET") {
            const list = [...contents.values()].map(view);
            return reply({ status: 200, json: { contents: list, meta: { page: 0, page_size: list.length, first_page_url: `${base}?PageSize=${list.length}&Page=0`, previous_page_url: null, url: `${base}?PageSize=${list.length}&Page=0`, next_page_url: null, key: "contents" } } });
          }
          if (method !== "POST") return reply(fail(404, 20404, `The requested resource ${path} was not found`));
          let body: Json;
          try {
            body = await ctx.jsonBody(req);
          } catch {
            return reply(fail(400, 20001, "The request body is not valid JSON."));
          }
          if (typeof body.language !== "string" || !body.types || typeof body.types !== "object") return reply(fail(400, 20001, "language and types are required"));
          const made: Content = { sid: sid("HX"), friendly_name: body.friendly_name, language: body.language, variables: body.variables ?? {}, types: body.types, date: new Date(ctx.now()).toISOString().replace(/\.\d+Z$/, "Z") };
          keep(contents, made.sid, made);
          return reply({ status: 201, json: view(made) });
        }
        const found = contents.get(id);
        if (!found) return reply(fail(404, 20404, `The requested resource ${path} was not found`));
        if (approval) {
          if (method === "GET") return reply({ status: 200, json: { sid: found.sid, account_sid: acc, whatsapp: state(found), url: `${base}/${found.sid}/ApprovalRequests` } });
          if (method === "POST") {
            let body: Json = {};
            try {
              body = await ctx.jsonBody(req);
            } catch {
              // No body: the default values.
            }
            // Twilio answers "received" and Meta decides later. The sandbox approves at once.
            found.approval = { name: String(body.name ?? ""), category: String(body.category ?? "UTILITY") };
            return reply({ status: 201, json: { category: found.approval.category, status: "received", rejection_reason: "", name: found.approval.name, content_type: Object.keys(found.types)[0] ?? "" } });
          }
        }
        if (method === "GET") return reply({ status: 200, json: view(found) });
        if (method === "DELETE") {
          contents.delete(id);
          return reply({ status: 204 });
        }
        return reply(fail(404, 20404, `The requested resource ${path} was not found`));
      }

      const parts = (rest?.[1] ?? "").split("/").filter(Boolean);
      const missing = () => reply(fail(404, 20404, `The requested resource ${path} was not found`));
      if (parts[0] !== "Accounts" || !/^AC[0-9a-fA-F]{32}$/.test(parts[1] ?? "")) return missing();
      account = parts[1];
      const tail = parts.slice(2);

      // Send a message.
      if (tail.length === 1 && tail[0] === "Messages.json" && method === "POST") {
        const params = await form();
        return reply(fault() ?? create(ctx, params));
      }
      // The list of the messages, the newest first.
      if (tail.length === 1 && tail[0] === "Messages.json" && method === "GET") {
        const all = ctx.contacts().flatMap((contact) => contact.messages.map((record) => ({ contact, record }))).sort((a, b) => b.record.at - a.record.at);
        const size = Math.max(1, Math.min(1000, Number(url.searchParams.get("PageSize")) || 50));
        const uri = `/${API}/Accounts/${account}/Messages.json?PageSize=${size}&Page=0`;
        const messages = all.slice(0, size).map(({ contact, record }) => resource(ctx, record, contact));
        return reply({ status: 200, json: { end: Math.max(0, messages.length - 1), first_page_uri: uri, next_page_uri: null, page: 0, page_size: size, previous_page_uri: null, messages, start: 0, uri } });
      }
      // One message.
      const one = /^((?:SM|MM)[0-9a-fA-F]{32})\.json$/.exec(tail[1] ?? "");
      if (tail.length === 2 && tail[0] === "Messages" && one && method === "GET") {
        const found = find(ctx, one[1]);
        return found ? reply({ status: 200, json: resource(ctx, found.record, found.contact) }) : missing();
      }
      // The media of a message of a contact: the bytes, or the facts with the end .json.
      if (tail[0] === "Messages" && /^(SM|MM)[0-9a-fA-F]{32}$/.test(tail[1] ?? "") && method === "GET" && (tail[2] === "Media" || tail[2] === "Media.json")) {
        const found = find(ctx, tail[1]);
        const file = found?.record.dir === "in" && found.record.media?.id ? ctx.getMedia(found.record.media.id) : null;
        const facts = (f: MediaFile) => ({ account_sid: account, content_type: f.mime, date_created: rfc2822(f.at), date_updated: rfc2822(f.at), parent_sid: tail[1], sid: mediaSid(f), uri: `/${API}/Accounts/${account}/Messages/${tail[1]}/Media/${mediaSid(f)}.json` });
        if (!found) return missing();
        if (tail[2] === "Media.json") {
          const uri = `/${API}/Accounts/${account}/Messages/${tail[1]}/Media.json`;
          return reply({ status: 200, json: { media_list: file ? [facts(file)] : [], first_page_uri: uri, next_page_uri: null, previous_page_uri: null, page: 0, page_size: 50, start: 0, end: 0, uri } });
        }
        const wanted = /^(ME[0-9a-fA-F]{32})(\.json)?$/.exec(tail[3] ?? "");
        if (!file || !wanted || wanted[1] !== mediaSid(file) || tail.length !== 4) return missing();
        if (wanted[2]) return reply({ status: 200, json: facts(file) });
        res.writeHead(200, { "content-type": file.mime, "content-length": file.bytes.length, "cache-control": "no-store" });
        res.end(file.bytes);
        return true;
      }
      return missing();
    },

    lines: (ctx, port) => [
      ["Provider", "Twilio"],
      ["API base", `http://localhost:${port}  (in place of https://api.twilio.com, content.twilio.com and messaging.twilio.com)`],
      ["Credentials", "each Account SID and Auth Token pass (Basic auth)"],
      ["Sender", address(ctx.cfg.displayNumber)],
      ["Webhooks go to", ctx.cfg.webhookUrl],
      ["Status callbacks", ctx.cfg.statusUrl || "to the StatusCallback of each message. Set --status-url for a default address"],
      ["Signature", ctx.cfg.appSecret ? `on: X-Twilio-Signature${ctx.cfg.signBase ? `, made with ${ctx.cfg.signBase}` : ""}` : "OFF: set --app-secret to the Auth Token of your app"],
    ],
  };
}
