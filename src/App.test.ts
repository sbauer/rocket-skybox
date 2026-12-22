import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, test } from "vitest";
import App from "./App.vue";

afterEach(clearMocks);

async function versionLine(handler: (command: string) => unknown) {
  mockIPC(handler);
  const wrapper = mount(App);
  await flushPromises();
  return wrapper.get("[role=status]");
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
