---
description: PIZZA 启动器前端设计系统规范（视觉 Token、层级、圆角、排版、按钮、标签、图标、动效、交互反馈与工程约定）
---

# PIZZA 项目全局规则（Design System & Engineering Rules）

> 本文件由 Antigravity / AI 代理在每次对话中自动加载。**修改任何前端页面、组件、按钮、标签、图标或新增功能前，必须先逐条核对本规范，严禁凭直觉另造新风格。**

---

## 一、设计语言总纲：Clean Flat Pixel（扁平几何微像素）

- **视觉定位**：极致利落的扁平几何 + 微像素硬朗秩序感（Porcelain 浅瓷白 / Obsidian 曜石黑），强调色高对比点缀，**克制留白、层次分明、拒绝廉价渐变与浮夸特效**。
- **零描边、零分割线、零装饰线条铁律（Zero Strokes, Zero Dividers & Zero Decorative Bars）**：
  - **严禁使用任何装饰性边框描边（`border: 1px solid ...`）、环形光垫/假描边（`box-shadow: 0 0 0 Npx ...`）、分割线（`border-top / border-bottom / border-left`）以及任何横线、竖线或底部指示条（如在选项、头像、版本号前/下/侧附加横条、竖标、下划线或指示点）**。
  - 界面层次与选中/悬浮反馈完全依靠 **表面色阶差（Tonal Layering）+ 柔和环境投影（`--shadow`）+ 留白间距（`gap`）** 建立：
    1. `--bg`：页面最底层画布
    2. `--card`：主内容卡片 / 弹窗（无描边，仅靠 `--card-specular` + `--shadow` 自然浮起）
    3. `--surface` / `--control`：卡片内嵌子块、输入框、次按钮、分段槽底、底部入口条、标签底（无描边，靠浅灰/深曜石色阶与 `--card` 清晰分层）
    4. `--seg-active` / `--seg-active-ink`：分段槽内浮起滑块（浅色黑底白字 `#000 / #fff`，深色提亮曜石 `#2a2a38 / #f5f6f8` + 细腻投影）；输入框聚焦浮起底使用 `--input-focus-bg`
  - 仅在键盘聚焦 `:focus-visible` 时允许使用柔和聚焦环（`outline` / `box-shadow`），常态一律零描边。
- **单一 Token 真源**：所有颜色、阴影必须复用 `style.css` 与 `glass.css` 中已定义的 CSS 变量：
  - 表面与文字：`--bg`、`--card`、`--control`、`--surface`、`--input-focus-bg`、`--seg-active`、`--seg-active-ink`、`--hover`、`--selection`、`--ink`、`--muted`、`--dim`
  - 投影：`--card-specular`、`--shadow`、`--focus-lift`、`--nav-shadow`
  - 主题强调色：`--accent`、`--accent-text`、`--accent-wash`、`--sel-bg`、`--sel-ink`、`--cta-bg`、`--cta-ink`、`--cta-hover`
  - 语义色：`--online`（在线绿 / 成功）、`--error`（危险红 / 错误）
- **严禁写死明暗色值**：禁止在通用组件中写死 `#fff` / `#000` / `rgba(0,0,0,...)` 而忽略 `:root[data-theme="dark"]` 适配；所有新组件必须同时在**浅色 + 深色 + 荧光橙/蓝/绿/粉/自定义强调色**下清晰可读。

---

## 二、圆角规范（阶梯降一档嵌套 + Token 唯一真源）

- **总原则**：**纵向嵌套按 Token 阶梯降一档（外大内小，差 2px），横向同类元件绝对一致**。所有圆角必须引用 `style.css` `:root` 中定义的 `--radius-*` 变量，**禁止散写 `5px` / `7px` / `9px` / `11px` / `13px` / `14px` / `22px` 等魔数**。
- **大厂光学同心规则（拒绝机械硬减）**：嵌套圆角以「视觉饱满 + 角部贴合」为先，按 Token 阶梯自然降一档（差 2px），不强行用 `R_外 - padding` 把小控件削尖：
  - 主卡片 `var(--radius-card)`（`12px`）→ 卡片内子块 / 分段槽外框 `var(--radius-sub)`（`10px`）→ 标准按钮 / 输入框 / 分段槽内浮块 `var(--radius-md)`（`8px`）→ 小图标键 / 下拉选项 `var(--radius-sm)`（`6px`）。
  - 例：**所有水平分段槽统一采用方案 1**：外槽 `padding: 3px; border-radius: var(--radius-sub)`（`10px`）+ 内浮块 `border-radius: var(--radius-md)`（`8px`），内块与全站标准按钮曲率完全一致。
  - 例：浮动下拉菜单 `padding: 6px; border-radius: var(--radius-card)`（`12px`）→ 菜单选项 `var(--radius-sm)`（`6px`）。

