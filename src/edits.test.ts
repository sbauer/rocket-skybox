import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { flushPromises } from "@vue/test-utils";
import { afterEach, expect, test } from "vitest";
import { useEdits } from "./edits";
import type { Edit, SavedEdits } from "./recordings";

afterEach(clearMocks);

const saved = (fields: Partial<SavedEdits> = {}): SavedEdits =>
  ({ favorite: false, note: "", name: "", tags: [], revision: 1, ...fields });

interface Save {
  recording: string;
  change: Edit;
  before?: string;
  done: (result: SavedEdits) => Promise<unknown>;
  fail: (message: string, kind?: string) => Promise<unknown>;
}

/** The test answers each save when it wants to. */
function start(list: () => unknown = () => ({})) {
  const saves: Save[] = [];
  const drafts: string[][] = [];
  const moved: Record<string, string> = {};
  mockIPC((command, payload) => {
    if (command === "list_edits") {
      drafts.push((payload as { drafts: string[] }).drafts);
      return Promise.resolve(list()).then((edits) => ({ edits, moved: { ...moved } }));
    }
    const { recording, change, before } = payload as unknown as Save;
    return new Promise((resolve, reject) => {
      saves.push({
        recording,
        change,
        before,
        done: (result) => (resolve(result), flushPromises()),
        fail: (message, kind = "other") => (reject({ kind, message }), flushPromises()),
      });
    });
  });
  return { edits: useEdits(), saves, drafts, moved, changes: () => saves.map(({ change }) => change) };
}

test("saves only the last text, one at a time", async () => {
  const { edits, saves, changes } = start();
  await edits.load();
  for (const note of ["a", "ab", "abc"]) edits.edit("r", { note });
  edits.edit("r", { favorite: true });
  edits.edit("other", { note: "x" });
  expect(changes()).toEqual([{ note: "a" }, { note: "x" }]);
  expect(edits.view("r")).toMatchObject({ note: "abc", favorite: true, saving: true, saved: false });
  // The older answer doesn't replace the newer text.
  await saves[0]!.done(saved({ note: "a" }));
  expect(edits.view("r")).toMatchObject({ note: "abc", saving: true, saved: false });
  expect(changes()).toEqual([{ note: "a" }, { note: "x" }, { note: "abc" }]);
  await saves[2]!.done(saved({ note: "abc" }));
  await saves[3]!.done(saved({ note: "abc", favorite: true }));
  expect(edits.view("r")).toMatchObject({ note: "abc", favorite: true, saving: false, saved: true });
  // An edit right after the last answer is saved too.
  edits.edit("r", { note: "d" });
  expect(changes().at(-1)).toEqual({ note: "d" });
});

test("a failed text stays, a failed star and tag go back, and all can be tried again", async () => {
  const { edits, saves, changes } = start(() => ({ r: saved({ tags: ["old"] }) }));
  await edits.load();
  const all: Edit[] = [{ note: "text" }, { favorite: true }, { addTag: "new" }, { removeTag: "OLD" }];
  for (const change of all) edits.edit("r", change);
  expect(edits.view("r").tags).toEqual(["new"]);
  for (let i = 0; i < 4; i += 1) await saves[i]!.fail("full");
  expect(edits.view("r")).toMatchObject({
    note: "text", favorite: false, tags: ["old"], saving: false, saved: false, error: "full",
  });
  expect(edits.problems.value).toMatchObject([{ error: "full" }]);
  edits.retry("another");
  expect(saves).toHaveLength(4);
  edits.retry();
  await saves[4]!.done(saved({ note: "text", tags: ["old"] }));
  await saves[5]!.done(saved({ note: "text", tags: ["old"], favorite: true }));
  await saves[6]!.fail("still full");
  await saves[7]!.done(saved({ note: "text", favorite: true }));
  expect(changes().slice(4)).toEqual(all);
  expect(edits.view("r")).toMatchObject({ note: "text", favorite: true, tags: [], error: "still full" });
  edits.discard();
  expect(edits.problems.value).toEqual([]);
  expect(edits.view("r")).toMatchObject({ note: "text", favorite: true, tags: [], error: "" });
});

test("a newer text replaces one that failed", async () => {
  const { edits, saves } = start();
  await edits.load();
  edits.edit("r", { note: "a" });
  edits.edit("r", { note: "b" });
  await saves[0]!.fail("busy");
  expect(edits.view("r").error).toBe("");
  await saves[1]!.done(saved({ note: "b" }));
  expect(edits.view("r")).toMatchObject({ note: "b", saved: true, error: "" });
  expect(saves).toHaveLength(2);
});

