import type { Channel } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, test, vi } from "vitest";
import App from "./App.vue";
import type { LibraryReplay } from "./library";
import { unknownMatch } from "../tests/library";

enableAutoUnmount(afterEach);
afterEach(clearMocks);
afterEach(() => localStorage.clear());

const listed: LibraryReplay = {
  ...unknownMatch,
  position: 1,
  path: "/d/a.replay",
  file: "a.replay",
  modified: null,
  status: "ok",
  error: null,
  name: "<b>Final</b>",
  date: "2026-12-20 21-14-00",
  map: "street_p",
  match_type: "Online",
  blue_score: 2,
  blue_score_derived: false,
  orange_score: 1,
  orange_score_derived: false,
};

async function versionLine(handler: () => unknown) {
  mockIPC((command) => {
    if (command === "list_replays") return { directory: "/d", replays: [] };
    if (command === "list_edits") return { edits: {}, moved: {} };
    expect(command).toBe("plugin:app|version");
    return handler();
  }, { shouldMockEvents: true });
  const wrapper = mount(App);
  await flushPromises();
  return wrapper.get(".version");
}

/** One use of the button, one dropped file, or one click in the list. The test says what the app answers, and when. */
interface Opening {
  command: string;
  loading: (name: string) => void;
  finish: (name: string | null) => Promise<void>;
  fail: (message: string) => Promise<void>;
}

async function settle(answer: () => void) {
  answer();
  await flushPromises();
}

async function start(system = "macos", replays = [listed]) {
  const openings: Opening[] = [];
  mockIPC((command, payload) => {
    if (command === "list_replays") return { directory: "/d", replays };
    if (command === "list_edits") return { edits: {}, moved: {} };
    if (command === "replay_folder") return null;
    if (command === "plugin:app|version") return "1.2.3";
    const { loading, ...others } = payload as { loading: Channel<string> };
    if (command === "open_listed_replay") expect(payload).toEqual({ path: listed.path });
    else {
      expect(["open_replay", "open_dropped_replay"]).toContain(command);
      // The window never says which file.
      expect(others).toEqual({});
    }
    return new Promise((resolve, reject) => {
      openings.push({
        command,
        loading: (name) => loading.onmessage(name),
        finish: (name) => settle(() => resolve(name)),
        fail: (message) => settle(() => reject(message)),
      });
    });
  }, { shouldMockEvents: true });
  mockConvertFileSrc(system);
  const wrapper = mount(App, { attachTo: document.body });
  await flushPromises();
  const button = wrapper.get("header .open");
  const row = wrapper.get<HTMLElement>("li button");
  async function open(from = button): Promise<Opening> {
    const before = openings.length;
    if (from.classes().includes("replay")) await from.trigger("keydown", { key: "Enter" });
    else await from.trigger("click");
    expect(openings).toHaveLength(before + 1);
    return openings[before]!;
  }
  return { wrapper, button, row, open, openings };
}

test("shows the version", async () => {
  const line = await versionLine(() => "1.2.3");
  expect(line.text()).toBe("Version 1.2.3");
});

test("shows an error as text, not as HTML", async () => {
  const line = await versionLine(() => {
    throw "<b>not allowed</b>";
  });
  expect(line.text()).toBe("The version could not be read: <b>not allowed</b>");
  expect(line.find("b").exists()).toBe(false);
});

test.each([
  ["macos", "match://localhost/1"],
  ["linux", "match://localhost/1"],
  ["windows", "http://match.localhost/1"],
])("shows the match in a sandboxed frame on %s", async (system, url) => {
  const { wrapper, button, open } = await start(system);
  const opening = await open();
  // The file dialog is open.
  expect(button.attributes()).toHaveProperty("disabled");
  expect(wrapper.text()).toContain("Version 1.2.3");

  opening.loading("<b>é</b>.replay");
  await flushPromises();
  expect(wrapper.get("main [role=status]").text()).toBe("Loading <b>é</b>.replay");
  expect(wrapper.find("b").exists()).toBe(false);

  await opening.finish("<b>é</b>.replay");
  const frame = wrapper.get("iframe");
  expect(frame.attributes("src")).toBe(url);
  expect(frame.attributes("sandbox")).toBe("allow-scripts");
  expect(frame.attributes("title")).toBe("Match <b>é</b>.replay");
  expect(wrapper.find("main [role=status]").exists()).toBe(false);
  expect(button.attributes()).not.toHaveProperty("disabled");
  // So that the keys work without a click.
  expect(document.activeElement).toBe(frame.element);
});

