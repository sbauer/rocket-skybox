import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, test } from "vitest";
import type { LibraryReplay } from "./library";
import type { Edit, SavedEdits } from "./recordings";
import ReplayLibrary from "./ReplayLibrary.vue";
import "./style.css";
import { unknownMatch } from "../tests/library";

enableAutoUnmount(afterEach);
afterEach(clearMocks);
afterEach(() => localStorage.clear());

const HOSTILE = "<img src=x onerror=alert(1)>";

function readable(position: number, fields: object = {}): LibraryReplay {
  const file = `${position}.replay`;
  return {
    ...unknownMatch,
    position,
    path: `/d/${file}`,
    file,
    modified: null,
    status: "ok",
    error: null,
    name: null,
    date: "2026-12-20 21-14-00",
    map: position % 2 ? "street_p" : "Park_P",
    match_type: "Online",
    blue_score: 2,
    blue_score_derived: false,
    orange_score: 1,
    orange_score_derived: false,
    ...fields,
  };
}

function unreadable(position: number, file: string): LibraryReplay {
  return {
    ...unknownMatch,
    position,
    path: `/d/${file}`,
    file,
    modified: null,
    status: "unreadable",
    error: "damaged",
    name: null,
    date: null,
    map: null,
    match_type: null,
    blue_score: null,
    blue_score_derived: false,
    orange_score: null,
    orange_score_derived: false,
  };
}

interface Call {
  command: string;
  payload: unknown;
  answer: (result: unknown) => Promise<void>;
  fail: (error: unknown) => Promise<void>;
}

interface Saving {
  recording: string;
  change: Edit;
}

/** How the app answers for stars and notes. Without this, there are none. */
interface Edits {
  list: () => unknown;
  edit: (saving: Saving) => unknown;
}

/** The test answers each other command when it wants to. */
function start(props: { busy?: boolean; current?: string } = {}, app: Partial<Edits> = {}) {
  const calls: Call[] = [];
  mockIPC(
    (command, payload) =>
      command === "list_edits" ? Promise.resolve((app.list ?? (() => ({})))()).then((edits) => ({ edits, moved: {} }))
      : command === "edit_recording" ? app.edit!(payload as unknown as Saving)
      : new Promise((resolve, reject) => {
        calls.push({
          command,
          payload,
          answer: async (result) => {
            resolve(result);
            await flushPromises();
          },
          fail: async (error) => {
            reject(error);
            await flushPromises();
          },
        });
      }),
  );
  const wrapper = mount(ReplayLibrary, {
    props: { busy: false, playing: !!props.current, ...props },
    attachTo: document.body,
  });
  return {
    wrapper,
    choose: wrapper.get(".choose"),
    refresh: wrapper.get(".refresh"),
    calls,
    list: (replays: LibraryReplay[], directory = "/home/Demos") =>
      calls.at(-1)!.answer({ directory, replays, generation: calls.length }),
    status: () => wrapper.get("[role=status]").text(),
    titles: () => wrapper.findAll(".title").map((title) => title.text()),
  };
}

test("lists the replays in the order of the app", async () => {
  const { wrapper, calls, list, status, titles } = start();
  expect(status()).toBe("Loading replays...");
  expect(wrapper.find(".message").exists()).toBe(false);
  // The first two have the same path, which is rare but possible.
  await list([readable(1), readable(2, { path: "/d/1.replay" }), readable(3)]);
  expect(calls.map((call) => call.command)).toEqual(["list_replays"]);
  expect(titles()).toEqual(["Sovereign Heights", "Beckwith Park", "Sovereign Heights"]);
  expect(status()).toBe("3 replays in Demos");
  const third = wrapper.findAll("li button")[2]!;
  await third.trigger("click", { detail: 1 });
  await third.trigger("click", { detail: 2 });
  expect(wrapper.emitted("open")).toMatchObject([[{ path: "/d/3.replay" }]]);
});

test.each([
  ["Sessions", 1, ".replay", 1],
  ["Sessions", 2, "aside h2", 2],
  ["Table", 2, "aside .close", 1],
] as const)("a double-click in %s plays the original row after details move the target (%i, %s)", async (layout, index, target, detail) => {
  const { wrapper, list } = start();
  await list([readable(1), readable(2), readable(3)]);
  if (layout === "Table") await wrapper.get(".switch button:last-child").trigger("click");
  const position = { clientX: index === 1 ? 705 : 1080, clientY: 214 };
  await wrapper.findAll(".replay")[index]!.trigger("click", { ...position, detail: 1 });
  expect(wrapper.emitted("open")).toBeUndefined();
  const second = target === ".replay" ? wrapper.findAll(target)[2]! : wrapper.get(target);
  await second.trigger("click", { ...position, detail });
  expect(wrapper.emitted("open")).toMatchObject([[{ path: `/d/${index + 1}.replay` }]]);
  expect(wrapper.get("aside").text()).toContain(`${index + 1}.replay`);
});

test("moving the pointer to a different card selects it without playing", async () => {
  const { wrapper, list } = start();
  await list([readable(1), readable(2)]);
  const rows = wrapper.findAll(".replay");
  await rows[0]!.trigger("click", { detail: 1, clientX: 90 });
  await rows[1]!.trigger("click", { detail: 1, clientX: 400 });
  expect(wrapper.get("aside").text()).toContain("2.replay");
  expect(wrapper.emitted("open")).toBeUndefined();
});

test("shows hostile texts only as text", async () => {
  const { wrapper, list, calls, choose, refresh } = start();
  const all = { name: HOSTILE, map: HOSTILE, date: HOSTILE, match_type: HOSTILE };
  await list([readable(1, all), unreadable(2, HOSTILE)], `/${HOSTILE}`);
  expect(wrapper.find("img").exists()).toBe(false);
  // Kept apart from the text around it, whatever its direction.
  expect(wrapper.get("[role=status] bdi").text()).toBe(HOSTILE);
  const [first, second] = wrapper.findAll("li button");
  expect(first!.text().split(HOSTILE)).toHaveLength(5);
  expect(second!.text()).toContain(HOSTILE);

  await choose.trigger("click");
  await calls.at(-1)!.fail(HOSTILE);
  expect(wrapper.get(".error").text()).toBe(HOSTILE);
  await refresh.trigger("click");
  await calls.at(-1)!.fail({ kind: "folder", message: HOSTILE });
  expect(wrapper.get(".message").text()).toContain(HOSTILE);
  expect(wrapper.find("img").exists()).toBe(false);
});

test("searches both rosters and shows the saver's result only when Saver perspective is chosen", async () => {
  const { wrapper, list, calls } = start();
  const match = {
    team_size: 2, length_seconds: 369, forfeit: true, winner: 1, saved_by: "Nova",
    players: [
      { id: "a:nova", name: "Nova", team: 1, is_bot: false },
      { id: null, name: HOSTILE, team: 0, is_bot: true },
    ],
  };
  await list([readable(1, { ...match, saved_by_team: 1 }), readable(2, match)]);
  expect(wrapper.find("img").exists()).toBe(false);
  expect(wrapper.get<HTMLSelectElement>('[aria-label="Viewing as"]').element.value).toBe("");
  expect(wrapper.find(".session .record").exists()).toBe(false);
  expect(wrapper.findAll(".replay")[0]!.text()).not.toContain("Saver:");
  await wrapper.get('[aria-label="Viewing as"]').setValue("saver");
  expect(wrapper.findAll(".replay")[1]!.text()).not.toContain("Saver:");
  await wrapper.get("input").setValue("saver: win");
  expect(wrapper.findAll(".replay")).toHaveLength(1);
  await wrapper.get("input").setValue("nova img 2v2 6:09 win forfeit");
  expect(wrapper.findAll(".replay")).toHaveLength(1);
  const row = wrapper.get(".replay");
  expect(row.text()).toContain(`${HOSTILE} (bot)`);
  await row.trigger("click");
  expect(wrapper.get("aside .meta").text()).toContain("Online 2v2");
  expect(wrapper.get("aside .meta").text()).toContain("~6:09");
  expect(wrapper.get(".verdict").text()).toContain("Saver: win");
  expect(wrapper.get(".verdict small").text()).toBe("Forfeit");
  expect(wrapper.get("aside .stadium").text()).toContain("Orange · Saver");
  await wrapper.get("aside .primary").trigger("click");
  expect(wrapper.emitted("open")).toMatchObject([[{ path: "/d/1.replay" }]]);
  expect(calls).toHaveLength(1);
});

test("switching viewer updates results, session totals, filters, details and playback without altering scores or sessions", async () => {
  const { wrapper, list } = start();
  const sky0 = { id: "a:sky", name: "Sky", team: 0, is_bot: false };
  const sky1 = { id: "a:sky", name: "Sky", team: 1, is_bot: false };
  const nova0 = { id: "a:nova", name: "Nova", team: 0, is_bot: false };
  const nova1 = { id: "a:nova", name: "Nova", team: 1, is_bot: false };
  const replays = [
    readable(1, {
      date: "2026-12-26 21-48-00",
      name: "Great comeback",
      blue_score: 3,
      orange_score: 2,
      winner: 0,
      saved_by: "Nova",
      saved_by_team: 1,
      players: [nova1, sky0],
    }),
    readable(2, {
      date: "2026-12-26 21-35-00",
      blue_score: 1,
      orange_score: 4,
      winner: 1,
      saved_by: "Sky",
      saved_by_team: 1,
      players: [nova0, sky1],
    }),
    readable(3, {
      date: "2026-12-26 19-00-00",
      blue_score: 2,
      orange_score: null,
      winner: null,
      saved_by: "Sky",
      saved_by_team: 0,
      players: [sky0],
    }),
  ];
  await list(replays);

  const selector = wrapper.get<HTMLSelectElement>('[aria-label="Viewing as"]');
  // Sky saved 2 replays vs Nova's 1, so Sky appears first after No player and Replay saver.
  expect(selector.findAll("option").map((option) => option.text())).toEqual([
    "No player", "Replay saver", "Sky", "Nova",
  ]);
  expect(wrapper.findAll(".session")).toHaveLength(2);
  expect(wrapper.find("aside, [aria-current=true]").exists()).toBe(false);

  // Choosing a viewer never auto-selects a replay or regroups sessions.
  await selector.setValue("a:sky");
  expect(wrapper.find("aside, [aria-current=true]").exists()).toBe(false);
  expect(wrapper.findAll(".session")).toHaveLength(2);
  expect(wrapper.findAll(".session .record").map((record) => record.text())).toEqual(["2W · 0L"]);
  expect(wrapper.findAll(".replay .result").map((badge) => badge.text())).toEqual([
    "Win", "Win", "Unknown",
  ]);

  // Select the first match (Blue 3 - 2 Orange, saved by Nova).
  await wrapper.findAll(".replay")[0]!.trigger("click");
  expect(wrapper.get("aside .stadium").text()).toContain("Blue · You");
  expect(wrapper.get("aside .stadium").text()).not.toContain("Orange · You");
  expect(wrapper.get("aside").text()).toContain("Saved by Nova");

  // Switch to Nova (Orange): same 3 - 2 score order, now Loss and Orange · You; selection stays.
  await selector.setValue("a:nova");
  expect(wrapper.findAll(".session")).toHaveLength(2);
  expect(wrapper.get(".replay .score").text()).toContain("Blue 3");
  expect(wrapper.get(".replay .score").text()).toContain("Orange · You 2");
  expect(wrapper.get(".replay .score .orange").classes()).toContain("mine");
  expect(wrapper.get(".replay .score .blue").classes()).not.toContain("mine");
  expect(wrapper.get(".replay .result").text()).toBe("Loss");
  expect(wrapper.findAll(".session .record").map((record) => record.text())).toEqual(["0W · 2L"]);
  expect(wrapper.get("aside .stadium").text()).toContain("Orange · You");
  expect(wrapper.get("aside .stadium").text()).not.toContain("Blue · You");
  expect(wrapper.get("aside").text()).toContain("Saved by Nova");

  // Result filter updates immediately with viewer changes.
  await wrapper.get(".filter").trigger("click");
  await wrapper.get('dialog [aria-label="Result"]').setValue("Win");
  await wrapper.get("dialog:last-child .primary").trigger("click");
  expect(wrapper.findAll(".replay")).toHaveLength(0);
  await selector.setValue("a:sky");
  expect(wrapper.findAll(".replay")).toHaveLength(2);
  expect(wrapper.get("aside").text()).toContain("Great comeback");

  // Clearing viewer removes session totals and "You" markers without changing scores.
  await wrapper.get(".chips button:last-child").trigger("click");
  await selector.setValue("");
  expect(wrapper.find(".session .record").exists()).toBe(false);
  expect(wrapper.get("aside .stadium").text()).not.toContain("You");
  expect(wrapper.find(".replay .score .mine").exists()).toBe(false);
  expect(wrapper.get(".replay .score").text()).toContain("Blue 3");
  expect(wrapper.get(".replay .score").text()).toContain("Orange 2");
  expect(wrapper.get(".replay .score").text()).not.toContain("You");

  // Playback list reflects the chosen viewer too.
  await selector.setValue("a:nova");
  await wrapper.setProps({ playing: true, current: "1 /d/1.replay" });
  expect(wrapper.get(".replay .result").text()).toBe("Loss");
});

