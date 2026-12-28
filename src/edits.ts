// Saves stars, notes, names and tags while they are edited. Only what the app has confirmed
// counts as saved, and a text that could not be saved stays until the user decides.
import { computed, shallowReactive, shallowRef } from "vue";
import {
  editRecording,
  listEdits,
  type Edit,
  type RecordingError,
  type SavedEdits,
} from "./recordings";

/** What the window shows for a recording. It is replaced, never changed. */
export interface EditView {
  /**
   * With `loading` and `unavailable`, it is not known what is saved. With `none`, the
   * recording can't be recognized, so nothing can be saved for it.
   */
  state: "ready" | "loading" | "unavailable" | "none";
  /** With changes that are not saved yet. A star or tag that failed is as it was before. */
  favorite: boolean;
  name: string;
  note: string;
  tags: string[];
  saving: boolean;
  /** Whether something was saved since the start, and nothing is waiting. */
  saved: boolean;
  /** Why it is unavailable, or why a change was not saved. */
  error: string;
  /** Texts that are not saved because the saved one changed. Only `replace` saves them. */
  conflicts: TextField[];
}

export type TextField = "name" | "note";

/** What could not be saved for a recording. */
export interface Unsaved extends Pick<EditView, "error" | "conflicts"> {
  recording: string;
}

/**
 * What a row of the list shows. It stays the same object while only the note changes, so
 * that typing doesn't draw thousands of rows again.
 */
export interface Mark extends Pick<EditView, "state" | "favorite" | "name" | "tags" | "error" | "conflicts"> {
  /** Whether the star is being saved. */
  saving: boolean;
}

/** A change that is not saved yet. */
interface Pending {
  change: Edit;
  /**
   * For a note or name, the saved text that the user started from. A list or another change
   * can bring a newer one, which this text must not replace without asking.
   */
  before: string | undefined;
  /** Why it failed. Then it waits for the user. */
  error: string | null;
  /** Whether it failed because another text was saved. Only `replace` does that. */
  replaced?: boolean;
}

interface Entry {
  /** What the app confirmed last. It stays if that can't be read again. */
  confirmed: SavedEdits;
  /** By what they change, so that only the last text is saved. */
  pending: Map<string, Pending>;
  current: Pending | null;
  running: Promise<void> | null;
  savedNow: boolean;
  /** Why the app could not say what is saved. */
  unavailable: string;
}

const NOTHING: SavedEdits = { favorite: false, note: "", name: "", tags: [], revision: 0 };
const EMPTY: EditView = {
  state: "ready", favorite: false, name: "", note: "", tags: [], saving: false, saved: false, error: "",
  conflicts: [],
};
const NONE: EditView = { ...EMPTY, state: "none" };
const LOADING: EditView = { ...EMPTY, state: "loading" };