test("a second replay replaces the first", async () => {
  const { wrapper, open } = await start();
  await (await open()).finish("a.replay");
  const first = wrapper.get("iframe").element;

  const second = await open();
  second.loading("b.replay");
  await flushPromises();
  expect(wrapper.find("iframe").exists()).toBe(false);

  await second.finish("b.replay");
  expect(wrapper.findAll("iframe")).toHaveLength(1);
  const frame = wrapper.get("iframe");
  expect(frame.element).not.toBe(first);
  expect(frame.attributes("src")).toBe("match://localhost/2");
  expect(frame.attributes("title")).toBe("Match b.replay");
});

test("cancelling the dialog keeps the match", async () => {
  const { wrapper, button, open } = await start();
  await (await open()).finish(null);
  expect(wrapper.text()).toContain("Version 1.2.3");
  expect(document.activeElement).toBe(button.element);

  await (await open()).finish("a.replay");
  const frame = wrapper.get("iframe").element;
  await (await open()).finish(null);
  expect(wrapper.get("iframe").element).toBe(frame);
  expect(document.activeElement).toBe(frame);
});

test("shows an error as text in place of the match", async () => {
  const { wrapper, button, open } = await start();
  await (await open()).finish("a.replay");
  const message = 'rocket: read "<img src=x onerror=alert(1)>": failed';
  await (await open()).fail(message);
  expect(wrapper.get("[role=alert]").text()).toContain(message);
  expect(wrapper.find("img").exists()).toBe(false);
  expect(wrapper.find("iframe").exists()).toBe(false);
  expect(document.activeElement).toBe(button.element);

  await (await open()).finish("b.replay");
  expect(wrapper.find("[role=alert]").exists()).toBe(false);
  expect(wrapper.find("iframe").exists()).toBe(true);
});

test("a late loading message doesn't hide the match", async () => {
  const { wrapper, open } = await start();
  const opening = await open();
  await opening.finish("a.replay");
  opening.loading("a.replay");
  await flushPromises();
  expect(wrapper.find("iframe").exists()).toBe(true);
});

test("launch and focus select nothing; a click shows details and only Play opens the match", async () => {
  const { wrapper, row, open, openings } = await start();
  row.element.focus();
  await flushPromises();
  expect(wrapper.get(".switch button").attributes("aria-pressed")).toBe("true");
  expect(wrapper.find("aside, main, iframe, [aria-current=true]").exists()).toBe(false);
  await row.trigger("click");
  expect(wrapper.get("aside").text()).toContain("<b>Final</b>");
  expect(openings).toHaveLength(0);
  const opening = await open(wrapper.get("aside .primary"));
  expect(wrapper.get("main [role=status]").text()).toBe("Loading <b>Final</b>");
  expect(row.attributes("aria-current")).toBe("true");

  await opening.finish(null);
  const frame = wrapper.get("iframe");
  expect(frame.attributes("src")).toBe("match://localhost/1");
  expect(frame.attributes("title")).toBe("Match <b>Final</b>");
  expect(document.activeElement).toBe(frame.element);

  // One from the file dialog is not in the list.
  await (await open()).finish("b.replay");
  expect(wrapper.get("iframe").attributes("src")).toBe("match://localhost/2");
  expect(row.attributes("aria-current")).toBe("false");
});

test("only one replay is opened at a time", async () => {
  const { button, row, open, openings } = await start();
  const listedOne = await open(row);
  expect(button.attributes()).toHaveProperty("disabled");
  await row.trigger("click");
  expect(openings).toHaveLength(1);
  await listedOne.finish(null);

  const picked = await open();
  await row.trigger("click");
  expect(openings).toHaveLength(2);
  await picked.finish(null);
  await open(row);
});