test("scores keep Blue-Orange order with team labels and viewer side markers across all views", async () => {
  const { wrapper, list } = start();
  const sky = { id: "a:sky", name: "Sky", team: 0, is_bot: false };
  const nova = { id: "a:nova", name: "Nova", team: 1, is_bot: false };
  await list([
    readable(1, {
      date: "2026-12-26 21-48-00",
      blue_score: 1,
      orange_score: 2,
      winner: 1,
      forfeit: true,
      saved_by: "Sky",
      saved_by_team: 0,
      players: [sky, nova],
    }),
    readable(2, {
      date: "2026-12-26 21-35-00",
      blue_score: 2,
      orange_score: null,
      winner: null,
      saved_by: null,
      saved_by_team: null,
      players: [sky],
    }),
  ]);
  const selector = wrapper.get<HTMLSelectElement>('[aria-label="Viewing as"]');

  const checkMarked = (side: "blue" | "orange" | null, tag: string) => {
    const score = wrapper.findAll(".replay .score")[0]!;
    expect(score.get(".ff").text()).toBe("FF");
    expect(score.get(".blue .team").text()).toBe("B");
    expect(score.get(".orange .team").text()).toBe("O");
    expect(score.get(".blue").text()).toContain("1");
    expect(score.get(".orange").text()).toContain("2");
    expect(score.get(".blue").classes().includes("mine")).toBe(side === "blue");
    expect(score.get(".orange").classes().includes("mine")).toBe(side === "orange");
    if (side === "blue") {
      expect(score.get(".blue .hidden").text()).toBe(`Blue · ${tag}`);
      expect(score.get(".orange .hidden").text()).toBe("Orange");
      expect(score.attributes("title")).toBe(`Forfeit · Blue · ${tag} 1 – Orange 2`);
    } else if (side === "orange") {
      expect(score.get(".blue .hidden").text()).toBe("Blue");
      expect(score.get(".orange .hidden").text()).toBe(`Orange · ${tag}`);
      expect(score.attributes("title")).toBe(`Forfeit · Blue 1 – Orange · ${tag} 2`);
    } else {
      expect(score.get(".blue .hidden").text()).toBe("Blue");
      expect(score.get(".orange .hidden").text()).toBe("Orange");
      expect(score.attributes("title")).toBe("Forfeit · Blue 1 – Orange 2");
    }
    // Partial score stays 2 – ? without becoming 2 – 0.
    const partial = wrapper.findAll(".replay .score")[1]!;
    expect(partial.get(".blue").text()).toContain("2");
    expect(partial.get(".orange").text()).toContain("?");
    expect(partial.get(".orange").text()).not.toContain("0");
  };

  // No viewer: no side marker.
  checkMarked(null, "");

  // Blue viewer: same 1 – 2 score order, Loss, Blue marked as You.
  await selector.setValue("a:sky");
  expect(wrapper.findAll(".replay .result")[0]!.text()).toBe("Loss");
  checkMarked("blue", "You");

  // Orange viewer: same 1 – 2 score order, Win, Orange marked as You; unknown-side match unmarked.
  await selector.setValue("a:nova");
  expect(wrapper.findAll(".replay .result")[0]!.text()).toBe("Win");
  checkMarked("orange", "You");
  expect(wrapper.findAll(".replay .score")[1]!.find(".mine").exists()).toBe(false);

  // Table layout shows B–O heading and keeps markers.
  await wrapper.get(".switch button:last-child").trigger("click");
  expect(wrapper.get(".headings").text()).toContain("Score (B–O)");
  checkMarked("orange", "You");

  // Details pane highlights the viewer's side.
  await wrapper.findAll(".replay")[0]!.trigger("click");
  expect(wrapper.findAll("aside .stadium .mine").map(el => el.get("span").text())).toEqual(["Orange · You"]);

  // Replay saver perspective marks Saver on Blue.
  await selector.setValue("saver");
  checkMarked("blue", "Saver");
  expect(wrapper.findAll("aside .stadium .mine").map(el => el.get("span").text())).toEqual(["Blue · Saver"]);

  // Compact playback list preserves labels and markers.
  await wrapper.setProps({ playing: true, current: "1 /d/1.replay" });
  checkMarked("blue", "Saver");
});

test("teammate records open exactly the decided games together across layouts and playback", async () => {
  const { wrapper, list } = start();
  const sky = { id: "a:sky", name: "Sky", team: 0 };
  const nova = { id: "a:nova", name: "Nova", team: 0 };
  await list([
    readable(1, { date: "2026-12-20 21-15-00", winner: 0, players: [sky, nova, nova] }),
    readable(2, { date: "2026-12-20 20-50-00", winner: 0, players: [sky, { ...nova, team: 1 }] }),
    readable(3, { date: "2026-12-20 20-30-00", winner: null, players: [sky, nova] }),
    readable(4, { date: "2026-12-20 20-00-00", winner: 0,
      players: [{ ...sky, team: 1 }, { ...nova, team: 1 }] }),
  ]);
  const viewer = wrapper.get('[aria-label="Viewing as"]');
  const open = '.perspective [aria-haspopup="dialog"]';
  expect(wrapper.find(open).exists()).toBe(false);
  await viewer.setValue("saver");
  expect(wrapper.find(open).exists()).toBe(false);
  await viewer.setValue(sky.id);
  await wrapper.get(open).trigger("click");
  expect(wrapper.get(".records").text()).toContain("4 replays before teammate filtering");
  expect(wrapper.findAll(".records button")).toHaveLength(1);
  expect(wrapper.get(".records .win").text()).toBe("1 win");
  expect(wrapper.get(".records .loss").text()).toBe("1 loss");
  await wrapper.get(".records button").trigger("click");
  expect(wrapper.find("dialog[open]").exists()).toBe(false);
  expect(wrapper.get(".chips bdi").text()).toBe("Nova");
  expect(wrapper.findAll(".session")).toHaveLength(1);
  expect(wrapper.get(".session small").text()).toBe("2 of 4 replays");
  expect(wrapper.get(".session .record").text()).toBe("2W · 1L");
  expect(wrapper.find("aside").exists()).toBe(false);
  expect(wrapper.emitted("open")).toBeUndefined();
  const files = () => wrapper.findAll(".replay").map((row) => row.attributes("title"));
  expect(files()).toEqual(["1.replay", "4.replay"]);
  await wrapper.get(".switch button:last-child").trigger("click");
  expect(files()).toEqual(["1.replay", "4.replay"]);
  await wrapper.get(".replay").trigger("keydown", { key: "Enter" });
  expect(wrapper.emitted("open")).toMatchObject([[{ path: "/d/1.replay" }]]);
  await wrapper.setProps({ playing: true, current: "1 /d/1.replay" });
  expect(files()).toEqual(["1.replay", "4.replay"]);
  await wrapper.setProps({ playing: false, current: null });
  expect(files()).toEqual(["1.replay", "4.replay"]);
  await wrapper.get(".chips button").trigger("click");
  expect(files()).toHaveLength(4);
  expect(wrapper.get("aside").text()).toContain("1.replay");
  await wrapper.findAll(".replay")[1]!.trigger("click");
  expect(wrapper.get("aside").text()).toContain("2.replay");
  await wrapper.get(".leaders button").trigger("click");
  await wrapper.get(".chips button").trigger("click");
  expect(wrapper.find("aside").exists()).toBe(false);

  await wrapper.get("input").setValue("nova");
  await wrapper.get('dialog [aria-label="Result"]').setValue("Win");
  expect(wrapper.get(".leaders .win").text()).toBe("1W");
  expect(wrapper.get(".leaders .loss").text()).toBe("0L");
  await wrapper.get(".leaders button").trigger("click");
  expect(files()).toEqual(["1.replay"]);
  await wrapper.get("input").setValue("park");
  expect(files()).toEqual([]);
  expect(wrapper.get(".chips bdi").text()).toBe("Nova");
  await viewer.setValue(nova.id);
  expect(wrapper.find(".chips bdi").exists()).toBe(false);
  expect(wrapper.get(".chips").text()).toContain("Result: Win");
  await wrapper.get(open).trigger("click");
  expect(wrapper.get(".records").text()).toContain("No teammate results");
});

test("records distinguish namesakes and exclude bots, ambiguous slots and unknown players", async () => {
  const { wrapper, list, refresh } = start();
  const sky = { id: "a:sky", name: "Sky", team: 0 };
  const one = { id: "a:1", name: HOSTILE, team: 0 };
  const two = { ...one, id: "a:2" };
  const unknown = { ...one, id: null };
  const bot = { ...one, id: "a:bot", is_bot: true };
  const matches = [
    readable(1, { winner: 0, players: [sky, one, bot, unknown] }),
    readable(2, { winner: 1, players: [sky, two] }),
    readable(3, { winner: 0, players: [sky, one, { ...one, team: 1 }, two, { ...two, team: null }] }),
    readable(4, { winner: 0, players: [sky, one, { ...sky, team: 1 }] }),
  ];
  // Both have one decided game. The win ranks first even when the loss is listed first.
  await list([...matches].reverse());
  await wrapper.get('[aria-label="Viewing as"]').setValue(sky.id);
  expect(wrapper.findAll(".leaders bdi").map((name) => name.text())).toEqual([
    `${HOSTILE} (1)`, `${HOSTILE} (2)`,
  ]);
  expect(wrapper.find("img").exists()).toBe(false);
  await wrapper.findAll(".leaders button")[1]!.trigger("click");
  expect(wrapper.findAll(".replay")).toHaveLength(1);
  expect(wrapper.get(".replay").attributes("title")).toBe("2.replay");
  await refresh.trigger("click");
  await list([matches[1]!]);
  expect(wrapper.get(".chips bdi").text()).toBe(HOSTILE);
  expect(wrapper.get(".replay").attributes("title")).toBe("2.replay");
  await wrapper.get(".chips button:last-child").trigger("click");
  expect(wrapper.find(".chips").exists()).toBe(false);
});

test("records use the same fallback as the viewer menu for an absent player without a label", async () => {
  localStorage.setItem("viewer", "a:missing");
  const { wrapper, list } = start();
  await list([readable(1)]);
  await wrapper.get('.perspective [aria-haspopup="dialog"]').trigger("click");
  expect(wrapper.get(".records strong").text()).toBe("Saved player");
});

test("remembers the chosen viewer across restarts and keeps it visible if absent in another folder", async () => {
  const first = start();
  await first.list([
    readable(1, {
      winner: 0,
      players: [{ id: "a:sky", name: "Sky", team: 0, is_bot: false }],
    }),
  ]);
  await first.wrapper.get('[aria-label="Viewing as"]').setValue("a:sky");
  expect(first.wrapper.get(".replay .result").text()).toBe("Win");
  first.wrapper.unmount();

  // Relaunch into a different folder where Sky has no replays yet.
  const second = start();
  await second.list([
    readable(2, {
      winner: 0,
      players: [{ id: "a:nova", name: "Nova", team: 0, is_bot: false }],
    }),
  ]);
  const selector = second.wrapper.get<HTMLSelectElement>('[aria-label="Viewing as"]');
  expect(selector.element.value).toBe("a:sky");
  expect(selector.text()).toContain("Sky (not in folder)");
  expect(second.wrapper.get(".replay .result").text()).toBe("Unknown");
});

