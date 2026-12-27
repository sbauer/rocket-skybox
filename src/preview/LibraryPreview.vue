<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from "vue";
import Details from "./Details.vue";
import Icon from "./Icon.vue";
import Match from "./Match.vue";
import { day, label, length, olderMatches, samples, sessions, time, title, type Replay } from "./replays";

const rows = ref(samples());
const layout = ref("Table");
const theme = ref("System");
const scenario = ref("Library");
const states = ["Library", "500 replays", "Loading", "No folder", "Empty folder", "No results", "Unreadable", "Little information"];
const older = ref<Replay[]>([]);
const library = computed(() => scenario.value === "500 replays" ? rows.value.concat(older.value) : rows.value);
const empty = {
  Loading: ["Reading replays…", "Looking for matches in your replay folder."],
  "No folder": ["Where are your replays?", "Choose a folder to start your library."],
  "Empty folder": ["No replays in this folder", "Save a replay here or choose a different folder."],
  "No results": ["No matches found", "Try another search or remove a filter."],
};
const search = ref("");
const favorites = ref(false);
const sort = ref("Newest");
const filters = ref<Record<string, string>>({});
const choices: Record<string, string[]> = {
  Mode: [...new Set(rows.value.map(r => r.mode).filter(Boolean))],
  Size: ["1v1", "2v2", "3v3"],
  Map: [...new Set(rows.value.map(r => r.map).filter(Boolean))].sort(),
  Player: [...new Set(rows.value.flatMap(r => r.teams?.flat() ?? []))].sort(),
  Result: ["Win", "Loss", "Unknown"],
  Finish: ["Overtime", "Forfeit"],
};
const active = computed(() => Object.entries(filters.value).filter(([, value]) => value));
const visible = computed(() => {
  const terms = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  return library.value.filter(r => {
    if (favorites.value && !r.favorite) return false;
    const fields: Record<string, string | string[]> = {
      Mode: r.mode, Size: r.size, Map: r.map, Player: r.teams?.flat() ?? [],
      Result: r.result || "Unknown", Finish: r.finish || "",
    };
    if (!active.value.every(([key, value]) => {
      if (key === "From") return day(r) >= value;
      if (key === "To") return day(r) <= value;
      const field = fields[key];
      return Array.isArray(field) ? field.includes(value) : field === value;
    })) return false;
    if (!terms.length) return true;
    const text = [title(r), r.name, r.note, r.tags, r.date, label(r), label(r, true), ...Object.values(fields)]
      .flat().join(" ").toLowerCase();
    return terms.every(t => text.includes(t));
  });
});
const sorted = computed(() => {
  const list = visible.value.slice();
  if (sort.value === "Oldest") list.reverse();
  if (sort.value === "Longest") list.sort((a, b) => (b.seconds ?? 0) - (a.seconds ?? 0));
  return list;
});
const groups = computed(() => {
  if (layout.value === "Table") return [sorted.value];
  const matches = new Set(visible.value);
  const all = sessions(library.value).map(group => group.filter(r => matches.has(r))).filter(group => group.length);
  return sort.value === "Oldest" ? all.reverse() : all;
});
const shown = computed(() => groups.value.flat());
const sessionLayout = computed(() => layout.value === "Sessions");
const selected = ref(rows.value[0]!);
const checked = ref<Replay[]>([]);
const playing = ref(false);
const hidden = ref(false);
const start = ref(0);
const list = useTemplateRef("list");
const query = useTemplateRef("query");
const modal = useTemplateRef("modal");
const panel = ref("");
const editing = ref<Replay[]>([]);
const draft = ref({ name: "", tags: "", note: "" });
const message = computed(() => {
  if (scenario.value === "Loading" || scenario.value === "No folder" || scenario.value === "Empty folder")
    return empty[scenario.value];
  return shown.value.length ? null : empty["No results"];
});
watch(visible, matches => {
  if (matches.length && !matches.includes(selected.value)) selected.value = matches[0]!;
  checked.value = checked.value.filter(r => matches.includes(r));
  if (list.value) list.value.scrollTop = 0;
});
watch([layout, sort], async () => {
  if (sessionLayout.value && sort.value === "Longest") sort.value = "Newest";
  await nextTick();
  if (list.value) list.value.scrollTop = 0;
});
function clear() {
  filters.value = {};
  favorites.value = false;
  search.value = "";
  if (scenario.value !== "500 replays") scenario.value = "Library";
}
function showState(state: string) {
  clear();
  if (state === "500 replays" && !older.value.length) older.value = olderMatches();
  scenario.value = state;
  playing.value = false;
  checked.value = [];
  if (state === "No results") search.value = "moonbase";
  selected.value = rows.value.find(r => state === "Unreadable" ? r.unreadable :
    state === "Little information" ? r.map === "new_map_p" : true)!;
  modal.value?.close();
  void reveal();
}
async function reveal() {
  await nextTick();
  list.value?.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
}
function move(event: KeyboardEvent) {
  const offset = ["ArrowDown", "ArrowRight"].includes(event.key) ? 1 : -1;
  if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const index = event.key === "Home" ? 0 : event.key === "End" ? shown.value.length - 1
    : shown.value.indexOf(selected.value) + offset;
  selected.value = shown.value[index] ?? selected.value;
  void reveal();
}
function open(which: string, targets: Replay[] = []) {
  panel.value = which;
  editing.value = targets.slice();
  const r = targets.length === 1 ? targets[0] : undefined;
  draft.value = { name: r?.name ?? "", tags: r?.tags?.join(", ") ?? "", note: r?.note ?? "" };
  void nextTick(() => modal.value?.showModal());
}
function save() {
  const tags = draft.value.tags.split(",").map(t => t.trim()).filter(Boolean);
  for (const r of editing.value) {
    if (editing.value.length === 1) Object.assign(r, { ...draft.value, name: draft.value.name.trim(), tags: [...new Set(tags)] });
    else r.tags = [...new Set([...(r.tags ?? []), ...tags])];
  }
  checked.value = [];
  modal.value?.close();
}
function play(r: Replay, at = 0) {
  if (r.unreadable) return;
  selected.value = r;
  start.value = at;
  playing.value = true;
  void nextTick(() => document.getElementById("return")?.focus());
}
function back() {
  playing.value = false;
  void reveal();
}
function shortcut(e: KeyboardEvent) {
  if (modal.value?.open) return;
  if (e.key === "Escape") {
    if (playing.value) back();
    else if (checked.value.length) checked.value = [];
    else clear();
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b" && playing.value) {
    e.preventDefault();
    hidden.value = !hidden.value;
  }
  if (e.key === "/" && !e.metaKey && !e.ctrlKey && !playing.value && e.target !== query.value) {
    e.preventDefault();
    query.value?.focus();
  }
}
onMounted(() => window.addEventListener("keydown", shortcut));
onUnmounted(() => window.removeEventListener("keydown", shortcut));
</script>

