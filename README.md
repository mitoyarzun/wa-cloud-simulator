# wa-cloud-simulator

A local stand-in for the WhatsApp Cloud API, with fake contacts that you control.

Point your bot at `localhost`. Add contacts, write to the bot as each contact, tap its buttons and send
pictures. No Meta app, no test number and no tunnel are necessary.

wa-cloud-simulator is an independent project. It is not affiliated with, endorsed by or sponsored by Meta or
WhatsApp. "WhatsApp" is a trademark of its owner. This text uses it only to name the API.

![A booking bot answers three contacts. Then the Timeline goes back in time in one chat, and plays it again](docs/media/demo.gif)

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

For Twilio, 360dialog or Kapso in place of Meta, add `--provider`: see [Other providers](docs/PROVIDERS.md).

## What it does

- **Fake contacts.** Write to your bot as each one: text, button taps, picks from a list, media, reactions, locations.
- **Signed webhooks**, and a timeline of each webhook and each API call. Go back to a moment, replay one chat or all, save it to a file.
- **The rules of the API.** The 24-hour window, the message statuses, and a warning on a request that the
  documents do not allow.
- **Faults on purpose.** Webhooks that arrive two times, late or in the wrong order, and errors of the Graph API.
- **A clock that you move**, contacts on autopilot, record and replay, and a count of the cost.
- **Automatic tests.** A test library, a command line, and an MCP server for coding agents.

## Documents

| Page | What it has |
|---|---|
| [The page](docs/PAGE.md) | Pictures, layouts, and all that a contact can do |
| [Tests of your bot](docs/TESTING.md) | The test library, `--strict`, faults, record and replay, many contacts |
| [The command line](docs/CLI.md) | `send`, `tap`, `expect` and the other commands |
| [For coding agents](docs/MCP.md) | The MCP server and its tools |
| [Other providers](docs/PROVIDERS.md) | Twilio, 360dialog and Kapso |
| [Prices, names and autosave](docs/SETTINGS.md) | Settings of the sandbox |
| [Access to the sandbox](docs/ACCESS.md) | A token, tunnels and host names |
| [Control API](docs/CONTROL-API.md) | The HTTP calls behind the page |
| [Coverage](docs/COVERAGE.md) | Each payload, its source, and what is not modeled |
| [Changes](CHANGELOG.md) | Each version |

## Limits

- The coverage is partial. [docs/COVERAGE.md](docs/COVERAGE.md) lists each payload.
- The page and the prices use the concepts of Meta for each provider.
- The authors wrote the payloads from the public documents. They did not compare them with captures
  from Meta. Test with a real number before a release.
- With no token, the sandbox accepts each request with no check of the caller. It listens on `127.0.0.1` only. The control
  API refuses a request from a page of a different site and a request with a host name that is not `localhost`.
- The fake voice note is a WAV file. A real voice note is `audio/ogg` with the opus codec.
- Contacts have a phone number only. The sandbox does not send the business-scoped user id of the newer webhooks.
- A template shows its name and its values. The sandbox does not know the text of a template.
- With autosave off, all state is in memory, and a restart deletes it. The timeline is always in memory: save it to a file to keep it.

## Contributions

Patches are welcome. Run `npm test` before a pull request. [CONTRIBUTING.md](CONTRIBUTING.md) has the rules.

## License

MIT.
