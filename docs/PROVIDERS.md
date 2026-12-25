# Other providers

[Back to the README](../README.md)

The sandbox can stand in for a provider that sells WhatsApp, in place of Meta. The contacts, the page, the
faults, the clock, the command line and the MCP server are the same. Only the format between your app and the
sandbox changes.

```sh
npx wa-cloud-simulator --provider twilio --webhook-url "http://localhost:3000/webhook" --app-secret "<Auth Token>"
```

| `--provider` | Your app sends to | Key of your app | Webhooks |
|---|---|---|---|
| `meta` (default) | `/v<N>.<M>/<phone number id>/messages` | `Authorization: Bearer` | Meta JSON, `X-Hub-Signature-256` |
| `twilio` | `/2010-04-01/Accounts/<sid>/Messages.json` | Basic auth | Forms, `X-Twilio-Signature`. Your app can answer with TwiML |
| `360dialog` | `/messages` | `D360-API-KEY` | Meta JSON, `x-360dialog-signature` |
| `kapso` | `/meta/whatsapp/v<N>.<M>/<phone number id>/messages` | `X-API-Key` | Kapso events (v2), `X-Webhook-Signature` |
| `kapso-meta` | The same as `kapso` | `X-API-Key` | Meta JSON, `X-Webhook-Signature` |

**No provider here is compared with the real service.** The formats come from the public documents and from the
source of open-source libraries. The official SDKs of Twilio and Kapso pass against the sandbox.
[COVERAGE.md](COVERAGE.md) lists each part, its source, and each point where the sources do not agree.

**Twilio.** The SDKs have no option for the address. Set it on the client:

```js
const client = twilio(accountSid, authToken);
client.api.baseUrl = "http://localhost:8790";        // messages
client.content.baseUrl = "http://localhost:8790";    // Content templates
client.messaging.baseUrl = "http://localhost:8790";  // typing indicator
```

- The sandbox signs with the address that it posts to, port included: validate against `http://localhost:3000/webhook`.
  If your app validates against its public address, give that address with `--sign-base "https://bot.example.com"`.
- A status callback goes to the `StatusCallback` of the message. `--status-url` sets an address for the
  messages that have none.
- Twilio has no reply buttons in a plain message. Make a Content template (`POST /v1/Content`) and send its
  `ContentSid`: the page then shows the buttons. The templates stay in memory until the sandbox stops.
- A message outside of the 24-hour window gets status 201. The failure arrives later, as a status callback with
  `ErrorCode=63016`.
- An answer of plain text to a webhook, for example `OK`, goes to the contact as a message. Twilio does the same.

**360dialog.** Use `http://localhost:8790` in place of `https://waba-v2.360dialog.io`. `--app-secret` is the
platform secret of your account. `POST /v1/configs/webhook` changes the address of the webhooks while the sandbox runs.

**Kapso.** Use `http://localhost:8790/meta/whatsapp` as the `baseUrl` of the SDK. `--app-secret` is the
`secret_key` of your webhook. A message outside of the window gets status 422 at once: Meta accepts such a
message and sends a failed status later.
