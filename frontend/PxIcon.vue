<script setup lang="ts">
import { computed } from 'vue'
import { iconPack, type IconName, type IconSpec } from './icons'

const props = defineProps<{ name: IconName }>()
const spec = computed<IconSpec>(() => iconPack[props.name])
const isSolid = computed(() => spec.value.fill === 'currentColor')
</script>

<template>
  <svg
    class="px-icon"
    :viewBox="spec.viewBox || '0 0 24 24'"
    :fill="isSolid ? 'currentColor' : 'none'"
    :stroke="isSolid ? undefined : 'currentColor'"
    :stroke-width="isSolid ? undefined : (spec.strokeWidth ?? 2)"
    :stroke-linecap="isSolid ? undefined : (spec.linecap ?? 'square')"
    :stroke-linejoin="isSolid ? undefined : (spec.linejoin ?? 'miter')"
    aria-hidden="true"
  >
    <path v-for="(d, idx) in spec.paths" :key="'p' + idx" :d="d" />
    <rect
      v-for="(r, idx) in spec.rects"
      :key="'r' + idx"
      :x="r.x"
      :y="r.y"
      :width="r.width"
      :height="r.height"
      :fill="r.fill || isSolid ? 'currentColor' : undefined"
      :stroke="r.fill || isSolid ? 'none' : undefined"
    />
  </svg>
</template>
