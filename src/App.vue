<script setup lang="ts">
import { getVersion } from "@tauri-apps/api/app";
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef } from "vue";
import { openListedReplay } from "./library";
import ReplayLibrary from "./ReplayLibrary.vue";
import type { Row } from "./replays";

// Names and messages come from files of other people, so show them only as text.
// `key` is that of the row in the list, and null for a picked or dropped file.
type View =
  | { state: "start"; key: null }
  | { state: "loading"; key: string | null; name: string }
  | { state: "match"; key: string | null; name: string; url: string }
  | { state: "failed"; key: string | null; message: string };

const version = ref("");
const view = ref<View>({ state: "start", key: null });
const current = computed(() => view.value.key);
// Only one replay can be opened at a time, because there is only one match page.
const opening = ref(false);
const button = useTemplateRef("button");
const listButton = useTemplateRef("listButton");
const library = useTemplateRef("library");
const frame = useTemplateRef("frame");
let matches = 0;
let mounted = true;

// The window's own storage. The match page can't reach it.
const LIST_HIDDEN = "list-hidden";
const listHidden = ref(localStorage.getItem(LIST_HIDDEN) === "true");
// `shortcut.js` in the app handles the key.
const [listKey, listKeyName] = navigator.platform.startsWith("Mac")
  ? ["Meta+B", "⌘B"]
  : ["Control+B", "Ctrl+B"];

onMounted(() => addEventListener("message", onMessage));
onUnmounted(() => {
  removeEventListener("message", onMessage);
  mounted = false;
});
onMounted(() =>
  listen("replay-dropped", () => {
    // Vite mounts the window again after a change, and ending the old listener would
    // need another permission. Only one of them gets the file.
    if (mounted) void openFile("open_dropped_replay");
  }),
);
onMounted(async () => {
  try {
    version.value = `Version ${await getVersion()}`;
  } catch (error) {
    version.value = `The version could not be read: ${error}`;
  }
});

/** The shortcut can come from the match page, so don't use anything else it sends. */
function onMessage({ data }: MessageEvent) {
  if (data === "toggle-list") void toggleList();
}

async function toggleList() {
  const hadFocus = library.value?.$el.contains(document.activeElement);
  listHidden.value = !listHidden.value;
  localStorage.setItem(LIST_HIDDEN, String(listHidden.value));
  await nextTick();
  // What had the focus is hidden now.
  if (hadFocus) (frame.value ?? listButton.value)?.focus();
}

async function clickListButton(event: MouseEvent) {
  await toggleList();
  // After a click with the mouse, the keys of the match go on working. Someone who
  // uses the keyboard stays on the button.
  if (event.detail > 0) focusMatch();
}

/** Opens a file that the app knows: from its file dialog, or dropped on the window. */
async function openFile(command: "open_replay" | "open_dropped_replay") {
  if (opening.value) return;
  let done = false;
  const loading = new Channel<string>((name) => {
    // The result can overtake this message.
    if (!done) view.value = { state: "loading", key: null, name };
  });
  opening.value = true;
  try {
    // The result is the name of the file, or null if there is none.
    const name = await invoke<string | null>(command, { loading });
    if (name !== null) showMatch(name, null);
  } catch (error) {
    view.value = { state: "failed", key: null, message: String(error) };
  }
  done = true;
  opening.value = false;
  await nextTick();
  if (frame.value) focusMatch();
  // The button lost the focus while it was disabled, but someone may use the search now.
  else if (document.activeElement === document.body) button.value?.focus();
}

async function openListed({ key, path, name, title }: Row) {
  if (opening.value) return;
  opening.value = true;
  view.value = { state: "loading", key, name: name ?? title };
  try {
    await openListedReplay(path);
    showMatch(name ?? title, key);
  } catch (error) {
    view.value = { state: "failed", key, message: String(error) };
  }
  opening.value = false;
  await nextTick();
  focusMatch();
}

function showMatch(name: string, key: string | null) {
  matches += 1;
  // The app ignores the number, but a new address always loads the new page.
  const url = convertFileSrc(String(matches), "match");
  view.value = { state: "match", key, name, url };
}

/** The keys of the match only work while it has the focus. */
function focusMatch() {
  // Someone who is typing a search would control the match instead.
  if (!(document.activeElement instanceof HTMLInputElement)) frame.value?.focus();
}
</script>

<template>
  <header>
    <h1>Rocket Skybox</h1>
    <!-- On macOS, Tab only reaches buttons with a tabindex, unless a system setting is on. -->
    <button
      ref="listButton"
      type="button"
      tabindex="0"
      :title="listKeyName"
      :aria-keyshortcuts="listKey"
      @click="clickListButton"
    >
      {{ listHidden ? "Show list" : "Hide list" }}
    </button>
    <button
      ref="button"
      type="button"
      class="open"
      tabindex="0"
      :disabled="opening"
      @click="openFile('open_replay')"
    >
      Open replay...
    </button>
  </header>
  <ReplayLibrary
    v-show="!listHidden"
    ref="library"
    :current="current"
    :busy="opening"
    @open="openListed"
  />
  <main :class="{ wide: listHidden }">
    <iframe
      v-if="view.state === 'match'"
      :key="view.url"
      ref="frame"
      :src="view.url"
      :title="`Match ${view.name}`"
      sandbox="allow-scripts"
      @load="focusMatch"
    ></iframe>
    <p v-else-if="view.state === 'loading'" class="message" role="status">
      Loading {{ view.name }}
    </p>
    <div v-else-if="view.state === 'failed'" class="message" role="alert">
      <h2>This replay can't be played</h2>
      <p>{{ view.message }}</p>
    </div>
    <div v-else class="message">
      <p>Pick a replay from the list, open a replay file, or drop one here.</p>
      <p class="version" role="status">{{ version }}</p>
    </div>
  </main>
</template>

<style scoped>
header {
  display: flex;
  padding: 0.5rem 0.75rem;
  align-items: center;
  gap: 0.75rem;
  grid-column: 1 / -1;
}

.open {
  margin-inline-start: auto;
}

h1 {
  margin: 0;
  font-size: 1rem;
}

h2 {
  font-size: 1.25rem;
}

main {
  display: grid;
  min-width: 0;
  min-height: 0;
  grid-template-rows: minmax(0, 1fr);
}

.wide {
  grid-column: 1 / -1;
}

iframe {
  width: 100%;
  height: 100%;
  border: 0;
}

/* Error messages can be very long. They scroll, and don't cover the button. */
.message {
  box-sizing: border-box;
  max-width: 40rem;
  max-height: 100%;
  padding: 1.5rem;
  overflow: auto;
  overflow-wrap: anywhere;
  place-self: center;
  text-align: center;
  white-space: pre-line;
}

.message p {
  margin-top: 0.5rem;
}

.version {
  min-height: 1.5em;
  font-size: 0.875rem;
}
</style>
