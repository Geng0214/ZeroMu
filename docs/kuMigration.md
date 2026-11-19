# Ku 提示词与技能移植记录

本次范围为 `Ku` 中的 Toonflow-app、infinite-canvas-tigerowo、infinite-canvas-basketikun 三份本地源码。按用户选择，只移植已经存在的正文；外部在线提示词库只保留[来源清单](kuOnlineSources.md)，没有抓取正文。日期：2026-11-14。

2026-11-15 整理后，零幕默认提供 8 条可直接填用的提示词和 5 个内置技能。下文的数量和[移植清单](kuContentManifest.json)记录首次移植。升级时，37 个与旧版内置文件完全一致的退役技能会移至数据目录的 `retiredSkills/`，含用户修改或附属文件的技能继续留在原处。个人提示词及其收藏继续保留，退役模板从收藏视图移除，两条正文相同的图片反推模板共用一个收藏。

## 交付内容

| 本地来源 | 新增技能包 | 直接提示词模板 | 提示词库中的技能调用入口 |
| --- | ---: | ---: | ---: |
| Toonflow-app | 14 | 11 | 14 |
| infinite-canvas-tigerowo | 21 | 21 | 21 |
| infinite-canvas-basketikun | 5 | 5 | 5 |
| 合计 | **40** | **37** | **40** |

提示词库共增加 **77 项**，其中 40 项是读取完整技能的调用入口，37 项是可直接填写变量的模板，不能把 77 项都算成独立长提示词。加上 ZeroMu 原有 `canvas`、`workflow`，内置技能共 42 个。两个 Infinite Canvas 的 frontend-design、vercel-react-best-practices 文件逐一比对相同，只保留一套，重复来源记录在清单中。

- 影视制作：分集导演、旧版分集制作、分镜编剧／导演／审阅、连续性检查、剧情、角色四视图、分镜拼图、单镜头、多镜头、视频续写、视频编辑、配音与音色。
- H3：提示词编写、产品广告、品牌宣传、游戏开场、3D 动画短片、带字幕音乐视频、纸质拼贴解说。
- 图片：局部重绘、文字编辑、反推、换视角、全景、打光、摄影机与镜头风格。
- 操作及开发参考：原项目画布、Agent、MCP、系统提示词、供应商接入、3D 导演协议、影视拉片、前端设计和 React 性能规则。

新增包位于 [packages/skills](../packages/skills)，入口为 `skill.md`，完整资料为 `guide.md`，附属参考资料和许可证随包保留。动态拼接的提示词附上完整构造源码作为模板依据；它们不是可直接执行的节点实现。部分说明类技能需用户明确指定，避免与默认创作流程冲突。

正文与引用文件的源路径、源 SHA-256、转换后路径及摘要见 [kuContentManifest.json](kuContentManifest.json)。提示词库数据原位于 `apps/server/src/utils/promptLibrary/importedPrompts.json`，该目录已随提示词库一并移除，需追溯时请查 Git 历史。37 个直接模板主要取自：

- Toonflow：`packages/nodes/imageNode/src/imageInpaint.ts`、`imagePanorama.ts`、`imageLighting.ts`。
- Tigerowo：`web/src/lib/image-reference-prompt.ts`、画布目录下的 `utils/canvas-panorama.ts`、`utils/canvas-camera.ts`、`[id]/canvas-client-page.tsx`，以及 `web/src/services/api/canvas-agent.ts`。
- Basketikun：`web/src/i18n/locales/zh-CN.ts`、`plugins/canvas/panorama/src/index.tsx`。

## ZeroMu 适配

技能入口先声明 ZeroMu 的实际操作约定，再读取原文；创建节点、连接素材、修改参数、发起生成均须查询当前工具及 schema。原平台的工具名、分组、团队委派、模型默认值和权限约定不被当成 ZeroMu 已实现能力。原有默认工作流保留，专项任务优先匹配对应技能。

技能列表、Agent 加载、附属文件读写、MCP resources、导出及安装共用对 `skill.md`／`SKILL.md` 的兼容处理。升级会向已初始化的技能目录补充缺失文件；同名用户文件不会被覆盖。原有提示词个人收藏与自建内容继续由原存储管理。

