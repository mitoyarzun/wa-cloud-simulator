// The shared types of the sandbox core and of the providers.

import type { IncomingMessage, Server, ServerResponse } from "node:http";

/**
 * Raw JSON from outside: the body of an HTTP request (of the app under test or of the control API), or the
 * payload of a webhook in the format of a provider. The sandbox reads it with checks at run time.
 */
export type Json = any;

/** A value that a `catch` gets. The code reads only these fields, and each one can be missing. */
export type ErrorLike = { message?: unknown; cause?: { code?: unknown } } | null | undefined;

// ---- Prices ----

export type Category = "marketing" | "utility" | "authentication" | "service";

/** One price row. A row fits a number that starts with `prefix`. */
export type PriceRow = { prefix: string; label: string } & Partial<Record<Category, number>>;

export interface Prices {
  currency: string;
  freeServicePerMonth: number;
  rows: PriceRow[];
  /** The category of each template name. */
  templates: Record<string, Category>;
}

/** The input of `setPrices`. A missing part keeps its value. */
export interface PricesInput {
  currency?: unknown;
  freeServicePerMonth?: unknown;
  rows?: Array<Record<string, unknown> | null | undefined>;
  templates?: Record<string, unknown>;
}

/** The `pricing` part of a Meta status webhook. */
export interface Pricing {
  billable: boolean;
  pricing_model: string;
  type: string;
  category: Category;
  subtype?: string;
}

// ---- Contacts and chats ----

export interface Location {
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
}

export interface Button {
  id: string;
  title: string;
  /** True for an item of a list. */
  list?: boolean;
  /** For a row of a list message: its description, and the title of its section. */
  description?: string;
  section?: string;
}

/** A warning of the request lint. */
export interface Warning {
  field: string;
  message: string;
}

export type RecordStatus = "sent" | "delivered" | "read" | "failed";

/** One message of a chat, of the contact ("in") or of the business ("out"). */
export interface MessageRecord {
  id: string;
  dir: "in" | "out";
  at: number;
  type: string;
  status: RecordStatus;
  text?: string;
  /** For a text of the business: preview_url. */
  preview?: boolean;
  header?: string;
  footer?: string;
  buttons?: Button[];
  /** A list message in the Meta format: the text of the button that opens it. Its rows are in `buttons`. */
  list?: { button: string };
  link?: { label: string; url: string };
  media?: { id?: string; mime: string; url: string; voice?: boolean; filename?: string };
  template?: { name: string; language: string; params: Array<{ component: string; value: string }> };
  location?: Location;
  quote?: { id: string; text: string };
  /** A row that the page shows as a note, not as a message. */
  note?: boolean;
  /** The result of the webhook for a message of the contact. */
  webhook?: { ok: boolean; error?: string; status?: number };
  reactionIn?: string;
  reactionOut?: string;
  deleted?: boolean;
  warnings?: Warning[];
  /** `biz_opaque_callback_data` of the send request. Each status webhook of the message has it. */
  callbackData?: string;
  /** The Graph API version in the path of the send request. */
  version?: string;
  /** The text of a failure. */
  error?: string;
  /** The Content template of Twilio that made the message. */
  content?: { sid: string; type: string };
}

/** The counter of a contact that a message of the business adds to. */
export type MessageKind = "text" | "interactive" | "template" | "media" | "other";

export interface Counts {
  text: number;
  interactive: number;
  template: number;
  media: number;
  failed: number;
  other?: number;
}

/** The settings of a contact on autopilot. */
export interface Auto {
  buttons: "first" | "random" | "none";
  text: string;
  minSeconds: number;
  maxSeconds: number;
  silent: boolean;
  limit: number;
  /** The number of answers that the contact sent. */
  done: number;
}

export interface AutoInput {
  buttons?: unknown;
  text?: unknown;
  minSeconds?: unknown;
  maxSeconds?: unknown;
  silent?: unknown;
  limit?: unknown;
}

export interface AutoManyInput {
  waIds?: unknown[];
  auto?: AutoInput | null;
  silentShare?: unknown;
}

export interface Contact {
  waId: string;
  name: string;
  messages: MessageRecord[];
  lastInboundAt: number;
  unread: number;
  typing: boolean;
  counts: Counts;
  blocked: boolean;
  noAccount: boolean;
  auto: Auto | null;
  /** For a contact that a replay made: the number of the contact in the record. */
  replayOf?: string;
}

export interface NewContact {
  name?: unknown;
  waId?: unknown;
  prefix?: unknown;
  replayOf?: unknown;
}

