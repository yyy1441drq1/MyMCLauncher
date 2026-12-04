<script setup lang="ts">
import { computed } from 'vue'
import type { PublicServer } from './launcher-types'
import PixelLoader from './PixelLoader.vue'

const props = defineProps<{ status?: Pick<PublicServer, 'online' | 'max'> | null; missingAddress?: boolean }>()
const isPending = computed(() => !props.missingAddress && props.status === undefined)
const isOnline = computed(() => !props.missingAddress && props.status?.online != null)
const text = computed(() => {
  if (props.missingAddress) return '缺少地址'
  if (props.status === undefined) return ''
  if (props.status?.online == null) return 'OFFLINE'
  const online = props.status.online.toLocaleString()
  return props.status.max === null ? `ONLINE · ${online}` : `ONLINE · ${online} / ${props.status.max.toLocaleString()}`
})
</script>

<template>
  <span class="muted server-online-status" :class="{ 'is-online': isOnline }" :title="text">
    <PixelLoader v-if="isPending" small label="正在查询服务器状态" />
    <template v-else><i :class="{ online: isOnline }" aria-hidden="true"></i><span class="server-online-text">{{ text }}</span></template>
  </span>
</template>