export function useEdits() {
  const entries = new Map<string, Entry>();
  const views = shallowReactive(new Map<string, EditView>());
  const marks = shallowReactive(new Map<string, Mark>());
  /** For recordings without an entry. */
  const others = shallowRef(LOADING);
  /** Recordings that were saved while a list was read, which can be older than that. */
  const newer = new Set<string>();
  let loads = 0;

  function view(key: string | null): EditView {
    return key === null ? NONE : (views.get(key) ?? others.value);
  }

  function mark(key: string | null): Mark {
    return key === null ? NONE : (marks.get(key) ?? others.value);
  }

  function publish(key: string, entry: Entry) {
    const view = show(entry);
    views.set(key, view);
    const { state, favorite, name, tags, error, conflicts } = view;
    const star = entry.pending.get("favorite");
    const saving = star?.error === null || (entry.current !== null && "favorite" in entry.current.change);
    const next = { state, favorite, name, tags, error, conflicts, saving };
    if (JSON.stringify(next) !== JSON.stringify(marks.get(key))) marks.set(key, next);
  }

  /** Reads what is saved for the current list. Call it after every new list. */
  async function load() {
    const number = ++loads;
    others.value = LOADING;
    // A file without an ID has a new key now. What is saved with the old one must be
    // on the disk before this reads it.
    await idle();
    if (number !== loads) return;
    newer.clear();
    let found: Awaited<ReturnType<typeof listEdits>>;
    try {
      found = await listEdits([...entries].filter(([, { pending }]) => pending.size).map(([key]) => key));
    } catch (error) {
      // After `outdated`, a newer list calls this again.
      if (number !== loads || (error as RecordingError | null)?.kind === "outdated") return;
      const message = explain(error);
      others.value = { ...EMPTY, state: "unavailable", error: message };
      for (const [key, entry] of entries) {
        if (newer.has(key)) continue;
        entry.unavailable = message;
        publish(key, entry);
      }
      return;
    }
    if (number !== loads) return;
    const { edits: result, moved } = found;
    for (const [from, to] of Object.entries(moved)) move(from, to);
    for (const [key, entry] of entries) {
      if (key in result || newer.has(key)) continue;
      if (entry.pending.size || entry.current) {
        // What was confirmed last stays. If it is not that anymore, the text is not replaced.
        entry.unavailable = "";
        publish(key, entry);
      } else {
        entries.delete(key);
        views.delete(key);
        marks.delete(key);
      }
    }
    for (const [key, saved] of Object.entries(result)) {
      if (newer.has(key)) continue;
      const entry = entries.get(key) ?? add(key);
      if (!("error" in saved)) entry.confirmed = saved;
      entry.unavailable = "error" in saved ? saved.error : "";
      publish(key, entry);
    }
    others.value = EMPTY;
  }

  /** Brings what is not saved to the new key of the recording, where it can be edited. */
  function move(from: string, to: string) {
    const entry = entries.get(from);
    // While it is being saved, it stays. If that fails, the next list moves it.
    if (!entry || entry.running) return;
    let target = entries.get(to);
    if (!target) {
      target = add(to);
      // It is the same recording. If what is saved can't be read now, this is still known.
      target.confirmed = entry.confirmed;
    }
    // With copies of a file, both can have a draft. Then this one keeps its own.
    if ([...entry.pending.keys()].some((slot) => target.pending.has(slot))) return;
    for (const [slot, pending] of entry.pending) target.pending.set(slot, pending);
    publish(to, target);
    entries.delete(from);
    views.delete(from);
    marks.delete(from);
  }

  function add(key: string): Entry {
    const entry: Entry = {
      confirmed: NOTHING, pending: new Map(), current: null, running: null, savedNow: false, unavailable: "",
    };
    entries.set(key, entry);
    return entry;
  }

  /** Shows the change at once, and starts to save it. */
  function edit(key: string | null, change: Edit) {
    if (key === null || view(key).state !== "ready") return;
    const entry = entries.get(key) ?? add(key);
    const slot = slotOf(change);
    const last = entry.pending.get(slot);
    if (last?.replaced) {
      entry.pending.set(slot, { ...last, change });
      publish(key, entry);
      return;
    }
    const current = entry.current && slotOf(entry.current.change) === slot ? entry.current : null;
    // It continues the text that is not saved yet, if there is one.
    const { before } = last ?? current ?? { before: textOf(entry.confirmed, change) };
    // To the end, so that changes are saved in the order in which they were made.
    entry.pending.delete(slot);
    entry.pending.set(slot, { change, before, error: null });
    save(key, entry);
  }

  function save(key: string, entry: Entry) {
    entry.running ??= run(key, entry);
    publish(key, entry);
  }

  /** One at a time, because the app can save two at once in any order. */
  async function run(key: string, entry: Entry) {
    for (;;) {
      const next = [...entry.pending].find(([, { error }]) => error === null);
      if (next === undefined) {
        // At once, so that an edit right after this starts to save again.
        entry.running = null;
        return;
      }
      const [slot, current] = next;
      const { change, before } = current;
      entry.pending.delete(slot);
      entry.current = current;
      publish(key, entry);
      try {
        entry.confirmed = await editRecording(key, change, before);
        const newest = entry.pending.get(slot);
        if (newest) newest.before = textOf(entry.confirmed, change);
        entry.unavailable = "";
        entry.savedNow = true;
        newer.add(key);
      } catch (error) {
        const replaced = (error as RecordingError | null)?.kind === "replaced";
        // A newer change of the same thing is tried instead.
        if (!entry.pending.has(slot)) {
          entry.pending.set(slot, { change, before, error: explain(error), replaced });
        }
        // Reads the other text, so that replacing or discarding is about that one. This
        // waits for the end of `run`.
        if (replaced) void load();
      }
      entry.current = null;
      publish(key, entry);
    }
  }

  /**
   * Tries again what failed, for one recording or for all. It never replaces a text that
   * changed, because the user may only know about another error.
   */
  function retry(only?: string | null) {
    for (const [key, entry] of entries) {
      if (only !== undefined && key !== only) continue;
      const failed = [...entry.pending].filter(([, { error, replaced }]) => error !== null && !replaced);
      for (const [slot, { change, before }] of failed) entry.pending.set(slot, { change, before, error: null });
      if (failed.length) save(key, entry);
    }
  }

  /** Saves the user's text over the other one, after the user agreed to that. */
  function replace(key: string | null, field: TextField) {
    const entry = key === null ? undefined : entries.get(key);
    const pending = entry?.pending.get(field);
    if (key === null || !entry || !pending?.replaced) return;
    const { change } = pending;
    entry.pending.set(field, { change, before: textOf(entry.confirmed, change), error: null });
    save(key, entry);
  }

  /** Gives up what failed. What was saved before stays. */
  function discard() {
    for (const [key, entry] of entries) {
      const failed = [...entry.pending].filter(([, { error }]) => error !== null);
      for (const [slot] of failed) entry.pending.delete(slot);
      if (failed.length) publish(key, entry);
    }
  }

  /** Waits until nothing is being saved. What failed can still be there. */
  async function idle() {
    for (;;) {
      const running = [...entries.values()].flatMap(({ running }) => running ?? []);
      if (!running.length) return;
      await Promise.all(running);
    }
  }

  /** What could not be saved, also for replays that are not in the list anymore. */
  const problems = computed((): Unsaved[] =>
    [...marks].filter(([, { state, error, conflicts }]) => state === "ready" && (error || conflicts.length))
      .map(([recording, { error, conflicts }]) => ({ recording, error, conflicts })),
  );

  return { view, mark, load, edit, retry, replace, discard, idle, problems, unlisted: others };
}

