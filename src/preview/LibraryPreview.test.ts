import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, test } from "vitest";
import LibraryPreview from "./LibraryPreview.vue";
import { perspective, playersIn, records } from "./perspective";
import { samples, sessions } from "./replays";

enableAutoUnmount(afterEach);

test("each game restarts the one-hour break, so a session can last longer than an hour", () => {
  const example = samples()[0]!;
  const rows = ["13:10", "12:10", "11:45", "11:30", "11:15", "11:00"]
    .map(time => ({ ...example, date: `2026-12-26T${time}` }));
  expect(sessions(rows)).toEqual([rows.slice(0, 1), rows.slice(1)]);
});

test("a session can cross midnight but a gap of exactly one hour starts another", () => {
  const example = samples()[0]!;
  const rows = ["2026-12-26T00:40", "2026-12-25T23:41", "2026-12-25T22:41"]
    .map(date => ({ ...example, date }));
  expect(sessions(rows)).toEqual([rows.slice(0, 2), rows.slice(2)]);
});

test("Sessions opens without a current match, including after a relaunch", async () => {
  const app = mount(LibraryPreview);
  const first = app.get('.sessions .fields[tabindex="0"]');
  await first.trigger("focus");
  expect(app.find('.current, :checked, .details, .watching').exists()).toBe(false);
  await app.get("input[type=search]").setValue("Great comeback");
  expect(app.findAll(".row")).toHaveLength(1);
  expect(app.find(".details").exists()).toBe(false);
  await app.get(".fields").trigger("click");
  expect(app.get(".details").text()).toContain("DFH Stadium");
  expect(app.find(".watching").exists()).toBe(false);
  await app.get(".play").trigger("click");
  expect(app.find(".watching").exists()).toBe(true);
  app.unmount();
  const relaunched = mount(LibraryPreview);
  expect(relaunched.find(".sessions").exists()).toBe(true);
  expect(relaunched.find(".current, :checked, .details, .watching").exists()).toBe(false);
});

test.each(["Sessions", "Table"])("closing details restores focus and preserves the %s library", async layout => {
  const app = mount(LibraryPreview, { attachTo: document.body });
  if (layout === "Table") await app.get(".switch button:last-child").trigger("click");
  await app.get("input[type=search]").setValue("alex");
  await app.get(".leaders button").trigger("click");
  const replay = app.findAll(".row button.fields")[1]!;
  await app.get(".row input").setValue(true);
  await replay.trigger("click");
  const list = app.get(".scroll").element;
  list.scrollTop = 100;
  const close = app.get<HTMLButtonElement>('[aria-label="Close match details"]');
  close.element.focus();
  if (layout === "Table") await close.trigger("click");
  else await close.trigger("keydown", { key: "Escape" });
  await flushPromises();
  expect(app.find(".details, .current, .watching").exists()).toBe(false);
  expect(document.activeElement).toBe(replay.element);
  expect(replay.attributes("tabindex")).toBe("0");
  expect(list.scrollTop).toBe(100);
  expect(app.get(".switch [aria-pressed=true]").text()).toBe(layout);
  expect(app.get<HTMLInputElement>("input[type=search]").element.value).toBe("alex");
  expect(app.get(".chips .chip").text()).toContain("Alex");
  expect(app.get(".bulk").text()).toContain("1 selected");
  await replay.trigger("click");
  expect(app.find(".details").exists()).toBe(true);
});

test("Escape in an open dialog doesn't also dismiss match details", async () => {
  const app = mount(LibraryPreview);
  await app.get(".row .fields").trigger("click");
  await app.get(".details [aria-label='Edit name, tags and note']").trigger("click");
  await flushPromises();
  expect(app.find("dialog[open]").exists()).toBe(true);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await flushPromises();
  expect(app.find(".details").exists()).toBe(true);
});

test("missing folders lead to Settings; cancel, save and reset never open a replay", async () => {
  const app = mount(LibraryPreview);
  await app.get(".preview").trigger("click");
  await app.findAll(".options button").find(b => b.text() === "No folder")!.trigger("click");
  expect(app.get(".empty button").text()).toBe("Open Settings");
  expect(app.find("dialog[open], .row, .details, .watching").exists()).toBe(false);
  await app.get(".empty button").trigger("click");
  await flushPromises();
  expect(app.get("dialog[open] h3").text()).toBe("Replay library");
  await app.get("dialog select").setValue("custom");
  await app.get("dialog form button[type=button]").trigger("click");
  expect(app.get(".empty").text()).toContain("Where are your replays?");
  await app.get(".empty button").trigger("click");
  expect(app.get<HTMLSelectElement>("dialog select").element.value).toBe("auto");
  await app.get("dialog select").setValue("custom");
  await app.get("dialog form").trigger("submit");
  expect(app.find(".sessions .row").exists()).toBe(true);
  expect(app.find(".current, :checked, .details, .watching").exists()).toBe(false);
  await app.get("header button:last-child").trigger("click");
  await app.get("dialog select").setValue("empty");
  await app.get("dialog form").trigger("submit");
  expect(app.get(".empty h2").text()).toBe("No replays in this folder");
  await app.get(".empty button").trigger("click");
  await app.get("dialog select").setValue("auto");
  await app.get("dialog form").trigger("submit");
  expect(app.get(".empty h2").text()).toBe("Where are your replays?");
});

