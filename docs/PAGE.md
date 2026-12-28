# The page

[Back to the README](../README.md)

## A look at the page

Each contact is a chat window. The Tile layout puts all open windows on a grid.

![Four chat windows on a grid, each with a conversation with the bot](media/desk.png)

The List layout shows one chat as a phone screen.

![The list of contacts on the left and one chat as a phone screen](media/list.png)

The Timeline shows each webhook and each API call of your app. Here the chats are as they were at the selected request.

![The Timeline next to the chat windows, with one request open](media/timeline.png)

The Tools dialog causes the failures of production on purpose. It also has the clock, the autopilot, the record and the prices.

![The Faults part of the Tools dialog, with two faults on](media/tools.png)

The page has light and dark colors.

![The same desk in dark colors](media/dark.png)

A large screen with 24 contacts:

![Twenty-four chat windows on a grid of three rows](media/wall.png)

## The contacts and the business

- **Contacts.** Add one, or many with random or given names. Each contact has a number and a chat.
  The random names are English or Spanish.
- **Messages of a contact.** Text, a tap on a reply button, a pick from a list, a picture, a video or a file. A button makes a
  generated picture, so no file is necessary. "Send as all" sends one text as each contact.
- **More contact actions.** A reaction, a quoted reply, a location, a voice note, a deleted message,
  a message of an unknown kind, a block of the business, and a number with no account.
- **Signed webhooks.** Each webhook has `X-Hub-Signature-256`. The Timeline shows each one and its result.
- **Messages of the business.** Text, reply buttons, a list, a link button, media by link or by an uploaded
  file (`POST /<phone id>/media`, for the provider `meta`), templates, and
  mark-as-read with the typing indicator. The statuses `sent`, `delivered` and `read` follow.
- **The 24-hour window.** A message that is not a template fails with `131047` outside the window.
  One button closes the window of a contact.
- **A count of business messages** for each contact and in total, by kind, with a cost when you set prices.
- **One clock.** Advance the time of the sandbox to close windows and to make media addresses too old.
- **Contacts on autopilot.** A contact answers the business after a pause, with a tap or a text.
- **Chat links.** `http://localhost:8790/<number>?text=<text>` opens the page with the text filled in,
  in the form of a `wa.me` link.

## Windows, layouts and tools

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
- **Timeline.** A panel on the right with each request in order. It pushes the desk.
- **Big screen.** Only the open windows, as a wall that fills the screen. Esc exits.
- **Add contacts.** A count of random contacts, or a list with one contact on each line: a name, a number, or the two.
- **Fake photos.** The attach button sends one or five generated pictures.
- **Colors.** A selector: as the system, light or dark.
- **Phone.** In the List view, the chat shows as a phone screen or fills the space.
- **Chat background.** A drawing of this project. It is not the artwork of WhatsApp.

## The Timeline

The sandbox records each webhook (→) and each API call of your app (←) all the time, so a failure that you see is
already in the record.

- **Go back.** Select "Rewind" or a request. "Rewind" and "Forward", or the arrow keys, move one request. The chats show
  how they were just after that request, and the request opens with its body and its answer. The chats of the past are
  for reading only. "Back to now" ends it. Your app does not go back: the sandbox cannot change its memory.
- **Play.** The requests one after the other, with the pauses that they had, at 0.1x, 0.5x, 1x, 2x, 5x or 10x the speed. In a long
  pause, the panel shows the time to the next request, and "Forward" skips it. A move of the clock takes no time.
- **One chat.** Select a contact at the top of the panel, or "Timeline of this contact" in the menu of its window.
- **Replay.** The same actions again, for all chats or for the selected one, with a comparison of the answers. The
  replay makes new contacts with the same names and new numbers, because your app still knows the old ones. A replay
  that has a move of the clock moves the clock of the sandbox again, for all contacts.
- **Send again.** One webhook with the same bytes and the same signature. An app that knows the message id must do nothing.
- **Save** and **Open a file.** One file with the actions, the messages and the requests of all chats, or of the
  selected one. The file has the texts, the names, the numbers and small media files: look at it before you share it. It
  has no access token. An opened file shows its chats in place of the chats of the sandbox, until you close it.

The Timeline keeps the last 1,000 requests and the last 5,000 steps for a replay. A reset or a restart of the sandbox
deletes them.

## More

- **Message actions.** Move the pointer on a message and select the button with three dots: reply, react, delete.
- **Tools.** One dialog with five parts: Faults, Clock, Autopilot, Record and replay, Prices. The bar shows
  a red mark while a fault is on, while the clock is not the real time, and while a record is in progress.

`http://localhost:8790/plain` is a plain page with one chat at a time.
