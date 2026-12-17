# Changes

Each version of the package has a section here, with the newest version first. A test fails when the version
in `package.json` has no section, so add the section in the same commit as the new version number.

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