test("same-name players without account IDs across matches stay unknown and are not merged", async () => {
  const { wrapper, list } = start();
  await list([
    readable(1, {
      date: "2026-12-26 21-48-00",
      winner: 0,
      players: [{ id: null, name: "Alex", team: 0, is_bot: false }],
    }),
    readable(2, {
      date: "2026-12-26 21-35-00",
      winner: 1,
      players: [{ id: null, name: "Alex", team: 1, is_bot: false }],
    }),
    readable(3, {
      date: "2026-12-26 21-20-00",
      winner: 0,
      players: [{ id: "a:alex", name: "Alex", team: 0, is_bot: false }],
    }),
  ]);
  const selector = wrapper.get<HTMLSelectElement>('[aria-label="Viewing as"]');
  expect(selector.findAll("option").map((option) => option.text())).toEqual([
    "No player", "Replay saver", "Alex",
  ]);
  await selector.setValue("a:alex");
  expect(wrapper.findAll(".replay .result").map((badge) => badge.text())).toEqual([
    "Unknown", "Unknown", "Win",
  ]);
  expect(wrapper.get(".session .record").text()).toBe("1W · 0L");
});

test("session record reflects the whole session even when search or Result filters narrow visible cards", async () => {
  const { wrapper, list } = start();
  const sky0 = { id: "a:sky", name: "Sky", team: 0, is_bot: false };
  const sky1 = { id: "a:sky", name: "Sky", team: 1, is_bot: false };
  await list([
    readable(1, { date: "2026-12-26 21-48-00", map: "Stadium_P", winner: 0, players: [sky0] }),
    readable(2, { date: "2026-12-26 21-35-00", map: "Park_P", winner: 0, players: [sky1] }),
    readable(3, { date: "2026-12-26 21-20-00", map: "street_p", winner: 1, players: [sky1] }),
  ]);
  await wrapper.get('[aria-label="Viewing as"]').setValue("a:sky");
  expect(wrapper.get(".session .record").text()).toBe("2W · 1L");

  await wrapper.get(".filter").trigger("click");
  await wrapper.get('dialog [aria-label="Result"]').setValue("Win");
  await wrapper.get("dialog:last-child .primary").trigger("click");
  expect(wrapper.findAll(".replay")).toHaveLength(2);
  expect(wrapper.get(".session .record").text()).toBe("2W · 1L");

  await wrapper.get("input").setValue("dfh");
  expect(wrapper.findAll(".replay")).toHaveLength(1);
  expect(wrapper.get(".session .record").text()).toBe("2W · 1L");
  expect(wrapper.get(".session small").text()).toBe("1 of 3 replays");
});

test("unknown-team viewer is not tagged You in details and outcome searches match from word start", async () => {
  const { wrapper, list } = start();
  const skyUnknown = { id: "a:sky", name: "Sky", team: null, is_bot: false };
  const skyBlue = { id: "a:sky", name: "Sky", team: 0, is_bot: false };
  await list([
    readable(1, { date: "2026-12-26 21-48-00", winner: 0, players: [skyUnknown] }),
    readable(2, { date: "2026-12-26 21-35-00", winner: 0, players: [skyBlue] }),
  ]);

  // Substrings inside "unknown" must not match every row when no viewer is selected.
  for (const query of ["no", "now", "own", "know"]) {
    await wrapper.get("input").setValue(query);
    expect(wrapper.findAll(".replay"), query).toHaveLength(0);
  }
  await wrapper.get("input").setValue("");

  // Win/Loss filter with No player explains choosing a viewer.
  await wrapper.get(".filter").trigger("click");
  await wrapper.get('dialog [aria-label="Result"]').setValue("Win");
  expect(wrapper.get("dialog:last-child").text()).toContain("Viewing as");
  await wrapper.get("dialog:last-child .primary").trigger("click");
  expect(wrapper.get(".message").text()).toContain("Choose a player under Viewing as");
  await wrapper.get(".chips button:last-child").trigger("click");

  await wrapper.get('[aria-label="Viewing as"]').setValue("a:sky");
  await wrapper.findAll(".replay")[0]!.trigger("click");
  expect(wrapper.get("aside").text()).toContain("Unknown team");
  expect(wrapper.get("aside").text()).not.toContain("· You");

  await wrapper.get("input").setValue("unknown");
  expect(wrapper.findAll(".replay")).toHaveLength(1);
  expect(wrapper.get(".replay .result").text()).toBe("Unknown");
});

test("changing and clearing the viewer in Table updates memoized rows and keeps selection", async () => {
  const { wrapper, list } = start();
  const sky0 = { id: "a:sky", name: "Sky", team: 0, is_bot: false };
  const nova1 = { id: "a:nova", name: "Nova", team: 1, is_bot: false };
  await list([
    readable(1, {
      date: "2026-12-26 21-48-00",
      blue_score: 3,
      orange_score: 2,
      winner: 0,
      players: [sky0, nova1],
    }),
    readable(2, {
      date: "2026-12-26 19-00-00",
      blue_score: 1,
      orange_score: 4,
      winner: 1,
      players: [sky0, nova1],
    }),
  ]);
  await wrapper.get(".switch button:last-child").trigger("click");
  await wrapper.findAll(".table .replay")[0]!.trigger("click");
  expect(wrapper.findAll(".table .replay .result").map((el) => el.text())).toEqual([
    "Unknown", "Unknown",
  ]);

  const selector = wrapper.get('[aria-label="Viewing as"]');
  await selector.setValue("a:sky");
  expect(wrapper.findAll(".table .replay .result").map((el) => el.text())).toEqual(["Win", "Loss"]);
  expect(wrapper.get("aside .stadium").text()).toContain("Blue · You");

  await selector.setValue("a:nova");
  expect(wrapper.findAll(".table .replay .result").map((el) => el.text())).toEqual(["Loss", "Win"]);
  expect(wrapper.get("aside .stadium").text()).toContain("Orange · You");

  await selector.setValue("");
  expect(wrapper.findAll(".table .replay .result").map((el) => el.text())).toEqual([
    "Unknown", "Unknown",
  ]);
  expect(wrapper.get("aside .stadium").text()).not.toContain("You");
});

test("shows Blue, Orange and unassigned players in groups, keeping unnamed slots", async () => {
  const { wrapper, list } = start();
  const players = [
    { name: "Nova", team: 1 },
    { name: "Guest", team: null },
    { name: "Alex", team: 0 },
    { name: null, team: 1 },
    { name: "Mika", team: 0 },
    { name: " ", team: 4 },
  ];
  await list([readable(1, { players })]);
  expect(wrapper.findAll(".roster .hidden").map((label) => label.text())).toEqual([
    "Blue", "Orange", "Unknown team",
  ]);
  expect(wrapper.get(".roster .blue").text()).toBe("Alex, Mika");
  expect(wrapper.get(".roster .orange").text()).toBe("Nova, ?");
  expect(wrapper.get(".roster").attributes("title")).toContain("Unknown team: Guest, ?");
  await wrapper.get("input").setValue("?");
  expect(wrapper.find(".replay").exists()).toBe(false);
});

test("bounds the rendered and searchable roster for a damaged replay", async () => {
  const { wrapper, list } = start();
  const players = Array.from({ length: 50_000 }, (_, i) => ({ name: `Pilot${i}`, team: i % 2 }));
  await list([readable(1, { players })]);
  expect(wrapper.findAll(".roster .blue bdi, .roster .orange bdi")).toHaveLength(32);
  expect(wrapper.get(".roster").text()).toContain("…");
  await wrapper.get("input").setValue("Pilot49999");
  expect(wrapper.find(".replay").exists()).toBe(false);
});

test("a named replay without mode or size has no leading separator or empty summary", async () => {
  const { wrapper, list } = start();
  await list([readable(1, { match_type: null, name: "Overtime" })]);
  expect(wrapper.get(".map small").text()).toBe("Overtime");
  await wrapper.get(".replay").trigger("click");
  expect(wrapper.findAll("aside p").every((p) => p.text())).toBe(true);
});

test("a session filtered to one replay still shows its estimated length", async () => {
  const { wrapper, list } = start();
  await list([readable(1, { length_seconds: 369 }), readable(2)]);
  await wrapper.get("input").setValue("sovereign");
  const duration = wrapper.get(".single .duration");
  expect(duration.text()).toBe("~6:09");
  expect(duration.isVisible()).toBe(true);
});

test("an unreadable card does not intercept a second click on the details pane", async () => {
  const { wrapper, list } = start();
  await list([unreadable(1, "broken.replay")]);
  await wrapper.get(".replay").trigger("click", { detail: 1 });
  await wrapper.get("aside .close").trigger("click", { detail: 1 });
  expect(wrapper.find("aside").exists()).toBe(false);
  expect(wrapper.emitted("open")).toBeUndefined();
});

test("unreadable files show their names and errors but can't start playback", async () => {
  const { wrapper, list } = start();
  const file = `${HOSTILE.repeat(10)}.replay`;
  await list([unreadable(1, "broken.replay"), readable(2), unreadable(3, file)]);
  const row = wrapper.findAll("li button")[1]!;
  expect(row.text()).toContain("broken.replay");
  expect(row.text()).toContain("Can't be read");
  await row.trigger("click");
  expect(wrapper.get("aside").text()).toContain("damaged");
  expect(wrapper.get("aside .primary").attributes()).toHaveProperty("disabled");
  await row.trigger("click", { detail: 2 });
  await wrapper.get(".switch button:last-child").trigger("click");
  const other = wrapper.findAll(".replay")[2]!;
  expect(other.attributes("title")).toBe(file);
  await other.trigger("keydown", { key: "Enter" });
  expect(wrapper.get("aside").text()).toContain(file);
  expect(wrapper.find("img").exists()).toBe(false);
  expect(wrapper.emitted("open")).toBeUndefined();
  await wrapper.get(".replay").trigger("keydown", { key: "Enter" });
  expect(wrapper.emitted("open")).toHaveLength(1);
});

test("marks only the current replay, and opens none while another one is opened", async () => {
  const { wrapper, list } = start({ busy: true, current: "2 /d/1.replay" });
  await list([readable(1), readable(2, { path: "/d/1.replay" })]);
  const rows = wrapper.findAll("li button");
  expect(rows.map((row) => row.attributes("aria-current"))).toEqual(["false", "true"]);
  await rows[0]!.trigger("click");
  expect(wrapper.emitted("open")).toBeUndefined();
});

test("searches, and says when nothing is found", async () => {
  const { wrapper, list, status, titles } = start();
  await list([readable(1), readable(2)]);
  const input = wrapper.get("input");
  await input.setValue("beck");
  expect(titles()).toEqual(["Beckwith Park"]);
  expect(status()).toBe("1 of 2 replays in Demos");
  await input.setValue("beck private");
  expect(titles()).toEqual([]);
  expect(wrapper.get(".message").text()).toContain("Nothing found");
});

test("a search starts at the top of the list, and a refresh stays where it is", async () => {
  const { wrapper, list, refresh } = start();
  const replays = Array.from({ length: 50 }, (_, index) => readable(index + 1));
  await list(replays);
  const scrolled = wrapper.get("ul").element;
  scrolled.scrollTop = 500;
  await refresh.trigger("click");
  await list(replays);
  expect(scrolled.scrollTop).toBe(500);
  await wrapper.get("input").setValue("beckwith");
  expect(scrolled.scrollTop).toBe(0);
});

test("refreshing removes an old error of choosing a folder", async () => {
  const { wrapper, calls, choose, refresh, list } = start();
  await list([readable(1)]);
  await choose.trigger("click");
  await calls.at(-1)!.fail("The folder could not be remembered");
  expect(wrapper.find(".error").exists()).toBe(true);
  await refresh.trigger("click");
  await list([readable(1)]);
  expect(wrapper.find(".error").exists()).toBe(false);
});

test("500 replays are all there, and can be searched", async () => {
  const { wrapper, list, status, titles } = start();
  await list(Array.from({ length: 500 }, (_, index) => readable(index + 1)));
  expect(titles()).toHaveLength(500);
  await wrapper.get("input").setValue("beckwith");
  expect(titles()).toHaveLength(250);
  expect(status()).toBe("250 of 500 replays in Demos");
});

