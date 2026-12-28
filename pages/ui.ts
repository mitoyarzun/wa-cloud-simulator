/** The element with this id. The old code also failed when the element was missing. */
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const desk = $("desk");
const reduced = matchMedia("(prefers-reduced-motion:reduce)").matches;
const ICONS = {
  min: "M5 12h14",
  open: "M6 7h12v10H6z",
  close: "M6 6l12 12M18 6L6 18",
  more: "M12 5.5v.01M12 12v.01M12 18.5v.01",
  plus: "M12 5v14M5 12h14",
  send: "M4 12l16-8-6 16-3-7z",
};

let saved: { phone?: unknown; mode?: unknown; wins?: unknown } = {};
try { saved = JSON.parse(localStorage.getItem("wacs-desk") || "{}") || {}; } catch { saved = {}; }
/** The place of each window on the desk. It stays in the browser. */
interface WinLayout { x: number; y: number; w: number; h: number; min: boolean; z: number; auto?: boolean; fold?: boolean }
interface DeskLayout { phone: boolean; mode: "free" | "tile" | "list" | "feed"; wins: Record<string, WinLayout> }
/** The parts of one chat window and the state of its messages. */
interface ChatWin {
  fold: HTMLButtonElement; reply: HTMLDivElement; replyText: HTMLDivElement; replyTo: string | null;
  srow: HTMLButtonElement; sav: HTMLSpanElement; snm: HTMLDivElement; spv: HTMLDivElement; stime: HTMLSpanElement; sbadge: HTMLSpanElement;
  id: string; root: HTMLElement; head: HTMLElement; av: HTMLDivElement; nm: HTMLDivElement; sub: HTMLDivElement;
  pill: HTMLSpanElement; badge: HTMLSpanElement; msgs: HTMLDivElement; typing: HTMLDivElement; text: HTMLTextAreaElement;
  chip: HTMLButtonElement; cav: HTMLSpanElement; cnm: HTMLSpanElement; cbadge: HTMLSpanElement;
  items: { id: string; key: string; node: HTMLElement }[];
  ready: boolean; stick: boolean; unread: number; reading: boolean; name: string; grow: () => void;
}
const layout: DeskLayout = { phone: saved.phone !== false, mode: (["tile", "list", "feed"].includes(saved.mode as string) ? saved.mode : "free") as DeskLayout["mode"], wins: saved.wins && typeof saved.wins === "object" ? saved.wins as DeskLayout["wins"] : {} };
let state: ApiState | null = null;
/** The state of the sandbox now. `state` is what the page shows: the same, or the chats at a moment of the past. */
let live: ApiState | null = null;
let liveLine: Line | null = null;
/** A saved file that is open in the timeline. */
let fileLine: (Line & { name: string; session: ApiSession }) | null = null;
/** The request that the page shows, or null for now. */
let step: number | null = null;
/** The contact of the timeline. Empty: all. */
let lineWho = "";
/** The windows of the sandbox while a file is open. */
let ownWins: DeskLayout["wins"] = {};
let focused: string | null = null;
let zTop = Math.max(1, ...Object.values(layout.wins).map((w) => Number(w.z) || 1));
let big = false;
let pendingText = "";
let openNext: Set<string> | null = null;
const wins = new Map<string, ChatWin>();

