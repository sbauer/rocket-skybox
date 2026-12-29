<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, useTemplateRef } from "vue";
import Icon from "./Icon.vue";
import { sameTag, type Edits } from "./edits";
import { LIMITS } from "./recordings";

/** The parent makes a new one for another recording, so that no text gets mixed up. */
const { edits, recording, name, known } = defineProps<{
  edits: Edits;
  recording: string | null;
  /** What the list shows without a name of the user. */
  name: string;
  /** All tags in the list, to choose from. */
  known: string[];
}>();

const view = computed(() => edits.view(recording));
const locked = computed(() => view.value.state !== "ready");
const newTag = ref("");
const full = computed(() => view.value.tags.length >= LIMITS.tags);
const tagsId = useId();
const tagInput = useTemplateRef<HTMLInputElement>("tagInput");
const tagsList = useTemplateRef<HTMLUListElement>("tagsList");
const suggestions = computed(() =>
  known.filter((tag) => !view.value.tags.some((other) => sameTag(other, tag))),
);

function addTag() {
  // As the app does it.
  const tag = newTag.value.trim().replace(/\s+/g, " ");
  newTag.value = "";
  if (tag && !view.value.tags.some((other) => sameTag(other, tag))) edits.edit(recording, { addTag: tag });
}

async function removeTag(tag: string, index: number) {
  const fromButton = document.activeElement?.closest(".tags button");
  edits.edit(recording, { removeTag: tag });
  if (!fromButton) return;
  await nextTick();
  const buttons = tagsList.value?.querySelectorAll<HTMLButtonElement>("button");
  (buttons?.[Math.min(index, buttons.length - 1)] ?? tagInput.value)?.focus();
}

function typeTag(event: Event) {
  const { value } = event.target as HTMLInputElement;
  newTag.value = value;
  if (!value.includes(",")) return;
  const parts = value.split(",");
  for (const part of parts) {
    newTag.value = part;
    addTag();
  }
}

// Removing the focused element from the page doesn't always tell it that it lost the focus.
onBeforeUnmount(addTag);
</script>

<template>
  <section class="edits">
    <h3>Your notes
      <small role="status">{{
        view.state === "loading" ? "Loading..." : view.saving ? "Saving..." : view.saved ? "Saved" : ""
      }}</small>
    </h3>
    <p v-if="view.state === 'none'">
      Skybox can't recognize this replay for sure, so it can't keep a star or notes for it.
    </p>
    <p v-else-if="view.state === 'unavailable'" class="error">
      Stars and notes are not available: {{ view.error }}
    </p>
    <template v-else>
      <label>Name
        <input :value="view.name" :placeholder="name" :readonly="locked" :maxlength="LIMITS.name" dir="auto"
          autocomplete="off" @input="edits.edit(recording, { name: ($event.target as HTMLInputElement).value })" />
      </label>
      <div class="field">
        <label :for="tagsId">Tags</label>
        <ul v-if="view.tags.length" ref="tagsList" class="tags" aria-label="Tags">
          <li v-for="(tag, index) in view.tags" :key="tag">
            <bdi>{{ tag }}</bdi>
            <button type="button" tabindex="0" :aria-label="`Remove tag ${tag}`" @click="removeTag(tag, index)">
              <Icon name="close" />
            </button>
          </li>
        </ul>
        <input :id="tagsId" ref="tagInput" :value="newTag" :readonly="locked || full" :maxlength="LIMITS.tag"
          dir="auto" list="known-tags"
          :placeholder="full ? `Up to ${LIMITS.tags} tags` : 'Add a tag, then press Enter'" autocomplete="off"
          @input="typeTag" @keydown.enter.prevent="$event.isComposing || addTag()" @blur="addTag" />
      </div>
      <datalist id="known-tags">
        <option v-for="tag in suggestions" :key="tag" :value="tag"></option>
      </datalist>
      <label>Note
        <textarea :value="view.note" :readonly="locked" :maxlength="LIMITS.note" rows="3" dir="auto"
          @input="edits.edit(recording, { note: ($event.target as HTMLTextAreaElement).value })"></textarea>
      </label>
      <p v-if="view.error" class="error" role="alert">
        Not saved: {{ view.error }}
        <button tabindex="0" @click="edits.retry(recording)">Try again</button>
      </p>
      <p v-for="field in view.conflicts" :key="field" class="error" role="alert">
        Not saved: the saved {{ field }} changed in the meantime.
        <button tabindex="0" @click="edits.replace(recording, field)">Replace saved {{ field }}</button>
      </p>
    </template>
  </section>
</template>
