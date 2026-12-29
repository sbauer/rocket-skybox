<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from "vue";
import type { Edits } from "./edits";
import Icon from "./Icon.vue";
import type { MatchPerspective } from "./perspective";
import ReplayEdits from "./ReplayEdits.vue";
import type { Row } from "./replays";

const { row, edits } = defineProps<{
  row: Row;
  view: MatchPerspective;
  viewer: string;
  sideTag: string;
  busy: boolean;
  edits: Edits;
  known: string[];
  starLabel: string;
}>();
defineEmits<{ close: []; favorite: []; play: [] }>();

const mark = computed(() => edits.mark(row.recording));
const notes = computed(() => edits.view(row.recording));
const title = computed(() => mark.value.name.trim() || row.name || row.title);
const tab = ref("Players");
const stats = { score: "Score", goals: "Goals", assists: "Assists", saves: "Saves", shots: "Shots" };
const columns = computed(() => tab.value === "Goals" ? { goals: stats.goals } : stats);
const editing = ref(false);
const editor = useTemplateRef<HTMLElement>("editor");
const editButton = useTemplateRef<HTMLButtonElement>("editButton");

async function edit(field: "name" | "tags") {
  editing.value = true;
  await nextTick();
  const target = editor.value?.querySelector<HTMLInputElement>(field === "tags" ? "input[list]" : "input");
  target?.focus();
  target?.scrollIntoView?.({ block: "nearest" });
}

async function done() {
  editing.value = false;
  await nextTick();
  editButton.value?.focus();
}
</script>

<template>
  <aside aria-label="Replay details">
    <div class="detail-head">
      <h2><bdi>{{ title }}</bdi></h2>
      <button v-if="mark.state === 'ready'" ref="editButton" tabindex="0" aria-label="Edit name, tags and note"
        :aria-expanded="editing" @click="edit('name')"><Icon name="edit" /></button>
      <button v-if="row.recording" class="star" tabindex="0" :title="starLabel" :class="{ failed: mark.error }"
        :aria-label="`${starLabel}: ${title}`" :aria-pressed="mark.favorite" :aria-busy="mark.saving"
        :aria-disabled="mark.state !== 'ready'" @click="$emit('favorite')">
        <Icon name="star" :solid="mark.favorite" />
      </button>
      <button class="close" tabindex="0" aria-label="Close details" @click="$emit('close')"><Icon name="close" /></button>
    </div>
    <p class="subtitle">
      <template v-if="title !== row.title"><bdi>{{ row.title }}</bdi> · </template>{{ row.details[0] }}
    </p>
    <p v-if="row.error">{{ row.error }}</p>
    <template v-if="row.readable">
      <div class="stadium">
        <div class="team-score" :class="{ mine: view.side === 0 }">
          <span>Blue{{ view.side === 0 ? sideTag : "" }}</span>{{ row.score?.blue ?? "?" }}
        </div>
        <div class="verdict">{{ view.label || "Unknown" }}<small v-if="row.forfeit">Forfeit</small></div>
        <div class="team-score" :class="{ mine: view.side === 1 }">
          <span>Orange{{ view.side === 1 ? sideTag : "" }}</span>{{ row.score?.orange ?? "?" }}
        </div>
      </div>
      <div class="meta">
        <span><bdi>{{ row.details[1] }}</bdi> {{ row.teamSize }}</span>
        <span v-if="row.duration" class="length" title="Estimated length"><Icon name="clock" />~{{ row.duration }}</span>
      </div>
    </template>
    <button class="primary" tabindex="0" :disabled="busy || !row.readable" @click="$emit('play')">
      <Icon name="play" solid /> Play replay
    </button>
    <template v-if="row.readable">
      <div class="tabs" role="group" aria-label="Replay information">
        <button v-for="name in ['Players', 'Goals', 'Notes']" :key="name" tabindex="0"
          :aria-pressed="tab === name" @click="tab = name">{{ name }}</button>
      </div>
      <template v-if="tab === 'Notes'">
        <p v-if="!editing && notes.state === 'ready'" class="note" dir="auto">{{ notes.note || "No notes yet." }}</p>
      </template>
      <template v-else>
        <p v-if="tab === 'Goals'">Goal times are not available in the library.</p>
        <p v-if="!row.teams.length">No player information was recorded.</p>
        <template v-for="team in row.teams" :key="team.label">
          <table v-if="team.players.length" class="stats" :aria-label="`${team.label} ${tab}`">
            <thead><tr>
              <th scope="col" :class="{ blue: team.team === 0, orange: team.team === 1 }">{{ team.label }}</th>
              <th v-for="label in columns" :key="label" scope="col">{{ label }}</th>
            </tr></thead>
            <tbody>
              <tr v-for="(player, i) in team.players" :key="i">
                <th scope="row" :title="player.label">
                  <span class="player-name">
                    <bdi>{{ player.label }}</bdi>
                    <span v-if="team.team !== null && player.id === viewer && view.side === team.team"> · You</span>
                  </span>
                </th>
                <td v-for="(_, key) in columns" :key="key">{{ player.stats[key] ?? "—" }}</td>
              </tr>
            </tbody>
          </table>
          <p v-else>Additional players not shown.</p>
        </template>
        <p v-if="tab === 'Players' && row.savedBy" class="saved-by">Saved by <bdi>{{ row.savedBy }}</bdi></p>
      </template>
      <div v-if="editing || notes.state !== 'ready'" ref="editor">
        <ReplayEdits :key="row.recording ?? ''" :edits="edits" :recording="row.recording"
          :name="row.name || row.title" :known="known" />
        <button v-if="editing" tabindex="0" @click="done">Done</button>
      </div>
      <div v-else class="organize">
        <span v-for="tag in notes.tags" :key="tag"><Icon name="tag" /><bdi>{{ tag }}</bdi></span>
        <button tabindex="0" @click="edit('tags')">
          {{ notes.tags.length || notes.note ? "Edit tags & note" : "+ Add tags & note" }}
        </button>
      </div>
    </template>
    <slot />
  </aside>
</template>
