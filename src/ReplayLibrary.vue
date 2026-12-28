<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import Icon from "./Icon.vue";
import { chooseReplayFolder, listReplays, replayFolder, resetReplayFolder, type Library } from "./library";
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
import { search, sessions, toRows, type Row } from "./replays";

const { current = null, busy, playing = false, hidden = false } = defineProps<{
  current?: string | null;
  busy: boolean;
  playing?: boolean;
  hidden?: boolean;
}>();
const emit = defineEmits<{ open: [replay: Row] }>();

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
const layout = ref("Sessions");
const oldest = ref(false);
const selected = ref<string | null>(null);
const focused = ref<string | null>(null);
const settings = useTemplateRef("settings");
const filters = useTemplateRef("filters");
const recordsDialog = useTemplateRef("recordsDialog");
const recordsButton = useTemplateRef("recordsButton");
const teammateChip = useTemplateRef("teammateChip");
const settingsButton = useTemplateRef("settingsButton");
const input = useTemplateRef("input");
const list = useTemplateRef("list");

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
const active = computed(() => [mode.value, size.value, result.value].filter(Boolean));
const filtered = computed(() =>
  search(
    rows.value,
    query.value,
    undefined,
    (row) => rowView(row).label || (row.readable ? "Unknown" : ""),
  ).filter((row) => {
    if (mode.value && row.details[1] !== mode.value) return false;
    if (size.value && row.teamSize !== size.value) return false;
    if (!result.value) return true;
    const { outcome } = rowView(row);
    if (result.value === "Win") return outcome === "win";
    if (result.value === "Loss") return outcome === "loss";
    return row.readable && outcome === null;
  }),
);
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
const cards = computed(() => layout.value === "Sessions" && !playing);
const visible = computed(() => {
  const matches = new Set(found.value);
  const filtered = groups.value
    .map((full) => ({
      rows: full.filter((row) => matches.has(row)),
      total: full.length,
      record: sessionSummary(full, viewer.value, views.value),
    }))
    .filter(({ rows }) => rows.length);
  if (oldest.value) {
    const undated = filtered.at(-1)?.rows[0]?.played === null ? filtered.pop() : undefined;
    filtered.reverse().forEach(({ rows }) => rows.reverse());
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

function sessionLabel(group: Row[]) {
  const first = group[oldest.value ? 0 : group.length - 1]!;
  const last = group[oldest.value ? group.length - 1 : 0]!;
  if (first.played === null) return "Unknown date";
  if (first.day !== last.day) return `${first.details[0]} – ${last.details[0]}`;
  return `${first.day} · ${first.time}${first === last ? "" : ` – ${last.time}`}`;
}

function clear() {
  query.value = mode.value = size.value = teammate.value = "";
  result.value = "";
}

async function showRecord(id: string) {
  teammate.value = id;
  if (id && !details.value) selected.value = null;
  recordsDialog.value?.close();
  await nextTick();
  (id ? teammateChip.value : recordsButton.value ?? input.value)?.focus();
}

const tabStop = computed(() => {
  const keys = ordered.value.map((row) => row.key);
  return [focused.value, marked.value].find((key) => key && keys.includes(key)) ?? keys[0];
});

// Selection and focus only change the groups containing the old and new rows.
function groupState(group: { rows: Row[]; total: number; record: string }) {
  const currentKey = marked.value;
  const tabKey = tabStop.value;
  return [group, viewer.value, cards.value, playing, busy,
    group.rows.find((row) => row.key === currentKey), group.rows.find((row) => row.key === tabKey)];
}

function restoreFocus() {
  const row = list.value?.querySelector<HTMLButtonElement>('[aria-current="true"]');
  (row ?? input.value)?.focus();
  row?.scrollIntoView({ block: "nearest" });
}

function closeDialogs() {
  settings.value?.close();
  filters.value?.close();
  recordsDialog.value?.close();
}
defineExpose({ restoreFocus, closeDialogs });

function moveFocus(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const buttons = [...(list.value?.querySelectorAll("button") ?? [])];
  const at = buttons.findIndex((button) => button === event.target);
  if (at < 0) return;
  if (event.key === "Enter") {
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
      settings.value?.open || filters.value?.open || recordsDialog.value?.open || event.target === input.value) return;
  event.preventDefault();
  input.value?.focus();
}
onMounted(() => addEventListener("keydown", shortcut));
onUnmounted(() => removeEventListener("keydown", shortcut));

watch([query, mode, size, result, teammate, oldest, layout], () => {
  if (list.value) list.value.scrollTop = 0;
}, { flush: "post" });

watch(viewer, () => {
  if (result.value && list.value) list.value.scrollTop = 0;
}, { flush: "post" });

let loads = 0;
void load();

async function load() {
  // An older list can arrive even after a different folder has loaded.
  const number = ++loads;
  loading.value = true;
  try {
    const newLibrary = await listReplays();
    if (number !== loads) return;
    const restore = list.value?.contains(document.activeElement);
    library.value = newLibrary;
    problem.value = null;
    if (!rows.value.some((row) => row.key === selected.value)) selected.value = null;
    if (restore) void nextTick(() => {
      if (document.activeElement === document.body) {
        list.value?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus();
      }
    });
  } catch (error) {
    if (number !== loads) return;
    const newProblem = explain(error);
    if (newProblem === null) return load();
    library.value = null;
    problem.value = newProblem;
  }
  loading.value = false;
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
        aria-label="Search by replay, player, map, date, mode, size, length or result"
        autocomplete="off" spellcheck="false" />
      <kbd>/</kbd>
    </label>
    <slot name="actions" />
    <button ref="settingsButton" tabindex="0" class="settings" @click="openSettings">
      <Icon name="settings" /> Settings
    </button>
  </header>
  <div class="workspace" :class="{ playing }" @click.capture="followClick">
    <section v-show="!hidden" class="library" aria-label="Replay library">
      <div class="toolbar">
        <h1>Library <small v-if="library">{{ found.length }}</small></h1>
        <template v-if="rows.length && !playing">
          <div class="switch">
            <button v-for="view in ['Sessions', 'Table']" :key="view" tabindex="0"
              :aria-pressed="layout === view" @click="layout = view">
              <Icon :name="view === 'Table' ? 'table' : 'sessions'" />{{ view }}
            </button>
          </div>
          <button tabindex="0" class="filter" @click="filters?.showModal()">
            <Icon name="filter" /> Filters {{ active.length || "" }}
          </button>
          <select v-model="oldest" aria-label="Sort by">
            <option :value="false">Newest</option><option :value="true">Oldest</option>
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
        <button v-if="mode" tabindex="0" @click="mode = ''"><bdi>{{ mode }}</bdi><Icon name="close" /></button>
        <button v-if="size" tabindex="0" @click="size = ''">{{ size }}<Icon name="close" /></button>
        <button v-if="result" tabindex="0" @click="result = ''">Result: {{ result }}<Icon name="close" /></button>
        <button tabindex="0" @click="clear">Clear all</button>
      </div>
      <ul v-if="found.length" ref="list" :class="{ cards, table: !cards && !playing }"
        role="list" @keydown="moveFocus">
        <li v-if="!cards && !playing" class="fields headings" aria-hidden="true">
          <span>Played</span><span>Replay</span><span class="roster">Players</span>
          <span>Result</span><span>Score</span><span class="duration">Length</span>
        </li>
        <template v-for="group in visible" :key="group.rows[0]!.played ?? 'unknown'" v-memo="groupState(group)">
          <li v-if="cards" class="session" role="presentation">
            <h2>{{ sessionLabel(group.rows) }}</h2>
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
          <li v-for="row in group.rows" :key="row.key" :class="{ single: group.rows.length === 1 }">
            <button class="fields replay" :tabindex="row.key === tabStop ? 0 : -1"
              :class="{ unreadable: !row.readable }"
              :aria-current="row.key === marked" :aria-disabled="busy || (playing && !row.readable)"
              :title="row.name ? `${row.name}\n${row.file}` : row.file"
              @focus="focused = row.key" @click="clickRow(row, $event)">
              <span class="date"><strong>{{ row.day }}</strong><small>{{ row.time }}</small></span>
              <span class="map">
                <strong class="title"><bdi>{{ row.title }}</bdi></strong>
                <small>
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
              <span class="score">
                <small v-if="row.forfeit" title="Forfeit">FF</small>
                <template v-if="row.score">
                  <span class="blue"><span class="hidden">Blue </span>{{ row.score.blue }}</span> –
                  <span class="orange"><span class="hidden">Orange </span>{{ row.score.orange }}</span>
                </template>
                <template v-else>—</template>
              </span>
              <span class="duration">{{ row.duration ? `~${row.duration}` : "—" }}</span>
            </button>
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
        <h2>Nothing found</h2>
        <p v-if="!viewer && (result === 'Win' || result === 'Loss')">
          Choose a player under Viewing as to filter by wins or losses.
        </p>
        <p v-else>No replay matches this search and filters.</p>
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
      <h2><bdi>{{ details.title }}</bdi></h2>
      <p v-if="details.name"><bdi>{{ details.name }}</bdi></p>
      <p>{{ details.details.join(" · ") }}</p>
      <p v-if="details.error">{{ details.error }}</p>
      <div v-if="details.score" class="stadium">
        <div><span>Blue{{ detailsView?.side === 0 ? sideTag : "" }}</span>{{ details.score.blue }}</div>
        <div><span>Orange{{ detailsView?.side === 1 ? sideTag : "" }}</span>{{ details.score.orange }}</div>
      </div>
      <p v-if="matchSummary(details).length">{{ matchSummary(details).join(" · ") }}</p>
      <button class="primary" tabindex="0" :disabled="busy || !details.readable" @click="select(details, true)">
        <Icon name="play" /> Play replay
      </button>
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
