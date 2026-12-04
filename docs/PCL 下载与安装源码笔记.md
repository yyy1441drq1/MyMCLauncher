# PCL 2.12.3 下载与安装源码笔记

以本机 PCL 可执行文件显示的 2.12.3.0 为准，源码固定到官方仓库 2.12.3 标签对应的提交 be67c4c。沿实际调用入口阅读了资源搜索、文件版本、单文件下载、任意文件批次、纯净游戏、Java、加载器、整合包、任务管理和实例收尾。与 MC 启动器 0.1.1 的 2026-11-22 下载测试报告逐项对照。下文的 PCL 行为来自源码和 Forge 实物包核对，计时取自已有测试。 [PCL 2.12.3 提交][release]

## RLCraft 为什么能更快

- RLCraft 2.9.3 使用 Minecraft 1.12.2 和 Forge 14.23.5.2860。PCL 对 Forge 主版本低于 20 的走方式 B，直接读 ZIP。实读 2860 安装包的 install_profile.json，可见它指向 /version.json，无 install 字段，processors 为空，且内置 Maven 路径下的 Forge 主 JAR。安装包 SHA-1 为 5E8A91F71EF3D1F77DE3F8D3261AEDCC2F551C9D。这正是方式 B 的 Legacy 1。PCL 解出内置库，写入版本描述和继承关系，无需启动 Java 安装处理器。Legacy 2 则按 install.filePath 提取主 JAR，使用 versionInfo 写版本 JSON。 [Forge 方式 B][forge-old] · [Forge 官方文件列表][forge-files]
- 当前 MC 启动器已有对应的解包路径。我将同一 Forge 安装包交给当前代码，在独立临时目录验证生成了 1.12.2-forge-14.23.5.2860 的版本 JSON 和 4,466,148 字节的 Forge 主 JAR。进入该路径之前，仍按顺序拉取客户端、下载依赖和资源、解析 Java。PCL 让原版和 Forge 分支同时推进，旧版 Forge 解包分支没有上述全局等待。初次安装时，关键路径因此缩短。 [PCL 原版与加载器调度][compose] · [MC 安装顺序][ours-game] · [MC Forge 解包][ours-forge]
- 上一轮 MC 实测 63 秒，测试机已有基础游戏及部分文件缓存。约 44 秒花在 51 MB 的外层 ZIP，最终 mods 目录计 189 项。这一轮的耗时主要来自取整合包，用户早先看到的 Forge 卡住属于另一轮安装。PCL 截图中 Forge 已完成，同时还有 1 个 Mod 在下载，符合两条链并行。单张截图无法反推当时的缓存命中率、单文件速度或冷装总时长。 [PCL 整合包组合][cf-end]

## 1. 搜索、版本和下载入口

| 环节 | PCL 2.12.3 的做法 |
| --- | --- |
| 资源搜索 | CurseForge、Modrinth 两边并行，独立维护偏移和总量。按类型、MC 版本、加载器和类别组装两个平台各自的筛选。老 Forge 搜索先放宽平台加载器参数，再按结果处理漏标。Mod、数据包的中文关键词可借项目词库映射别名。按项目身份去重并重排，有一边失败时可以展示另一边结果和提示。 [筛选][search-filter] · [并发、去重与排序][search-run] |
| 查询缓存 | 列表加载器有 60 秒的重载窗口。项目对象、版本文件与依赖项另有进程内缓存。CurseForge 文件列表会检查返回数量，短缺时换请求参数重试。Modrinth 请求项目的版本列表。 [列表缓存][search-ui] · [版本缓存][version-cache] |
| 版本选择 | 文件元数据含发布日期、发布类型、兼容 MC 版本、加载器和依赖。界面按游戏版本和必要时按加载器分组，优先展示当前目标匹配组，组内按发布日期降序。正式版、测试版有标记，PCL 这里让用户选行，排序中没有正式版固定置顶的规则。资源包和光影共用较宽松的类型处理，默认保存路径也不同于 Mod 的严格 MC 版本匹配。 [版本分组][detail-sort] · [卡片日期排序][card-sort] · [保存位置][detail-save] |
| 单个社区资源 | 解析下载文件地址、大小、哈希和实际资源类别。将前置项目显示为可打开的资源条目，常规保存动作提交用户选中的一个文件。依赖项和主资源的自动事务式安装属于我们这里需要独立处理的功能。 [前置缓存和显示][version-cache] · [单文件保存][detail-save] |
| 在线整合包 | 先确定实例名，把外层 ZIP 或 MRPACK 下到该实例目录，下载校验通过后把文件和列表中的项目图标一起交给通用导入入口。拖拽或选择本地包可以直接进入识别阶段，少一次外层文件联网步骤。 [在线入口][detail-pack] · [拖放入口][drop] |