test("a new list waits for what is being saved, and doesn't undo later edits", async () => {
  let lists = 0;
  let answer = (_result: unknown) => {};
  const { edits, saves } = start(() => {
    lists += 1;
    return lists === 1 ? { r: saved({ note: "old" }), gone: saved({ note: "x" }) }
      : new Promise((resolve) => { answer = resolve; });
  });
  await edits.load();
  edits.edit("r", { note: "new" });
  const loading = edits.load();
  await flushPromises();
  expect(lists).toBe(1);
  expect(edits.view("unknown").state).toBe("loading");
  await saves[0]!.done(saved({ note: "new", revision: 2 }));
  expect(lists).toBe(2);
  edits.edit("r", { note: "newer" });
  await saves[1]!.done(saved({ note: "newer", revision: 3 }));
  answer({ r: saved({ note: "new", revision: 2 }) });
  await loading;
  expect(edits.view("r").note).toBe("newer");
  expect(edits.view("gone")).toMatchObject({ state: "ready", note: "" });
});

test("only the last list counts", async () => {
  const answers: ((result: unknown) => void)[] = [];
  const { edits } = start(() => new Promise((resolve) => answers.push(resolve)));
  const first = edits.load();
  await flushPromises();
  const second = edits.load();
  await flushPromises();
  answers[1]!({ r: saved({ note: "second" }) });
  await second;
  answers[0]!({ r: saved({ note: "first" }) });
  await first;
  expect(edits.view("r").note).toBe("second");
});

test("a failed text survives an unavailable database and a new list", async () => {
  let works = true;
  const { edits, saves } = start(() => {
    if (!works) throw { kind: "other", message: "locked" };
    return {};
  });
  await edits.load();
  edits.edit("r", { note: "text" });
  await saves[0]!.fail("locked");
  works = false;
  await edits.load();
  expect(edits.view("other")).toMatchObject({ state: "unavailable", error: "locked" });
  edits.edit("other", { note: "refused" });
  expect(saves).toHaveLength(1);
  expect(edits.view("r").note).toBe("text");
  works = true;
  await edits.load();
  expect(edits.view("r")).toMatchObject({ note: "text", error: "locked" });
  expect(edits.view("other").state).toBe("ready");
  expect(edits.view(null).state).toBe("none");
});

test("typing a note doesn't change what the list shows", async () => {
  const { edits, saves } = start(() => ({ r: saved({ name: "Final", tags: ["a"] }) }));
  await edits.load();
  const mark = edits.mark("r");
  edits.edit("r", { note: "text" });
  await saves[0]!.done(saved({ name: "Final", tags: ["a"], note: "text", revision: 2 }));
  expect(edits.view("r").note).toBe("text");
  expect(edits.mark("r")).toBe(mark);
  edits.edit("r", { favorite: true });
  expect(edits.mark("r")).toMatchObject({ favorite: true, saving: true, name: "Final" });
  await saves[1]!.fail("full");
  expect(edits.mark("r")).toMatchObject({ favorite: false, saving: false, error: "full" });
});

test("a failed text follows a file that has a new key", async () => {
  let result: Record<string, SavedEdits> = { old: saved({ note: "saved", tags: ["a"] }) };
  const { edits, saves, drafts, moved } = start(() => result);
  await edits.load();
  edits.edit("old", { note: "draft" });
  expect(saves[0]!.before).toBe("saved");
  await saves[0]!.fail("full");
  result = { new: saved({ note: "saved", tags: ["a"], favorite: true }) };
  moved.old = "new";
  await edits.load();
  expect(drafts).toEqual([[], ["old"]]);
  expect(edits.view("new")).toMatchObject({ note: "draft", tags: ["a"], favorite: true, error: "full" });
  expect(edits.view("old").note).toBe("");
  expect(edits.problems.value).toMatchObject([{ error: "full" }]);
  // There is only one text to try, so a newer one can't be replaced by it.
  edits.edit("new", { note: "newer" });
  await saves[1]!.done(saved({ note: "newer" }));
  edits.retry();
  expect(saves).toHaveLength(2);
  expect(edits.problems.value).toEqual([]);
});

test("asks before a text replaces another one that was not seen", async () => {
  let result = { a: saved({ note: "one" }) };
  const { edits, saves } = start(() => result);
  await edits.load();
  edits.edit("a", { note: "mine" });
  result = { a: saved({ note: "other", revision: 5 }) };
  await saves[0]!.fail("Another text was saved", "replaced");
  await flushPromises();
  expect(edits.view("a")).toMatchObject({ note: "mine", error: "", conflicts: ["note"] });
  edits.replace("a", "note");
  expect(saves[1]).toMatchObject({ change: { note: "mine" }, before: "other" });
  await saves[1]!.fail("full");
  edits.discard();
  expect(edits.view("a").note).toBe("other");
});

