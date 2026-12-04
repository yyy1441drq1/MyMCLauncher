<script setup lang="ts">
defineProps<{ label?: string; small?: boolean }>()
</script>

<template>
  <span class="pixel-loader" :class="{ 'is-sm': small }" role="status" :aria-label="label || '加载中'">
    <i aria-hidden="true"></i>
    <i aria-hidden="true"></i>
    <i aria-hidden="true"></i>
    <i aria-hidden="true"></i>
    <i aria-hidden="true"></i>
  </span>
</template>