| CSS Token | 数值 | 适用角色与示例 |
| --- | --- | --- |
| `--radius-card` | `12px` | 主卡片、弹窗 `dialog`、浮层面板（`.card`、`.home-servers`、`.header-upd-pop`、`select::picker`） |
| `--radius-sub` | `10px` | 卡片内嵌套子块 / 列表行 / **分段槽外框**（`button.home-modpack`、`.home-server-row`、`.home-side-tabs`、`.mp-seg-tabs`） |
| `--radius-md` | `8px` | 所有标准按钮（`>=36px`，含首页主卡「启动游戏」与设置键、返回键）、输入框、下拉框、**分段槽内浮块** |
| `--radius-sm` | `6px` | 紧凑操作键与小图标按钮（`26px–34px`）、下拉选项、色块（`.home-server-icon-button`、`button.dt-icon-btn`、`select option`） |
| `--radius-xs` | `4px` | 仅限窗口控制键（`.window-control`）与极微元素，**禁止用于常规业务按钮** |
| **`--radius-badge`** | **`3px`** | **状态语义徽章、前置状态、成员芯片**（`.cd-type-badge`、`.dt-status-badge`、`.tasks-status-pill`、`.tc-member-chip`） |
| **`--radius-tag`** | **`2px`** | **核心版本号标签、次级属性标签**（`.home-server-version`、`.pill`、`.mp-engine-tag`） |
| **`--radius-icon`** | **`12.5%`** | **所有方形业务图标（强制比例统一）**：整合包、服务器、实例主卡、顶栏切换图标、下载缩略图、任务图标；内部 `<img>` 必带 `border-radius: inherit` |
| `--radius-pill` | `999px` | 仅限真正胶囊控件、圆点、细进度条、底部悬浮导航（**严禁**用于矩形信息标签或工具栏按钮） |

---

## 三、间距、尺寸与排版阶梯（Spacing, Sizing & Typography）

- **4px 基准网格**：容器间距与内边距统一落在 `4 / 8 / 12 / 16 / 20px` 节奏（主卡片内边距 `14px`–`20px`，卡片间距 `12px`–`16px`，表单项间距 `10px`–`12px`）。
- **控件高度分级**：
  - 紧凑行内按钮 / 分段 Tab：`26px`–`30px`
  - 工具栏按钮 / 侧栏输入框：`32px`–`36px`
  - 标准主 CTA / 表单输入框：`38px`–`44px`
- **字号、字重与行高阶梯**：
  - 页面主标题 `h1`：`22px`–`24px`，`font-weight: 800`–`850`，`line-height: 1.2`，`letter-spacing: -0.025em`
  - 卡片标题 `h2`：`15px`–`16px`，`font-weight: 800`，`line-height: 1.3`
  - 子区块标题 `h3` / 列表主名：`13px`–`14px`，`font-weight: 700`–`750`，`line-height: 1.3`
  - 正文与说明：`12.5px`–`13.5px`，`line-height: 1.45`–`1.5`（辅助说明用 `--muted`）
  - 微型标签与元数据：`10.5px`–`11.5px`，`font-weight: 700`–`800`，`line-height: 1`–`1.2`
- **动态数字强制等宽**：所有进度百分比、下载速度、在线人数、端口、联机码、计时与版本号必须启用 `font-variant-numeric: tabular-nums`（编码/地址另加 `.mono` / `var(--font-mono)`），防止实时刷新时左右抖动。
- **单行截断防爆框**：卡片内动态名称（实例名、服务器名、联机码、文件路径）必须加 `min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;`，并补齐完整 `title` 提示。

---

## 四、按钮规范（全站只允许 4 种按钮层级 + 1 种分段槽）

新增任何操作必须直接复用现有 class，**严禁每做一个新页面就发明一套新按钮样式**：