test("what is saved stays visible beside a failed text if it can't be read again", async () => {
  let works = true;
  const { edits, saves } = start(() => {
    if (!works) throw { kind: "other", message: "locked" };
    return { r: saved({ favorite: true, name: "Final", tags: ["a"], note: "old" }) };
  });
  await edits.load();
  edits.edit("r", { note: "draft" });
  await saves[0]!.fail("locked");
  works = false;
  await edits.load();
  expect(edits.view("r")).toMatchObject({ favorite: true, name: "Final", tags: ["a"], note: "draft" });
  // Without the text, nothing hides that it is not known.
  edits.discard();
  expect(edits.view("r")).toMatchObject({ state: "unavailable", error: "locked" });
});

test("what is saved stays visible beside a failed text that has a new key", async () => {
  let result: Record<string, unknown> = {
    old: saved({ favorite: true, name: "Final", tags: ["a"], note: "saved" }),
  };
  const { edits, saves, moved } = start(() => result);
  await edits.load();
  edits.edit("old", { note: "draft" });
  await saves[0]!.fail("locked");
  result = { new: { error: "locked" } };
  moved.old = "new";
  await edits.load();
  expect(edits.view("new")).toMatchObject({ favorite: true, name: "Final", tags: ["a"], note: "draft" });
  edits.retry();
  expect(saves[1]).toMatchObject({ recording: "new", before: "saved" });
});

test("a failed text is not saved over a newer one from a new list without asking", async () => {
  let result = { a: saved({ note: "one" }) };
  const { edits, saves } = start(() => result);
  await edits.load();
  edits.edit("a", { note: "mine" });
  await saves[0]!.fail("locked");
  result = { a: saved({ note: "later copy", revision: 5 }) };
  await edits.load();
  // Neither trying again nor typing more hides that the other text was not seen.
  edits.retry();
  expect(saves[1]).toMatchObject({ change: { note: "mine" }, before: "one" });
  await saves[1]!.fail("locked");
  edits.edit("a", { note: "mine 2" });
  expect(saves[2]).toMatchObject({ change: { note: "mine 2" }, before: "one" });
  await saves[2]!.fail("Another text was saved", "replaced");
  // Now the user knows, but only trying again means to replace it.
  edits.edit("a", { note: "mine 3" });
  expect(saves).toHaveLength(3);
  expect(edits.view("a")).toMatchObject({ note: "mine 3", saving: false, error: "", conflicts: ["note"] });
  edits.retry();
  expect(saves).toHaveLength(3);
  edits.replace("a", "note");
  expect(saves[3]).toMatchObject({ change: { note: "mine 3" }, before: "later copy" });
  await saves[3]!.done(saved({ note: "mine 3" }));
  expect(edits.view("a")).toMatchObject({ note: "mine 3", saved: true, error: "", conflicts: [] });
});

test("trying again after another error doesn't replace a text that changed", async () => {
  let result = { a: saved({ note: "one" }) };
  const { edits, saves } = start(() => result);
  await edits.load();
  edits.edit("a", { favorite: true });
  await saves[0]!.fail("Database locked");
  result = { a: saved({ note: "newer note", revision: 5 }) };
  edits.edit("a", { note: "one!" });
  await saves[1]!.fail("Another text was saved", "replaced");
  expect(edits.view("a")).toMatchObject({ error: "Database locked", conflicts: ["note"] });
  edits.retry();
  await saves[2]!.done(saved({ favorite: true, note: "newer note", revision: 6 }));
  expect(saves.map(({ change }) => change)).toEqual([{ favorite: true }, { note: "one!" }, { favorite: true }]);
  expect(edits.problems.value).toEqual([{ recording: "a", error: "", conflicts: ["note"] }]);
  expect(edits.view("a")).toMatchObject({ favorite: true, note: "one!", saved: false });
  edits.replace("a", "name");
  expect(saves).toHaveLength(3);
  edits.replace("a", "note");
  expect(saves[3]).toMatchObject({ change: { note: "one!" }, before: "newer note" });
});

test("a text that waits for another change doesn't replace a newer one from its answer", async () => {
  const { edits, saves } = start(() => ({ a: saved({ note: "one", name: "x" }) }));
  await edits.load();
  edits.edit("a", { favorite: true });
  edits.edit("a", { note: "mine" });
  edits.edit("a", { name: "y" });
  await saves[0]!.done(saved({ favorite: true, note: "later copy", name: "later name" }));
  expect(saves[1]).toMatchObject({ change: { note: "mine" }, before: "one" });
  // The next text continues the one that is being saved.
  edits.edit("a", { note: "mine 2" });
  await saves[1]!.done(saved({ favorite: true, note: "mine", name: "later name" }));
  expect(saves[2]).toMatchObject({ change: { name: "y" }, before: "x" });
  await saves[2]!.done(saved({ favorite: true, note: "mine", name: "y" }));
  expect(saves[3]).toMatchObject({ change: { note: "mine 2" }, before: "mine" });
});
