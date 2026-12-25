/** The element with this id. The old code also failed when the element was missing. */
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
let state: ApiState | null = null;
let current: string | null = localStorage.getItem("wacs-current");
let shown = "";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The address of a media file, when the page can load it. A bot must not point the page at the control API: a request to the event stream never ends, and some of them stop the page. */
function mediaAddress(raw: string): string | null {
  try {
    const u = new URL(raw, location.href);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.origin === location.origin && !/^\/media\/\d+$/.test(u.pathname)) return null;
    return u.href;
  } catch {
    return null;
  }
}
/** The address of a link button, when it is http or https. A different kind, for example javascript:, can run code in this page. */
function linkAddress(raw: string): string | null {
  try {
    const u = new URL(raw, location.href);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}
/** A link button. With an address that is not permitted, it is text only. */
function linkNode(label: string, raw: string): HTMLElement {
  const address = linkAddress(raw);
  if (!address) {
    const node = el("span", "", `${label} [address refused: ${String(raw).slice(0, 60)}]`);
    node.title = "The sandbox opens only http and https addresses.";
    return node;
  }
  const a = el("a", "", label);
  a.href = address;
  a.target = "_blank";
  a.rel = "noreferrer";
  return a;
}
// The token of a sandbox that has one arrives as /#token=<token>. The page keeps it for this tab only,
// and sends it as a header. A different port of this computer does not get it.
const givenToken = /^#token=(.*)$/.exec(location.hash);
if (givenToken) {
  sessionStorage.setItem("wacs-token", decodeURIComponent(givenToken[1]));
  history.replaceState(null, "", location.pathname);
}
const auth = (): Record<string, string> => { const t = sessionStorage.getItem("wacs-token"); return t ? { authorization: `Bearer ${t}` } : {}; };
async function api<T = Record<string, never>>(method: string, path: string, body?: unknown, raw?: string): Promise<T> {
  const res = await fetch(path, { method, headers: { ...auth(), ...(raw ? { "content-type": raw } : body ? { "content-type": "application/json" } : {}) }, body: raw ? (body as BodyInit) : body ? JSON.stringify(body) : undefined });
  const json: { error?: string } = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json as T;
}
function time(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

async function load() {
  const loaded = await api<ApiState>("GET", "/api/state");
  state = loaded;
  if (!loaded.contacts.some((g) => g.waId === current)) current = loaded.contacts[0]?.waId ?? null;
  render();
}

function render() {
  if (!state) throw new TypeError("state is null");
  const c = state.config, t = state.totals;
  const last = state.deliveries[state.deliveries.length - 1];
  $("target").textContent = "";
  $("target").append("Webhooks to ", el("b", "", c.webhookUrl), c.signed ? "" : " (not signed)");
  if (last && last.error) $("target").append(el("span", "bad", " · last one failed"));
  $("totals").textContent = "";
  $("totals").append("Business messages: ", el("b", "", String(t.text + t.interactive + t.template + t.media)), ` (text ${t.text}, buttons ${t.interactive}, template ${t.template}, media ${t.media}) · failed ${t.failed}`);

  const list = $("contacts");
  list.textContent = "";
  for (const g of state.contacts) {
    const b = el("button", "contact" + (g.waId === current ? " on" : ""));
    const n = el("div", "n");
    n.append(el("div", "", g.name), el("div", "small", "+" + g.waId));
    b.append(n);
    if (g.unread > 0 && g.waId !== current) b.append(el("span", "badge", String(g.unread)));
    b.onclick = () => { current = g.waId; localStorage.setItem("wacs-current", current); render(); };
    list.append(b);
  }

  const g = state.contacts.find((x) => x.waId === current);
  $<HTMLFormElement>("compose").hidden = !g;
  const head = $("head");
  head.textContent = "";
  const msgs = $("msgs");
  if (!g) { msgs.textContent = ""; msgs.append(el("div", "", "Add a contact, then write to the business as that contact.")); (msgs.firstChild as HTMLElement).id = "empty"; shown = ""; renderLog(); return; }
  const who = el("div", "grow");
  who.append(el("div", "", g.name + (g.typing ? " · the business is typing…" : "")), el("div", "small", `+${g.waId} · window ${g.windowOpen ? "open" : "closed"} · ${g.counts.text + g.counts.interactive + g.counts.template + g.counts.media} business messages`));
  const close = el("button", "", "Close the window");
  close.title = `Act as if ${c.windowHours} hours passed since the last message of this contact`;
  close.onclick = () => api("POST", `/api/contacts/${g.waId}/close-window`);
  const del = el("button", "", "Remove");
  del.onclick = () => api("DELETE", `/api/contacts/${g.waId}`);
  head.append(who, close, del);

  const key = g.waId + ":" + g.messages.map((m) => m.id + m.status + (m.webhook ? m.webhook.ok : "")).join(",");
  if (key !== shown) {
    shown = key;
    msgs.textContent = "";
    for (const m of g.messages) msgs.append(bubble(g, m));
    msgs.scrollTop = msgs.scrollHeight;
  }
  if (g.unread > 0 && document.visibilityState === "visible") api("POST", `/api/contacts/${g.waId}/read`).catch(() => {});
  renderLog();
}

/** The list messages that are open. A change of the status makes a new node, and the list must stay open. */
const openLists = new Set<string>();
/** A list message: a button that opens the rows, with the titles of the sections. A click on a row picks it. */
function listNode(m: ApiMessage, pick: (row: { id: string; title: string }) => void): HTMLElement {
  const box = el("details", "list");
  box.open = openLists.has(m.id);
  box.append(el("summary", "", m.list!.button));
  let section: string | undefined;
  for (const row of m.buttons || []) {
    if (row.section && row.section !== section) box.append(el("div", "sec", row.section));
    section = row.section;
    const node = el("button");
    node.type = "button";
    node.append(el("span", "", row.title));
    if (row.description) node.append(el("span", "desc", row.description));
    node.onclick = () => { box.open = false; openLists.delete(m.id); pick(row); };
    box.append(node);
  }
  // The rows open below the button: move them into the view.
  box.ontoggle = () => {
    if (!box.open) { openLists.delete(m.id); return; }
    openLists.add(m.id);
    box.scrollIntoView({ block: "nearest" });
  };
  return box;
}

function bubble(g: ApiContact, m: ApiMessage) {
  const b = el("div", `m ${m.dir}${m.status === "failed" || (m.webhook && !m.webhook.ok) ? " failed" : ""}`);
  if (m.media) {
    const isVideo = m.type === "video" || (m.media.mime || "").startsWith("video");
    const isImage = m.type === "image" || (m.media.mime || "").startsWith("image");
    if (isImage || isVideo) {
      const node = el(isVideo ? "video" : "img");
      const address = mediaAddress(m.media.url);
      if (address) node.src = address;
      else node.title = "The sandbox does not load this address.";
      if (isVideo) (node as HTMLVideoElement).controls = true;
      b.append(node);
    } else if (m.type === "audio") {
      const node = el("audio");
      const address = mediaAddress(m.media.url);
      if (address) node.src = address;
      else node.title = "The sandbox does not load this address.";
      node.controls = true;
      b.append(node);
    } else {
      const address = mediaAddress(m.media.url);
      b.append(address ? linkNode(m.media.filename || `[${m.type}]`, address) : el("div", "tpl", `[${m.type}]`));
    }
  }
  if (m.template) {
    b.append(el("div", "tpl", `Template ${m.template.name} (${m.template.language})`));
    for (const p of m.template.params) b.append(el("div", "", `${p.component}: ${p.value}`));
  }
  if (m.text) b.append(el("div", "", m.text));
  if (m.buttons || m.link) {
    const row = el("div", "btns");
    const tap = (btn: { id: string; title: string }) => { api("POST", `/api/contacts/${g.waId}/messages`, { type: "button", id: btn.id, title: btn.title, contextId: m.id }).catch(fail); };
    if (m.list) row.append(listNode(m, tap));
    else for (const btn of m.buttons || []) {
      const node = el("button", "", btn.title);
      node.onclick = () => tap(btn);
      row.append(node);
    }
    if (m.link) {
      row.append(linkNode(m.link.label + " ↗", m.link.url));
    }
    b.append(row);
  }
  let meta = time(m.at) + (m.dir === "out" ? " · " + m.status : m.status === "read" ? " · read" : "");
  if (m.error) meta += " · " + m.error;
  if (m.webhook && !m.webhook.ok) meta += " · webhook failed: " + m.webhook.error;
  b.append(el("div", "meta", meta));
  return b;
}

function renderLog() {
  const log = $("log");
  log.textContent = "";
  log.append(el("div", "small", "Webhooks, newest first"));
  for (const d of [...state!.deliveries].reverse()) {
    const row = el("div", "row" + (d.error ? " bad" : ""));
    row.textContent = `${time(d.at)} ${d.kind} → ${d.status || "no answer"} (${d.ms} ms)${d.error ? " " + d.error : ""}`;
    log.append(row);
  }
}

function fail(error: unknown) {
  const log = $("log");
  log.prepend(el("div", "row bad", String((error as Error).message || error)));
}

$<HTMLFormElement>("compose").onsubmit = async (event) => {
  event.preventDefault();
  const text = $<HTMLTextAreaElement>("text").value.trim();
  if (!text || !current) return;
  $<HTMLTextAreaElement>("text").value = "";
  api("POST", `/api/contacts/${current}/messages`, { type: "text", text }).catch(fail);
};
$<HTMLTextAreaElement>("text").onkeydown = (event) => {
  if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); $<HTMLFormElement>("compose").requestSubmit(); }
};
$<HTMLButtonElement>("b-file").onclick = () => $<HTMLInputElement>("file").click();
$<HTMLInputElement>("file").onchange = async () => {
  const file = $<HTMLInputElement>("file").files![0];
  if (!file || !current) return;
  const caption = $<HTMLTextAreaElement>("text").value.trim();
  $<HTMLTextAreaElement>("text").value = "";
  api("POST", `/api/contacts/${current}/media?caption=${encodeURIComponent(caption)}&filename=${encodeURIComponent(file.name)}`, file, file.type || "application/octet-stream").catch(fail);
  $<HTMLInputElement>("file").value = "";
};
// A generated picture: a color field with the name of the contact and the time. No file is necessary.
$<HTMLButtonElement>("b-fake").onclick = () => {
  const g = state!.contacts.find((x) => x.waId === current);
  if (!g) return;
  const canvas = document.createElement("canvas");
  canvas.width = 1200; canvas.height = 900;
  const ctx = canvas.getContext("2d")!;
  const hue = Math.floor(Math.random() * 360);
  const grad = ctx.createLinearGradient(0, 0, 1200, 900);
  grad.addColorStop(0, `hsl(${hue} 60% 45%)`);
  grad.addColorStop(1, `hsl(${(hue + 70) % 360} 60% 25%)`);
  ctx.fillStyle = grad; ctx.fillRect(0, 0, 1200, 900);
  for (let i = 0; i < 14; i++) {
    ctx.fillStyle = `hsla(${(hue + i * 25) % 360} 70% 70% / .35)`;
    ctx.beginPath(); ctx.arc(Math.random() * 1200, Math.random() * 900, 30 + Math.random() * 140, 0, 7); ctx.fill();
  }
  ctx.fillStyle = "#fff"; ctx.font = "600 64px system-ui"; ctx.fillText(g.name, 60, 780);
  ctx.font = "36px system-ui"; ctx.fillText("Fake photo · " + new Date().toLocaleString(), 60, 840);
  const caption = $<HTMLTextAreaElement>("text").value.trim();
  $<HTMLTextAreaElement>("text").value = "";
  canvas.toBlob((blob) => api("POST", `/api/contacts/${g.waId}/media?kind=image&caption=${encodeURIComponent(caption)}`, blob, "image/jpeg").catch(fail), "image/jpeg", 0.85);
};