1. **主操作 CTA — `button.primary`**
   - 样式：`--cta-bg` 底 + `--cta-ink` 字 + `border-radius: var(--radius-md)` + `box-shadow: 3px 3px 0 0 var(--accent)`（标志性像素硬偏移投影）。
   - 交互：悬停 `translate(-1px, -1px)` 投影 `4px`；按下 `translate(2px, 2px)` 投影 `1px`。
   - **节制原则**：每张卡片或弹窗最多 **1 个** 主 CTA；**禁止**用整块高饱和 `--sel-bg` 大色块按钮盖在普通白色卡片顶部与下方版本号标签抢色。
2. **次操作 — `button.secondary`**
   - 样式：`--control` 纯色块底 + **无描边（`border: 0`）** + `border-radius: var(--radius-md)`，`font-weight: 600`。
   - 悬停靠色阶加深（浅色 `--selection` / 深色 `--selection`），不画边框线。
3. **轻操作 / 图标键 — `button.ghost`**
   - 样式：透明底无描边 + `--muted` 字，悬停变 `--ink` 并显现轻底色；小图标键圆角统一 `var(--radius-sm)`；列表项里的辅助操作（如服务器行 `⋯`）优先平时弱化、悬停/聚焦显现，减少视觉噪音。
4. **危险操作 — `button.danger` / `button.primary.stop-game`**
   - 仅用于「删除 / 结束游戏 / 关闭房间 / 断开连接」，使用 `--error` 语义色（轻底无描边）；不可逆破坏操作需二次确认。
5. **双入口 / 多模式切换 — 统一滑动分段槽（Segmented Control，全站唯一样式 + 统一弹簧滑块动画）**
   - 所有水平分段切换必须接入 [frontend/segmented-tabs.ts](frontend/segmented-tabs.ts) 与 `glass.css` 统一选择器列表（禁止私自写独立分段样式或静态切换）。
   - 外槽：`background: var(--surface); border: 0; padding: 3px; border-radius: var(--radius-sub);`（`10px`）。
   - 滑动浮块（`::before`）：统一 `--seg-active` 实体浮块（浅色黑底白字 / 深色提亮曜石白字）+ `border-radius: var(--radius-md)`（`8px`）+ 细腻阴影 + `var(--dur-panel) var(--spring)` 弹簧滑动（自动测量激活项精确坐标与宽度，在 `prefers-reduced-motion: reduce` 下关闭过渡）。
   - 按钮项：`background: transparent; color: var(--muted); border-radius: var(--radius-md);`，**悬浮时仅文字平滑变为 `--ink`（无背景灰块或强调色块）**；激活态字重 `750`、`color: var(--seg-active-ink)`，严禁涂成大块高饱和 `--sel-bg`。
6. **布尔开关 — 统一像素状态指示胶囊（方案 4 · 全站唯一真源，严禁另写独立开关样式）**
   - 所有设置项、模组启用、键位策略开关必须统一使用原生 `<input type="checkbox" class="pizza-switch">`（以及已接入统一选择器的 `.form-row` / `.section > .row` / `.list-row` / `.mod-enable-switch`）。
   - 统一样式：`46×24px` 零描边全圆角胶囊（`var(--radius-pill)`），关闭为柔和中性轨道 + 右侧 `6×6px` 空心像素方块 `□`；开启为 `--accent` 实心轨道（带柔和主题微光）+ 左侧 `2×10px` 竖条像素 `I`；内部 `18×18px` 纯白圆形滑块以 `--spring` 滑动并带按压 `scaleX(1.16)` 微拉伸反馈。

---

## 五、标签与徽章规范（Tags & Badges）

1. **核心版本号标签**（主卡版本、首页服务器分组版本）：
   - 统一 `background: var(--sel-bg); color: var(--sel-ink); border: 0; border-radius: var(--radius-tag); font-family: var(--font-mono); font-weight: 800;`
2. **次级属性标签**（加载器、Java 版本、分类、引擎版本标签）：
   - 统一 `background: var(--surface); color: var(--muted); border: 0; border-radius: var(--radius-tag); font-family: var(--font-mono); font-weight: 600;`
3. **状态语义徽章**（正式版 / 测试版 / 下载状态 / 联机成员 / 已安装依赖）：
   - 统一 `border: 0; border-radius: var(--radius-badge); height: 19px–22px; padding: 0 7px; font-size: 10.5px–11.5px; font-weight: 700;`（复用 `.cd-type-badge` / `.dt-status-badge` 体系）。

