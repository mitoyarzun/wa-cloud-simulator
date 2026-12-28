#!/usr/bin/env node
// Makes the pictures and the video of README.md and docs/PAGE.md in docs/media.
// It is not part of the package, and it is the only file that needs Playwright and ffmpeg.
//
// CAUTION: this script resets the sandbox that it uses. Start a separate sandbox for it:
//
//   PORT=8893 WA_API_BASE="http://localhost:8891" node dist/examples/demo-bot.js
//   node dist/bin/wa-cloud-simulator.js --port 8891 --webhook-url "http://localhost:8893/webhook" \
//     --app-secret "demo-secret" --no-autosave
//   PLAYWRIGHT="/path/to/node_modules/playwright/index.mjs" node dist/scripts/capture-media.js "http://localhost:8891"
//
// A second word makes only one part: pictures, wall or video.
//
// CHROMIUM sets the browser program when the browser of that Playwright is not installed.

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { connect } from "../src/client.js";
import { ROOT } from "../src/root.js";

// Playwright is not a dependency of this package. These interfaces name only what this script uses.
interface Locator {
  click(): Promise<void>;
  selectOption(value: string): Promise<unknown>;
  hover(): Promise<void>;
  pressSequentially(text: string, options?: { delay?: number }): Promise<void>;
  getByRole(role: string, options: { name: string; exact?: boolean }): Locator;
  getByText(text: string): Locator;
  locator(selector: string): Locator;
  first(): Locator;
  last(): Locator;
  nth(index: number): Locator;
  waitFor(): Promise<void>;
}
interface Page {
  goto(url: string): Promise<unknown>;
  locator(selector: string): Locator;
  getByRole(role: string, options: { name: string; exact?: boolean }): Locator;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  screenshot(options: { path: string }): Promise<unknown>;
  addInitScript(script: () => void): Promise<void>;
}
interface BrowserContext {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}
interface Browser {
  newContext(options: Record<string, unknown>): Promise<BrowserContext>;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(options: { executablePath?: string }): Promise<Browser> };
}

// The function of `addInitScript` runs in the browser. These declarations name the parts of the page that it uses.
declare const document: { createElement(tag: string): { style: { cssText: string; left: string; top: string } }; documentElement: { append(node: unknown): void } };
declare function addEventListener(type: string, listener: (event: { clientX: number; clientY: number }) => void, capture?: boolean): void;

const BASE = process.argv[2];
if (!BASE) {
  console.error("Give the address of a sandbox that this script can reset. See the top of this file.");
  process.exit(1);
}
const OUT = join(ROOT, "docs", "media");
const only = process.argv[3] ?? "all";
const { chromium } = (await import(process.env.PLAYWRIGHT ?? "playwright")) as Playwright;

const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const api = (path: string, body?: unknown) => fetch(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
const PEOPLE = ["Alice Carter, 14155550101", "Ben Stone, 12125550102", "Chloe Reed, 12065550103", "Daniel Evans, 13125550104"];

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });

/** The actions of one contact in its chat window. */
function chat(page: Page, name: string, typeDelay = 0) {
  const win = page.locator(`article.win[aria-label="Chat of ${name}"]`);
  return {
    win,
    async say(text: string) {
      await win.locator("textarea").click();
      await win.locator("textarea").pressSequentially(text, { delay: typeDelay });
      await win.getByRole("button", { name: "Send", exact: true }).click();
    },
    async tap(title: string) {
      await win.locator(".msgs").getByRole("button", { name: title, exact: true }).last().click();
    },
    async photo() {
      await win.getByRole("button", { name: "Attach" }).click();
      await page.getByRole("button", { name: "Fake photo", exact: true }).click();
    },
    /** Waits for a message of the business with this text. */
    heard: (text: string) => win.locator(".msgs").getByText(text).last().waitFor(),
  };
}

async function addPeople(page: Page, people: string[], typeDelay = 0) {
  await page.locator("#b-add").click();
  await page.locator("#add-list").pressSequentially(people.join("\n"), { delay: typeDelay });
  await page.locator("#d-add").getByRole("button", { name: "Add", exact: true }).click();
  await page.locator("article.win").nth(people.length - 1).waitFor();
}

// ---- Pictures ----

