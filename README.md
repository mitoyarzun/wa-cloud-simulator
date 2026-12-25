# wa-cloud-simulator

A local stand-in for the WhatsApp Cloud API, with fake contacts that you control.

Point your bot at `localhost`. Add contacts, write to the bot as each contact, tap its buttons and send
pictures. No Meta app, no test number and no tunnel are necessary.

wa-cloud-simulator is an independent project. It is not affiliated with, endorsed by or sponsored by Meta or
WhatsApp. "WhatsApp" is a trademark of its owner. This text uses it only to name the API.

![A booking bot answers three contacts on the desk of the sandbox](docs/media/demo.gif)

The same record with more detail: [docs/media/demo.mp4](docs/media/demo.mp4).

## Try it now

Node 20 or later. No dependency, and no app of yours is necessary.

```sh
npx wa-cloud-simulator demo
```

Open `http://localhost:8790` and send "hi" as a contact. The command starts the sandbox, two contacts and an
example bot: a restaurant that takes a booking. The bot is one file, `examples/demo-bot.ts`. It checks the
signature of each webhook and answers with text and buttons.

## Start with your bot

```sh
npx wa-cloud-simulator --webhook-url "http://localhost:8787/webhook" --app-secret "the app secret of your app"
```

After `npm install --save-dev wa-cloud-simulator`, the short command `wacs` does the same in a package script.
In a clone of the repository, run `npm install` and `npm run build` one time, then use
`node dist/bin/wa-cloud-simulator.js`. Run `npm run build` again after each change of the code.

Open `http://localhost:8790`. In your bot, replace `https://graph.facebook.com` with
`http://localhost:8790`. Keep the version and the path: `http://localhost:8790/v27.0/<phone number id>/messages`.

The rules of the sandbox are from the documents of **Graph API v27.0**, read on 15 December 2026. The sandbox
accepts each version in the path. The page shows the version that your app uses when it is a different one.

The default phone number id is `100000000000001`. `--help` shows all options.

## Other providers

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
`docs/COVERAGE.md` lists each part, its source, and each point where the sources do not agree.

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

## A look at the page

Each contact is a chat window. The Tile layout puts all open windows on a grid.

![Four chat windows on a grid, each with a conversation with the bot](docs/media/desk.png)

The List layout shows one chat as a phone screen.

![The list of contacts on the left and one chat as a phone screen](docs/media/list.png)

The Webhooks panel shows each delivery to your app, with the status of the answer and the time.

![The Webhooks panel next to the chat windows](docs/media/webhooks.png)

The Tools dialog causes the failures of production on purpose. It also has the clock, the autopilot, the record and the prices.

![The Faults part of the Tools dialog, with two faults on](docs/media/tools.png)

The page has light and dark colors.

![The same desk in dark colors](docs/media/dark.png)

A large screen with 24 contacts:

![Twenty-four chat windows on a grid of three rows](docs/media/wall.png)

## What it does

- **Contacts.** Add one, or many with random or given names. Each contact has a number and a chat.
  The random names are English or Spanish.
- **Messages of a contact.** Text, a tap on a reply button, a pick from a list, a picture, a video or a file. A button makes a
  generated picture, so no file is necessary. "Send as all" sends one text as each contact.
- **Signed webhooks.** Each webhook has `X-Hub-Signature-256`. The page shows each delivery and its result.
- **Messages of the business.** Text, reply buttons, a list, a link button, media by link, templates, and
  mark-as-read with the typing indicator. The statuses `sent`, `delivered` and `read` follow.
- **The 24-hour window.** A message that is not a template fails with `131047` outside the window.
  One button closes the window of a contact.
- **A count of business messages** for each contact and in total, by kind, with a cost when you set prices.
- **Faults.** Webhooks that arrive two times, late or again after a failure, statuses in the wrong order,
  and a Graph API that answers with a rate limit or a server error.
- **One clock.** Advance the time of the sandbox to close windows and to make media addresses too old.
- **Contacts on autopilot.** A contact answers the business after a pause, with a tap or a text.
- **Record and replay.** Record a session by hand. A replay reports each message of the business that changed.
- **A request lint.** A warning on each send request that has a field or a length that the documents do not allow.
  With `--strict`, a request that breaks a documented limit gets error 100, as a test wants it.
- **More contact actions.** A reaction, a quoted reply, a location, a voice note, a deleted message,
  a message of an unknown kind, a block of the business, and a number with no account.
