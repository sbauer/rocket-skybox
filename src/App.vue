<script setup lang="ts">
import { getVersion } from "@tauri-apps/api/app";
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from "vue";
import { openListedReplay } from "./library";
import ReplayLibrary from "./ReplayLibrary.vue";
import Icon from "./Icon.vue";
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
const playing = computed(() => view.value.state !== "start");
// Only one replay can be opened at a time, because there is only one match page.
const opening = ref(false);
const frameReady = ref(false);
const button = useTemplateRef("button");
const listButton = useTemplateRef("listButton");
const library = useTemplateRef("library");
const frame = useTemplateRef("frame");
let matches = 0;
let mounted = true;
let revealFrame: number | undefined;

function cancelReveal() {
  if (revealFrame !== undefined) {
    cancelAnimationFrame(revealFrame);
    revealFrame = undefined;
  }
}

// A native drop can start or replace a match while a modal owns keyboard focus.
watch(view, () => library.value?.closeDialogs());

// The window's own storage. The match page can't reach it.
const LIST_HIDDEN = "list-hidden";
const listHidden = ref(localStorage.getItem(LIST_HIDDEN) === "true");
// `shortcut.js` in the app handles the key.
const [listKey, listKeyName] = navigator.platform.startsWith("Mac")
  ? ["Meta+B", "⌘B"]
  : ["Control+B", "Ctrl+B"];

onMounted(() => {
  addEventListener("message", onMessage);
  addEventListener("keydown", onKey);
});
onUnmounted(() => {
  removeEventListener("message", onMessage);
  removeEventListener("keydown", onKey);
  cancelReveal();
  mounted = false;
});
onMounted(() =>
  listen("replay-dropped", () => {
    // Vite mounts the window again after a change, and ending the old listener would
    // need another permission. Only one of them gets the file.
    if (mounted) void openFile("open_dropped_replay");
  }),
);
// With this listener, the window only closes when it is told to. Before that, the last
// changes to stars and notes have to be saved. Without the target, Tauri doesn't wait.
onMounted(() =>
  listen("tauri://close-requested", async () => {
    if (mounted && (await library.value?.mayClose()) !== false) await closeWindow();
  }, { target: { kind: "Window", label: "main" } }),
);
onMounted(async () => {
  try {
    version.value = `Version ${await getVersion()}`;
  } catch (error) {
    version.value = `The version could not be read: ${error}`;
  }
});

function closeWindow() {
  return invoke("plugin:window|destroy", { label: "main" });
}

/** The shortcut can come from the match page, so don't use anything else it sends. */
function onMessage({ data, source }: MessageEvent) {
  if (!playing.value) return;
  if (data === "toggle-list") void toggleList();
  if (data === "return-to-library" && source && source === frame.value?.contentWindow) void back();
}

function onKey(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.repeat || event.defaultPrevented || !playing.value) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.target instanceof HTMLInputElement || document.querySelector("dialog[open]")) return;
  void back();
}

async function back() {
  if (opening.value) return;
  cancelReveal();
  frameReady.value = false;
  view.value = { state: "start", key: null };
  await nextTick();
  library.value?.restoreFocus();
}

async function toggleList() {
  const hadFocus = document.activeElement?.closest(".library, .search");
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
    if (!done) {
      cancelReveal();
      frameReady.value = false;
      view.value = { state: "loading", key: null, name };
    }
  });
  opening.value = true;
  try {
    // The result is the name of the file, or null if there is none.
    const name = await invoke<string | null>(command, { loading });
    if (name !== null) showMatch(name, null);
  } catch (error) {
    cancelReveal();
    frameReady.value = false;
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
  cancelReveal();
  frameReady.value = false;
  view.value = { state: "loading", key, name: name ?? title };
  try {
    await openListedReplay(path);
    showMatch(name ?? title, key);
  } catch (error) {
    cancelReveal();
    frameReady.value = false;
    view.value = { state: "failed", key, message: String(error) };
  }
  opening.value = false;
  await nextTick();
  if (frame.value) focusMatch();
  else if (document.activeElement === document.body) library.value?.restoreFocus();
}

function showMatch(name: string, key: string | null) {
  cancelReveal();
  frameReady.value = false;
  matches += 1;
  // The app ignores the number, but a new address always loads the new page.
  const url = convertFileSrc(String(matches), "match");
  view.value = { state: "match", key, name, url };
}

function onFrameLoad(url: string) {
  focusMatch();
  cancelReveal();
  // Wait for the match page's ResizeObserver and first animation frame to commit before
  // revealing the frame, avoiding a white or blank flash between loading and playback.
  revealFrame = requestAnimationFrame(() => {
    revealFrame = requestAnimationFrame(() => {
      revealFrame = undefined;
      if (mounted && view.value.state === "match" && view.value.url === url) {
        frameReady.value = true;
      }
    });
  });
}

/** The keys of the match only work while it has the focus. */
function focusMatch() {
  // Someone who is typing a search would control the match instead.
  if (!document.activeElement?.matches("input, textarea")) frame.value?.focus();
}
</script>

<template>
  <ReplayLibrary
    ref="library"
    :current="current"
    :busy="opening"
    :playing="playing"
    :hidden="playing && listHidden"
    @open="openListed"
    @close="closeWindow"
  >
    <template #navigation>
      <span class="brand">Rocket Skybox</span>
      <template v-if="playing">
        <button tabindex="0" class="back" :disabled="opening" @click="back">
          <Icon name="back" /> Library
        </button>
        <button ref="listButton" tabindex="0" class="toggle" :title="listKeyName"
          :aria-keyshortcuts="listKey" @click="clickListButton">
          <Icon name="panel" /> {{ listHidden ? "Show list" : "Hide list" }}
        </button>
      </template>
    </template>
    <template #actions>
      <button ref="button" class="open" tabindex="0" :disabled="opening" @click="openFile('open_replay')">
        <Icon name="folder" /> Open replay...
      </button>
    </template>
    <template #version><p class="version" role="status">{{ version }}</p></template>
    <main v-if="playing" :class="{ wide: listHidden }">
      <iframe
        v-if="view.state === 'match'"
        :key="view.url"
        ref="frame"
        :class="{ loading: !frameReady }"
        :src="view.url"
        :title="`Match ${view.name}`"
        sandbox="allow-scripts"
        @load="onFrameLoad(view.url)"
      ></iframe>
      <p v-if="view.state === 'loading'" class="message" role="status">
        Loading {{ view.name }}
      </p>
      <p v-else-if="view.state === 'match' && !frameReady" class="message" aria-hidden="true">
        Loading {{ view.name }}
      </p>
      <div v-else-if="view.state === 'failed'" class="message" role="alert">
        <h2>This replay can't be played</h2>
        <p>{{ view.message }}</p>
      </div>
    </main>
  </ReplayLibrary>
</template>

<style scoped>
.open {
  margin-inline-start: auto;
}

.brand {
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.55px;
  white-space: nowrap;
}

h2 {
  font-size: 1.25rem;
}

main {
  flex: 1;
  display: grid;
  min-width: 0;
  min-height: 0;
  grid-template-rows: minmax(0, 1fr);
  background: var(--panel);
}

main > * {
  grid-area: 1 / 1;
}

iframe {
  width: 100%;
  height: 100%;
  border: 0;
  color-scheme: light dark;
  background: var(--panel);
}

iframe.loading {
  opacity: 0;
  pointer-events: none;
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
  margin-left: auto;
  max-width: 40%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--quiet);
  font-size: 12px;
}
</style>