test("a listed replay that can't be played keeps its row and the focus", async () => {
  const { wrapper, row, open } = await start();
  row.element.focus();
  await (await open(row)).fail("rocket: <b>unsupported</b>");
  expect(wrapper.get("main [role=alert]").text()).toContain("rocket: <b>unsupported</b>");
  expect(row.attributes("aria-current")).toBe("true");
  expect(document.activeElement).toBe(row.element);
  await (await open(row)).finish(null);
  expect(wrapper.find("iframe").exists()).toBe(true);
});

test("a match doesn't take the focus from the search", async () => {
  const { wrapper, row, open } = await start();
  const opening = await open(row);
  const input = wrapper.get<HTMLInputElement>("input").element;
  input.focus();
  await opening.finish(null);
  await wrapper.get("iframe").trigger("load");
  expect(document.activeElement).toBe(input);
});

test("a file that can't be opened doesn't take the focus from the search", async () => {
  const { wrapper, open } = await start();
  const opening = await open();
  const input = wrapper.get<HTMLInputElement>("input").element;
  input.focus();
  await opening.fail("failed");
  expect(document.activeElement).toBe(input);
});

test("only the selected one of two replays with the same path is marked", async () => {
  const { wrapper, open } = await start("macos", [listed, { ...listed, position: 2 }]);
  const rows = wrapper.findAll("li button");
  const marked = () => rows.map((row) => row.attributes("aria-current"));
  const opening = await open(rows[1]);
  expect(marked()).toEqual(["false", "true"]);
  await opening.fail("The path of this replay has unreadable characters");
  expect(marked()).toEqual(["false", "true"]);
});

test.each([".settings", ".filter"])("dropping a replay closes %s and focuses playback", async (selector) => {
  const { wrapper, openings } = await start();
  await wrapper.get(selector).trigger("click");
  expect(wrapper.find("dialog[open]").exists()).toBe(true);
  await emit("replay-dropped");
  await flushPromises();
  await openings[0]!.finish("drop.replay");
  expect(wrapper.find("dialog[open]").exists()).toBe(false);
  expect(document.activeElement).toBe(wrapper.get("iframe").element);
});

test("a drop during playback dismisses Settings before the replacement match loads", async () => {
  const { wrapper, openings, open } = await start();
  await (await open()).finish("first.replay");
  await wrapper.get(".settings").trigger("click");
  await emit("replay-dropped");
  await flushPromises();
  openings[1]!.loading("second.replay");
  await flushPromises();
  expect(wrapper.find("dialog[open]").exists()).toBe(false);
  await openings[1]!.finish("second.replay");
  expect(document.activeElement).toBe(wrapper.get("iframe").element);
});

test("a dropped file opens like a picked one", async () => {
  const { wrapper, row, open, openings } = await start();
  await emit("replay-dropped");
  await flushPromises();
  expect(openings.map(({ command }) => command)).toEqual(["open_dropped_replay"]);
  openings[0]!.loading("<b>é</b>.replay");
  await flushPromises();
  expect(wrapper.get("main [role=status]").text()).toBe("Loading <b>é</b>.replay");
  await openings[0]!.finish("<b>é</b>.replay");
  const frame = wrapper.get("iframe");
  expect(frame.attributes("title")).toBe("Match <b>é</b>.replay");
  expect(document.activeElement).toBe(frame.element);

  // While another replay is being opened, a drop does nothing.
  const listedOne = await open(row);
  await emit("replay-dropped");
  await flushPromises();
  expect(openings).toHaveLength(2);
  await listedOne.finish(null);

  await emit("replay-dropped");
  await flushPromises();
  await openings[2]!.fail("<b>notes</b>.txt is not a .replay file");
  expect(wrapper.get("[role=alert]").text()).toContain("<b>notes</b>.txt is not a .replay file");
});

/** What `shortcut.js` sends, from the window or from the match. */
async function pressShortcut(data: unknown = "toggle-list") {
  dispatchEvent(new MessageEvent("message", { data }));
  await flushPromises();
}

