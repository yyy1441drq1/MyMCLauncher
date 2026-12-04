<script setup lang="ts">
import PxIcon from './PxIcon.vue'
defineProps<{ title: string; back?: string; paused: boolean; active: boolean }>()
</script>

<template>
  <div class="heading">
    <button class="back-button" type="button" :data-route="back" aria-label="返回" title="返回">
      <PxIcon name="back" />
    </button>
    <h1>{{ title }}</h1>
    <button type="button" class="secondary" data-action="pause" :disabled="!active && !paused">
      {{ paused ? '继续全部' : '全部暂停' }}
    </button>
  </div>
</template>
