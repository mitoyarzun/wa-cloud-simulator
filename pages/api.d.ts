// Ambient types for the state that `GET /api/state` returns. They come from `snapshot` in src/sandbox.ts.
// This file has no import and no export, so each page script sees these types as globals.

type ApiCategory = "marketing" | "utility" | "authentication" | "service";

interface ApiMedia {
  id?: string;
  mime: string;
  url: string;
  voice?: true;
  /** For a document of the business. */
  filename?: string;
}

interface ApiTemplate {
  name: string;
  language: string;
  params: { component: string; value: string }[];
}

interface ApiMessage {
  id: string;
  dir: "in" | "out";
  at: number;
  type: string;
  status: string;
  text?: string;
  header?: string;
  footer?: string;
  error?: string;
  deleted?: boolean;
  note?: boolean;
  version?: string;
  reactionIn?: string;
  reactionOut?: string;
  quote?: { id: string; text: string };
  media?: ApiMedia;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  template?: ApiTemplate;
  buttons?: { id: string; title: string; description?: string; section?: string }[];
  list?: { button: string };
  link?: { label: string; url: string };
  warnings?: { field: string; message: string }[];
  webhook?: { ok: boolean; error?: string; status?: number };
  // The server adds these to a message of the business that has a price.
  category?: ApiCategory;
  cost?: number;
  free?: boolean;
}

interface ApiAuto {
  buttons: "first" | "random" | "none";
  text: string;
  minSeconds: number;
  maxSeconds: number;
  silent: boolean;
  limit: number;
  done: number;
}

interface ApiContact {
  waId: string;
  name: string;
  messages: ApiMessage[];
  lastInboundAt: number;
  unread: number;
  typing: boolean;
  counts: { text: number; interactive: number; template: number; media: number; failed: number; other?: number };
  blocked: boolean;
  noAccount: boolean;
  auto: ApiAuto | null;
  // The server adds these two in `snapshot`.
  cost: number;
  windowOpen: boolean;
}

interface ApiConfig {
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
  token: boolean;
  nameSets: string[];
  signed: boolean;
  autosave: boolean;
  dataFile: string | null;
  graphVersion: string;
  checked: string;
}

interface ApiFaults {
  duplicate: number;
  delayMs: number;
  shuffleStatuses: boolean;
  retry: boolean;
  graph: string;
  graphRate: number;
}

interface ApiPriceRow {
  prefix: string;
  label: string;
  marketing: number;
  utility: number;
  authentication: number;
  service: number;
}

interface ApiPrices {
  currency: string;
  freeServicePerMonth: number;
  rows: ApiPriceRow[];
  templates: Record<string, string>;
}

interface ApiDelivery {
  at: number;
  kind: string;
  status: number;
  error: string | null;
  ms: number;
  fault: string | null;
}

interface ApiTotals {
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

interface ApiState {
  config: ApiConfig;
  versions: string[];
  now: number;
  clockOffset: number;
  faults: ApiFaults;
  recording: { steps: number; startedAt: number } | null;
  prices: ApiPrices;
  templates: string[];
  categories: Record<string, { count: number; cost: number }>;
  totals: ApiTotals;
  contacts: ApiContact[];
  deliveries: ApiDelivery[];
}

// The saved session that the recorder writes and the replay reads (src/session.ts).
interface ApiSession {
  steps: unknown[];
  contacts: unknown[];
}

interface ApiReport {
  ok: boolean;
  compared: number;
  ms: number;
  differences: { step: number; contact?: string; kind: string; message?: string; expected?: unknown; got?: unknown }[];
}