let saveTimer = 0;
function save() {
  // The windows of an opened file are not the windows of this sandbox.
  if (fileLine) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => localStorage.setItem("wacs-desk", JSON.stringify(layout)), 150);
}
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
function icon(name: keyof typeof ICONS) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}
function iconButton(name: keyof typeof ICONS, label: string, cls?: string) {
  const b = el("button", "ib" + (cls ? " " + cls : ""));
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.append(icon(name));
  return b;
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
  if (step !== null && method !== "GET" && /^\/api\/(contacts|broadcast)/.test(path)) throw new Error("The page shows a moment of the past. Select \"Back to now\" first.");
  const res = await fetch(path, { method, headers: { ...auth(), ...(raw ? { "content-type": raw } : body ? { "content-type": "application/json" } : {}) }, body: raw ? (body as BodyInit) : body ? JSON.stringify(body) : undefined });
  const json: { error?: string } = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json as T;
}
function time(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
let toastTimer = 0;
function fail(error: unknown) {
  const t = $("toast");
  t.textContent = String(error && (error as Error).message ? (error as Error).message : error);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 5000);
}
function hueOf(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

// ---- Menus ----

let pop: HTMLDivElement | null = null;
function closePop() {
  if (pop) pop.remove();
  pop = null;
}
function openPop(anchor: HTMLElement, items: [string, () => void][]) {
  closePop();
  pop = el("div", "pop");
  for (const [label, run] of items) {
    const b = el("button", "", label);
    b.type = "button";
    b.onclick = () => { closePop(); run(); };
    pop.append(b);
  }
  document.body.append(pop);
  const a = anchor.getBoundingClientRect();
  const p = pop.getBoundingClientRect();
  pop.style.left = Math.max(6, Math.min(innerWidth - p.width - 6, a.left)) + "px";
  pop.style.top = (a.bottom + p.height + 6 > innerHeight ? a.top - p.height - 4 : a.bottom + 4) + "px";
  (pop.firstChild as HTMLElement).focus();
}
document.addEventListener("pointerdown", (event) => { if (pop && !pop.contains(event.target as Node)) closePop(); }, true);

// ---- State ----

let loading = false;
let again = false;
async function load() {
  if (loading) { again = true; return; }
  loading = true;
  try {
    live = await api<ApiState>("GET", "/api/state");
    if (step !== null || $("log").classList.contains("on")) await loadLine();
    state = view();
    restorePrices();
    sync();
  } finally {
    loading = false;
    if (again) { again = false; load().catch(fail); }
  }
}

function openCount() {
  let n = 0;
  for (const g of state!.contacts) if (layout.wins[g.waId] && !layout.wins[g.waId].min) n++;
  return n;
}
/** The number of windows that the desk shows with no window on top of a different one. */
function capacity() {
  return Math.max(1, Math.floor(((desk.clientWidth || 1200) - 16) / 326)) * Math.max(1, Math.floor(((desk.clientHeight || 700) - 14) / 484));
}
function place(n: number) {
  const cols = Math.max(1, Math.floor(((desk.clientWidth || 1200) - 16) / 326));
  const rows = Math.max(1, Math.floor(((desk.clientHeight || 700) - 14) / 484));
  const row = Math.floor(n / cols);
  const lap = Math.floor(row / rows);
  return { x: 16 + (n % cols) * 326 + (lap % 5) * 18, y: 14 + (row % rows) * 484 + (lap % 5) * 40 };
}

/** The first place of the grid with no open window on it. With a full desk: a place on top, moved a little. */
function freePlace() {
  const taken = state!.contacts.map((g) => layout.wins[g.waId]).filter((L) => L && !L.min);
  const n = Math.max(capacity(), taken.length + 1);
  for (let i = 0; i < n; i++) {
    const p = place(i);
    if (!taken.some((L) => Math.abs(L.x - p.x) < 150 && Math.abs(L.y - p.y) < 150)) return p;
  }
  return place(taken.length);
}

function sync() {
  const c = state!.config, t = state!.totals;
  const last = state!.deliveries[state!.deliveries.length - 1];
  $("target").textContent = "";
  $("target").append("Webhooks to ", el("b", "", c.webhookUrl), c.signed ? "" : " (not signed)");
  $("target").title = `Webhooks go to ${c.webhookUrl}${c.signed ? ", signed" : ", not signed"}`;
  const other = state!.versions.filter((v) => v !== c.graphVersion);
  // The name of the provider opens its API documents.
  const api = $<HTMLAnchorElement>("api");
  api.textContent = c.provider === "meta" ? `API ${c.graphVersion}` : c.providerLabel;
  const docs = linkAddress(c.providerDocs);
  if (docs) api.href = docs;
  if (other.length) api.append(el("span", "bad", ` · your app: ${other.join(", ")}`));
  api.title = `The sandbox stands in for ${c.providerLabel}. Click to open the API documents of the provider. The rules of this sandbox are from the documents of Graph API ${c.graphVersion}, read on ${c.checked}.${other.length ? ` Your app sends requests with ${other.join(", ")}. A limit or a field can be different in that version.` : ""}`;
  const sent = t.text + t.interactive + t.template + t.media + (t.other || 0);
  $("totals").textContent = "";
  $("totals").append("Sent ", el("b", "", String(sent)));
  if (state!.prices.rows.length) $("totals").append(" · ", el("b", "", money(t.cost)));
  $("totals").title = `Messages of the business. Text ${t.text}, buttons ${t.interactive}, template ${t.template}, media ${t.media}, other ${t.other || 0}. ${t.free} with no charge. Select for the prices.`;
  if (t.failed) $("totals").append(el("span", "bad", ` · failed ${t.failed}`));
  if (t.warnings) $("totals").append(el("span", "bad", ` · ${t.warnings} warning${t.warnings === 1 ? "" : "s"}`));
  renderFlags();
  $<HTMLInputElement>("autosave").checked = c.autosave;
  $<HTMLInputElement>("autosave").disabled = !c.dataFile;
  $("autosave-l").title = c.dataFile ? `On: the sandbox saves the contacts, the chats, the media, the prices and the clock to ${c.dataFile}, and a restart gets them back. Off: the saved state is deleted, and a restart is empty.` : "This sandbox has no data file.";
  $<HTMLButtonElement>("b-log").classList.toggle("failed", Boolean(last && last.error));

  const alive = new Set(state!.contacts.map((g) => g.waId));
  for (const [id, w] of wins) {
    if (alive.has(id)) continue;
    w.root.remove();
    w.chip.remove();
    w.srow.remove();
    wins.delete(id);
    if (focused === id) focused = null;
  }
  for (const id of Object.keys(layout.wins)) if (!alive.has(id)) delete layout.wins[id];

  for (const g of state!.contacts) {
    let L = layout.wins[g.waId];
    if (!L) {
      const open = openNext ? openNext.has(g.waId) : openCount() < capacity();
      L = layout.wins[g.waId] = { ...(open ? freePlace() : place(Object.keys(layout.wins).length)), w: 310, h: 470, min: !open, z: ++zTop, auto: true };
    }
    let w = wins.get(g.waId);
    if (!w) {
      w = makeWin(g, L);
      wins.set(g.waId, w);
    }
    updateWin(w, g, L);
  }
  openNext = null;
  if (layout.mode === "list" && !big && !focused && state!.contacts[0]) focus(state!.contacts[0].waId);
  if (layout.mode === "feed" && !big) renderFeed();
  $("empty").hidden = state!.contacts.length > 0;
  filterChips();
  if (big) wall();
  document.body.classList.toggle("past", step !== null);
  if ($("log").classList.contains("on")) renderLine();
  if ($<HTMLDialogElement>("d-tools").open) renderTools(false);
  save();
}

// ---- One window ----

function makeWin(g: ApiContact, L: WinLayout) {
  const id = g.waId;
  const root = el("article", "win");
  root.tabIndex = -1;
  root.style.setProperty("--hue", String(hueOf(id)));
  root.setAttribute("aria-label", `Chat of ${g.name}`);

  const head = el("header", "wh");
  const av = el("div", "av");
  const who = el("div", "who");
  const nm = el("div", "nm");
  const sub = el("div", "sub");
  who.append(nm, sub);
  const pill = el("span", "pill", "window closed");
  pill.hidden = true;
  const badge = el("span", "badge");
  badge.hidden = true;
  const more = iconButton("more", "More actions");
  const fold = iconButton("min", "Collapse to the header", "fold-b");
  const min = iconButton("close", "Close to the bar at the bottom", "close-b");
  head.append(av, who, pill, badge, more, fold, min);

  const msgs = el("div", "msgs");
  const typing = el("div", "typing");
  typing.append(el("i"), el("i"), el("i"));
  typing.setAttribute("aria-label", "The business is typing");

  const comp = el("form", "comp");
  const att = iconButton("plus", "Attach");
  const text = el("textarea");
  text.rows = 1;
  text.placeholder = "Message";
  text.setAttribute("aria-label", `Message as ${g.name}`);
  const file = el("input");
  file.type = "file";
  file.hidden = true;
  const sendB = iconButton("send", "Send", "send");
  sendB.type = "submit";
  const reply = el("div", "reply");
  const replyText = el("div");
  const replyX = el("button", "", "×");
  replyX.type = "button";
  replyX.title = "Do not quote";
  reply.append(replyText, replyX);
  reply.hidden = true;
  comp.append(reply, att, text, file, sendB);
  root.append(head, msgs, comp);

  const chip = el("button", "chip");
  chip.type = "button";
  chip.style.setProperty("--hue", String(hueOf(id)));
  const cav = el("span", "av");
  const cnm = el("span", "nm");
  const cbadge = el("span", "badge");
  cbadge.hidden = true;
  chip.append(cav, cnm, cbadge);
  $("chips").append(chip);

  const srow = el("button", "srow");
  srow.type = "button";
  srow.style.setProperty("--hue", String(hueOf(id)));
  const sav = el("span", "av");
  const smid = el("span", "mid");
  const snm = el("div", "nm");
  const spv = el("div", "pv");
  smid.append(snm, spv);
  const send = el("span", "end");
  const stime = el("span");
  const sbadge = el("span", "badge");
  sbadge.hidden = true;
  send.append(stime, sbadge);
  srow.append(sav, smid, send);
  srow.onclick = () => focus(id, true);
  $("side").append(srow);

  const w: ChatWin = { grow: () => {}, fold, reply, replyText, replyTo: null, srow, sav, snm, spv, stime, sbadge, id, root, head, av, nm, sub, pill, badge, msgs, typing, text, chip, cav, cnm, cbadge, items: [], ready: false, stick: true, unread: 0, reading: false, name: g.name };

  root.style.left = L.x + "px";
  root.style.top = L.y + "px";
  root.style.width = L.w + "px";
  root.style.height = L.h + "px";
  root.style.zIndex = String(L.z);
  root.hidden = L.min;
  desk.append(root);
  setFold(w, L);

  root.addEventListener("pointerdown", () => focus(id), true);
  root.addEventListener("focusin", () => focus(id));
  msgs.addEventListener("scroll", () => { w.stick = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 60; });
  min.onclick = () => minimize(id);
  fold.onclick = () => toggleFold(id);
  head.addEventListener("dblclick", (event) => { if (!(event.target as Element).closest("button")) toggleFold(id); });
  more.onclick = () => {
    const g = state!.contacts.find((x) => x.waId === id);
    const flag = (body: object) => () => api("POST", `/api/contacts/${id}/flags`, body).catch(fail);
    openPop(more, [
      [`Close the ${state!.config.windowHours}-hour window`, () => api("POST", `/api/contacts/${id}/close-window`).catch(fail)],
      ["Timeline of this contact", () => openLine(id)],
      [g?.auto ? "Autopilot: change or set off" : "Autopilot for this contact", () => openTools("auto", id)],
      [g?.blocked ? "Remove the block of the business" : "Block the business", flag({ blocked: !g?.blocked })],
      [g?.noAccount ? "This number has a WhatsApp account again" : "This number has no WhatsApp account", flag({ noAccount: !g?.noAccount })],
      ["Remove this contact", () => api("DELETE", `/api/contacts/${id}`).catch(fail)],
    ]);
  };
  chip.onclick = () => {
    if (layout.wins[id].min) restore(id);
    else if (focused === id) minimize(id);
    else focus(id, true);
  };

  // Move the window by its header.
  head.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || (event.target as Element).closest("button") || layout.mode !== "free" || big) return;
    const start = { px: event.clientX, py: event.clientY, x: L.x, y: L.y };
    head.setPointerCapture(event.pointerId);
    head.classList.add("drag");
    const move = (e: PointerEvent) => {
      L.x = Math.max(80 - root.offsetWidth, Math.min(desk.clientWidth - 80, start.x + e.clientX - start.px));
      L.y = Math.max(0, Math.min(desk.clientHeight - 44, start.y + e.clientY - start.py));
      root.style.left = L.x + "px";
      root.style.top = L.y + "px";
    };
    L.auto = false;
    const up = () => {
      head.classList.remove("drag");
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", up);
      head.removeEventListener("pointercancel", up);
      save();
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
    head.addEventListener("pointercancel", up);
  });
  new ResizeObserver(() => {
    if (layout.mode !== "free" || big || root.hidden || !root.offsetWidth) return;
    L.w = root.offsetWidth;
    if (!L.fold) L.h = root.offsetHeight;
    save();
  }).observe(root);

  // Write as this contact.
  const grow = () => { text.style.height = "auto"; text.style.height = Math.min(text.scrollHeight + 2, 100) + "px"; };
  text.addEventListener("input", grow);
  w.grow = grow;
  comp.onsubmit = (event) => {
    event.preventDefault();
    const body = text.value.trim();
    if (!body) return;
    text.value = "";
    grow();
    w.stick = true;
    api("POST", `/api/contacts/${id}/messages`, { type: "text", text: body, replyTo: quoted() }).catch(fail);
  };
  const quoted = () => { const v = w.replyTo || undefined; w.replyTo = null; reply.hidden = true; return v; };
  replyX.onclick = quoted;
  text.onkeydown = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); comp.requestSubmit(); }
  };
  const caption = () => { const v = text.value.trim(); text.value = ""; grow(); return v; };
  att.onclick = () => openPop(att, [
    ["Fake photo", () => fakePhotos(w, 1, caption())],
    ["5 fake photos", () => fakePhotos(w, 5, caption())],
    ["A file of this computer", () => file.click()],
    ["A fake voice note", () => { w.stick = true; api("POST", `/api/contacts/${id}/media?kind=audio&voice=1`, fakeVoice(), "audio/wav").catch(fail); }],
    ["A fake location", () => { w.stick = true; api("POST", `/api/contacts/${id}/messages`, { type: "location", latitude: Number((48.85 + Math.random() / 50).toFixed(5)), longitude: Number((2.29 + Math.random() / 50).toFixed(5)), name: "Fake place", address: "1 Sample Street", replyTo: quoted() }).catch(fail); }],
    ["A poll: a kind that the API does not pass on", () => { w.stick = true; api("POST", `/api/contacts/${id}/messages`, { type: "unsupported", kind: "poll_creation" }).catch(fail); }],
  ]);
  file.onchange = () => {
    const f = file.files![0];
    if (!f) return;
    w.stick = true;
    api("POST", `/api/contacts/${id}/media?caption=${encodeURIComponent(caption())}&filename=${encodeURIComponent(f.name)}`, f, f.type || "application/octet-stream").catch(fail);
    file.value = "";
  };
  return w;
}

function preview(m: ApiMessage) {
  return m.text || (m.template ? `Template ${m.template.name}` : `[${m.type}]`);
}
/** True when the chat of this contact is on the screen. */
function seen(id: string) {
  const mode = big ? "tile" : layout.mode;
  if (mode === "feed") return false;
  if (mode === "list") return focused === id;
  return !layout.wins[id].min && !(mode === "free" && layout.wins[id].fold);
}
function keyOf(m: ApiMessage) {
  return [m.status, m.webhook ? m.webhook.ok : "", m.error || "", m.reactionIn || "", m.reactionOut || "", m.deleted ? 1 : 0, m.cost ?? "", m.free ? 1 : 0, m.category || ""].join("|");
}