test("an empty folder and a missing one look different", async () => {
  const { wrapper, list, calls, refresh } = start();
  await list([], "C:\\Games\\Demos");
  expect(wrapper.get(".message").text()).toContain("No replays here");
  expect(wrapper.find("[role=alert]").exists()).toBe(false);

  await refresh.trigger("click");
  await calls.at(-1)!.fail({ kind: "folder", message: "gone" });
  expect(wrapper.get("[role=alert]").text()).toContain("gone");
  expect(wrapper.get(".message button").text()).toBe("Open Settings");
  await wrapper.get(".message button").trigger("click");
  expect(wrapper.get<HTMLDialogElement>("dialog").element.open).toBe(true);
  expect(calls.map((call) => call.command)).toEqual(["list_replays", "list_replays", "replay_folder"]);
  await calls.at(-1)!.answer("C:\\Games\\Demos");
  expect(wrapper.get(".location").text()).toContain("Custom folder");
  expect(wrapper.get(".location bdi").text()).toBe("C:\\Games\\Demos");
  expect(wrapper.get("dialog").text()).toContain("Use automatic location");
  await wrapper.get(".buttons button").trigger("click");
  expect(wrapper.get<HTMLDialogElement>("dialog").element.open).toBe(false);

  await refresh.trigger("click");
  await calls.at(-1)!.fail({ kind: "other", message: "broken" });
  expect(wrapper.get("[role=alert]").text()).toContain("broken");
  expect(wrapper.get(".message button").text()).toBe("Retry");

  await refresh.trigger("click");
  await list([readable(1)]);
  expect(wrapper.find("[role=alert]").exists()).toBe(false);
});

test("refreshing keeps the list until the new one is there", async () => {
  const { calls, list, refresh, status, titles } = start();
  await refresh.trigger("click");
  expect(calls).toHaveLength(1);
  await list([readable(1)]);

  await refresh.trigger("click");
  expect(calls).toHaveLength(2);
  expect(refresh.attributes("aria-disabled")).toBe("true");
  expect(status()).toBe("Loading replays...");
  expect(titles()).toHaveLength(1);
  await list([readable(1), readable(2)]);
  expect(refresh.attributes("aria-disabled")).toBe("false");
  expect(titles()).toHaveLength(2);
});

test("a new folder replaces a list that is still loading", async () => {
  const { wrapper, calls, choose, refresh, list, status, titles } = start();
  await choose.trigger("click");
  await choose.trigger("click");
  expect(calls.map((call) => call.command)).toEqual(["list_replays", "choose_replay_folder"]);
  await calls[1]!.answer(true);
  expect(calls).toHaveLength(3);

  // The first list ends now, but the second one is still loading.
  await calls[0]!.fail({ kind: "outdated", message: "A newer list was started" });
  expect(status()).toBe("Loading replays...");
  expect(refresh.attributes("aria-disabled")).toBe("true");
  expect(wrapper.find("[role=alert]").exists()).toBe(false);
  await list([readable(1)], "/new");
  expect(status()).toBe("1 replay in new");
  expect(titles()).toHaveLength(1);
});

test("canceling the native picker keeps the search, filters and selection", async () => {
  const { wrapper, calls, choose, list, titles } = start();
  await list([readable(1)]);
  await wrapper.get("input").setValue("sovereign");
  await wrapper.get(".filter").trigger("click");
  await wrapper.get("dialog select").setValue("Online");
  await wrapper.get("dialog:last-child .primary").trigger("click");
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".settings").trigger("click");
  await calls.at(-1)!.answer(null);
  expect(wrapper.get(".location").text()).toContain("Automatic location");
  expect(wrapper.get(".location bdi").text()).toBe("/home/Demos");
  expect(wrapper.get("dialog").text()).not.toContain("Use automatic location");
  await choose.trigger("click");
  await calls.at(-1)!.answer(false);
  await wrapper.get(".buttons button").trigger("click");
  expect(calls).toHaveLength(3);
  expect(titles()).toHaveLength(1);
  expect(wrapper.get("input").element.value).toBe("sovereign");
  expect(wrapper.get(".chips").text()).toContain("Online");
  expect(wrapper.get("aside").text()).toContain("1.replay");
});

test("automatic location can be canceled, retried and applied during a stale refresh", async () => {
  const { wrapper, calls, list, refresh, choose, titles } = start();
  await list([readable(1)], "/archive");
  await wrapper.get('[aria-label="Viewing as"]').setValue("saver");
  await wrapper.get(".replay").trigger("click");
  await refresh.trigger("click");
  const stale = calls.at(-1)!;
  await wrapper.get(".settings").trigger("click");
  await calls.at(-1)!.answer("/archive");
  const reset = wrapper.get(".automatic");
  await reset.trigger("click");
  expect(calls.at(-1)!.command).toBe("reset_replay_folder");
  await calls.at(-1)!.answer(false);
  expect(wrapper.get("aside").text()).toContain("1.replay");
  expect(wrapper.get(".location bdi").text()).toBe("/archive");

  await reset.trigger("click");
  await calls.at(-1)!.fail("Could not save settings");
  expect(wrapper.get("dialog [role=alert]").text()).toBe("Could not save settings");
  expect(wrapper.find("dialog[open]").exists()).toBe(true);
  await reset.trigger("click");
  await choose.trigger("click");
  expect(calls.at(-1)!.command).toBe("reset_replay_folder");
  await calls.at(-1)!.answer(true);
  expect(calls.at(-1)!.command).toBe("list_replays");
  await list([readable(2)], "/automatic");
  await stale.answer({ directory: "/archive", replays: [readable(1)] });
  expect(titles()).toEqual(["Beckwith Park"]);
  expect(wrapper.get<HTMLSelectElement>('[aria-label="Viewing as"]').element.value).toBe("saver");
  expect(wrapper.find("aside").exists()).toBe(false);
  expect(wrapper.find("dialog[open]").exists()).toBe(false);
  expect(wrapper.emitted("open")).toBeUndefined();
  await wrapper.get(".settings").trigger("click");
  await calls.at(-1)!.answer(null);
  expect(wrapper.get(".location bdi").text()).toBe("/automatic");
});

test("an invalid saved path can be reset without first choosing another folder", async () => {
  const { wrapper, calls, list } = start();
  const message = "The remembered folder could not be read: it has no full path";
  await calls[0]!.fail({ kind: "folder", message });
  await wrapper.get(".message button").trigger("click");
  await calls.at(-1)!.fail(message);
  expect(wrapper.get("dialog [role=alert]").text()).toBe(message);
  await wrapper.get(".automatic").trigger("click");
  expect(calls.at(-1)!.command).toBe("reset_replay_folder");
  await calls.at(-1)!.answer(true);
  await list([readable(1)]);
  expect(wrapper.find(".replay").exists()).toBe(true);
});

test("a folder change does not steal focus when Settings has already closed", async () => {
  const { wrapper, calls, list, choose } = start();
  await list([readable(1)]);
  await wrapper.get(".settings").trigger("click");
  await calls.at(-1)!.answer(null);
  await choose.trigger("click");
  wrapper.vm.closeDialogs();
  const input = wrapper.get("input").element;
  input.focus();
  await calls.at(-1)!.answer(true);
  await list([readable(2)]);
  expect(document.activeElement).toBe(input);
});

test("a stalled scan does not prevent resetting a custom folder to ambiguous discovery", async () => {
  const { wrapper, calls } = start();
  await wrapper.get(".settings").trigger("click");
  await calls.at(-1)!.answer("/offline");
  await wrapper.get(".automatic").trigger("click");
  await calls.at(-1)!.answer(true);
  await calls.at(-1)!.fail({
    kind: "folder",
    message: 'rocket: multiple replay libraries detected: ["/a" "/b"]; choose one with --dir or ROCKET_REPLAY_DIR',
  });
  expect(wrapper.get(".message").text()).toContain("Which folder has your replays?");
  await wrapper.get(".message button").trigger("click");
  await calls.at(-1)!.answer(null);
  expect(wrapper.get(".location").text()).toContain("Automatic location");
  expect(wrapper.get("dialog").text()).not.toContain("/offline");
  expect(wrapper.find("dialog .choose").exists()).toBe(true);
  expect(calls.map((call) => call.command)).not.toContain("choose_replay_folder");
});

test("choosing a folder clears the previous search and selection even when both lists contain the match", async () => {
  const { wrapper, calls, list, choose } = start();
  await list([readable(1)]);
  await wrapper.get("input").setValue("sovereign");
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".settings").trigger("click");
  await calls.at(-1)!.answer(null);
  await choose.trigger("click");
  await calls.at(-1)!.answer(true);
  await list([readable(1), readable(2)], "/new");
  expect(wrapper.get("input").element.value).toBe("");
  expect(wrapper.findAll(".replay")).toHaveLength(2);
  expect(wrapper.find("aside").exists()).toBe(false);
  expect(wrapper.emitted("open")).toBeUndefined();
});

test("choosing a folder from an error returns focus to Settings", async () => {
  const { wrapper, calls, choose } = start();
  await calls[0]!.fail({ kind: "folder", message: "gone" });
  const button = wrapper.get<HTMLElement>(".message button");
  button.element.focus();
  await button.trigger("click");
  await choose.trigger("click");
  await calls.at(-1)!.answer(true);
  expect(wrapper.find(".message").exists()).toBe(false);
  expect(document.activeElement).toBe(wrapper.get(".settings").element);
});

// The app can finish the old list just before the new call, and it arrives late.
test.each(["before", "after"])("an old list that arrives %s the new one is ignored", async (when) => {
  const { wrapper, calls, choose, status, titles } = start();
  await choose.trigger("click");
  await calls[1]!.answer(true);
  const old = () => calls[0]!.answer({ directory: "/old", replays: [readable(1), readable(2)] });
  const list = () => calls[2]!.answer({ directory: "/new", replays: [readable(3)] });

  if (when === "before") {
    await old();
    expect(status()).toBe("Loading replays...");
    expect(titles()).toEqual([]);
  }
  await list();
  if (when === "after") await old();
  expect(status()).toBe("1 replay in new");
  await wrapper.get("li button").trigger("keydown", { key: "Enter" });
  expect(wrapper.emitted("open")).toMatchObject([[{ path: "/d/3.replay" }]]);
});

test("an old error doesn't replace the new list", async () => {
  const { wrapper, calls, choose, status } = start();
  await choose.trigger("click");
  await calls[1]!.answer(true);
  await calls[2]!.answer({ directory: "/new", replays: [readable(1)] });
  await calls[0]!.fail({ kind: "folder", message: "gone" });
  expect(status()).toBe("1 replay in new");
  expect(wrapper.find("[role=alert]").exists()).toBe(false);
});

test("asks again when the app dropped the last call", async () => {
  const { calls, list, status } = start();
  await calls[0]!.fail({ kind: "outdated", message: "A newer list was started" });
  expect(calls).toHaveLength(2);
  await list([readable(1)]);
  expect(status()).toBe("1 replay in Demos");
});

test("the hidden texts scroll with the list, not with the window", async () => {
  const { wrapper, list } = start();
  await list([readable(1)]);
  expect(getComputedStyle(wrapper.get(".hidden").element).position).toBe("absolute");
  // Otherwise, they are placed on the page, and a long list makes it higher than the window.
  expect(getComputedStyle(wrapper.get("li").element).position).toBe("relative");
});

test("the focus stays on the same replay when a refresh finds a new one", async () => {
  const { wrapper, list, refresh, titles } = start();
  const old = readable(1, { path: "/d/old.replay" });
  const same = { path: "/d/same.replay", map: "cs_p" };
  await list([old, readable(2, same), readable(3, same)]);
  wrapper.get<HTMLElement>("li button").element.focus();

  await refresh.trigger("click");
  const moved = { ...old, position: 2 };
  await list([readable(1, { path: "/d/new.replay" }), moved, readable(3, same), readable(4, same)]);
  expect(titles()).toHaveLength(4);
  const rows = wrapper.findAll("li button");
  expect(document.activeElement).toBe(rows[1]!.element);
  await rows[1]!.trigger("keydown", { key: "Enter" });
  expect(wrapper.emitted("open")).toMatchObject([[{ path: "/d/old.replay" }]]);
});

test("vertical arrows stay in the same column and stop at the first and last grid rows", async () => {
  const { wrapper, list } = start();
  await list(Array.from({ length: 6 }, (_, i) => readable(i + 1)));
  const cards = wrapper.findAll<HTMLElement>(".replay");
  // The test DOM has no layout. Model two rows of three cards.
  cards.forEach(({ element }, i) => {
    const top = Math.floor(i / 3) * 150 + (i % 3) * 0.5;
    element.getBoundingClientRect = () => new DOMRect((i % 3) * 240, top, 230, 140);
  });
  const top = cards[1]!;
  const bottom = cards[4]!;
  top.element.focus();
  await top.trigger("keydown", { key: "ArrowUp" });
  expect(document.activeElement).toBe(top.element);
  await top.trigger("keydown", { key: "ArrowDown" });
  expect(document.activeElement).toBe(bottom.element);
  await bottom.trigger("keydown", { key: "ArrowDown" });
  expect(document.activeElement).toBe(bottom.element);
  await bottom.trigger("keydown", { key: "ArrowUp" });
  expect(document.activeElement).toBe(top.element);
  expect(wrapper.find("aside").exists()).toBe(false);
});

