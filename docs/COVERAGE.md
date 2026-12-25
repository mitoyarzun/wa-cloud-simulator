# Coverage

wa-cloud-simulator follows the documents of **Graph API v27.0**. An author read the pages on **15 December 2026**.
The pages are under `https://developers.facebook.com/documentation/business-messaging/whatsapp`.
The rows about `list` and `list_reply` were read on **25 December 2026**, in stored copies of the pages from October 2026.
The rows about uploads and media ids are newer: read on 25 December 2026, from stored copies of the media and image pages
of October 2026 and a copy of the error page with no date.

"Source" tells how sure each row is:

- **Official**: read on a current Meta page.
- **Old page**: read on a copy of an older Meta page. The current page does not have it.
- **Not in the documents**: no Meta page says it. The sandbox uses the most common report, or a guess.

No row is compared with a capture from the real API. Test with a real number before a release.

## Requests of the business

| Request | Supported | Source |
|---|---|---|
| `POST /<phone id>/messages`, type `text`, 4096 characters, `preview_url` | Yes | Official |
| type `interactive`, `button`: 1 to 3 buttons, title 20, id 256, body 1024, footer 60 | Yes | Official |
| interactive header text of 60 characters | Lint warning | Official for `cta_url`, old page for buttons |
| type `interactive`, `cta_url`: `display_text` 20 | Yes | Official |
| type `interactive`, `list`: 1 to 10 sections, 1 to 10 rows in all sections together, row `id` and `title`, optional `description` | Yes. A different number, or a missing part, gets error 100 | Official |
| `list` lengths: body 4096, footer 60, header text 60, `action.button` 20, section title 24, row id 200, row title 24, row description 72 | Lint warning, and error 100 with `--strict` | Official. An older page gives 1024 for the body |
| `list`: a header that is not a text, two rows with the same id | Lint warning, and error 100 with `--strict` | Official: "Supports `text` header type only" and "Unique row identifier" |
| `list`: a section with no title | Lint warning. Error 100 with `--strict` when the list has more than one section | The pages do not agree: one always needs it, the API reference only with more than one section |
| type `interactive`, `flow` and others | No | |
| type `image`, `video`, `audio`, `document` by `link`, caption 1024 | Yes, with no check of the file | Official |
| type `image`, `video`, `audio`, `document` by `id`: the id of an upload, or of a received message | Yes | Official |
| A media id that does not exist or is too old: error 131009 as the answer | Yes | The code and its text are official. That Meta gives this code here is a guess |
| A file of a type that is not for this kind of message | Lint warning. Meta can send a `failed` status with 131053 | Code official. The sandbox does not send that status |
| type `template` (name, language, components) | Yes, with no check against a template | Official |
| type `location` | Yes | Official |
| type `reaction`. Only the `sent` status follows | Yes | Official |
| `context.message_id` (a quoted reply) | Yes | Official |
| `status: "read"` with `typing_indicator` | Yes | Not checked on 15 December 2026 |
| `GET /<media id>`, then the download of `url` | Yes | Official |
| The download of `url` needs the access token: status 401 and error 190 with none | Yes | Official: "the request will fail". The status and the code are a guess |
| The media address is valid for 5 minutes, then 404 | Yes | Official |
| The media id of a received message is valid for 7 days | Yes | Official |
| `recipient` with a business-scoped user id in place of `to` | No | Official |
| `POST /<phone id>/media`: a multipart form with `messaging_product`, `type` and `file`. The answer is `{"id"}` | Yes | Official. One reference page does not name `type`; the media page says that it is required |
| Upload types and limits: audio (AAC, AMR, MP3, M4A, OGG) 16 MB, documents (TXT, PDF, Word, Excel, PowerPoint) 100 MB, images (JPEG, PNG) 5 MB, video (3GP, MP4) 16 MB, stickers (WebP) 500 KB | Yes. The sandbox does not read the file, so it does not check the codec, the color mode, or the 100 KB of a static sticker | Official. That 1 MB is 1024 x 1024 bytes is a guess |
| A wrong upload: status 400 and error 100 | Yes | Not in the documents. The code and the text are a guess |
| The media id of an upload is valid for 30 days | Yes | Official |
| `DELETE /<media id>`, and `phone_number_id` on `GET /<media id>` | No | Official |
| `GET` and `POST /<account id>/subscribed_apps` | A fixed answer | Not checked |