function updateWin(w: ChatWin, g: ApiContact, L: WinLayout) {
  w.name = g.name;
  w.av.textContent = w.cav.textContent = w.sav.textContent = initials(g.name);
  w.nm.textContent = w.cnm.textContent = w.snm.textContent = g.name;
  const lastM = g.messages[g.messages.length - 1];
  w.spv.textContent = lastM ? (lastM.dir === "in" ? "You: " : "") + preview(lastM) : `+${g.waId}`;
  w.stime.textContent = lastM ? time(lastM.at) : "";
  w.srow.classList.toggle("on", focused === w.id);
  const n = g.counts.text + g.counts.interactive + g.counts.template + g.counts.media;
  w.sub.textContent = `+${g.waId}${g.replayOf ? " · replay" : ""} · ${n} received${g.auto ? (g.auto.silent ? " · silent" : " · autopilot") : ""}`;
  w.chip.title = `${g.name} · +${g.waId}`;
  w.pill.hidden = !g.blocked && !g.noAccount && (g.windowOpen || g.lastInboundAt === 0);
  w.pill.textContent = g.noAccount ? "no account" : g.blocked ? "blocked" : "window closed";
  w.pill.title = g.noAccount ? "This number has no WhatsApp account. A message of the business fails with 131026." : g.blocked ? "This contact blocked the business. A message of the business fails with 131026." : `More than ${state!.config.windowHours} hours since the last message of this contact. Only a template passes.`;

  // The messages: keep the nodes that did not change.
  let i = 0;
  for (; i < g.messages.length; i++) {
    const m = g.messages[i], it = w.items[i];
    if (!it || it.id !== m.id) break;
    const key = keyOf(m);
    if (it.key !== key) {
      const node = bubble(w, m, false);
      it.node.replaceWith(node);
      it.node = node;
      it.key = key;
    }
  }
  while (w.items.length > i) w.items.pop()!.node.remove();
  let added = false;
  for (; i < g.messages.length; i++) {
    const m = g.messages[i];
    const node = bubble(w, m, w.ready);
    w.msgs.append(node);
    w.items.push({ id: m.id, key: keyOf(m), node });
    added = true;
  }
  if (g.typing) w.msgs.append(w.typing);
  else w.typing.remove();
  if ((added || g.typing) && (w.stick || !w.ready)) w.msgs.scrollTop = w.msgs.scrollHeight;
  w.ready = true;

  // Unread: the focused window reads at once, as an open chat does.
  const reads = focused === w.id && seen(w.id) && document.visibilityState === "visible";
  if (g.unread > 0 && reads && !w.reading) {
    w.reading = true;
    api("POST", `/api/contacts/${w.id}/read`).catch(() => {}).finally(() => { w.reading = false; });
  }
  const unread = reads ? 0 : g.unread;
  if (unread > w.unread && !reduced) {
    w.chip.classList.remove("bump");
    void w.chip.offsetWidth;
    w.chip.classList.add("bump");
  }
  w.unread = unread;
  w.badge.hidden = w.cbadge.hidden = w.sbadge.hidden = unread === 0;
  w.badge.textContent = w.cbadge.textContent = w.sbadge.textContent = unread > 99 ? "99+" : String(unread);
  w.chip.setAttribute("aria-label", `${g.name}${unread ? `, ${unread} unread` : ""}${L.min ? ", minimized" : ""}`);
  w.root.classList.toggle("focus", focused === w.id);
  w.chip.classList.toggle("focus", focused === w.id && !L.min);
  w.chip.classList.toggle("open", !L.min);
}

// The delivery marks: one tick for sent, two for delivered, two in color for read.
function ticks(count: number, read: boolean) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 15 10");
  svg.setAttribute("class", read ? "ticks read" : "ticks");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", read ? "Read" : count === 2 ? "Delivered" : "Sent");
  const lines = count === 2 ? ["0.9 5.6 3.9 8.6 10.2 1.4", "6.1 7.2 7.5 8.6 13.8 1.4"] : ["4.5 5.6 7.5 8.6 13.8 1.4"];
  for (const points of lines) {
    const line = document.createElementNS(ns, "polyline");
    line.setAttribute("points", points);
    svg.append(line);
  }
  return svg;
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

function bubble(w: ChatWin, m: ApiMessage, fresh: boolean) {
  const ghost = m.dir === "out" && m.status === "failed";
  const reaction = m.dir === "out" ? m.reactionIn : m.reactionOut;
  const b = el("div", `m ${m.dir}${ghost ? " ghost" : ""}${fresh ? " new" : ""}${m.deleted ? " deleted" : ""}${m.note ? " note" : ""}${reaction ? " has-react" : ""}`);
  if (m.quote) b.append(el("div", "q", m.quote.text));
  if (m.header) b.append(el("div", "hd", m.header));
  if (m.deleted) {
    b.append(el("div", "", "The contact deleted this message."));
  } else if (m.media) {
    const isVideo = m.type === "video" || (m.media.mime || "").startsWith("video");
    const isImage = m.type === "image" || (m.media.mime || "").startsWith("image");
    if (isImage || isVideo) {
      const node = el(isVideo ? "video" : "img");
      const address = mediaAddress(m.media.url);
      if (address) node.src = address;
      else node.title = "The sandbox does not load this address.";
      if (isVideo) (node as HTMLVideoElement).controls = true;
      else { const img = node as HTMLImageElement; img.alt = "Picture"; img.onload = () => { if (w.stick) w.msgs.scrollTop = w.msgs.scrollHeight; }; }
      b.append(node);
    } else if (m.type === "audio") {
      const node = el("audio");
      const address = mediaAddress(m.media.url);
      if (address) node.src = address;
      else node.title = "The sandbox does not load this address.";
      node.controls = true;
      b.append(node);
      if (m.media.voice) b.append(el("div", "tpl", "Voice note"));
    } else {
      const address = mediaAddress(m.media.url);
      b.append(address ? linkNode(m.media.filename || `[${m.type}]`, address) : el("div", "tpl", `[${m.type}]`));
    }
  }
  if (m.location) b.append(el("div", "tpl", "Location"), el("div", "", `${m.location.name ? m.location.name + " · " : ""}${m.location.latitude}, ${m.location.longitude}`));
  if (m.template) {
    b.append(el("div", "tpl", `Template ${m.template.name} (${m.template.language})`));
    for (const p of m.template.params) b.append(el("div", "", `${p.component}: ${p.value}`));
  }
  if (m.text && !m.deleted) b.append(el("div", "", m.text));
  if (m.footer) b.append(el("div", "ft", m.footer));
  if (m.buttons || m.link) {
    const row = el("div", "btns");
    const tap = (btn: { id: string; title: string }) => { w.stick = true; api("POST", `/api/contacts/${w.id}/messages`, { type: "button", id: btn.id, title: btn.title, contextId: m.id }).catch(fail); };
    if (m.list) row.append(listNode(m, tap));
    else for (const btn of m.buttons || []) {
      const node = el("button", "", btn.title);
      node.type = "button";
      node.onclick = () => tap(btn);
      row.append(node);
    }
    if (m.link) {
      row.append(linkNode(m.link.label, m.link.url));
    }
    b.append(row);
  }
  const meta = el("div", "meta");
  if (ghost) meta.append(el("span", "bad", `Not delivered: ${m.error || "failed"} · `));
  meta.append(time(m.at));
  if (m.dir === "in") {
    if (m.webhook && !m.webhook.ok) meta.append(el("span", "bad", ` · webhook failed: ${m.webhook.error}`));
    else meta.append(ticks(m.status === "read" || m.webhook ? 2 : 1, m.status === "read"));
  } else if (m.category) {
    meta.title = `${m.category}: ${m.free ? "no charge, one of the free service messages of the month" : state!.prices.rows.length ? money(m.cost) : "no price set"}${m.version ? ` · ${m.version}` : ""}`;
  }
  b.append(meta);
  if (m.warnings) {
    const box = el("details", "warn");
    box.append(el("summary", "", `${m.warnings.length} warning${m.warnings.length === 1 ? "" : "s"} for this request`));
    for (const x of m.warnings) box.append(el("div", "", `${x.field}: ${x.message}`));
    b.append(box);
  }
  if (reaction) b.append(el("span", "react", reaction));
  if (!ghost && !m.deleted && !m.note) {
    const act = el("button", "act", "⋯");
    act.type = "button";
    act.title = "Actions on this message";
    const send = (body: object) => () => { w.stick = true; api("POST", `/api/contacts/${w.id}/messages`, body).catch(fail); };
    act.onclick = () => openPop(act, m.dir === "out" ? [
      ["Reply to this message", () => { w.replyTo = m.id; w.replyText.textContent = preview(m); w.reply.hidden = false; w.text.focus(); }],
      ...["👍", "❤️", "😂", "😮", "🙏"].map((e): [string, () => void] => [`React ${e}`, send({ type: "reaction", messageId: m.id, emoji: e })]),
      ...(m.reactionIn ? [["Remove the reaction", send({ type: "reaction", messageId: m.id, emoji: "" })] as [string, () => void]] : []),
    ] : [
      ["Delete for all", () => api("POST", `/api/contacts/${w.id}/delete-message`, { messageId: m.id }).catch(fail)],
    ]);
    b.append(act);
  }
  return b;
}

// ---- Focus, minimize, restore ----