test("Tab reaches one row, and the arrow keys the others", async () => {
  const { wrapper, list } = start({ current: "1 /d/2.replay" });
  await list([readable(1), readable(2), readable(3)]);
  const rows = () => wrapper.findAll<HTMLElement>("li button");
  const stops = () => rows().map((row) => row.attributes("tabindex"));
  const focused = () => rows().findIndex((row) => row.element === document.activeElement);
  async function press(key: string, modifiers = {}) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
    document.activeElement!.dispatchEvent(event);
    await flushPromises();
    return [focused(), event.defaultPrevented];
  }
  // The replay beside the list.
  expect(stops()).toEqual(["-1", "0", "-1"]);
  rows()[1]!.element.focus();
  expect(await press("ArrowDown")).toEqual([2, true]);
  expect(stops()).toEqual(["-1", "-1", "0"]);
  expect(await press("ArrowDown")).toEqual([2, true]);
  expect(await press("Home")).toEqual([0, true]);
  expect(await press("ArrowUp")).toEqual([0, true]);
  expect(await press("End")).toEqual([2, true]);
  expect(await press("ArrowUp")).toEqual([1, true]);
  expect(await press("Enter")).toEqual([1, true]);
  expect(wrapper.emitted("open")).toMatchObject([[{ path: "/d/2.replay" }]]);
  for (const key of [" ", "Tab", "PageDown", "a"]) {
    expect(await press(key)).toEqual([1, false]);
  }
  expect(await press("ArrowDown", { metaKey: true })).toEqual([1, false]);

  // There is always one row for Tab, also when the last one is not found.
  await wrapper.get("input").setValue("sovereign");
  expect(stops()).toEqual(["0", "-1"]);
});

test("reused sessions update selection and keyboard focus independently across groups", async () => {
  const { wrapper, list, refresh } = start();
  const matches = (name: string | null) => ["13-00", "12-00", "11-00"].map((time, i) =>
    readable(i + 1, { date: `2026-12-20:${time}`, name }),
  );
  await list(matches(null));
  const rows = wrapper.findAll<HTMLButtonElement>(".replay");
  const current = () => wrapper.findAll('.replay[aria-current="true"]').map((row) => row.attributes("title"));
  const stops = () => wrapper.findAll('.replay[tabindex="0"]').map((row) => row.attributes("title"));

  await rows[0]!.trigger("click");
  rows[1]!.element.focus();
  await rows[2]!.trigger("click");
  expect(current()).toEqual(["3.replay"]);
  expect(stops()).toEqual(["2.replay"]);

  await refresh.trigger("click");
  await list(matches("Updated"));
  expect(current()).toEqual(["Updated\n3.replay"]);
  expect(stops()).toEqual(["Updated\n2.replay"]);
});

test("filtering out the middle games keeps one session and a shared selection in Table", async () => {
  const { wrapper, list } = start();
  await list(["11-00", "11-15", "11-30", "11-45", "12-10", "13-10"].map((time, i) =>
    readable(i + 1, {
      date: `2026-12-20:${time}`,
      players: [0, 4].includes(i) ? [{ name: "Nova", team: 0 }] : [],
    }),
  ));
  expect(wrapper.findAll(".session")).toHaveLength(2);
  await wrapper.get("input").setValue("Nova");
  expect(wrapper.findAll(".session")).toHaveLength(1);
  expect(wrapper.findAll(".replay")).toHaveLength(2);
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".switch button:last-child").trigger("click");
  expect(wrapper.findAll(".table .replay")).toHaveLength(2);
  expect(wrapper.get("aside").text()).toContain("5.replay");
  await wrapper.get(".toolbar select").setValue("played:asc");
  expect(wrapper.findAll(".replay")[1]!.attributes("aria-current")).toBe("true");
  expect(wrapper.emitted("open")).toBeUndefined();
});

const saved = (fields: Partial<SavedEdits> = {}): SavedEdits =>
  ({ favorite: false, note: "", name: "", tags: [], revision: 1, ...fields });

const known = (position: number, fields: object = {}) =>
  readable(position, { recording: `r:${position}`, ...fields });

test("details group recorded stats by team, keep zeros and never infer goal times or overtime", async () => {
  const { wrapper, list } = start();
  await list([known(1, {
    name: "Comeback", length_seconds: 401, winner: 0, players: [
      { id: "a:sky", name: "Sky", team: 1, score: 97, goals: 0, assists: null, saves: 3, shots: 2 },
      { name: HOSTILE, team: 0, goals: 2 },
      { name: "Guest", team: null, goals: null },
    ],
  }), known(2, { blue_score: null, orange_score: null })]);
  await wrapper.get('[aria-label="Viewing as"]').setValue("a:sky");
  await wrapper.get(".replay").trigger("click");
  expect(wrapper.get("aside h2").text()).toBe("Comeback");
  expect(wrapper.get(".subtitle").text()).toContain("Sovereign Heights");
  expect(wrapper.get(".verdict").text()).toBe("Loss");
  expect(wrapper.get('[aria-label="Orange Players"] tbody th').text()).toBe("Sky · You");
  expect(wrapper.findAll('[aria-label="Orange Players"] td').map(cell => cell.text())).toEqual(["97", "0", "—", "3", "2"]);
  expect(wrapper.get('[aria-label="Blue Players"]').text()).toContain(HOSTILE);
  expect(wrapper.find("aside img").exists()).toBe(false);
  await wrapper.get(".tabs button:nth-child(2)").trigger("click");
  expect(wrapper.get("aside").text()).toContain("Goal times are not available");
  expect(wrapper.findAll(".stats td").map(cell => cell.text())).toEqual(["2", "0", "—"]);
  await wrapper.findAll(".replay")[1]!.trigger("click");
  expect(wrapper.get(".tabs [aria-pressed=true]").text()).toBe("Players");
  expect(wrapper.get("aside").text()).toContain("No player information");
  expect(wrapper.get(".stadium").text()).toContain("Unknown");
  expect(wrapper.get(".stadium").text().match(/\?/g)).toHaveLength(2);
});

test("long player names leave room for the viewer marker and a long mode can shrink without a clock", async () => {
  const { wrapper, list } = start();
  await list([known(1, {
    match_type: "Custom Tournament Match With A Long Mode Name", team_size: 2, length_seconds: null,
    players: [
      { id: "a:first", name: "MidnightStriker27", team: 0 },
      { id: "a:second", name: "MidnightStriker28", team: 0 },
    ],
  })]);
  await wrapper.get('[aria-label="Viewing as"]').setValue("a:first");
  await wrapper.get(".replay").trigger("click");
  const [mine, other] = wrapper.findAll(".stats tbody th");
  expect(mine!.attributes("title")).toBe("MidnightStriker27");
  expect(getComputedStyle(mine!.get("bdi").element).textOverflow).toBe("ellipsis");
  const marker = mine!.get("bdi + span");
  expect(marker.text()).toBe("· You");
  expect(getComputedStyle(marker.element).flexShrink).toBe("0");
  expect(other!.text()).toBe("MidnightStriker28");
  expect(wrapper.find(".meta svg").exists()).toBe(false);
  expect(getComputedStyle(wrapper.get(".meta > span").element).flexShrink).not.toBe("0");
});

test("shows saved tags, reads notes as text and returns from editing with the last tag saved", async () => {
  const state = saved({ tags: ["Review"], note: HOSTILE });
  const { wrapper, list } = start({}, {
    list: () => ({ "r:1": state }),
    edit: () => ({ ...state, tags: ["Review", "Final"] }),
  });
  await list([known(1)]);
  await flushPromises();
  await wrapper.get(".replay").trigger("click");
  expect(wrapper.get(".organize bdi").text()).toBe("Review");
  expect(wrapper.find(".edits").exists()).toBe(false);
  await wrapper.get(".tabs button:last-child").trigger("click");
  expect(wrapper.get(".note").text()).toBe(HOSTILE);
  expect(wrapper.find("aside img").exists()).toBe(false);
  await wrapper.get(".organize button").trigger("click");
  const tag = wrapper.get(".edits input[list]");
  expect(document.activeElement).toBe(tag.element);
  await tag.setValue("Final");
  await wrapper.get(".edits + button").trigger("click");
  await flushPromises();
  expect(wrapper.get(".organize").text()).toContain("Final");
  expect(wrapper.get(".note").text()).toBe(HOSTILE);
});

test.each(["Sessions", "Table"])("renaming a file in %s keeps the filters and selects its new path", async (layout) => {
  const { wrapper, list, calls } = start({}, {
    list: () => ({ "r:1": saved({ name: "My title", favorite: true }) }),
  });
  await list([known(1), known(2)]);
  await flushPromises();
  await wrapper.findAll(".switch button").find((button) => button.text() === layout)!.trigger("click");
  await wrapper.get(".toolbar .star").trigger("click");
  await wrapper.get(".search input").setValue("sovereign");
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".file-actions button").trigger("click");
  const name = wrapper.get<HTMLInputElement>(".file-dialog input");
  expect(name.element.value).toBe("1.replay");
  await name.setValue(layout === "Sessions" ? "Final" : "Final.replay");
  expect(wrapper.get(".file-dialog").text()).toContain("Save as Final.replay");
  await wrapper.get(".file-dialog form").trigger("submit");
  await flushPromises();
  expect(calls[1]).toMatchObject({
    command: "move_replay", payload: { generation: 1, path: "/d/1.replay", name: "Final.replay" },
  });
  await calls[1]!.answer("/d/Final.replay");
  expect(calls[2]!.command).toBe("list_replays");
  await list([known(2), known(1, { path: "/d/Final.replay", file: "Final.replay" })]);
  await flushPromises();
  expect(wrapper.get("aside h2").text()).toBe("My title");
  expect(wrapper.get("aside").text()).toContain("Final.replay");
  expect(wrapper.get<HTMLInputElement>(".search input").element.value).toBe("sovereign");
  expect(wrapper.get(".toolbar .star").attributes("aria-pressed")).toBe("true");
  await wrapper.get("aside .primary").trigger("click");
  expect(wrapper.emitted("open")![0]![0]).toMatchObject({ path: "/d/Final.replay" });
});

test.each(["Final.replay.replay", "Final.REPLAY"])("opening Rename preserves %s until edited", async (file) => {
  const { wrapper, list, calls } = start();
  await list([known(1, { file, path: `/d/${file}` })]);
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".file-actions button").trigger("click");
  expect(wrapper.get<HTMLInputElement>(".file-dialog input").element.value).toBe(file);
  expect(wrapper.get(".file-dialog").text()).toContain(`Save as ${file}`);
  expect(wrapper.get<HTMLButtonElement>(".file-dialog .primary").element.disabled).toBe(true);
  await wrapper.get(".file-dialog form").trigger("submit");
  await flushPromises();
  expect(calls).toHaveLength(1);
});

test("cancelling native rename confirmation keeps the filename editable", async () => {
  const { wrapper, list, calls } = start();
  await list([known(1)]);
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".file-actions button").trigger("click");
  const name = wrapper.get<HTMLInputElement>(".file-dialog input");
  await name.setValue("Fianl");
  await wrapper.get(".file-dialog form").trigger("submit");
  await flushPromises();
  await calls[1]!.answer(null);
  expect(wrapper.find(".file-dialog[open]").exists()).toBe(true);
  expect(document.activeElement).toBe(name.element);
  expect(name.element.value).toBe("Fianl");
  await name.setValue("Final");
  await wrapper.get(".file-dialog form").trigger("submit");
  await flushPromises();
  expect(calls[2]).toMatchObject({ command: "move_replay", payload: { name: "Final.replay" } });
});

test("cancelling Rename or the folder picker returns focus to the invoking button", async () => {
  const { wrapper, list, calls } = start();
  await list([known(1)]);
  await wrapper.get(".replay").trigger("click");
  const rename = wrapper.get<HTMLButtonElement>(".file-actions button");
  rename.element.focus();
  await rename.trigger("click");
  wrapper.get<HTMLInputElement>(".file-dialog input").element.focus();
  await wrapper.get(".file-dialog button[type=button]").trigger("click");
  expect(document.activeElement).toBe(rename.element);

  const move = wrapper.get<HTMLButtonElement>(".file-actions button:last-child");
  move.element.focus();
  await move.trigger("click");
  await flushPromises();
  move.element.blur();
  await calls[1]!.answer(null);
  expect(document.activeElement).toBe(move.element);
});