- **A test library** for `node:test` and other test runners.
- **A command line and an MCP server**, so that a shell script or a coding agent can write to your bot as a
  contact and read the answers.
- **Chat links.** `http://localhost:8790/<number>?text=<text>` opens the page with the text filled in,
  in the form of a `wa.me` link.

## The page

Each contact is a small chat window on a desk.

- **Windows.** Move a window by its header and change its size at its corner. The collapse button leaves only the header, which still moves. The close button sends
  it to the dock at the bottom. The browser keeps the places.
- **The dock.** One chip for each contact, with the count of unread messages. A click opens, selects or
  closes the window. A field finds a contact by name or number.
- **Unread.** A chat counts as read when its window has the focus. The business then gets the `read` status.
- **Free.** The windows float. "Arrange" puts the open windows back on the grid.
- **Tile.** All open windows in a grid.
- **List.** The contacts on the left with the last message, one large chat on the right.
- **Feed.** The messages of all contacts in one line of time, newest first. A click opens the chat.
- **Webhooks.** A panel on the right with each delivery and its result. It pushes the desk.
- **Big screen.** Only the open windows, as a wall that fills the screen. Esc exits.
- **Add contacts.** A count of random contacts, or a list with one contact on each line: a name, a number, or the two.
- **Fake photos.** The attach button sends one or five generated pictures.
- **Colors.** A selector: as the system, light or dark.
- **Phone.** In the List view, the chat shows as a phone screen or fills the space.
- **Chat background.** A drawing of this project. It is not the artwork of WhatsApp.

- **Message actions.** Move the pointer on a message and select the button with three dots: reply, react, delete.
- **Tools.** One dialog with five parts: Faults, Clock, Autopilot, Record and replay, Prices. The bar shows
  a red mark while a fault is on, while the clock is not the real time, and while a record is in progress.

`http://localhost:8790/plain` is a plain page with one chat at a time.

## Faults

Meta says that a webhook can arrive more than one time, late, and out of order. The Faults part of the Tools
dialog causes each of these on purpose. `POST /api/faults` does the same from a script.

| Fault | Field | What the sandbox does |
|---|---|---|
| Second copy | `duplicate` (0 to 1) | That share of the webhooks arrives a second time after 250 ms |
| Pause | `delayMs` | Each webhook waits before it goes out |
| Wrong order | `shuffleStatuses` | `delivered` goes out before `sent` |
| New tries | `retry` | A webhook with an answer that is not 200 goes out again: at once, after 3 s, after 12 s |
| Graph error | `graph`: `rateLimit` or `server`, `graphRate` (0 to 1) | That share of the send requests gets error 130429 or 131000 |

Meta tries again for 7 days and does not publish the pauses. The three tries of the sandbox are a short model of that.

## Tests of your bot

```sh
npm install --save-dev wa-cloud-simulator
```

```js
import { test } from "node:test";
import { startSandbox } from "wa-cloud-simulator/testing";

test("a guest books a table", async () => {
  const wa = await startSandbox({ webhookUrl: "http://localhost:8787/webhook", appSecret: "secret" });
  // Point your bot at wa.graphBase in place of https://graph.facebook.com.
  const alice = wa.contact("Alice");
  await alice.send("hi");
  await alice.expectReply(/What do you want to do\?/);
  await alice.tap("Book a table");
  await alice.expectReply("For how many people?");
  await alice.expectNoReply();
  await wa.stop();
});
```

`tap` also picks a row of a list message, by the title of the row: `alice.tap("Table for 4")`.

`expectReply` waits for the next message of the business with that text, RegExp or test function. When
the time is over, the error shows the full chat. A contact also has `sendMedia`, `sendLocation`, `react`,
`read`, `block`, `closeWindow`, `messages` and `last`. The sandbox object has `advance(hours)`, `faults({...})`,
`replay(file)` and `deliveries`. With the option `handler`, the webhooks go to a function in the same
process: `handler: (request) => app.fetch(request)`.

With `strict: true`, a send request that breaks a documented limit gets error 100 and no message: a text that is too
long, two buttons with the same id or title, or two list rows with the same id. Without it, the message passes with a warning. `--strict` and
`WACS_STRICT=1` do the same on the command line. Twilio does not have it.

## The command line

The same command drives a sandbox that runs. Start the sandbox in one terminal, and use these in a second one:

```sh
npx wa-cloud-simulator add "Alice Carter"
npx wa-cloud-simulator send alice "hi"
npx wa-cloud-simulator tap alice "Book a table"
npx wa-cloud-simulator expect alice "For how many people"
npx wa-cloud-simulator chat alice
```

`send`, `tap` and `media` wait for the answer of your bot and print it:

```
business: Welcome to Harbor Kitchen. What do you want to do? [Book a table] [Opening hours] [See the menu]
```

When the webhook fails, they print the reason, for example `ECONNREFUSED` when your bot does not run. They end
with code 1 when the webhook failed and no answer came.

`expect` ends with code 1 when no message of your bot has the text, so a shell script can be a test.
A contact is a number, a name or a part of a name. `--json` prints each result as JSON.

| Command | What it does |
|---|---|
| `status` | The settings, the clock, the faults and the contacts |
| `contacts`, `add [name] [--number <n>]`, `remove <contact>` | The contacts |
| `send <contact> <text>` | The contact writes a text |
| `tap <contact> <button title>` | The contact taps a reply button, or picks the row of a list with this title |
| `media <contact> [file] [--caption <text>]` | The contact sends a file. No file: a picture of one pixel |
| `chat <contact> [--last <n>]` | Prints the chat |
| `expect <contact> <text>` | Waits for a message of your bot with the text. `/text/` is a pattern |
| `read <contact>`, `close-window <contact>` | The contact reads the chat. The 24-hour window closes |
| `webhooks [--last <n>]` | The last webhooks and the answers of your bot |
| `clock <+hours>`, `clock reset` | Moves the clock |
| `faults [name=value ...]`, `faults off` | Shows or sets the faults |
| `reset --yes` | Deletes all contacts and chats |

`--url` or `WACS_URL` gives the address of the sandbox, default `http://localhost:8790`. `--wait <ms>` sets the
longest wait for an answer, default 5000. `import { connect } from "wa-cloud-simulator/client"` gives the same
functions to a script.

## For coding agents

A coding agent can check its own change of your bot: it writes as a contact, taps a button, and reads the answer.
`wa-cloud-simulator mcp` is a server of the Model Context Protocol on standard input and output. It drives the
sandbox that runs at `--url`.

Claude Code:

```sh
claude mcp add wa-cloud-simulator -- npx wa-cloud-simulator mcp
```

Other clients, in their file of MCP servers:

```json
{ "mcpServers": { "wa-cloud-simulator": { "command": "npx", "args": ["wa-cloud-simulator", "mcp"] } } }
```

With `--start`, the command starts a sandbox in the same process when none runs at the address. The options
of the sandbox follow: `npx wa-cloud-simulator mcp --start --webhook-url "http://localhost:8787/webhook" --app-secret "..."`.
The page of that sandbox is at the same address as always, so you can watch the agent.

| Tool | What it does |
|---|---|
| `status` | The webhook address, the Graph API base, the clock, the faults, the contacts |
| `add_contact` | Adds a contact |
| `send_message` | The contact writes a text. The result has the answer of your bot |
| `tap_button` | The contact taps a reply button, or picks a row of a list. The result has the answer |
| `send_media` | The contact sends a file, or a picture of one pixel. Only a file in the folder where the server started (or in `WACS_MEDIA_ROOT`), and only a picture, video, audio, PDF or text file: a text in a chat can tell an agent to send a private file |
| `get_chat` | The messages of one chat |
| `wait_for_message` | Waits for a later message of your bot, such as a reminder |
| `list_webhooks` | The last webhooks and the answers of your bot |
| `mark_read`, `close_window` | The contact reads the chat. The 24-hour window closes |
| `set_clock`, `set_faults` | Moves the clock. Sets the faults |
| `reset_sandbox` | Deletes all contacts and chats |

The server speaks the protocol revisions 2024-11-05 to 2025-11-25, which start with `initialize`, and the
revision 2026-07-28, which has no first step. The authors wrote it from the specification, read on
17 December 2026, and tested it with their own client only. It has no dependency.

## A token

The sandbox listens on `127.0.0.1` only, and by default it has no check of the caller. That is correct on your
own computer. Set a token when a different person can reach the port: on a shared computer, with a forwarded
port, in a dev container, or on a shared CI runner. Each program that can call the control API can make your
bot get a signed webhook from each number.

```sh
WACS_TOKEN="a long random text" npx wa-cloud-simulator --webhook-url "..." --app-secret "..."
```