## Webhooks to the app

| Webhook | Supported | Source |
|---|---|---|
| Signature `X-Hub-Signature-256` | Yes | Official |
| Only the status 200 is a success | Yes | Official |
| `messages`: `text` | Yes | Official |
| `messages`: `interactive` with `button_reply` and `context` | Yes | Official |
| `messages`: `interactive` with `list_reply` (`id`, `title`, `description`) and `context` | Yes | Official. A row with no description gives no `description` field: a guess |
| `messages`: `image`, `video`, `audio` (with `voice`), `document` | Yes, with no `url` field | Official |
| `messages`: `reaction`. A removed reaction has no `emoji` | Yes | Official |
| `messages`: `location` | Yes | Official |
| `messages`: `unsupported` with error 131051 and `unsupported.type` | Yes | Official |
| `messages`: `context` on a plain quoted reply of a contact | Yes | Not in the documents. Official only for button and interactive replies |
| `messages`: `revoke` (a deleted message) | Yes | Official, but Meta sends it only to a number that also uses the WhatsApp Business app |
| `messages`: `edit`, `sticker`, `contacts`, `system` | No | |
| `statuses`: `sent`, `delivered`, `read` | Yes | Official |
| `statuses`: `pricing` with `type`, `category`, `subtype` | Yes, on `sent` and `delivered` | Official. The pages do not agree on which statuses have it |
| `statuses`: `biz_opaque_callback_data`, when the send request has it. 512 characters | Yes, on each status | Official. The limit is from an old page |
| `statuses`: `conversation` | No | Official: v24.0 and later do not send it |
| `statuses`: `played` | No | |
| `statuses`: `failed` with `errors` (`code`, `title`, `message`, `error_data.details`, `href`) | Yes | Official |
| Fields `user_id`, `from_user_id`, `recipient_user_id` | No | Official |
| Many messages or statuses in one request | No. One for each request | Official: Meta can send up to 1000 |

## Behavior

| Behavior of the sandbox | Source |
|---|---|
| A message outside the 24-hour window: answer 200, then a `failed` status with 131047 | Not in the documents. Common report |
| A message to a contact that blocked the business: answer 200, then `failed` with 131026 | Not in the documents. Common report |
| A message to a number with no account: answer 200, then `failed` with 131026 | Not in the documents. 131026 names this cause |
| No webhook when a contact blocks the business | The documents have no such webhook |
| Rate limit fault: error 130429 as the answer, with HTTP status 400 | Code and text official. Status from an old page |
| Server fault: error 131000 as the answer, with HTTP status 500 | Code and text official. Status from an old page |
| Webhooks can arrive two times, late and out of order | Official |
| New tries after a failure: at once, after 3 s, after 12 s | Official: "immediately", then less often for 7 days. The pauses are a guess |
| The first 1,000 service messages of each month have no charge | Official |
| A template is a utility message until you set its category | A choice of the sandbox. It does not know the templates of an account |
| A message to a number with no chat makes a contact with that number | A choice of the sandbox |
| A `to` with less than 7 or more than 15 digits: error 100 as the answer | Not in the documents. The code is a guess |
| The lint warns of a field that the documents do not name | Meta: error 100 for "unsupported or misspelled parameters". No page says when |
| `--strict`: error 100 for a length over its limit, for two buttons with the same id or title, and for the `list` rules above | The limits are official. Error 100 has the note "Ensure your parameter is under any length restriction". The exact code and text of each case are a guess |
| The lint warns of two buttons with the same id or title | Official: "must be unique". The error of Meta is not in the documents |

## Not modeled, and not checked

