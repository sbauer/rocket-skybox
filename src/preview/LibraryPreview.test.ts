import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, test } from "vitest";
import LibraryPreview from "./LibraryPreview.vue";
import { samples, sessions } from "./replays";

enableAutoUnmount(afterEach);

test("a session can cross midnight but a gap of exactly one hour starts another", () => {
  const example = samples()[0]!;
  const rows = ["2026-12-26T00:40", "2026-12-25T23:41", "2026-12-25T22:41"]
    .map(date => ({ ...example, date }));
  expect(sessions(rows)).toEqual([rows.slice(0, 2), rows.slice(2)]);
});

test("a remembered match stays selected across views and a trip to playback", async () => {
  const app = mount(LibraryPreview);
  await app.get("input[type=search]").setValue("alex win");
  expect(app.findAll(".row")).toHaveLength(2);
  await app.findAll(".row .fields")[1]!.trigger("click");
  await app.get(".switch button:last-child").trigger("click");
  expect(app.get(".details").text()).toContain("Forfeit");
  await app.get(".play").trigger("click");
  expect(app.findAll("nav button")).toHaveLength(2);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await flushPromises();
  expect(app.get(".sessions .current").text()).toContain("Urban Central");
  expect(app.findAll(".row")).toHaveLength(2);
});

test("unknown scores are not losses and an unreadable replay cannot open", async () => {
  const app = mount(LibraryPreview);
  await app.get("input[type=search]").setValue("new_map_p");
  expect(app.get(".stadium").text()).toContain("Unknown");
  expect(app.get(".stadium").text()).toContain("?");
  await app.get("input[type=search]").setValue("unreadable");
  expect(app.find(".play").exists()).toBe(false);
  await app.get(".row .fields").trigger("keydown", { key: "Enter" });
  expect(app.get(".warning").text()).toContain("couldn’t be read");
});
