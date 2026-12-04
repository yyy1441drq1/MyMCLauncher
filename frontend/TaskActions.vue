<script setup lang="ts">
import { computed } from 'vue'
import { taskActions } from './tasks'
import type { Task } from './tasks'

const props = defineProps<{ item: Task }>()
const actions = computed(() => taskActions(props.item))
</script>

<template>
  <button v-for="action of actions" :key="action.name" type="button" :class="action.style"
    :data-action="action.name" :data-id="item.id" :disabled="action.disabled">{{ action.label }}</button>
</template>