test("moving waits for the focused tag and stops on a failed save", async () => {
  let fail = (_error: unknown) => {};
  const { wrapper, list, calls } = start({}, {
    edit: () => new Promise((_, reject) => { fail = reject; }),
  });
  await list([known(1)]);
  await flushPromises();
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".organize button").trigger("click");
  const tag = wrapper.get<HTMLInputElement>(".edits input[list]");
  tag.element.focus();
  await tag.setValue("clutch");
  await wrapper.get(".file-actions button:last-child").trigger("click");
  await flushPromises();
  expect(calls).toHaveLength(1);
  fail({ kind: "other", message: "Database locked" });
  await flushPromises();
  expect(calls).toHaveLength(1);
  expect(wrapper.find(".file-dialog[open]").exists()).toBe(false);
  expect(wrapper.get(".notice").text()).toContain("Database locked");
  expect(wrapper.get(".edits .error").text()).toContain("Try again");
});

test("cancelling while a save is pending never starts the move", async () => {
  let finish = () => {};
  const { wrapper, list, calls } = start({}, {
    edit: () => new Promise((resolve) => { finish = () => resolve(saved({ note: "Final" })); }),
  });
  await list([known(1)]);
  await flushPromises();
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".organize button").trigger("click");
  await wrapper.get(".edits textarea").setValue("Final");
  const move = wrapper.get<HTMLButtonElement>(".file-actions button:last-child");
  await move.trigger("click");
  await wrapper.get(".file-dialog button[type=button]").trigger("click");
  expect(document.activeElement).toBe(move.element);
  await move.trigger("click");
  expect(wrapper.find(".file-dialog[open]").exists()).toBe(false);
  finish();
  await flushPromises();
  expect(calls).toHaveLength(1);
  expect(wrapper.get(".edits small").text()).toBe("Saved");
});

test("a cancelled or failed move leaves the selection; success reports the destination", async () => {
  const { wrapper, list, calls } = start();
  await list([known(1)]);
  await wrapper.get(".replay").trigger("click");
  const move = wrapper.get(".file-actions button:last-child");
  await move.trigger("click");
  await flushPromises();
  expect(calls[1]).toMatchObject({ command: "move_replay", payload: { generation: 1, path: "/d/1.replay", name: null } });
  await calls[1]!.answer(null);
  expect(wrapper.find(".file-dialog[open]").exists()).toBe(false);
  expect(wrapper.get("aside").text()).toContain("1.replay");
  await move.trigger("click");
  await flushPromises();
  await calls[2]!.fail("Already exists");
  expect(wrapper.get(".file-dialog .error").text()).toBe("Already exists");
  await wrapper.get(".file-dialog form").trigger("submit");
  await flushPromises();
  await calls[3]!.answer("/archive/1.replay");
  expect(wrapper.find(".file-dialog[open]").exists()).toBe(false);
  expect(wrapper.find(".file-actions").exists()).toBe(false);
  expect(calls.map(({ command }) => command)).toEqual([
    "list_replays", "move_replay", "move_replay", "move_replay", "list_replays",
  ]);
  await list([]);
  expect(wrapper.find("aside").exists()).toBe(false);
  expect(wrapper.get(".moved").text()).toContain("/archive/1.replay");
});

test("shows and finds what was saved, in both views", async () => {
  const { wrapper, list, titles } = start({}, {
    list: () => ({
      "r:1": saved({ favorite: true, name: HOSTILE, tags: ["Clutch"] }),
      "r:3": saved({ note: "Watch the (backpass)! at 1:30 by O'Neil", tags: ["Scrim", "#game-7"] }),
    }),
  });
  await list([known(1), known(2), known(3)]);
  await flushPromises();
  const search = wrapper.get("input[type=search]");
  for (const layout of ["Sessions", "Table"]) {
    await wrapper.findAll(".switch button").find((button) => button.text() === layout)!.trigger("click");
    expect(titles()).toEqual([HOSTILE, "Beckwith Park", "Sovereign Heights"]);
    expect(wrapper.findAll(".replay")[0]!.text()).toContain("Sovereign Heights");
    expect(wrapper.findAll("li .star").map((star) => star.attributes("aria-pressed")))
      .toEqual(["true", "false", "false"]);
    await wrapper.get(".toolbar .star").trigger("click");
    expect(titles()).toEqual([HOSTILE]);
    await wrapper.get(".chips button").trigger("click");
    for (const [query, count] of [["backpass", 1], ["clutch", 1], ["scrim watch", 1], ["backpass clutch", 0],
      ["(backpass)!", 1], ["game-7", 1], ["7", 1], ["#game", 1], ["o'neil", 1], ["1:30", 1]] as const) {
      await search.setValue(query);
      expect(titles(), query).toHaveLength(count);
    }
    await search.setValue("");
  }
  expect(wrapper.find("img").exists()).toBe(false);
  await wrapper.get("select[aria-label=Tag]").setValue("Scrim");
  expect(titles()).toEqual(["Sovereign Heights"]);
  expect(wrapper.get(".chips").text()).toContain("Tag: Scrim");
});

test("saves each edit at once and shows what the app confirmed", async () => {
  const edits: Saving[] = [];
  let state = saved();
  const { wrapper, list } = start({}, {
    edit: (saving) => {
      edits.push(saving);
      const { change } = saving;
      state = "addTag" in change ? { ...state, tags: ["Clutch"] }
        : "removeTag" in change ? { ...state, tags: [] } : { ...state, ...change };
      return state;
    },
  });
  await list([known(1), known(2)]);
  await flushPromises();
  await wrapper.findAll(".replay")[1]!.trigger("click");
  await wrapper.get('[aria-label="Edit name, tags and note"]').trigger("click");
  const panel = wrapper.get(".edits");
  expect(document.activeElement).toBe(panel.get("input").element);
  expect(panel.get("small").text()).toBe("");
  await panel.get("textarea").setValue("a\nb");
  await panel.get("input").setValue("Final");
  const tag = panel.get("input[list]");
  await tag.setValue(" clutch ");
  await tag.trigger("keydown", { key: "Enter" });
  await flushPromises();
  expect(panel.get("small").text()).toBe("Saved");
  expect(wrapper.get(".tags").text()).toBe("Clutch");
  expect(wrapper.get("aside h2").text()).toBe("Final");
  await tag.setValue("CLUTCH,");
  await wrapper.get(".tags button").trigger("click");
  await wrapper.get("aside .star").trigger("click");
  await flushPromises();
  expect(edits.map(({ change }) => change)).toEqual([
    { note: "a\nb" }, { name: "Final" }, { addTag: "clutch" }, { removeTag: "Clutch" }, { favorite: true },
  ]);
  expect(new Set(edits.map(({ recording }) => recording))).toEqual(new Set(["r:2"]));
  expect(wrapper.findAll("li .star")[1]!.attributes("aria-pressed")).toBe("true");
});

test("keeps the replay open while it is edited out of the search and filters", async () => {
  let state = saved({ favorite: true, note: "first" });
  const { wrapper, list, titles } = start({}, {
    list: () => ({ "r:1": state, "r:2": state }),
    edit: ({ change }) => (state = { ...state, ...change }),
  });
  await list([known(1), known(2)]);
  await flushPromises();
  await wrapper.get(".toolbar .star").trigger("click");
  await wrapper.get("input[type=search]").setValue("first");
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".organize button").trigger("click");
  await wrapper.get("textarea").setValue("other");
  await wrapper.get("aside .star").trigger("click");
  await flushPromises();
  expect(titles()).toHaveLength(2);
  expect(wrapper.get("textarea").element.value).toBe("other");
  // It is not found anymore after the next selection.
  await wrapper.findAll(".replay")[1]!.trigger("click");
  expect(titles()).toHaveLength(1);
});

test("a star that can't be saved goes back, and a note stays", async () => {
  let works = false;
  const { wrapper, list } = start({}, {
    edit: ({ change }) => {
      if (!works) throw { kind: "other", message: "The disk is full" };
      return saved(change as object);
    },
  });
  await list([known(1), known(2)]);
  await flushPromises();
  await wrapper.get("li .star").trigger("click");
  await flushPromises();
  expect(wrapper.get("li .star").attributes("aria-pressed")).toBe("false");
  expect(wrapper.get("li .star").attributes("title")).toContain("Not saved: The disk is full");
  await wrapper.findAll(".replay")[1]!.trigger("click");
  await wrapper.get(".organize button").trigger("click");
  await wrapper.get("textarea").setValue("my text");
  await flushPromises();
  expect(wrapper.get(".notice").text()).toContain("Changes to 2 replays are not saved. The disk is full");
  // Also after another replay was selected.
  await wrapper.get(".replay").trigger("click");
  await wrapper.findAll(".replay")[1]!.trigger("click");
  await wrapper.get(".organize button").trigger("click");
  expect(wrapper.get("textarea").element.value).toBe("my text");
  works = true;
  await wrapper.get(".notice button").trigger("click");
  await flushPromises();
  expect(wrapper.find(".notice").exists()).toBe(false);
  expect(wrapper.get("li .star").attributes("aria-pressed")).toBe("true");
  expect(wrapper.get("textarea").element.value).toBe("my text");
});

test("does not show unknown edits as nothing", async () => {
  let answer = (_result: unknown) => {};
  let fail = (_error: unknown) => {};
  const { wrapper, list } = start({}, {
    list: () => new Promise((resolve, reject) => { answer = resolve; fail = reject; }),
  });
  await list([known(1), known(2), readable(3)]);
  await flushPromises();
  expect(wrapper.findAll(".replay")).toHaveLength(3);
  // Without a safe identity, there is no star.
  expect(wrapper.findAll("li .star")).toHaveLength(2);
  expect(wrapper.get("li .star").attributes()).toMatchObject({ "aria-disabled": "true", title: "Loading stars..." });
  await wrapper.get("li .star").trigger("click");
  await wrapper.get(".toolbar .star").trigger("click");
  expect(wrapper.get(".message").text()).toContain("Loading stars and tags...");
  fail({ kind: "other", message: "The database is damaged" });
  await flushPromises();
  expect(wrapper.get(".notice").text()).toContain("not available. The database is damaged");
  expect(wrapper.get(".message").text()).toContain("not available");
  await wrapper.get(".notice button").trigger("click");
  answer({ "r:1": { error: "The file changed" } });
  await flushPromises();
  await wrapper.get(".chips button").trigger("click");
  expect(wrapper.find(".notice").exists()).toBe(false);
  const [first, second] = wrapper.findAll("li .star");
  expect(first!.attributes("title")).toBe("Stars are not available: The file changed");
  expect(second!.attributes("aria-disabled")).toBe("false");
  await wrapper.get(".replay").trigger("click");
  expect(wrapper.get(".edits").text()).toContain("The file changed");
  expect(wrapper.find("textarea").exists()).toBe(false);
  await wrapper.findAll(".replay")[2]!.trigger("click");
  expect(wrapper.get(".edits").text()).toContain("can't recognize");
});

test("only a button that names the text replaces one that changed", async () => {
  const calls: Edit[] = [];
  let error: unknown = { kind: "other", message: "Database locked" };
  let state = saved({ name: HOSTILE, note: "one" });
  const { wrapper, list } = start({}, {
    list: () => ({ "r:1": state }),
    edit: ({ change }) => {
      calls.push(change);
      if (error) throw error;
      return (state = { ...state, ...change });
    },
  });
  await list([known(1), known(2)]);
  await flushPromises();
  await wrapper.get("li .star").trigger("click");
  await flushPromises();
  state = { ...state, note: "newer note" };
  error = { kind: "replaced", message: "changed" };
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".organize button").trigger("click");
  await wrapper.get("textarea").setValue("one!");
  await flushPromises();
  expect(wrapper.get(".notice").text()).toContain("Database locked");
  expect(wrapper.findAll(".edits .error").map((item) => item.text())).toEqual([
    expect.stringContaining("Database locked"), expect.stringContaining("the saved note changed"),
  ]);
  error = null;
  await wrapper.get(".notice button").trigger("click");
  await flushPromises();
  expect(calls).toEqual([{ favorite: true }, { note: "one!" }, { favorite: true }]);
  // The dialog before closing has the same text and button.
  await (wrapper.vm as unknown as { mayClose: () => Promise<boolean> }).mayClose();
  await flushPromises();
  for (const place of [".notice", "[aria-labelledby=unsaved-title]"]) {
    expect(wrapper.get(place).text()).toContain(`The saved note of \u2068${HOSTILE}\u2069 changed`);
    expect(wrapper.get(place).text()).toContain("Replace saved note");
    expect(wrapper.get(place).text()).not.toContain("Try again");
  }
  await wrapper.get("[aria-labelledby=unsaved-title] .primary").trigger("click");
  await flushPromises();
  expect(state).toMatchObject({ favorite: true, note: "one!" });
  expect(wrapper.emitted("close")).toHaveLength(1);
  expect(wrapper.find(".notice").exists()).toBe(false);
});

