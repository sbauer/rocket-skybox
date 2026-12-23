<script setup lang="ts">
import { getVersion } from "@tauri-apps/api/app";
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { computed, nextTick, onMounted, ref, useTemplateRef } from "vue";
import { openListedReplay } from "./library";
import ReplayLibrary from "./ReplayLibrary.vue";
import type { Row } from "./replays";

// Names and messages come from files of other people, so show them only as text.
// `path` is that of a replay from the list, and null for one from the file dialog.
type View =
  | { state: "start"; path: null }
  | { state: "loading"; path: string | null; name: string }
  | { state: "match"; path: string | null; name: string; url: string }
  | { state: "failed"; path: string | null; message: string };

const version = ref("");
const view = ref<View>({ state: "start", path: null });
const path = computed(() => view.value.path);
// Only one replay can be opened at a time, because there is only one match page.
const opening = ref(false);
const button = useTemplateRef("button");
const frame = useTemplateRef("frame");
let matches = 0;

onMounted(async () => {
  try {
    version.value = `Version ${await getVersion()}`;
  } catch (error) {
    version.value = `The version could not be read: ${error}`;
  }
});

async function openReplay() {
  let done = false;
  const loading = new Channel<string>((name) => {
    // The result can overtake this message.
    if (!done) view.value = { state: "loading", path: null, name };
  });
  opening.value = true;
  try {
    // Asks for the file. The result is its name, or null if none was picked.
    const name = await invoke<string | null>("open_replay", { loading });
    if (name !== null) showMatch(name, null);
  } catch (error) {
    view.value = { state: "failed", path: null, message: String(error) };
  }
  done = true;
  opening.value = false;
  await nextTick();
  if (frame.value) focusMatch();
  // The button lost the focus while it was disabled, but someone may use the search now.
  else if (document.activeElement === document.body) button.value?.focus();
}

async function openListed({ path, name, title }: Row) {
  if (opening.value) return;
  opening.value = true;
  view.value = { state: "loading", path, name: name ?? title };
  try {
    await openListedReplay(path);
    showMatch(name ?? title, path);
  } catch (error) {
    view.value = { state: "failed", path, message: String(error) };
  }
  opening.value = false;
  await nextTick();
  focusMatch();
}

function showMatch(name: string, path: string | null) {
  matches += 1;
  // The app ignores the number, but a new address always loads the new page.
  const url = convertFileSrc(String(matches), "match");
  view.value = { state: "match", path, name, url };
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
    <button ref="button" type="button" :disabled="opening" @click="openReplay">
      Open replay...
    </button>
  </header>
  <ReplayLibrary :current="path" :busy="opening" @open="openListed" />
  <main>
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
      <p>Pick a replay from the list, or open a replay file.</p>
      <p class="version" role="status">{{ version }}</p>
    </div>
  </main>
</template>

<style scoped>
header {
  display: flex;
  padding: 0.5rem 0.75rem;
  align-items: center;
  grid-column: 1 / -1;
  justify-content: space-between;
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
