<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import { sameTag, useEdits, type EditView } from "./edits";
import Icon from "./Icon.vue";
import ReplayEdits from "./ReplayEdits.vue";
import { chooseReplayFolder, listReplays, moveReplay, replayFolder, resetReplayFolder, type Library } from "./library";
import {
  loadViewer,
  perspective,
  playersIn,
  SAVER_VIEWER,
  saveViewer,
  sessionSummary,
  teammateRecords,
  type MatchPerspective,
  type ResultFilter,
} from "./perspective";
import { explain, type Problem } from "./problems";
import {
  DEFAULT_SORT_DIRECTION,
  formatSortKey,
  parseSortKey,
  search,
  sessions,
  sortRows,
  toRows,
  type Row,
  type SortColumn,
  type SortKey,
} from "./replays";

const { current = null, busy, playing = false, hidden = false } = defineProps<{
  current?: string | null;
  busy: boolean;
  playing?: boolean;
  hidden?: boolean;
}>();
const emit = defineEmits<{ open: [replay: Row]; close: [] }>();

const library = shallowRef<Library | null>(null);
const problem = shallowRef<Problem | null>(null);
const customFolder = ref<string | null>();
const locationError = ref("");
const chooseError = ref("");
const loading = ref(false);
const choosing = ref(false);
const query = ref("");
const mode = ref("");
const size = ref("");
const result = ref<ResultFilter>("");
const initialViewer = loadViewer();
const viewer = ref(initialViewer.id);
const viewerLabel = ref(initialViewer.label);
const teammate = ref("");
const recordsOpen = ref(false);
const favorites = ref(false);
const tag = ref("");
const edits = useEdits();
const layout = ref("Sessions");
const sortKey = ref<SortKey>("played:desc");
const sort = computed(() => parseSortKey(sortKey.value));
const selected = ref<string | null>(null);
const focused = ref<string | null>(null);
const settings = useTemplateRef("settings");
const filters = useTemplateRef("filters");
const recordsDialog = useTemplateRef("recordsDialog");
const unsaved = useTemplateRef("unsaved");
const fileDialog = useTemplateRef("fileDialog");
const nameInput = useTemplateRef("nameInput");
const fileName = ref("");
const renaming = ref(false);
const waitingForSaves = ref(false);
const moving = ref(false);
const fileError = ref("");
const movedTo = ref("");
const resultName = computed(() => /\.replay$/i.test(fileName.value) ? fileName.value : `${fileName.value}.replay`);
const recordsButton = useTemplateRef("recordsButton");
const teammateChip = useTemplateRef("teammateChip");
const settingsButton = useTemplateRef("settingsButton");
const input = useTemplateRef("input");
const list = useTemplateRef("list");
const librarySection = useTemplateRef("librarySection");
const libraryWidth = ref(Infinity);
const visibleColumns = computed(() =>
  libraryWidth.value <= 615 ? 4 : libraryWidth.value <= 768 ? 5 : 6,
);

const rows = computed(() => toRows(library.value?.replays ?? []));
const groups = computed(() => sessions(rows.value));
const viewers = computed(() => playersIn(rows.value));
const missingViewer = computed(() => {
  if (!viewer.value || viewer.value === SAVER_VIEWER) return "";
  if (viewers.value.some((player) => player.id === viewer.value)) return "";
  return viewerLabel.value || "Saved player";
});
const views = computed(() => {
  const map = new Map<string, MatchPerspective>();
  for (const row of rows.value) map.set(row.key, perspective(row, viewer.value));
  return map;
});
const modes = computed(() => new Set(rows.value.map((row) => row.details[1]).filter(Boolean)));
const sizes = computed(() => new Set(rows.value.map((row) => row.teamSize).filter(Boolean)));
const tags = computed(() => {
  const all = new Set(rows.value.flatMap((row) => edits.mark(row.recording).tags));
  return [...all].sort((a, b) => a.localeCompare(b));
});
const active = computed(() =>
  [mode.value, size.value, result.value, favorites.value, tag.value].filter(Boolean));

