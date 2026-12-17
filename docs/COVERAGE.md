# Coverage

wa-cloud-simulator follows the documents of **Graph API v27.0**. An author read the pages on **15 December 2026**.
The pages are under `https://developers.facebook.com/documentation/business-messaging/whatsapp`.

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
| type `interactive`, `list`, `flow` and others | No | |
| type `image`, `video`, `audio`, `document` by `link` or `id`, caption 1024 | Yes, with no check of the file | Official |
| type `template` (name, language, components) | Yes, with no check against a template | Official |
| type `location` | Yes | Official |
| type `reaction`. Only the `sent` status follows | Yes | Official |
| `context.message_id` (a quoted reply) | Yes | Official |
| `status: "read"` with `typing_indicator` | Yes | Not checked on 15 December 2026 |
| `GET /<media id>`, then the download of `url` | Yes | Official |
| The media address is valid for 5 minutes, then 404 | Yes | Official |
| The media id of a received message is valid for 7 days | Yes | Official |
| `recipient` with a business-scoped user id in place of `to` | No | Official |
| `POST /<phone id>/media` (upload by the business) | No | |
| `GET` and `POST /<account id>/subscribed_apps` | A fixed answer | Not checked |

## Webhooks to the app

| Webhook | Supported | Source |
|---|---|---|
| Signature `X-Hub-Signature-256` | Yes | Official |
| Only the status 200 is a success | Yes | Official |
| `messages`: `text` | Yes | Official |
| `messages`: `interactive` with `button_reply` and `context` | Yes | Official |
| `messages`: `image`, `video`, `audio` (with `voice`), `document` | Yes, with no `url` field | Official |
| `messages`: `reaction`. A removed reaction has no `emoji` | Yes | Official |
| `messages`: `location` | Yes | Official |
| `messages`: `unsupported` with error 131051 and `unsupported.type` | Yes | Official |
| `messages`: `context` on a plain quoted reply of a contact | Yes | Not in the documents. Official only for button and interactive replies |
| `messages`: `revoke` (a deleted message) | Yes | Official, but Meta sends it only to a number that also uses the WhatsApp Business app |
| `messages`: `edit`, `sticker`, `contacts`, `system` | No | |
| `statuses`: `sent`, `delivered`, `read` | Yes | Official |
| `statuses`: `pricing` with `type`, `category`, `subtype` | Yes, on `sent` and `delivered` | Official. The pages do not agree on which statuses have it |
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
| The lint warns of a field that the documents do not name | Meta: error 100 for "unsupported or misspelled parameters". No page says when |
| The lint warns of two buttons with the same id or title | Official: "must be unique". The error of Meta is not in the documents |

## Not modeled, and not checked

- **The business-scoped user id** (`user_id`, `from_user_id`, `recipient_user_id`). The fields exist in the Meta documents. The sandbox identifies a contact only by the number.
- **No payload is compared with a capture from Meta.** Each shape comes from the documents, read on 15 December 2026.
- **The interface has no automatic test.** These parts were not used by a click: the Clock tab, the Record and replay tab with a file, the action menu of a message, and the Autosave checkbox.
- **The MCP server was not used with a client of a different author.** The authors wrote it from the specification at `https://modelcontextprotocol.io/specification`, revisions 2025-11-25 and 2026-07-28, read on 17 December 2026. The tests use a client of this project.
- **Ideas, not built:** an `llms.txt` if the project gets a documentation site.