实例管理另有更新已安装 Mod 的入口。先把新版下载到临时目录，整批下载完成才进入替换阶段。替换沿用原文件名与状态后缀，将旧文件移到回收站后再移入新版，完成或失败时清理暂存。这个入口没有为社区页面的一般下载做跨文件名去重，替换阶段也没有逐文件回滚。 [本地 Mod 更新][mod-update]

## 2. 文件请求与传输引擎

1. **分开处理元数据和文件**。社区 API 按设置排出官方与镜像的尝试顺序，使用不同超时，单次失败后切下一项。原版启动元数据、资源对象、Maven 库和社区文件分别构造候选 URL。文件下载使用自己的切源逻辑。CurseForge 版本文件会根据元数据补充已知 CDN 和镜像候选，下载仍可能失败。 [API 回退][api] · [原版源和镜像][sources] · [社区文件来源][cf-sources]
2. **先校验已有文件**。先检查目标，然后按资源类型在已知游戏目录复用。assets 和 libraries 查相同相对路径。实例文件、Mod、材质包或光影按可用的大小和哈希核对。社区跨目录复用需要同时有大小和哈希。正在下载的同目标路径由多个任务共享，取消一个订阅者时其余任务仍可继续等文件。这个机制解决传输去重，Mod ID 的版本冲突是另一层问题。 [本地检查][cache] · [同路径共用][dedup] · [取消订阅][net-abort]
3. **先给等待文件开连接，再用空余能力拆活动文件**。默认配置 63 对应 64 个全局下载线程，默认不限速。两个启动循环共享计数，系统速度低于默认 256 KiB/s 时才额外给进行中的文件开线程。未知大小或小于 1 MiB 的文件单线程，部分主机也不会追加分段。可拆的大文件从剩余最大的区段重新切出一段，未完成区段重试时从已写偏移继续。全局计数的检查和递增分开，不适合直接借来当作严格并发上限。 [默认值][defaults] · [速度和线程设置][settings] · [分段调度][segments] · [全局启动循环][scheduler]
4. **按 Range 实际响应降级**。Range 返回不符合预期、超时或失败达到阈值时会调整候选源。所有来源都无法继续分段时尝试单流下载。小文件在内存暂存，大文件分片合并后校验，失败再走重试或清理。PCL 在当前传输任务中利用已写偏移，启动新进程后的首个下载任务会清理旧临时目录。 [Range 与失败路径][range] · [合并校验][merge] · [旧分片清理][dedup]
5. **任务同时推进，管理页汇总步骤**。LoaderCombo 对子阶段加权，允许非阻塞分支并行，到依赖屏障再等前面的任务。一条分支失败会通知组合任务并停止其他分支。下载管理页汇总活动任务进度、速率、剩余文件数，卡片关闭按钮取消对应任务。这个页面没有我们的单项暂停、继续和优先排序操作。 [任务组合][loader] · [下载管理页][task-ui] · [任务取消][task-cancel]

## 3. 游戏、Java、加载器和实例落盘

