---
description: PIZZA 启动器前端设计系统规范（视觉 Token、圆角、按钮、标签、图标与布局铁律）及工程工作流约定
---

# PIZZA 项目全局规则（Design System & Engineering Rules）

> 本文件由 Antigravity / AI 代理在每次对话中自动加载。**修改任何前端页面、组件、按钮、标签、图标或新增功能前，必须先逐条核对本规范，严禁凭直觉另造新风格。**

---

## 一、设计语言总纲：OKX × McLaren Clean Flat Pixel

- **视觉定位**：极致利落的扁平几何 + 微像素硬朗秩序感（Porcelain 浅瓷白 / Obsidian 曜石黑），强调色高对比点缀，**克制留白、层次分明、拒绝廉价渐变与浮夸特效**。
- **单一 Token 真源**：所有颜色、阴影、边框必须复用 `style.css` 与 `glass.css` 中已定义的 CSS 变量：
  - 表面与文字：`--bg`、`--card`、`--control`、`--surface`、`--hover`、`--selection`、`--ink`、`--muted`、`--dim`
  - 边框与投影：`--line`、`--line-strong`、`--divider`、`--card-specular`、`--control-shadow`、`--shadow`
  - 主题强调色：`--accent`、`--accent-text`、`--accent-wash`、`--sel-bg`、`--sel-ink`、`--sel-border`、`--cta-bg`、`--cta-ink`
  - 语义色：`--online`（在线绿）、`--error`（危险红）
- **严禁写死明暗色值**：禁止在通用组件中写死 `#fff` / `#000` / `rgba(0,0,0,...)` 而忽略 `:root[data-theme="dark"]` 适配；所有新组件必须同时在浅色 + 深色 + 粉/青/橙/绿/灰全部主题色下清晰可读。

---

## 二、圆角规范（同心圆角分级 + Token 唯一真源）

- **总原则**：**纵向嵌套按同心公式分级，横向同类元件绝对一致**。所有圆角必须引用 `style.css` `:root` 中定义的 `--radius-*` 变量，**禁止散写 `5px` / `7px` / `9px` / `11px` / `13px` / `14px` / `22px` 等魔数**。
- **同心圆角公式**：`R_外 = R_内 + padding`（反推 `R_内 = calc(R_外 - padding)`）。
  - 例：外槽 `padding: 3px; border-radius: var(--radius-md)`（`8px`）→ 内层选中项必须为 `calc(var(--radius-md) - 3px)`（`5px`）。
  - 例：外槽 `padding: 4px; border-radius: var(--radius-sub)`（`10px`）→ 内层选中项必须为 `calc(var(--radius-sub) - 4px)`（`6px`）。
  - 例：浮动下拉菜单 `padding: 6px; border-radius: var(--radius-card)`（`12px`）→ 菜单项必须为 `var(--radius-sm)`（`6px`）。

| CSS Token | 数值 | 适用角色与示例 |
| --- | --- | --- |
| `--radius-card` | `12px` | 主卡片、弹窗 `dialog`、浮层面板（`.card`、`.home-servers`、`.header-upd-pop`、`select::picker`） |
| `--radius-sub` | `10px` | 卡片内嵌套子块 / 列表行（`button.home-modpack`、`.home-server-row`、`.home-coop-box`、`.mp-steps`） |
| `--radius-md` | `8px` | 标准按钮、输入框、下拉框、分段槽外框（`button.primary`、`button.secondary`、`input`、`.home-side-tabs`、`.mp-seg-tabs`） |
| `--radius-sm` | `6px` | 小图标按钮、紧凑操作键、下拉选项、色块（`.home-server-icon-button`、`button.dt-icon-btn`、`select option`） |
| `--radius-xs` | `4px` | 极小功能键与微元素（`button.back-button`、`.window-control`） |
| **`--radius-badge`** | **`3px`** | **状态语义徽章、前置状态、成员芯片**（`.cd-type-badge`、`.dt-status-badge`、`.tasks-status-pill`、`.tc-member-chip`） |
| **`--radius-tag`** | **`2px`** | **核心版本号标签、次级属性标签**（`.home-server-version`、`.pill`、`.mp-engine-tag`） |
| **`--radius-icon`** | **`12.5%`** | **所有方形业务图标（强制比例统一）**：整合包、服务器、实例主卡、顶栏切换图标、下载缩略图、任务图标；内部 `<img>` 必带 `border-radius: inherit` |
| `--radius-pill` | `999px` | 仅限真正胶囊控件、圆点、细进度条、底部悬浮导航（**严禁**用于矩形信息标签或工具栏按钮） |

---

## 三、按钮规范（全站只允许 4 种按钮层级 + 1 种分段槽）

新增任何操作必须直接复用现有 class，**严禁每做一个新页面就发明一套新按钮样式**：

1. **主操作 CTA — `button.primary`**
   - 样式：`--cta-bg` 底 + `--cta-ink` 字 + `box-shadow: 3px 3px 0 0 var(--accent)`（标志性像素硬偏移投影）。
   - 交互：悬停 `translate(-1px, -1px)` 投影 `4px`；按下 `translate(2px, 2px)` 投影 `1px`。
   - **节制原则**：每张卡片或弹窗最多 **1 个** 主 CTA；**禁止**用整块高饱和 `--sel-bg` 大粉/大青按钮直接盖在普通白色卡片顶部与下方版本号标签抢色！
2. **次操作 — `button.secondary`**
   - 样式：`--control` 底 + `1px solid var(--line)` + `--control-shadow`，`border-radius: 8px`，`font-weight: 600`。
   - 浅色模式悬停遵守既有规则（墨黑反色 / 边框加深，不刺眼）。
