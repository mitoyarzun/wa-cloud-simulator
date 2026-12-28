# Control API

[Back to the README](../README.md)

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
| `GET /api/timeline?since=<rev>` | The webhooks and the API calls in order. `since`: only those that changed after this `rev` |
| `GET /api/timeline/session?contact=<number>` | The record that is always on, as a session with its requests. No `contact`: all |
| `POST /api/timeline/replay` `{contact?, options?}` | Replays that record as new contacts and gives the report |
| `POST /api/timeline/resend` `{n}` | Sends webhook `n` of the timeline again, with the same bytes |
| `POST /api/config` `{concurrency?, autosave?, names?}` | Sets the webhook limit, the autosave and the set of names |
| `POST /api/reset` | Deletes all contacts and chats |