export type Edits = ReturnType<typeof useEdits>;

function show(entry: Entry): EditView {
  const { confirmed, pending, current, savedNow, unavailable } = entry;
  const failure = [...pending.values()].find(({ error, replaced }) => error !== null && !replaced)?.error ?? "";
  const conflicts = (["name", "note"] as const).filter((field) => pending.get(field)?.replaced);
  if (unavailable && !pending.size && !current) {
    return { ...EMPTY, state: "unavailable", error: unavailable };
  }
  const { favorite, name, note, tags } = confirmed;
  const view = { favorite, name, note, tags: [...tags] };
  const waiting = [...pending.values()];
  if (current) apply(view, current.change);
  for (const { change, error } of waiting) {
    // A text is the user's work, so it stays. A star or tag shows what is really saved.
    if (error === null || "note" in change || "name" in change) apply(view, change);
  }
  const saving = current !== null || waiting.some(({ error }) => error === null);
  const saved = savedNow && !saving && !failure && !conflicts.length;
  return { ...view, state: "ready", saving, saved, error: failure, conflicts };
}

function apply(view: Pick<EditView, "favorite" | "name" | "note" | "tags">, change: Edit) {
  if ("favorite" in change) view.favorite = change.favorite;
  else if ("name" in change) view.name = change.name;
  else if ("note" in change) view.note = change.note;
  else {
    const tag = "addTag" in change ? change.addTag : change.removeTag;
    const at = view.tags.findIndex((other) => sameTag(other, tag));
    if ("removeTag" in change) {
      if (at >= 0) view.tags.splice(at, 1);
    } else if (at < 0) view.tags.push(tag);
  }
}

/** What is saved in place of this note or name. */
function textOf(saved: SavedEdits, change: Edit): string | undefined {
  return "note" in change ? saved.note : "name" in change ? saved.name : undefined;
}

function slotOf(change: Edit): string {
  if ("addTag" in change) return `tag ${withoutCase(change.addTag)}`;
  if ("removeTag" in change) return `tag ${withoutCase(change.removeTag)}`;
  return Object.keys(change)[0]!;
}

export function sameTag(a: string, b: string): boolean {
  return withoutCase(a) === withoutCase(b);
}

/** As the app compares tags. */
function withoutCase(tag: string): string {
  return tag.toLowerCase().toUpperCase();
}

function explain(error: unknown): string {
  return (error as RecordingError | null)?.message ?? String(error);
}
