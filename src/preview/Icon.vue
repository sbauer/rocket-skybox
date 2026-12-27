<script setup lang="ts">
const paths = {
  settings: "M10 3h4l.6 2.4 2 .9 2.2-1.1 2 3.5-1.9 1.7v3.2l1.9 1.7-2 3.5-2.2-1.1-2 .9L14 21h-4l-.6-2.4-2-.9-2.2 1.1-2-3.5 1.9-1.7v-3.2L3.2 8.7l2-3.5 2.2 1.1 2-.9zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  search: "M20 20l-5-5 M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0",
  filter: "M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0m6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  star: "M12 2l3.1 6.5 7 1-5.1 5 1.2 7L12 18l-6.2 3.5 1.2-7-5.1-5 7-1z",
  table: "M3 4h18v16H3zM3 9h18M3 14.5h18M9 9v11",
  sessions: "M3 4h18M3 9h7v11H3zM14 9h7v11h-7z",
  play: "M6 3l14 9-14 9z",
  pause: "M6 4h3v16H6zM15 4h3v16h-3z",
  back: "M20 12H4m7-7-7 7 7 7",
  close: "M6 6l12 12M18 6 6 18",
  edit: "M4 16l-1 5 5-1L21 7l-4-4zM14 6l4 4",
  panel: "M3 4h18v16H3zM10 4v16",
  folder: "M2 6V4h7l3 3h10v13H2V6z",
  alert: "M12 3 2 21h20zM12 10v4m0 3v.1",
  down: "M6 9l6 6 6-6",
  tag: "M3 3h9l10 10-9 9L3 12zM8 8h.1",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
};
defineProps<{ name: keyof typeof paths; solid?: boolean }>();
</script>

<template>
  <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8"
    stroke-linecap="round" stroke-linejoin="round" :fill="solid ? 'currentColor' : 'none'" aria-hidden="true">
    <path :d="paths[name]" />
  </svg>
</template>
