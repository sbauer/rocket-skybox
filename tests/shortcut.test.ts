// The script that the app adds to the window and to the frame of the match.
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";

const script = readFileSync("src-tauri/src/shortcut.js", "utf8");

afterEach(() => vi.unstubAllGlobals());

/** Runs the script as on this system. Returns a function that presses a key. */
function start(platform: string) {
  const target = new EventTarget();
  const postMessage = vi.fn();
  vi.stubGlobal("navigator", { platform });
  vi.stubGlobal("top", { postMessage });
  vi.stubGlobal("addEventListener", target.addEventListener.bind(target));
  new Function(script)();
  return (key: string, modifiers: object = {}) => {
    const none = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false };
    const event = new Event("keydown", { cancelable: true });
    target.dispatchEvent(Object.assign(event, { key, ...none, ...modifiers }));
    const sent = postMessage.mock.calls.map(([message]) => message);
    postMessage.mockClear();
    return { taken: event.defaultPrevented, sent };
  };
}

const TAKEN = { taken: true, sent: ["toggle-list"] };
const LEFT = { taken: false, sent: [] };

test("only plain Escape in the frame asks to return to the library", () => {
  const press = start("MacIntel");
  expect(press("Escape").sent).toEqual(["return-to-library"]);
  expect(press("Escape", { repeat: true })).toEqual(LEFT);
  expect(press("Escape", { shiftKey: true })).toEqual(LEFT);
  vi.stubGlobal("top", window);
  expect(press("Escape")).toEqual(LEFT);
});

test.each([
  ["MacIntel", { metaKey: true }, { ctrlKey: true }],
  ["Win32", { ctrlKey: true }, { metaKey: true }],
  ["Linux x86_64", { ctrlKey: true }, { metaKey: true }],
])("takes only its own shortcut on %s", (platform, right, wrong) => {
  const press = start(platform);
  expect(press("b", right)).toEqual(TAKEN);
  // With Caps Lock.
  expect(press("B", right)).toEqual(TAKEN);
  // Holding it doesn't keep switching.
  expect(press("b", { ...right, repeat: true })).toEqual({ taken: true, sent: [] });

  expect(press("b", wrong)).toEqual(LEFT);
  expect(press("b", { ...right, ...wrong })).toEqual(LEFT);
  expect(press("b", { ...right, shiftKey: true })).toEqual(LEFT);
  expect(press("b", { ...right, altKey: true })).toEqual(LEFT);
  expect(press("v", right)).toEqual(LEFT);
  // All the keys of the match page, and the shortcut without its modifier.
  for (const key of [" ", "ArrowLeft", "ArrowRight", "Home", "End", ..."pnsvc<>b"]) {
    expect(press(key)).toEqual(LEFT);
  }
});

test("works when the page stops the event", () => {
  const postMessage = vi.fn();
  vi.stubGlobal("navigator", { platform: "Win32" });
  vi.stubGlobal("top", { postMessage });
  new Function(script)();
  document.body.addEventListener("keydown", (event) => event.stopPropagation());
  const press = { key: "b", ctrlKey: true, bubbles: true, cancelable: true };
  document.body.dispatchEvent(new KeyboardEvent("keydown", press));
  expect(postMessage).toHaveBeenCalledWith("toggle-list", "*");
});
