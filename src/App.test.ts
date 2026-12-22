import type { Channel } from "@tauri-apps/api/core";
import { clearMocks, mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, test } from "vitest";
import App from "./App.vue";

enableAutoUnmount(afterEach);
afterEach(clearMocks);

async function versionLine(handler: (command: string) => unknown) {
  mockIPC(handler);
  const wrapper = mount(App);
  await flushPromises();
  return wrapper.get("[role=status]");
}

/** One use of the button. The test says what the app answers, and when. */
interface Opening {
  loading: (name: string) => void;
  finish: (name: string | null) => Promise<void>;
  fail: (message: string) => Promise<void>;
}

async function settle(answer: () => void) {
  answer();
  await flushPromises();
}

async function start(system = "macos") {
  const openings: Opening[] = [];
  mockIPC((command, payload) => {
    if (command !== "open_replay") return "1.2.3";
    const { loading, ...others } = payload as { loading: Channel<string> };
    expect(others).toEqual({});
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
  const button = wrapper.get("button");
  async function open(): Promise<Opening> {
    const before = openings.length;
    await button.trigger("click");
    expect(openings).toHaveLength(before + 1);
    return openings[before]!;
  }
  return { wrapper, button, open };
}

test("shows the version", async () => {
  const commands: string[] = [];
  const line = await versionLine((command) => {
    commands.push(command);
    return "1.2.3";
  });
  expect(line.text()).toBe("Version 1.2.3");
  expect(commands).toEqual(["plugin:app|version"]);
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
  expect(wrapper.get("[role=status]").text()).toBe("Loading <b>é</b>.replay");
  expect(wrapper.find("b").exists()).toBe(false);

  await opening.finish("<b>é</b>.replay");
  const frame = wrapper.get("iframe");
  expect(frame.attributes("src")).toBe(url);
  expect(frame.attributes("sandbox")).toBe("allow-scripts");
  expect(frame.attributes("title")).toBe("Match <b>é</b>.replay");
  expect(wrapper.find("[role=status]").exists()).toBe(false);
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