<template>
  <div class="shell" :data-theme="theme">
    <header>
      <div class="brand"><img src="../../assets/icon-128.png" alt="">Rocket Skybox</div>
      <template v-if="playing">
        <button id="return" @click="back"><Icon name="back" /> Library</button>
        <button @click="hidden = !hidden"><Icon name="panel" />{{ hidden ? "Show" : "Hide" }} list</button>
      </template>
      <label v-else class="search"><Icon name="search" />
        <input ref="query" v-model="search" type="search" placeholder="Search maps, players, tags, notes…" aria-label="Search replays">
        <kbd>/</kbd>
      </label>
      <button class="preview" @click="open('Preview')">Preview <Icon name="down" /></button>
    </header>
    <Match v-if="playing" :key="selected.date" :replay="selected" :start :hidden :rows="shown" @pick="play" />
    <main v-else>
      <section class="library" aria-label="Replay library">
        <div class="toolbar">
          <h1>Library <small>{{ visible.length }}</small></h1>
          <div class="switch">
            <button v-for="view in ['Table', 'Sessions']" :key="view" :aria-pressed="layout === view"
              @click="layout = view">
              <Icon :name="view === 'Table' ? 'table' : 'sessions'" />{{ view }}
            </button>
          </div>
          <button class="star" aria-label="Favorites only" title="Favorites only" :aria-pressed="favorites" @click="favorites = !favorites">
            <Icon name="star" :solid="favorites" />
          </button>
          <button @click="open('Filters')"><Icon name="filter" /> Filters {{ active.length || "" }}</button>
          <select v-model="sort" aria-label="Sort by">
            <option>Newest</option><option>Oldest</option><option v-if="layout === 'Table'">Longest</option>
          </select>
        </div>
        <div v-if="active.length || search || favorites" class="chips">
          <button v-if="favorites" class="chip" @click="favorites = false">Favorites <Icon name="close" /></button>
          <button v-for="[key, value] in active" :key="key" class="chip" @click="delete filters[key]">
            {{ key }}: {{ value }} <Icon name="close" />
          </button>
          <button class="bare" @click="clear">Clear all</button>
        </div>
        <div v-if="message" class="empty" role="status">
          <Icon :name="scenario === 'Loading' ? 'clock' : visible.length ? 'folder' : 'search'" />
          <h2>{{ message[0] }}</h2><p>{{ message[1] }}</p>
          <button v-if="scenario !== 'Loading'" @click="showState('Library')">
            {{ !visible.length ? "Clear all" : "Choose sample folder" }}
          </button>
        </div>
        <template v-else>
          <div v-if="checked.length" class="bulk">
            <strong>{{ checked.length }} selected</strong>
            <button @click="checked.forEach(r => r.favorite = true); checked = []"><Icon name="star" /> Favorite</button>
            <button @click="open('Organize', checked)"><Icon name="tag" /> Tag</button>
            <button class="bare" @click="checked = []">Cancel</button>
          </div>
          <div ref="list" class="scroll" :class="{ sessions: sessionLayout }">
            <div v-if="layout === 'Table'" class="columns headings">
              <input type="checkbox" aria-label="Select all visible" :checked="checked.length === visible.length"
                :indeterminate="!!checked.length && checked.length !== visible.length"
                @change="checked = checked.length === visible.length ? [] : visible.slice()">
              <div class="fields">
                <span>Played</span><span>Replay</span><span class="players">With</span><span>Result</span><span>Score</span><span>Length</span>
              </div>
            </div>
            <section v-for="group in groups" :key="group[0]!.date" class="group">
              <section v-if="sessionLayout" class="session">
                <h3>{{ label(group[0]!, true) }}</h3>
                <span>{{ time(group.at(-1)!) }}{{ group.length > 1 ? ` – ${time(group[0]!)}` : "" }}</span>
                <strong v-if="group.some(r => r.result)">{{ group.filter(r => r.result === "Win").length }}W · {{ group.filter(r => r.result === "Loss").length }}L</strong>
              </section>
              <div v-for="r in group" :key="r.date" class="columns row" :class="{ current: selected === r }">
                <input v-model="checked" type="checkbox" :value="r" :tabindex="selected === r ? 0 : -1"
                  :aria-label="`Select ${title(r)} ${time(r)}`">
                <button class="fields" :aria-current="selected === r" :tabindex="selected === r ? 0 : -1"
                  @click="selected = r" @dblclick="play(r)" @keydown="move" @keydown.enter.prevent="play(r)">
                  <span class="date"><strong>{{ label(r) }}</strong><small>{{ time(r) }}</small></span>
                  <span class="map">
                    <strong :title="title(r)"><bdi>{{ title(r) }}</bdi></strong>
                    <small v-if="r.unreadable">File error</small>
                    <small v-else>{{ r.mode }} {{ r.size }}<bdi v-if="r.name"> · {{ r.name }}</bdi></small>
                  </span>
                  <span class="players"><bdi>{{ r.teams?.[0]?.slice(1).join(", ") || (r.teams ? "Solo" : "—") }}</bdi></span>
                  <span class="result" :class="r.result">{{ r.result || (r.unreadable ? "Error" : "Unknown") }}</span>
                  <span class="score">{{ r.unreadable ? "—" : `${r.blue ?? "?"} – ${r.orange ?? "?"}` }}
                    <small v-if="r.finish" :title="r.finish">{{ r.finish === "Overtime" ? "OT" : "FF" }}</small>
                  </span>
                  <span class="duration">{{ length(r.seconds) }}</span>
                </button>
                <button class="bare star" :tabindex="selected === r ? 0 : -1" :aria-label="`Favorite ${title(r)}`"
                  :aria-pressed="!!r.favorite" @click="r.favorite = !r.favorite">
                  <Icon name="star" :solid="r.favorite" />
                </button>
              </div>
            </section>
          </div>
        </template>
      </section>
      <Details v-if="!message" :key="selected.date" :replay="selected" @play="play(selected, $event)"
        @organize="open('Organize', [selected])" @favorite="selected.favorite = !selected.favorite" />
    </main>
    <dialog ref="modal" aria-labelledby="heading">
      <div class="spread">
        <h2 id="heading">{{ panel }}</h2>
        <button class="bare" aria-label="Close" @click="modal?.close()"><Icon name="close" /></button>
      </div>
      <form v-if="panel === 'Filters'" @submit.prevent="modal?.close()">
        <div class="grid">
          <label v-for="(options, key) in choices" :key="key">{{ key }}
            <select v-model="filters[key]" :aria-label="key">
              <option :value="undefined">Any</option>
              <option v-for="option in options" :key="option">{{ option }}</option>
            </select>
          </label>
          <label v-for="key in ['From', 'To']" :key="key">{{ key }}<input v-model="filters[key]" type="date"></label>
        </div>
        <label class="check"><input v-model="favorites" type="checkbox"> Favorites only</label>
        <div class="spread"><button type="button" @click="clear">Clear all</button>
          <button class="primary">Show {{ visible.length }} {{ visible.length === 1 ? "replay" : "replays" }}</button>
        </div>
      </form>
      <form v-else-if="panel === 'Organize'" @submit.prevent="save">
        <p class="muted">Preview only. Changes reset on reload and never touch replay files.</p>
        <label v-if="editing.length === 1">Replay name<input v-model="draft.name" dir="auto"></label>
        <label>{{ editing.length > 1 ? `Add tags to ${editing.length} replays` : "Tags" }}
          <input v-model="draft.tags" placeholder="Separate tags with commas">
        </label>
        <label v-if="editing.length === 1">Note<textarea v-model="draft.note" rows="4" dir="auto"></textarea></label>
        <button class="primary">Save</button>
      </form>
      <div v-else class="options">
        <p class="muted">Fictional matches and simulated playback. Edits last until you reload.</p>
        <label>Appearance<select v-model="theme"><option>System</option><option>Light</option><option>Dark</option></select></label>
        <h3>Library states</h3>
        <div class="grid">
          <button v-for="state in states" :key="state" @click="showState(state)">{{ state }}</button>
        </div>
        <p class="muted">/ to search · Arrow keys to browse · Enter to play · Esc to return</p>
      </div>
    </dialog>
  </div>
</template>
