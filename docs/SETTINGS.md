# Prices, names and autosave

[Back to the README](../README.md)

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