test("hiding the list applies only during playback, even after relaunch", async () => {
  const { wrapper, row, open } = await start();
  await (await open(row)).finish(null);
  const button = wrapper.get(".toggle");
  const list = wrapper.get<HTMLElement>(".library");
  expect(button.text()).toBe("Hide list");
  await wrapper.get("input").setValue("sovereign");

  await button.trigger("click");
  expect(button.text()).toBe("Show list");
  expect(list.isVisible()).toBe(false);
  expect(wrapper.get("main").classes()).toContain("wide");
  await pressShortcut();
  expect(list.isVisible()).toBe(true);
  // The same list as before, with its search.
  expect(wrapper.get("li button").element).toBe(row.element);
  expect(wrapper.get("input").element.value).toBe("sovereign");
  // The match page can send anything.
  for (const data of [null, "toggle", { type: "toggle-list" }]) await pressShortcut(data);
  expect(list.isVisible()).toBe(true);

  await pressShortcut();
  wrapper.unmount();
  const next = await start();
  expect(next.wrapper.get(".library").isVisible()).toBe(true);
  expect(next.wrapper.find("aside, iframe, [aria-current=true]").exists()).toBe(false);
  await pressShortcut();
  expect(next.wrapper.get(".library").isVisible()).toBe(true);
  await (await next.open(next.row)).finish(null);
  expect(next.wrapper.get(".library").isVisible()).toBe(false);
  expect(next.wrapper.get(".toggle").text()).toBe("Show list");
  await pressShortcut();
  next.wrapper.unmount();
  expect((await start()).wrapper.get(".library").isVisible()).toBe(true);
});

test("hiding the list keeps the focus where it can be used", async () => {
  const { wrapper, row, open } = await start();
  await (await open(row)).finish(null);
  const button = wrapper.get<HTMLElement>(".toggle");
  const frame = wrapper.get("iframe").element;
  // The keys of the match go on working after the shortcut and after the mouse.
  await pressShortcut();
  expect(document.activeElement).toBe(frame);
  button.element.focus();
  await button.trigger("click", { detail: 1 });
  expect(document.activeElement).toBe(frame);
  // With the keyboard, the button can be used again.
  button.element.focus();
  await button.trigger("click", { detail: 0 });
  expect(document.activeElement).toBe(button.element);

  await pressShortcut();
  wrapper.get<HTMLElement>("input").element.focus();
  await pressShortcut();
  expect(document.activeElement).toBe(frame);
});

test("only plain Escape returns to the library from the window", async () => {
  const { wrapper, row, open } = await start();
  await (await open(row)).finish(null);
  const toggle = wrapper.get(".toggle");
  for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
    await toggle.trigger("keydown", { key: "Escape", [modifier]: true });
    expect(wrapper.find("iframe").exists()).toBe(true);
  }
  await toggle.trigger("keydown", { key: "Escape" });
  expect(wrapper.find("iframe").exists()).toBe(false);
});

test("Escape from the playing frame restores Table, search, details and keyboard focus", async () => {
  const { wrapper, row, open } = await start();
  await wrapper.get(".switch button:last-child").trigger("click");
  await wrapper.get("input").setValue("sovereign");
  await (await open(row)).finish(null);
  await pressShortcut();
  await pressShortcut("return-to-library");
  // The test webview doesn't load the custom match: protocol.
  const frame = wrapper.get<HTMLIFrameElement>("iframe").element;
  Object.defineProperty(frame, "contentWindow", { value: window });
  dispatchEvent(new MessageEvent("message", { data: "return-to-library", source: window }));
  await flushPromises();
  expect(wrapper.find("iframe").exists()).toBe(false);
  expect(wrapper.get(".library").isVisible()).toBe(true);
  expect(wrapper.get(".table .replay").element).toBe(document.activeElement);
  expect(wrapper.get("aside").text()).toContain("Final");
  expect(wrapper.get("input").element.value).toBe("sovereign");
});

test("only the mounted window opens a dropped file", async () => {
  const { wrapper, openings } = await start();
  // Vite does this after a change, without ending the listener.
  mount(App, { attachTo: document.body });
  await flushPromises();
  wrapper.unmount();
  await emit("replay-dropped");
  await flushPromises();
  expect(openings).toHaveLength(1);
});

