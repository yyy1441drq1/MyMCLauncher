# Prism Launcher 的服务器流程

本次核对 Prism Launcher 11.1.1 正式版的官方说明和源码，源码固定在发布提交 `7d2d3c1`。下面的菜单、文件和网络行为均以该版本为准。 [发布说明][release]

## 用户怎么用

1. 在 Prism 选定一个 Minecraft 实例，右键「编辑」，进入「服务器」。该页属于当前实例。同一台服务器可以出现在多个实例里，每个实例保存自己的列表。 [实例编辑说明][edit] · [页面注册][pages] · [列表初始化][server-page]
2. 「添加」会在列表插入一行。选中后可填写名称、地址，选择服务器资源包的处理方式。还可以删除、上移、下移和刷新。删除前有确认。 [页面控件][server-ui] · [添加、删除和排序][server-actions]
3. 列表显示图标、名称、地址和在线玩家人数。打开页面时会查询已保存地址，也可手动刷新。 _Online_ 一列是人数，源码里的延迟列还只留在注释中。 [显示字段][columns] · [打开及刷新][server-actions]
4. 选中服务器点击「加入」，Prism 使用当前这个实例启动游戏，把选中的地址传给游戏连接。刷新失败不会禁用加入。实例已运行时，该页会锁定编辑和加入入口。 [加入与运行状态][server-actions]

## 列表怎么保存和同步

列表直接读写当前实例游戏目录中的 `servers.dat`，使用 Minecraft 自己的 NBT 格式。条目包含名称、地址、可选图标和资源包处理选项。游戏内已添加的服务器由此进入 Prism 列表，Prism 写入的条目也会出现在同一实例的游戏内列表。克隆实例时可选择是否复制这份列表。 [文件格式][storage] · [读取和写回][refresh] · [实例复制选项][copy]

编辑后通常延迟约 5 秒写盘。实例开始运行前先保存待写改动，然后锁定编辑。服务器页打开且实例运行期间，模型监听游戏目录变化。收到目录变化时重新读入列表，避免启动器与游戏同时编辑。 [写入定时器及锁定][locking] · [目录监听与文件路径][watch]

## 在线人数怎么查

刷新先取消上一次查询，再按 Prism 的并发设置查询保存的地址。启动器先解析地址，再向目标发出 Java 版的状态请求。查询用于读取 `players.online`，状态结果只保留在内存中。查询中显示省略号，失败时任务默认返回 `-1`，列表直接显示返回值。游戏连接和这次状态查询是独立的。 [并发查询与状态更新][refresh] · [状态任务][status] · [失败默认值][status-h] · [状态协议客户端][client]

解析连接地址时，状态请求可查找 Minecraft 的 DNS SRV 记录，再用解析出的目标地址连接，握手中仍带原域名。同一页没有显示实时延迟、服务器版本、简介或可用模组。所显示的图标来自已保存条目，状态任务只更新人数。 [状态解析][resolver] · [状态协议客户端][client] · [显示字段][columns]

## 单次加入和每次启动自动加入

| 入口 | 实际行为 |
| --- | --- |
| 实例的「服务器」页 → 加入 | 传入选中条目的地址，启动拥有这份列表的实例。 [加入实现][server-actions] |
| 实例设置 → Minecraft → 自动加入 | 为该实例配置一个默认目标。普通启动时如果没有临时指定地址，会读取这个设置。支持单人快速游玩的版本也可选一个本地存档。 [设置控件][autojoin-ui] · [设置落盘][autojoin-save] · [目标优先级][launch-target] |
| 命令行 `--launch 实例ID --server 地址` | 指定本次要启动的实例和要连接的地址。服务器参数需和实例启动参数一起用。 [官方命令行说明][cli] · [入口实现][cli-source] |

三个入口都走实例原有的启动链，继续使用该实例的账号选择、Java、游戏版本和模组配置。支持 Quick Play 的实例使用 `--quickPlayMultiplayer`，较旧版本使用 `--server` 和 `--port`。11.1.1 的启动链会为端口为 25565 的目标尝试 SRV 解析。查不到记录时仍会启动，交给游戏连接。它可能把玩家输入的域名换成 SRV 目标，这一点需要和状态查询保留域名的做法分开看。 [启动控制器][launch-controller] · [目标处理与启动步骤][launch-target] · [游戏参数][launch-args] · [启动时 DNS 解析][launch-dns]

Prism 的加入入口先有实例，再选服务器。状态查询只用于显示人数，加入时沿用已选实例，所以不会根据服务器状态换版本、解析整合包需求或自动下载模组。 [加入实现][server-actions] · [状态任务][status] · [目标处理与启动步骤][launch-target]