- The control API then needs the header `authorization: Bearer <token>`.
- The page needs the address that the sandbox prints at its start. It ends with `#token=...`. The page keeps
  the token for that tab only, so each new tab needs that address again.
- The command line and the MCP server read `WACS_TOKEN` or `--token`. Prefer the variable: other users of
  the computer can see the options of a command.
- The Graph API side stays as it is: your bot sends its own access token, and the sandbox accepts each one.
  A person who can reach the port can thus still write into a chat as the business.
- The media files at `/media/<id>` do not check this token. Their protection is the random id. The address that
  `GET /<media id>` gives to your bot needs the access token of the bot, as with Meta. Each value passes.

## Record and replay

1. Open Tools, then "Record and replay", and start the record.
2. Use the page as usual: write as the contacts, tap buttons, advance the clock.
3. Stop the record. The browser saves a session file.

A replay does the same actions as the same contacts and compares each message of the business with the record:

```sh
npx wa-cloud-simulator replay session.json --webhook-url "http://localhost:8787/webhook" --app-secret "secret"
```

The command ends with code 1 when a message is different, missing or new. The page and `wa.replay(file)` do
the same. Reset your app to the state of the start of the record before a replay.

The file has a list `masks`. Each mask is a pattern for a part of a text that changes between runs.
The default masks hide long tokens, numbers with 4 or more digits, and times. Add a mask when your bot
writes other such parts. Open only a session file that you trust: its masks run as patterns on this computer.

A replay does not compare a reaction of the business, and it does not compare the bytes of a media file.

## Prices

The sandbox has no price list of Meta, because the list changes. In Tools, then Prices, type the price of one
message for each category and each start of a number. A message that is not a template is a service message.
A template is a utility message until you select a different category for its name. Since 1 October 2026
Meta charges service messages after the first 1,000 of each month for each business number. The sandbox
counts those free messages with its own clock. The browser keeps the prices and gives them back after a restart.

## Names of the random contacts

A contact with no given name gets a random name from a set. `--names en` selects English names, and it is the
default. `--names es` selects Spanish names. The "Add contacts" dialog has the same selector, and so does
`POST /api/config` `{names}`. The option `names` of `createSandbox` and `startSandbox` does the same in a test.
The start of a random number is a different option: `--number-prefix`. The default is `1`, the country code of
the United States and Canada. Such a number is `+1 <area code> 555 01XX`. The numbering plan has no area code
for tests, but it keeps the numbers 555-0100 to 555-0199 of each area code for numbers that are not real.
The sandbox selects the area code from a list of 30, which gives 3,000 numbers. A start with one area code,
such as `1415`, gives 100 numbers. Each start of a different country gets 8 random digits.

## Autosave

The bottom bar has an "Autosave" checkbox. While it is on, the sandbox saves the contacts, the chats, the media
files, the prices and the clock after each change, and a restart gets them back. The file is
`~/.wa-cloud-simulator/port-<port>.json`, with a folder of the same name plus `.media`. `--data <file>` sets a
different file. When you set the checkbox off, the sandbox deletes the saved state, and the next start is empty.
The sandbox remembers the choice. `--autosave` and `--no-autosave` set it at the start. Faults are never saved.

## Many contacts at one time

The sandbox sends 4 webhooks at one time at most. The others wait in a line. A local app often
fails when 50 connections open in the same instant. Production can get such a burst: remove the limit to test it.
`--concurrency <n>` changes the limit, and 0 removes it. The "Send as all" dialog changes it while
the sandbox runs, and so does `POST /api/config` `{concurrency}`.

## Host names

The sandbox answers only to requests for `localhost`, `127.0.0.1`, `[::1]` and `host.docker.internal`. A request
with a different `Host` header gets status 403. Without this rule, a hostile web page can point its own name at
your computer and send messages through the sandbox.

If your app reaches the sandbox through a tunnel or a different name, permit that name:

```sh
npx wa-cloud-simulator --allow-host "my-tunnel.example.com"
```

A permitted name opens the provider API and the page. The control API (`/api/...`) stays with `localhost`.

## Limits

- The coverage is partial. `docs/COVERAGE.md` lists each payload.
- The page and the prices use the concepts of Meta for each provider. The Webhooks panel does not show the body of a webhook.
- The authors wrote the payloads from the public documents. They did not compare them with captures
  from Meta. Test with a real number before a release.
