<div align="center">

<img src="docs/pizza-logo.png" alt="PIZZA Logo" width="96" height="96" />

# PIZZA

**轻量、原生的 Windows Minecraft Java 版启动器**

基于 **Tauri v2 + Rust + Vue 3** 打造 · 单文件绿色运行（约 8 MB / ZIP 约 4 MB）· 开箱即用

[![Latest Release](https://img.shields.io/github/v/release/yyy1441drq1/MyMCLauncher?label=Release&color=ff3b9a)](https://github.com/yyy1441drq1/MyMCLauncher/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078d4)](https://github.com/yyy1441drq1/MyMCLauncher/releases/latest)
[![Stack](https://img.shields.io/badge/Built%20with-Tauri%20v2%20%2B%20Rust%20%2B%20Vue%203-f59e0b)](#技术架构)
[![License](https://img.shields.io/github/license/yyy1441drq1/MyMCLauncher?color=16a34a)](LICENSE)

[下载最新版](https://github.com/yyy1441drq1/MyMCLauncher/releases/latest) · [功能特性](#核心特性) · [快速上手](#快速上手) · [源码构建](#从源码开发与构建)

</div>

---

## 快速上手

1. 前往 [**GitHub Releases**](https://github.com/yyy1441drq1/MyMCLauncher/releases/latest) 下载：
   - **`Pizza-Windows-x64.zip`**（约 4 MB，推荐，解压后直接运行）
   - 或 **`Pizza.exe`**（约 8 MB，单文件版）
2. 双击 `Pizza.exe` 即可启动，无需安装运行库（Windows 10/11 系统自带 WebView2）。
3. 首次打开会进入引导，可选择主题风格与自动挂载已有的 Minecraft 目录，之后即可启动或前往 **「下载」** 安装游戏与模组。

> **关于 Windows SmartScreen 提示**
> 本项目为个人开源免费软件，尚未购买商业代码签名证书。首次运行如遇到 Windows Defender SmartScreen 蓝屏拦截，点击 **「更多信息」→「仍要运行」** 即可。也可自行从本仓库源码编译验证。

---

## 核心特性

### 轻量原生与在线自更新
- **Rust + Tauri v2 原生后端**：告别臃肿的 Electron 运行库，启动快、内存占用低，最终产物仅单个 ~8 MB 可执行文件。
- **应用内一键更新**：顶栏自动检测 GitHub Releases 新版本（支持多源镜像回退与 SHA-256 完整性校验），点击即可下载并原地替换重启。
- **清爽数据目录 & 可选便携模式**：配置、账号与默认数据统一存放在 `%APPDATA%\Pizza Launcher`，无论把 `Pizza.exe` 放桌面还是任何位置都不会生成多余文件夹；如需 U 盘便携模式，在 `Pizza.exe` 同级新建一个空的 `portable.txt` 文件即自动切换为同级 `Pizza Launcher` 目录。

### 游戏安装与多启动器兼容
- **全加载器支持**：支持原版、**Fabric**、**Forge**、**NeoForge**、**Quilt** 与 **OptiFine**，并支持在已有实例内**原地安装/升级加载器**，不会更改实例名称或破坏存档。
- **外部目录无痛挂载**：支持自动探测并挂载 **PCL2**、**HMCL**、**Prism**、**Modrinth** 与官方启动器目录（含版本隔离与自定义 `PCL/Logo.png` 图标），只读兼容、不覆盖原启动器文件，并提供「补齐缺失文件」功能。
- **整合包导入与更新**：支持直接拖拽 `.mrpack` / `.zip`（Modrinth / CurseForge / HMCL / 实例备份）进窗口导入，并支持检测整合包版本更新与本地文件冲突保护。
- **多源并发下载引擎**：支持断点续传、分片并发、单独暂停/继续/优先队列，内置 BMCLAPI / MCIM / 官方源多级镜像重试与 Windows 系统代理 / SOCKS / 直连回退。

### 社区资源与中文体验
- **双平台聚合搜索**：一站式浏览和下载 **Modrinth** 与 **CurseForge** 的 Mod、整合包、资源包、数据包与光影包，支持多分类交集筛选与版本兼容标注。
- **中文译名与简介翻译**：内置 MCMod 中文译名词典与 MCIM 实时中文简介翻译，支持中文关键词搜索，自动读取 JAR 内的 Fabric / Forge / NeoForge 模组图标与元数据。
- **智能前置依赖管理**：展开资源抽屉自动检测目标实例中每个前置的已安装版本 / 禁用状态，支持行内自选版本、一键启用或安全替换旧版文件（旧文件移入回收站）。

### 账号、皮肤与联机
- **账号管理**：支持 **Microsoft 正版登录**（系统浏览器 OAuth 回调，令牌使用 Windows DPAPI 加密保存）与离线账号，支持多账号快速切换。
- **3D 皮肤工坊**：集成 `skinview3d` 实时 3D 预览，支持本地 PNG 上传、LittleSkin 皮肤库浏览与离线/正版换肤。
- **实时服务器与联机**：首页侧栏实时显示各实例保存的服务器在线状态与人数，支持一键直连进服与公开服务器发现。
- **实用工具箱**：内置崩溃日志智能诊断、存档 ZIP 备份与缓存清理。

---

## 技术架构

本项目已全面切换为 **Tauri v2 + Rust + Vue 3** 原生架构（早期 Electron 版本归档于 [`v0.4.0`](https://github.com/yyy1441drq1/MyMCLauncher/tree/v0.4.0) 标签）：

```text
├── frontend/               # Vue 3 + TypeScript + TSX 界面源码
├── style.css / glass.css   # 主题系统与毛玻璃视觉样式
├── src-tauri/              # Rust 原生后端（Tauri v2）
│   └── src/
│       ├── lib.rs          # Tauri 命令桥接与 IPC 分发
│       ├── manifest.rs     # Minecraft 版本清单与镜像回退
│       ├── installer.rs    # 原版与各 Mod 加载器安装引擎
│       ├── launch.rs       # JVM 参数构建、Java 探测与进程管理
│       ├── download.rs     # 并发下载、校验与多源重试引擎
│       ├── content.rs      # Modrinth / CurseForge / MCIM 中文与图标解析
│       ├── game_dirs.rs    # 外部启动器目录探测与版本扫描
│       ├── accounts.rs     # Microsoft OAuth 与 DPAPI 凭据存储
│       ├── skins.rs        # 皮肤库、本地服务与同步
│       ├── servers.rs      # Server List Ping (SLP) 与公开服务器
│       ├── nbt.rs          # servers.dat NBT 读写
│       ├── updater.rs      # 单文件自更新与 SHA-256 校验
│       └── toolbox.rs      # 崩溃日志诊断、存档备份与缓存管理
├── data/                   # 内嵌中文模组/整合包译名词典
└── scripts/                # 开发预览与 Windows 单文件 / ZIP 构建脚本
```

---

## 从源码开发与构建

### 环境要求
- **Windows 10 / 11 (x64)**
- **Node.js 24+**
- **Rust stable**（`x86_64-pc-windows-msvc`）

### 安装依赖与启动热重载预览

```powershell
npm ci
npm run dev
```

`npm run dev` 会启动本地静态预览服务 + Vite 监听 + Tauri Debug 窗口，修改前端代码与样式后可自动热重载。

### 运行测试

```powershell
# 前端 TypeScript 类型检查与打包
npm run build:ui

# Rust 后端单元测试
npm test
```

### 构建 Windows 正式版（单文件 EXE + ZIP）

```powershell
npm run build
```

产物将输出至 `dist/`：
- `dist/Pizza.exe` — 单文件可执行程序
- `dist/Pizza-Windows-x64.zip` — 压缩分发包（内含 `Pizza.exe`）
- `dist/update-portable.json` — 在线更新清单（含版本、大小与 SHA-256）

### 可选环境变量
| 变量名 | 说明 |
| --- | --- |
| `MC_LAUNCHER_DATA` | 指定独立的数据目录绝对路径（便于开发调试隔离配置） |
| `MC_MICROSOFT_CLIENT_ID` | 自定义具备 Minecraft 服务权限的 Microsoft 应用客户端 ID |
| `CURSEFORGE_API_KEY` | 配置后优先使用 CurseForge 官方 API（默认走 MCIM 镜像） |
| `PIZZA_UPDATE_FEED` | 自定义更新清单源 URL（用于本地测试更新流程） |

---

## 许可与致谢

本项目基于 [MIT License](LICENSE) 开源；第三方开源组件许可详见 [第三方许可.txt](第三方许可.txt)。

感谢 [Tauri](https://tauri.app/)、[Vue](https://vuejs.org/)、[skinview3d](https://github.com/bs-community/skinview3d)、[BMCLAPI](https://bmclapidoc.bangbang93.com/)、[MCIM](https://www.mcimirror.top/)、[Modrinth](https://modrinth.com/)、[CurseForge](https://www.curseforge.com/) 与 [LittleSkin](https://littleskin.cn/) 等开源项目与社区服务。