3. **轻操作 / 图标键 — `button.ghost`**
   - 样式：透明底 + `--muted` 字，悬停变 `--ink` 并显现轻底色；列表项里的辅助操作（如服务器行 `⋯`）优先平时弱化/悬停显现，减少视觉噪音。
4. **危险操作 — `button.danger` / `button.primary.stop-game`**
   - 仅用于「删除 / 结束游戏 / 关闭房间 / 断开连接」，使用 `--error` 语义色。
5. **双入口 / 多模式切换 — 统一分段槽（Segmented Control）**
   - 必须采用 **外层 `--surface` 浅底槽（`padding: 3px; border-radius: 8px`）+ 选中项 `--card` 实体块（轻微阴影）** 的结构（参照首页整合包「热门 / 最新更新」或联机 Tab），**禁止**把一个大粉块和一个大白框硬拼在同一行。

---

## 四、标签与徽章规范（Tags & Badges）

1. **核心版本号标签**（主卡版本、首页服务器分组版本）：
   - 统一 `background: var(--sel-bg); color: var(--sel-ink); border: 1px solid var(--sel-border); border-radius: 2px; font-family: var(--font-mono); font-weight: 800;`
2. **次级属性标签**（加载器、Java 版本、分类标签）：
   - 统一 `background: var(--surface); color: var(--muted); border: 1px solid var(--line); border-radius: 2px; font-family: var(--font-mono); font-weight: 600;`
3. **状态语义标签**（正式版 / 测试版 / 联机状态 / 已安装依赖）：
   - 统一 `border-radius: 3px; height: 19px; padding: 0 6px; font-size: 10.5px; font-weight: 700;`（复用 `.cd-type-badge` 体系）。

---

## 五、图标规范（Single Source of Truth — 严禁风格混杂）

1. **唯一图标库**：所有业务图标必须注册在 [frontend/icons.ts](frontend/icons.ts) 并通过 `<PxIcon name="..." />`（Vue）或 `pxIcon('...')`（TSX）调用。
2. **统一笔触基因**：
   - `viewBox="0 0 24 24"`、`fill="none"`、`stroke="currentColor"`、`stroke-width="2"`、`stroke-linecap="square"`、`stroke-linejoin="miter"`。
   - 保持**硬朗、方正、几何像素风**；**严禁**在页面里随手粘贴圆润 Lucide SVG、Material SVG 或用 Emoji（如 🔥✨🎮）替代 UI 图标。
3. **禁止擅自修改既有品牌/导航图标外形**：
   - 未经用户明确要求更换造型，绝不把既有的方块/像素图标改圆或改画风（例如顶栏 `Navigation.vue` 的方块滑块图标必须保持原造型）。
4. **草方块 vs 自定义实心图标的光学等大规则**：
   - 默认草方块/命令方块 PNG（`96×96`）带透明边距，有效视觉面积仅 `49%`。凡是与自定义实心方形 Logo 混排的位置必须做光学补偿：
     - 首页顶部圆形实例切换栏：草方块 `32×32` vs 已加载 `<img>` 收为 `24×24`。
     - 首页主卡大图标（外框固定 `104×104` 防跳动）：草方块 `100%` vs 已加载 `<img>` 居中 `82×82`。

---

## 六、布局、排版与文案铁律

1. **并排卡片视觉等重**：两列并排的卡片内容密度必须大致均衡，**严禁**一侧有表单/步骤而另一侧留出大片空白空洞；如果两个动作权重不对等或互斥，改用「微步骤引导填充」或「分段 Tab 单舱切换」。
2. **可折叠区域必须有明确视觉提示**：`<details>` / 手风琴折叠条右侧必须有清晰的展开/收起图标（`PxIcon` 箭头或明确标签），让用户一眼知道可点击。
3. **文案去工程化、去冗余括号**：
   - 禁止在卡片标题里堆叠技术括号，例如把 `跨网开房（陶瓦联机）` 写成简洁标题 **`创建房间`** + 独立的副标题/状态徽章。
   - 首页主卡底部 Mod 数量统一格式为 **`X / Y 个 Mod 已启用`**（不再按是否全启用拆成两种文案）。
4. **克制动效**：保留已有弹簧导航与平滑过渡，**永久禁用**干扰阅读的文字磁吸效果（`magneticTitle` 已移除）。
5. **滚动条统一细弱化**：所有局部滚动容器必须配置 `scrollbar-width: thin` 及柔和滑块色，禁止出现粗灰原生滚动条贴边。

---

## 七、开发、测试与清理约定

- **技术栈**：纯 Tauri v2 + Rust + Vue 3 + TypeScript（旧 Electron 架构已彻底移除）。
- **构建与预览**：
  - 前端修改后务必运行 `npm run build:ui`（`vue-tsc --noEmit && vite build`）；Rust 修改后运行 `cargo test --lib` 并预编译调试版（若用户开着 `Pizza.exe` 占用文件，**绝不强杀用户窗口**，提示用户关闭后双击桌面 `PIZZA-预览版` 即可）。
- **数据目录与产物**：
  - 默认数据目录为 `%APPDATA%\Pizza Launcher`（仅 EXE 同级存在 `portable.txt` 时启用便携模式）；正式单文件 EXE 为 `Pizza.exe`，同步打包 `Pizza-Windows-x64.zip`。
  - `frontend-dist/` 已加入 `.gitignore`，禁止重新提交编译产物进 Git。
- **定期清理磁盘**：每次正式发版或大测试完成后，主动清理 `src-tauri\target\release` 与 `%TEMP%` 下的测试临时残留，防止 C 盘爆满。