test("says which replays a filter can't judge", async () => {
  let result: Record<string, unknown> = { "r:1": { error: "The file changed" } };
  const { wrapper, list } = start({}, { list: () => result });
  await list([known(1), known(2)]);
  await flushPromises();
  expect(wrapper.find(".notice").exists()).toBe(false);
  await wrapper.get(".toolbar .star").trigger("click");
  expect(wrapper.get(".notice").text()).toContain("1 replay could be missing here");
  expect(wrapper.get(".notice").text()).toContain("The file changed");
  expect(wrapper.get(".message").text()).toContain("No other replay matches");
  // Also beside replays that match.
  result = { ...result, "r:2": saved({ favorite: true }) };
  await wrapper.get(".notice button").trigger("click");
  await flushPromises();
  expect(wrapper.findAll(".replay")).toHaveLength(1);
  expect(wrapper.get(".notice").text()).toContain("1 replay could be missing here");
  result = { "r:1": saved({ favorite: true }) };
  await wrapper.get(".notice button").trigger("click");
  await flushPromises();
  expect(wrapper.find(".notice").exists()).toBe(false);
  // A search looks at names, tags and notes too, but not in a replay that it found anyway.
  result = { "r:1": { error: "The file changed" } };
  await wrapper.get(".toolbar .star").trigger("click");
  await wrapper.get(".refresh").trigger("click");
  await list([known(1), known(2)]);
  await flushPromises();
  await wrapper.get(".search input").setValue("sovereign");
  expect(wrapper.find(".notice").exists()).toBe(false);
  await wrapper.get(".search input").setValue("beckwith");
  expect(wrapper.get(".notice").text()).toContain("1 replay could be missing here");
});

test("keys work on the star and in the note", async () => {
  const { wrapper, list } = start({}, { edit: ({ change }) => saved(change as object) });
  await list([known(1), known(2)]);
  await flushPromises();
  const star = wrapper.get<HTMLButtonElement>("li .star");
  star.element.focus();
  await star.trigger("keydown", { key: "Enter" });
  expect(wrapper.emitted("open")).toBeUndefined();
  await star.trigger("keydown", { key: "ArrowRight" });
  expect(document.activeElement).toBe(wrapper.findAll(".replay")[1]!.element);
  await wrapper.get(".replay").trigger("click");
  await wrapper.get(".organize button").trigger("click");
  const note = wrapper.get("textarea");
  note.element.focus();
  await note.trigger("keydown", { key: "/" });
  expect(document.activeElement).toBe(note.element);
});

test("table column headings sort Played, Replay, Result and Length with aria-sort and menu sync", async () => {
  const sky0 = { id: "a:sky", name: "Sky", team: 0, is_bot: false };
  const sky1 = { id: "a:sky", name: "Sky", team: 1, is_bot: false };
  const { wrapper, list } = start({}, {
    list: () => ({
      "r:2": saved({ name: "Alpha opener" }),
    }),
  });
  await list([
    known(1, { date: "2026-12-20 21-48-00", map: "UtopiaStadium_P", length_seconds: 599, winner: 1, players: [sky0] }),
    known(2, { date: "2026-12-20 21-35-00", map: "Stadium_P", length_seconds: 600, winner: 0, players: [sky0] }),
    known(3, { date: "2026-01-05 10-00-00", map: "Park_P", length_seconds: 300, winner: 1, players: [sky1] }),
    known(4, { date: "2025-12-25 18-00-00", map: "street_p", length_seconds: null, winner: null, players: [sky0] }),
    unreadable(5, "aaa-broken.replay"),
  ]);
  await flushPromises();
  await wrapper.get('[aria-label="Viewing as"]').setValue("a:sky");
  await wrapper.get(".switch button:last-child").trigger("click");

  expect(wrapper.get("ul").attributes("role")).toBe("table");
  const headingsRow = wrapper.get(".headings");
  expect(headingsRow.attributes("aria-hidden")).toBeUndefined();
  expect(headingsRow.attributes("role")).toBe("row");
  const columnHeaders = headingsRow.findAll('[role="columnheader"]');
  expect(columnHeaders.map((h) => h.text())).toEqual([
    "Played", "Replay", "Players", "Result", "Score (B–O)", "Length", "Favorite",
  ]);
  // Every data row spans the 6 replay columns plus a dedicated Favorite cell.
  const firstDataRow = wrapper.findAll('li[role="row"]')[1]!;
  const cells = firstDataRow.findAll('[role="cell"]');
  expect(cells).toHaveLength(2);
  expect(cells[0]!.attributes("aria-colspan")).toBe("6");
  const sortHeaders = headingsRow.findAll('[role="columnheader"][aria-sort]');
  const sortButtons = headingsRow.findAll("button.sort-heading");
  expect(sortButtons.map((b) => b.text())).toEqual(["Played", "Replay", "Result", "Length"]);
  expect(sortButtons.every((b) => b.attributes("tabindex") === "0")).toBe(true);
  expect(sortButtons.every((b) => b.attributes("aria-sort") === undefined)).toBe(true);
  // Players, Score and Favorite remain non-sortable static headings.
  expect(columnHeaders.filter((h) => h.attributes("aria-sort") === undefined).map((s) => s.text()))
    .toEqual(["Players", "Score (B–O)", "Favorite"]);

  const files = () => wrapper.findAll(".replay").map((row) => row.attributes("title"));
  const menu = wrapper.get<HTMLSelectElement>('[aria-label="Sort by"]');
  const ariaSorts = () => sortHeaders.map((h) => h.attributes("aria-sort"));

  // Default: Played descending (Newest), unreadable/undated last.
  expect(ariaSorts()).toEqual(["descending", "none", "none", "none"]);
  expect(menu.element.value).toBe("played:desc");
  expect(files()).toEqual(["1.replay", "2.replay", "3.replay", "4.replay", "aaa-broken.replay"]);
  expect(wrapper.find("aside, [aria-current=true]").exists()).toBe(false);

  // Keyboard events on heading buttons are not intercepted by row navigation.
  const playedHeading = sortButtons[0]!.element as HTMLButtonElement;
  playedHeading.focus();
  for (const key of ["Enter", " "]) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    playedHeading.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }

  // Toggle Played -> ascending (Oldest), undated/unreadable still last; selection remains empty.
  await sortButtons[0]!.trigger("click");
  expect(ariaSorts()).toEqual(["ascending", "none", "none", "none"]);
  expect(menu.element.value).toBe("played:asc");
  expect(files()).toEqual(["4.replay", "3.replay", "2.replay", "1.replay", "aaa-broken.replay"]);
  expect(wrapper.find("aside, [aria-current=true]").exists()).toBe(false);

  // Sort by Length -> descending (Longest: 10:00 before 9:59 before 5:00, null & unreadable last).
  await sortButtons[3]!.trigger("click");
  expect(ariaSorts()).toEqual(["none", "none", "none", "descending"]);
  expect(menu.element.value).toBe("length:desc");
  expect(files()).toEqual(["2.replay", "1.replay", "3.replay", "4.replay", "aaa-broken.replay"]);

  // Toggle Length -> ascending (Shortest: 5:00 before 9:59 before 10:00, null & unreadable still last).
  await sortButtons[3]!.trigger("click");
  expect(ariaSorts()).toEqual(["none", "none", "none", "ascending"]);
  expect(menu.element.value).toBe("length:asc");
  expect(files()).toEqual(["3.replay", "1.replay", "2.replay", "4.replay", "aaa-broken.replay"]);

  // Sort by Replay -> ascending (uses custom name "Alpha opener", unreadable last).
  await sortButtons[1]!.trigger("click");
  expect(ariaSorts()).toEqual(["none", "ascending", "none", "none"]);
  expect(menu.element.value).toBe("replay:asc");
  expect(files()).toEqual(["2.replay", "3.replay", "4.replay", "1.replay", "aaa-broken.replay"]);

  // Toggle Replay -> descending.
  await sortButtons[1]!.trigger("click");
  expect(ariaSorts()).toEqual(["none", "descending", "none", "none"]);
  expect(menu.element.value).toBe("replay:desc");
  expect(files()).toEqual(["1.replay", "4.replay", "3.replay", "2.replay", "aaa-broken.replay"]);

  // Sort by Result -> descending (Wins first, ties newest-first, Unknown then File error last).
  await sortButtons[2]!.trigger("click");
  expect(ariaSorts()).toEqual(["none", "none", "descending", "none"]);
  expect(menu.element.value).toBe("result:desc");
  expect(files()).toEqual(["2.replay", "3.replay", "1.replay", "4.replay", "aaa-broken.replay"]);

  // Toggle Result -> ascending (Losses first, Unknown then File error still last).
  await sortButtons[2]!.trigger("click");
  expect(ariaSorts()).toEqual(["none", "none", "ascending", "none"]);
  expect(menu.element.value).toBe("result:asc");
  expect(files()).toEqual(["1.replay", "2.replay", "3.replay", "4.replay", "aaa-broken.replay"]);

  // Menu drives heading aria-sort and resets scroll position.
  const listEl = wrapper.get("ul").element;
  listEl.scrollTop = 240;
  await menu.setValue("played:desc");
  expect(ariaSorts()).toEqual(["descending", "none", "none", "none"]);
  expect(listEl.scrollTop).toBe(0);

  // Clearing viewer disables Result sorting and falls back to Newest if Result was active.
  await sortButtons[2]!.trigger("click");
  expect(menu.element.value).toBe("result:desc");
  await wrapper.get('[aria-label="Viewing as"]').setValue("");
  expect(menu.element.value).toBe("played:desc");
  expect(sortButtons[2]!.attributes("aria-disabled")).toBe("true");
  expect(sortButtons[2]!.attributes("title")).toContain("Viewing as");
  expect(columnHeaders[3]!.attributes("aria-sort")).toBeUndefined();
  expect(menu.get('option[value="result:desc"]').attributes("disabled")).toBeDefined();
  expect(menu.get('option[value="result:asc"]').attributes("disabled")).toBeDefined();
  await sortButtons[2]!.trigger("click");
  expect(menu.element.value).toBe("played:desc");
});