- With no token, the sandbox accepts each request with no check of the caller. It listens on `127.0.0.1` only. The control
  API refuses a request from a page of a different site and a request with a host name that is not `localhost`.
- The fake voice note is a WAV file. A real voice note is `audio/ogg` with the opus codec.
- Contacts have a phone number only. The sandbox does not send the business-scoped user id of the newer webhooks.
- A template shows its name and its values. The sandbox does not know the text of a template.
- With autosave off, all state is in memory, and a restart deletes it.

## Control API

The page uses this API. A test can use it too.

| Call | Result |
|---|---|
| `GET /api/state` | Contacts, chats, counts, the last webhooks |
| `GET /api/events` | Server-sent events: one event after each change |
| `POST /api/contacts` `{name?, waId?, prefix?}` | One contact |
| `POST /api/contacts` `{count}`, `{names: [...]}` or `{contacts: [{name?, waId?}]}` | Many contacts |
| `DELETE /api/contacts/<number>` | Removes a contact |
| `POST /api/contacts/<number>/messages` `{type: "text", text}` | The contact sends a text |
| `POST /api/contacts/<number>/messages` `{type: "button", id, title, contextId}` | The contact taps a button. When `contextId` is a list message, the contact picks the row with this `id` |
| `POST /api/contacts/<number>/media?kind=&caption=&filename=` with the bytes | The contact sends a file |
| `POST /api/contacts/<number>/read` | The contact reads the chat |
| `POST /api/contacts/<number>/close-window` | Closes the 24-hour window |
| `POST /api/contacts/<number>/messages` `{type: "reaction", messageId, emoji}` | The contact reacts. An empty emoji removes the reaction |
| `POST /api/contacts/<number>/messages` `{type: "location", latitude, longitude, name?, address?}` | The contact sends a location |
| `POST /api/contacts/<number>/messages` `{type: "unsupported", kind?}` | A message of a kind that the API does not pass on |
| `POST /api/contacts/<number>/delete-message` `{messageId}` | The contact deletes a message |
| `POST /api/contacts/<number>/flags` `{blocked?, noAccount?}` | Blocks the business, or removes the account of the number |
| `POST /api/contacts/<number>/auto` `{auto}` | Autopilot of one contact. `null`: off |
| `POST /api/auto` `{waIds?, auto, silentShare?}` | Autopilot of many contacts |
| `POST /api/broadcast` `{text, waIds?, spreadSeconds?}` | Many contacts send one text, at one time or spread over a time |
| `POST /api/faults` `{duplicate?, delayMs?, shuffleStatuses?, retry?, graph?, graphRate?}` | Sets the faults |
| `POST /api/clock` `{advanceHours}` or `{reset: true}` | Moves the clock |
| `POST /api/prices` `{currency?, freeServicePerMonth?, rows?, templates?}` | Sets the prices |
| `POST /api/recording/start`, `POST /api/recording/stop` | Starts a record. Stops it and gives the session |
| `POST /api/replay` `{session, options?}` | Runs a session and gives the report |
| `POST /api/config` `{concurrency?, autosave?, names?}` | Sets the webhook limit, the autosave and the set of names |
| `POST /api/reset` | Deletes all contacts and chats |

## Tests

```sh
npm test
```

## Pictures and video of this file

`scripts/capture-media.ts` (run it as `node dist/scripts/capture-media.js` after a build) makes the files in `docs/media` again after a change of the page. It needs Playwright
and ffmpeg, which are not dependencies of the package. The top of the script has the commands.

## Contributions

Patches are welcome. Open an issue or a pull request at
[github.com/mitoyarzun/wa-cloud-simulator](https://github.com/mitoyarzun/wa-cloud-simulator).

- The code is strict TypeScript. `npm test` builds it and runs the tests; `npm run typecheck` only checks the types.
  CI runs the two on each pull request.
- Run `npm test` before a pull request. Add a test for each change of behavior.
- Add no runtime dependency. The sandbox runs with Node only. TypeScript is a development dependency.
- Add a line to [CHANGELOG.md](CHANGELOG.md) for each change that a user can see. A new version number
  needs its own section there; a test checks it.
- For a change of a payload, give the address of the Meta page that shows it, and update `docs/COVERAGE.md`.
- A capture from the real API that does not agree with the sandbox is a very useful report. Remove the phone
  numbers and the tokens first.

## License

MIT.