| 路径 | 从下载到完成 |
| --- | --- |
| 原版 | 先拿版本清单和目标 JSON，之后客户端 JAR 与对应 libraries、assets index 和按哈希地址列出的资源对象分别建任务。客户端 JAR 纳入库分支。使用规则筛平台库和文件，按目标路径去重，清单提供的大小或哈希用于复用和校验。 [原版任务][vanilla] · [库清单][game-files] · [资源对象清单][asset-files] |
| Java | 先按游戏和加载器约束选择已安装 Java，缺失时读取 Mojang Windows runtime 清单，备有 BMCL 元数据地址。下载 runtime 的 raw 文件到运行时目录，按清单大小和哈希校验，完成后重新识别。2.12.3 的 Forge 方式 A 找不到合适 Java 会先尝试下载 Java 17。 [Java 发现与选择][java-select] · [Java 下载][java-download] · [Forge 的 Java 选择][forge-java] |
| Fabric | 读取对应 Minecraft 和 Fabric Loader 的 profile JSON，再解析补依赖。推荐 Fabric API、OptiFabric 是单列下载项，可以和其他阶段并行。Quilt 在 2.12.3 可用于社区查询和文件筛选，自动安装组合入口没有 Quilt 分支。我们的 Quilt 路径应按自己使用的 profile API 保留。 [Fabric][fabric] · [组合安装][compose] · [MC Quilt][ours-game] |
| Forge / NeoForge 新版 | 下载安装器和元信息，读 install_profile.json 与 version.json，预取支持库和需要的 Mojang mappings。运行前等原版 JSON 与支持库链（含客户端 JAR）完成，将需要的客户端文件复制到临时根。assets 有独立链，不在此等待条件内。仓库内置 Java 注入 JAR，反汇编核实它复用预下载的 mappings，并适配不同的 Forge 安装器调用方式。采集处理器输出更新进度，JavaWrapper 失败后还有直接运行尝试。该版本在输出回调中检查中止条件，安静的子进程不一定马上响应。 [Forge 方式 A][forge-new] · [处理器与中止][forge-process] · [内置注入 JAR][injector] |
| Forge 旧版 | Forge 14.x 等直接按安装器归档结构生成版本和库。实际识别两种旧包布局。方式 B 既减少一段等待，也避开旧 Java 安装器的不稳定流程。 [Forge 方式 B][forge-old] |
| OptiFine / LiteLoader | 独立 OptiFine 有 Java 安装路径和旧版解包路径。与其他加载器一起安装时可按 Mod 处理。LiteLoader 下载对应安装器资源，解析内置版本元数据并提取库，之后参与合并。 [OptiFine][optifine] · [LiteLoader][liteloader] · [组合安装][compose] |
| 生成实例 | 先检查同名实例 JSON，写 .pclignore 暂时隐藏半成品。加载器在临时游戏目录构建。汇合后合并版本 JSON，将库迁移到共享目录，生成实例 Mod 和资源包目录，按需要再补库，最后移除隐藏标记。成功刷新实例列表。失败、取消时有条件清理实例目录，已有存档或子版本会影响清理，已写入的共享库可以留下。 [重名、临时标记与收尾][compose] · [JSON 合并][version-merge] · [失败清理][cleanup] |

游戏启动仍会触发文件补全。有可用的本地 assets 索引时，启动路径可以先利用缓存并后台更新索引，缺文件再补对应对象。手工完整性检查与启动时快速检查使用同类任务，校验参数不同。 [启动补全入口][launch-repair] · [补全任务][repair-files]

## 4. 整合包从识别到完成

- **入口和归档识别**。按 ZIP 内清单和目录结构识别 CurseForge、Modrinth、HMCL、MultiMC、MCBBS、启动器附带包及带游戏目录的压缩包，可识别一层包裹目录。能用的清单名称直接作为建议实例名，空名或校验失败才提示输入。解包有进度和短暂退避重试。 [导入识别与解包][pack-detect]
- **CurseForge**。读取 manifest、游戏和加载器版本。从包清单拿 fileID，批量请求文件信息。可选项单独确认，资源按平台分类落到 mods、resourcepacks 等目录，提取 overrides。2.12.3 中批量元数据缺项会报错，后续文件也存在可用性判断。PCL 下载完用户当时的 RLCraft 属于真实结果，不能据此认定任意 API 缺项都会被补齐。 [CurseForge 导入][cf] · [文件列表地址][cf-sources]
- **Modrinth**。读取 modrinth.index.json 的 dependencies、客户端适用性、下载候选和哈希。跳过客户端不适用文件、询问可选项，检查目标路径处于实例目录。按清单大小与 SHA-1 校验，并处理 overrides 和 client-overrides。 [Modrinth 导入][mr]
- **其他格式**。HMCL 用自有清单和覆写目录，MultiMC 从组件与实例配置取版本和图标，MCBBS 从清单处理声明的文件与加载器，带启动器的归档识别内嵌整合包，带 .minecraft 的压缩包走已有目录导入。不同格式的未携带文件进入各自的补齐路径。 [HMCL / MultiMC][pack-mmc] · [MCBBS 及其他归档][pack-others]
- **并行与最后检查**。整合包解压、文件元数据和联网文件可以和原版及加载器同时工作，汇合后收尾。在线安装传入社区图标，完成时保存到实例 PCL 目录。MultiMC 可从实例配置迁移本地图标。这个版本的普通本地 CurseForge 或 Modrinth 包，通用入口仅凭归档导入时没有必然的社区封面，图标取决于传入素材和格式。收尾清理原始下载归档，随后刷新实例。 [CurseForge 收尾][cf-end] · [Modrinth 收尾][mr-end] · [MultiMC 图标][pack-mmc]

## 5. 对照 MC 启动器实测的 11 项问题