test("sorting preserves filters, selection, keyboard navigation, playback order and session grouping", async () => {
  const sky0 = { id: "a:sky", name: "Sky", team: 0, is_bot: false };
  const nova0 = { id: "a:nova", name: "Nova", team: 0, is_bot: false };
  const { wrapper, list } = start({}, {
    list: () => ({
      "r:1": saved({ favorite: true, tags: ["Ranked"] }),
      "r:2": saved({ favorite: true, tags: ["Ranked"] }),
      "r:3": saved({ favorite: true, tags: ["Ranked"] }),
      "r:4": saved({ favorite: false, tags: ["Casual"] }),
    }),
  });
  await list([
    // Session 1: 21:35 – 21:48
    known(1, { date: "2026-12-20 21-48-00", map: "Stadium_P", length_seconds: 310, winner: 0, players: [sky0, nova0] }),
    known(2, { date: "2026-12-20 21-35-00", map: "Park_P", length_seconds: 520, winner: 1, players: [sky0, nova0] }),
    // Session 2: 19:00 (> 1h gap)
    known(3, { date: "2026-12-20 19-00-00", map: "street_p", length_seconds: 400, winner: 0, players: [sky0, nova0] }),
    // Filtered out by favorite/tag
    known(4, { date: "2026-12-20 18-50-00", map: "EuroStadium_P", length_seconds: 700, winner: 0, players: [sky0] }),
  ]);
  await flushPromises();

  await wrapper.get('[aria-label="Viewing as"]').setValue("a:sky");
  await wrapper.get(".toolbar .star").trigger("click");
  await wrapper.get("select[aria-label=Tag]").setValue("Ranked");
  await wrapper.get(".leaders button").trigger("click");
  await wrapper.get(".switch button:last-child").trigger("click");

  // Select 1.replay before sorting.
  await wrapper.findAll(".replay")[0]!.trigger("click");
  expect(wrapper.get("aside").text()).toContain("1.replay");

  // Sort by Length descending: 2.replay (520s), 3.replay (400s), 1.replay (310s).
  await wrapper.findAll(".headings button.sort-heading")[3]!.trigger("click");
  const files = () => wrapper.findAll(".replay").map((row) => row.attributes("title"));
  expect(files()).toEqual(["2.replay", "3.replay", "1.replay"]);
  // Filters and selection are preserved.
  expect(wrapper.get(".chips").text()).toContain("Favorites");
  expect(wrapper.get(".chips").text()).toContain("Tag: Ranked");
  expect(wrapper.get(".chips").text()).toContain("Nova");
  expect(wrapper.get("aside").text()).toContain("1.replay");
  expect(wrapper.findAll(".replay")[2]!.attributes("aria-current")).toBe("true");

  // Keyboard navigation follows the displayed sorted order.
  const rows = wrapper.findAll<HTMLButtonElement>(".replay");
  rows[0]!.element.focus();
  await rows[0]!.trigger("keydown", { key: "ArrowDown" });
  expect(document.activeElement).toBe(rows[1]!.element);
  await rows[1]!.trigger("keydown", { key: "Enter" });
  expect(wrapper.emitted("open")).toMatchObject([[{ path: "/d/3.replay" }]]);

  // Compact playback list follows the displayed sorted order from Table.
  await wrapper.setProps({ playing: true, current: "1 /d/3.replay" });
  expect(files()).toEqual(["2.replay", "3.replay", "1.replay"]);
  await wrapper.setProps({ playing: false, current: null });

  // Switching to Sessions keeps the two chronological sessions intact without splitting.
  await wrapper.get(".switch button:first-child").trigger("click");
  expect(wrapper.findAll(".session")).toHaveLength(2);
  expect(wrapper.findAll(".session small").map((s) => s.text())).toEqual(["2 replays", "1 of 2 replays"]);
  // Session 1 still groups 2.replay and 1.replay together (sorted by length inside session), Session 2 has 3.replay.
  expect(files()).toEqual(["2.replay", "1.replay", "3.replay"]);
  // Session 1's label stays chronological (earliest – latest).
  const firstHeading = wrapper.get(".session h2").text();
  expect(firstHeading).toContain("–");
  expect(firstHeading.indexOf("35")).toBeLessThan(firstHeading.indexOf("48"));

  // Switching back to Table restores the flat cross-session Length order.
  await wrapper.get(".switch button:last-child").trigger("click");
  expect(files()).toEqual(["2.replay", "3.replay", "1.replay"]);
});

test("500 replays sort cleanly in Table by Length, Replay and Played", async () => {
  const { wrapper, list } = start();
  const replays = Array.from({ length: 500 }, (_, i) => {
    const minute = String(i % 60).padStart(2, "0");
    const hour = String(Math.floor(i / 60) % 24).padStart(2, "0");
    const day = String(1 + Math.floor(i / (60 * 24))).padStart(2, "0");
    return readable(i + 1, {
      date: `2026-12-${day} ${hour}-${minute}-00`,
      length_seconds: ((i * 73) % 900) + 120,
    });
  });
  await list(replays);
  await wrapper.get(".switch button:last-child").trigger("click");
  const sortButtons = wrapper.findAll(".headings button.sort-heading");

  await sortButtons[3]!.trigger("click");
  const lengths = wrapper.findAll(".replay .duration").map((el) => {
    const [m, s] = el.text().replace("~", "").split(":").map(Number);
    return m! * 60 + s!;
  });
  expect(lengths).toHaveLength(500);
  for (let i = 1; i < lengths.length; i++) {
    expect(lengths[i - 1]).toBeGreaterThanOrEqual(lengths[i]!);
  }

  await sortButtons[0]!.trigger("click");
  expect(wrapper.findAll(".replay")).toHaveLength(500);
  expect(wrapper.findAll(".replay")[0]!.attributes("title")).toBe("500.replay");
  await sortButtons[0]!.trigger("click");
  expect(wrapper.findAll(".replay")[0]!.attributes("title")).toBe("1.replay");
});

test("tag editor places existing tags above the input, omits attached tags from suggestions, and keeps keyboard focus on removal", async () => {
  const states: Record<string, SavedEdits> = {
    "r:1": saved({ tags: ["cool", "nice"] }),
    "r:2": saved({ tags: ["ranked", "scrim", "Cool"] }),
  };
  const { wrapper, list } = start({}, {
    list: () => states,
    edit: ({ recording, change }) => {
      const state = states[recording] ?? saved();
      if ("addTag" in change) state.tags = [...state.tags, change.addTag];
      else if ("removeTag" in change) state.tags = state.tags.filter((t) => t !== change.removeTag);
      states[recording] = { ...state };
      return states[recording];
    },
  });
  await list([known(1), known(2)]);
  await flushPromises();

  await wrapper.findAll(".replay")[0]!.trigger("click");
  await wrapper.get(".organize button").trigger("click");

  const input = wrapper.get<HTMLInputElement>(".edits input[list]");
  const tagsList = wrapper.get(".edits ul.tags");
  const label = wrapper.get(`.edits label[for="${input.attributes("id")}"]`);
  expect(label.text()).toBe("Tags");
  // Existing tags sit above the tag input so native autocomplete drops below them.
  expect(tagsList.element.compareDocumentPosition(input.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  // Already-attached tags ("cool", "nice", including case variants) are excluded from suggestions.
  const options = () => wrapper.findAll("#known-tags option").map((o) => o.attributes("value"));
  expect(options()).toEqual(["ranked", "scrim"]);

  // Focusing the empty tag input does not block removing an existing tag in one click.
  input.element.focus();
  const removeCool = wrapper.get('.edits .tags button[aria-label="Remove tag cool"]');
  await removeCool.trigger("click");
  await flushPromises();
  expect(wrapper.findAll(".edits .tags li").map((li) => li.text())).toEqual(["nice"]);
  expect(options()).toEqual(["Cool", "ranked", "scrim"]);

  // Keyboard removal moves focus cleanly to the tag input when the last tag is removed.
  const removeNice = wrapper.get<HTMLButtonElement>('.edits .tags button[aria-label="Remove tag nice"]');
  removeNice.element.focus();
  await removeNice.trigger("click");
  await flushPromises();
  expect(wrapper.find(".edits .tags").exists()).toBe(false);
  expect(document.activeElement).toBe(input.element);
});

test("perspective bar clarifies that teammate records count same-team decided games in the current view", async () => {
  const sky = { id: "a:sky", name: "Sky", team: 0, is_bot: false };
  const nova = { id: "a:nova", name: "Nova", team: 0, is_bot: false };
  const { wrapper, list } = start();
  await list([
    readable(1, { date: "2026-12-20 21-15-00", winner: 0, saved_by: "Nova", saved_by_team: 0, players: [sky, nova] }),
    readable(2, { date: "2026-12-20 21-00-00", winner: 1, saved_by: "Sky", saved_by_team: 0, players: [sky, nova] }),
  ]);
  await wrapper.get('[aria-label="Viewing as"]').setValue(sky.id);

  const recordsBtn = wrapper.get('.perspective [aria-haspopup="dialog"]');
  expect(recordsBtn.attributes("title")).toContain("same team");
  expect(recordsBtn.attributes("title")).toContain("who saved");
  expect(wrapper.get(".leaders-label").text()).toBe("Same team");

  const pill = wrapper.get(".leaders button");
  expect(pill.attributes("title")).toContain("1W 1L on the same team");
  expect(pill.attributes("title")).toContain("Click to filter");
  expect(pill.attributes("aria-label")).toContain("Same-team decided games with Nova: 1 won, 1 lost");

  // Filtering out all games with teammates hides the empty quick-pills group.
  await wrapper.get("input").setValue("nomatch");
  expect(wrapper.find(".leaders").exists()).toBe(false);
});

test("filter bar reserves a fixed slot above the replay list when applying and clearing filters", async () => {
  const { wrapper, list } = start();
  await list([
    readable(1, { team_size: 3, match_type: "Online" }),
    readable(2, { team_size: 2, match_type: "Private" }),
  ]);
  await wrapper.get(".switch button:last-child").trigger("click");

  // Unfiltered: filter bar is mounted with a fixed height and empty label; no active chips.
  const bar = wrapper.get(".filter-bar").element;
  expect(getComputedStyle(bar).height).toBe("36px");
  expect(wrapper.get(".filter-empty").text()).toBe("No filters active");
  expect(wrapper.find(".chips").exists()).toBe(false);

  // Applying a filter swaps in non-wrapping chips inside the same fixed filter bar element.
  await wrapper.get(".filter").trigger("click");
  await wrapper.findAll("[aria-labelledby=filters-title] select")[1]!.setValue("3v3");
  await wrapper.get("[aria-labelledby=filters-title] .primary").trigger("click");
  expect(wrapper.get(".filter-bar").element).toBe(bar);
  expect(getComputedStyle(bar).height).toBe("36px");
  expect(wrapper.find(".filter-empty").exists()).toBe(false);
  const chips = wrapper.get(".chips");
  expect(chips.text()).toContain("3v3");
  expect(getComputedStyle(chips.element).flexWrap).toBe("nowrap");
  expect(getComputedStyle(chips.element).overflowX).toBe("auto");
  expect(getComputedStyle(wrapper.get(".chips button").element).flexShrink).toBe("0");
  expect(wrapper.findAll(".replay")).toHaveLength(1);

  // Clearing via the chip restores the empty state while reusing the same filter bar element.
  await wrapper.get(".chips button").trigger("click");
  expect(wrapper.get(".filter-bar").element).toBe(bar);
  expect(getComputedStyle(bar).height).toBe("36px");
  expect(wrapper.get(".filter-empty").text()).toBe("No filters active");
  expect(wrapper.find(".chips").exists()).toBe(false);
  expect(wrapper.findAll(".replay")).toHaveLength(2);
});

test("Escape closes the details pane in Sessions and Table, restores row focus, respects dialogs, and flushes pending tag edits", async () => {
  const edits: Saving[] = [];
  let state = saved();
  const { wrapper, list } = start({}, {
    list: () => ({ "r:1": state }),
    edit: (saving) => {
      edits.push(saving);
      if ("addTag" in saving.change) state = { ...state, tags: [...state.tags, saving.change.addTag] };
      return state;
    },
  });
  await list([known(1), known(2)]);
  await flushPromises();

  async function pressEscape(target: EventTarget = window, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    await flushPromises();
    return event;
  }

  for (const layout of ["Sessions", "Table"] as const) {
    await wrapper.findAll(".switch button").find((b) => b.text() === layout)!.trigger("click");
    const first = wrapper.findAll<HTMLButtonElement>(".replay")[0]!;
    await first.trigger("click");
    expect(wrapper.find("aside").exists()).toBe(true);

    // Modifiers, repeat, and IME composition do not dismiss details.
    for (const init of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }]) {
      await pressEscape(window, init);
      expect(wrapper.find("aside").exists()).toBe(true);
    }

    // With a modal dialog open, Escape does not close the details pane.
    await wrapper.get(".filter").trigger("click");
    expect(wrapper.get<HTMLDialogElement>("[aria-labelledby=filters-title]").element.open).toBe(true);
    await pressEscape();
    expect(wrapper.find("aside").exists()).toBe(true);
    wrapper.get<HTMLDialogElement>("[aria-labelledby=filters-title]").element.close();

    // Plain Escape closes details and restores focus to the previously selected row.
    const closed = await pressEscape();
    expect(closed.defaultPrevented).toBe(true);
    expect(wrapper.find("aside").exists()).toBe(false);
    expect(document.activeElement).toBe(first.element);
  }

  // Escape inside an active tag draft flushes and saves the tag before closing details.
  const first = wrapper.findAll<HTMLButtonElement>(".replay")[0]!;
  await first.trigger("click");
  await wrapper.get(".organize button").trigger("click");
  const tagInput = wrapper.get<HTMLInputElement>(".edits input[list]");
  tagInput.element.focus();
  await tagInput.setValue("clutch");
  await pressEscape(tagInput.element);
  expect(wrapper.find("aside").exists()).toBe(false);
  expect(edits).toEqual([{ recording: "r:1", change: { addTag: "clutch" } }]);
  expect(document.activeElement).toBe(first.element);

  // Escape during playback is left to App.vue and does not clear selection here.
  await first.trigger("click");
  await wrapper.setProps({ playing: true, current: "1 /d/1.replay" });
  const duringPlayback = await pressEscape();
  expect(duringPlayback.defaultPrevented).toBe(false);
});