---

## 六、图标规范（Single Source of Truth — 严禁风格混杂）

1. **唯一图标库**：所有业务图标必须注册在 [frontend/icons.ts](frontend/icons.ts) 并通过 `<PxIcon name="..." />`（Vue）或 `pxIcon('...')`（TSX）调用。
2. **统一笔触基因**：
   - `viewBox="0 0 24 24"`、`fill="none"`、`stroke="currentColor"`、`stroke-width="2"`、`stroke-linecap="square"`、`stroke-linejoin="miter"`。
   - 保持**硬朗、方正、几何像素风**；**严禁**在页面里随手粘贴圆润第三方 SVG 或用 Emoji（如 🔥✨🎮）替代 UI 图标。
3. **禁止擅自修改既有品牌/导航图标外形**：
   - 未经用户明确要求更换造型，绝不把既有的方块/像素图标改圆或改画风（例如顶栏 [Navigation.vue](frontend/Navigation.vue) 的方块滑块图标必须保持原造型）。
4. **草方块 vs 自定义实心图标的光学等大规则**：
   - 默认草方块/命令方块 PNG（`96×96`）带透明边距，有效视觉面积仅 `49%`。凡是与自定义实心方形 Logo 混排的位置必须做光学补偿：
     - 首页顶部圆形实例切换栏：草方块 `32×32` vs 已加载 `<img>` 收为 `24×24`。
     - 首页主卡大图标（外框固定 `104×104` 防跳动）：草方块 `100%` vs 已加载 `<img>` 居中 `82×82`。

---

## 七、动效系统规范（Motion System）

动效的核心职责是**建立空间因果与提供即时触感反馈**，而非堆砌装饰动画：

1. **双曲线唯一真源（`style.css` `:root`）**：
   - **`var(--ease-out)`**（`cubic-bezier(0.23, 1, 0.32, 1)`）：用于透明度淡入淡出、颜色/边框过渡、进度条推进、列表展开与普通位移。
   - **`var(--spring)`**（物理弹簧 `linear(...)`）：用于带物理回弹的控件（导航滑块、弹窗/浮层弹出、下拉箭头旋转、开关拨动、卡片按压回弹）。
   - 除匀速加载/旋转外，禁止随意手写 `linear` 或拖沓的 `ease-in-out`。
2. **四档时长 Token（`style.css` `:root`）**：

   | CSS Token | 数值 | 适用场景 |
   | --- | --- | --- |
   | `--dur-fast` | `120ms` | 微交互：按钮 hover/active、边框与背景变色、小图标缩放 |
   | `--dur-base` | `180ms` | 常规状态切换：Tab 激活、浮层淡入淡出、悬停显隐按钮 |
   | `--dur-panel` | `240ms` | 浮层与弹窗弹出/收起、下拉菜单展开、手风琴抽屉展开 |
   | `--dur-slow` | `360ms` | 导航弹簧指示条、页面级路由切换、进度条平滑推进 |

3. **GPU 合成性能与可中断性铁律**：
   - 位移与缩放动画**只允许**驱动 `transform`（`translate` / `scale` / `rotate`）与 `opacity`，禁止动画化 `top / left / margin / padding / width / height` 触发高频重排（手风琴展开统一采用 `grid-template-rows` + `opacity`）。
   - **可中断性（Interruptibility）**：状态切换动画必须使用 CSS Transition / 可中断弹簧驱动，用户连续快速点击 Tab 或按钮时必须立即平滑转向，严禁队列堆积或卡死等待。
   - 浮层与弹窗必须从触发源方向自然弹出（设置 `transform-origin` + `opacity` + 轻微 `translateY` / `scale(0.97→1)`）。
4. **克制原则与动效禁区**：
   - 桌面工具交互节奏必须轻快干脆，**常规 UI 过渡严禁超过 `400ms`**。
   - 永久禁用干扰阅读的文字磁吸（`magneticTitle`）、大面积背景闪烁或弹跳噱头。
   - 常驻呼吸/脉冲动效仅允许用于 `6px–8px` 状态指示点（如联机/下载活跃态），节奏保持舒缓（`1.6s–1.8s`）。
