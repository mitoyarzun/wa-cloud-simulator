#!/usr/bin/env node
// A small bot for a first look at the sandbox: a restaurant that takes a booking.
// It has no dependency. It checks the signature of each webhook and answers through the Graph API.
//
//   wa-cloud-simulator demo
//
// starts the sandbox and this bot together. To start the two by hand:
//
//   node dist/examples/demo-bot.js
//   node dist/bin/wa-cloud-simulator.js --webhook-url "http://localhost:8787/webhook" --app-secret "demo-secret"
//
// Then open http://localhost:8790, add a contact and send "hi".

import { createServer } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";

const PORT = Number(process.env.PORT ?? 8787);
const SECRET = process.env.WA_APP_SECRET ?? "demo-secret";
// With the real API this is https://graph.facebook.com. Only this line changes.
const GRAPH = process.env.WA_API_BASE ?? "http://localhost:8790";
const PHONE_ID = process.env.WA_PHONE_NUMBER_ID ?? "100000000000001";
const TOKEN = process.env.WA_TOKEN ?? "demo-token";
/** The pause before an answer, so that the typing indicator shows. */
const PAUSE_MS = Number(process.env.DEMO_PAUSE_MS ?? 900);

const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function graph(body: Record<string, unknown>) {
  const res = await fetch(`${GRAPH}/v27.0/${PHONE_ID}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
  });
  if (!res.ok) console.error("Graph error", res.status, await res.text());
}

const text = (to: string, body: string) => graph({ to, type: "text", text: { body } });
const buttons = (to: string, body: string, list: [id: string, title: string][]) =>
  graph({
    to,
    type: "interactive",
    interactive: { type: "button", body: { text: body }, action: { buttons: list.map(([id, title]) => ({ type: "reply", reply: { id, title } })) } },
  });

/** The parts of an incoming message that the bot reads. */
interface IncomingMessage {
  id: string;
  from: string;
  type: string;
  interactive?: { button_reply: { id: string } };
}

async function answer(message: IncomingMessage) {
  const to = message.from;
  await graph({ status: "read", message_id: message.id, typing_indicator: { type: "text" } });
  await sleep(PAUSE_MS);

  if (message.type === "interactive") {
    const id = message.interactive!.button_reply.id;
    if (id === "book") return buttons(to, "For how many people?", [["size-2", "2 people"], ["size-4", "4 people"], ["size-6", "6 people"]]);
    if (id === "hours") return text(to, "Harbor Kitchen is open from Tuesday to Sunday, 12:00 to 23:00.");
    if (id === "menu") {
      return graph({
        to,
        type: "interactive",
        interactive: { type: "cta_url", body: { text: "The menu of this week has fresh fish and two new desserts." }, action: { name: "cta_url", parameters: { display_text: "See the menu", url: "https://example.com/menu" } } },
      });
    }
    if (id.startsWith("size-")) {
      const code = `HK-${Math.floor(1000 + Math.random() * 9000)}`;
      return text(to, `Done. A table for ${id.slice(5)} at 19:30 today. Your booking code is ${code}.`);
    }
  }
  if (message.type === "image") return text(to, "Thank you for the picture. The kitchen team will see it.");
  if (message.type === "location") return text(to, "Thank you. Harbor Kitchen is 10 minutes from that place.");
  return buttons(to, "Welcome to Harbor Kitchen. What do you want to do?", [["book", "Book a table"], ["hours", "Opening hours"], ["menu", "See the menu"]]);
}

function signed(raw: Buffer, header: string | string[] | undefined) {
  const expected = Buffer.from(`sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`);
  const given = Buffer.from(String(header ?? ""));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Meta can send a webhook two times. The bot answers each message one time. */
const seen = new Set<string>();

createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/webhook") return res.writeHead(404).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  if (!signed(raw, req.headers["x-hub-signature-256"])) return res.writeHead(401).end("bad signature");
  // Answer 200 first: Meta sends the webhook again when the answer is slow.
  res.writeHead(200).end("ok");
  const webhook = JSON.parse(raw.toString()) as { entry?: { changes?: { value: { messages?: IncomingMessage[] } }[] }[] };
  for (const entry of webhook.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const message of change.value.messages ?? []) {
        if (seen.has(message.id)) continue;
        seen.add(message.id);
        answer(message).catch((error) => console.error(error));
      }
    }
  }
}).listen(PORT, "127.0.0.1", () => console.error(`demo bot: http://localhost:${PORT}/webhook -> ${GRAPH}`));