// The selected replay is found by its stars and notes from before they are edited.
// Otherwise it could disappear while someone is typing.
const kept = shallowRef<{ key: string; view: EditView } | null>(null);
watch([selected, query, favorites, tag, edits.unlisted, library], () => {
  const row = rows.value.find(({ key }) => key === selected.value);
  kept.value = row ? { key: row.key, view: edits.view(row.recording) } : null;
});
function searched(row: Row): EditView {
  return kept.value?.key === row.key ? kept.value.view : edits.view(row.recording);
}
const filtered = computed(() =>
  search(
    rows.value,
    query.value,
    undefined,
    (row) => {
      const { name, tags, note } = searched(row);
      const text = [rowView(row).label || (row.readable ? "Unknown" : ""), name, ...tags, note].join(" ");
      // As it is written, and without punctuation: "game-7" and "7" both find "(game-7)!".
      return `${text} ${text.replace(/[^\p{L}\p{N}\p{M}\s]+/gu, " ")} ${text.replace(/(^|\s)[^\p{L}\p{N}\p{M}\s]+/gu, "$1")}`;
    },
  ).filter((row) => {
    if (favorites.value && !searched(row).favorite) return false;
    if (tag.value && !searched(row).tags.some((other) => sameTag(other, tag.value))) return false;
    return inFilters(row);
  }),
);
/** For the filters that don't need stars, tags or notes. */
function inFilters(row: Row): boolean {
  if (mode.value && row.details[1] !== mode.value) return false;
  if (size.value && row.teamSize !== size.value) return false;
  if (!result.value) return true;
  const { outcome } = rowView(row);
  if (result.value === "Win") return outcome === "win";
  if (result.value === "Loss") return outcome === "loss";
  return row.readable && outcome === null;
}
// Replays that could be missing in the list, because their stars, tags and notes can't be
// read. If that is so for all, there is another message.
const uncertain = computed(() => {
  if (!favorites.value && !tag.value && !query.value.trim()) return [];
  if (edits.unlisted.value.state !== "ready") return [];
  const unknown = rows.value.filter((row) =>
    edits.mark(row.recording).state === "unavailable" && inFilters(row));
  if (!unknown.length) return [];
  const shown = new Set(filtered.value);
  return unknown.filter((row) => !shown.has(row));
});
const records = computed(() =>
  teammateRecords(filtered.value, viewer.value, viewers.value, views.value),
);
const teammateLabel = computed(() =>
  viewers.value.find((player) => player.id === teammate.value)?.label ?? "Player not in folder",
);
const found = computed(() => {
  if (!teammate.value) return filtered.value;
  const record = records.value.find(({ id }) => id === teammate.value);
  return record?.matches ?? [];
});
const TABLE_GROUP_SIZE = 32;
const cards = computed(() => layout.value === "Sessions" && !playing);
const tableMode = computed(() => !cards.value && !playing);
const visible = computed(() => {
  const sortContext = {
    titleOf,
    outcomeOf: (row: Row) => rowView(row).outcome,
  };
  if (layout.value === "Table") {
    if (!found.value.length) return [];
    const sorted = sortRows(found.value, sort.value, sortContext);
    const firstId = String(groups.value[0]?.[0]?.played ?? "unknown");
    const chunks = [];
    for (let i = 0; i < sorted.length; i += TABLE_GROUP_SIZE) {
      chunks.push({
        id: i === 0 ? firstId : `table-${i}`,
        label: "",
        rows: sorted.slice(i, i + TABLE_GROUP_SIZE),
        total: found.value.length,
        record: "",
      });
    }
    return chunks;
  }
  const matches = new Set(found.value);
  const filtered = groups.value
    .map((full) => {
      const chronological = full.filter((row) => matches.has(row));
      if (!chronological.length) return null;
      return {
        id: String(full[0]!.played ?? "unknown"),
        label: sessionLabel(chronological),
        rows: sort.value.column === "played" && sort.value.direction === "desc"
          ? chronological
          : sortRows(chronological, sort.value, sortContext),
        total: full.length,
        record: sessionSummary(full, viewer.value, views.value),
        dated: chronological[0]!.played !== null,
      };
    })
    .filter((group): group is NonNullable<typeof group> => group !== null);
  if (sort.value.column === "played" && sort.value.direction === "asc") {
    const undated = filtered.at(-1)?.dated === false ? filtered.pop() : undefined;
    filtered.reverse();
    if (undated) filtered.push(undated);
  }
  return filtered;
});
const ordered = computed(() => visible.value.flatMap((group) => group.rows));
const details = computed(() => found.value.find((row) => row.key === selected.value));
const detailsView = computed(() => (details.value ? rowView(details.value) : null));
const sideTag = computed(() =>
  !viewer.value ? "" : viewer.value === SAVER_VIEWER ? " · Saver" : " · You",
);
const marked = computed(() => playing ? current : details.value?.key);

function rowView(row: Row): MatchPerspective {
  return views.value.get(row.key) ?? { side: null, outcome: null, label: "" };
}

function scoreTitle(row: Row): string | undefined {
  if (!row.score) return undefined;
  const { side } = rowView(row);
  const blue = `Blue${side === 0 ? sideTag.value : ""} ${row.score.blue}`;
  const orange = `Orange${side === 1 ? sideTag.value : ""} ${row.score.orange}`;
  return row.forfeit ? `Forfeit · ${blue} – ${orange}` : `${blue} – ${orange}`;
}

function matchSummary(row: Row): string[] {
  const { label } = rowView(row);
  return [
    row.teamSize,
    row.duration && `~${row.duration}`,
    label,
    row.forfeit ? "Forfeit" : "",
  ].filter(Boolean);
}

watch(viewer, () => { teammate.value = ""; });
watch([viewer, viewers], () => {
  const currentOption = viewers.value.find((player) => player.id === viewer.value);
  if (currentOption) viewerLabel.value = currentOption.label;
  else if (!viewer.value || viewer.value === SAVER_VIEWER) viewerLabel.value = "";
  saveViewer(viewer.value, viewerLabel.value);
});
const folder = computed(() => {
  const path = library.value?.directory ?? "";
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
});
const count = computed(() => {
  const all = rows.value.length;
  const replays = all === 1 ? "1 replay" : `${all} replays`;
  return found.value.length === all ? replays : `${found.value.length} of ${replays}`;
});

function sessionLabel(chronological: Row[]) {
  const first = chronological.at(-1)!;
  const last = chronological[0]!;
  if (first.played === null) return "Unknown date";
  if (first.day !== last.day) return `${first.details[0]} – ${last.details[0]}`;
  return `${first.day} · ${first.time}${first === last ? "" : ` – ${last.time}`}`;
}

function toggleSort(column: SortColumn) {
  if (column === "result" && !viewer.value) return;
  if (sort.value.column === column) {
    sortKey.value = formatSortKey({
      column,
      direction: sort.value.direction === "asc" ? "desc" : "asc",
    });
  } else {
    sortKey.value = formatSortKey({ column, direction: DEFAULT_SORT_DIRECTION[column] });
  }
}

function ariaSort(column: SortColumn): "ascending" | "descending" | "none" {
  if (sort.value.column !== column) return "none";
  return sort.value.direction === "asc" ? "ascending" : "descending";
}

function sortIcon(column: SortColumn): "sort" | "sortAsc" | "sortDesc" {
  if (sort.value.column !== column) return "sort";
  return sort.value.direction === "asc" ? "sortAsc" : "sortDesc";
}

