<script setup lang="ts">
import { computed, ref } from "vue";
import Icon from "./Icon.vue";
import { perspective } from "./perspective";
import { goals, label, length, time, title, type Replay } from "./replays";

const { replay: r, viewer } = defineProps<{ replay: Replay; viewer: string }>();
const view = computed(() => perspective(r, viewer));
defineEmits<{ play: [seconds: number]; organize: []; favorite: []; close: [] }>();
const events = computed(() => goals(r));
const tab = ref("Players");
const tabs = ["Players", "Goals", "Notes"];
</script>

<template>
  <aside class="details" aria-label="Match details">
    <div class="detailHead">
      <div class="spread">
        <h2><bdi>{{ r.name || title(r) }}</bdi></h2>
        <button class="bare" aria-label="Edit name, tags and note" @click="$emit('organize')"><Icon name="edit" /></button>
        <button class="bare star" :aria-pressed="!!r.favorite" aria-label="Favorite replay" @click="$emit('favorite')">
          <Icon name="star" :solid="r.favorite" />
        </button>
        <button class="bare" tabindex="0" aria-label="Close match details" title="Close match details (Esc)"
          aria-keyshortcuts="Escape" @click="$emit('close')">
          <Icon name="close" />
        </button>
      </div>
      <p class="muted">{{ r.name ? `${title(r)} · ` : "" }}{{ label(r) }}, {{ time(r) }}</p>
    </div>
    <div v-if="r.unreadable" class="warning">
      <Icon name="alert" /><h3>This file couldn’t be read</h3>
      <p>It may be incomplete or damaged. Try another copy of the replay.</p>
    </div>
    <template v-else>
      <div class="stadium">
        <div><span>Blue{{ view.side === 0 ? " · You" : "" }}</span>{{ r.blue ?? "?" }}</div>
        <div class="verdict">{{ view.result ?? "Unknown" }}<small>{{ r.finish || "Final" }}</small></div>
        <div><span>Orange{{ view.side === 1 ? " · You" : "" }}</span>{{ r.orange ?? "?" }}</div>
      </div>
      <div class="spread meta">
        <span>{{ r.mode }} {{ r.size }}</span>
        <span v-if="r.seconds"><Icon name="clock" />{{ length(r.seconds) }}</span>
      </div>
      <button class="primary play" @click="$emit('play', 0)"><Icon name="play" solid /> Play replay</button>
    </template>
    <div class="tabs">
      <button v-for="t in r.unreadable ? ['Notes'] : tabs" :key="t"
        :aria-pressed="r.unreadable || tab === t" @click="tab = t">{{ t }}</button>
    </div>
    <template v-if="tab === 'Notes' || r.unreadable">
      <p class="note" dir="auto">{{ r.note || "No notes yet." }}</p>
    </template>
    <template v-else-if="tab === 'Players'">
      <p v-if="!r.teams" class="note muted">No player information was recorded. We can’t tell who won.</p>
      <table v-for="(team, index) in r.teams" :key="index" class="stats">
        <thead><tr>
          <th :class="index ? 'orange' : 'blue'">{{ index ? "Orange" : "Blue" }}</th>
          <th>Score</th><th>Goals</th><th>Assists</th><th>Saves</th><th>Shots</th>
        </tr></thead>
        <tbody>
          <tr v-for="(player, i) in team" :key="i">
            <th :title="player.name"><bdi>{{ player.name || "Unnamed" }}</bdi>{{ player.id === viewer && view.side === index ? " · You" : "" }}</th>
            <td>{{ 480 - index * 75 - i * 85 }}</td>
            <td>{{ events.filter(g => g.scorerId === player.id).length }}</td>
            <td>{{ team.length > 1 && events.some(g => g.team === index && g.scorerId !== player.id) ? 1 : 0 }}</td>
            <td>{{ i + 1 }}</td><td>{{ 6 - i }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="r.savedBy" class="muted">Saved by <bdi>{{ r.savedBy }}</bdi></p>
    </template>
    <template v-else>
      <p v-if="!events.length" class="note muted">No goal times recorded.</p>
      <button v-for="g in events" :key="g.at" class="goal" @click="$emit('play', g.at)">
        <Icon name="play" /> {{ length(g.at) }}
        <span :class="g.team ? 'orange' : 'blue'">{{ g.team ? "Orange" : "Blue" }}</span>
        <bdi>{{ g.scorer }}</bdi><strong>{{ g.score }}</strong>
      </button>
    </template>
    <div class="organize">
      <span v-for="tag in r.tags" :key="tag" class="chip"><Icon name="tag" /><bdi>{{ tag }}</bdi></span>
      <button class="bare" @click="$emit('organize')">{{ r.tags?.length || r.note ? "Edit tags & note" : "+ Add tags & note" }}</button>
    </div>
  </aside>
</template>
