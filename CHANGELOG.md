# Changes

Each version of the package has a section here, with the newest version first. A test fails when the version
in `package.json` has no section, so add the section in the same commit as the new version number.

## 0.6.0 (not released)

### New

- **The Timeline**, in place of the Webhooks panel: each webhook and each API call of your app, in order, with the
  headers, the body and the answer. The sandbox records them all the time. Step back, and the chats show how they were
  at that moment. "Play" shows the requests in the pace that they had, slower (0.1x, 0.5x) or faster (up to 10x). It does not show
  access tokens.
- Replay of all chats, or of one, from the Timeline. The replay uses new contacts with new numbers, so that your app
  does not know them.
- "Send again" on a webhook: the same bytes and the same signature.
- "Save" puts the chats and the requests in one session file, and "Open a file" shows them again. A session file of an
  older version still replays.
- `replay --contact <who>` and `replay --new-contacts` on the command line, and the options `contacts` and `newContacts`
  of `replay`. The report has the `contacts` that did the actions.
- `session()` and `timeline` in the test library, and `/api/timeline` in the control API.

## 0.5.0 (2026-12-25)

### New

- List messages: `interactive` messages of the type `list`. The page shows the button, the sections and the rows. A
  contact picks a row, and the app gets a signed webhook with `interactive.list_reply` and `context`. This is for
  `meta`, `360dialog`, `kapso` and `kapso-meta`.
- `tap` in the test library, the client and the command line, and `tap_button` of the MCP server, pick a row of a list
  by its title. A contact on autopilot picks a row as it taps a button.
- The lint warns of a list that breaks a documented limit, and `--strict` refuses it with error 100.
- `chat --json` and `get_chat` have a `list` field with the button, the rows, their descriptions and their sections. A
  replay compares it.
- `POST /<phone id>/media`: the bot uploads a file and gets a media id, with the file types and the size limits of
  the Meta documents. The id works in an `image`, `video`, `audio` or `document` message, and in `GET /<media id>`
  with its download. It stays valid for 30 days. This is for the provider `meta` only.
- The page shows an uploaded file in the chat. An audio message of the business has a player, and a document is a link
  with its `filename`. This also applies to a message with a `link`.
- A warning on a message whose file has a type that the documents do not name for that kind of message, for example a PDF
  in an `image` message.
- In the page, the name of the provider in the top bar opens the API documents of that provider.

### Changed

- **A message with a media id that the sandbox does not know, or that is too old, gets error 131009** for the
  provider `meta`. Before, each id passed. Upload the file to the sandbox first, or use a `link`.
- The README is short now. Its reference parts are pages in `docs`, and the rules for patches are in `CONTRIBUTING.md`.

## 0.4.0 (2026-12-24)

### New

- `--strict` (`strict: true` in a test, or `WACS_STRICT=1`) refuses a send request that breaks a documented limit,
  with error 100: a text that is too long, or two buttons with the same id or title. Without it, the message passes
  with a warning, as before. Twilio does not have this option.
- Each status webhook has the `biz_opaque_callback_data` of its send request.
- The lint warns of a `biz_opaque_callback_data` with more than 512 characters.

### Changed

- **The download of a media file needs the header `authorization: Bearer <token>`**, as with Meta. Before, a bot that
  forgets the header passed here and failed in production. The answer is status 401 with error 190. This is for the
  address that `GET /<media id>` gives. 360dialog, Kapso and Twilio stay as they are.
- **An option that does not exist stops the command** with code 2. Before, the sandbox ignored it, so
  `--webhok-url` started a sandbox with the default address.
- **`send`, `tap` and `media` end with code 1** when the webhook failed and no answer came.

### Fixed

- `send`, `tap` and `media` print why a webhook failed, for example `ECONNREFUSED`. Before, the text was only
  "no answer of the business in this time".
- A send request with a wrong number in `to` gets the error object of the Graph API. Before, `error` was a text.
- A port that is in use, a wrong port and an unknown set of names give one clear line, not a stack trace.

## 0.3.1 (2026-12-17)

### Security

- The sandbox answers only to the host names of the computer. Before, only the control API had this rule, and
  a hostile web page could reach the provider API with DNS rebinding. **If your app reaches the sandbox with a
  different name, for example through a tunnel, start the sandbox with `--allow-host <name>`.**
  `host.docker.internal` is permitted.
- A media file of a kind that can run a script (HTML, SVG and others) is a download now, with a
  `Content-Security-Policy: sandbox` header. Pictures, videos, audio files and PDF files open as before.
- The page does not load a media address that points at the sandbox itself. A bot could stop the page with it.
- A link button opens only an `http` or `https` address. A `javascript:` address is text only.
- The pages refuse a frame.

### Fixed

- A price of 1 or more showed as `USD 1.` in place of `USD 1.00`.
- A replay step with `expect` and no contact gives a clear error. An action with no contact is a clear line
  in the report.
- `businessSends` on a sandbox for Twilio gives a clear error.

## 0.3.0 (2026-12-17)

### New

- `--provider` makes the sandbox stand in for a provider that is not Meta:
  - `twilio`: the Messages API, form webhooks with `X-Twilio-Signature`, TwiML answers, status callbacks,
    Content templates and the typing indicator.
  - `360dialog`: the paths with no version, `D360-API-KEY`, `x-360dialog-signature` and its media download.
  - `kapso` and `kapso-meta`: the proxy paths, `X-API-Key`, and webhooks in the Kapso format or in the Meta format.
- The options `--status-url`, `--sign-base` and `--account-sid` for Twilio.
- `docs/COVERAGE.md` has a section for each provider, with the source of each part.

### Changed

- The code is TypeScript. The package has the compiled JavaScript in `dist/` and the type declarations for
  each entry: `wa-cloud-simulator`, `/testing`, `/session`, `/client` and `/mcp`. The package still has no
  runtime dependency.
- The Meta wire format is in `src/providers/meta.ts`. The behavior for Meta is the same.
- A sandbox for Twilio or Kapso refuses a contact action that the provider has no webhook for, for example a reaction.

## 0.2.0 (2026-12-17)

### New

- A command line for a sandbox that runs: `wacs send`, `tap`, `expect`, `chat`, `media`, `add`, `remove`,
  `read`, `close-window`, `webhooks`, `clock`, `faults`, `reset`, `status` and `contacts`. `send` and `tap`
  print the answer of your bot. `expect` ends with code 1 when the text does not arrive.
- An MCP server for coding agents: `wa-cloud-simulator mcp`, with 13 tools over stdio. `mcp --start` also
  starts a sandbox when none runs.
- An optional token for the control API: `WACS_TOKEN` or `--token`. The default is no token.
- A client library: `import { connect } from "wa-cloud-simulator/client"`.
- Each option of the sandbox also accepts the form `--option=value`.

### Changed

- A first word that is not a command is an error. Before, the sandbox started.
- An option with no value is an error.

## 0.1.0 (2026-12-17)

The first version.

- A stand-in for the Graph API side of the WhatsApp Cloud API, and signed webhooks to your app.
- A page with fake contacts: chat windows, a list view, a feed, and a plain page.
- Faults: webhooks that arrive two times, late or again after a failure, statuses in the wrong order, and
  errors of the Graph API.
- The 24-hour window with a clock that you control, templates, media, prices, autosave.
- Record and replay of a session, and a helper for tests of your bot.
- `wa-cloud-simulator demo`: the sandbox, an example bot and two contacts in one command.
- Names of the random contacts in English or Spanish.