test("closes only after the last changes are saved", async () => {
  const calls: string[] = [];
  let save = (_error?: unknown) => {};
  mockIPC((command, payload) => {
    if (command === "list_replays") return { directory: "/d", replays: [{ ...listed, recording: "r:1" }] };
    if (command === "list_edits") return { edits: {}, moved: {} };
    if (command === "plugin:app|version") return "1.2.3";
    calls.push(command);
    if (command === "plugin:window|destroy") return expect(payload).toEqual({ label: "main" });
    expect(command).toBe("edit_recording");
    return new Promise((resolve, reject) => {
      save = (error) => error ? reject(error)
        : resolve({ favorite: false, note: "", name: "", tags: ["clutch"], revision: 1 });
    });
  }, { shouldMockEvents: true });
  const wrapper = mount(App, { attachTo: document.body });
  await flushPromises();
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".organize button").trigger("click");
  // It is not even added yet.
  const input = wrapper.get<HTMLInputElement>(".edits input[list]");
  input.element.focus();
  await input.setValue("clutch");
  expect(calls).toEqual([]);

  await emit("tauri://close-requested");
  await flushPromises();
  expect(calls).toEqual(["edit_recording"]);
  save({ kind: "other", message: "The disk is full" });
  await flushPromises();
  expect(calls).toEqual(["edit_recording"]);
  const dialog = wrapper.get<HTMLDialogElement>("[aria-labelledby=unsaved-title]");
  expect(dialog.element.open).toBe(true);
  expect(dialog.text()).toContain("The disk is full");
  await dialog.get(".buttons button").trigger("click");
  expect(dialog.element.open).toBe(false);

  await emit("tauri://close-requested");
  await flushPromises();
  expect(dialog.element.open).toBe(true);
  await dialog.get(".primary").trigger("click");
  save();
  await flushPromises();
  expect(calls).toEqual(["edit_recording", "edit_recording", "plugin:window|destroy"]);
});

test("a tag that is typed while the window waits to close is saved too", async () => {
  const calls: unknown[] = [];
  const saves: (() => void)[] = [];
  mockIPC((command, payload) => {
    if (command === "list_replays") return { directory: "/d", replays: [{ ...listed, recording: "r:1" }] };
    if (command === "list_edits") return { edits: {}, moved: {} };
    if (command === "plugin:app|version") return "1.2.3";
    if (command !== "edit_recording") return void calls.push(command);
    calls.push((payload as { change: unknown }).change);
    return new Promise((resolve) => {
      saves.push(() => resolve({ favorite: true, note: "", name: "", tags: [], revision: 1 }));
    });
  }, { shouldMockEvents: true });
  const wrapper = mount(App, { attachTo: document.body });
  await flushPromises();
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".organize button").trigger("click");
  await wrapper.get("li .star").trigger("click");
  await emit("tauri://close-requested");
  const input = wrapper.get<HTMLInputElement>(".edits input[list]");
  input.element.focus();
  await input.setValue("clutch");
  saves[0]!();
  await flushPromises();
  expect(calls).toEqual([{ favorite: true }, { addTag: "clutch" }]);
  saves[1]!();
  await flushPromises();
  expect(calls.at(-1)).toBe("plugin:window|destroy");
});

test("closing twice while a change is saved asks or closes only once", async () => {
  vi.useFakeTimers();
  try {
    const calls: string[] = [];
    let save = () => {};
    mockIPC((command) => {
      if (command === "list_replays") return { directory: "/d", replays: [{ ...listed, recording: "r:1" }] };
      if (command === "list_edits") return { edits: {}, moved: {} };
      if (command === "plugin:app|version") return "1.2.3";
      calls.push(command);
      if (command !== "edit_recording") return;
      return new Promise((resolve) => {
        save = () => resolve({ favorite: true, note: "", name: "", tags: [], revision: 1 });
      });
    }, { shouldMockEvents: true });
    const wrapper = mount(App, { attachTo: document.body });
    await vi.advanceTimersByTimeAsync(0);
    await wrapper.get("li .star").trigger("click");
    await emit("tauri://close-requested");
    await vi.advanceTimersByTimeAsync(5000);
    await emit("tauri://close-requested");
    await vi.advanceTimersByTimeAsync(2000);
    expect(wrapper.get<HTMLDialogElement>("[aria-labelledby=unsaved-title]").element.open).toBe(true);
    // The second attempt doesn't close the window behind the question.
    save();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual(["edit_recording"]);
    // Later ones work again.
    await emit("tauri://close-requested");
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["edit_recording", "plugin:window|destroy"]);
  } finally {
    vi.useRealTimers();
  }
});