test("a remembered match stays selected across views and a trip to playback", async () => {
  const app = mount(LibraryPreview);
  await app.get("input[type=search]").setValue("alex win 2v2");
  expect(app.findAll(".row")).toHaveLength(2);
  await app.findAll(".row .fields")[1]!.trigger("click");
  await app.get(".switch button:last-child").trigger("click");
  expect(app.get(".details").text()).toContain("Forfeit");
  await app.get(".play").trigger("click");
  expect(app.findAll("nav button")).toHaveLength(2);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await flushPromises();
  expect(app.get(".headings").text()).toContain("Played");
  expect(app.get(".current").text()).toContain("Urban Central");
  expect(app.findAll(".row")).toHaveLength(2);
});

test("unknown scores are not losses and an unreadable replay cannot open", async () => {
  const app = mount(LibraryPreview);
  await app.get("input[type=search]").setValue("new_map_p");
  await app.get(".row .fields").trigger("click");
  expect(app.get(".stadium").text()).toContain("Unknown");
  expect(app.get(".stadium").text()).toContain("?");
  await app.get("input[type=search]").setValue("unreadable");
  expect(app.find(".play").exists()).toBe(false);
  await app.get(".row .fields").trigger("keydown", { key: "Enter" });
  expect(app.get(".warning").text()).toContain("couldn’t be read");
});

test("the viewer changes the result but not the recording, score order or saver", async () => {
  const app = mount(LibraryPreview);
  await app.get(".row .fields").trigger("click");
  const viewer = app.get('[aria-label="Viewing as"]');
  expect(app.get(".session strong").text()).toBe("2W · 1L");
  expect(app.get(".current .result").text()).toBe("Win");
  expect(app.get(".details").text()).toContain("Saved by Nova");
  await viewer.setValue("nova");
  expect(app.get(".session strong").text()).toBe("0W · 1L");
  expect(app.get(".current .result").text()).toBe("Loss");
  expect(app.get(".stadium").text()).toContain("Orange · You");
  expect(app.get(".stadium").text()).toContain("Loss");
  expect(app.get(".current .score").text()).toContain("3 – 2");
  await app.get(".play").trigger("click");
  expect(app.get('nav [aria-current="true"]').text()).toContain("Loss");
  await app.get("#return").trigger("click");
  await viewer.setValue("mika");
  expect(app.get(".current .result").text()).toBe("Unknown");
  await viewer.setValue("");
  expect(app.find(".session strong, .leaders").exists()).toBe(false);
  expect(app.get(".stadium").text()).not.toContain("You");
});

test("the record opens only decided games together and follows the viewer and filters", async () => {
  const app = mount(LibraryPreview);
  await app.get(".perspective > button").trigger("click");
  const alex = app.findAll(".records button").find(b => b.text().includes("Alex"))!;
  expect(alex.text()).toContain("2 wins");
  expect(alex.text()).toContain("2 losses");
  await alex.trigger("click");
  expect(app.find(".current").exists()).toBe(false);
  expect(app.findAll(".row .map strong").map(m => m.text())).toEqual([
    "DFH Stadium", "Mannfield", "Urban Central", "Champions Field",
  ]);
  await app.get(".switch button:last-child").trigger("click");
  await app.get(".row .fields").trigger("click");
  await app.get(".play").trigger("click");
  expect(app.findAll("nav button")).toHaveLength(4);
  await app.get("#return").trigger("click");
  await app.get(".chips .chip").trigger("click");
  await app.get("input[type=search]").setValue("alex");
  await app.findAll(".toolbar button").find(b => b.text() === "Filters")!.trigger("click");
  await app.get('[aria-label="Result"]').setValue("Win");
  await app.get("dialog form").trigger("submit");
  expect(app.findAll(".row")).toHaveLength(3);
  await app.get(".leaders button").trigger("click");
  expect(app.findAll(".row")).toHaveLength(2);
  await app.get('[aria-label="Viewing as"]').setValue("nova");
  expect(app.find(".current").exists()).toBe(false);
  expect(app.findAll(".chips .chip").map(c => c.text())).toEqual(["Result: Win"]);
  expect(app.get(".row .map strong").text()).toBe("Champions Field");
});

test("shared names do not merge accounts, and an ambiguous viewer has no result", () => {
  const example = samples()[0]!;
  const viewer = { id: "one", name: "Same" };
  const other = { id: "two", name: "Same" };
  const match = { ...example, teams: [[viewer, other, other], []] } satisfies typeof example;
  expect(playersIn([match]).map(p => p.label)).toEqual(["Same (1)", "Same (2)"]);
  expect(records([match], viewer.id)).toMatchObject([["two", { wins: 1, losses: 0 }]]);
  expect(perspective(match, other.id).result).toBeNull();
  expect(perspective({ ...match, orange: match.blue }, viewer.id).result).toBeNull();
});