来源声明与许可证随内容保留：Toonflow 主仓 MIT、Tigerowo 主仓 AGPL-3.0、Basketikun 主仓 MIT；frontend-design 使用其 Apache-2.0 许可证。React 规则的 Ku 副本没有独立 LICENSE，保留其正文中的 MIT／Vercel 作者声明，同时附上来源仓库 MIT 许可证。移植入口明确标注了命名、内部链接和宿主操作适配变更。

## MCP 控制接入

复用 ZeroMu 现有 MCP 服务，没有另起第二套应用。实际通过 HTTP 和 stdio 分别验证成功，发现 41 个工具及 31 项应用管理操作。支持读取状态、项目和画布操作、节点参数、技能及附属文件、素材与插件管理、工作区文件，以及经授权的生成操作。工具调用不模拟鼠标键盘；修改画布本身仍会反映到 ZeroMu 窗口。

本机 Codex 的 `C:/Users/15942/.codex/config.toml` 已添加 `mcp_servers.zeromu`，原配置已独立备份。命令使用安装目录内的 Bun 和 `app/Resources/app/mcp/stdio.js`，通过 `data/mcpRuntime10588.json` 读取运行凭证，配置中没有复制 ZeroMu 令牌。服务地址为 `http://127.0.0.1:10588/mcp`。启动 ZeroMu 并保持 MCP 开启后可连接；如果 Codex 当前工具列表尚未刷新，重载 MCP 服务或重启 Codex。端口变更后需同步运行信息文件路径。