test("closes at once without changes, and when the user gives them up", async () => {
  const calls: string[] = [];
  mockIPC((command) => {
    if (command === "list_replays") return { directory: "/d", replays: [{ ...listed, recording: "r:1" }] };
    if (command === "list_edits") return { edits: {}, moved: {} };
    if (command === "plugin:app|version") return "1.2.3";
    calls.push(command);
    if (command === "edit_recording") throw { kind: "other", message: "no" };
  }, { shouldMockEvents: true });
  const wrapper = mount(App, { attachTo: document.body });
  await flushPromises();
  await emit("tauri://close-requested");
  await flushPromises();
  expect(calls).toEqual(["plugin:window|destroy"]);
  await wrapper.get("li .star").trigger("click");
  await emit("tauri://close-requested");
  await flushPromises();
  expect(calls).toEqual(["plugin:window|destroy", "edit_recording"]);
  await wrapper.get(".discard").trigger("click");
  expect(calls.at(-1)).toBe("plugin:window|destroy");
});

test("the app waits for the window before it closes", async () => {
  const listeners: unknown[] = [];
  mockIPC((command, payload) => {
    if (command === "plugin:event|listen") return listeners.push(payload);
    if (command === "list_replays") return { directory: "/d", replays: [] };
    if (command === "list_edits") return { edits: {}, moved: {} };
  });
  mount(App);
  await flushPromises();
  // Tauri ignores a listener for any target when it decides this.
  expect(listeners).toContainEqual(expect.objectContaining({
    event: "tauri://close-requested", target: { kind: "Window", label: "main" },
  }));
});

test("keeps the match frame hidden until loaded and painted, including when switching replays", async () => {
  vi.useFakeTimers();
  try {
    const { wrapper, row, open } = await start();
    const first = await open(row);
    expect(wrapper.get("main [role=status]").text()).toBe("Loading <b>Final</b>");

    await first.finish(null);
    const frame1 = wrapper.get("iframe");
    // Before load + paint, the frame stays hidden and the visual loading text stays in place.
    expect(frame1.classes()).toContain("loading");
    expect(wrapper.get("main .message[aria-hidden=true]").text()).toBe("Loading <b>Final</b>");
    expect(document.activeElement).toBe(frame1.element);

    // Load fires -> wait two animation frames before revealing.
    await frame1.trigger("load");
    expect(frame1.classes()).toContain("loading");
    await vi.advanceTimersByTimeAsync(100);
    await flushPromises();
    expect(frame1.classes()).not.toContain("loading");
    expect(wrapper.find("main .message").exists()).toBe(false);

    // Cancelling the picker keeps the ready frame visible without hiding it.
    await (await open()).finish(null);
    expect(wrapper.get("iframe").classes()).not.toContain("loading");

    // Switching to another replay hides the new frame until its own load + paint finish.
    const second = await open();
    second.loading("next.replay");
    await flushPromises();
    expect(wrapper.find("iframe").exists()).toBe(false);
    await second.finish("next.replay");
    const frame2 = wrapper.get("iframe");
    expect(frame2.classes()).toContain("loading");
    expect(wrapper.get("main .message[aria-hidden=true]").text()).toBe("Loading next.replay");

    // Toggling the sidebar while loading preserves focus and shortcuts.
    await pressShortcut();
    expect(wrapper.get(".library").isVisible()).toBe(false);
    await frame2.trigger("load");
    await vi.advanceTimersByTimeAsync(100);
    await flushPromises();
    expect(frame2.classes()).not.toContain("loading");
    expect(wrapper.find("main .message").exists()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
