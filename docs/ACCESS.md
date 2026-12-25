# Access to the sandbox

[Back to the README](../README.md)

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

## Host names

The sandbox answers only to requests for `localhost`, `127.0.0.1`, `[::1]` and `host.docker.internal`. A request
with a different `Host` header gets status 403. Without this rule, a hostile web page can point its own name at
your computer and send messages through the sandbox.

If your app reaches the sandbox through a tunnel or a different name, permit that name:

```sh
npx wa-cloud-simulator --allow-host "my-tunnel.example.com"
```

A permitted name opens the provider API and the page. The control API (`/api/...`) stays with `localhost`.