export interface NewContacts {
  contacts?: Array<NewContact | null | undefined>;
  names?: unknown[];
  count?: unknown;
  prefix?: unknown;
}

export interface ContactFlags {
  blocked?: unknown;
  noAccount?: unknown;
}

/** A message that a contact sends. See `contactSends` in src/sandbox.ts. */
export interface ContactMessage {
  type: string;
  text?: unknown;
  id?: unknown;
  title?: unknown;
  contextId?: unknown;
  mediaId?: unknown;
  caption?: unknown;
  filename?: unknown;
  voice?: unknown;
  replyTo?: unknown;
  messageId?: unknown;
  emoji?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  name?: unknown;
  address?: unknown;
  kind?: unknown;
}

export interface MediaFile {
  id: string;
  at: number;
  mime: string;
  bytes: Buffer;
  sha256: string;
  /** True for a file that the business uploaded. Its id stays valid for longer than that of a file of a contact. */
  uploaded?: boolean;
}

/** A message of a contact in a form that each provider can read. The core fills the fields of its type. */
export interface InboundEvent {
  id: string;
  contact: Contact;
  type: string;
  text?: string;
  /** A tap on a reply button. `list`: the contact picked a row of a list message. */
  button?: { id: string; title: string; contextId?: string; list?: boolean; description?: string };
  file?: MediaFile;
  caption?: string;
  filename?: string;
  voice?: boolean;
  /** The message of the business that a reaction is on. */
  target?: MessageRecord;
  emoji?: string;
  location?: Location;
  /** The kind of an unsupported message. */
  kind?: string;
  quoted?: MessageRecord;
}

// ---- Faults ----

export type RequestFault = "rateLimit" | "server";

export interface Faults {
  duplicate: number;
  delayMs: number;
  shuffleStatuses: boolean;
  retry: boolean;
  graph: RequestFault | "none";
  graphRate: number;
}

export type FaultsInput = { [K in keyof Faults]?: unknown };

// ---- Webhooks ----

export type WebhookKind = "message" | "status";

/** One webhook in the list of the sandbox. */
export interface Delivery {
  at: number;
  kind: WebhookKind;
  status: number;
  error: string | null;
  ms: number;
  fault: string | null;
  payload: Json;
}

/** What a provider gets with a webhook payload: the contact and the message that the webhook is about. */
export interface DeliveryExtra {
  contact?: Contact;
  record?: MessageRecord;
  status?: RecordStatus;
  /** One id for the webhook and for each copy and new try of it. */
  deliveryId?: string;
  /** The text of the timeline, when it is not the text of the message. */
  label?: string;
  /** The event name of a Kapso webhook. */
  event?: string;
}

/** The HTTP request that carries one webhook. */
export interface WebhookRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

// ---- The timeline ----

/** A message that is new or different, or, with no message, a contact that was removed. */
export interface ChatChange {
  contact: string;
  name?: string;
  message?: MessageRecord;
}

/** One webhook of the sandbox, or one API call of the app. */
export interface TimelineEntry {
  /** The place in the timeline: 1, 2, 3 ... */
  n: number;
  /** Goes up with each change of the timeline. */
  rev: number;
  /** The clock of the sandbox. */
  at: number;
  /** The real time. A move of the clock of the sandbox does not change it. */
  realAt: number;
  dir: "webhook" | "api";
  kind: WebhookKind | "request";
  /** The number of the contact, when the request is about one. */
  contact: string | null;
  label: string;
  method: string;
  url: string;
  /** The headers with no secret in them. */
  headers: Record<string, string>;
  request: Json;
  /** 0: no answer. null: the answer did not come yet. */
  status: number | null;
  response: Json;
  error: string | null;
  ms: number;
  fault: string | null;
  /** The messages that changed at this request, up to the next one. */
  changes: ChatChange[];
}

export type TraceChats = Record<string, { name: string; messages: MessageRecord[] }>;

/** The timeline in a session file. `base`: the chats before the first entry. */
export interface Trace {
  base: TraceChats;
  entries: TimelineEntry[];
}

/** What `GET /api/timeline` gives. `id` is a different one after a reset. */
export interface TimelineView {
  id: string;
  rev: number;
  base?: TraceChats;
  entries: TimelineEntry[];
}

// ---- Configuration ----