function clear() {
  query.value = mode.value = size.value = teammate.value = tag.value = "";
  favorites.value = false;
  result.value = "";
}

async function showRecord(id: string) {
  teammate.value = id;
  if (id && !details.value) selected.value = null;
  recordsDialog.value?.close();
  await nextTick();
  (id ? teammateChip.value : recordsButton.value ?? input.value)?.focus();
}

/** The user's own name for it, or else the map. */
function titleOf(row: Row): string {
  return edits.mark(row.recording).name.trim() || row.title;
}

function starLabel(row: Row): string {
  const { state, error, saving } = edits.mark(row.recording);
  if (state === "loading") return "Loading stars...";
  if (state === "unavailable") return `Stars are not available: ${error}`;
  return error ? `Not saved: ${error}` : saving ? "Saving..." : "Favorite";
}

async function toggleStar(row: Row) {
  edits.edit(row.recording, { favorite: !edits.mark(row.recording).favorite });
  await nextTick();
  // With the favorites filter, the row can be gone now.
  if (document.activeElement === document.body) {
    (list.value?.querySelector<HTMLButtonElement>('.replay[tabindex="0"]') ?? input.value)?.focus();
  }
}

/** Saves a tag that is still in its input. */
function leaveInput() {
  const active = document.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) active.blur();
}

/** Saves the last changes. Returns false if the window has to stay open for them. */
let closing = false;
async function mayClose(): Promise<boolean> {
  leaveInput();
  if (moving.value) return false;
  if (waitingForSaves.value) fileDialog.value?.close();
  // The first attempt also waits for what is saved since then, and decides alone. Otherwise
  // one could close the window while the other one asks.
  if (closing) return false;
  closing = true;
  try {
    return await allSaved();
  } finally {
    closing = false;
  }
}

/** Asks the user if something is not saved. */
async function allSaved(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting = true;
  async function saveAll() {
    await edits.idle();
    // Someone can type another tag during that.
    while (waiting && document.activeElement?.matches("input, textarea")) {
      leaveInput();
      await edits.idle();
    }
    return true;
  }
  // The app itself waits 5 seconds for a database that is in use.
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(resolve, 7000, false); });
  const done = await Promise.race([saveAll(), late]);
  waiting = false;
  clearTimeout(timer);
  if (done && !edits.problems.value.length) return true;
  if (!unsaved.value?.open) unsaved.value?.showModal();
  return false;
}

/** The first change that is not saved, and what its button does. */
const failure = computed(() => {
  const all = edits.problems.value;
  const failed = all.find(({ error }) => error);
  if (failed) return { text: failed.error, action: "Try again", run: () => edits.retry() };
  const field = all[0]?.conflicts[0];
  if (!field) return { text: "", action: "Try again", run: () => edits.retry() };
  const { recording } = all[0]!;
  const row = rows.value.find((row) => row.recording === recording);
  // The name can have another writing direction, so it is isolated.
  const title = row ? `\u2068${titleOf(row)}\u2069` : "a replay that is not in the list";
  return {
    text: `The saved ${field} of ${title} changed in the meantime.`,
    action: `Replace saved ${field}`,
    run: () => edits.replace(recording, field),
  };
});

async function retryAndClose() {
  failure.value.run();
  unsaved.value?.close();
  if (await mayClose()) emit("close");
}

const tabStop = computed(() => {
  const keys = ordered.value.map((row) => row.key);
  return [focused.value, marked.value].find((key) => key && keys.includes(key)) ?? keys[0];
});

// Selection and focus only change the groups containing the old and new rows.
function groupState(group: { id: string; label: string; rows: Row[]; total: number; record: string }) {
  const currentKey = marked.value;
  const tabKey = tabStop.value;
  return [group, sortKey.value, visibleColumns.value, viewer.value, cards.value, playing, busy,
    group.rows.find((row) => row.key === currentKey), group.rows.find((row) => row.key === tabKey),
    ...group.rows.map((row) => edits.mark(row.recording))];
}

function restoreFocus() {
  const row = list.value?.querySelector<HTMLButtonElement>('[aria-current="true"]');
  (row ?? input.value)?.focus();
  row?.scrollIntoView({ block: "nearest" });
}

function closeDialogs() {
  if (!moving.value) fileDialog.value?.close();
  settings.value?.close();
  filters.value?.close();
  recordsDialog.value?.close();
  unsaved.value?.close();
}
defineExpose({ restoreFocus, closeDialogs, mayClose });

function moveFocus(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const buttons = [...(list.value?.querySelectorAll<HTMLButtonElement>(".replay") ?? [])];
  // The star is beside the button of its row.
  const at = buttons.findIndex((button) => button.closest("li")?.contains(event.target as Node));
  if (at < 0) return;
  if (event.key === "Enter") {
    if (event.target !== buttons[at]) return;
    event.preventDefault();
    if (!event.repeat) select(ordered.value[at]!, true);
    return;
  }
  const last = buttons.length - 1;
  const moves: Record<string, number> = {
    ArrowUp: Math.max(at - 1, 0),
    ArrowDown: Math.min(at + 1, last),
    Home: 0,
    End: last,
  };
  if (cards.value) {
    moves.ArrowLeft = moves.ArrowUp!;
    moves.ArrowRight = moves.ArrowDown!;
    // A session may end with a partial row, or just one full-width card.
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      moves[event.key] = at;
      const direction = event.key === "ArrowUp" ? -1 : 1;
      const here = buttons[at]!.getBoundingClientRect();
      let distance = Infinity;
      let line: number | undefined;
      for (let i = at + direction; buttons[i]; i += direction) {
        const rect = buttons[i]!.getBoundingClientRect();
        if (Math.abs(rect.top - here.top) < 2) continue;
        line ??= rect.top;
        if (Math.abs(rect.top - line) >= 2) break;
        if (Math.abs(rect.left - here.left) < distance) {
          moves[event.key] = i;
          distance = Math.abs(rect.left - here.left);
        }
      }
    }
  }
  const to = moves[event.key];
  if (typeof to !== "number") return;
  event.preventDefault();
  buttons[to]?.focus();
}

