// The providers that the sandbox can stand in for. Each one is the wire format between the app under test
// and the sandbox: the requests of the app, the webhooks to it, the errors and the signature.

import { dialog360Provider } from "./dialog360.js";
import { kapsoProvider } from "./kapso.js";
import { metaProvider } from "./meta.js";
import { twilioProvider } from "./twilio.js";
import type { Provider } from "../types.js";

export const PROVIDERS: Record<string, () => Provider> = {
  meta: () => metaProvider({ uploads: true }),
  twilio: () => twilioProvider(),
  "360dialog": () => dialog360Provider(),
  kapso: () => kapsoProvider("kapso"),
  "kapso-meta": () => kapsoProvider("meta"),
};

export const DEFAULT_PROVIDER = "meta";

/** The provider with this key, or an error that lists the keys. */
export function providerOf(value: unknown): Provider {
  const key = String(value ?? DEFAULT_PROVIDER).trim().toLowerCase();
  if (!Object.hasOwn(PROVIDERS, key)) throw new Error(`Unknown provider "${value}". Use one of: ${Object.keys(PROVIDERS).join(", ")}.`);
  return PROVIDERS[key]();
}
