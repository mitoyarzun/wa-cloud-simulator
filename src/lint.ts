// The request lint: warnings for a send request that the sandbox accepts, but that is wrong, risky or
// different from the documents. A warning does not stop the message.

import { LIMITS } from "./meta.js";
import type { Json, Warning } from "./types.js";

const TOP_FIELDS = new Set(["messaging_product", "recipient_type", "to", "type", "context", "biz_opaque_callback_data", "status", "message_id", "typing_indicator",
  "text", "interactive", "image", "video", "audio", "document", "sticker", "template", "reaction", "location", "contacts"]);
const URL_IN_TEXT = /https?:\/\/\S+/i;

/** `body` is the JSON of `POST /<phone number id>/messages`. */
export function lint(body: Json): Warning[] {
  const out: Warning[] = [];
  const warn = (field: string, message: string) => out.push({ field, message });
  if (!body || typeof body !== "object") return out;

  for (const key of Object.keys(body)) if (!TOP_FIELDS.has(key)) warn(key, `The documents do not name the field "${key}".`);
  if (body.recipient_type !== undefined && body.recipient_type !== "individual") warn("recipient_type", `The only documented value is "individual".`);
  if (typeof body.to === "string" && /[^\d+]/.test(body.to)) warn("to", "The number has characters that are not digits. Send only digits, with the country code.");
  if (typeof body.biz_opaque_callback_data === "string" && body.biz_opaque_callback_data.length > LIMITS.callbackData) warn("biz_opaque_callback_data", `${body.biz_opaque_callback_data.length} characters. The limit is ${LIMITS.callbackData}.`);
  if (body.type === undefined && body.status === undefined) warn("type", `No "type". The sandbox uses "text".`);

  const type = body.type ?? "text";
  if (type === "text" && body.text) {
    const text = String(body.text.body ?? "");
    if (body.text.preview_url === true && !URL_IN_TEXT.test(text)) warn("text.preview_url", "preview_url is true, but the text has no address that starts with http:// or https://.");
    for (const key of Object.keys(body.text)) if (key !== "body" && key !== "preview_url") warn(`text.${key}`, `The documents do not name the field "text.${key}".`);
  }
  if (type === "interactive" && body.interactive) {
    const it = body.interactive;
    const text = String(it.body?.text ?? "");
    if (text.length > LIMITS.interactiveBody) warn("interactive.body.text", `${text.length} characters. The limit is ${LIMITS.interactiveBody}.`);
    const footer = it.footer?.text;
    if (typeof footer === "string" && footer.length > LIMITS.interactiveFooter) warn("interactive.footer.text", `${footer.length} characters. The limit is ${LIMITS.interactiveFooter}.`);
    if (it.header?.type === "text" && String(it.header.text ?? "").length > LIMITS.interactiveHeaderText) warn("interactive.header.text", `${String(it.header.text).length} characters. The limit is ${LIMITS.interactiveHeaderText}.`);
    if (it.type === "button" && Array.isArray(it.action?.buttons)) {
      const ids = new Set(), titles = new Set();
      for (const b of it.action.buttons) {
        const id = String(b?.reply?.id ?? ""), title = String(b?.reply?.title ?? "");
        if (id.length > LIMITS.buttonId) warn("interactive.action.buttons", `The id of the button "${title}" has ${id.length} characters. The limit is ${LIMITS.buttonId}.`);
        if (ids.has(id)) warn("interactive.action.buttons", `Two buttons have the id "${id}".`);
        if (titles.has(title)) warn("interactive.action.buttons", `Two buttons have the title "${title}".`);
        if (id !== id.trim()) warn("interactive.action.buttons", `The id "${id}" starts or ends with a space.`);
        ids.add(id);
        titles.add(title);
      }
    }
    if (it.type === "cta_url") {
      const p = it.action?.parameters ?? {};
      if (String(p.display_text ?? "").length > LIMITS.ctaDisplayText) warn("interactive.action.parameters.display_text", `${String(p.display_text).length} characters. The limit is ${LIMITS.ctaDisplayText}.`);
      if (typeof p.url === "string" && !/^https?:\/\//i.test(p.url)) warn("interactive.action.parameters.url", "The address does not start with http:// or https://.");
      if (typeof p.url === "string" && /^http:\/\/(localhost|127\.0\.0\.1)/i.test(p.url)) warn("interactive.action.parameters.url", "The address is of this computer. A phone cannot open it.");
    }
  }
  for (const kind of ["image", "video", "document"]) {
    if (type !== kind || !body[kind]) continue;
    const caption = body[kind].caption;
    if (typeof caption === "string" && caption.length > LIMITS.caption) warn(`${kind}.caption`, `${caption.length} characters. The limit is ${LIMITS.caption}.`);
    if (body[kind].link && body[kind].id) warn(kind, "The message has a link and an id. Send one of the two.");
    if (typeof body[kind].link === "string" && /^http:\/\/(localhost|127\.0\.0\.1)/i.test(body[kind].link)) warn(`${kind}.link`, "The address is of this computer. Meta cannot download it.");
  }
  if (type === "audio" && body.audio?.caption) warn("audio.caption", "An audio message has no caption.");
  if (type === "template" && body.template) {
    for (const c of Array.isArray(body.template.components) ? body.template.components : []) {
      for (const p of Array.isArray(c?.parameters) ? c.parameters : []) {
        if (p?.type === "text" && (typeof p.text !== "string" || p.text.trim() === "")) warn("template.components", `A ${c.type} parameter has an empty text.`);
        if (p?.type === "text" && /[\n\t]| {5,}/.test(String(p.text ?? ""))) warn("template.components", `A ${c.type} parameter has a new line, a tab or more than 4 spaces together.`);
      }
    }
  }
  return out;
}