function shortcut(event: KeyboardEvent) {
  if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || hidden ||
      settings.value?.open || filters.value?.open || recordsDialog.value?.open || unsaved.value?.open || fileDialog.value?.open ||
      (event.target as HTMLElement).matches?.("input, textarea")) return;
  event.preventDefault();
  input.value?.focus();
}
let resizeObserver: ResizeObserver | undefined;
onMounted(() => {
  addEventListener("keydown", shortcut);
  if (typeof ResizeObserver !== "undefined" && librarySection.value) {
    resizeObserver = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width && width > 0) libraryWidth.value = width;
    });
    resizeObserver.observe(librarySection.value);
  }
});
onUnmounted(() => {
  removeEventListener("keydown", shortcut);
  resizeObserver?.disconnect();
});

watch([query, mode, size, result, teammate, favorites, tag, sortKey, layout], () => {
  if (list.value) list.value.scrollTop = 0;
}, { flush: "post" });

watch(viewer, () => {
  if (!viewer.value && sort.value.column === "result") sortKey.value = "played:desc";
  if ((result.value || sort.value.column === "result") && list.value) list.value.scrollTop = 0;
}, { flush: "post" });

let loads = 0;
void load();

async function load(destination?: string) {
  // An older list can arrive even after a different folder has loaded.
  const number = ++loads;
  loading.value = true;
  try {
    const newLibrary = await listReplays();
    if (number !== loads) return;
    const restore = list.value?.contains(document.activeElement);
    library.value = newLibrary;
    problem.value = null;
    const annotations = edits.load();
    if (destination) {
      selected.value = rows.value.find((row) => row.path === destination)?.key ?? null;
      focused.value = selected.value;
      void annotations.then(async () => {
        await nextTick();
        if (number === loads && !playing && document.activeElement === document.body) restoreFocus();
      });
    } else if (!rows.value.some((row) => row.key === selected.value)) selected.value = null;
    if (restore) void nextTick(() => {
      if (document.activeElement === document.body) {
        list.value?.querySelector<HTMLButtonElement>('.replay[tabindex="0"]')?.focus();
      }
    });
  } catch (error) {
    if (number !== loads) return;
    const newProblem = explain(error);
    if (newProblem === null) return load(destination);
    library.value = null;
    problem.value = newProblem;
  }
  loading.value = false;
}

let fileTrigger: HTMLButtonElement | null = null;
function fileAction(event: MouseEvent, rename: boolean) {
  if (!details.value || loading.value || waitingForSaves.value || moving.value || closing) return;
  leaveInput();
  fileTrigger = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null;
  renaming.value = rename;
  fileName.value = details.value.file;
  fileError.value = movedTo.value = "";
  fileDialog.value?.showModal();
  if (rename) void nextTick(() => nameInput.value?.select());
  else void moveFile();
}

function restoreFileFocus() {
  if (fileDialog.value?.open) return;
  if (!playing) fileTrigger?.focus();
  fileTrigger = null;
}

async function moveFile() {
  const row = details.value;
  const scan = library.value;
  if (!row || !scan || moving.value || loading.value || waitingForSaves.value || closing) return;
  const name = renaming.value ? resultName.value : null;
  if (name === row.file) return;
  waitingForSaves.value = true;
  fileError.value = "";
  try {
    await edits.idle();
    waitingForSaves.value = false;
    if (!fileDialog.value?.open) return;
    if (edits.problems.value.length || playing || row !== details.value || scan !== library.value) {
      fileDialog.value?.close();
      return;
    }
    moving.value = true;
    const destination = await moveReplay(scan.generation, row.path, name);
    if (destination === null && name !== null && !playing && row === details.value && scan === library.value) {
      nameInput.value?.focus();
      return;
    }
    fileDialog.value?.close();
    if (destination !== null) {
      movedTo.value = destination;
      // Don't keep the modal open, or offer the old path, during a slow rescan.
      library.value = null;
      selected.value = focused.value = null;
      void load(destination);
    }
  } catch (error) {
    fileError.value = String(error);
  } finally {
    moving.value = false;
  }
}

function refresh() {
  if (loading.value) return;
  chooseError.value = "";
  void load();
}

let locationRequest = 0;
async function openSettings() {
  const request = ++locationRequest;
  customFolder.value = undefined;
  locationError.value = "";
  settings.value?.showModal();
  try {
    const path = await replayFolder();
    if (request === locationRequest) customFolder.value = path;
  } catch (error) {
    if (request === locationRequest) locationError.value = String(error);
  }
}

async function changeFolder(change: () => Promise<boolean>) {
  if (choosing.value) return;
  choosing.value = true;
  chooseError.value = "";
  try {
    if (await change()) {
      movedTo.value = "";
      library.value = null;
      problem.value = null;
      selected.value = focused.value = null;
      clear();
      void load();
      if (settings.value?.open) {
        settings.value.close();
        await nextTick();
        settingsButton.value?.focus();
      }
    }
  } catch (error) {
    chooseError.value = String(error);
  } finally {
    choosing.value = false;
  }
}

function select(row: Row, playNow = playing) {
  if (busy || (playing && !row.readable)) return;
  selected.value = row.key;
  if (playNow && row.readable) emit("open", row);
}

// Showing details can move another card or the pane under a stationary pointer.
// A changed target can also restart the webview's native click count at one.
let firstClick: { row: Row; x: number; y: number; time: number } | undefined;

