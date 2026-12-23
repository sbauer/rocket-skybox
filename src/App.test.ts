import type { Channel } from "@tauri-apps/api/core";
import { clearMocks, mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, test } from "vitest";
import App from "./App.vue";
import type { LibraryReplay } from "./library";

enableAutoUnmount(afterEach);
afterEach(clearMocks);

const listed: LibraryReplay = {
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
    expect(command).toBe("plugin:app|version");
    return handler();
  });
  const wrapper = mount(App);
  await flushPromises();
  return wrapper.get("main [role=status]");
}

/** One use of the button, or one click in the list. The test says what the app answers, and when. */
interface Opening {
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
    if (command === "plugin:app|version") return "1.2.3";
    const { loading, ...others } = payload as { loading: Channel<string> };
    if (command === "open_listed_replay") expect(payload).toEqual({ path: listed.path });
    else expect([command, others]).toEqual(["open_replay", {}]);
    return new Promise((resolve, reject) => {
      openings.push({
        loading: (name) => loading.onmessage(name),
        finish: (name) => settle(() => resolve(name)),
        fail: (message) => settle(() => reject(message)),
      });
    });
  });
  mockConvertFileSrc(system);
  const wrapper = mount(App, { attachTo: document.body });
  await flushPromises();
  const button = wrapper.get("header button");
  const row = wrapper.get<HTMLElement>("li button");
  async function open(from = button): Promise<Opening> {
    const before = openings.length;
    await from.trigger("click");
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

test("a click in the list opens that replay", async () => {
  const { wrapper, row, open } = await start();
  const opening = await open(row);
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