- **The business-scoped user id** (`user_id`, `from_user_id`, `recipient_user_id`). The fields exist in the Meta documents. The sandbox identifies a contact only by the number.
- **No payload is compared with a capture from Meta.** Each shape comes from the documents, read on 15 December 2026.
- **The interface has no automatic test.** These parts were not used by a click: the Clock tab, the Record and replay tab with a file, the action menu of a message, and the Autosave checkbox.
- **The MCP server was not used with a client of a different author.** The authors wrote it from the specification at `https://modelcontextprotocol.io/specification`, revisions 2025-11-25 and 2026-07-28, read on 17 December 2026. The tests use a client of this project.
- **Ideas, not built:** an `llms.txt` if the project gets a documentation site.

## Other providers

`--provider` selects the provider that the sandbox stands in for. The rows above are for `meta`. Each other
provider is a different wire format around the same core. An author read the documents and the source of the
libraries below on **17 December 2026**.

**No provider here is compared with a capture from the real service, and no author had a key of one.**
A request that passes in the sandbox can fail at the provider. Test with a real account before a release.

### Twilio (`--provider twilio`)

Sources: the Twilio documents (Messages resource, webhook request, status callbacks, security, Content API,
typing indicator, error pages), the OpenAPI files of Twilio, the source of `twilio-node` 6.4.1 and
`twilio-python` 9.14.1, the Twilio channel of `chatwoot/chatwoot`, the Twilio adapter of `vercel/chat`, and
public logs of real WhatsApp webhooks from 2023 to 2026.

An author ran `twilio-node` 6.4.1 against the sandbox on 17 December 2026: `messages.create`, `fetch` and
`list`, `content.v1.contents.create`, `messaging.v2.typingIndicator`, `validateRequest` on each webhook, and a
TwiML answer from `twiml.MessagingResponse`. All passed. This shows that the sandbox agrees with the library,
not with the service.

| Part | Supported | Source |
|---|---|---|
| `POST /2010-04-01/Accounts/<sid>/Messages.json`: `To`, `From`, `MessagingServiceSid`, `Body`, `MediaUrl`, `ContentSid`, `ContentVariables`, `StatusCallback`, `PersistentAction` | Yes. The other parameters are read and not used | Documents and `twilio-node` |
| The answer: status 201 and the 20 fields of a Message | Yes | Documents and the OpenAPI file |
| Basic auth; `401` with code 20003 | Yes. Each pair of credentials passes | A request to the real API |
| Errors 21604, 21603, 21602, 21910, 21211, 21617, 21656 with status 400 | Yes | The codes are official. The `message` text is the title of the error page: the real text is not public |
| A message outside of the window: status 201, then a status callback `failed` with `ErrorCode=63016` | Yes | Three projects and two Twilio pages. No Twilio page says it in one sentence |
| A blocked business, a number with no account: a `failed` callback with 63024 | Yes | The code is a guess |
| Incoming webhook: a form with the parameters and the order of a real text webhook of 2026 | Yes | A public log |
| `MessageType` for kinds other than `text` and `location` | Yes: `image`, `video`, `audio`, `document`, `button`, `interactive` | Not in the documents. From memory |
| Media of a contact: `NumMedia`, `MediaUrl0`, `MediaContentType0`, the `MM` prefix | Yes. The address is on the sandbox, not on `api.twilio.com`; a client that checks the host refuses it | A public log |
| `GET .../Messages/<sid>/Media/<sid>` with Basic auth, and the same with `.json` | Yes, status 200 | Documents. An older API answered 307 |
| A location, a quoted reply (`OriginalRepliedMessageSid`) | Yes | Documents |
| A tap on a quick reply: `ButtonText`, `ButtonPayload`, `Body` | Yes | Documents and a public log |
| A selection in a list: `ListId`, `ListTitle` | Yes | `ListId`: one repository of Twilio samples. `ListTitle`: from memory |
| A reaction, a deleted message | No: Twilio has no webhook for them. The sandbox refuses the action | No source has one |
| A message of an unknown kind | Yes: an empty `Body` and `NumMedia=0` | A fixture of `vercel/chat` |
| The answer of the app: empty, TwiML (`<Message>`, `<Body>`, `<Media>`, the attributes `to` and `action`), or plain text that becomes a message | Yes | Documents |
| An answer with a different content type | The page shows error 12300 and no message goes out | Not confirmed for messages |
| `<Redirect>` in TwiML | No | |
| Status callbacks `sent`, `delivered`, `read`, `failed` to `StatusCallback`, or to `--status-url` | Yes | Documents and public logs |
| `ChannelPrefix`, `ChannelInstallSid`, `ChannelToAddress` with four hidden digits, `StructuredMessage` on `sent` | Yes. `StructuredMessage` is `true` for a Content template | Public logs. The meaning of `StructuredMessage` is a guess |
| `ErrorMessage` in a failed callback | Yes, with the title of the error page | Third-party code reads it. No Twilio page and no log has it |
| The `queued` callback of a Messaging Service, `EventType`, the fallback address | No | |
| `X-Twilio-Signature`: HMAC-SHA1 with the Auth Token over the address and the sorted parameters | Yes. It gives the test value of the Twilio page | Documents and `twilio-node` |
| `I-Twilio-Idempotency-Token`, the same for each copy of one webhook | Yes | Documents |
| A shared key with HMAC-SHA256 (`X-Twilio-Webhooks-Signature-Settings`) | No | |
| Content API: create, fetch, list, delete, approval request and fetch | Yes. The templates stay in memory, and the sandbox approves at once | Documents and the OpenAPI file |
| Content types `twilio/text`, `media`, `location`, `quick-reply`, `call-to-action` (a link), `list-picker`, `card`, `whatsapp/card` | Yes, as the nearest kind of message of the page | Documents |
| A `ContentSid` that the sandbox does not know | A template with the SID as its name. Twilio gives error 21655 for a wrong SID | |
| A list or a location outside of the window fails with 63016; each other Content template passes | Yes | Documents |
| Typing indicator: `POST /v3/Indicators/Typing.json` (JSON) and `/v2/...` (form). It also marks the message as read | Yes | Documents and `twilio-node`. The page says `whatsapp` and the schema says `WHATSAPP`: the sandbox accepts the two |
| `GET .../Messages/<sid>.json`, `GET .../Messages.json` (one page) | Yes | Documents |
| Rate limit `429` with code 20429, server error `500` with code 20500 | Yes, as faults | The body of a real 429 is not confirmed |
| More than one `MediaUrl` | The first one, with a warning | |
| Delete or change of a message, the Senders API, the Messaging Services API, scheduled messages | No | |
| Retries of a webhook: Twilio tries one more time, only after a connection failure | No. The faults of the sandbox apply | Documents |