function ask(id: string, onOk: () => Promise<unknown>) {
  const d = $<HTMLDialogElement>(id);
  d.onclose = () => { if (d.returnValue === "ok") onOk().catch(fail); d.returnValue = ""; };
  d.showModal();
}
$<HTMLButtonElement>("b-add").onclick = () => ask("d-add", async () => {
  const out = await api("POST", "/api/contacts", { name: $<HTMLInputElement>("add-name").value, waId: $<HTMLInputElement>("add-number").value });
  current = out.contact; $<HTMLInputElement>("add-name").value = ""; $<HTMLInputElement>("add-number").value = "";
});
$<HTMLButtonElement>("b-many").onclick = () => { $<HTMLInputElement>("many-prefix").value = $<HTMLInputElement>("many-prefix").value || state!.config.numberPrefix; ask("d-many", async () => {
  const names = $<HTMLTextAreaElement>("many-names").value.split("\n").map((s) => s.trim()).filter(Boolean);
  await api("POST", "/api/contacts", names.length ? { names, prefix: $<HTMLInputElement>("many-prefix").value } : { count: Number($<HTMLInputElement>("many-count").value), prefix: $<HTMLInputElement>("many-prefix").value });
  $<HTMLTextAreaElement>("many-names").value = "";
}); };
$<HTMLButtonElement>("b-all").onclick = () => ask("d-all", () => api("POST", "/api/broadcast", { text: $<HTMLInputElement>("all-text").value }));
$<HTMLButtonElement>("b-reset").onclick = () => ask("d-reset", () => api("POST", "/api/reset"));

// A chat link of the app under test arrives as /#text=<text>.
const filled = /^#text=(.*)$/.exec(location.hash);
if (filled) { $<HTMLTextAreaElement>("text").value = decodeURIComponent(filled[1]); history.replaceState(null, "", "/"); }

document.addEventListener("visibilitychange", () => { if (state) render(); });
// One event after each change of the sandbox. fetch is used, not EventSource, because EventSource sends no header.
(async () => {
  for (;;) {
    try {
      const res = await fetch("/api/events", { headers: auth() });
      if (res.ok) {
        const reader = res.body!.getReader();
        while (!(await reader.read()).done) load().catch(fail);
      }
    } catch {
      // The sandbox stopped. Try again.
    }
    await new Promise((resolve) => { setTimeout(resolve, 2000); });
    load().catch(fail);
  }
})();
