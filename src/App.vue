<script setup lang="ts">
import { getVersion } from "@tauri-apps/api/app";
import { onMounted, ref } from "vue";

const version = ref("");

onMounted(async () => {
  try {
    version.value = `Version ${await getVersion()}`;
  } catch (error) {
    version.value = `The version could not be read: ${error}`;
  }
});
</script>

<template>
  <main>
    <h1>Rocket Skybox</h1>
    <p>This early version can't open replays yet.</p>
    <p class="version" role="status">{{ version }}</p>
  </main>
</template>

<style scoped>
main {
  display: grid;
  box-sizing: border-box;
  min-height: 100vh;
  padding: 1.5rem;
  place-content: center;
  text-align: center;
}

h1 {
  margin: 0;
  font-size: 2rem;
}

p {
  margin: 0.5rem 0 0;
}

.version {
  min-height: 1.5em;
  font-size: 0.875rem;
}
</style>