连接方式与配置项参照 [OpenAI MCP 文档](https://developers.openai.com/codex/mcp)。服务的实际能力与限制见 [packages/mcp/README.md](../packages/mcp/README.md)。

## 实际验证

- Server、Web、桌面宿主类型检查通过；路由重新生成；Server 构建及根目录 `bun run build:desktop` 完整构建通过。
- 提示词共 77 个唯一 ID，schema 与变量填充校验通过；新增技能的 Markdown 本地链接检查无失效链接。
- 临时数据目录模拟已有用户技能升级：列表、主文及参考文件读取成功；同名用户主文保留；重复迁移新增文件为 0。
- 实际 HTTP 验证：技能列表、附属资料、提示词列表与收藏成功；非法提示词、非法技能与越界路径返回 400。
- 临时实例通过 MCP 列出 42 个技能、250 个资源，读取 H3 参考资料成功；完整导出再安装成功，5 个包内文件和小写主入口均保留。
- 更新后的实际桌面客户端启动成功，前端 MCP 连接已注册；实际接口返回 42 个技能、77 项提示词，MCP 列出 250 个资源。原有 `workflow/SKILL.md` 摘要相同；设置中的变化仅为已查看版本记录和项目更新时间，没有变更模型凭证或 MCP 配置。
- 没有新增测试文件、测试框架或自动检查入口；没有调用付费模型或发起媒体生成，因此不将构建通过等同于所有创作效果已经验证。

完整更新包：`C:/Users/15942/Desktop/ZeroMu/build/desktop/artifacts/stable-win-x64-zeromu.tar.zst`；安装器压缩包位于同目录的 `win-x64-zeromu-Setup.zip`。安装位置：`C:/Users/15942/AppData/Local/Programs/zeromu/app`。更新前用户确认已保存并退出；程序及数据备份：`C:/Users/15942/AppData/Local/Programs/zeromu/backups/kuMigration20261114053128`。从完整更新包提取 1565 个文件后替换应用目录，独立 `data` 与工作空间未被替换。首次构建的工具链缓存错误通过复用原客户端自带 Bun 1.4.0 解决，随后以离线模式完成打包，没有安装新依赖或 SDK。打包器最后会将构建目录改写成安装器外壳，手工更新应使用上述完整更新包。

## 其他值得借鉴的能力

以下保留第一阶段基于 Ku 本地源码与 ZeroMu 的对照清单，现状描述为当时的评估。后续已按用户要求移植第 2、1、4 项（图片编辑、影视拉片、素材操作器），见 [kuFeatureMigration.md](kuFeatureMigration.md)；后续界面调整见 [kuCanvasEntryMigration.md](kuCanvasEntryMigration.md)。其余项目未在这些阶段实现。

| 优先级 | 来源与能力 | 对 ZeroMu 的价值及现状 | 本地证据 |
| --- | --- | --- | --- |
| 高 | Toonflow：影视拉片节点 | 本地检测切镜、关键帧、真实时间戳、分镜片段和可选 AI 归纳，适合从参考视频提炼分镜。ZeroMu 当前缺少完整拉片节点；本次仅移入分析模板。 | [frameAnalysisNode](../../Ku/Toonflow-app/packages/nodes/frameAnalysisNode) |
| 高 | Toonflow：图片局部重绘、多角度、重打光和全景交互 | 把已经移入的模板变成可操作的蒙版／参数界面，并复用 ZeroMu 现有媒体任务。当前不能因为提示词已导入就视为图片节点具备对应交互。 | [imageNode/src](../../Ku/Toonflow-app/packages/nodes/imageNode/src) |
| 中高 | Toonflow：Agent 的素材操作工具 | 把搜索、读取、导入素材接到内置 Agent，并借鉴内容摘要校验，减少误覆盖。ZeroMu 已有素材库和 MCP 管理能力，适合补工具入口，无须重建素材库。 | [assetOperator](../../Ku/Toonflow-app/packages/tools/assetOperator) |
| 中 | Toonflow：可交互浏览器工具卡 | 每段对话独立浏览器会话，工具卡展示实时页面并支持取消和关闭。适合查素材和核对网页；ZeroMu 目前主要是网页搜索／抓取。 | [browser](../../Ku/Toonflow-app/packages/tools/browser) |
| 中 | Tigerowo：长对话用量校准与检查点 | 依据实际输入 token 校准估算，按完整工具轮次压缩，保留未完成调用及近期创作事实。ZeroMu 已有 SDK 压缩和分支摘要，可补校准与媒体事实核验。 | [canvas-agent-memory.ts](../../Ku/infinite-canvas-tigerowo/web/src/app/(user)/canvas/agent/canvas-agent-memory.ts) |
| 中 | Tigerowo：多全景预览的 GPU 预算 | 对活跃 WebGL 预览设上限并淘汰闲置实例，避免大画布耗尽上下文；适合未来全景与现有 3D 节点的资源管理。 | [canvas-panorama-viewer.tsx](../../Ku/infinite-canvas-tigerowo/web/src/app/(user)/canvas/components/canvas-panorama-viewer.tsx) |
| 中 | Basketikun：节点 SDK 与插件目录 | 借鉴插件发现、版本、来源元数据和按需加载。ZeroMu 已有节点／工具插件及隔离执行，不需再建体系，也不直接照搬其主线程远程脚本装载。 | [plugins/canvas](../../Ku/infinite-canvas-basketikun/plugins/canvas) |
| 中 | Toonflow：文件编辑扩展边界 | Markdown 富文本与源码视图、相对资源和扩展懒加载，适合完善现有编辑体验；自动保存和冲突处理继续归宿主管理。 | [packages/ext](../../Ku/Toonflow-app/packages/ext) |
| 低，按需 | Toonflow：语音输入状态机 | 借鉴取消、失败和输入轨道管理，减少语音输入卡死；浏览器 SpeechRecognition 在桌面 WebView 上需实际验证，不能直接视为离线识别。 | [packages/asr](../../Ku/Toonflow-app/packages/asr) |
| 低，后续选择 | Basketikun：在线提示词来源刷新 | 来源独立开关、刷新时间及缓存状态可供后续在线库功能参考；此次按用户选择只记录链接。 | [prompt-source-presets.ts](../../Ku/infinite-canvas-basketikun/web/src/services/api/prompt-source-presets.ts) |

已有能力的对照项：Tigerowo 的任务停止标记与清理可用于审查 ZeroMu 现有任务取消／恢复边界；Basketikun 的便携画布媒体打包可用于审查现有 `canvasTransfer`。ZeroMu 已具备这些主体能力，不把它们列为需要从零新建的功能。Basketikun 的本地 Agent／MCP 连接方式也值得对照，但 ZeroMu 本轮已经接通自己的 MCP。
