// 360dialog: the WhatsApp Cloud API of Meta behind the host waba-v2.360dialog.io.
// The message bodies and the webhook bodies are those of Meta. The paths, the key, the signature of the
// webhooks and the download of a media file are different. docs/COVERAGE.md has the sources.

import { createHmac } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { metaProvider } from "./meta.js";
import type { GraphReply, Json, MetaProvider, ProviderContext } from "../types.js";

const LOOKASIDE = "https://lookaside.fbsbx.com";

export function dialog360Provider(): MetaProvider {
  const key = (req: IncomingMessage) => String(req.headers["d360-api-key"] ?? "").trim() !== "";
  /** An error of 360dialog itself is a string. An error of Meta passes through as the Meta object. */
  const flat = (status: number, error: string): GraphReply => ({ status, json: { error } });
  const webhook = (ctx: ProviderContext) => ({ url: ctx.cfg.webhookUrl, headers: { ...ctx.cfg.webhookHeaders } });

  return metaProvider({
    name: "360dialog",
    label: "360dialog",
    docs: "https://docs.360dialog.com/docs/messaging/overview",
    // The paths have no version and no phone number id: the key selects the number.
    route(path, ctx, req) {
      if (path === "/messages") return { version: null, parts: [ctx.cfg.phoneNumberId, "messages"] };
      // GET /<media id>. With no key, a path of digits is a chat link of the page, not a request of the app.
      const media = /^\/(\d+)$/.exec(path);
      return media && key(req) ? { version: null, parts: [media[1]] } : null;
    },
    authorized: key,
    unauthorized: () => flat(401, "Invalid API key"),
    unsupported: (method, path) => flat(400, `wa-cloud-simulator does not support ${method} ${path} for 360dialog.`),
    // No X-Hub-Signature-256. The key is the platform secret of the account, and the value has no prefix.
    sign: (ctx, body): Record<string, string> => (ctx.cfg.appSecret ? { "x-360dialog-signature": createHmac("sha256", ctx.cfg.appSecret).update(body).digest("hex") } : {}),
    // The address stays on the host of Meta. The app replaces the origin with the host of 360dialog and sends its key.
    mediaFields: (ctx, req, file, until) => ({ url: `${LOOKASIDE}/whatsapp_business/attachments/?mid=${file.id}&source=getMedia&ext=${Math.floor(until / 1000)}&hash=SIM` }),

    async routes(ctx, { req, res, url, path, method }) {
      const known = path === "/v1/configs/webhook" || path === "/health_status" || path === "/whatsapp_business/attachments";
      if (!known) return false;
      const reply = (status: number, json: unknown) => { ctx.send(res, status, json); return true; };
      if (!key(req)) return reply(401, { error: "Invalid API key" });

      // The second step of a media download, after the app replaced the origin of the address.
      if (path === "/whatsapp_business/attachments" && method === "GET") {
        const file = ctx.getMedia(url.searchParams.get("mid"));
        const until = Number(url.searchParams.get("ext")) * 1000;
        if (!file || (until && ctx.now() > until)) return reply(404, { error: file ? "The address of this media file is too old. Ask for a new one with GET /<media id>." : "Media not found" });
        res.writeHead(200, { "content-type": file.mime, "content-length": file.bytes.length, "cache-control": "no-store" });
        res.end(file.bytes);
        return true;
      }

      // The app sets the address of its webhook, and headers that arrive with each webhook.
      if (path === "/v1/configs/webhook") {
        if (method === "GET") return reply(200, webhook(ctx));
        if (method === "POST") {
          let body: Json;
          try {
            body = await ctx.jsonBody(req);
          } catch {
            return reply(400, { error: "The request body is not valid JSON." });
          }
          if (typeof body.url !== "string" || !/^https?:\/\//.test(body.url)) return reply(400, { error: "url is required" });
          // 360dialog accepts only HTTPS with no port. The sandbox also accepts an address of this computer.
          ctx.cfg.webhookUrl = body.url;
          ctx.cfg.webhookHeaders = Object.fromEntries(Object.entries(body.headers && typeof body.headers === "object" ? body.headers : {}).map(([name, value]) => [String(name).toLowerCase(), String(value)]));
          ctx.changed();
          return reply(200, webhook(ctx));
        }
      }

      // The only way to learn the phone number id from the key.
      if (path === "/health_status" && method === "GET") {
        const { cfg } = ctx;
        const all: Record<string, string> = { display_phone_number: cfg.displayNumber, verified_name: "wa-cloud-simulator", quality_rating: "GREEN", status: "CONNECTED", platform_type: "CLOUD_API", account_mode: "LIVE" };
        const wanted = String(url.searchParams.get("fields") ?? "").split(",").map((f) => f.trim()).filter((f) => Object.hasOwn(all, f));
        return reply(200, {
          health_status: {
            can_send_message: "AVAILABLE",
            entities: [
              { entity_type: "PHONE_NUMBER", id: cfg.phoneNumberId, can_send_message: "AVAILABLE" },
              { entity_type: "WABA", id: cfg.businessAccountId, can_send_message: "AVAILABLE" },
            ],
          },
          ...Object.fromEntries(wanted.map((f) => [f, all[f]])),
          id: cfg.phoneNumberId,
        });
      }
      return reply(400, { error: `wa-cloud-simulator does not support ${method} ${path} for 360dialog.` });
    },

    lines: (ctx, port) => [
      ["Provider", "360dialog"],
      ["API base", `http://localhost:${port}  (in place of https://waba-v2.360dialog.io)`],
      ["Key", "each value of the header D360-API-KEY passes"],
      ["Webhooks go to", `${ctx.cfg.webhookUrl}  (POST /v1/configs/webhook changes it)`],
      ["Signature", ctx.cfg.appSecret ? "on: x-360dialog-signature" : "OFF: set --app-secret to the platform secret of your account"],
      ["Business line", `+${ctx.cfg.displayNumber} (phone number id ${ctx.cfg.phoneNumberId})`],
    ],
  });
}