if (only === "all" || only === "pictures") {
  await api("/api/reset");
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "light" });
  const page = await context.newPage();
  await page.goto(BASE);
  await addPeople(page, PEOPLE);
  const [alice, ben, chloe, daniel] = ["Alice Carter", "Ben Stone", "Chloe Reed", "Daniel Evans"].map((name) => chat(page, name));

  await alice.say("Hi, do you have a table for tonight?");
  await alice.heard("Welcome to Harbor Kitchen");
  await alice.tap("Book a table");
  await alice.heard("For how many people?");
  await alice.tap("4 people");
  await alice.heard("Your booking code");
  await ben.say("hello");
  await ben.heard("Welcome to Harbor Kitchen");
  await ben.tap("Opening hours");
  await ben.heard("open from Tuesday");
  await chloe.photo();
  await chloe.heard("Thank you for the picture");
  await daniel.say("Good morning");
  await daniel.heard("Welcome to Harbor Kitchen");
  await daniel.tap("See the menu");
  await daniel.heard("menu of this week");
  await sleep(600);

  const shot = async (name: string, width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await sleep(500);
    await page.screenshot({ path: join(OUT, `${name}.png`) });
  };
  await page.locator("#b-tile").click();
  await shot("desk", 1440, 580);

  await page.locator("#b-log").click();
  await page.locator(".tl.api").last().click();
  await shot("timeline", 1760, 580);
  await page.locator("#b-log").click();

  await page.locator("#b-list").click();
  await page.locator("#side .srow").first().click();
  await shot("list", 1440, 860);

  await page.locator("#b-tile").click();
  await api("/api/faults", { duplicate: 0.25, retry: true });
  await page.locator(".flag").first().waitFor();
  await sleep(500);
  await page.locator("#b-tools").click();
  await shot("tools", 1440, 760);
  await page.locator("#tools-x").click();
  await api("/api/faults", { duplicate: 0, retry: false });

  await page.locator("#t-dark").click();
  await shot("dark", 1440, 580);
  await context.close();
}

// ---- A large screen with many contacts ----

if (only === "all" || only === "wall") {
  await api("/api/reset");
  const wa = connect({ url: BASE });
  const FIRST = ["Alice", "Ben", "Chloe", "Daniel", "Emma", "Frank", "Grace", "Henry", "Isla", "Jack", "Kate", "Liam", "Mia", "Noah", "Olivia", "Paul", "Quinn", "Ruby", "Sam", "Tessa", "Umar", "Vera", "Will", "Zoe"];
  const LAST = ["Carter", "Stone", "Reed", "Evans", "Brooks", "Hayes", "Lane", "Ford", "Wells", "Price", "Dunn", "Shaw"];
  const AREAS = ["415", "212", "206", "312", "617", "303"];
  const OPEN = ["Hi, do you have a table for tonight?", "hello", "Good morning", "Are you open on Sunday?", "Hi! Is the terrace open?", "Can I see the menu?"];
  // Each contact takes one of these ways through the bot, so that the windows differ.
  const WAYS = [
    async (who: string) => { await wa.tap(who, "Book a table"); await wa.tap(who, "4 people"); },
    async (who: string) => { await wa.tap(who, "Opening hours"); },
    async (who: string) => { await wa.tap(who, "See the menu"); },
    async (who: string) => { await wa.tap(who, "Book a table"); await wa.tap(who, "2 people"); },
    async (who: string) => { await wa.sendLocation(who, 37.8083, -122.4156); },
    async (who: string) => { await wa.tap(who, "Book a table"); await wa.tap(who, "6 people"); await wa.send(who, "Thank you!"); },
    async () => {},
  ];
  const numbers = FIRST.map((_, i) => `1${AREAS[i % AREAS.length]}55501${String(i + 1).padStart(2, "0")}`);
  for (const [i, first] of FIRST.entries()) await api("/api/contacts", { name: `${first} ${LAST[i % LAST.length]}`, waId: numbers[i] });
  await Promise.all(numbers.map(async (number, i) => {
    await wa.send(number, OPEN[i % OPEN.length]);
    await WAYS[i % WAYS.length](number);
  }));
  const context = await browser.newContext({ viewport: { width: 2560, height: 1510 }, colorScheme: "light" });
  const page = await context.newPage();
  await page.goto(BASE);
  await page.locator("#chips .chip").nth(FIRST.length - 1).waitFor();
  await page.locator("#b-openall").click();
  await page.locator("#b-tile").click();
  await page.locator("article.win").nth(FIRST.length - 1).waitFor();
  await sleep(1200);
  await page.screenshot({ path: join(OUT, "wall.png") });
  await context.close();
}

// ---- Video ----

