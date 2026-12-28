# Tests of your bot

[Back to the README](../README.md)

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
`replay(file)`, `session()`, `timeline` and `deliveries`. With the option `handler`, the webhooks go to a function in the same
process: `handler: (request) => app.fetch(request)`.

With `strict: true`, a send request that breaks a documented limit gets error 100 and no message: a text that is too
long, two buttons with the same id or title, or two list rows with the same id. Without it, the message passes with a warning. `--strict` and
`WACS_STRICT=1` do the same on the command line. Twilio does not have it.

## The request lint

A warning on each send request that has a field or a length that the documents do not allow.
With `--strict`, a request that breaks a documented limit gets error 100, as a test wants it.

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

### The record that is always on

The sandbox also records without a start: see [The Timeline](PAGE.md#the-timeline). In a test, `wa.session()` gives that
record with its webhooks and API calls, and `wa.timeline` gives only the requests. Write the session to a file when a
test fails, and open the file in the Timeline.

By default a replay uses the numbers of the file. `--new-contacts` (`newContacts: true`) makes new contacts with new
numbers, so a reset of your app is not necessary when it knows its users by number. `--contact <name or number>`
(`contacts: ["Alice"]`) replays only that contact.

## Many contacts at one time

The sandbox sends 4 webhooks at one time at most. The others wait in a line. A local app often
fails when 50 connections open in the same instant. Production can get such a burst: remove the limit to test it.
`--concurrency <n>` changes the limit, and 0 removes it. The "Send as all" dialog changes it while
the sandbox runs, and so does `POST /api/config` `{concurrency}`.