5. **减少动态效果与节能降级（强制）**：
   - 所有位移动画、循环 shimmer、脉冲呼吸点必须尊重 `@media (prefers-reduced-motion: reduce)`（关闭位移与循环闪烁，仅保留静态或轻淡入状态）。
   - 背景画布类动效（如点阵背景）在窗口失焦或开启减少动效时必须自动暂停，避免空转占用 GPU。
6. **防图标抽搐与防缩放抖动铁律（Anti-Twitch & Anti-Jitter Law — 严禁复发）**：
   - **禁止悬停位移逃离命中区**：任何按钮、图标或卡片禁止在 `:hover` 时把自身点击命中区域平移离开鼠标指针（例如直接给可点击容器加 `translateY(-2px)` / `translateX(±4px)` 导致指针落在边缘时反复触发 hover/leave 抽搐）；如确需悬浮位移，必须由静止外层承接 `:hover`，仅移动内部 `pointer-events: none` 的视觉子层。
   - **像素头像（`.skin-face`）与像素图标防抽搐铁律**：Minecraft 皮肤头部为 `8×8` 像素且通过 `width: 800%` 裁剪渲染，**头像容器宽高必须严格取 `8` 的整数倍（`32 / 40 / 48 / 64px`，严禁 `34 / 38 / 44px` 等半像素倍数）**；**严禁**对 `.skin-face` 或其祖先容器施加 `:hover` `scale()` 缩放动画，也**严禁**对包含 `.skin-face` 的底栏使用 `left: 50%; transform: translateX(-50%)` 亚像素居中（窗口宽高为奇数时必然产生 `0.5px` 偏移导致头像像素抽搐），必须使用 `inset-inline: 0; margin-inline: auto; width: fit-content;` 锁定整数像素坐标。
   - **禁止窗口放大/缩小/最大化时触发顶栏与图标高频重绘**：Rust `WindowEvent::Resized` 仅在 `is_maximized()` 真实变化时才推送状态快照；前端对顶栏按钮（更新胶囊、壁纸入口、下载胶囊、窗口三键）必须做严格脏检查，状态未变严禁重复 `paint()` 重建节点；窗口最大化/还原按钮（`.window-control`）图标尺寸锁定整数像素，禁止在尺寸切换时播放多余位移动画。

---

## 八、交互状态、反馈与无障碍规范（States, Feedback & A11y）

1. **交互五态与全站悬浮效果矩阵（Hover Matrix）**：所有可点击元素必须明确定义 `default` / `:hover` / `:active` / `:focus-visible`（清晰聚焦环 `--neutral-focus`）/ `:disabled`（降透明、禁用悬停位移与阴影），且同类控件悬浮效果全站唯一：

   | 控件类型 | `:hover` 统一规则 | `:active` / 聚焦统一规则 |
   | --- | --- | --- |
   | 主 CTA（`button.primary`） | `translate(-1px, -1px)` + 硬像素阴影增至 `4px` | `translate(2px, 2px)` + 阴影收至 `1px` |
   | 次按钮（`button.secondary`） | 浅色走 `--light-hover-bg` / 深色走 `--hover`（零描边） | 轻微按压回馈（不跳饱和色） |
   | 轻按钮 / 图标键（`button.ghost`） | 透明 → `--hover` 轻底 + 文字 `--muted → --ink`（危险键走 `--error` 12% 轻红底） | `scale(0.94)` 轻按回弹 |
   | 分段槽（未选中项 / 选中项） | 未选项**仅文字 `--muted → --ink`（无背景块）**；选中项保持 `--seg-active` 稳定不变色 | 立即切换弹簧滑块 |
   | **输入框 / 下拉框（方案 C）** | 凹槽底色 `--control → --selection`（零描边，严禁用 `background` 简写覆盖竖标） | **浮起至 `--input-focus-bg` + `--focus-lift` 柔和投影 + 左侧 `3px × 16px` 强调色像素竖标弹簧展开 + 文字轻移至 `16px`**（与全站 `h1` 左侧竖标同源） |
   | 可点击列表行 / 卡片 | 轻底 `--hover` 或背景微提亮，按需显现行内次级图标（如 `⋯`） | 无夸张位移 |
