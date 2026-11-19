# Ku 能力移植：第 2、1、4 项

日期：2026-11-14。来源为 Ku 本地的 Toonflow-app（MIT）。本阶段按图片编辑、影视拉片、素材操作器的顺序实施。没有移植清单中的其他能力，也没有抓取在线提示词正文。

## 图片编辑

图片节点选中后，上方提供局部重绘、打光、多角度和全景入口。图片素材与图片生成继续共用 ZeroMu 现有节点实现，保留模型能力校验、媒体任务及引用机制。

- 局部重绘：画笔和橡皮擦选区，生成独立原图、引导图和透明蒙版；在新节点中生成，按蒙版合成以保留选区外像素。每次一张；供应商原始结果保留在任务记录引用的目录。
- 打光：主光、轮廓光方向、亮度和颜色，以及 8 个预设，生成对应提示词。
- 多角度：方位、俯仰、距离和镜头参数。
- 全景：球形 720°、柱形 360°草稿，以及全景预览、校正和视角截图。
- MCP 节点工具：`node:getImageEditing`、`node:createImageEdit`。后者创建草稿，不自动调用模型；局部重绘支持归一化矩形选区。

实现位于 `packages/nodes/imageGenerationNode/src/imageEditing`。图片变体沿用原节点的兼容类型；其他素材节点通过宿主已有 `loadNodeTypes` 按需加载。

## 影视拉片

视频节点上方的“逐帧拉片”创建并连接独立拉片节点，也可直接添加该节点并选入视频。

- 默认本地处理，按真实帧时间戳检测切镜；支持自适应或固定阈值及最短镜头时长。
- 输出每镜头关键帧 JPG、带原声的 MP4 片段、完整原音轨 M4A，以及 JSON 清单；画布中按素材类型分组。
- 可选 AI 辅助逐镜头观察和整段归纳；AI 失败保留本地结果。
- 支持进度、取消、报告、结果恢复。普通自动保存不会取消拉片。
- MCP：视频节点 `node:createFrameAnalysis`；拉片节点 `node:getAnalysis`、`node:setAnalysisConfig`、`node:startAnalysis`、`node:cancelAnalysis`。

实现位于 `packages/nodes/frameAnalysisNode`。本机复用已有 `C:/Tools/jianying-ai-mcp/tools/ffmpeg/bin` 的 FFmpeg/ffprobe 9.0.2，复制到客户端独立数据目录 `data/ffmpeg/win32-x64`，没有下载新依赖或更改系统 PATH。

## 素材操作器

新增内置 Agent 工具 `assetOperator`，并自动通过 MCP 暴露。沿用 ZeroMu 当前工作空间素材库，工作项目文件作为导入／归档的另一端；没有另建全局素材目录。

支持 `list`、`read`、`create`、`update`、`mkdir`、`move`、`delete`、`import`。修改需最近读取的 SHA-256 revision；创建、移动和导入不覆盖已有目标。删除只允许文件或空目录，路径受现有边界校验和业务锁保护。移动和删除同步素材元数据。只读配置仍允许查询、读取及导入工作项目副本。

工具位于 `packages/tools/assetOperator`，宿主实现位于 `apps/server/src/agent/assets.ts`，持久化和分页查询共用 `apps/server/src/utils/assets/index.ts`。隔离工具进程通过现有宿主回调执行文件操作。

## 验证记录

- 图片生成、视频生成、拉片、素材工具、工具脚手架和 Server 的类型检查通过。
- 根目录 `bun run build:desktop` 完整构建通过，包含 Web、Server、节点、工具、MCP 和桌面宿主。没有新增测试文件或测试入口。
- 软件操作全部通过 MCP；未使用 computer-use、鼠标键盘自动化或屏幕坐标。
- MCP 成功创建局部重绘、打光、多角度、球形全景、柱形全景草稿，查询了保存的数据和端口。
- 4 秒、48 帧、320×180 的本地样片拆出 2 个镜头、2 张 JPG、2 段含音轨 MP4、1 条 4 秒 M4A 和 JSON 清单。切点 2.166667 秒，与独立 FFmpeg 场景变化检测一致；FFprobe 确认尺寸、时长与音轨。
- 隔离数据目录通过 MCP 验证素材新增、读取行范围、分页、revision 更新和过期拒绝、归档、导入、移动、目标冲突、越界拒绝、非空目录删除拒绝及只读模式。
- 安装后重新启动客户端，确认 MCP 连接和 42 个工具，恢复已保存拉片结果，再次验证图片编辑及素材创建→读取→修改→导入→删除。

未调用付费图片模型或语言模型，因此不把生成画质、供应商兼容性和 AI 分析质量算作实测通过。3D 预览的人工视觉效果未通过 computer-use 检查。

## 客户端交付

- 更新包：`C:/Users/15942/Desktop/ZeroMu/build/desktop/artifacts/stable-win-x64-zeromu.tar.zst`
- 安装器：`C:/Users/15942/Desktop/ZeroMu/build/desktop/artifacts/win-x64-zeromu-Setup.zip`
- 实际程序：`C:/Users/15942/AppData/Local/Programs/zeromu/app`
- 更新前程序与数据备份：`C:/Users/15942/AppData/Local/Programs/zeromu/backups/kuFeatures20261114`
- 原数据目录与工作空间保留；更新时确认设置文件 SHA-256 与备份一致。未增加版本号，未发布远程版本。

首次启动的 EPERM 已定位到部署目录携带开发工作区的 Windows 低完整性标记。重新在安装目录内直接解包后，程序继承原安装位置的正常权限；安装运行时的实际数据写入与客户端启动均已重新验证，没有修改数据目录权限或系统安全设置。

本次运行记录保存在本地 `work/featureInstalledVerification.json`、`work/frameVerificationResult.json`、`work/featureNodesVerified.json` 和 `work/assetVerificationResult.json`；验证画布与素材位于独立的 `work/featureMigrationVerification`，未写入用户作品画布。
