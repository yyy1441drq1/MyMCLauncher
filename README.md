# MC 启动器

Windows x64 上的 Minecraft Java 版启动器。界面根据 mc-launcher-design 中的 18 页原型实现，保留底部导航、浅灰毛玻璃和各页面的主要布局。

## 开始使用

1. 双击 `MC-Launcher-Windows-x64.exe`。启动时会自动将运行库解压到 Windows 临时目录，等待窗口打开即可。
2. 进入「下载 → 自动安装」，选择 Minecraft 版本和加载器。
3. 游戏安装完成后回到「启动」。右上角可切换账号，实例设置可调整 Java、内存和隔离目录。

游戏文件、已配置的账号和日志默认存放在 EXE 同级的 `MC Launcher` 文件夹，整个目录可随 EXE 一起移动。EXE 所在目录不可写时回退到 `%APPDATA%\MC Launcher`；此前版本已在 `%APPDATA%\MC Launcher` 存有数据的用户会继续沿用原目录。浏览器引擎缓存单独放在 `%LOCALAPPDATA%\MC Launcher`，不随便携目录迁移。首次安装游戏需要联网，以下载客户端、资源和对应的 Java 运行时。单文件版打包了启动器及其 Electron 运行库，采用未签名的开发构建。

## 功能与配置

- **实例**可切换、重命名、修复和删除，支持按实例配置 Java、内存、JVM 参数与目录隔离。把 `.mrpack` 或 `.zip` 拖进窗口，即可预览、命名和批量导入。也可以在「版本选择」用文件选择器导入。支持 Modrinth、CurseForge、HMCL、本启动器实例 ZIP 和含可识别版本信息的单实例游戏目录。选择更新已有实例时请确认目标和版本，发现本地文件冲突时会保留原实例。
- **外部游戏目录**可在「设置 → 工具箱 → 游戏目录」添加。选择 PCL2、HMCL、Prism、Modrinth 或官方版留下的目录后，启动器会读取 `versions` 里的版本（含版本隔离的目录），在「版本选择」按目录分组显示，并可直接启动。支持同时添加多个目录，选中父目录时会自动识别其中的各个游戏目录。首次使用时启动器会探测这些启动器的默认位置，在设置页和引导最后一步给出「挂载」入口，也可以点「检测常见位置」重新查找。识别到的 Java 和已下载的资源库会与其他启动器共用，不会重复下载。外部实例可用「补齐缺失文件」下载缺少的依赖和资源，该任务只补不覆盖：目录里已有的文件一律保留原样。移除目录或移除条目只会从本启动器列表隐藏，不删除任何游戏文件。外部目录的版本 JSON 由原启动器维护，暂不支持在本启动器内安装加载器或导出整合包。
- **安装目录**在点击「安装」后选择。弹窗列出 PIZZA 自带目录和所有已添加的外部游戏目录，点一张卡片即选定；也可以「浏览其他文件夹」临时添加，选中后自动登记并探测可写性。版本隔离不再单独选择，自动跟随目标目录的约定（PCL2 式版本隔离 / HMCL 式共享）。想少点一次，可在「设置 → 工具箱 → 游戏目录 → 默认安装目录」设一个默认值，之后弹窗会预选它，新手引导最后一步也能直接选。目录不可写或已失效时只在卡片状态和错误提示里说明，不会拦住安装其他目录。
- **加载器**支持原版、Fabric、Forge、NeoForge、Quilt。OptiFine 需要选择从官网下载、与游戏版本匹配的 JAR。各种加载器都有各自的 Minecraft 版本兼容范围。
- **下载**支持搜索 Modrinth 和 CurseForge 的 Mod、整合包、资源包和光影。可按游戏版本筛选，列表在下滑时追加结果，切换分类会保留当前结果和位置。项目列表显示图标、支持版本、总下载量、更新日期和来源。选择具体文件版本后可查看该版本的下载量和发布日期。纯净游戏列表使用 Mojang 发布记录。
- **下载任务**支持单独暂停、继续、取消和调整优先级。「优先下载」决定队列下一项。单独暂停会让出队列位置，继续时复用已经校验完成的文件。正在运行的加载器安装程序会在当前阶段结束后停下。
- **整合包安装**会显示当前阶段。CurseForge 未提供直链时，启动器会尝试该精确版本的备用 CDN 地址并校验文件。备用地址都失败时，可从官网或已安装的同版本整合包选取文件。
- **账号**点击右上角头像打开账号卡片。离线模式统一使用史蒂夫头像。点击「正版」登录 Microsoft，或在正版模式下用「切换账号」旁的加号添加更多账号。授权在系统浏览器完成，启动器自动接收回调。通过 `MC_MICROSOFT_CLIENT_ID` 提供具备 Minecraft 服务访问权限的公共客户端 ID，应用需注册桌面回调 `http://localhost/auth-response`。登录令牌使用 Windows 系统加密保存。
- **联机**支持局域网和直接加入 Java 服务器。创建房间时，启动对应实例，在 Minecraft 中打开世界并选择「对局域网开放」，再从启动器复制检测到的 IP 和端口。首次启动若出现游戏内引导，请先完成引导，再通过启动器直连。跨网连接需要双方已有可用的网络通道。连接检测使用 TCP。
- **工具箱**支持 PNG 皮肤上传、崩溃日志分析、清理下载缓存和 ZIP 存档备份。清理缓存保留已安装的游戏文件与存档。
- **更新和反馈**可在「设置 → 其他」配置 HTTPS 更新清单，例如 `{"version":"0.2.0","url":"https://example.com/download.zip"}`。检查更新提供下载入口。反馈会通过保存对话框生成本地文本。

## 从源码运行

需要 Node.js 24。解压源码包，在项目目录运行：

```powershell
npm ci
npm test
npm start
```

`MC_LAUNCHER_DATA` 可指定独立的绝对数据路径，便于调试时使用全新配置。Modrinth 官方接口响应较慢或失败时会尝试 MCIM 镜像。CurseForge 默认通过 MCIM 查询，配置 `CURSEFORGE_API_KEY` 后优先使用官方接口，密钥只发送给官方接口。启动器会校验 CurseForge 允许分发的文件，镜像不可用时尝试官方 CDN。[Modrinth API](https://docs.modrinth.com/api/) · [CurseForge API](https://docs.curseforge.com/rest-api/)

窗口由 Electron 提供，安装与启动逻辑基于 XMCL Core 和 Installer。前端使用 Vue 3、TypeScript 和 Vite，源码位于 `frontend`，构建产物位于 `frontend-dist`。运行 `npm start` 时会先执行前端类型检查和构建。[XMCL 源码](https://github.com/Voxelum/x-minecraft-launcher/tree/master/packages) · [Microsoft 身份平台文档](https://learn.microsoft.com/entra/identity-platform/v2-oauth2-device-code)

## 打包 Windows 单文件版

在源码目录安装依赖后运行以下命令，EXE 会输出到 `dist`。

```powershell
npm run build:ui
npx --yes electron-builder@26.18.0 --config electron-builder.json --win portable --x64 --publish never
```
