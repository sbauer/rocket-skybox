<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from "vue";
import { chooseReplayFolder, listReplays, type Library } from "./library";
import { explain, type Problem } from "./problems";
import { search, toRows, type Row } from "./replays";

// Names and messages come from files of other people, so show them only as text.
const { current = null, busy } = defineProps<{
  /** The key of the row whose replay is beside the list. */
  current?: string | null;
  /** Whether a replay is being opened. Only one can be at a time. */
  busy: boolean;
}>();
const emit = defineEmits<{ open: [replay: Row] }>();

const library = shallowRef<Library | null>(null);
const problem = shallowRef<Problem | null>(null);
const chooseError = ref("");
const loading = ref(false);
const choosing = ref(false);
const query = ref("");
const chooseButton = useTemplateRef("chooseButton");
const list = useTemplateRef("list");

const rows = computed(() => toRows(library.value?.replays ?? []));
const found = computed(() => search(rows.value, query.value));
const folder = computed(() => {
  const path = library.value?.directory ?? "";
  // The last part, on every system. Only `/` has none.
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
});
const count = computed(() => {
  const all = rows.value.length;
  const replays = all === 1 ? "1 replay" : `${all} replays`;
  return found.value.length === all ? replays : `${found.value.length} of ${replays}`;
});

// Tab goes to one row only, and the arrow keys to the others: a list can have hundreds.
const focused = ref<string | null>(null);
const tabStop = computed(() => {
  const keys = found.value.map((row) => row.key);
  return [focused.value, current].find((key) => key !== null && keys.includes(key)) ?? keys[0];
});

function moveFocus(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const buttons = [...(list.value?.querySelectorAll("button") ?? [])];
  const at = buttons.findIndex((button) => button === document.activeElement);
  const last = buttons.length - 1;
  const moves: Record<string, number> = {
    ArrowUp: Math.max(at - 1, 0),
    ArrowDown: Math.min(at + 1, last),
    Home: 0,
    End: last,
  };
  const to = moves[event.key];
  if (to === undefined) return;
  // Otherwise, the list scrolls too.
  event.preventDefault();
  buttons[to]?.focus();
}

// The first results are the newest ones.
watch(
  query,
  () => {
    if (list.value) list.value.scrollTop = 0;
  },
  { flush: "post" },
);

let loads = 0;
void load();

async function load() {
  // Only the last call counts. An older one can still end well after it, because the
  // app may have finished that list just before the new call.
  const number = ++loads;
  loading.value = true;
  try {
    const newLibrary = await listReplays();
    if (number !== loads) return;
    library.value = newLibrary;
    problem.value = null;
  } catch (error) {
    if (number !== loads) return;
    const newProblem = explain(error);
    // The app got the calls in another order, and dropped this one.
    if (newProblem === null) return load();
    library.value = null;
    problem.value = newProblem;
  }
  loading.value = false;
}

// These buttons keep the focus while they can't be used, so they are not `disabled`.
function refresh() {
  if (loading.value) return;
  chooseError.value = "";
  void load();
}

async function chooseFolder() {
  if (choosing.value) return;
  choosing.value = true;
  chooseError.value = "";
  try {
    if (await chooseReplayFolder()) {
      // These belong to the folder before.
      library.value = null;
      problem.value = null;
      query.value = "";
      void load();
      // The button in the message is gone now.
      await nextTick();
      if (document.activeElement === document.body) chooseButton.value?.focus();
    }
  } catch (error) {
    chooseError.value = String(error);
  }
  choosing.value = false;
}

function open(row: Row) {
  if (!busy) emit("open", row);
}
</script>

