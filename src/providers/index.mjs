// The providers that the sandbox can stand in for. Each one is the wire format between the app under test
// and the sandbox: the requests of the app, the webhooks to it, the errors and the signature.

import { metaProvider } from "./meta.mjs";

export const PROVIDERS = {
  meta: () => metaProvider(),
};

export const DEFAULT_PROVIDER = "meta";

/** The provider with this key, or an error that lists the keys. */
export function providerOf(value) {
  const key = String(value ?? DEFAULT_PROVIDER).trim().toLowerCase();
  if (!Object.hasOwn(PROVIDERS, key)) throw new Error(`Unknown provider "${value}". Use one of: ${Object.keys(PROVIDERS).join(", ")}.`);
  return PROVIDERS[key]();
}
