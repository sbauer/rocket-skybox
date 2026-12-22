<script setup lang="ts">
import { getVersion } from "@tauri-apps/api/app";
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { nextTick, onMounted, ref, useTemplateRef } from "vue";

// Names and messages come from files of other people, so show them only as text.
type View =
  | { state: "start" }
  | { state: "loading"; name: string }
  | { state: "match"; name: string; url: string }
  | { state: "failed"; message: string };

const version = ref("");
const view = ref<View>({ state: "start" });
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
    if (!done) view.value = { state: "loading", name };
  });
  opening.value = true;
  try {
    // Asks for the file. The result is its name, or null if none was picked.
    const name = await invoke<string | null>("open_replay", { loading });
    if (name !== null) {
      matches += 1;
      // The app ignores the number, but a new address always loads the new page.
      const url = convertFileSrc(String(matches), "match");
      view.value = { state: "match", name, url };
    }
  } catch (error) {
    view.value = { state: "failed", message: String(error) };
  }
  done = true;
  opening.value = false;
  // The button lost the focus while it was disabled.
  await nextTick();
  (frame.value ?? button.value)?.focus();
}
</script>

<template>
  <header>
    <h1>Rocket Skybox</h1>
    <button ref="button" type="button" :disabled="opening" @click="openReplay">
      Open replay...
    </button>
  </header>
  <main>
    <!-- Its keys only work while it has the focus. -->
    <iframe
      v-if="view.state === 'match'"
      :key="view.url"
      ref="frame"
      :src="view.url"
      :title="`Match ${view.name}`"
      sandbox="allow-scripts"
      @load="frame?.focus()"
    ></iframe>
    <p v-else-if="view.state === 'loading'" class="message" role="status">
      Loading {{ view.name }}
    </p>
    <div v-else-if="view.state === 'failed'" class="message" role="alert">
      <h2>This replay can't be played</h2>
      <p>{{ view.message }}</p>
    </div>
    <div v-else class="message">
      <p>Open a replay file to watch the match.</p>
      <p class="version" role="status">{{ version }}</p>
    </div>
  </main>
</template>

<style scoped>
header {
  display: flex;
  padding: 0.5rem 1rem;
  align-items: center;
  justify-content: space-between;
}

h1 {
  margin: 0;
  font-size: 1rem;
}

h2 {
  margin: 0;
  font-size: 1.25rem;
}

button {
  padding: 0.25rem 0.75rem;
  font: inherit;
}

main {
  display: grid;
  min-height: 0;
  flex: 1;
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

p {
  margin: 0.5rem 0 0;
}

.version {
  min-height: 1.5em;
  font-size: 0.875rem;
}
</style>