if (only === "all" || only === "video") {
  await api("/api/reset");
  const size = { width: 1280, height: 720 };
  const tmp = join(OUT, "tmp");
  rmSync(tmp, { recursive: true, force: true });
  const context = await browser.newContext({ viewport: size, colorScheme: "light", recordVideo: { dir: tmp, size } });
  const page = await context.newPage();
  // A drawn pointer: the video of the browser has no pointer.
  await page.addInitScript(() => {
    addEventListener("DOMContentLoaded", () => {
      const dot = document.createElement("div");
      dot.style.cssText = "position:fixed;z-index:2147483647;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(20,20,20,.35);border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.4);pointer-events:none;left:-40px;top:0;transition:left .25s ease-out,top .25s ease-out";
      document.documentElement.append(dot);
      addEventListener("mousemove", (event) => { dot.style.left = `${event.clientX}px`; dot.style.top = `${event.clientY}px`; }, true);
    });
  });
  const started = Date.now();
  await page.goto(BASE);
  await page.locator("#b-add2").waitFor();
  /** The time in the video when the page is ready. ffmpeg cuts the part before it. */
  const lead = (Date.now() - started) / 1000;
  const click = async (locator: Locator) => { await locator.hover(); await sleep(350); await locator.click(); };
  await sleep(900);

  await click(page.locator("#b-add2"));
  await page.locator("#add-list").pressSequentially(PEOPLE.slice(0, 3).join("\n"), { delay: 14 });
  await sleep(500);
  await click(page.locator("#d-add").getByRole("button", { name: "Add", exact: true }));
  await page.locator("article.win").nth(2).waitFor();
  await sleep(900);

  const [alice, ben, chloe] = ["Alice Carter", "Ben Stone", "Chloe Reed"].map((name) => chat(page, name, 45));
  await alice.win.locator("textarea").hover();
  await alice.say("Hi, do you have a table for tonight?");
  await alice.heard("Welcome to Harbor Kitchen");
  await sleep(900);
  await click(alice.win.locator(".msgs").getByRole("button", { name: "Book a table", exact: true }).last());
  await alice.heard("For how many people?");
  await sleep(800);
  await click(alice.win.locator(".msgs").getByRole("button", { name: "4 people", exact: true }).last());
  await alice.heard("Your booking code");
  await sleep(1300);

  await click(ben.win.getByRole("button", { name: "Attach" }));
  await click(page.getByRole("button", { name: "Fake photo", exact: true }));
  await ben.heard("Thank you for the picture");
  await sleep(1200);

  await chloe.win.locator("textarea").hover();
  await chloe.say("What time do you open?");
  await chloe.heard("Welcome to Harbor Kitchen");
  await sleep(600);
  await click(chloe.win.locator(".msgs").getByRole("button", { name: "Opening hours", exact: true }).last());
  await chloe.heard("open from Tuesday");
  await sleep(1200);

  // The Timeline: back in time in the chat of Alice, and then forward again at twice the speed.
  await click(page.locator("#b-tile"));
  await click(page.locator("#b-log"));
  await sleep(1300);
  await page.locator("#tl-who").hover();
  await sleep(300);
  await page.locator("#tl-who").selectOption("14155550101");
  await sleep(900);
  await page.locator("#tl-prev").hover();
  for (let i = 0; i < 9; i++) {
    await page.locator("#tl-prev").click();
    await sleep(380);
  }
  await sleep(900);
  await page.locator("#tl-speed").hover();
  await page.locator("#tl-speed").selectOption("2");
  await sleep(500);
  await click(page.locator("#tl-play"));
  await page.locator('#tl-play[data-on="false"]').waitFor();
  await sleep(900);
  await click(page.locator("#tl-live"));
  await sleep(600);
  await click(page.locator("#b-log"));
  await sleep(400);
  await click(page.locator("#t-dark"));
  await sleep(1800);
  await context.close();

  const webm = join(tmp, readdirSync(tmp).find((file) => file.endsWith(".webm"))!);
  const cut = ["-y", "-loglevel", "error", "-ss", lead.toFixed(2), "-i", webm];
  execFileSync("ffmpeg", [...cut, "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "24", "-movflags", "+faststart", join(OUT, "demo.mp4")]);
  // GitHub plays a GIF in a README of a repository. It does not play a video file of the repository there.
  execFileSync("ffmpeg", [...cut, "-vf", "fps=8,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle", join(OUT, "demo.gif")]);
  rmSync(tmp, { recursive: true, force: true });
}

await browser.close();
await api("/api/reset");