| 实测问题 | 从 PCL 得到的结论 |
| --- | --- |
| Fresh Animations 的前置 Mod 被当作 ZIP | PCL 将前置显示为独立项目，单文件保存按文件自身类型。保留我们的自动下载时，每个节点应按自己的项目类型、MC 版本、加载器及文件约束选择和保存。 [前置与类型][version-cache] · [MC 依赖安装][ours-content] |
| 同一 Mod ID 可装多个版本，依赖也能重复 | PCL 的下载文件路径共享无法识别不同文件名下的同一 Mod ID。其本地 Mod 更新入口针对选定的旧文件走显式替换。MC 一般安装入口也需要在实例层识别 Mod ID 与更新目标。 [文件路径共享][dedup] · [本地 Mod 更新][mod-update] |
| 主文件失败后依赖留在实例 | PCL 本地更新先下载后替换，可参考这个提交时点。MC 的自动依赖安装需要先暂存、校验整套依赖，再提交实例变更。 [本地 Mod 更新][mod-update] · [失败清理][cleanup] |
| 纯净游戏冷下载慢 | 可以缩短关键路径。拿到版本 JSON 即分派可并行的游戏库、assets、加载器元数据，客户端单独评估候选和续传。再按冷、暖缓存记录每一步用时。 [PCL 原版任务][vanilla] · [MC 顺序][ours-game] |
| 重启后队列、历史丢失 | PCL 的活动任务和进度同样是进程内状态。要解决此项，MC 的队列需要持久化任务描述和恢复状态。 [下载管理页][task-ui] · [MC 队列][ours-jobs] |
| 暂停后大文件从头下载 | PCL 的 Range 适合参考进程内局部重试。要实现用户暂停和进程重启后的续传，还需保存可校验的临时数据、有效偏移和源身份。 [分段续写][segments] · [PCL 临时目录][dedup] |
| Java 处理器取消响应慢 | PCL 会尝试结束安装器，但依赖进程输出触发。MC 应让取消信号直接传到受控子进程，并验证无输出时队列仍能放行。 [PCL 进程回调][forge-process] · [MC Forge 处理器][ours-forge-call] |
| 设置 8 线程实测峰值 18 | PCL 把初始连接、切源、分段纳入一套全局调度。MC 也应将单文件分片和文件工作器归入同一预算，拿连接观测验证设置真正生效。 [PCL 调度][scheduler] · [MC 分段][ours-files] |
| Modrinth 弹窗默认老版或 alpha | 可以学习兼容版本分组和可预期的日期排序。MC 有一键默认选择，适合先看目标兼容性与可下载状态，再优先最新正式版并保留可选预览版。 [PCL 卡片排序][card-sort] |
| CurseForge 唯一查询镜像曾返回 502 | PCL 在请求层有配置化候选及逐项回退，也能在一侧失败时显示另一侧。MC 应用已配置且可用的合法来源，再验证空响应、短缺及连接失败。 [PCL 源顺序][api] · [部分结果][search-run] |
| 纯净游戏可以创建重复名称 | PCL 安装前检查已存在的实例 JSON。MC 可以在确认前提示，并在提交时保留重名防护，以覆盖等待中的同名任务。 [PCL 重名检查][compose] |

## 和当前上游主分支的区别

补查了官方主分支提交 21a51ab。旧 Forge 的方式 B 仍在。整合包这边，较新源码遇到 CurseForge 批量元数据缺项时增加缺项提示与继续选择，Modrinth 路径去掉了清单大小校验并继续校验 SHA-1。较新的实例修改入口增加受管理文件清单与实例锁。上面各节的行为均按你本机的 2.12.3 记载。 [主分支 Forge][main-forge] · [主分支整合包][main-pack] · [主分支实例修改][main-modify]

## 后续对比要记录的数字

固定 RLCraft 2.9.3、相同来源、相同网络、本机独立游戏目录。按空缓存和已有原版及 Mod 缓存分别记录，在线安装和拖本地包分别计时。报告外层包首字节和传完时间、Mod 元数据请求、Mod 缓存命中与实际传输字节、客户端/库/assets、Forge 文件与方式 B 解包、最后合并及实例可选用时间。并记录安装结果是否缺文件、Forge 版本 JSON 与主 JAR 是否可用、测试进程有没有跑 Java 安装器。单看任务总进度无法区分网络、缓存和耗时阶段。 [PCL 进度权重][loader] · [PCL 下载管理指标][task-ui]

本次工作包括源码阅读、版本包结构核对、MC Forge 解包验证和已有实测对照。未改启动器代码，未跑新一轮 PCL 冷缓存与 MC 同条件计时。上游有单独的使用指南，若之后考虑直接移入上游代码，需先以仓库对应版本的指南评估。 [PCL 使用指南][licence]