function clickRow(row: Row, event: MouseEvent) {
  if (row.readable && !playing && !busy && !details.value && event.detail === 1) {
    firstClick = { row, x: event.clientX, y: event.clientY, time: event.timeStamp };
  }
  select(row, playing || (event.detail === 2 && details.value === row));
}

function followClick(event: MouseEvent) {
  const first = firstClick;
  firstClick = undefined;
  if (!first || playing || !event.detail || first.row !== details.value) return;
  if (event.detail !== 2 && event.timeStamp - first.time > 500) return;
  if (Math.hypot(event.clientX - first.x, event.clientY - first.y) > 5) return;
  event.preventDefault();
  event.stopPropagation();
  select(first.row, true);
}
</script>

<template>
  <header>
    <slot name="navigation" />
    <label v-show="!hidden" class="search">
      <Icon name="search" />
      <input ref="input" v-model="query" type="search" placeholder="Search maps, players, replays…"
        aria-label="Search by replay, player, map, date, mode, size, length, result, tag or note"
        autocomplete="off" spellcheck="false" />
      <kbd>/</kbd>
    </label>
    <slot name="actions" />
    <button ref="settingsButton" tabindex="0" class="settings" @click="openSettings">
      <Icon name="settings" /> Settings
    </button>
  </header>
  <div class="workspace" :class="{ playing }" @click.capture="followClick">
    <section v-show="!hidden" ref="librarySection" class="library" aria-label="Replay library">
      <div class="toolbar">
        <h1>Library <small v-if="library">{{ found.length }}</small></h1>
        <template v-if="rows.length && !playing">
          <div class="switch">
            <button v-for="view in ['Sessions', 'Table']" :key="view" tabindex="0"
              :aria-pressed="layout === view" @click="layout = view">
              <Icon :name="view === 'Table' ? 'table' : 'sessions'" />{{ view }}
            </button>
          </div>
          <button tabindex="0" class="star" aria-label="Favorites only" title="Favorites only"
            :aria-pressed="favorites" @click="favorites = !favorites"><Icon name="star" :solid="favorites" /></button>
          <button tabindex="0" class="filter" @click="filters?.showModal()">
            <Icon name="filter" /> Filters {{ active.length || "" }}
          </button>
          <select v-model="sortKey" aria-label="Sort by">
            <option value="played:desc">Newest</option>
            <option value="played:asc">Oldest</option>
            <option value="replay:asc">Replay A–Z</option>
            <option value="replay:desc">Replay Z–A</option>
            <option value="result:desc" :disabled="!viewer">Wins first</option>
            <option value="result:asc" :disabled="!viewer">Losses first</option>
            <option value="length:desc">Longest</option>
            <option value="length:asc">Shortest</option>
          </select>
        </template>
        <button class="refresh" tabindex="0" :aria-disabled="loading" @click="refresh">Refresh</button>
      </div>
      <div v-if="rows.length && !playing" class="perspective">
        <label>Viewing as
          <select v-model="viewer" aria-label="Viewing as"
            :aria-describedby="!viewer || viewer === SAVER_VIEWER ? 'viewer-hint' : undefined">
            <option value="">No player</option>
            <option value="saver">Replay saver</option>
            <option v-if="missingViewer" :value="viewer">{{ missingViewer }} (not in folder)</option>
            <option v-for="player in viewers" :key="player.id" :value="player.id">{{ player.label }}</option>
          </select>
        </label>
        <span v-if="!viewer" id="viewer-hint" class="hint">Choose a player to see results and teammate records.</span>
        <span v-else-if="viewer === SAVER_VIEWER" id="viewer-hint" class="hint">Showing the result for who saved each replay.</span>
        <template v-else>
          <button ref="recordsButton" tabindex="0" aria-haspopup="dialog"
            @click="recordsOpen = true; recordsDialog?.showModal()">Teammate records</button>
          <div v-if="!teammate" class="leaders" role="group" aria-label="Teammate records for these results">
            <button v-for="record in records.slice(0, 3)" :key="record.id" tabindex="0"
              :title="record.label" :aria-label="`Games with ${record.label}: ${record.wins} won, ${record.losses} lost`"
              @click="showRecord(record.id)">
              <bdi>{{ record.label }}</bdi>
              <span class="win">{{ record.wins }}W</span><span class="loss">{{ record.losses }}L</span>
            </button>
          </div>
        </template>
      </div>
      <div v-if="active.length || query || teammate" class="chips">
        <button v-if="teammate" ref="teammateChip" tabindex="0" :title="teammateLabel"
          :aria-label="`Remove filter: decided games with ${teammateLabel}`" @click="showRecord('')">
          With <bdi>{{ teammateLabel }}</bdi> · decided games <Icon name="close" />
        </button>
        <button v-if="favorites" tabindex="0" @click="favorites = false">Favorites<Icon name="close" /></button>
        <button v-if="tag" tabindex="0" @click="tag = ''">Tag: <bdi>{{ tag }}</bdi><Icon name="close" /></button>
        <button v-if="mode" tabindex="0" @click="mode = ''"><bdi>{{ mode }}</bdi><Icon name="close" /></button>
        <button v-if="size" tabindex="0" @click="size = ''">{{ size }}<Icon name="close" /></button>
        <button v-if="result" tabindex="0" @click="result = ''">Result: {{ result }}<Icon name="close" /></button>
        <button tabindex="0" @click="clear">Clear all</button>
      </div>
      <div v-if="movedTo" class="notice moved" role="status">
        <p>File moved to <bdi>{{ movedTo }}</bdi></p>
        <button tabindex="0" @click="movedTo = ''">Dismiss</button>
      </div>
      <div v-if="edits.problems.value.length" class="notice" role="alert">
        <p>Changes to {{ edits.problems.value.length === 1 ? "1 replay" : `${edits.problems.value.length} replays` }}
          are not saved. {{ failure.text }}</p>
        <button tabindex="0" @click="failure.run()">{{ failure.action }}</button>
        <button tabindex="0" @click="edits.discard()">Discard</button>
      </div>
      <div v-else-if="rows.length && edits.unlisted.value.state === 'unavailable'" class="notice" role="alert">
        <p>Stars and notes are not available. {{ edits.unlisted.value.error }}</p>
        <button tabindex="0" @click="edits.load()">Try again</button>
      </div>
      <div v-if="uncertain.length" class="notice" role="alert">
        <p>{{ uncertain.length === 1 ? "1 replay" : `${uncertain.length} replays` }} could be missing here, because
          the stars, tags and notes can't be read. {{ edits.mark(uncertain[0]!.recording).error }}</p>
        <button tabindex="0" @click="edits.load()">Try again</button>
      </div>
      <ul v-if="found.length" ref="list" :class="{ cards, table: tableMode }"
        :role="tableMode ? 'table' : 'list'" :aria-label="tableMode ? 'Replays' : undefined"
        @keydown="moveFocus">
        <li v-if="tableMode" class="fields headings" role="row">
          <span role="columnheader" :aria-sort="ariaSort('played')">
            <button type="button" class="sort-heading" tabindex="0" @click="toggleSort('played')">
              <span>Played</span><Icon :name="sortIcon('played')" />
            </button>
          </span>
          <span role="columnheader" :aria-sort="ariaSort('replay')">
            <button type="button" class="sort-heading" tabindex="0" @click="toggleSort('replay')">
              <span>Replay</span><Icon :name="sortIcon('replay')" />
            </button>
          </span>
          <span class="roster" role="columnheader">Players</span>
          <span role="columnheader" :aria-sort="viewer ? ariaSort('result') : undefined">
            <button type="button" class="sort-heading" tabindex="0"
              :aria-disabled="!viewer"
              :title="!viewer ? 'Choose a player under Viewing as to sort by result' : undefined"
              @click="toggleSort('result')">
              <span>Result</span><Icon :name="sortIcon('result')" />
            </button>
          </span>
          <span role="columnheader">Score (B–O)</span>
          <span class="duration" role="columnheader" :aria-sort="ariaSort('length')">
            <button type="button" class="sort-heading" tabindex="0" @click="toggleSort('length')">
              <span>Length</span><Icon :name="sortIcon('length')" />
            </button>
          </span>
          <span class="hidden" role="columnheader">Favorite</span>
        </li>
        <template v-for="group in visible" :key="group.id" v-memo="groupState(group)">
          <li v-if="cards" class="session" role="presentation">
            <h2>{{ group.label }}</h2>
            <span class="tally">
              <strong v-if="group.record" class="record">{{ group.record }}</strong>
              <small>
                {{
                  group.rows.length < group.total
                    ? `${group.rows.length} of ${group.total} replays`
                    : `${group.rows.length} ${group.rows.length === 1 ? "replay" : "replays"}`
                }}
              </small>
            </span>
          </li>
          <li v-for="row in group.rows" :key="row.key" :class="{ single: cards && group.rows.length === 1 }"
            :role="tableMode ? 'row' : undefined">
            <div class="row-cell" :role="tableMode ? 'cell' : undefined"
              :aria-colspan="tableMode ? visibleColumns : undefined">
              <button class="fields replay" :tabindex="row.key === tabStop ? 0 : -1"
                :class="{ unreadable: !row.readable }"
                :aria-current="row.key === marked" :aria-disabled="busy || (playing && !row.readable)"
                :title="row.name ? `${row.name}\n${row.file}` : row.file"
                @focus="focused = row.key" @click="clickRow(row, $event)">
                <span class="date"><strong>{{ row.day }}</strong><small>{{ row.time }}</small></span>
                <span class="map">
                  <strong class="title"><bdi>{{ titleOf(row) }}</bdi></strong>
                  <small>
                    <template v-if="titleOf(row) !== row.title"><bdi>{{ row.title }}</bdi> · </template>
                    <bdi>{{ row.readable ? row.details[1] : row.details[0] }}</bdi>
                    {{ row.teamSize }}<template v-if="row.name && (row.details[1] || row.teamSize)"> · </template>
                    <bdi v-if="row.name">{{ row.name }}</bdi>
                  </small>
                </span>
                <span class="roster" :title="row.teams.map(team => `${team.label}: ${team.names.join(', ')}`).join('\n')">
                  <template v-for="(team, index) in row.teams" :key="team.label">
                    <span v-if="index" aria-hidden="true"> / </span>
                    <span class="hidden">{{ team.label }} </span>
                    <span :class="{ blue: team.label === 'Blue', orange: team.label === 'Orange' }">
                      <template v-for="(player, i) in team.names" :key="i">
                        <template v-if="i">, </template><bdi>{{ player }}</bdi>
                      </template>
                    </span>
                  </template>
                </span>
                <span class="result" :class="rowView(row).outcome ?? ''">
                  {{ rowView(row).label || (row.readable ? "Unknown" : "File error") }}
                </span>
                <span class="score" :title="scoreTitle(row)">
                  <small v-if="row.forfeit" class="ff" title="Forfeit">FF</small>
                  <template v-if="row.score">
                    <span class="blue" :class="{ mine: rowView(row).side === 0 }">
                      <abbr class="team" aria-hidden="true">B</abbr>
                      <span class="hidden">Blue{{ rowView(row).side === 0 ? sideTag : "" }} </span>
                      {{ row.score.blue }}
                    </span>
                    <span class="sep" aria-hidden="true">–</span>
                    <span class="orange" :class="{ mine: rowView(row).side === 1 }">
                      <abbr class="team" aria-hidden="true">O</abbr>
                      <span class="hidden">Orange{{ rowView(row).side === 1 ? sideTag : "" }} </span>
                      {{ row.score.orange }}
                    </span>
                  </template>
                  <template v-else>—</template>
                </span>
                <span class="duration">{{ row.duration ? `~${row.duration}` : "—" }}</span>
              </button>
            </div>
            <div v-if="tableMode || (row.recording && !playing)" class="star-cell" :role="tableMode ? 'cell' : undefined">
              <button v-if="row.recording && !playing" class="star" :tabindex="row.key === tabStop ? 0 : -1"
                :class="{ failed: edits.mark(row.recording).error }" :title="starLabel(row)"
                :aria-label="`${starLabel(row)}: ${titleOf(row)}`"
                :aria-pressed="edits.mark(row.recording).favorite" :aria-busy="edits.mark(row.recording).saving"
                :aria-disabled="edits.mark(row.recording).state !== 'ready'" @click="toggleStar(row)">
                <Icon name="star" :solid="edits.mark(row.recording).favorite" />
              </button>
            </div>
          </li>
        </template>
      </ul>
      <div v-else-if="problem" class="message" role="alert">
        <h2>{{ problem.title }}</h2>
        <p>{{ problem.message }}</p>
        <button v-if="problem.folder" class="primary" tabindex="0" @click="openSettings">Open Settings</button>
        <button tabindex="0" :aria-disabled="loading" @click="refresh">Retry</button>
      </div>
      <div v-else-if="library && !rows.length" class="message">
        <h2>No replays here</h2>
        <p>This folder has no replay files. Choose another one, or refresh after saving a replay.</p>
        <button tabindex="0" @click="openSettings">Open Settings</button>
      </div>
      <div v-else-if="library" class="message">
        <h2>{{ (favorites || tag) && edits.unlisted.value.state === "loading" ? "Loading stars and tags..." : "Nothing found" }}</h2>
        <p v-if="(favorites || tag) && edits.unlisted.value.state === 'unavailable'">
          Stars and tags are not available, so Skybox can't filter by them.
        </p>
        <p v-else-if="!viewer && (result === 'Win' || result === 'Loss')">
          Choose a player under Viewing as to filter by wins or losses.
        </p>
        <p v-else>No {{ uncertain.length ? "other " : "" }}replay matches this search and filters.</p>
        <button tabindex="0" @click="clear">Clear all</button>
      </div>
      <footer>
        <p class="status" role="status">
          <template v-if="loading">Loading replays...</template>
          <span v-else-if="library" :title="library.directory">{{ count }} in <bdi>{{ folder }}</bdi></span>
        </p>
        <slot v-if="!playing" name="version" />
      </footer>
    </section>
    <aside v-if="details && !playing" :key="details.key" aria-label="Replay details">
      <button class="close" tabindex="0" aria-label="Close details" @click="selected = null; restoreFocus()">
        <Icon name="close" />
      </button>
      <button v-if="details.recording" class="star" tabindex="0" :title="starLabel(details)"
        :class="{ failed: edits.mark(details.recording).error }"
        :aria-label="`${starLabel(details)}: ${titleOf(details)}`"
        :aria-pressed="edits.mark(details.recording).favorite" :aria-busy="edits.mark(details.recording).saving"
        :aria-disabled="edits.mark(details.recording).state !== 'ready'" @click="toggleStar(details)">
        <Icon name="star" :solid="edits.mark(details.recording).favorite" />
      </button>
      <h2><bdi>{{ titleOf(details) }}</bdi></h2>
      <p v-if="titleOf(details) !== details.title"><bdi>{{ details.title }}</bdi></p>
      <p v-if="details.name"><bdi>{{ details.name }}</bdi></p>
      <p>{{ details.details.join(" · ") }}</p>
      <p v-if="details.error">{{ details.error }}</p>
      <div v-if="details.score" class="stadium">
        <div :class="{ mine: detailsView?.side === 0 }"><span>Blue{{ detailsView?.side === 0 ? sideTag : "" }}</span>{{ details.score.blue }}</div>
        <div :class="{ mine: detailsView?.side === 1 }"><span>Orange{{ detailsView?.side === 1 ? sideTag : "" }}</span>{{ details.score.orange }}</div>
      </div>
      <p v-if="matchSummary(details).length">{{ matchSummary(details).join(" · ") }}</p>
      <button class="primary" tabindex="0" :disabled="busy || !details.readable" @click="select(details, true)">
        <Icon name="play" /> Play replay
      </button>
      <ReplayEdits v-if="details.readable" :key="details.recording ?? ''" :edits="edits"
        :recording="details.recording" :name="details.title" :known="tags" />
      <section v-for="team in details.teams" :key="team.label">
        <h3>{{ team.label }}</h3>
        <p v-for="(player, i) in team.players" :key="i">
          <bdi>{{ player.label }}</bdi>{{ team.team !== null && player.id === viewer && detailsView?.side === team.team ? " · You" : "" }}
        </p>
      </section>
      <p v-if="details.savedBy" class="saved-by">Saved by <bdi>{{ details.savedBy }}</bdi></p>
      <section>
        <h3>File</h3>
        <p><bdi>{{ details.file }}</bdi></p>
        <div class="file-actions">
          <button tabindex="0" :disabled="busy || loading" :aria-disabled="busy || loading || waitingForSaves"
            @click="fileAction($event, true)">Rename file...</button>
          <button tabindex="0" :disabled="busy || loading" :aria-disabled="busy || loading || waitingForSaves"
            @click="fileAction($event, false)">Move to folder...</button>
        </div>
      </section>
    </aside>
    <slot />
  </div>
  <dialog ref="settings" class="library-settings" aria-labelledby="settings-title" @close="chooseError = ''">
    <h2 id="settings-title">Settings</h2>
    <h3>Replay library</h3>
    <p v-if="locationError" class="error" role="alert">{{ locationError }}</p>
    <div v-else class="location" aria-live="polite">
      <template v-if="customFolder !== undefined">
        <strong>{{ customFolder === null ? "Automatic location" : "Custom folder" }}</strong>
        <bdi v-if="customFolder || library">{{ customFolder ?? library?.directory }}</bdi>
        <span v-if="problem">{{ problem.title }}</span>
        <span v-else-if="!library">Loading replays...</span>
      </template>
      <span v-else>Checking location...</span>
    </div>
    <p>This only changes where Skybox looks for replays. It does not move files or change where Rocket League saves them.</p>
    <p v-if="chooseError" class="error" role="alert">{{ chooseError }}</p>
    <div class="buttons">
      <button tabindex="0" @click="settings?.close()">Cancel</button>
      <button v-if="customFolder || locationError" class="automatic" tabindex="0" :aria-disabled="choosing"
        @click="changeFolder(resetReplayFolder)">Use automatic location</button>
      <button class="primary choose" tabindex="0" :aria-disabled="choosing"
        @click="changeFolder(chooseReplayFolder)">Choose folder...</button>
    </div>
  </dialog>
  <dialog ref="fileDialog" class="file-dialog" aria-labelledby="file-title"
    @cancel="moving && $event.preventDefault()" @close="restoreFileFocus">
    <h2 id="file-title">{{ renaming ? "Rename file" : "Move to folder" }}</h2>
    <p><bdi>{{ details?.file }}</bdi></p>
    <form @submit.prevent="moveFile">
      <template v-if="renaming">
        <label>New filename
          <input ref="nameInput" v-model="fileName" autocomplete="off" dir="auto" :readonly="moving || waitingForSaves" />
        </label>
        <p>Save as <bdi>{{ resultName }}</bdi></p>
      </template>
      <p v-if="fileError" class="error" role="alert">{{ fileError }}</p>
      <p v-if="waitingForSaves" role="status">Waiting for changes to save...</p>
      <p v-else-if="moving" role="status">Waiting for confirmation...</p>
      <div class="buttons">
        <button type="button" tabindex="0" :disabled="moving" @click="fileDialog?.close()">Cancel</button>
        <button class="primary" tabindex="0" :disabled="moving || waitingForSaves || (renaming && (!fileName.trim() || resultName === details?.file))">
          {{ renaming ? "Review rename..." : "Choose folder..." }}
        </button>
      </div>
    </form>
  </dialog>
  <dialog ref="recordsDialog" aria-labelledby="records-title" @close="recordsOpen = false">
    <button class="close" tabindex="0" aria-label="Close teammate records" @click="recordsDialog?.close()">
      <Icon name="close" />
    </button>
    <h2 id="records-title">Teammate records</h2>
    <div v-if="recordsOpen" class="records">
      <p>Viewing as <strong><bdi>{{ viewerLabel || missingViewer }}</bdi></strong> ·
        {{ filtered.length }} {{ filtered.length === 1 ? "replay" : "replays" }} before teammate filtering</p>
      <p>Choose a teammate to see only the wins and losses you shared.</p>
      <button v-for="record in records" :key="record.id" tabindex="0" @click="showRecord(record.id)">
        <bdi>{{ record.label }}</bdi>
        <span class="win">{{ record.wins }} {{ record.wins === 1 ? "win" : "wins" }}</span>
        <span class="loss">{{ record.losses }} {{ record.losses === 1 ? "loss" : "losses" }}</span>
      </button>
      <p v-if="!records.length">No teammate results for this player and these filters.</p>
    </div>
  </dialog>
  <dialog ref="unsaved" aria-labelledby="unsaved-title">
    <h2 id="unsaved-title">Some changes are not saved</h2>
    <p v-if="edits.problems.value.length" class="error">{{ failure.text }}</p>
    <p v-else>Skybox is still saving your last changes.</p>
    <p>If you close Skybox now, these changes are lost.</p>
    <div class="buttons">
      <button tabindex="0" @click="unsaved?.close()">Keep open</button>
      <button tabindex="0" class="discard" @click="unsaved?.close(); emit('close')">Close anyway</button>
      <button tabindex="0" class="primary" @click="retryAndClose">{{ failure.action }}</button>
    </div>
  </dialog>
  <dialog ref="filters" aria-labelledby="filters-title">
    <h2 id="filters-title">Filters</h2>
    <label>Mode<select v-model="mode"><option value="">Any</option>
      <option v-for="item in modes" :key="item" :value="item">{{ item }}</option>
    </select></label>
    <label>Team size<select v-model="size"><option value="">Any</option>
      <option v-for="item in sizes" :key="item">{{ item }}</option>
    </select></label>
    <label>Result<select v-model="result" aria-label="Result"><option value="">Any</option>
      <option value="Win">Win</option>
      <option value="Loss">Loss</option>
      <option value="Unknown">Unknown</option>
    </select></label>
    <label>Favorites<select v-model="favorites" aria-label="Favorites"><option :value="false">Any</option>
      <option :value="true">Favorites only</option>
    </select></label>
    <label v-if="tags.length || tag">Tag<select v-model="tag" aria-label="Tag"><option value="">Any</option>
      <option v-if="tag && !tags.includes(tag)" :value="tag">{{ tag }}</option>
      <option v-for="item in tags" :key="item" :value="item">{{ item }}</option>
    </select></label>
    <p v-if="!viewer && (result === 'Win' || result === 'Loss')">
      Choose a player under Viewing as to match wins or losses.
    </p>
    <div class="buttons">
      <button tabindex="0" @click="clear">Clear all</button>
      <button tabindex="0" class="primary" @click="filters?.close()">
        Show {{ found.length }} {{ found.length === 1 ? "replay" : "replays" }}
      </button>
    </div>
  </dialog>
</template>