/** The second argument of the fetch call for one webhook. */
export interface WebhookInit {
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** The function that sends a webhook. Its arguments are always of this form. */
export type FetchLike = (url: string, init: WebhookInit) => Promise<Response>;

/** The options of `createSandbox`. src/sandbox.ts describes each one. */
export interface SandboxOptions {
  provider?: string;
  webhookUrl?: string;
  appSecret?: string;
  phoneNumberId?: string;
  displayNumber?: string | number;
  businessAccountId?: string;
  windowHours?: string | number;
  concurrency?: string | number;
  dataFile?: string | null;
  autosave?: boolean;
  numberPrefix?: string | number;
  names?: string;
  token?: string;
  /** More host names that the sandbox answers to, for example the name of a tunnel. */
  allowHosts?: string[];
  /** True: a send request that breaks a documented limit gets error 100, not only a warning. */
  strict?: boolean;
  statusUrl?: string;
  signBase?: string;
  accountSid?: string;
  retryDelays?: number[];
  now?: () => number;
  fetch?: FetchLike;
  random?: () => number;
}

/** The `cfg` object: the settings of one sandbox. Some providers change a part of it at run time. */
export interface Config {
  provider: string;
  webhookUrl: string;
  appSecret: string;
  phoneNumberId: string;
  displayNumber: string;
  businessAccountId: string;
  windowHours: number;
  concurrency: number;
  dataFile: string | null;
  numberPrefix: string;
  names: string;
  token: string;
  allowHosts: string[];
  strict: boolean;
  retryDelays: number[];
  webhookHeaders: Record<string, string>;
  statusUrl: string;
  signBase: string;
  accountSid: string;
  /** The real clock, or the clock of a test. */
  realNow: () => number;
  random: () => number;
  fetch: FetchLike;
  /** The clock of the sandbox: the real time plus the hours that a person added. */
  now: () => number;
}

// ---- The provider interface ----

/** An answer of the HTTP API in the form `{ status, json }`. */
export interface Reply {
  status: number;
  json?: unknown;
  headers?: Record<string, string>;
}

export interface GraphReply extends Reply {
  json: unknown;
}

export interface HttpInput {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  path: string;
  method: string;
}

export interface IdHint {
  media?: boolean;
}

/** Why a message of the business did not arrive. */
export type FailReason = "outside" | "noAccount" | "blocked";

/** The kind of failure in a failed status. */
export type StatusReason = "outsideWindow" | "undeliverable";

export interface StatusInput {
  record: MessageRecord;
  contact: Contact;
  status: RecordStatus;
  reason?: StatusReason;
  /** True: no price part. */
  bare?: boolean;
}

export interface RevokeInput {
  id: string;
  contact: Contact;
  record: MessageRecord;
}

export interface BusinessMessageInput {
  to: string;
  record: MessageRecord;
  kind?: MessageKind;
  template?: boolean;
  quoteId?: unknown;
  warnings?: Warning[];
  version?: string | null;
  quiet?: boolean;
}

export interface BusinessMessageResult {
  contact: Contact;
  record: MessageRecord;
  outcome: "ok" | "lost" | "outside";
}

/** A list of [label, value] for the start text. */
export type Lines = Array<[string, string]>;

/** What a provider can use of the core. */
export interface ProviderContext {
  cfg: Config;
  faults: Faults;
  digits: (value: unknown) => string;
  seconds: () => string;
  now: () => number;
  random: () => number;
  nextSeq: () => number;
  contact: (waId: unknown) => Contact | null;
  contacts: () => Contact[];
  /** True when a message that is not a template can go to this number now. */
  windowOpen: (waId: unknown) => boolean;
  /** The address of this sandbox, for an address in a webhook. */
  origin: () => string;
  getMedia: (id: unknown) => MediaFile | undefined;
  addMedia: (bytes: Buffer, mime: unknown, uploaded?: boolean) => MediaFile;
  pricingOf: (record: MessageRecord) => Pricing;
  newRecord: (type: string, hint?: IdHint) => MessageRecord;
  requestFault: () => RequestFault | null;
  businessReads: (messageId: unknown, typing: unknown) => boolean;
  businessReacts: (to: string, messageId: unknown, emoji: unknown, record: MessageRecord) => boolean;
  businessMessage: (input: BusinessMessageInput) => BusinessMessageResult;
  setTyping: (contact: Contact, on: boolean) => void;
  changed: () => void;
  /** The bytes of the request. `max`: the size limit, by default 100 MB. */
  readBody: (req: IncomingMessage, max?: number) => Promise<Buffer>;
  jsonBody: (req: IncomingMessage) => Promise<Json>;
  send: (res: ServerResponse, status: number, json: unknown) => void;
}

/** The wire format between the app under test and the sandbox. */
export interface Provider {
  name: string;
  label: string;
  /** The address of the API documents of the provider. The page links to it. */
  docs: string;
  /** A new message id. */
  messageId: (ctx: ProviderContext, hint?: IdHint) => string;
  /** The text that the page shows on a message that did not arrive. */
  failText: (ctx: ProviderContext, reason: FailReason) => string;
  /** The webhook payload for a message of a contact. */
  inbound: (ctx: ProviderContext, event: InboundEvent) => Json;
  /** The webhook payload for a message that the contact deleted. No value: the provider has no such webhook. */
  revoke?: (ctx: ProviderContext, input: RevokeInput) => Json;
  /** The webhook payload for a status, or null when the provider sends none. */
  status: (ctx: ProviderContext, input: StatusInput) => Json | null;
  request: (ctx: ProviderContext, kind: WebhookKind, payload: Json, extra: DeliveryExtra) => WebhookRequest;
  /** True when the app accepted the webhook with this HTTP status. */
  accepted: (status: number) => boolean;
  /** Reads the answer of the app to a webhook. Gives an error text, or null. */
  answer?: (ctx: ProviderContext, kind: WebhookKind, res: Response, extra: DeliveryExtra) => Promise<string | null>;
  /** The requests of the app under test. Gives true when it answered. */
  handle: (ctx: ProviderContext, http: HttpInput) => Promise<boolean>;
  lines: (ctx: ProviderContext, port: number) => Lines;
  /** One send request in the Meta format. Only a provider with that format has it. */
  send?: (ctx: ProviderContext, phoneNumberId: string, body: Json, version?: string | null) => GraphReply;
}

/** A provider in the Meta format. */
export interface MetaProvider extends Provider {
  revoke: NonNullable<Provider["revoke"]>;
  send: NonNullable<Provider["send"]>;
}

/** The parts of a request path of a provider in the Meta format. */
export interface GraphRoute {
  version: string | null;
  /** The path after the version, for example ["<phone number id>", "messages"]. */
  parts: string[];
}

/** The hooks of `metaProvider`. src/providers/meta.ts describes each one. */
export interface MetaProviderOptions {
  name?: string;
  label?: string;
  docs?: string;
  uploads?: boolean;
  route?: (path: string, ctx: ProviderContext, req: IncomingMessage) => GraphRoute | null;
  authorized?: (req: IncomingMessage) => boolean;
  unauthorized?: () => GraphReply;
  sign?: (ctx: ProviderContext, body: string, extra: DeliveryExtra, kind: WebhookKind) => Record<string, string>;
  mediaFields?: (ctx: ProviderContext, req: IncomingMessage, file: MediaFile, until: number) => { url: string; [field: string]: unknown };
  closedWindow?: (ctx: ProviderContext) => GraphReply;
  unsupported?: (method: string, path: string) => GraphReply;
  onSent?: (ctx: ProviderContext, record: MessageRecord, body: Json) => void;
  routes?: (ctx: ProviderContext, http: HttpInput) => Promise<boolean>;
  lines?: Provider["lines"];
  overrides?: Partial<Provider>;
}

// ---- Sessions ----

/** A part of a text that changes between two runs. */
export interface Mask {
  pattern: string;
  replace: string;
  flags?: string;
}

/** One action of a contact in a session file. */
export interface Action {
  type: string;
  text?: string;
  title?: string;
  /** The quoted message of the business, counted from the end. */
  quote?: number;
  hours?: number;
  mime?: string;
  size?: number;
  /** The bytes of a small media file, in Base64. */
  data?: string;
  caption?: string;
  filename?: string;
  voice?: boolean;
  emoji?: string;
  /** The message that the action is on, counted from the end. */
  back?: number;
  latitude?: number;
  longitude?: number;
  name?: string;
  address?: string;
  kind?: string;
}

/** A list message: the text of the button that opens it, and its rows. */
export interface ListShape {
  button: string;
  rows: Array<{ title: string; description?: string; section?: string }>;
}

/** The parts of a message of the business that a replay compares. */
export interface Shape {
  type: string;
  failed?: boolean;
  header?: string;
  text?: string;
  footer?: string;
  buttons?: string[];
  list?: ListShape;
  link?: { label: string; url: string };
  template?: { name: string; language: string; params: string[] };
  location?: Location;
  quote?: boolean;
}

export interface SessionStep {
  /** Milliseconds from the start of the record. */
  at: number;
  /** The key of the contact. */
  contact?: string;
  do?: Action;
  expect?: Shape;
}

export interface SessionContact {
  key: string;
  name: string;
  waId: string;
}

export interface Session {
  format: string;
  version?: number;
  graphVersion?: string;
  recordedAt?: string;
  masks?: Mask[];
  contacts?: SessionContact[];
  steps: SessionStep[];
  /** True when the record is so long that its first steps are gone. */
  cut?: boolean;
  /** The requests of the record. A replay does not use them. */
  trace?: Trace;
}

export interface ReplayOptions {
  timeoutMs?: number;
  settleMs?: number;
  pace?: "answers" | "recorded";
  /** Only these contacts of the session: a number, a name or a key. */
  contacts?: string[];
  /** True: a new contact with a new number for each contact of the session. The app has no memory of it. */
  newContacts?: boolean;
}

export interface Difference {
  step: number;
  contact: string | undefined;
  kind: "missing" | "different" | "extra" | "action failed";
  expected?: unknown;
  got?: unknown;
  message?: string;
}

export interface ReplayReport {
  ok: boolean;
  steps: number;
  compared: number;
  differences: Difference[];
  ms: number;
  /** The contacts that did the actions. */
  contacts: Array<{ name: string; waId: string }>;
}

// ---- The state view and the sandbox ----

export interface Totals {
  text: number;
  interactive: number;
  template: number;
  media: number;
  other: number;
  failed: number;
  cost: number;
  free: number;
  warnings: number;
}

/** A message in the state view, with its price when it is of the business. */
export type MessageView = MessageRecord & { category?: Category; cost?: number; free?: boolean };

export type ContactView = Omit<Contact, "messages"> & { messages: MessageView[]; cost: number; windowOpen: boolean };

export type DeliveryView = Omit<Delivery, "payload">;

/** The view of the state that `GET /api/state` gives. */
export interface SandboxState {
  config: {
    provider: string;
    providerLabel: string;
    providerDocs: string;
    webhookUrl: string;
    phoneNumberId: string;
    displayNumber: string;
    windowHours: number;
    concurrency: number;
    numberPrefix: string;
    names: string;
    /** True when the control API needs a token. */
    token: boolean;
    nameSets: string[];
    signed: boolean;
    autosave: boolean;
    dataFile: string | null;
    graphVersion: string;
    checked: string;
  };
  versions: string[];
  now: number;
  clockOffset: number;
  faults: Faults;
  recording: { steps: number; startedAt: number } | null;
  prices: Prices;
  templates: string[];
  categories: Record<string, { count: number; cost: number }>;
  totals: Totals;
  contacts: ContactView[];
  deliveries: DeliveryView[];
}

/** What `createSandbox` gives. */
export interface Sandbox {
  server: Server;
  config: Config;
  snapshot: () => SandboxState;
  /** Calls `listener` after each change. Gives the function that stops it. */
  onChange: (listener: () => void) => () => boolean;
  /** Waits until `test()` gives a value that is not false, or until the time is over. Gives that value, or null. */
  waitFor: <T>(test: () => T, timeoutMs?: number) => Promise<T | null>;
  provider: Provider;
  /** The lines of the start text that say how the app under test connects. */
  lines: (port: number) => Lines;
  addContact: (input?: NewContact) => Contact;
  addContacts: (input?: NewContacts) => Contact[];
  removeContact: (waId: string) => boolean;
  setContact: (waId: string, flags?: ContactFlags) => boolean;
  contact: (waId: unknown) => Contact | null;
  contactSends: (waId: string, message: ContactMessage) => Promise<MessageRecord>;
  contactReads: (waId: string) => Promise<boolean>;
  contactDeletes: (waId: string, messageId: unknown) => Promise<boolean>;
  addMedia: (bytes: Buffer, mime: unknown) => MediaFile;
  closeWindow: (waId: string) => boolean;
  reset: () => void;
  /** One send request in the Meta format. Only for a provider with that format. */
  businessSends: (phoneNumberId: string, body: Json, version?: string | null) => GraphReply;
  advanceClock: (ms: number) => number;
  resetClock: () => void;
  setAutosave: (on: unknown) => boolean;
  setNames: (value: unknown) => string;
  flush: () => void;
  setFaults: (input?: FaultsInput) => Faults;
  setPrices: (input?: PricesInput) => Prices;
  setAuto: (waId: string, auto: AutoInput | null | undefined) => boolean;
  setAutoMany: (input?: AutoManyInput) => number;
  startRecording: () => boolean;
  stopRecording: () => Session | null;
  replay: (session: Session, options?: ReplayOptions) => Promise<ReplayReport>;
  /** The webhooks and the API calls in order. `since`: only the entries that changed after this `rev`. */
  timeline: (since?: number) => TimelineView;
  /** What the sandbox recorded since its start or its last reset, with the requests: of all contacts, or of one number. */
  session: (waId?: string) => Session;
  /** Sends the webhook `n` of the timeline again, with the same bytes. */
  resend: (n: number) => Promise<Delivery>;
}