2. **四大界面状态统一**：
   - **加载态（Loading）**：统一使用 `<PixelLoader />` 或 `pixelLoader()`，禁止另造旋转圆圈 spinner。
   - **空状态（Empty）**：居中图标框（`border-radius: var(--radius-icon)`）+ 简明标题 + 一行引导说明 + 最多 1 个操作按钮。
   - **错误态（Error）**：行内错误统一使用 `class="small notice-error" role="alert"`；禁止使用浏览器原生 `alert()` / `confirm()` / `prompt()`。
   - **成功/瞬时提示（Toast）**：统一通过 `notify(...)` 轻提示反馈（如复制成功、切换模式、已加入下载队列）。
3. **无障碍与键盘友好**：
   - 仅含图标的按钮必须提供 `aria-label` 与 `title`，内部图标带 `aria-hidden="true"`。
   - 分段切换必须带 `role="tablist"` / `role="tab"` / `aria-selected`；开关按钮带 `aria-pressed`。
   - 动效与过渡必须遵守 `@media (prefers-reduced-motion: reduce)`，避免无休止高频闪烁。

---

## 九、布局、文案与滚动条铁律

1. **并排卡片视觉等重**：两列并排卡片的内容密度必须大致均衡，**严禁**一侧有表单/步骤而另一侧留出大片空白空洞；权重不对等或互斥的流程统一改为「居中单舱 + 分段 Tab 切换」。
2. **可折叠区域必须有明确视觉提示**：`<details>` / 手风琴折叠条右侧必须有清晰的展开/收起图标（`PxIcon` 箭头或明确标签），让用户一眼知道可点击。
3. **文案去工程化、去冗余括号**：
   - 禁止在卡片标题里堆叠技术括号，例如将 `跨网开房（陶瓦联机）` 写成简洁标题 **`作为房主创建跨网房间`** + 顶部独立的状态/引擎徽章。
   - 首页主卡底部 Mod 数量统一格式为 **`X / Y 个 Mod 已启用`**（不再按是否全启用拆成两种文案）。
4. **滚动条统一细弱化（WebView2 避坑）**：在 Chromium 121+ / Windows WebView2 中设置 `scrollbar-width: thin` 会屏蔽 `::-webkit-scrollbar` 并导致原生上下箭头重现；因此除明确隐藏滚动条的 `scrollbar-width: none` 外，**禁止写 `scrollbar-width: thin`**，统一使用全局 `::-webkit-scrollbar`（宽 `5px`、透明轨道、`::-webkit-scrollbar-button { display: none; }`、柔和悬停滑块）。

---

## 十、开发、测试、提交前自检与清理约定

- **技术栈**：纯 Tauri v2 + Rust + Vue 3 + TypeScript（旧 Electron 架构已彻底移除）。
- **前端提交前自检清单**：
  1. 是否严格遵守**零描边、零分割线**原则，且全部使用 `--radius-*` / 颜色 / 时长 Token？
  2. 是否在浅色、深色及多种强调色下均清晰可读、色阶分明、无抢色？
  3. 图标是否来自 `PxIcon` / `icons.ts`（`square`/`miter` 笔触）且未误改既有导航图标？
  4. 新增动效是否只用 `--ease-out` / `--spring`、只动画合成属性，且在 `prefers-reduced-motion: reduce` 下正确降级？
  5. 动态数字是否启用 `tabular-nums`，长文本是否做了省略号截断？
  6. 是否已运行 `npm run build:ui`（`vue-tsc --noEmit && vite build`）且零报错？
  7. **实机视觉复检（强制）**：每次 UI 改动后，必须亲自查看实际渲染效果（默认态、悬停态、点击选中态、浅深色切换），核对无意外描边/焦点黑框/错位后再交付，严禁只凭脑补写完直接交差。
- **构建与预览**：
  - Rust 修改后运行 `cargo test --lib` 并预编译调试版（若用户开着 `Pizza.exe` 占用文件，**绝不强杀用户窗口**，提示用户关闭后双击桌面 `PIZZA-预览版` 即可）。
- **数据目录与产物**：
  - 默认数据目录为 `%APPDATA%\Pizza Launcher`（仅 EXE 同级存在 `portable.txt` 时启用便携模式）；正式单文件 EXE 为 `Pizza.exe`，同步打包 `Pizza-Windows-x64.zip`。
  - `frontend-dist/` 已加入 `.gitignore`，禁止重新提交编译产物进 Git。
- **定期清理磁盘**：每次正式发版或大测试完成后，主动清理 `src-tauri\target\release` 与 `%TEMP%` 下的测试临时残留，防止 C 盘爆满。
