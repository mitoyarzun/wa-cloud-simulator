# The command line

[Back to the README](../README.md)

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