## 公开服务器和局域网在哪里找

核对了 11.1.1 的实例页注册、服务器页面操作和状态查询入口。「服务器」页的数据来自实例目录中的 `servers.dat`，刷新只查询已保存地址。该版本的这些入口没有公开服搜索框、目录来源或局域网扫描。公开服地址可从服主或网站获得。Minecraft 官方 Java 联机指南把局域网扫描、直接连接和添加服务器放在游戏的「多人游戏」画面，并另外提供公开服务器目录入口。 [Prism 服务器控件][server-ui] · [列表读取与刷新][refresh] · [Minecraft Java 联机指南][minecraft-help] · [Minecraft 公共服务器入口][minecraft-discovery]

Prism 曾收到在首页随选中实例展示世界和服务器的建议。维护者已于 2026 年 11 月 25 日将该建议标记为暂无计划。 [Prism 首页展示提案][home-request]

## 对我们启动器的启发

- 首页右边可以挂当前实例的服务器列表，提供「加入」「添加」和「管理」。直接用当前实例的 `servers.dat` 能共享玩家在游戏内已有的记录。完整管理页再放重命名、改地址、排序、删除和资源包策略。写入前保留文件里的其他字段，并避免实例运行时并发改写。 [Prism 的文件模型][storage] · [运行时锁定][locking]
- 我们已有「设置 → 联机」传地址启动指定实例的能力。现有「检测连接」只查 TCP 连通，在线人数需要单独接入 Minecraft Java 状态请求。有些服会关闭状态响应，状态应允许显示「未知」，加入仍可用。较新的游戏直连应继续传用户输入的原地址，状态查询可独立做 SRV 解析。 [本项目联机入口](../frontend/launcher.tsx#L1659) · [本项目启动与检测](../main.js#L880) · [本项目启动参数](../game.js#L638) · [Prism 状态编排][status]
- 「浏览公开服」应有一个独立入口，接入有明确数据来源的目录。浏览后可以保存到一个已安装实例，再沿用同一个加入流程。公开服要求有专用整合包时，应展示服主提供的要求，首次由用户选定实例。Prism 可以参考的是实例级收藏、同步和启动直连。 [Minecraft 公共服务器入口][minecraft-discovery] · [Prism 加入实现][server-actions]

[release]: https://prismlauncher.org/news/release-11.1.1/
[edit]: https://prismlauncher.org/wiki/getting-started/create-instance/#editing-an-instance
[pages]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/InstancePageProvider.h#L28-L53
[server-page]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/pages/instance/ServersPage.cpp#L533-L583
[server-ui]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/pages/instance/ServersPage.ui#L73-L187
[server-actions]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/pages/instance/ServersPage.cpp#L668-L765
[columns]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/pages/instance/ServersPage.cpp#L278-L342
[storage]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/pages/instance/ServersPage.cpp#L60-L150
[refresh]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/pages/instance/ServersPage.cpp#L401-L488
[copy]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/InstanceCopyPrefs.cpp#L30-L40
[locking]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/pages/instance/ServersPage.cpp#L160-L212
[watch]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/pages/instance/ServersPage.cpp#L461-L536
[status]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/pages/instance/ServerPingTask.cpp
[status-h]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/pages/instance/ServerPingTask.h#L8-L18
[resolver]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/pages/instance/McResolver.cpp#L10-L65
[client]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/pages/instance/McClient.cpp#L15-L52
[autojoin-ui]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/widgets/MinecraftSettingsWidget.ui#L411-L467
[autojoin-save]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/ui/widgets/MinecraftSettingsWidget.cpp#L439-L453
[launch-target]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/minecraft/MinecraftInstance.cpp#L1128-L1190
[cli]: https://prismlauncher.org/wiki/getting-started/command-line-interface/
[cli-source]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/Application.cpp#L1321-L1354
[launch-controller]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/LaunchController.cpp#L367-L390
[launch-args]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/minecraft/MinecraftInstance.cpp#L750-L769
[launch-dns]: https://github.com/PrismLauncher/PrismLauncher/blob/7d2d3c1ec6fcf8255ebacd02d9f792688575dfb4/launcher/launch/steps/LookupServerAddress.cpp#L28-L92
[minecraft-help]: https://www.minecraft.net/en-us/article/how-play-minecraft-server
[minecraft-discovery]: https://www.minecraft.net/en-us/servers
[home-request]: https://github.com/PrismLauncher/PrismLauncher/issues/6414