### 360dialog (`--provider 360dialog`)

Sources: `docs.360dialog.com` (Messaging API and its OpenAPI file, version 1.57.10), the official
`360Dialog-berlin/chat-adapter`, `nyaruka/courier` (`handlers/dialog360`), `baptisteArno/typebot.io`
(`packages/whatsapp`).

| Part | Supported | Source |
|---|---|---|
| `POST /messages` with the header `D360-API-KEY`, the Meta body and the Meta answer | Yes | Documents and three libraries |
| Mark as read and the typing indicator, on `POST /messages` | Yes | Documents |
| `401` `{"error":"Invalid API key"}`; an error of Meta passes through as the Meta object | Yes | Documents; `courier` reads the two forms |
| Webhook body in the Meta format | Yes | Documents; no page says that the bytes are those of Meta |
| `x-360dialog-signature`: hex HMAC-SHA256 of the body, key = platform secret, no prefix | Yes | Partner documents and the official adapter. The adapter also accepts a `sha256=` prefix, so the form on the wire is not sure |
| No `X-Hub-Signature-256` and no `hub.challenge` request | Yes | The official adapter |
| `POST` and `GET /v1/configs/webhook` `{url, headers}`; the headers arrive with each webhook | Yes, status 200 | The OpenAPI file says 201; the sandbox page of the documents and `rapidpro` say 200 |
| `GET /<media id>` gives an address on `lookaside.fbsbx.com`; the app replaces the origin and sends the key | Yes | Documents and three libraries |
| `GET /health_status`, with `fields` | Partly: the phone number and the account, always `AVAILABLE` | Documents |
| An address of the webhook that is not HTTPS, or that has a port | Accepted. 360dialog refuses it | Documents |
| `POST /media`, `DELETE /<media id>`, templates, business profile, flows, `/waba_webhook`, `/multi_webhook` | No | |
| The rate limit of 360dialog (`400` with a text), `403 insufficient_balance` | No. The rate limit fault gives the Meta error 130429 | Documents |
| The sandbox host of 360dialog (`/v1/messages`, status 201, a smaller webhook) | No | |
| Retries of a webhook, the limit of 5 seconds | No. The faults of the sandbox apply | The documents give 7 days in one page and 24 hours in a different one |