function focus(id: string, take?: boolean) {
  const w = wins.get(id);
  const L = layout.wins[id];
  if (!w || !L) return;
  if (focused !== id) {
    focused = id;
    L.z = ++zTop;
    w.root.style.zIndex = String(L.z);
    for (const other of wins.values()) {
      other.srow.classList.toggle("on", other.id === id);
      other.root.classList.toggle("focus", other.id === id);
      other.chip.classList.toggle("focus", other.id === id && !layout.wins[other.id].min);
    }
    const g = state!.contacts.find((x) => x.waId === id);
    if (g) updateWin(w, g, L);
    if (layout.mode === "list") w.msgs.scrollTop = w.msgs.scrollHeight;
    save();
  }
  if (pendingText) {
    w.text.value = pendingText;
    w.grow();
    pendingText = "";
    $("pending").hidden = true;
    take = true;
  }
  if (take) w.text.focus({ preventScroll: true });
}

function fly(w: ChatWin, away: boolean) {
  if (reduced || !w.root.offsetWidth) return Promise.resolve();
  const c = w.chip.getBoundingClientRect();
  const r = w.root.getBoundingClientRect();
  const dx = c.left + c.width / 2 - (r.left + r.width / 2);
  const dy = c.top + c.height / 2 - (r.top + r.height / 2);
  const frames = [{ transform: "none", opacity: 1 }, { transform: `translate(${dx}px,${dy}px) scale(.08)`, opacity: 0 }];
  return w.root.animate(away ? frames : frames.reverse(), { duration: 230, easing: "cubic-bezier(.3,.7,.2,1)" }).finished.catch(() => {});
}
/** A collapsed window shows only its header. This applies in the Free view. */
function setFold(w: ChatWin, L: WinLayout) {
  w.root.classList.toggle("fold", Boolean(L.fold));
  w.root.style.height = L.h + "px";
  w.fold.replaceChildren(icon(L.fold ? "open" : "min"));
  w.fold.title = L.fold ? "Show the chat" : "Collapse to the header";
  w.fold.setAttribute("aria-label", w.fold.title);
}
function toggleFold(id: string) {
  const w = wins.get(id), L = layout.wins[id];
  if (!w || layout.mode !== "free" || big) return;
  L.fold = !L.fold;
  setFold(w, L);
  if (!L.fold) { w.msgs.scrollTop = w.msgs.scrollHeight; focus(id, true); }
  refresh(id);
}
async function minimize(id: string) {
  const w = wins.get(id), L = layout.wins[id];
  if (!w || L.min) return;
  L.min = true;
  if (focused === id) focused = null;
  await fly(w, true);
  w.root.hidden = true;
  refresh(id);
}
function restore(id: string) {
  const w = wins.get(id), L = layout.wins[id];
  if (!w) return;
  if (L.auto && layout.mode === "free" && !big) {
    L.min = true;
    Object.assign(L, freePlace());
    w.root.style.left = L.x + "px";
    w.root.style.top = L.y + "px";
  }
  L.min = false;
  w.root.hidden = false;
  w.msgs.scrollTop = w.msgs.scrollHeight;
  if (big) wall();
  fly(w, false);
  focus(id, true);
  refresh(id);
}
function refresh(id: string) {
  const g = state!.contacts.find((x) => x.waId === id);
  if (g) updateWin(wins.get(id)!, g, layout.wins[id]);
  if (big) wall();
  save();
}

// ---- Layout of the desk ----

