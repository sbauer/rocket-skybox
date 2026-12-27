<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from "vue";
import Icon from "./Icon.vue";
import { perspective } from "./perspective";
import { goals, label, length, time, title, type Replay } from "./replays";

const { replay, start, viewer } = defineProps<{ replay: Replay; rows: Replay[]; start: number; hidden: boolean; viewer: string }>();
const result = (r: Replay) => perspective(r, viewer).result;
defineEmits<{ pick: [replay: Replay] }>();
const elapsed = ref(start);
const running = ref(true);
const sidebar = useTemplateRef("sidebar");
const total = replay.seconds ?? 0;
const events = goals(replay);
const score = computed(() => !events.length ? "? – ?" : events.filter(g => g.at <= elapsed.value).at(-1)?.score ?? "0 – 0");
const timer = window.setInterval(() => {
  if (running.value && elapsed.value < total) elapsed.value++;
  if (elapsed.value >= total) running.value = false;
}, 1000);
onUnmounted(() => clearInterval(timer));
onMounted(() => sidebar.value?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" }));
function browse(event: KeyboardEvent) {
  const buttons = Array.from(sidebar.value?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
  const index = buttons.findIndex(button => button === document.activeElement);
  buttons[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
}
</script>

<template>
  <main class="watching">
    <nav v-show="!hidden" ref="sidebar" aria-label="Matching replays" @keydown.up.down.prevent="browse">
      <h3>Library · {{ rows.length }}</h3>
      <button v-for="r in rows" :key="r.date" :aria-current="r === replay" :disabled="r.unreadable"
        :tabindex="r === replay ? 0 : -1" @click="$emit('pick', r)">
        <span><strong>{{ title(r) }}</strong><small>{{ label(r) }} · {{ time(r) }} · {{ r.size }}</small></span>
        <span v-if="!r.unreadable">{{ r.blue ?? "?" }} – {{ r.orange ?? "?" }}<small :class="result(r)">{{ result(r) || "Unknown" }}</small></span>
      </button>
    </nav>
    <section class="stage" aria-label="Simulated match">
      <h2><span>Blue</span> {{ score }} <span>Orange</span></h2>
      <svg viewBox="0 0 800 420" role="img" aria-label="Illustrative overhead field, not actual replay footage">
        <defs>
          <pattern id="grass" width="80" height="420" patternUnits="userSpaceOnUse">
            <rect width="80" height="420" fill="#123746"/><rect width="40" height="420" fill="#173e4c"/>
          </pattern>
        </defs>
        <g stroke-width="2.5" stroke="#99c0cf" fill="none">
          <rect x="28" y="14" width="744" height="392" rx="68" fill="url(#grass)"/>
          <path stroke="#5bbaff" stroke-width="7" d="M28 157H6v106h22"/>
          <path stroke="#ffa14e" stroke-width="7" d="M772 157h22v106h-22"/>
          <path d="M400 14v392M28 93h125v234H28M772 93H647v234h125"/>
          <circle cx="400" cy="210" r="77"/>
        </g>
        <g v-for="(team, index) of replay.teams" :key="index">
          <g v-for="(player, i) in team" :key="i"
            :transform="`translate(${index ? 512 + i * 86 : 288 - i * 86} ${[146, 291, 205][i]})`">
            <rect x="-16" y="-11" rx="5" width="32" height="22" :fill="index ? '#ff974b' : '#53a8ff'"/>
            <text text-anchor="middle" y="-22" fill="white" font-size="16">{{ player.name.slice(0, 14) }}</text>
          </g>
        </g>
        <circle :cx="400 + 135 * Math.sin(elapsed / 4)" :cy="210 + 90 * Math.cos(elapsed / 3)" r="12" fill="white"/>
      </svg>
      <p>{{ title(replay) }} · Playback preview</p>
      <div class="controls">
        <button :aria-label="running ? 'Pause' : 'Play'" @click="if (elapsed === total) elapsed = 0; running = !running">
          <Icon :name="running ? 'pause' : 'play'" solid />
        </button>
        {{ length(elapsed) }}
        <input v-model.number="elapsed" type="range" min="0" :max="total" aria-label="Playback position">
        {{ length(total) }}
      </div>
    </section>
  </main>
</template>