List messages use the code of `meta`: the same request, checks, limits and `list_reply` webhook. The documents of
360dialog show the same request body. They do not show the `list_reply` webhook.

### Kapso (`--provider kapso`, or `kapso-meta` for webhooks in the Meta format)

Sources: `docs.kapso.ai` (the OpenAPI files of the WhatsApp API and of the Platform API, the webhook pages), the
official SDK `@kapso/whatsapp-cloud-api`, and the Kapso adapter of chat-sdk.

| Part | Supported | Source |
|---|---|---|
| `POST /meta/whatsapp/v<N>.<M>/<phone id>/messages` and the older `/api/meta/v<N>.<M>/...`, each version | Yes | Documents; the two paths answer on the real host |
| `X-API-Key`, or `Authorization: Bearer`; `401` `{"error":"Authorization header missing"}` | Yes | A request with no key to the real host. The OpenAPI file shows the Meta object for 401 |
| A message outside of the window: `422` with code 131047 at once, and no status webhook | Yes | The example of the OpenAPI file. Meta gives 200 and a failed status |
| Webhooks of the kind `kapso`, version v2: `whatsapp.message.received`, `.sent`, `.delivered`, `.read`, `.failed` | Yes | Documents |
| The event name in `X-Webhook-Event` only; `X-Webhook-Payload-Version`, `X-Idempotency-Key` | Yes | Documents. Some code examples of the documents read an `event` field of the body; the payload examples have none |
| `X-Webhook-Signature`: hex HMAC-SHA256 of the body, key = `secret_key` of the webhook, no prefix | Yes | Documents and the SDK |
| `message.kapso`: `direction`, `status`, `processing_status`, `origin`, `has_media`, `content`, `statuses`, `media_url`, `media_data`, `message_type_data` | Yes | Documents |
| `conversation`, with its `kapso` part on `received` and `sent` | Yes. No business-scoped user id and no username | Documents |
| The body of `whatsapp.message.read` | Yes, in the form of `.delivered` | The documents list the event and give no example |
| Webhooks of the kind `meta`: the Meta payload with `X-Webhook-Signature` and `X-Idempotency-Key` | Yes | Documents |
| `POST` and `GET /platform/v1/whatsapp/phone_numbers/<id>/webhooks` | Yes: one webhook, which gets each message event | Documents |
| `GET /<media id>` with `download_url` and `download_url_expires_at`; `GET /meta/whatsapp/media_download?token=` | Yes. `file_size` is a string, as in the example | Documents. The SDK accepts only an HTTPS download address, so its download helper fails with the sandbox |
| The same idempotency key for each new try of one webhook | Yes | Documents |
| Batches (`buffer_enabled`), conversation events, contact events, the automatic pause of a webhook | No | |
| The list endpoints (`GET .../messages`, `/conversations`, `/contacts`), `messages/batch`, templates, flows | No | |
| `402`, `409 outbound_in_flight`, `423`, `429` with `X-RateLimit-*` | No. The rate limit fault gives the Meta error 130429 | |
| The retry times of Kapso (0, 10 and 40 seconds) and the limit of 10 seconds | No. The faults of the sandbox apply | |

An author ran the SDK `@kapso/whatsapp-cloud-api` 0.4.0 against the sandbox on 17 December 2026, for the two
kinds of webhook: `messages.sendText`, `sendInteractiveButtons`, `markRead`, `media.get`, the 422 error as a
`GraphApiError`, `verifyKapsoWebhookSignature` on each webhook and `normalizeWebhook` on the Meta payload. All passed.

List messages use the code of `meta`: the same request, checks and limits, and the same `message.interactive` with
`list_reply`. The documents of Kapso show the same request body. In a webhook of the kind `kapso`,
`message.kapso.content` is the title of the row: a guess, as for a button.