[forge-old]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L1480-L1533
[compose]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L2068-L2202
[search-filter]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModComp.vb#L802-L931
[search-run]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModComp.vb#L990-L1287
[search-ui]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/Comp/PageComp.xaml.vb#L70-L142
[version-cache]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModComp.vb#L1648-L1750
[detail-sort]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/Comp/PageDownloadCompDetail.xaml.vb#L75-L219
[card-sort]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Controls/MyCard.vb#L109-L142
[detail-save]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/Comp/PageDownloadCompDetail.xaml.vb#L324-L479
[detail-pack]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/Comp/PageDownloadCompDetail.xaml.vb#L278-L316
[drop]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/FormMain.xaml.vb#L954-L1019
[api]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModDownload.vb#L1168-L1201
[sources]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModDownload.vb#L1211-L1307
[cf-sources]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModComp.vb#L1437-L1455
[cache]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Base/ModNet.vb#L1507-L1647
[dedup]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Base/ModNet.vb#L1890-L1926
[net-abort]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Base/ModNet.vb#L1334-L1350
[settings]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageSetup/ModSetup.vb#L475-L515
[defaults]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageSetup/ModSetup.vb#L117-L120
[segments]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Base/ModNet.vb#L741-L959
[scheduler]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Base/ModNet.vb#L1806-L1863
[range]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Base/ModNet.vb#L980-L1197
[merge]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Base/ModNet.vb#L1240-L1299
[loader]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Base/ModLoader.vb#L390-L565
[task-ui]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageSpeedLeft.xaml.vb#L35-L175
[task-cancel]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageSpeedLeft.xaml.vb#L188-L199
[vanilla]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L63-L123
[game-files]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModMinecraft.vb#L1848-L1903
[asset-files]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModMinecraft.vb#L2057-L2087
[java-select]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModJava.vb#L202-L413
[java-download]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModJava.vb#L702-L764
[forge-java]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L1088-L1109
[fabric]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L1836-L1873
[forge-new]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L1322-L1478
[forge-process]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L1088-L1202
[injector]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Resources/forge-installer.jar
[optifine]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L533-L709
[liteloader]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L909-L965
[version-merge]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L2208-L2285
[cleanup]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L2009-L2043
[pack-detect]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModModpack.vb#L27-L152
[cf]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModModpack.vb#L177-L312
[cf-end]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModModpack.vb#L308-L345
[mr]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModModpack.vb#L356-L454
[mr-end]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModModpack.vb#L454-L486
[pack-mmc]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModModpack.vb#L497-L679
[pack-others]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModModpack.vb#L682-L862
[launch-repair]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModLaunch.vb#L109-L127
[repair-files]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModDownload.vb#L52-L150
[licence]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/LICENCE
[release]: https://github.com/Meloong-Git/PCL/commit/be67c4ccc2c553ff3853ec109be2836485ecfd0b
[forge-files]: https://files.minecraftforge.net/net/minecraftforge/forge/index_1.12.2.html
[ours-game]: <C:/Users/Administrator/Documents/Codex/2026-11-20/new-chat-2/work/MC-Launcher/game.js:368>
[ours-forge]: <C:/Users/Administrator/Documents/Codex/2026-11-20/new-chat-2/work/MC-Launcher/forge-archive.js:7>
[ours-content]: <C:/Users/Administrator/Documents/Codex/2026-11-20/new-chat-2/work/MC-Launcher/content.js:162>
[ours-jobs]: <C:/Users/Administrator/Documents/Codex/2026-11-20/new-chat-2/work/MC-Launcher/jobs.js:16>
[ours-forge-call]: <C:/Users/Administrator/Documents/Codex/2026-11-20/new-chat-2/work/MC-Launcher/game.js:275>
[ours-files]: <C:/Users/Administrator/Documents/Codex/2026-11-20/new-chat-2/work/MC-Launcher/files.js:79>
[mod-update]: https://github.com/Meloong-Git/PCL/blob/be67c4ccc2c553ff3853ec109be2836485ecfd0b/Plain%20Craft%20Launcher%202/Pages/PageInstance/PageInstanceMod.xaml.vb#L557-L678
[main-forge]: https://github.com/Meloong-Git/PCL/blob/21a51ab83a645f539a02a486dfac20a35b65a72a/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L1280-L1331
[main-pack]: https://github.com/Meloong-Git/PCL/blob/21a51ab83a645f539a02a486dfac20a35b65a72a/Plain%20Craft%20Launcher%202/Modules/Minecraft/ModModpack.vb#L235-L445
[main-modify]: https://github.com/Meloong-Git/PCL/blob/21a51ab83a645f539a02a486dfac20a35b65a72a/Plain%20Craft%20Launcher%202/Pages/PageDownload/ModDownloadLib.vb#L1965-L2111