/** The view of the desk: free, tile, list or feed. Big screen is always a wall of tiles. */
function applyView() {
  const mode = big ? "tile" : layout.mode;
  for (const k of ["tile", "list", "feed"]) desk.classList.toggle(k, mode === k);
  for (const k of ["free", "tile", "list", "feed"]) $("b-" + k).setAttribute("aria-pressed", String(layout.mode === k));
  $("side").hidden = mode !== "list";
  $("feed").hidden = mode !== "feed";
  $<HTMLButtonElement>("b-arr").hidden = mode !== "free";
  $<HTMLButtonElement>("b-phone").hidden = mode !== "list";
  $<HTMLButtonElement>("b-phone").setAttribute("aria-pressed", String(layout.phone));
  desk.classList.toggle("phone", layout.phone);
  document.body.classList.toggle("nodock", mode === "list" || mode === "feed");
}
function setMode(mode: DeskLayout["mode"]) {
  layout.mode = mode;
  applyView();
  if (state) sync();
  for (const w of wins.values()) w.msgs.scrollTop = w.msgs.scrollHeight;
  save();
}
/** Free view: the open windows go back to the grid, in the order of the contacts, each with its first size. */
function arrange() {
  let n = 0;
  for (const g of state!.contacts) {
    const L = layout.wins[g.waId], w = wins.get(g.waId);
    if (!L || L.min || !w) continue;
    Object.assign(L, place(n++), { w: 310, h: 470, auto: true });
    w.root.classList.add("moving");
    w.root.style.left = L.x + "px";
    w.root.style.top = L.y + "px";
    w.root.style.width = L.w + "px";
    w.root.style.height = L.h + "px";
    setTimeout(() => w.root.classList.remove("moving"), 320);
  }
  save();
}
function renderFeed() {
  const feed = $("feed");
  const all: { g: ApiContact; m: ApiMessage }[] = [];
  for (const g of state!.contacts) for (const m of g.messages) all.push({ g, m });
  all.sort((a, b) => b.m.at - a.m.at);
  feed.textContent = "";
  if (all.length === 0) feed.append(el("div", "stat", "No message yet."));
  for (const { g, m } of all.slice(0, 300)) {
    const row = el("button", "frow");
    row.type = "button";
    row.style.setProperty("--hue", String(hueOf(g.waId)));
    const failed = m.status === "failed" || (m.webhook && !m.webhook.ok);
    row.append(el("span", "av", initials(g.name)), el("div", "", g.name), el("span", "dir" + (m.dir === "in" ? " in" : ""), m.dir === "in" ? "→" : "←"),
      el("div", failed ? "bad" : "", preview(m) + (m.buttons ? `  [${m.buttons.map((b) => b.title).join("] [")}]` : "") + (failed ? ` · ${m.error || (m.webhook && m.webhook.error) || "failed"}` : "")),
      el("span", "t", time(m.at)));
    row.title = m.dir === "in" ? "From the contact to the business" : "From the business to the contact";
    row.onclick = () => { setMode("list"); focus(g.waId, true); };
    feed.append(row);
  }
}
/** Big screen: the open windows fill the screen as a wall. The largest window size that fits all of them wins. */
function wall() {
  const n = Math.max(1, openCount());
  const W = desk.clientWidth || innerWidth, H = desk.clientHeight || innerHeight;
  let best = { cols: 1, rows: n, zoom: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const zoom = Math.min(W / cols / 310, H / rows / 470);
    if (zoom > best.zoom) best = { cols, rows, zoom };
  }
  desk.style.setProperty("--cols", String(best.cols));
  desk.style.setProperty("--rows", String(best.rows));
  for (const w of wins.values()) w.root.style.setProperty("--zoom", Math.max(0.72, Math.min(1.7, best.zoom)).toFixed(2));
}
function setBig(on: boolean) {
  if (big === on) return;
  big = on;
  document.body.classList.toggle("big", on);
  $<HTMLButtonElement>("exit").hidden = !on;
  applyView();
  if (on) {
    if (state && openCount() === 0) for (const g of state!.contacts.slice(0, 12)) { layout.wins[g.waId].min = false; wins.get(g.waId)!.root.hidden = false; }
    wall();
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    for (const w of wins.values()) w.root.style.removeProperty("--zoom");
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }
  if (state) sync();
  for (const w of wins.values()) w.msgs.scrollTop = w.msgs.scrollHeight;
}
// The exit button of the big screen shows only while the pointer moves.
let exitTimer = 0;
addEventListener("pointermove", () => {
  if (!big) return;
  $<HTMLButtonElement>("exit").classList.add("show");
  clearTimeout(exitTimer);
  exitTimer = setTimeout(() => $<HTMLButtonElement>("exit").classList.remove("show"), 2200);
});
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && big) setBig(false); });
addEventListener("resize", () => {
  if (big) wall();
  for (const [id, w] of wins) {
    const L = layout.wins[id];
    L.x = Math.max(80 - L.w, Math.min(desk.clientWidth - 80, L.x));
    L.y = Math.max(0, Math.min(Math.max(0, desk.clientHeight - 44), L.y));
    w.root.style.left = L.x + "px";
    w.root.style.top = L.y + "px";
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (pop) closePop();
  else if (big) setBig(false);
});

function filterChips() {
  const q = $<HTMLInputElement>("filter").value.trim().toLowerCase();
  for (const w of wins.values()) w.chip.hidden = q !== "" && !w.name.toLowerCase().includes(q) && !w.id.includes(q);
}
$<HTMLInputElement>("filter").oninput = filterChips;

// ---- The timeline: each request in order, the chats at that moment, replay, save ----

/** The requests of this sandbox, or of an opened file. */
interface Line { id: string; rev: number; base: ApiChats; entries: Map<number, ApiEntry> }
async function loadLine() {
  let got = await api<ApiTimeline>("GET", `/api/timeline?since=${liveLine?.rev ?? 0}`);
  if (liveLine && got.id !== liveLine.id) {
    // The sandbox was reset or started again.
    liveLine = null;
    if (!fileLine) step = null;
    got = await api<ApiTimeline>("GET", "/api/timeline?since=0");
  }
  liveLine ??= { id: got.id, rev: 0, base: got.base ?? {}, entries: new Map() };
  for (const e of got.entries) liveLine.entries.set(e.n, e);
  liveLine.rev = got.rev;
}
const line = () => fileLine ?? liveLine;
/** The requests that the list shows: of all chats, or of the selected one. */
const shown = () => [...(line()?.entries.values() ?? [])].filter((e) => !lineWho || e.contact === lineWho);

/** The state that the page shows: the state of now, or the chats as they were at the selected request. */
function view(): ApiState {
  const from = line();
  if (step === null || !from) return live!;
  const chats: ApiChats = {};
  for (const [id, chat] of Object.entries(from.base)) chats[id] = { name: chat.name, messages: [...chat.messages] };
  const everyone = new Map(Object.entries(from.base).map(([id, chat]) => [id, chat.name]));
  for (const e of from.entries.values()) {
    for (const c of e.changes) {
      if (c.name) everyone.set(c.contact, c.name);
      if (e.n > step) continue;
      if (!c.message) { delete chats[c.contact]; continue; }
      const chat = (chats[c.contact] ??= { name: c.name ?? "", messages: [] });
      const i = chat.messages.findIndex((m) => m.id === c.message!.id);
      if (i < 0) chat.messages.push(c.message);
      else chat.messages[i] = c.message;
    }
  }
  const then = (waId: string, name: string, more: Partial<ApiContact> = {}): ApiContact => {
    // The media files of an opened file are not in this sandbox.
    const messages = (chats[waId]?.messages ?? []).map((m) => (fileLine && m.media?.url.startsWith("/media/") ? { ...m, media: undefined, text: m.text || `[${m.type}]` } : m));
    const text = messages.filter((m) => m.dir === "out" && m.status !== "failed").length;
    return { waId, name, lastInboundAt: 0, blocked: false, noAccount: false, cost: 0, ...more, messages, unread: 0, typing: false, auto: null, windowOpen: true, counts: { text, interactive: 0, template: 0, media: 0, failed: 0 } };
  };
  return { ...live!, contacts: fileLine ? [...everyone].map(([id, name]) => then(id, name)) : live!.contacts.map((c) => then(c.waId, c.name, { replayOf: c.replayOf })) };
}

/** Shows the chats as they were just after the request `n`. */
function goTo(n: number) {
  const e = line()?.entries.get(n);
  if (!e) return;
  step = n;
  state = view();
  sync();
  if (e.contact && wins.has(e.contact)) {
    if (layout.wins[e.contact].min) restore(e.contact);
    else focus(e.contact);
    // On a full grid, the chat can be below the edge of the desk.
    if (layout.mode === "tile") wins.get(e.contact)!.root.scrollIntoView({ block: "nearest" });
  }
  for (const w of wins.values()) w.msgs.scrollTop = w.msgs.scrollHeight;
  // The open request in the view, and its row below the tools of the panel.
  const more = document.querySelector(".tl-more"), below = more !== null && more.getBoundingClientRect().bottom > $("log").getBoundingClientRect().bottom;
  document.querySelector(".tl.on")?.scrollIntoView({ block: below ? "start" : "nearest" });
}
/** Moves one request. Play goes on after a move forward, for example to skip a long pause, and stops after a move back. */
function move(by: 1 | -1) {
  if (by < 0) pause();
  const list = shown();
  const next = step === null ? (by < 0 ? list.at(-1) : undefined) : by < 0 ? list.filter((e) => e.n < step!).at(-1) : list.find((e) => e.n > step!);
  if (!next) return;
  goTo(next.n);
  if (play) play.head = timeOf(next);
}

// Play: the requests in the pace of the record, or faster. `head` is the place in the time of the record.
let play: { head: number; last: number; timer: number } | null = null;
let speed = 1;
/** The real time of a request. A file of an early version has only the clock of the sandbox. */
const timeOf = (e: ApiEntry) => e.realAt ?? e.at;
function pause() {
  if (!play) return;
  clearTimeout(play.timer);
  play = null;
  renderLine();
}
function startPlay() {
  const list = shown();
  if (list.length === 0) return;
  // From now, or from the end: play from the start.
  const from = step === null ? undefined : list.find((e) => e.n >= step!);
  const first = from && from !== list.at(-1) ? from : list[0];
  play = { head: timeOf(first), last: performance.now(), timer: 0 };
  if (first.n !== step) goTo(first.n);
  else renderLine();
  tick();
}
function tick() {
  if (!play) return;
  if (step === null) return pause();
  const now = performance.now();
  play.head += (now - play.last) * speed;
  play.last = now;
  const rest = shown().filter((e) => e.n > step!);
  const due = rest.filter((e) => timeOf(e) <= play!.head);
  if (due.length > 0) goTo(due.at(-1)!.n);
  const next = rest[due.length];
  if (!next) return pause();
  renderPlace();
  // At least one tick each half second, for the seconds that the panel shows.
  play.timer = setTimeout(tick, Math.max(0, Math.min(500, (timeOf(next) - play.head) / speed)));
}
/** The windows of an opened file and of the sandbox are different ones. */
function clearWindows() {
  for (const w of wins.values()) { w.root.remove(); w.chip.remove(); w.srow.remove(); }
  wins.clear();
  focused = null;
}
function toNow() {
  pause();
  step = null;
  if (fileLine) {
    fileLine = null;
    lineWho = "";
    clearWindows();
    layout.wins = ownWins;
  }
  state = view();
  sync();
  for (const w of wins.values()) w.msgs.scrollTop = w.msgs.scrollHeight;
}
function openLine(who?: string) {
  if (who !== undefined) lineWho = who;
  if (!$("log").classList.contains("on")) $<HTMLButtonElement>("b-log").click();
  else renderLine();
}

const seconds = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const pretty = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

function details(e: ApiEntry) {
  const box = el("div", "tl-more");
  const headers = Object.entries(e.headers).map(([k, v]) => `${k}: ${v}`).join("\n");
  box.append(el("h3", "", e.dir === "webhook" ? "Webhook to your app" : "API call of your app"), el("pre", "", `${e.method} ${e.url}${headers ? `\n${headers}` : ""}${e.request == null ? "" : `\n\n${pretty(e.request)}`}`));
  const answer = e.status === null ? "No answer yet" : e.status === 0 ? "No answer" : `Status ${e.status}, ${e.ms} ms`;
  box.append(el("h3", "", `${e.dir === "webhook" ? "Answer of your app" : "Answer of the sandbox"}: ${answer}`));
  if (e.error && e.response == null) box.append(el("div", "bad", e.error));
  if (e.response != null) box.append(el("pre", "", pretty(e.response)));
  if (e.dir === "webhook" && !fileLine) {
    const again = el("button", "btn small", "Send again");
    again.title = "Send the same bytes one more time. A bot that knows the id of the message does nothing.";
    again.onclick = () => { toNow(); api("POST", "/api/timeline/resend", { n: e.n }).catch(fail); };
    box.append(again);
  }
  return box;
}

function lineRow(e: ApiEntry) {
  const bad = e.error !== null || (e.status !== null && e.status >= 400);
  const row = el("button", `tl ${e.dir}${bad ? " bad" : ""}${e.kind === "status" ? " quiet" : ""}`);
  row.type = "button";
  const what = el("span", "what");
  const who = e.contact && !lineWho ? names.get(e.contact) ?? `+${e.contact}` : "";
  what.append(...(who ? [el("b", "", who), " "] : []), e.label, e.fault ? ` [${e.fault}]` : "");
  row.append(el("span", "t", seconds(e.at)), el("span", "dir", e.dir === "webhook" ? "→" : "←"), what, el("span", "st", e.status === null ? "…" : e.status === 0 ? "no answer" : String(e.status)));
  row.title = `${e.dir === "webhook" ? "Webhook to your app" : "API call of your app"}: ${e.label}${e.error ? `\n${e.error}` : ""}`;
  row.onclick = () => { pause(); if (step === e.n) toNow(); else goTo(e.n); };
  return row;
}

/** The rows that the list has now, so that a new request does not make all rows again. */
let rows = new Map<number, { key: string; node: HTMLElement }>();
let rowsOf = "";
const names = new Map<string, string>();
function renderLine() {
  const from = line();
  if (!from) return;
  names.clear();
  for (const [id, chat] of Object.entries(from.base)) names.set(id, chat.name);
  for (const e of from.entries.values()) for (const c of e.changes) if (c.name) names.set(c.contact, c.name);
  for (const g of state!.contacts) names.set(g.waId, g.name);

  const who = $<HTMLSelectElement>("tl-who");
  if (lineWho && !names.has(lineWho)) lineWho = "";
  // Two contacts can have the same name: a replay makes a second one.
  const options = [["", "All chats"], ...[...names].map(([id, name]) => [id, `${name}, +${id}`])];
  if (JSON.stringify(options) !== who.dataset.options) {
    who.dataset.options = JSON.stringify(options);
    who.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
  }
  who.value = lineWho;

  const list = shown(), box = $("tl-list");
  const key = `${from.id}|${lineWho}`;
  const atEnd = $("log").scrollHeight - $("log").scrollTop - $("log").clientHeight < 60;
  if (rowsOf !== key) {
    rowsOf = key;
    rows = new Map();
    box.replaceChildren();
  }
  // The open details stay as they are, with their scroll place, until the request changes.
  const more = box.querySelector<HTMLElement>(".tl-more"), detailsOf = `${key}|${step}|${step === null ? "" : from.entries.get(step)?.rev}`;
  if (more && more.dataset.of !== detailsOf) more.remove();
  box.querySelector(".stat")?.remove();
  for (const e of list) {
    const old = rows.get(e.n);
    const k = `${e.status}|${e.label}|${e.error}`;
    if (old?.key === k) continue;
    const node = lineRow(e);
    if (old) old.node.replaceWith(node);
    else box.append(node);
    rows.set(e.n, { key: k, node });
  }
  for (const [n, { node }] of rows) {
    node.classList.toggle("on", n === step);
    node.classList.toggle("later", step !== null && n > step);
    node.setAttribute("aria-expanded", String(n === step));
    if (n === step && !node.nextElementSibling?.classList.contains("tl-more")) {
      const open = details(from.entries.get(n)!);
      open.dataset.of = detailsOf;
      node.after(open);
    }
  }
  if (list.length === 0) box.append(el("div", "row stat", "No request yet. Write as a contact."));
  else if (step === null && atEnd) $("log").scrollTop = $("log").scrollHeight;

  renderPlace();
  const button = $<HTMLButtonElement>("tl-play");
  if (button.dataset.on !== String(play !== null)) {
    button.dataset.on = String(play !== null);
    button.replaceChildren(playIcon(play !== null), play ? "Pause" : "Play");
    button.title = play ? "Stop at this request" : "Show the requests one after the other, with the pauses that they had. From now or from the last request, it starts at the first one";
  }
  button.disabled = list.length === 0;
  $<HTMLButtonElement>("tl-prev").disabled = step === null ? list.length === 0 : !list.some((e) => e.n < step!);
  $<HTMLButtonElement>("tl-next").disabled = step === null || !list.some((e) => e.n > step!);
  // Now: only the way back in time, as the main button.
  $("tl-prev").classList.toggle("main", step === null);
  $("tl-next").hidden = step === null;
  $("tl-live").hidden = step === null;
  $("tl-live").textContent = fileLine ? "Close the file" : "Back to now";
  $("tl-replay").textContent = lineWho ? `Replay ${names.get(lineWho)}` : "Replay all chats";
  $("tl-replay").title = "Do the same actions again as new contacts with new numbers, and compare the answers of your app.";
  $("tl-save").hidden = fileLine !== null;
}
/** The place in the timeline, and the time to the next request while a long pause plays. */
function renderPlace() {
  const list = shown(), i = list.findIndex((e) => e.n === step), next = list.find((e) => e.n > (step ?? 0));
  const wait = play && next ? (timeOf(next) - play.head) / speed / 1000 : 0;
  const left = wait < 1.5 ? "" : wait < 90 ? ` · next in ${Math.ceil(wait)} s` : ` · next in ${Math.round(wait / 60)} min`;
  $("tl-pos").textContent = step === null ? `Now · ${list.length} request${list.length === 1 ? "" : "s"}` : i < 0 ? `A different chat · ${list.length} requests` : `Step ${i + 1} of ${list.length}${left}`;
}
function playIcon(on: boolean) {
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "ic");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", on ? "M4 3h2.5v10H4zM9.5 3H12v10H9.5z" : "M4 2.5v11L13 8z");
  path.setAttribute("fill", "currentColor");
  svg.append(path);
  return svg;
}
$("tl-play").onclick = () => (play ? pause() : startPlay());
$<HTMLSelectElement>("tl-speed").onchange = () => {
  // The time up to now ran with the old speed.
  if (play) { const now = performance.now(); play.head += (now - play.last) * speed; play.last = now; clearTimeout(play.timer); }
  speed = Number($<HTMLSelectElement>("tl-speed").value) || 1;
  tick();
};
$<HTMLSelectElement>("tl-who").onchange = () => { lineWho = $<HTMLSelectElement>("tl-who").value; renderLine(); };
$("tl-prev").onclick = () => move(-1);
$("tl-next").onclick = () => move(1);
$("tl-live").onclick = () => toNow();
$("tl-x").onclick = () => $("b-log").click();
$("log").addEventListener("keydown", (event) => {
  if ((event.target as Element).closest("select,input") || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
  event.preventDefault();
  move(event.key === "ArrowLeft" ? -1 : 1);
});
$("tl-replay").onclick = async () => {
  const out = $("tl-report"), button = $<HTMLButtonElement>("tl-replay");
  const who = lineWho, file = fileLine;
  out.hidden = false;
  out.classList.remove("bad");
  out.textContent = "The replay runs…";
  button.disabled = true;
  toNow();
  try {
    const report = file
      ? await api<ApiReport>("POST", "/api/replay", { session: { ...file.session, trace: undefined }, options: { newContacts: true, ...(who ? { contacts: [who] } : {}) } })
      : await api<ApiReport>("POST", "/api/timeline/replay", who ? { contact: who } : {});
    out.textContent = reportText(report);
    out.classList.toggle("bad", !report.ok);
    await load();
    if (step === null) for (const c of report.contacts.slice(0, 12)) if (layout.wins[c.waId]?.min) restore(c.waId);
  } catch (error) {
    out.textContent = String((error as Error).message || error);
    out.classList.add("bad");
  } finally {
    button.disabled = false;
  }
};
$("tl-save").onclick = async () => {
  try {
    download(await api<ApiSession>("GET", `/api/timeline/session${lineWho ? `?contact=${lineWho}` : ""}`));
  } catch (error) { fail(error); }
};
$("tl-open").onclick = () => $("tl-file").click();
$<HTMLInputElement>("tl-file").onchange = async () => {
  const input = $<HTMLInputElement>("tl-file"), f = input.files![0];
  if (!f) return;
  input.value = "";
  pause();
  try {
    const session: ApiSession = JSON.parse(await f.text());
    const trace = session?.trace;
    if (!Array.isArray(trace?.entries) || !Array.isArray(session.steps)) throw new Error("This file has no requests in it. A record of an older version runs in Tools, then Record and replay.");
    if (trace.entries.length === 0) throw new Error("The timeline of this file is empty.");
    if (!fileLine) ownWins = layout.wins;
    clearWindows();
    layout.wins = {};
    lineWho = "";
    fileLine = { id: `file ${f.name} ${Date.now()}`, rev: 0, base: trace.base ?? {}, entries: new Map(trace.entries.map((e) => [e.n, e])), name: f.name, session };
    $("tl-report").hidden = true;
    goTo(trace.entries[0].n);
  } catch (error) {
    if (fileLine) toNow();
    fail(error);
  }
};

// ---- Fake photos: a generated picture with the name of the contact. No file is necessary. ----

function fakePhoto(name: string, n: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 900;
  const ctx = canvas.getContext("2d")!;
  const hue = Math.floor(Math.random() * 360);
  const sky = ctx.createLinearGradient(0, 0, 0, 900);
  sky.addColorStop(0, `hsl(${hue} 55% 62%)`);
  sky.addColorStop(1, `hsl(${(hue + 40) % 360} 60% 30%)`);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 1200, 900);
  for (let i = 0; i < 16; i++) {
    ctx.fillStyle = `hsla(${(hue + i * 23) % 360} 75% 72% / .32)`;
    ctx.beginPath();
    ctx.arc(Math.random() * 1200, Math.random() * 900, 30 + Math.random() * 150, 0, 7);
    ctx.fill();
  }
  ctx.fillStyle = "rgb(0 0 0 / .35)";
  ctx.fillRect(0, 700, 1200, 200);
  ctx.fillStyle = "#fff";
  ctx.font = "600 64px system-ui";
  ctx.fillText(name, 60, 790);
  ctx.font = "34px system-ui";
  ctx.fillText(`Fake photo ${n} · ${new Date().toLocaleString()}`, 60, 848);
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
}
async function fakePhotos(w: ChatWin, count: number, caption: string) {
  w.stick = true;
  try {
    for (let i = 1; i <= count; i++) {
      const blob = await fakePhoto(w.name, i);
      await api("POST", `/api/contacts/${w.id}/media?kind=image&caption=${encodeURIComponent(i === 1 ? caption : "")}`, blob, "image/jpeg");
    }
  } catch (error) {
    fail(error);
  }
}

