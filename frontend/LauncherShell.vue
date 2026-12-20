<script setup lang="ts">
import { brandLogo } from './icons'
</script>

<template>
  <div class="atmosphere" aria-hidden="true">
    <canvas id="dot-matrix-canvas" class="dot-matrix-canvas"></canvas>
    <i></i><i></i><i></i>
  </div>
  <div id="big-screen-root"></div>
  <header class="app-header">
    <div class="header-brand-group">
      <button class="brand" type="button" data-route="home">
        <svg class="brand-matrix" :viewBox="brandLogo.viewBox" fill="none" overflow="visible" aria-hidden="true">
          <g class="brand-pizza-slice">
            <path class="brand-pizza-backing" :d="brandLogo.backing" />
            <path class="brand-pizza-outline" :d="brandLogo.outline" />
            <path class="brand-pizza-crust" :d="brandLogo.crust" />
            <path class="brand-matrix-core" :d="brandLogo.pepperoni" />
          </g>
        </svg><span>PIZZA</span>
      </button>
      <div id="header-update"></div>
    </div>
    <div id="header-nav-slot" class="header-nav-slot"></div>
    <div class="header-tools row">
      <div id="header-downloads"></div>
      <div id="header-actions" class="row"></div>
    </div>
    <div id="window-controls" class="window-controls" role="group" aria-label="窗口控制" hidden>
      <button
        type="button"
        class="window-control"
        data-action="window-control"
        data-command="minimize"
        aria-label="最小化"
        title="最小化"
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" stroke-linecap="square" stroke-linejoin="miter"><path d="M3 8h10" /></svg>
      </button>
      <button
        type="button"
        class="window-control"
        data-action="window-control"
        data-command="toggle-maximize"
        aria-label="最大化"
        title="最大化"
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" stroke-linecap="square" stroke-linejoin="miter">
          <rect class="maximize-glyph" x="3.5" y="3.5" width="9" height="9" />
          <path class="restore-glyph" d="M6 5.5v-2h6.5v6.5h-2M3.5 6h6.5v6.5h-6.5z" />
        </svg>
      </button>
      <button
        type="button"
        class="window-control"
        data-action="window-control"
        data-command="close"
        aria-label="关闭窗口"
        title="关闭窗口"
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" stroke-linecap="square" stroke-linejoin="miter"><path d="M4 4 12 12M12 4 4 12" /></svg>
      </button>
    </div>
  </header>
  <main id="page" tabindex="-1"></main>
  <svg class="glass-filters" width="0" height="0" aria-hidden="true">
    <defs>
      <filter id="nav-refraction" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB" x="0" y="0">
        <feImage result="map" preserveAspectRatio="none" />
        <feDisplacementMap
          in="SourceGraphic"
          in2="map"
          scale="4"
          xChannelSelector="R"
          yChannelSelector="G"
          result="redWarp"
        />
        <feColorMatrix
          in="redWarp"
          type="matrix"
          values="1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0"
          result="red"
        />
        <feDisplacementMap
          in="SourceGraphic"
          in2="map"
          scale="3.6"
          xChannelSelector="R"
          yChannelSelector="G"
          result="greenWarp"
        />
        <feColorMatrix
          in="greenWarp"
          type="matrix"
          values="0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0"
          result="green"
        />
        <feDisplacementMap
          in="SourceGraphic"
          in2="map"
          scale="3.2"
          xChannelSelector="R"
          yChannelSelector="G"
          result="blueWarp"
        />
        <feColorMatrix
          in="blueWarp"
          type="matrix"
          values="0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0"
          result="blue"
        />
        <feBlend in="red" in2="green" mode="screen" result="redGreen" />
        <feBlend in="redGreen" in2="blue" mode="screen" />
      </filter>
      <filter
        id="hero-button-refraction"
        x="0%"
        y="0%"
        width="100%"
        height="100%"
        color-interpolation-filters="sRGB"
      >
        <feImage x="0" y="0" width="100%" height="100%" result="lensMap" preserveAspectRatio="none" />
        <feDisplacementMap
          in="SourceGraphic"
          in2="lensMap"
          scale="3.5"
          xChannelSelector="R"
          yChannelSelector="G"
        />
      </filter>
    </defs>
  </svg>
  <footer class="app-footer">
    <nav id="nav" class="main-nav glass" aria-label="主导航"></nav>
    <button
      id="back-to-top"
      class="primary"
      type="button"
      data-action="back-to-top"
      aria-label="回到顶部"
      title="回到顶部"
      hidden
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="square"
        stroke-linejoin="miter"
        aria-hidden="true"
      >
        <path d="M5 4 H19 M12 20 V8 M7 13 L12 8 L17 13" />
      </svg>
    </button>
  </footer>
  <div class="notice-stack">
    <div id="notice" class="app-toast" role="status" aria-live="polite" hidden></div>
    <aside id="pack-update-notice" class="app-toast" aria-label="整合包更新提醒" hidden></aside>
  </div>
  <section id="account-panel" class="account-panel card" popover="auto" aria-label="账号"></section>
  <div id="pack-drop" class="pack-drop" role="status" hidden>
    <div class="card">
      <b>松开以导入整合包</b><span class="muted">支持一次拖入多个 .mrpack 或 .zip 文件</span>
    </div>
  </div>
  <dialog id="dialog"></dialog>
</template>