<template>
  <section class="library" aria-label="Replay library">
    <div class="tools">
      <input
        v-model="query"
        type="search"
        placeholder="Search"
        aria-label="Search by replay, player, map, date, mode, size, length or saver result"
        autocomplete="off"
        spellcheck="false"
      />
      <div class="buttons">
        <button
          ref="chooseButton"
          type="button"
          tabindex="0"
          :aria-disabled="choosing"
          @click="chooseFolder"
        >
          Choose folder...
        </button>
        <button type="button" tabindex="0" :aria-disabled="loading" @click="refresh">
          Refresh
        </button>
      </div>
      <p class="status" role="status">
        <template v-if="loading">Loading replays...</template>
        <span v-else-if="library" :title="library.directory">{{ count }} in <bdi>{{ folder }}</bdi></span>
      </p>
      <p v-if="chooseError" class="error" role="alert">{{ chooseError }}</p>
    </div>

    <ul v-if="found.length > 0" ref="list" role="list" @keydown="moveFocus">
      <li v-for="row in found" :key="row.key">
        <button
          type="button"
          class="replay"
          :tabindex="row.key === tabStop ? 0 : -1"
          :class="{ unreadable: !row.readable }"
          :aria-current="row.key === current"
          :aria-disabled="busy"
          :title="row.name ? `${row.name}\n${row.file}` : row.file"
          @focus="focused = row.key"
          @click="open(row)"
        >
          <span class="line">
            <bdi class="title">{{ row.title }}</bdi>
            <span v-if="row.score" class="score">
              <span class="hidden">Blue </span>
              <span class="blue">{{ row.score.blue }}</span>
              -
              <span class="hidden">Orange </span>
              <span class="orange">{{ row.score.orange }}</span>
            </span>
          </span>
          <bdi v-if="row.name" class="name">{{ row.name }}</bdi>
          <span class="details">
            <template v-for="(detail, index) in row.details" :key="index">
              <template v-if="index > 0"> · </template><bdi>{{ detail }}</bdi>
            </template>
          </span>
          <span v-if="row.match.length" class="details">{{ row.match.join(" · ") }}</span>
          <span
            v-if="row.teams.length"
            class="details roster"
            :title="row.teams.map(team => `${team.label}: ${team.names.join(', ')}`).join('\n')"
          >
            <template v-for="(team, index) in row.teams" :key="team.label">
              <span v-if="index > 0" aria-hidden="true"> / </span>
              <span class="hidden">{{ team.label }} </span>
              <span :class="{ blue: team.label === 'Blue', orange: team.label === 'Orange' }">
                <template v-for="(player, i) in team.names" :key="i">
                  <template v-if="i > 0">, </template><bdi>{{ player }}</bdi>
                </template>
              </span>
            </template>
          </span>
        </button>
      </li>
    </ul>
    <div v-else-if="problem" class="message" role="alert">
      <h2>{{ problem.title }}</h2>
      <p>{{ problem.message }}</p>
      <button
        v-if="problem.folder"
        type="button"
        tabindex="0"
        :aria-disabled="choosing"
        @click="chooseFolder"
      >
        Choose folder...
      </button>
    </div>
    <div v-else-if="library && rows.length === 0" class="message">
      <h2>No replays here</h2>
      <p>This folder has no replay files. Choose another one, or refresh after saving a replay.</p>
    </div>
    <div v-else-if="library" class="message">
      <h2>Nothing found</h2>
      <p>No replay matches this search.</p>
    </div>
  </section>
</template>

<style scoped>
.library {
  display: flex;
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--line);
  flex-direction: column;
}

.tools {
  display: grid;
  padding: 0.25rem 0.75rem 0.5rem;
  border-bottom: 1px solid var(--line);
  gap: 0.5rem;
}

input {
  box-sizing: border-box;
  width: 100%;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--line);
  appearance: none;
  background: none;
  border-radius: 0.375rem;
  color: inherit;
  font: inherit;
}

input:focus-visible {
  outline: 2px solid var(--accent);
}

.buttons {
  display: flex;
  gap: 0.5rem;
}

.buttons button {
  padding-inline: 0.5rem;
  font-size: 0.875rem;
  white-space: nowrap;
}

.buttons button:first-child {
  flex: 1;
}

.status {
  overflow: hidden;
  min-height: 1.5em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status,
.details,
.name {
  color: var(--quiet);
  font-size: 0.8125rem;
}

/* Messages can be very long. They scroll, and leave room for the list. */
.error {
  overflow: auto;
  max-height: 6rem;
  font-size: 0.875rem;
  overflow-wrap: anywhere;
}

ul {
  overflow: hidden auto;
  min-height: 0;
  padding: 0;
  margin: 0;
  flex: 1;
  list-style: none;
}

/* So that the hidden texts scroll with the list and not with the window. */
li {
  position: relative;
  border-bottom: 1px solid var(--line);
}

.replay {
  display: grid;
  width: 100%;
  padding: 0.5rem 0.75rem;
  border: 0;
  background: none;
  border-radius: 0;
  color: inherit;
  font: inherit;
  grid-template-columns: minmax(0, 1fr);
  text-align: start;
}

.replay:hover {
  background: var(--hover);
}

.replay[aria-current="true"] {
  background: var(--current);
  box-shadow: inset 3px 0 var(--accent);
}

/* The list would cut off an outline outside of the row. */
.replay:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.line {
  display: flex;
  gap: 0.75rem;
}

.title,
.name,
.details {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.title {
  flex: 1;
  font-weight: 600;
}

.unreadable .title {
  color: var(--quiet);
  font-weight: inherit;
}

/* A damaged replay can have a score of any size. */
.score {
  overflow: hidden;
  max-width: 60%;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  white-space: nowrap;
}

.blue {
  color: var(--blue);
}

.orange {
  color: var(--orange);
}

/* Only for screen readers. */
.hidden {
  position: absolute;
  overflow: hidden;
  width: 1px;
  height: 1px;
  clip-path: inset(50%);
}

.message {
  overflow: auto;
  min-height: 0;
  padding: 1.5rem 0.75rem;
  overflow-wrap: anywhere;
  text-align: center;
  white-space: pre-line;
}

.message h2 {
  font-size: 1rem;
}

.message button {
  margin-top: 1rem;
}

.message p {
  margin-top: 0.5rem;
  font-size: 0.875rem;
}
</style>