// ---- The bar ----

function ask(id: string, onOk: () => Promise<unknown>) {
  const d = $<HTMLDialogElement>(id);
  d.onclose = () => { if (d.returnValue === "ok") onOk().catch(fail); d.returnValue = ""; };
  d.showModal();
}
/** One contact for each line: a name, a number, or the two. A part with 7 or more digits and no letter is the number. */
function parseContacts(text: string) {
  const out: { name: string; waId: string }[] = [];
  for (const line of text.split("\n")) {
    const parts = line.split(/[,;\t]/).map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) continue;
    const entry = { name: "", waId: "" };
    for (const part of parts) {
      const d = part.replace(/\D/g, "");
      if (!entry.waId && d.length >= 7 && !/[^\d\s()+.-]/.test(part)) entry.waId = d;
      else if (!entry.name) entry.name = part;
    }
    out.push(entry);
  }
  return out;
}
function addContacts() {
  $<HTMLInputElement>("add-prefix").value = $<HTMLInputElement>("add-prefix").value || state!.config.numberPrefix;
  const sets = $<HTMLSelectElement>("add-names");
  sets.replaceChildren(...state!.config.nameSets.map((key) => new Option(({ en: "English", es: "Spanish" } as Record<string, string>)[key] ?? key, key)));
  sets.value = state!.config.names;
  ask("d-add", async () => {
    if (sets.value !== state!.config.names) await api("POST", "/api/config", { names: sets.value });
    const list = parseContacts($<HTMLTextAreaElement>("add-list").value);
    const prefix = $<HTMLInputElement>("add-prefix").value;
    const out = await api<{ contacts: string[] }>("POST", "/api/contacts", list.length ? { contacts: list, prefix } : { count: Number($<HTMLInputElement>("add-count").value) || 1, prefix });
    openNext = new Set($<HTMLInputElement>("add-open").checked ? out.contacts : []);
    $<HTMLTextAreaElement>("add-list").value = "";
    await load();
  });
}
$<HTMLButtonElement>("b-add").onclick = addContacts;
$<HTMLButtonElement>("b-add2").onclick = addContacts;
$<HTMLButtonElement>("b-all").onclick = () => { $<HTMLInputElement>("all-conc").value = String(state!.config.concurrency); ask("d-all", async () => {
  const text = $<HTMLInputElement>("all-text").value.trim();
  if (!text) return;
  if (Number($<HTMLInputElement>("all-conc").value) !== state!.config.concurrency) await api("POST", "/api/config", { concurrency: Number($<HTMLInputElement>("all-conc").value) });
  const body: { text: string; spreadSeconds: number; waIds?: string[] } = { text, spreadSeconds: Number($<HTMLInputElement>("all-spread").value) || 0 };
  if ($<HTMLInputElement>("all-open").checked) body.waIds = state!.contacts.filter((g) => !layout.wins[g.waId].min).map((g) => g.waId);
  await api("POST", "/api/broadcast", body);
}); };
$<HTMLInputElement>("autosave").onchange = () => api("POST", "/api/config", { autosave: $<HTMLInputElement>("autosave").checked }).catch((error) => { fail(error); load(); });
$<HTMLButtonElement>("b-reset").onclick = () => ask("d-reset", () => api("POST", "/api/reset"));
$<HTMLButtonElement>("b-free").onclick = () => setMode("free");
$<HTMLButtonElement>("b-tile").onclick = () => setMode("tile");
$<HTMLButtonElement>("b-list").onclick = () => setMode("list");
$<HTMLButtonElement>("b-feed").onclick = () => setMode("feed");
$<HTMLButtonElement>("b-arr").onclick = arrange;
$<HTMLButtonElement>("b-phone").onclick = () => { layout.phone = !layout.phone; applyView(); save(); };
$<HTMLButtonElement>("b-big").onclick = () => setBig(true);
$<HTMLButtonElement>("exit").onclick = () => setBig(false);
$<HTMLButtonElement>("b-log").onclick = () => {
  const on = $("log").classList.toggle("on");
  if (on) load().then(() => { if (step === null) $("log").scrollTop = $("log").scrollHeight; }).catch(fail);
  else if (step !== null) toNow();
  $<HTMLButtonElement>("b-log").setAttribute("aria-pressed", String(on));
  setTimeout(() => dispatchEvent(new Event("resize")), 260);
};
$<HTMLButtonElement>("b-openall").onclick = () => {
  for (const [id, w] of wins) { layout.wins[id].min = false; w.root.hidden = false; w.msgs.scrollTop = w.msgs.scrollHeight; }
  sync();
};
$<HTMLButtonElement>("b-minall").onclick = () => {
  for (const [id, w] of wins) { layout.wins[id].min = true; w.root.hidden = true; }
  focused = null;
  sync();
};

