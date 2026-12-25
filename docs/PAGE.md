# The page

[Back to the README](../README.md)

## A look at the page

Each contact is a chat window. The Tile layout puts all open windows on a grid.

![Four chat windows on a grid, each with a conversation with the bot](media/desk.png)

The List layout shows one chat as a phone screen.

![The list of contacts on the left and one chat as a phone screen](media/list.png)

The Webhooks panel shows each delivery to your app, with the status of the answer and the time.

![The Webhooks panel next to the chat windows](media/webhooks.png)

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
- **Signed webhooks.** Each webhook has `X-Hub-Signature-256`. The page shows each delivery and its result.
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
