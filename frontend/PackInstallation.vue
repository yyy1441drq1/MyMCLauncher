<script setup lang="ts">
import { computed } from 'vue'
import TaskActions from './TaskActions.vue'
import TasksHeading from './TasksHeading.vue'
import PixelLoader from './PixelLoader.vue'
import { bytes, taskActive, taskLabel, taskLabels } from './tasks'
import type { Task } from './tasks'

type PackTask = Task & { pack: NonNullable<Task['pack']> }
const props = defineProps<{ jobs: Task[]; paused: boolean; back?: string }>()
const jobs = computed(() => props.jobs.filter((item): item is PackTask => Boolean(item.pack)))
const packActions: Record<string, string> = { online: '在线安装', update: '更新整合包', restore: '恢复备份' }
const formats: Record<string, string> = { modrinth: 'Modrinth', curseforge: 'CurseForge', hmcl: 'HMCL', launcher: '启动器实例', manual: '游戏目录' }
const symbols: Partial<Record<Task['status'], string>> = { done: '■', failed: '!', running: '↓' }
const metrics = computed(() => {
  let progress = 0, speed = 0
  let remaining: number | null = null
  for (const item of jobs.value) {
    progress += item.progress || 0
    speed += item.speed || 0
    if (item.remaining != null) remaining = (remaining ?? 0) + item.remaining
  }
  return {
    progress: Math.round(progress / (jobs.value.length || 1)),
    speed: (speed < 1024 ? speed + ' B' : bytes(speed)) + '/s',
    remaining: remaining ?? '—',
  }
})
const overallState = computed<'running' | 'paused' | 'done' | 'failed'>(() => {
  if (!jobs.value.length) return 'running'
  if (jobs.value.every((item) => item.status === 'done')) return 'done'
  if (jobs.value.some((item) => item.status === 'running')) return 'running'
  if (props.paused || jobs.value.some((item) => item.status === 'paused')) return 'paused'
  if (jobs.value.some((item) => item.status === 'failed')) return 'failed'
  return 'running'
})
</script>

<template>
  <TasksHeading title="整合包安装" :back="back" :paused="paused" :active="jobs.some(taskActive)"/>
  <div class="pack-install-layout">
    <aside class="card pack-install-metrics">
      <div>
        总进度<strong>{{ metrics.progress }}%</strong>
        <div class="ht-bar pack-total-bar" role="progressbar" aria-label="总进度"
          :aria-valuenow="metrics.progress" aria-valuemin="0" aria-valuemax="100">
          <div class="ht-bar-fill"
            :class="{
              'is-done': overallState === 'done',
              'is-paused': overallState === 'paused',
              'is-failed': overallState === 'failed',
            }"
            :style="{ width: Math.max(0, Math.min(100, metrics.progress)) + '%' }">
          </div>
        </div>
      </div>
      <div>下载速度<strong>{{ metrics.speed }}</strong></div>
      <div>剩余文件<strong>{{ metrics.remaining }}</strong><small>当前批次</small></div>
    </aside>
    <div class="stack">
      <section v-for="item of jobs" :key="item.id" class="card pack-install-job">
        <div class="row spread">
          <div class="grow">
            <h2 class="summary">{{ item.pack.name }}</h2>
            <p class="muted small">{{ formats[item.pack.format] || '整合包' }} · {{ packActions[item.pack.action] || '本地导入' }}</p>
          </div>
          <button v-if="item.status === 'failed' && !item.missingFiles?.length" type="button"
            class="secondary" data-action="retry-pack" :data-id="item.id">重试</button>
          <span v-else class="pill" :class="{ active: item.status === 'running' || item.priority }">{{ taskLabel(item) }}</span>
        </div>
        <div v-if="taskActive(item) || item.missingFiles?.length" class="row wrap task-info"><TaskActions :item="item"/></div>
        <ol v-if="item.steps?.length">
          <li v-for="(step, index) of item.steps" :key="index" class="pack-install-step" :data-status="step.status">
            <span class="pack-step-icon" aria-hidden="true">{{ symbols[step.status] || '○' }}</span>
            <div class="grow">
              <b>{{ step.label }}</b>
              <div v-if="step.detail && step.detail !== step.label" class="small muted">{{ step.detail }}</div>
            </div>
            <template v-if="step.status === 'running' && step.progress != null && item.status === 'running'">
              <div class="ht-bar pack-step-bar" role="progressbar" :aria-label="step.label"
                :aria-valuenow="step.progress" aria-valuemin="0" aria-valuemax="100">
                <div class="ht-bar-fill" :style="{ width: Math.max(0, Math.min(100, step.progress)) + '%' }"></div>
              </div>
              <span>{{ step.progress }}%</span>
            </template>
            <span v-else class="muted">{{ taskLabels[step.status === 'running' && item.status !== 'running' ? item.status : step.status] }}</span>
          </li>
        </ol>
        <p v-if="item.status === 'failed'" class="notice-error" role="alert">{{ item.detail }}</p>
      </section>
      <div v-if="!jobs.length" class="empty"><PixelLoader label="正在准备安装任务" /></div>
    </div>
  </div>
</template>