// ---- Tools: faults, the clock, autopilot, record and replay, prices ----

function money(n: number | undefined) {
  const value = Number(n) || 0;
  // A price below 1 has four decimal places, with no more than two zeros removed. A larger one has two.
  return `${state!.prices.currency} ${Math.abs(value) < 1 ? value.toFixed(4).replace(/0{1,2}$/, "") : value.toFixed(2)}`;
}
function hoursText(ms: number) {
  const h = ms / 3600_000;
  return Math.abs(h) >= 48 ? `${(h / 24).toFixed(1).replace(".0", "")} days` : `${h.toFixed(1).replace(".0", "")} h`;
}
function renderFlags() {
  const box = $("flags");
  box.textContent = "";
  const add = (text: string, tab: string, title: string) => {
    const b = el("button", "flag", text);
    b.title = title;
    b.onclick = () => openTools(tab);
    box.append(b, " ");
  };
  if (step !== null) {
    const b = el("button", "flag", fileLine ? `File: ${fileLine.name}` : "A moment of the past");
    b.title = "The chats are as they were at the selected request. Select to go back to now.";
    b.onclick = () => toNow();
    box.append(b, " ");
  }
  const f = state!.faults;
  if (f.duplicate || f.delayMs || f.shuffleStatuses || f.retry || f.graph !== "none") add("Faults on", "faults", "The sandbox causes failures on purpose. Select to change them.");
  if (state!.clockOffset) add(`Clock ${state!.clockOffset > 0 ? "+" : "−"} ${hoursText(Math.abs(state!.clockOffset))}`, "clock", "The clock of the sandbox is not the real time.");
  if (state!.recording) add(`Recording: ${state!.recording.steps} steps`, "record", "A record of the session is in progress.");
}

let toolsTab = "faults";
function openTools(tab?: string, contactId?: string) {
  toolsTab = tab || toolsTab;
  renderTools(true, contactId);
  if (!$<HTMLDialogElement>("d-tools").open) $<HTMLDialogElement>("d-tools").showModal();
}
/** `fill`: also write the values of the server into the fields. Without it, only the texts that show the state change. */
function renderTools(fill: boolean, contactId?: string) {
  for (const b of document.querySelectorAll<HTMLElement>(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === toolsTab));
  for (const pane of document.querySelectorAll<HTMLElement>(".pane")) pane.hidden = pane.dataset.pane !== toolsTab;
  const f = state!.faults;
  if (fill) {
    $<HTMLInputElement>("f-dup").value = String(Math.round(f.duplicate * 100));
    $<HTMLInputElement>("f-delay").value = String(f.delayMs / 1000);
    $<HTMLInputElement>("f-shuffle").checked = f.shuffleStatuses;
    $<HTMLInputElement>("f-retry").checked = f.retry;
    $<HTMLSelectElement>("f-graph").value = f.graph;
    $<HTMLInputElement>("f-rate").value = String(Math.round(f.graphRate * 100));
    const sel = $<HTMLSelectElement>("a-for");
    sel.textContent = "";
    for (const [value, label] of [["all", `All ${state!.contacts.length} contacts`], ["open", "The contacts with an open window"], ...state!.contacts.map((g) => [g.waId, g.name])]) {
      const o = el("option", "", label);
      o.value = value;
      sel.append(o);
    }
    if (contactId) sel.value = contactId;
    const one = state!.contacts.find((g) => g.waId === sel.value);
    if (one && one.auto) {
      $<HTMLSelectElement>("a-buttons").value = one.auto.buttons;
      $<HTMLInputElement>("a-text").value = one.auto.text;
      $<HTMLInputElement>("a-min").value = String(one.auto.minSeconds);
      $<HTMLInputElement>("a-max").value = String(one.auto.maxSeconds);
      $<HTMLInputElement>("a-limit").value = String(one.auto.limit);
      $<HTMLInputElement>("a-silent").value = String(one.auto.silent ? 100 : 0);
    }
    fillPrices();
  }
  $("c-now").textContent = "";
  $("c-now").append("Time of the sandbox: ", el("b", "", new Date(state!.now).toLocaleString()), state!.clockOffset ? ` (the real time ${state!.clockOffset > 0 ? "plus" : "minus"} ${hoursText(Math.abs(state!.clockOffset))})` : " (the real time)");
  const on = state!.contacts.filter((g) => g.auto);
  $("a-stat").textContent = on.length ? `${on.length} contacts on autopilot, ${on.filter((g) => g.auto!.silent).length} of them silent.` : "No contact on autopilot.";
  $("r-stat").textContent = state!.recording ? `Recording since ${time(state!.recording.startedAt)}: ${state!.recording.steps} steps.` : "No record in progress.";
  $<HTMLButtonElement>("r-start").hidden = Boolean(state!.recording);
  $<HTMLButtonElement>("r-stop").hidden = !state!.recording;
  const sum = $("p-sum");
  sum.textContent = "";
  sum.append(el("b", "", `Total ${money(state!.totals.cost)}`), ` · ${state!.totals.free} with no charge · ` + Object.entries(state!.categories).map(([k, v]) => `${k} ${v.count} (${money(v.cost)})`).join(" · "));
}
for (const b of document.querySelectorAll<HTMLElement>(".tabs button")) b.onclick = () => { toolsTab = b.dataset.tab as string; renderTools(true); };
$<HTMLButtonElement>("b-tools").onclick = () => openTools();
$<HTMLButtonElement>("tools-x").onclick = () => $<HTMLDialogElement>("d-tools").close();
$("totals").onclick = () => openTools("prices");

function postFaults() {
  api("POST", "/api/faults", { duplicate: Number($<HTMLInputElement>("f-dup").value) / 100, delayMs: Number($<HTMLInputElement>("f-delay").value) * 1000, shuffleStatuses: $<HTMLInputElement>("f-shuffle").checked, retry: $<HTMLInputElement>("f-retry").checked, graph: $<HTMLSelectElement>("f-graph").value, graphRate: Number($<HTMLInputElement>("f-rate").value) / 100 }).catch(fail);
}
for (const id of ["f-dup", "f-delay", "f-shuffle", "f-retry", "f-graph", "f-rate"]) $(id).onchange = postFaults;
$<HTMLButtonElement>("f-off").onclick = () => api("POST", "/api/faults", { duplicate: 0, delayMs: 0, shuffleStatuses: false, retry: false, graph: "none", graphRate: 1 }).then(load).then(() => renderTools(true)).catch(fail);

for (const b of document.querySelectorAll<HTMLElement>("[data-h]")) b.onclick = () => api("POST", "/api/clock", { advanceHours: Number(b.dataset.h) }).catch(fail);
$<HTMLButtonElement>("c-adv").onclick = () => api("POST", "/api/clock", { advanceHours: Number($<HTMLInputElement>("c-hours").value) || 0 }).catch(fail);
$<HTMLButtonElement>("c-reset").onclick = () => api("POST", "/api/clock", { reset: true }).catch(fail);

