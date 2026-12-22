<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { RELEASE_KIND_LABELS, type ReleaseNote } from './changelog'
import PxIcon from './PxIcon.vue'

const props = defineProps<{
  releases: ReleaseNote[]
  currentVersion: string
  previousVersion?: string
  manual?: boolean
  onClose: () => void
}>()

const headingSub = computed(() => {
  if (props.manual) {
    return `当前版本 v${props.currentVersion} · 近期版本演进记录`
  }
  if (props.releases.length > 1 && props.previousVersion) {
    return `自 v${props.previousVersion} 起共跨越 ${props.releases.length} 个版本，已为你汇总全部重点更新`
  }
  return `已更新至 v${props.currentVersion}，一分钟速览本次重点变化`
})

function onKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    props.onClose()
  }
}

onMounted(() => window.addEventListener('keydown', onKeyDown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown, true))
</script>

<template>
  <Teleport to="body">
    <div
      class="pz-upd-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pz-upd-title"
      @click.self="onClose"
    >
      <div class="pz-upd-modal">
        <header class="pz-upd-header">
          <div class="pz-upd-header-copy">
            <div class="pz-upd-badges">
              <span class="pz-upd-kicker">{{ manual ? '版本更新说明' : '已更新至最新版' }}</span>
              <span class="pz-upd-ver-pill tabnums">v{{ currentVersion }}</span>
              <span v-if="!manual && releases.length > 1" class="pz-upd-count-pill tabnums">
                +{{ releases.length }} 个版本
              </span>
            </div>
            <h2 id="pz-upd-title">{{ manual ? 'PIZZA 更新日志' : '来看看新版本带来了什么' }}</h2>
            <p class="pz-upd-sub">{{ headingSub }}</p>
          </div>
          <button
            type="button"
            class="ghost pz-upd-close"
            aria-label="关闭更新说明"
            title="关闭"
            @click="onClose"
          >
            <PxIcon name="close" />
          </button>
        </header>

        <div class="pz-upd-scroll">
          <article
            v-for="(rel, idx) in releases"
            :key="rel.version"
            class="pz-upd-release"
            :class="{ 'is-latest': idx === 0 }"
          >
            <div class="pz-upd-rel-head">
              <span class="pz-upd-rel-ver tabnums" :class="{ 'is-latest': idx === 0 }">
                v{{ rel.version }}
              </span>
              <strong class="pz-upd-rel-headline">{{ rel.headline }}</strong>
              <span class="pz-upd-rel-date tabnums">{{ rel.date }}</span>
            </div>

            <ul class="pz-upd-items">
              <li v-for="(item, itemIdx) in rel.items" :key="itemIdx" class="pz-upd-item">
                <span class="pz-upd-kind" :data-kind="item.kind">
                  {{ RELEASE_KIND_LABELS[item.kind] }}
                </span>
                <div class="pz-upd-item-copy">
                  <strong>{{ item.title }}</strong>
                  <span>{{ item.detail }}</span>
                </div>
              </li>
            </ul>
          </article>
        </div>

        <footer class="pz-upd-footer">
          <span class="muted small">随时可在「设置 → 关于 → 更新说明」再次查看</span>
          <button type="button" class="primary pz-upd-confirm" @click="onClose">
            {{ manual ? '关闭' : '知道了，开始使用' }}
          </button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>