function autoTargets(): string[] | undefined {
  const v = $<HTMLSelectElement>("a-for").value;
  if (v === "all") return undefined;
  if (v === "open") return state!.contacts.filter((g) => !layout.wins[g.waId].min).map((g) => g.waId);
  return [v];
}
$<HTMLButtonElement>("a-set").onclick = () => api("POST", "/api/auto", { waIds: autoTargets(), silentShare: Number($<HTMLInputElement>("a-silent").value) / 100, auto: { buttons: $<HTMLSelectElement>("a-buttons").value, text: $<HTMLInputElement>("a-text").value, minSeconds: Number($<HTMLInputElement>("a-min").value), maxSeconds: Number($<HTMLInputElement>("a-max").value), limit: Number($<HTMLInputElement>("a-limit").value) } }).catch(fail);
$<HTMLButtonElement>("a-off").onclick = () => api("POST", "/api/auto", { waIds: autoTargets(), auto: null }).catch(fail);
$<HTMLSelectElement>("a-for").onchange = () => renderTools(false);

/** Saves a session as a file of the browser. Gives the name of the file. */
function download(session: ApiSession): string {
  const a = el("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(session, null, 2)], { type: "application/json" }));
  a.download = `session-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "")}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return a.download;
}
function reportText(report: ApiReport): string {
  const lines = [`${report.ok ? "Same" : "DIFFERENT"}: ${report.compared} messages of the business compared, ${report.differences.length} differences, ${report.ms} ms.`];
  for (const d of report.differences) {
    lines.push(`\nStep ${d.step}, ${d.contact || "the sandbox"}: ${d.kind}${d.message ? ": " + d.message : ""}`);
    if (d.expected) lines.push(`  in the record: ${JSON.stringify(d.expected)}`);
    if (d.got) lines.push(`  now:           ${JSON.stringify(d.got)}`);
  }
  return lines.join("\n");
}
$<HTMLButtonElement>("r-start").onclick = () => api("POST", "/api/recording/start").catch(fail);
$<HTMLButtonElement>("r-stop").onclick = async () => {
  try {
    const { session } = await api<{ session: ApiSession | null }>("POST", "/api/recording/stop");
    if (!session) return;
    const name = download(session);
    const out = $("r-out");
    out.hidden = false;
    out.textContent = `Saved ${name}: ${session.steps.length} steps, ${session.contacts.length} contacts.`;
  } catch (error) { fail(error); }
};
$<HTMLButtonElement>("r-run").onclick = async () => {
  const f = $<HTMLInputElement>("r-file").files![0];
  const out = $("r-out");
  if (!f) return fail("Select a session file first.");
  out.hidden = false;
  out.textContent = "The replay runs…";
  $<HTMLButtonElement>("r-run").disabled = true;
  try {
    const report = await api<ApiReport>("POST", "/api/replay", { session: JSON.parse(await f.text()), options: { timeoutMs: Number($<HTMLInputElement>("r-timeout").value) * 1000 } });
    out.textContent = reportText(report);
    out.classList.toggle("bad", !report.ok);
  } catch (error) {
    out.textContent = String((error as Error).message || error);
  } finally {
    $<HTMLButtonElement>("r-run").disabled = false;
  }
};

const CATS = ["marketing", "utility", "authentication", "service"] as const;
function priceRow(row: Partial<ApiPriceRow>) {
  const tr = el("tr");
  const keys: (keyof ApiPriceRow)[] = ["prefix", "label", ...CATS];
  for (const k of keys) {
    const input = el("input");
    input.dataset.k = k;
    input.value = String(row[k] ?? "");
    if (k === "prefix") { input.placeholder = "all"; input.inputMode = "numeric"; }
    else if (k !== "label") { input.type = "number"; input.min = "0"; input.step = "0.0001"; }
    const td = el("td");
    td.append(input);
    tr.append(td);
  }
  const x = el("button", "btn small", "Remove");
  x.type = "button";
  x.onclick = () => tr.remove();
  const td = el("td");
  td.append(x);
  tr.append(td);
  return tr;
}
function fillPrices() {
  $<HTMLInputElement>("p-cur").value = state!.prices.currency;
  $<HTMLInputElement>("p-free").value = String(state!.prices.freeServicePerMonth);
  const body = $("p-rows");
  body.textContent = "";
  for (const row of state!.prices.rows.length ? state!.prices.rows : [{ prefix: "", label: "All numbers" }]) body.append(priceRow(row));
  const tpl = $("p-tpl");
  tpl.textContent = "";
  if (state!.templates.length === 0) tpl.append(el("div", "note", "A message that is not a template is a service message. The category of each template shows here after the business sends it."));
  for (const name of state!.templates) {
    const label = el("label", "check", `Template ${name} `);
    const sel = el("select");
    sel.dataset.tpl = name;
    for (const c of CATS.slice(0, 3)) { const o = el("option", "", c); o.value = c; sel.append(o); }
    sel.value = state!.prices.templates[name] || "utility";
    label.append(sel);
    tpl.append(label);
  }
}
$<HTMLButtonElement>("p-addrow").onclick = () => $("p-rows").append(priceRow({}));
$<HTMLButtonElement>("p-save").onclick = async () => {
  const rows = [...$("p-rows").children].map((tr) => Object.fromEntries([...tr.querySelectorAll("input")].map((i) => [i.dataset.k as string, i.value])));
  const templates = Object.fromEntries([...document.querySelectorAll<HTMLSelectElement>("[data-tpl]")].map((s) => [s.dataset.tpl as string, s.value]));
  try {
    const prices = await api("POST", "/api/prices", { currency: $<HTMLInputElement>("p-cur").value, freeServicePerMonth: Number($<HTMLInputElement>("p-free").value), rows, templates });
    localStorage.setItem("wacs-prices", JSON.stringify(prices));
    await load();
    renderTools(true);
  } catch (error) { fail(error); }
};
// The sandbox keeps the prices in memory. After a restart, the browser gives them back.
let pricesBack = false;
function restorePrices() {
  if (pricesBack || !state) return;
  pricesBack = true;
  if (state!.prices.rows.length) return;
  try {
    const kept: Partial<ApiPrices> | null = JSON.parse(localStorage.getItem("wacs-prices") || "null");
    if (kept && kept.rows && kept.rows.length) api("POST", "/api/prices", kept).catch(() => {});
  } catch {}
}

/** Two seconds of a tone, as a WAV file. A real voice note is audio/ogg with the opus codec. */
function fakeVoice() {
  const rate = 8000, n = rate * 2;
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin((i / rate) * 2 * Math.PI * (300 + 200 * Math.sin((i / rate) * 6))) * 9000 * Math.min(1, (n - i) / 2000), true);
  return new Blob([buf], { type: "audio/wav" });
}

// A chat link of the app under test arrives as /#text=<text>. The next window that gets the focus takes the text.
const filled = /^#text=(.*)$/.exec(location.hash);
if (filled) {
  pendingText = decodeURIComponent(filled[1]);
  history.replaceState(null, "", location.pathname);
  if (pendingText) {
    $("pending").textContent = `Chat link: “${pendingText}”. Select a contact to write it.`;
    $("pending").hidden = false;
  }
}

// ---- Colors: of the system, light or dark. The chat background is a drawing made here, with the color of the theme. ----

const DOODLES = '<path d="M30 38c-8-6-12-10-12-15a6 6 0 0 1 12-3a6 6 0 0 1 12 3c0 5-4 9-12 15z"/><path d="M100 16l3.5 8 8.5.8-6.5 5.7 2 8.5-7.5-4.6-7.5 4.6 2-8.5-6.5-5.7 8.5-.8z"/><ellipse cx="175" cy="28" rx="10" ry="13"/><path d="M175 41v4c-4 6 4 8 0 16"/><path d="M12 95c6-8 10 8 16 0s10 8 16 0"/><rect x="75" y="86" width="22" height="18" rx="2"/><path d="M75 92h22M86 86v18M86 86c-6-8-12 0 0 0c6-8 12 0 0 0"/><circle cx="148" cy="103" r="4"/><path d="M152 103V84l12-3v17"/><circle cx="160" cy="98" r="4"/><circle cx="212" cy="92" r="7"/><path d="M26 150l18 6-18 6zM26 148v26"/><path d="M95 157v16M87 165h16"/><path d="M162 150a12 12 0 1 0 6 18a10 10 0 0 1-6-18z"/><path d="M207 150h16l-3 14a5 5 0 0 1-10 0zM215 169v8m-5 0h10"/><path d="M24 218l8-8 8 8 8-8 8 8"/><path d="M106 222v-10h28v10zM106 216c5 4 9-4 14 0s9-4 14 0M120 212v-6"/><path d="M190 207v16M182 215h16M184.500 209.500l11 11M195.500 209.500l-11 11"/><circle cx="60" cy="62" r="1.600"/><circle cx="135" cy="58" r="1.600"/><circle cx="205" cy="125" r="1.600"/><circle cx="55" cy="128" r="1.600"/><circle cx="120" cy="135" r="1.600"/><circle cx="72" cy="195" r="1.600"/><circle cx="160" cy="195" r="1.600"/><circle cx="225" cy="60" r="1.600"/>';
let theme: string = ["light", "dark"].includes(localStorage.getItem("wacs-theme") as string) ? localStorage.getItem("wacs-theme") as string : "auto";
const systemDark = matchMedia("(prefers-color-scheme:dark)");
function applyTheme() {
  const dark = theme === "dark" || (theme === "auto" && systemDark.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const stroke = getComputedStyle(document.documentElement).getPropertyValue("--doodle").trim();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${DOODLES}</svg>`;
  document.documentElement.style.setProperty("--pattern", `url("data:image/svg+xml,${encodeURIComponent(svg)}")`);
  for (const k of ["auto", "light", "dark"]) $("t-" + k).setAttribute("aria-pressed", String(theme === k));
}
for (const k of ["auto", "light", "dark"]) $("t-" + k).onclick = () => { theme = k; localStorage.setItem("wacs-theme", k); applyTheme(); };
systemDark.addEventListener("change", applyTheme);
applyTheme();

setMode(layout.mode);
document.addEventListener("visibilitychange", () => { if (state) sync(); });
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
