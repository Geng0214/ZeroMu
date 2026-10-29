# 当前开发进度

## 2026-10-28 深度审计后的安全、数据与构建修复

对源码做一轮审计后按项修掉，这一批落十二个提交；到 10-29 凌晨累计五十多个提交仍未推送（每记一次进度又会多一个，不追精确数；推送要作者授权，见下文）。

出网隔离：`webFetch` 与素材下载改手动跟随重定向、逐跳复验目标；本机实测时发现两处仍能绕过字面量判断的写法并补上——`64:ff9b::/96` 与 `2002::/16` 把 IPv4 藏进 IPv6（改为先把 IPv6 展开八段再取内嵌 IPv4 过私网检查，展不开按内部地址拒绝），以及 `localhost.` 结尾点与 `ip4-localhost`、`ip6-localhost`、`localhost.localdomain` 别名（先剥结尾点再比对）。服务端 `lib/publicUrl.ts` 与工具侧副本同规则同改，对同一组用例判定一致：二十种本机与内网写法全拦，`example.com.`、`8.8.8.8.`、`localhost.com`、公网 IPv6 等不误伤。凭证静态保护扩到 `/settings/mcp/token` 与 `/a2a/token`。

数据保护：恢复画布未保存修改前先核对磁盘版本——确认框可挂起任意久，旧逻辑用挂起前的快照判断并在恢复后无条件清掉本地备份；现在恢复前重读一次，磁盘已变则保留备份并改用最新磁盘版本，未变才写回。配套的 `/read` 新增毫秒修改时间头（`Last-Modified` 只有整秒，同一秒内的并发写判不出来）。删除画布改为把画布文件改名进工作空间 `zeromuTrash/`（带时间戳、撞名不覆盖，改名失败才退回直接删除），独占节点素材仍按原引用核对结果删除；`zeromuTrash` 原是已撤除的项目回收站保留名，留着会让画布自己的写入被 409 挡掉，故移出保留名单。Agent 的文件写入、改名、删除前增加占用检查，正在画布或文档里打开的路径直接拒绝。

构建与检查：`bun run build` 纳入 `build:nodes`，服务端构建先建输出目录；独立入口端口改读 `TOONFLOW_PORT` 并在监听失败时给出可执行提示（Bun 会在 `error` 后仍补发 `listening`，用标志避免成败同现）；桌面主进程补 `unhandledRejection`/`uncaughtException` 记录到可寻址的日志路径。CI 加两道漂移门：路由表与接口文件、消息字典与界面文案——后者正是本轮暴露的漏登记形状（改了文案没重跑 extract，七条新串静默落在字典外）。两道门都不是写完就算：先在当前 HEAD 各跑一次生成命令，`router.ts`、`zhCn.json`、`messageSources.json` 零差异，说明推送不会自己报红；再造一次真实漂移——临时放一个 `routes/gateProbe.ts` 注册 `GET /`，重跑之后两道门都退出 1 拦住，探针串也确实进了字典；随后删掉探针并再生成，三份文件逐字节回到 HEAD 原状，本机不留痕迹。顺带确认路由门的报错形状：生成器按位置命名 `route1…`，增删一个接口会让整表重排（这次 diff 是 180 增 178 删），已写进步骤名，免得看 CI 日志的人以为混进了别的改动。

语言包：把抽取范围临时扩到 `apps/` 与 `packages/` 全部 `src`，键集合仍是同一套，据此判定二十份译文字典里的 597 条键再也无法由本仓库源码产生，全部剪除；字典正文由 2.52 MB 减到 1.85 MB。剪完当日生效文案 3216 条，`en` 有 1315 条，1901 条无译文按既有回退显示源码中文——是否补翻译或收起语言选项仍待作者定方向（下文按出处重算为 3218 与 1904，因为这一天里又加了新串）。

补翻译这项把账算细了一点，好让选择有数（按 `messageSources.json` 记录的出处逐条归面）：生效文案 3218 条、`en` 有 1315 条（约四成）、无译文 1904 条。无译文的来源分布是前端 1206、服务端 624、桌面 59、前后端共用 14、包内 1；前端那 1206 条里，页面 722、组件 428、`lib` 44、`App.vue` 7、`stores` 4、`main.ts` 1。更要紧的是形状：无译文里有 865 条是 8 字以内的短标签（按钮、菜单、字段名），超过 40 字的长句只有 44 条——也就是说界面主体的观感缺口集中在最便宜、也最显眼的一批短标签上，而服务端那 624 条多是提示与错误文案，混在英文界面里没那么刺目。若只想让非中文界面“看着像英文”，先补前端 1206 条（尤其那 865 条短标签）就能覆盖到，不必一次摊平 1904 条。

顺着这份账还查出一个不会被任何检查发现的机制：`extract` 只维护 `zhCn.json` 与 `messageSources.json`，二十份译文字典**从不丢键**，所以每改一次措辞就静默留下一条过期译文。实测正是这个数：今天改掉的画布删除确认句在二十份字典里各留一条，合计 20 条过期键。已按“只删不排”的方式剪干净（先验过 `JSON.stringify(dict, null, 2)` 加换行与原文件逐字节一致，确认是外科式改动），差异是 20 个文件、20 行删除、0 行新增；复检过期键 0，`@toonflow/i18n` 类型检查退出 0，运行时抽查三种情形都符合设计：被剪掉的旧句回落成中文并把 `{0}`、`{1}` 正确代入，仍在用的 `已选 {0} 项` 仍返回 `3 items selected`，新加的回收文案按回退显示中文。没有把这条检查加进 CI 门——`extract` 本身不做剪枝，加一道没有配套修复命令的门只会让改动措辞的人撞红；剪枝脚本留在仓库外，改完文案顺手跑一次即可，或者干脆让那几十字节留着也不影响行为。顺带定一条操作规矩，免得日后装到一份悄悄落后的包：本次剪枝**没有**重打包，现存的 `3f2tdeerd90d6` 与源码的差别只有这 20 条永不命中的死键，行为一致；但真要点 `--apply` 之前应当先跑一次 `bun run package:desktop`（约六七分钟，PATH 里要有 `work/buildbin`），让换装源与当时的 `HEAD` 同批，而不是记住某个旧指纹——脚本本来就按形态匹配取最新的那份，重打一次自动选中新的。

核查后不做的三项：原子写不留残——`writeAtomic` 只要临时文件已建出就无条件 `unlink`，实测覆盖成功、`exclusive` 撞已存在目标、目录不存在、同步版四种情形都不留 `.write-*.tmp` 且目标内容未被破坏，全机 data 目录与工作空间也搜不到残留，唯一漏网是被强杀（代码里已有同义注记），故不加启动清扫以免删掉别的窗口正在写的临时文件；媒体缩略图缓存本就有 1000 条上限加 60 秒节流的修剪，无需另做驱逐；`typescript` 双版本是硬约束，本机 7.0.2 只提供 `bin/tsc` 与 Go 侧 `dist/vendor`，不再导出 JS 编译器 API，而 `vue-tsc@3.3.11` 要 patch 那个 API，web 系必须留 6.x。依赖清点结果：64 个外部依赖按包名精确匹配自有代码引用，未被引用 0 个；`build/server` 82 MB 中 65 MB 是背景移除必需且锁 1.30.0 版本的 `onnxruntime-node`，由构建脚本刻意拷贝并带许可证，不可删。TOCTOU 的锁内二次校验明确放弃：这条链要求回环、同源与 `x-toonflow-workspace` 头，能利用的人本来就能往工作空间目录写文件，不值得为八条路由重排。

验证：全工作区 25 个包 `bun run typecheck` 均退出 0（含本轮之后单独跑的 web/server/desktop）；`bun run build` 三次退出 0；`bun run routes` 与重跑 extract 对 HEAD 无差异，即两道新 CI 门当前为绿。凭证静态保护用独立临时 data 目录驱动真实 `conf` 核过：写入 `settings.mcp.token` 与 `a2a.token` 后落盘文件里既无明文、也只有 `zeromuCredential` 信封，未受保护字段仍是明文可读；再把信封的 `keyId` 换成系统凭据库里不存在的 UUID，重读时保留密文原样、不清空配置也不降级为明文，同一层的其他字段完好——即密钥丢失只导致该密钥需要重新输入。真机 HTTP：同一秒内连续读取，`Last-Modified` 三值相同而毫秒头三值互异，源码运行与 `build/server` 产物皆然。真界面（独立端口 + 干净 data 目录 + 临时工作空间，跑 `build/web` 产物）实测画布恢复两个分支——并发写入时磁盘保持对方五个节点、弹冲突提示、本地备份仍在；无并发时草稿写回三个节点并清空备份——以及两条删除路径均落进 `zeromuTrash`、列表与提示正确。真实安装目录结构下驱动 `createWindowsUpdater`：摘要一致时走到退出批准且缓存保留，摘要被改动时先抛出不一致提示、一次未请求退出、tar 与准备记录同时清除。素材下载的逐跳复验用替换 `fetch` 驱动真实 `downloadAsset`：首跳 302 指向 `http://127.0.0.1` 时抛出「生成结果重定向地址不能指向本机或内网地址」且那个内网地址从未被请求（只发生一次调用），正常的两跳会跟满并取回字节，第六跳之后抛「重定向超过 5 次」——证明拦截发生在取用之前，也证明它不是因为不跟随重定向而看起来安全。`webFetch` 工具侧重定向链用同一手法核过，三种结果与素材下载一致（一跳转内网时该地址一次也没被请求、正常两跳跟满、第六跳后按上限中止）。端口冲突在 `build/server` 产物上核过：第二个实例打印带换端口命令的失败提示并以退出码 1 结束，没有「启动成功」与失败同时出现，第一个实例不受影响继续服务。凭证保护另外在**真实数据与真实接口**上核过两遍：一是逐值读出两个实际设置库（开发 `data/settings.json`、装机 `work/native228/data/settings.json`）与一处历史测试库，按名称匹配 key/token/secret/credential/password 的所有字段里，唯一的明文只剩 `credentialStorageKeyId`——那是密钥的标识而非密钥材料，材料在系统凭据库里，两个库的 `mcp.token` 一个不存在、一个是 `zeromuCredential` 信封；二是走真实的 `PUT /api/settings/save` 写入令牌后，临时库的落盘文件同样只有信封、检索不到那串明文，随后 `GET /api/mcp/control/events` 的鉴权矩阵符合预期（缺 Authorization、Bearer 不匹配、Bearer 短于 32 位都是 403，正确令牌打开事件流，把 MCP 关掉后同样的令牌又回到 403），`GET /api/settings/get` 带工作空间头才回传设置、缺该头 403、伪造 Origin 403。设置响应里仍含解密后的 `mcp.token` 是既有取舍：页面要用它生成外部 Agent 配置，防护靠的是本机回环、同源与该请求头三件一起，而非响应遮蔽。

仍属未验：桌面异常兜底需要在真 Electrobun 宿主里才能触发（`electrobun/main` 在普通 Bun 下无法导入），本轮补了一层间接证据——换装包里 `Resources/main.js` 只是 7.5 KB 的宿主入口，真正的桌面端主进程代码在 `Resources/app/bun/index.js`，实测该文件同时含有 `unhandledRejection` 兜底与新的更新校验提示，也就是这些改动确实随包进入宿主加载的那份代码，缺的只有在原生宿主里实际触发一次；落盘用的 `writeAtomicSync` 已单独核过；本轮改动尚未装进 `work/native228`，因为工作区还有作者未完成的换装改动会一起进产物；`data/` 里十三项约 11.6 MB 已确认零源码引用的旧验证产物（66 份 `serviceLogs`、`creationUiReview` 等 `*Review`、`legacyModelBackup`、`speechPreview`、`assetMetadata`）未删除，等作者授权；更新链路的传输完整性与缓存校验已闭合，发布者签名仍待作者选择代码签名证书或自管密钥（后者会要求重发一次现有产物）。

顺带查出的本机残留：Windows 凭据库 `zeromu.apiCredentials` 里的密钥远多于实际在用的——整台机器上四个设置库（开发 `data/`、装机 `work/native228/data/`、其工作空间布局备份、`work/t/data/`）里出现过的 `keyId`（含信封内嵌的）一共只有 6 个，当前在库 179 枚、无人引用 176 条（同日稍晚复算已是 181 枚、178 条——数字随应用使用会变，脚本每次运行现算，不把名单当最终值），具体条数见下一段。清理要取差集后逐条 `cmdkey /delete`，属不可逆删除，未经作者同意没有动手；仓库外的准备脚本每次运行都重新扫描全部 `settings.json` 现算差集（不吃过期名单），默认只报告、加 `--apply` 才删，并用我自己探测留下的一枚孤儿密钥实测过删除命令的形式（`cmdkey /delete:zeromu.apiCredentials/<uuid>` 成功，复读为 0），确认误删后果可承受：应用侧遇到密钥缺失会保留密文、不清空配置、只要求重新输入那一个密钥。等作者授权后一条命令即可清完。这条链的删除分支也照换装那样先演练了，而且演练前读码读出一个更值得拦的东西：脚本原先没有任何前置校验，如果那次桌面扫描一个含凭据的设置库都没读到（目录被移动、读取失败都一样静默返回），引用集就是空集，差集会等于整库——`--apply` 一次就把正在用的密钥一起清光。现加两道拒绝闸门（仅 `--apply` 生效）：扫不到任何设置库、或在库密钥与引用集零交集，任一成立就退出 1 不动手。删除回路本身用三枚现造的一次性凭据演练：`--apply --only <三枚 id>` 精确删掉这 3 枚、复核残留为 0、其余 179 枚孤儿与 3 枚在用密钥数量不变；`--only` 里给一个库里不存在的 id 时按预期退出 1（实测退出码为 1）。另外记一句免得数字对不上被当成缺陷：每次为验证新建数据目录都会多铸一枚无人引用的密钥，本轮打包与黑盒复验就各留下一枚，所以孤儿数从 178 变成 179——脚本每次现算差集，这不影响删除范围。

同轮逐项重读注册表时发现先前那轮协议与卸载登记修复并不完全：`HKCU\Software\Classes\zeromu\DefaultIcon` 仍指向另一台早期工程副本里某个验收目录下的 `app.ico`——该目录已不存在，且路径里还带着旧工程名。已改为本机实际安装的 `work\native228\app\Resources\app.ico`（该文件存在，153 KB）并复读确认；其余各项本就正确：协议默认值与 `URL Protocol`、`shell\open\command` 指向 `protocolLauncher.exe`、卸载项 `local.zeromu.desktop.stable` 的 DisplayName/DisplayVersion/InstallLocation/DisplayIcon/UninstallString 均指向现有文件。这一项为什么在上次核查中漏掉没能确证：安装包脚本与运行时注册写的都是实际安装路径，而运行时的取舍是只补全缺失的协议键、不覆盖已有注册，所以迁址或历史手工修复之后，个别值可能长期停在旧路径上；具体来历要靠当时的操作记录才能定，这里不编。教训是核查这类登记要逐值读取并核对文件是否存在，只看键在不在或只盯命令项会漏。

不可达代码这条也做了一次系统清点，不再靠逐处眼看：扫遍 751 份自有源码文件（排除 `node_modules`、构建产物、验收目录与随包 vendoring 的 `.hutch` SDK），列出所有跨文件无人引用的导出符号，再区分"本文件内仍在用"与"完全无引用"。结果是完全无引用的只有两处，且都是刻意保留的对外接口——`packages/nodeScaffold/src/nodeInputs.ts` 的 `useNodeTools` 带 `@deprecated`，是给已发布节点源码留的兼容入口；`packages/teamScaffold/index.ts` 的 `createTeamConfig` 写在该包 readme 里，是生成的团队包要用的公共 API，包 `exports` 也把根入口暴露出去。另有二十六处 `export` 只在本文件内使用（如 `redactSecrets`、`moneyText`、`backgroundRemovalModel`），属于多余的导出关键字而非死代码，去掉它们只会制造无意义 diff，不动。

资源生命周期也扫了一遍：自有前端与包内 `setInterval` 与 `clearInterval` 配对无缺（零个不匹配文件）；按计数挑出五个可疑文件后逐个读到上下文，全部是刻意写法而非泄漏——`nodeFrame`/`toolFrame` 的首帧 `message` 监听在回调里自我移除、其余一次性监听都带 `{ once: true }` 并在 `pagehide` 关闭通道或断开观察器；`director3dNode/sceneEditor` 的多数量监听属于 three.js 对象（随场景释放），它自己的 `blur`/`visibilitychange` 成对增删；`nodeScaffold/useNodePreviewReady` 是挂在 globalThis 上的共享单例观察器，按 `onCleanup` 逐目标 `unobserve`，此处调用 `disconnect` 反而会误伤共享观察器。这一轴的结论是干净的，没有为凑改动去动这些代码。

换装与发布链路也跑到位并核清了前置条件。`bun run package:desktop` 走通了到应用包为止的全部环节，产出 `build/desktop/artifacts/stable-win-x64-zeromu.tar.zst`（72.25 MB）与 `win-x64-zeromu-Setup.zip`（72.67 MB）加更新清单；把包内的 `Resources/<hash>.tar.zst` 解出来逐项核对，顶层与本机已安装布局一致（`app`、`main.js`、`version.json`、`app.ico`、`uninstall` 同层，`bin` 内是 `launcher.exe`、`bun.exe`、`ElectrobunCore.dll` 等）。在该包内实测本轮改动确实在产物里：`X-Toonflow-Mtime`、`zeromuTrash`（含前端三份文案块）、更新校验提示、草稿冲突提示、逐跳重定向复验、以及 IPv6 内嵌 IPv4 的 `64:ff9b`/`6to4` 常量与本机别名规则都能搜到。两处前置条件要说清：一是 `makensis.exe` 在这台机器上已经找不到（默认位置与常见目录都搜过，`NSIS_PATH` 也没设），所以**可发行的 Setup.exe 这一步现在做不了**，需要装 NSIS 3 或把 `NSIS_PATH` 指过去——本机换装不依赖它，用包内 tar 直接替换即可；二是本轮某次 `bun run build` 在 web 步骤因 `apps/web/src/types/components.d.ts` 被并发占用报 `UNKNOWN: open` 退出 1，同一条命令稍后重跑即通过，属编辑器/开发实例同时写文件的偶发冲突，不是源码问题（同日全量构建与打包内部构建均退出 0）。换装步骤整理成仓库外一条命令（默认 `--check` 只读、`--simulate` 演练解包、`--apply` 才替换 `app/Resources` 与 `app/bin`，保留 `desktopRuntime.json` 与 `bin/app.log`，可选 `--backup`），已用 `--simulate` 实跑核对布局并自动清理临时目录，未碰现装应用；等作者授权后再执行。本轮某次根构建还暴露一点：待装包与现装版本号同为 2.0.36，只有构建指纹不同——真要发布需按流程递增 `appVersion`。

工作区文件接口的信任边界也在产物上成批试过（12 类恶意或越界输入）：`../escape.json`、绝对路径 `C:\Windows\win.ini`、非法字符 `a<b.json`、系统保留名 `con.json`、`..`、内嵌 `a/../../b.json` 全部 400「文件路径无效」；空路径与 `.` 走 400「只能读取文件」；不存在的文件与全角文件名 404；去掉 `x-toonflow-workspace` 头 403「服务器部署只能使用服务器工作区」，伪造 Origin 403「仅允许本机零幕页面访问」；`remove` 传根目录 400「不能修改工作区根目录」，读目录 400「只能读取文件」，伪造预览令牌 403「预览链接无效」；非空判断也成立（空目录可直接删，列表把 `library`/`projectData`/`promptLibrary` 归为目录、画布 JSON 归为文件）。唯一一处宽松是**文件路径结尾带斜杠**（`x.json/`）会被归一后正常读到内容——它仍落在根内、也不影响目录与删除判定，属校验宽松而非越界，没有为它加改动。另需说明：这些边界测试各起了新的数据目录，按上一段所述每起一次就多一枚无人回收的凭据密钥，所以上面那个孤儿计数会略低于实际，真要清理时重新生成差集即可。

同类做法也给了 `data/` 那批旧验证产物：仓库外一条命令，默认只报告、`--apply` 才删，每次运行都重新在 `apps/*/src`、`packages/*/src` 的 `.ts/.vue` 里搜目录名来判定引用。按现行源码算，可删十三项约 11.63 MB（`serviceLogs` 4.5、`creationUiReview` 3.8、`speechPreview` 2.3、`channelFormatReview` 0.6、`libraryReview` 0.3，其余八项接近 0），`work/native228/data/` 里没有可删项；另用一次针对性搜索排除了“文件名靠拼接生成而搜不到”的可能（没有 `"asset…"/"speech…" + ` 这类动态拼名，源码里的 `audio/speech` 命中的是 OpenAI 兼容的语音接口与图标别名，与此无关）。这一版脚本本身也是一次教训：初版把 `docs/` 与更新说明的散文也算成引用，结果 `serviceLogs` 这类垃圾被我自己写进进度页的句子“救活”了——判定引用只认会编译执行的源码，散文不算。候选规则后来也改了：原先靠手抄名单，实测漏掉 `modelKindsReview`、`responsiveReview`、`speechValidation` 三项同类产物，现改为「显式名单 + 一切以 `Review` 结尾」，仍由零引用把关，项数从十变为十三。`--apply` 分支同样在 `data/` 的副本上实跑过：十三项全删，`settings.json`、`ffmpeg`、`nodes`、`tools`、`skills`、`providers`、`cache`、`assets`、`workspaces`、`mediaChannelChecks`、`studioDrafts` 以及我额外放进夹具的对照标记全部原样留下，`settings.json` 的字节数与修改时间与原件一致；脚本现在还会把没被任何规则命中的条目连大小一并列出，方便一眼看出有没有没归类的东西。夹具当场删除。等作者授权一条命令清完。

另一处同类未改：`apps/web/src/pages/assets/materialCollection.vue` 的删除素材仍是硬删且文案写明不可撤销。

同一轮还发现并补上一个我此前漏掉的出网面：出网隔离之前只覆盖了网页抓取与素材下载，**插件安装**（工具、节点、技能、桌面插件的远端地址）走的是 `utils/plugins/install.ts` 里另一条下载实现，它虽然手动跟随重定向、限协议、限体积，却从不判断目标是否内网——粘贴 `http://169.254.169.254/...` 或本机地址就会由服务端去取。现在在 `remoteAddress()` 里复用 `assertPublicUrl`，初始地址与每一跳都判（该函数正是每一跳的必经入口），拒绝时给出可执行的替代路径「本机开发的插件请用“选择文件”安装」。产物实测：`127.0.0.1`、`169.254.169.254`、`[::1]`、`10.0.0.5`、`localhost` 五种地址全部 400 且提示一致；文件上传那条路不经过网络判断，仍按原有的工具名与元数据校验走，未被这次改动影响。新增文案已重跑 extract 登记，更新说明补了一条对应限制。

补完之后把服务端所有对外取数点列全并按“谁能决定目标地址”归类核了一遍，出网这条轴到此是闭合的：`webFetch` 与素材下载按 `assertPublicUrl` 逐跳拦；插件安装本轮接上同一道；`plugins/toolSyncClient.ts` 与 `toolSyncRelay.ts` 是插件回连本机通道，按设计只允许 `http:` + 主机名恰为 `127.0.0.1` 且不含账号密码，别的直接拒绝；背景移除模型地址固定在 BiRefNet 官方 release，且下载时按流累计字节并核对固定 sha256、大小双重校验，装后每次读取还会再核一次摘要，与 `data/ffmpeg` 用的是同一类做法——FFmpeg 下载走固定目录表，边下边哈希、只有校验通过才解压、执行与整体换目录，压缩与解压各有 128/256 MB 上限，落盘用 `wx` 不覆盖。渠道、插件市场、技能与调试接口使用用户在设置里填的服务器地址，本机跑 Ollama、LM Studio 之类是正当用法，不按内网拦。剩下的已明确一处小残口：FFmpeg 那处 `fetch` 用默认跟随重定向，若选用的 GitHub 镜像被劫持，可以把它引到内网地址上产生一次服务端 GET（内容仍会被固定 sha256 挡下，所以是请求侧信道而非代码替换）；改成与安装路径同样的手动逐跳复验是一行的事，但这条链路只有在真下载几十 MB 时才能完整验证，未在能验证之前动它。加上早已记明的 DNS 重绑定上限，出网这一项的边界与代价都写在纸面上了。

顺着同一类思路把**破坏性文件操作**也列全核了一遍（前端 14 个 `remove` 调用点、服务端 13 个 `rm`/`rmdir`/`rmSync` 点）。结论是一处真问题加一整套已经收紧的设计：唯一漏的是内置 Agent 历史列表里那颗“移除历史对话”按钮——一次点击就 `emit('remove')` 并直接删掉 `.agent/sessions/<file>.jsonl`，整条链没有任何确认（画布删除、工作空间文件删除都有），而那个文件就是对话正文与整理结果本身；已按同族做法补一次确认，并在确认框挂起之后重新核对工作空间未切换、目标仍在列表里。这一处只到 `vue-tsc` 与代码复核：要走到那个弹窗得有真实格式的会话文件，`SessionManager.list` 不认合成的头，而同一套确认框机制今天已在真界面上被跑过四次（画布恢复两个分支、画布删除两条路径），所以按“机制已实测、接线靠类型检查与复核”记录，不写成已实测。其余各点经查都是安全设计而非漏口：导入画布素材失败时的清理只删自己 `mkdir` 成功过的目录且限定前缀深度，落盘一律 `exclusive`；插件节点的文件接口用 `own()` 把读写死锁在 `assets/<nodeId>` 内；技能与团队卸载前 `readFiles` 已核过实际目录范围；工作空间初始化回滚只删带 created 标志的三个文件；FFmpeg 安装只清理自己 `mkdtemp` 出来且仍在数据目录内的临时目录；服务端资源接口的目录删除不递归。MCP 与内置 Agent 两条外部写入口也都确认过：`mcp/tools.ts` 在写、改名、删除前调 `assertFileNotOpen`，并对源与目标各调 `protectWorkspaceRoot`，Agent 侧四个写入口同样带占用检查（改名两处），不是我移动该函数时漏掉的。

并发与协调这一轴单独查了一遍，起点是一个错的猜测、结论是这里没有缺陷。先把所有带写删的接口点列出来比对谁加锁：工作区文件的写、改名、删除、建目录，资源接口的四条，以及 Agent/MCP 的写入口，都在 `lockWorkspaceFiles` 里跑；`rename` 把源与目标一起加锁并在加锁前就完成两个路径的根保护与保留名校验，顺序是对的。剩下十个“看不到锁”的文件（路由表生成、MCP 运行时 pid 文件、背景移除、插件初始化、制作记录与素材带入、团队安装与卸载、媒体预览缓存）实际都不需要额外业务锁：它们要么只写自己 `mkdtemp` 出来的暂存目录，要么走 `writeAtomic`——而 `writeAtomic` 本身就带按路径的协调队列与 `wx`/原子改名语义。我一度怀疑 `library/metadata.json` 有丢更新问题（素材标题、描述、标签是读-改-写，而各接口只锁素材文件本身，两条并发保存的锁不重叠），读到底才否掉：`updateMetadata` 内部串了一条模块级 `pending` 队列，`relocateMetadata` 也走同一入口，所有对该文件的改写在进程内天然排队，`writeAtomic` 再兜一层。顺带看清一个可接受的代价：那条队列不分文件路径，跨工作空间的元数据写入也会互相排队——单进程桌面场景下无所谓，就没去改。

同一次核查还确认了 `assets/remove` 目录删除不递归、`organize` 只锁它要动的目标集合、`FFmpeg` 与插件安装的清理都限定在自己创建的临时目录内。

前端资源生命周期另查了一处更具体的：本地文件预览用的 `URL.createObjectURL` 缓存。六个创建点与撤销点数量全配对，接着核 `workspaceFiles.ts` 里那套按 key 引用计数的缓存——`invalidateUrls` 在写、改名、删除后**只把条目从 Map 摘掉而不撤销 URL**，看着像泄漏；读到 `release()` 才确认是有意的正确设计：`acquireUrl` 同步把 `users` 加一，所以仍在 Map 里的条目必有使用者，撤销一律推迟到最后一个使用者离开，那时即使条目早被失效掉，`revoke` 那行在 `if` 外面照样执行；失效后重新取会生成一条新 entry，老 holder 释放时只撤销老 URL，不会误伤新的。也顺着试了“最后一个使用者刚走、同一拍内又有人取同一 key”会不会拿到正在被撤销的 URL：删除是先于撤销的同步动作，后来的 acquire 只会看到空位并新建，所以不成立。两个猜测都被读否定，未作改动，记下免得日后有人来“修”它。

费用与预算这条数值轴也查了，实现是正确的一路：金额一律走定点 BigInt（微元 1e6），入口用 `^(?:0|[1-9]\d*)(?:\.\d{1,6})?$` 严格卡格式，`.5`、七位小数、负号、科学计数都拒；实测多位小数量（`0.000001`、`0.005`、`1.50`、`12345.678901`、`999999999.999999`）文本↔整数往返无损，`0.1 + 0.2` 得 `0.3` 而非浮点尾数，负差额（预算余额）也正确渲染。计价按 `unitPrice * units` 再除以 1e6 且**向上取整**，作为预算闸门方向保守；字符数用 `[...prompt].length` 按码点计，UTF-16 代理对不会少算；匹配度用 `Math.max(-1, ...[])` 兜住空数组。全模块唯一的 `Number(...)` 是把布尔转成 0/1 计数，不参与金额；预算比较、余额与提交闸门都用 `moneyUnits` 转 BigInt 后比。因此费用页不存在浮点累加误差这一类问题，未作改动。

错误路径上的资源释放同样扫完：服务端与包内共 10 个 `getReader()` 点，逐个核到取消分支都有收口（`finally { void reader.cancel().catch(() => {}) }` 或与 `try/finally` 配对），含 `media/debug.ts` 那种先克隆再读预览流的写法。共享原语 `@toonflow/file/bun` 的托管流值得单记：`start` 拿不到读锁或已取消都只释放一次，`pull` 在结束与异常两支都释放，`cancel` 用 `try/finally` 保证读锁必放；我特意验了两种交错顺序不会重复释放——取消早到时 `release` 仍是 `undefined`，锁稍后由 `start` 拿到并自行释放。结论也是无需改动。

译文模板本身也过了一遍，两个怀疑都被实测否定。其一是占位符一致性：二十份字典里被挑出来的只有英文的两条值，它们用了 ICU 复数写法（`{0, plural, one {…} other {…}}`），看着像"占位符对不上"和"多余花括号"，实际是有效语法——en 的 `已选 {0} 项` 在 n=1/n=3 下分别给出 `1 item selected` / `3 items selected`，`删除选中节点（{0}）` 也跟着变单复数；ja、ru、vi 走普通 `{0}` 插入，同样全部正常返回，无一处抛错。其二是键里带字面花括号的两条（一条配置说明里的 `{"resolution":"720p"}`，一条提示词变量的 `{{product}}`），担心被带参调用时构造 `IntlMessageFormat` 抛错，实测带参与不带参都原样返回，不会打断界面。顺带查出一个属于翻译质量而非缺陷的例子：ru 的 `已选 {0} 项` 无论 1 还是 3 都是 `…элементов`，俄语需要一/少/多三种复数形式，这类只能并入"要不要补翻译、由谁翻"的决定，不在这里逐条手改。

装机前置也就地备好了：重新打了一次包，产出与当前源码同批的应用包 `Resources/5wwydtoo05x3.tar.zst`（72.25 MB）——后来因为更新器那条提示文案又改动过一次桌面源码，随即重打成 `Resources/3cugnhiterim.tar.zst`（72.25 MB，旧的那份已被同目录覆盖），再后来文件名长度那处服务端改动又重打成当前待装的 `Resources/3f2tdeerd90d6.tar.zst`，换装脚本按「形态匹配取最新」自动选中最新的这份，待装内容与源码始终同批。解包实测关键改动都在里面——服务端含插件安装的内网拦截提示与 `X-Toonflow-Mtime`，前端含"移入工作空间的"回收文案与对话移除确认；新包解出后逐项搜过，五项提示全部命中（桌面主进程一份、前端分块三份）。打包链唯一仍失败的是最后的 NSIS 一步（这台机器没有 `makensis.exe`），只影响可发行 `Setup.exe`，不影响本机换装。这一步顺手核实了一个容易搞混的地方：`app/stable-win-x64/zeromu-Setup.exe` 与 `zeromu/bin/launcher.exe` 的 SHA-256 完全相同（`fbbb836f…`），它只是 SDK 自带的安装入口（在 `win-x64-zeromu-Setup.zip` 里与 `.installer/zeromu-Setup.tar.zst` 配对），没有 WebView2 引导、运行中检查与卸载界面；`release.ts` 要求的发布交付物是 `artifacts/zeromu-<版本>-Setup.exe`，缺它就直接拒绝创建发布快照——读代码确认没有「退化成用 SDK 那份顶替」的分支，这条误发风险不存在。区分已写进开发文档。远端状态也核过：`origin/main` 与本地记录一致、没有他人新提交，推送会是干净快进；但要说清 `git ls-remote` 读公开仓库不需要凭据，所以这只代表"无分叉"，不代表已验证写权限。另外 `components.d.ts` 的占用在这半天里复发了三次（根构建、打包、单独构建 web 各一次），重试都能过，暂按外部编辑器或监视器持锁看待；若继续复发，可以把 `unplugin-vue-components` 的 `dts` 输出挪到 `build/` 下避开编辑器打开的路径，但那个文件此刻正在作者手里改，不由我动。

产物层面的黑盒复验也补上了。此前关于随包代码的证据只有「在包里搜到这些串」，这次把 `build/server` 真跑起来打 HTTP（临时数据目录、临时工作区、`toonflowDesktop=1`、监听两个备用端口）：`/api/tools/install` 对九种本机与内网写法——回环、云元数据、`::ffff:127.0.0.1`、`localhost.localdomain`、结尾点、`64:ff9b::/96`、`2002::/16`、十进制 `2130706433`、私网——一律 400 并给出内网拦截提示，公网对照地址返回 502「下载连接失败」，说明闸门没有顺手把正常出网一起拦掉；`/read` 返回 `X-Toonflow-Mtime: 1793222486746.265`，毫秒粒度确实到位，`Cache-Control: no-store`、`Content-Security-Policy: sandbox`、`X-Content-Type-Options: nosniff` 三个头同现；`mkdir zeromuTrash` 与把画布改名进 `zeromuTrash/<时间戳>-canvasB.json` 都返回成功且落盘核对文件真在，而保留名单里的其余项（`library`）仍然 409，说明移出那一项没有连带放宽边界；越界读取 `../../win.ini` 仍是 400「文件路径无效」。验证用的临时目录与脚本当场删除，两个端口复读为拒连。发布前置的清单层也一并核过：三个工作流引用的脚本与文件（`buildMac.ts`、`compat/macIntel`、`installer.nsi`、两个 `.cs`、`logo.ico`、`routes` 与 `typecheck`）逐项存在；未推送的提交只改过 `packageManager` 与 `build` 两处不参与依赖解析的字段，`bun.lock` 无需跟着动，`bun install --frozen-lockfile` 不会因此报红；跨包导出映射逐项查目标文件是否存在，15 份清单 63 个导出 0 缺失，只有 `nodeScaffold` 删组件时留下一个空行，已清掉。

换装这条链也先跑在副本上验了一遍，因为它此前只演练到 `--simulate`，`--apply` 分支从没真执行过——把 `work/native228` 整份复制成临时夹具（229 MB），加一行标记进 `bin/app.log`，再对夹具跑 `--apply --backup`。这一步立刻抓到一个会让授权当天直接失败的问题：脚本按「恰好 13 位字母数字」筛换装源，而本轮构建指纹是 12 位的 `5wwydtoo05x3`（上一份装机是 13 位的 `39o6iqavnu31r`，所以之前从没暴露），真跑时报的是「缺少换装源」。已改成按形态匹配再取修改时间最新的一个。换装后逐项复核：`Resources/version.json` 指纹变为 `5wwydtoo05x3`，`Resources/app/bun/index.js` 里同时能搜到内网拦截提示与 `X-Toonflow-Mtime`，前端资源里出现 `zeromuTrash` 与 `canvasTransfer` 分块，说明这一轮的四项改动确实随换装落到安装布局；`desktopRuntime.json` 与 `app.log` 的 SHA-256 与换装前逐字节相同，`app.log` 里那行夹具标记还在，即保留项既没被删也没被截断；`--backup` 生成的目录含 `bin` 与 `Resources`、指纹仍是旧的那份（约 222 MB，这解释了为什么默认不启用备份）。夹具、备份和临时解包目录都已删除，`work/` 回到 235 MB。打包之后又提交了九个提交，逐条对过是否影响待装内容：改动的文件只有 `.github/workflows/checks.yml`、`docs/development.md`、`docs/progress.md` 和 `packages/nodeScaffold/package.json`（后者只是删一个空行），而解开待装包查目录，随包文档只有 `app/skills/**` 与 `app/mcp/**` 那 14 个 `.md`，`docs/` 与 `nodeScaffold` 都不在包里——所以这份包仍与当前源码等价，不必为这几个提交重打。同一趟清单里顺带把版本疑虑消掉了：包内 `version.json` 报的运行时是 Electrobun 自带的 Bun 1.4.0，而开发期要求 ≥1.4.3（`undici` 的 `webidl.util.markAsUncloneable` 在更旧版本不存在，会让 dev server 直接崩）。这条不适用于装机：`undici` 只出现在根 `package.json` 的 `overrides`（是给传递依赖锁版本，不是我自己 import 的东西，全仓源码对它零引用），且打包链不搬 `node_modules`——包内 `node_modules` 只有 `onnxruntime-common` 与 `onnxruntime-node` 两个，`markAsUncloneable` 在所有构建产物里搜不到任何一处。也就是说 1.4.0 的宿主运行时不会走那条崩溃路径；上限记在这儿：将来若让运行时真的从 `node_modules` 加载 `undici`，这个不适用结论就失效，届时要同步抬 Electrobun 的 Bun 版本。

那次夹具只核到「版本与保留项对、代码串在位」，漏了真正会让人担心的一问：换装会不会把现装里需要的文件删掉。这次直接拿现装目录与新包内层归档逐文件比对——比对来源是 `Resources/<指纹>.tar.zst` 解出来的那份布局，也就是脚本实际拷贝的东西，不是外层那个只带 `launcher.exe` 的 SDK 目录。`bin` 两边各 7 个文件、名字完全一致（`launcher.exe`、`bun.exe`、`ElectrobunCore.dll`、`libNativeWrapper.dll`、`libasar.dll`、`bspatch.exe`、`zig-zstd.exe`），`Resources` 顶层 8 项一一对应；再把整棵树拉平逐文件比，现装 1312 个文件、待装 1311 个，除哈希分块的新旧替换外，唯一一条「只在现装」的就是 `desktopRuntime.json`——正是脚本显式保留的那个。结论是这次换装删掉的只有上一版构建的分块残留，碰不到宿主需要的运行库。协议登记的两个落点顺着查了：`zeromu` 键的 `DefaultIcon` 指向 `app\Resources\app.ico`、`shell\open\command` 指向 `app\Resources\app\protocolLauncher.exe`，两者都在新包里，换装后链接不会指到已删文件；`uninstall.exe` 与 `UninstallNSIS.exe` 在安装根目录，脚本只动 `app/Resources` 与 `app/bin`，够不着它们。

同一批还顺手做了文件名的边界实测（用新构建的服务打真实 HTTP，逐个长度二分）：带空格与 emoji 的画布名、250 字符名都能正常写入读回且内容一致，`con.json`、`aux.json` 这类设备名与 `../../` 越界都如实 400，但**单个名称到 256 字符就变味了**——底层报的是 ENOENT，被统一错误处理翻译成「找不到这个文件或文件夹，可能已被移动、删除」，把「名字太长」说成「文件不见了」。边界很干净：255 字符通过、256 起失败，正是 Windows 单段名称的 255 上限（这台机器上 Bun 能写 300 字符的总路径，所以卡的不是总长而是每段长度）。修法放在所有工作区文件接口共用的 `resolveWorkspacePath` 里加一段名称长度判断，写、建目录、改名三条路径都跟着变成 400「文件名过长，单个名称最多 255 个字符」，实测逐一确认；那句提示是新串，抽取脚本已收进字典（这也是我之前加的字典门该起作用的地方，全工作区 `typecheck` 退出 0）。两处顺带排除的怀疑记下：画布命名在前端 `validCanvasName` 已限 120 字符，走不到这个上限，所以不需要在前端再叠一道重复校验；删除接口用的是 `rm(path, { recursive })`、没带 `force: true`，不会把我清理临时目录时遇到的那种「部分失败却报成功」搬进产品里。

改完重打了一次包（新指纹 `3f2tdeerd90d6`，又是一次 13 位——正是之前那个「按 13 位筛包」的缺陷会漏掉的形状，现在按形态匹配自动选中），解包确认这一轮的提示全部在位：名称过长提示、更新地址带凭据提示、内网拦截提示与 `X-Toonflow-Mtime` 都在桌面主进程与服务端合成的 `index.js` 里，回收文案在前端分块中。打包唯一的失败仍是最后的 NSIS 一步。

顺着文件名往下，把读取的分段与写入的并发门也用真实 HTTP 打了一遍，结论都是对的、没有改动。分段读取（`Range`）：整份 200、`bytes=0-99` 与尾段、后缀范围都 206 且 `Content-Range` 精确，越界给 416 `bytes */1048576`，畸形与多段按 HTTP 规范退回整份 200；关键是那三个安全头与毫秒 `mtime` 在 200、206、416 三种响应上都在位，`Cache-Control: no-store` 没被分段路径漏掉。这里有一处看着像 bug 的形状值得记：0 字节文件带 `Range` 时服务端返回 416 `bytes */0`，而前端 `readText` 专门把这一种情形折成空字符串、其余 416 照常抛错——实测确认这个特判对应的是真实服务端行为，不是防御性废码，别当冗余删掉。前端只在自己传入的 `maxBytes` 是正整数时才发 `Range`（非正整数直接报「读取字节数必须为正整数」），所以不存在「发了畸形范围、悄悄下载整份」的路径。并发门：同一个文件同时打五次写入，正好一次 200、四次 409「文件正在使用，请等待操作完成」，随后单独一次写入成功且读回的是最后那次的内容，说明锁既拦住了并发也没有把文件永久卡死；再打一次「把内容写进目录」这种必然失败的请求，返回 403 与诚实的系统提示，其后一次正常写入仍然 200，失败分支的释放也到位（代码里是 `try/finally`，这次是行为级确认）。清理时踩到一个自己的坑：临时脚本用 `rmSync(..., { force: true })` 删 255 字符名的一堆文件，报了成功但目录还在——`force` 会把单项失败一起咽掉，改成不带 `force` 逐条删才干净；产品的删除接口本来就没用 `force`，这个坑不在代码里，只在我自己的清理脚本里。另外如实报一笔残留：这轮为验证新起了两个临时数据目录，凭据库因此各铸一枚孤儿，现共 184 枚、无人引用 181 枚，仍在同一条待授权清理命令的范围内；教训已并进记忆——多个验证进程复用同一个临时目录就只铸一枚，整份复制真实 `data` 则一枚都不多。

体积这条边界也打完了，结论都是对的。装配层给的限额是工作区写入 100 MB、通用 JSON 8 MB：101 MB 的原始写入返回 413 与「请求内容过大，请减少附件或分批操作」，而且是整份拒绝——被拒之后列目录只剩先前那个小文件，小文件内容一字未变；9 MB 的 JSON 请求同样是 413 这句人话；随手塞一段畸形 JSON 得到 400「请求内容不是有效的 JSON」，不是堆栈页。反向再验大块头能否安全落地：90 MB 一次写入成功，落盘字节数与提交完全一致，读回后按质数步长抽样逐字节比对没有错位，目录里也没有 `.write-*` 残留，原子写在大文件这条路上同样不留半截。这轮起服务用的是真实 `data` 的整份副本，事后复核凭据库仍是 184 枚在库、181 枚孤儿，一枚都没有多铸——上面那条避坑做法是有效的。

装机前的兼容性也照了一遍：把 `work/native228/data` 整份复制到临时目录，用新构建的 `build/server` 指过去起进程，再打十一个只读接口——设置、工作空间列表、工具、节点、技能、MCP 状态、a2a、Agent 列表、媒体渠道列表与两份个人化文档（后两个必须带 `?document=memory|agents`，缺参数时的 400 是校验该有的行为，不是缺陷）——全部 200，进程日志里没有任何 error 或异常行。响应用「字段路径 + 值形状」的方式扫过一遍，53 个字符串字段里没有一个呈密钥形态，唯一超过 40 字符的是 `readme` 与 `revision`（后者是空内容的 SHA-256），确认这些接口不把凭据内容送到渲染端；粗正则报出的那一次「疑似密钥」就是这个哈希，属误报。因为是整份复制数据目录、`settings.json` 里已带 keyId，这次没有新铸凭据，事后复核仍是 182 枚在库、179 枚无人引用，数字没动。更新链路顺带读了码：清单与安装包都走 `fetchUpdateArtifact` 逐跳校验，一旦起点是 HTTPS 就不允许降级到 HTTP，只有本机测试把 `baseUrl` 配成 http 时才放行回环；远端 `releases/latest/download/stable-win-x64-update.json` 目前实测 404（这个 fork 还没发布过 release），所以现装客户端点「检查更新」会明确得到「检查更新失败：HTTP 404」而不是静默或误报有更新，随包文案里也没有任何声称自动更新已可用的句子，不构成又一处失真陈述。临时目录、探针脚本与日志全部当场删净。

写路径也照同一办法验了一遍，因为这里藏着一种真能把用户配好的东西清掉的失败形状：设置接口返回的是遮蔽后的凭据字段，而保存又是「整份覆盖」——如果界面把读到的原样存回去，遮蔽值就可能盖掉落盘的信封。复制装机数据起新构建的进程，跑三种真实情形：无改动保存（读什么存什么）返回成功且盘上四处凭据形态（`credentialStorageKeyId` 与三处 `keyId`，各 36 位）字段名与长度完全一致；改一个无关界面字段再保存，凭据形态不变、该字段确实写进去了；用过期的 `base` 再改同一个字段，返回 409「设置.ui.smokeProbeFlag已在其他窗口修改…；本次修改未覆盖其他窗口」，文件字节数与上一刻一致，即冲突时是整份拒绝而不是半写。这套行为靠的是 `mergeChanges` 的三方比对加 `restoreSettingsCredentials`，实测与设计相符。全程只动副本，真实 `work/native228/data/settings.json` 复核仍是 5073 字节没被写过；因为是整份复制目录、`settings.json` 自带 keyId，凭据库也没有新铸密钥，复核仍是 182 在库 / 179 孤儿。日志里唯一一条 error 形状就是那次预期的 409 由统一错误处理打印，不是故障——记下免得日后把这条当缺陷去「修」。

更新服务的发布与取回也照同一套办法跑了一遍。发布侧：`bun run publish:update build/desktop/artifacts` 走通，清单与 72.25 MB 归档进入 `public/`、版本快照进入 `releases/2.0.36/`，脚本只要求「恰好一个 `*-update.json`」和同前缀 `.tar.zst`，**不要求 NSIS 那个 `Setup.exe`**——需要它的是 `release:desktop` 那条发布链，两者门槛不同，之前我把「发布安装包」笼统算作一处，这里分开。取回侧直接导入随包的那个小工具 `fetchUpdateArtifact`，配一个只发重定向的本地服务打六项：本机清单 200、一跳重定向后 200、自环重定向按上限抛「更新源重定向无效或次数过多」、地址带账号密码抛错、外网 HTTP 抛「仅允许 HTTPS」、本机不存在的路径如实返回 404 而不是被静默吞掉。这一项原来三种拒绝理由挤在同一条 `if` 里，带凭据的地址会收到「仅允许 HTTPS」的提示，把人往错误方向查，已拆成独立句子；新串立刻被字典门接住（`extract` 计数从 3216 到 3217），全工作区 `typecheck` 退出 0。顺带核了两处一致性：设置保存用的 `isValidUpdateUrl` 与该工具的规则完全同形（HTTPS，或回环主机的 HTTP；禁账号密码、查询串与锚点），所以界面不会让用户填一个更新器必然拒绝的地址；`apps/updateServer/readme.md` 原先只说默认 `http://127.0.0.1:8091`，没提醒对外部署必须套 HTTPS，已补上「起点是 HTTPS 就不允许重定向降级为 HTTP、只有回环主机名放行 HTTP」这条实际约束。发布演练写的 `public/` 与 `releases/` 两处目录原本不存在，验完一并删除还原。为让待装包跟上这次改动又重打了一遍，第一次失败在一个很具体的环境点上：那条 shell 的 `PATH` 没把 `work/buildbin` 排在前面，hutch 调到的就是 Git 自带的 GNU tar，报 `tar: Cannot connect to C: resolve failed` 把盘符当远程主机，退出 1；把 buildbin 放前面重跑就走到最后一步，仍是只有 NSIS 那步失败（`未找到 NSIS`），而 SDK 侧的归档与清单已经产出——新指纹 `3cugnhiterim`，解包逐项搜过，新提示与之前四项改动全部在位。脚本本身在仓库外，另补了 `--target <目录>` 用于这种副本演练，之前那句写死「备份到 work/native228/…」的提示改成打印真实路径。

素材删除的可恢复性与画布删除不同类——素材是媒体原件，量大且可能被多处引用，移入回收等于把刚删的体积继续堆在工作空间里，而回收站管理界面已随两级结构撤除。要做需要作者定方向，不自行改。

同一处读码还查出一条不对称，值得记下来：删除画布时会先算引用——`canvasMenu` 用 `getCanvasAssetDirectories(本画布节点, 其他画布的节点)` 只删「独占」的素材目录，共用的保留；而素材页 `materialCollection.removeAsset` 只弹一次「此操作不可撤销」的确认就直接调 `/api/assets/remove`，服务端那条路由也只做边界校验、加锁和非递归 `rmdir`，**没有任何「是否仍被画布引用」的判断**。后果是从素材页删掉一张仍在用的图，相关画布就指向缺失文件，而且文件取不回来。补法有两个层次：最小的是删前扫一遍工作空间里的画布 JSON（每份几 KB），给出「仍被 N 个画布使用」的提示或直接拦下，判定逻辑可以直接复用同一份引用模型；另一层是素材也像画布那样移入 `zeromuTrash`，但这会把刚删掉的体积继续堆在工作空间里，且回收站管理界面已随两级结构撤除。两者都是功能取舍，本轮只把事实和代价写清，未动代码。

同一条线索往下还有配套的第二个不一致：素材的说明信息存在 `library/metadata.json`，按文件路径作键，而**只有** `assets/remove` 与 `assets/rename` 会调 `relocateMetadata` 同步这份记录。问题是画布删除清理独占素材时走的是通用工作区文件删除（要递归删目录，而 `assets/remove` 对目录用的是非递归 `rmdir`，本来就删不掉带内容的目录），Agent 的文件删除与文件面板的删除同样走这条通用路由——这些路径都不碰 metadata。结果是一次次删画布后，`library/metadata.json` 会留下越来越多指向已不存在文件的死键；列表接口是按磁盘遍历拼的、只把记录"贴"上去，所以界面上不会出现幽灵条目，只有这份整读整写的 JSON 在无声变大。补法两条，同样属取舍：在通用删除路由里判断"路径落在素材根目录下"就顺带清一次该前缀的记录（一处改动，画布删除、Agent 删除、面板删除一起受益），或在列表读取时把文件已不存在的键顺手剪掉（更简单，但让读接口产生写盘）。本轮只记事实，未动代码。

**上一条里关于 metadata 的推断被实测推翻，按错误处理来更正。** 我原本以为画布清理与通用删除会绕过 `library/metadata.json` 的同步，攒出死键。实测这条不成立，而且原因有两层：其一，`/api/workspaces/files/*` 这条通用路由对 `library/**` 本来就是 409 拒绝的（保留名单里有 `library`），实测写入和删除 `library/probe.txt`、`library/files/probe.txt` 都被拦，所以通用路由根本删不掉素材库文件；其二，画布节点引用的素材路径形状是 `assets/<nodeId>/…`（`getCanvasAssetDirectories` 里判的就是 `parts[0] === "assets"`），而 metadata 的键是相对 `library/files` 根目录算的——画布侧删的那些目录从来没有对应的 metadata 记录，也就无所谓残留。所以「无声攒死键」这个说法撤回，素材库文件的删除与改名仍只由 `assets/remove`、`assets/rename` 两条路由负责，它们都同步 metadata，是一致的。

但顺着这条线查 MCP 那条入口时，查出**一处真实的门不齐**并已修掉：内置 Agent 的文件工具 `workspaceFiles`（`utils/mcp/tools.ts`）做了边界解析、根目录保护、`assertFileNotOpen` 与加锁，却**唯独没调 `assertProductionWrite`**。也就是说 HTTP 侧 409 拒绝的 `library/`、`projectData/`、`zeromuWorkspace.json` 这类功能自管记录，模型可以通过工具调用直接删除或改名——同一件事，两个入口的门不一样高，而工具那条恰好是可能被提示注入的那条。修法是在 `protectWorkspaceRoot` 之后、`assertFileNotOpen` 之前补一次与路由侧同参的校验（`remove`/`rename` 带上目标路径并按 `includeParents` 判父目录），一处改动覆盖写、建目录、改名、删除四个动作；服务端 `typecheck` 退出 0。被拦下的行为本身已在 HTTP 侧实测过（同样的输入返回 409 与保留名提示），MCP 传输层的端到端调用这一轮没有实跑——要跑通得先启用 MCP、从设置接口取明文令牌再用 SSE 客户端连回去，代价高于这处两行的改动，如实标注为未验。

补完这道门之后，把「谁能碰磁盘」这条轴整体摊开查了一遍：按文件枚举所有调用 `resolveWorkspacePath` / `resolveWorkspaceFile` 的模块（42 个），逐个看它有没有边界解析、根目录保护、保留名校验、占用检查与加锁这五件。结论是补齐后两类**由模型决定的入口**已经一致——内置 Agent 的文件工具把校验集中在一个函数里（`agent/tools/index.ts` 第 66 行对非只读目标统一 `assertProductionWrite(cwd, targets.slice(readOnlyCount), includeParents)`，占用检查在写、改名两端各调一次，根保护对源和目标都调），MCP 那条现在同样齐了。其余 `prod=0` 的模块多数不是漏网而是分工不同：`routes/assets/*` 本身就是保留区 `library/files` 的合法管理者（所以不需要那道拦普通用户的门），`media/tasks.ts`、`studioDrafts/index.ts`、`production/*` 这些内部写入的目标由程序自己拼出来（如 `projectData/tasks/<id>.json`、`<scope.path>/<name>`）。抽样查了几处路径是变量传入的地方：`teams` 一侧的名字在路由上就用 `teamNamePattern` 正则卡住，`production/library.ts` 的文件名由操作对象派生并带 `expectedRevision` 比对。要说清边界：这轮**逐行证明**的是两个由模型决定路径的入口（内置 Agent 工具与 MCP 工具）已经同门，内部模块是抽查而非穷举——真要按穷举法收这条轴，得给每个 `prod=0` 的模块列出它的调用方与入参来源，那是另一件活。还有两处值得记下它们为什么安全：会话文件固定落在 `.agent/sessions/<程序生成名>`；聊天附件的目的地是 `assets/chat/<crypto.randomUUID()><经白名单过滤的小写扩展名>`，且用 `COPYFILE_EXCL` 拷贝不会覆盖同名文件，客户端传来的 `attachment.path` 只读、经边界解析、还卡「工作区内非空且不超过 100 MB」。

上一段留的那句「内部模块是抽查不是穷举」这一轮补成穷举，而且用的是正确的口径：`resolveWorkspacePath` / `resolveWorkspaceFile` 是工作区内路径的唯一收口，42 个调用模块就是全集，所以逐个问「它的 `path` 是谁给的、被什么约束」就能盖完。逐个结论是：`teams.saveTeamFile` 虽然接一个自由字符串 `path`，但进门先 `skillPath` 归一、再过 `editablePath` 白名单（不匹配就 403「只能编辑团队配置、成员说明、技能或知识文件」），随后查空字符、限 20 MB，落盘时 `resolveWorkspacePath` 是以**该团队自己的目录**为根，等于双重收敛；`studioDrafts` 的 `scope.path` 由 `kind` 枚举经 `scopeSchema.parse` 派生，不是调用方随便填的；`production/files.ts`、`production/library.ts` 的 `file.path` 来自带 `expectedRevision` 比对的操作对象，改不动别人的版本；`media/tasks.ts`、`personalization.ts`、`agent/runtime/sessions.ts` 拼的是固定模板名；`agent/mentionFiles.ts`、`workspace/mediaPreview.ts`、`workspace/preview.ts` 与 `files/read.ts` 是只读侧，不需要那道写保护；`routes/assets/*` 是保留区自身的管理者。预览这条还顺手核实了机制本身：token 是把 `{directory, path, mimeType, expires}` 用一次一密的 32 字节随机密钥做 HMAC，**路径绑在签名里**，改一个字节就验不过，消费时还会再走一次边界解析、比过期时间、用 `timingSafeEqual` 并拒多余段；而且 `app.ts` 第 49 行全局挂的 `localRequest` 会先要求回环地址、校验 Host，并给所有响应加 `X-Frame-Options: SAMEORIGIN`、`Cross-Origin-Resource-Policy: same-origin`、CSP 与 `no-store`——所以一个泄漏的预览链接既出不了本机也跨不了源，预览路由本身不再重复这道门是有理由的。这条轴到此是按集合枚举收口，不是抽样。

子进程这条轴也照同一口径枚举了一遍：直接起子进程的位置是服务端 11 处、`packages/ffmpeg` 1 处、构建脚本 2 处，另有四个文件通过 promisified `execFile` 调用——桌面端的 `index.ts` 改注册表、`saveFile.ts` 开原生保存框、`windowsUpdater.ts` 跑 `tar`/`bspatch`/`zig-zstd`/自家 helper，服务端 `selectDirectory.ts` 开原生选择框。逐条问的是"有没有把用户输入拼进命令行"。结论是没有可利用形状，理由四条。其一，没有一处走 shell 解释器拼接，全是数组 argv，所以分号、反引号这类 shell 元字符问题不存在；`selectDirectory` 用的是 `-Command` 加一段**完全静态**的脚本字面量（Windows 与 macOS 两支都是写死的，只有对话框输出被读回来），`systemSpeech` 更是把脚本 base64 成 `-EncodedCommand`。其二，最像风险的系统配音反而是最规范的：提示词与音色只经 stdin 的 JSON 传入，命令里不插用户代码，也不落临时脚本或中间音频。其三，FFmpeg 与 FFprobe 这两个吃用户文件名的地方中不了"参数注入"：`prepareMediaPreview` 先 `resolveWorkspacePath(directory, path)`，交给工具的是解析后的**绝对路径**，绝对路径必然以盘符开头，文件名再怎么取也变不出一个以 `-` 开头的 argv，于是 `-hide_banner`、`-i` 这类伪装成选项的命名进不到选项位；参数顺序也固定（`-i <绝对路径>`，输出是自己生成的 `pending<uuid>.jpg` 落在缓存目录），另带 `-protocol_whitelist file,pipe`、`-format_whitelist` 白名单与 `-max_alloc` 上限、15 秒超时加 `child.kill()`，读取侧还有符号链接拒绝、100 MB 与 MIME 门槛，生成完再比一次文件指纹防止中途被换。其四，可执行程序本身不是用户能指定的路径：`reg.exe`、`powershell.exe`、`taskkill.exe` 从 `SystemRoot` 拼，更新链的 `bspatch`、`zig-zstd` 都在自家安装目录内、`tar` 取 `System32`；只有那个 `--spawn-update` 助手是写到临时目录再执行的（`toonflowUpdate-<事务 id>.exe`），原因是它必须活过被替换的应用目录本身，风险靠随机事务名压住，属可接受取舍，如实记在这里，其余用 `process.execPath`，`backgroundRemoval` 那句 `--eval` 里嵌的是自带的 worker 源码不是外部输入，而 `codexCli` 这个设置项经查只是一个请求标志、不启动任何外部 CLI。两处已知且可接受的取舍写在这里：FFmpeg/FFprobe 的程序路径来自检测与自带下载两条路，检测那一支会采纳本机已有的同名可执行文件，`selectDirectory` 的 `powershell.exe` 也是按 `PATH` 解析的，所以能改本机 `PATH` 或写入这些目录的恶意程序理论上能换掉它们——这与任何"调用本机同名工具"的软件同等，且要落地这一步先得有本机执行权限；`taskkill` 只以 `/PID <数字>` 形式调用自家子进程。验证方式也说明白：这一条是按静态构造论证收口的，没有真跑一次带敌意文件名的生成——结构上不可能进入选项位，而 `resolve()` 拒绝绝对入参这一点早在恶意输入那 12 类里实测过。

又收了一条轴，这次是设置写入的原型污染，结论是干净的、没有改代码。怀疑的形状很具体：`settings/save` 里的 `mergeChanges` 用 `const result = { ...current }` 再 `result[key] = value` 逐键赋值，而设置体是 `z.record(z.string(), z.json())` 这种自由记录——只要手搓一个把 `__proto__` 当**普通成员名**的 JSON，那次方括号赋值就会走去原型 setter。测的时候踩了自己一个坑：JS 对象字面量里的 `__proto__` 是设置原型而不是加键，必须先 `Object.defineProperty(obj, "__proto__", {enumerable:true…})` 才能让它真的成为一个 JSON 成员发出去。实测两层都不落盘：顶层那份保存虽然返回成功，但副本里 `settings.json` 的字节数 4998 → 4998 一字未变，磁盘上搜不到探针值，回读的响应里也没有；把探针藏在嵌套的 `ui` 里再试一次，同样落不下去。也就是说解析层已经把这个键处理掉了，不需要在业务里再加一道过滤（加了就是重复防御，还会挡掉将来正当的扩展键）。顺带把对照做了：键名叫 `constructor` 确实会写进去，但它和随便一个未知键（我用 `plainProbe` 对照）完全同等——这个接口本来就是全部设置的合法写入口，能写它的人本就能改任何一项，不构成越权；而全仓真正读 `.constructor` 的只有 `plugins/toolChannel.ts` 里对函数原型的那几行，取的是 `Object.getPrototypeOf(async () => {}).constructor`，与设置对象无关，所以那个键落盘也不影响判定。这轮起服务仍用真实 `data` 的整份副本并把 `workspaceDirectory` 改到临时目录，事后凭据库复核仍是 184 在库 / 181 孤儿，一枚没多铸。

**这一轮查出并修掉的是整场审计里最严重的一处：一个画布文件可以在渲染进程里执行脚本。** 先说面：全仓渲染 HTML 的位置只有三处，都在 `nodeScaffold/promptInput.vue`，界面里没有一处 `v-html`，DOMPurify 其实一次没用过（它在 `overrides` 里只是给传递依赖锁版本）。风险不在这三行本身，而在它们喂给的那个第三方编辑器：`x-sender@1.4.6` 序列化标签时，`Write`/`Input` 走它自己的转义，**`Custom` 是把 `t.html` 原样拼进 HTML 字符串**再 `innerHTML` 落到活动 DOM。而 `Custom` 标签的模型是要落盘的——`imageGenerationNode`、`textNode`、`director3dNode` 三处都是 `v-model="data.promptModel"`，也就是说画布 JSON 里的一段 `html` 会在下次打开时被写进活的编辑器。应用本来有一道白名单门：`normalizeModel` 只认自己写的 `data-reference-id`，认得出来的用 `referenceHtml` 现搭（`createTextNode` 加 `dataset`，转义到位），id 在参考列表里找不到的直接丢掉；**漏的是 `if (!id) return [tag]` 这一支**——标签里根本没有我们那个 id 时原样带回，于是 `<img src=x onerror=…>` 这类形状畅通无阻。可达性不缺路径：画布 JSON 既可能被内置 Agent 的文件工具写入，也可能来自导入或别人给的画布。**但影响面要按实测的隔离边界说，不能喊成全面接管**：节点界面是装在 `<iframe :srcdoc sandbox="allow-scripts">` 里的（`isolatedNodeView.vue` 第 3 行，没有 `allow-same-origin`），所以被注入的脚本跑在不透明源的帧内——它读不到宿主 DOM 与 Cookie，也**打不动本机 HTTP 接口**（这种请求的 `Origin` 是 null，全局 `localRequest` 的同源检查会 403，这一条在恶意输入那 12 类里实测过）；它能用的是宿主交给这个帧的那条 MessageChannel 桥，也就是节点本身被允许的动作：读写自己那份画布状态、在 `assets/<nodeId>` 范围内动文件。即便如此这处仍必须修：它等于让一份数据文件决定某个节点界面里跑什么代码，桥的那一头是真实能力，而且日后桥面加宽时这里就是现成的入口。修法是一行：那一支改成丢弃标签，因为正常路径里 Custom 标签永远带着本组件亲手写下的 id，被丢的只会是外来形状；同时在旁边留了 `ACT:` 注释写明为什么不能放过。全工作区 `typecheck` 退出 0，改动要随下一次重打包进产物。验证方式也说清：结论是从锁定的库源码（`case"Custom": c+='class="chat-tag-custom"', c+='>'+t.html`）、应用这一道门的控制流，加上 iframe 的 sandbox 属性读出来的，没有真做一次带 `onerror` 的画布在浏览器里触发——那一步要补的话，正好顺手把"注入代码只能待在沙箱帧内"这个结论一起验了。

那个复验做了一半，结果值得记下，因为它把话说得更准也更有分量。我没有去跑真实应用（复制来的设置里带着作者真实作品目录的项目列表，一旦界面自动选中就可能往那个目录写东西，越界风险不值得冒），改用一个自造的夹具页复刻同样的容器：`<iframe sandbox="allow-scripts" srcdoc='…'>`，里面放一个由"外来 HTML"注入的 `<img src="/missing">`，服务端记录所有到达的请求。实测**图片请求确实发出**——也就是一段不受信 HTML 在这个只有 `allow-scripts` 的沙箱帧里照样被解析成真实节点，并能以资源请求的形式把数据发到它想去的任意地址（请求不带 `Origin` 头，服务端视角就是个匿名外发）。而内联事件那一次没有触发：`/ran-script` 没到达，连夹具页自己 `<script>` 里的 `fetch` 也没到达——同一个页面里纯资源加载成功、两处脚本都静默，说明是这台自动化浏览器或它的策略禁了脚本执行，不能拿它当"应用里脚本一定跑不起来"的证据，也不能反过来证明一定跑得起来。所以结论收窄成两层，而且第一层就足够支撑这次修复：注入的 HTML **确定**能在节点帧里落地并外发（数据泄漏面，已被这一行改动关掉）；脚本执行在本机环境下未能复现，也不再作为修它的理由。剩下的隔离事实不变：帧是不透明源，读不到宿主 DOM 与 Cookie，`Origin: null` 的请求会被全局 `localRequest` 拒为 403。

顺手把仓库自己的命名规矩也按文件清单核了一遍（这条规矩此前只有散文，没人数过实际形状）：`apps/*/src`、`apps/updateServer/src` 与 `packages/**` 里非小驼峰的自有条目只有 10 个，而且全是工具或平台要求的样子——8 个 `vite.config.ts`（Vite 只认这个文件名）、Apple 图标中间产物目录 `logo.iconset/`（`.iconset` 是 `iconutil` 规定的后缀）、以及根组件 `App.vue`（上游既有，且此刻正在作者的改动清单里）。这三类都不能"为合规而改"：动 `vite.config.ts` 会让构建不再自动识别配置，动 `App.vue` 会撞上作者未提交的文件。以后审计再扫到这几个名字，直接放过。

两处安全修复（Agent 文件工具的保留名门、提示词输入的注入闸门）落地后重打了一次包，所以前面写的 `3f2tdeerd90d6` 已被覆盖，当前待装是 `Resources/27fwtohv0wtud.tar.zst`（69 MB，NSIS 那步照旧失败，只剩它）。这次核对换了更强的做法：不再"在包里搜字符串"，而是把包内 `Resources/app/views/mainview/*` 整个解出来，与本机 `build/web` **逐文件比名字、逐文件比 SHA-256**——1055 个文件对 1055 个，同名且逐字节一致 1055，只在本地 0、只在包内 0、内容不同 0，等于证明"构建出来的前端"就是"要装进机器的前端"，顺带也能抓住漏拷、拷旧和构建被并发写坏这三种形状。服务端与桌面主进程那一半按字符串复核（同一个 `app/bun/index.js` 里搜得到名称过长提示、更新地址带凭据提示、插件内网拦截提示与保留名提示各一处），核对脚本用完即删。这条"装之前先重打并做字节级核对"的规矩现在有了可复制的命令，不必再靠我临场写。

换装的 `--apply` 也在这份新产物上又跑了一遍完整夹具：复制装机目录、往 `app/bin/app.log` 追加一行标记、对夹具执行换装。结果是装完的 `Resources/version.json` 指纹变为 `27fwtohv0wtud`，`app/bin` 仍是那 7 个运行库文件一个不少，`desktopRuntime.json` 保持 26 B、`app.log` 里那行标记还在，说明保留项既没丢也没被截断。更要紧的是这次直接在被换好的安装布局里搜：`Resources/app/bun/index.js` 同时含名称过长提示、更新地址带凭据提示、内网拦截提示与保留名提示，回收文案命中三个前端分块——修复到没到装机后的目录，从此不用靠推断：包与 `build/web` 逐字节等（上一段）加上换装后就地搜到，两头都闭上了。真实的 `work/native228` 全程未动（复核指纹仍是 `39o6iqavnu31r`、日志里没有夹具标记），夹具删净，`work/` 回到原来的四项。

顺带一句关于删除的实操教训（与产品无关，是我自己的工具）：这个夹具目录第一次 `rm -rf` 报 `Device or resource busy`、`rmSync(..., {force:true})` 又静默留下文件，最后是"先逐文件删、再删空目录"两轮才干净；Windows 上刚写入的大目录常被索引器短暂持有句柄，删不干净时先复查数量而不是相信第一次的退出码。

本地草稿这条也顺手看完，结论是不需要改。写本地备份的 `backupCanvas` 外面包着 `try/catch`，配额写满时既不静默失败也不抛到界面之外，而是把状态改成「本地备份失败，请保持页面开启并保存」——把"最后一道安全网没兜住"这件事说给用户听，同时提示保持页面开启，方向是对的；节点侧的文本草稿另有 1 MB 上限并抛明确错误（「文本草稿超过 1 MB」）。草稿键把工作空间目录与文件名一起编码进去（Windows 盘符路径统一小写），换工作空间不会读到别的地方的草稿，`clearCanvasDraft` 还带 `expected` 比对，避免把别人刚写入的备份误删。这三点合起来是有意设计，以后审计别把它们当"缺配额处理"或"键太长"去改。

推送前的一次性总扫描也做了，之前每次只扫单个提交的新增行，这次覆盖整个待推区间：`git diff -U0 origin/main..HEAD` 的新增行共 763 行，对用户名、机器名、Windows 绝对路径的两种斜杠写法、邮箱形态、私钥文件的标记字、GitHub 令牌的两种前缀、凭据库键名与长令牌形态逐条比对，命中 **0**；区间里唯一的身份串是提交作者那行 GitHub noreply 邮箱，那是本仓库既有的公开署名（我每次提交都用 `-c` 沿用它，不改 git config）。提交标题与正文里也没有本机路径。也就是说"推"这个动作不需要再审一遍内容——区间级已经过了。这一段刻意不举出路径原样，就是为了让以后每次复扫的命中数还是 0，不被记录自身污染。

装机前的"现有作品能不能打开"也按只读方式查了一遍——这是换装最该先回答的问题，之前一直没查过作者真实工作空间的兼容性。做法是只读扫描，不写不删、不打印任何画布内容：工作空间记录 `zeromuWorkspace.json` 的字段与新构建的严格模式逐一对得上（`zeromuWorkspace`、`schemaVersion` 为 1、`workspaceId` 是合法 UUID、`name` 非空、`createdAt` 数值、`lastProject` 字符串，多出的键会被 `strictObject` 拒掉而它没有多余键），所以升级后不会出现"工作空间记录无法读取"那类 422；根目录下的画布文件用新构建的同一套校验规则过了一遍，能正常解析、节点与连线字段齐全，无问题件。查出一个结构性事实值得记住：一级化之后画布列表只读工作空间根目录这一层（`files.list(canvasFolder(...))`），**留在旧项目子目录里的画布不会被列出来**——作者的工作空间里确实有一份这样的文件（`我的项目1/无限画布1.json`，79 字节，是空的），所以当前没有被"藏起来"的真实作品；将来若发现某份画布不见了，先去看它是不是还在旧项目文件夹里，移回根目录即可，这一步可逆。检查脚本留在仓库外，下次装前可复跑。

自动保存在失败下的行为也读透了一遍，结论是设计到位、不需要改。写盘异常时：脏标记保持为真、状态改成「保存失败，修改仍保留在当前页面」、错误照实弹一次、本地备份**不删**（`clearCanvasDraft` 只在成功分支调用），所以配额满或磁盘错不会把改动静默吞掉；成功分支才更新 `savedSnapshotKey`，不会出现"写失败却显示已保存"。三个更细的点也都对：串行写队列里在真正落盘前再比一次快照，慢写期间用户又改了或撤回原样都不会被旧请求覆盖；只有 `revision === saveRevision`（期间没有新编辑）才清脏标记，否则保持脏；`saveError` 不是死状态——切换画布时若上次失败会重新入队补写，冲刷时把错误抛出给调用方。这几条合起来正是"断电/写满也不丢最后一次编辑"该有的形状，以后别把它当"重复保存逻辑"简化掉。

"文件正在零幕中打开"这道占用检查会不会漏、把文件永久锁死，也顺着查完了，答案是不会，因为它根本不持有登记表。服务端没有独立的 open-file 集合，检查时是去读**活着的控制连接所报的状态**（`state.canvasId` 与文档选择路径），而连接的寿命就是那条 SSE：`connectControl` 在 response 与 socket 上都挂了 `close`，回调里清心跳、解绑监听、**并且只在 `connections.get(id) === connection` 时才删**（不会被后来的连接误删），最后把当时挂着的命令以「零幕页面已断开，操作已取消」结算掉，调用方不会永远悬着；命令本身还有 120 秒超时与 `signal` 取消，`finish` 用 callId 比对保证幂等。上报的那一侧同样是派生值而非缓存：`canvasId: canvasPanelRef.value?.canvasId || null`，画布面板一卸载就是 null，状态再带 revision 单调更新、旧的上报会被丢弃。所以三条导致"永久锁死"的路径都不成立——页面崩了连接即断、切走画布即派生为 null、迟到的状态被 revision 挡住。这条也记为有意设计，别改成服务端自己记集合（那才会产生需要清理的影子状态）。

更新清单的字段也逐个对过用途，避免误判还有多少完整性缺口：`artifacts/stable-win-x64-update.json` 是 `{schemaVersion, identifier, channel, version, hash, platform, arch, artifact.file}`，**没有**制品的 size 或 sha256，所以不存在「清单给了校验值而更新器没比对」这种被忽略的字段（与 `archiveSha256` 的情况不同）；现有链路靠的是内层 `version.json` 的 hash 与清单一致、加上本轮补的本地缓存摘要复验，下载内容本身没有可信值可比。要补这一层只能与发布者签名一起改清单 schema（新增字段需可选，否则旧版客户端面对未更新的发布源会全部报错），已并入签名那项等作者定方向。

签名这项也把可选项的实测依据备齐了，方便一次拍板。第一件事实：Electrobun 2.0.1 本身不提供更新签名——把包内 `.cjs/.js/.md/.json` 全搜过 `sign|signature|pubkey|ed25519`（排除 design/assign/signal）零命中，所以这一层只能建在我们自己的代码里，没有开关可开。第二件：仓内唯一的签名动作是 `packageWindows.ts` 用 `Get-AuthenticodeSignature` 校验微软 WebView2 引导程序的签名（已是对的实践），并不给我们的产物签名；`MACOS_CERTIFICATE_BASE64` 那套签名公证流程只存在于 `docs/archive/previousDevelopment.md`，是上游遗留、这台机器不可复现。第三件：现在的链路已经做到「完整性」——HTTPS、逐跳不降级、下载缓存归档摘要复验（本轮补的），缺的只有「是谁产的」。两条路的代价：自管 Ed25519 实测零新依赖（`node:crypto` 直接出 64 字节签名，改一字节摘要立刻验不过，公钥只有 32 字节，写成源码常量即可），改动面是发布脚本产签名、清单加**可选**字段（旧客户端不认识也不会炸）、`windowsUpdater` 在现有 `verifyPreparedArchive` 那个位置验签，不需要 NSIS、不花钱；代价是密钥保管与轮换自己扛，公钥内置意味着换密钥得先发一次更新。代码签名证书那条买到的是 SmartScreen 与 Defender 的「未知发布者」警告消失，需要按年付费加主体资料，且必须先装回 NSIS 才有可签的 `Setup.exe`——而且它对更新包真伪没帮助，tar 不是 exe，Authenticode 管不到。建议顺序：先做 Ed25519，等真要面向不熟悉终端的用户发安装包时再考虑证书。

顺手核了一件更值得记的事：把换装包里的**工具插件产物**解出来逐项搜过，本轮出网隔离的两处修补确实都在——`tools/webFetch.tool.js` 内同时存在内嵌 IPv4 的三段判定（映射前缀、`100/65435` 知名前缀、`8194` 即 6to4）与 `localhost` 别名规则（`/^(?:ip[46]-)?localhost(?:\.localdomain)?$/` 加结尾点剥离），说明插件是随打包重新构建的，没有夹带旧版。但同一份包里带出的工具说明仍写着「此工具不提供内网隔离，需要隔离时应由部署环境限制网络访问」——这句在加守卫之前就已经是假的，而 readme 会随插件一起分发给用户并进 Agent 的工具说明，属我自己上一轮的改动只改了代码注释、漏了这份会被打包的文案。已改成如实描述：拦哪些字面量形式、每一跳重定向都复验，以及兼容 Fake-IP 而不做 DNS 解析所留下的那条上限（域名解析到内网这层拦不住，需部署环境限制）。同类陈述在其余随包文档里搜过一遍，没有第二处。

品牌痕迹的核查也从源码升级到产物：把换装包全量解出后按品牌字面量搜（排除随包依赖），只剩五处 `Toonflow`——`ToonflowMediaChannel`（渠道持久化契约键，服务端与两份前端 chunk 各一处）、`X-Toonflow-Mtime`（本轮新增的同族响应头），以及内置技能卸载保护里的 `author==="Toonflow"` 兼容判定；随包两份技能的 `author` 实际已是 `ZEROMU`，那句只是给历史安装留的兼容分支，不会显示给用户。也就是说产物层面没有面向用户的旧品牌残留，此前按源码计数得出的结论在装出来的文件上同样成立。临时解包目录用完即删，不留占用。

保留名与回收目录的边界也在产物上回归核过一遍：`mkdir projectData/drafts`、`PUT write library/metadata.json`、`write promptLibrary/library.json`、`DELETE zeromuWorkspace.json` 四种对受保护路径的操作都返回 409 且给出可执行的解释；同一台实例上 `mkdir zeromuTrash`、把画布改名进 `zeromuTrash/` 返回 200，改名进 `projectData/drafts/` 因该目录根本无法创建而失败——也就是说本轮把 `zeromuTrash` 移出保留名之后，其余保留保护一条都没松动，只有画布回收这一条按设计放行。

工作站草稿的并发承诺也在产物上核过（更新说明里写着「多个窗口同时编辑时提示冲突，避免静默覆盖」，此前只到代码核对）：真实 `GET /api/studioDrafts/get` 读到空草稿并取回修订号，首次保存返回新修订；用**旧修订号加不同内容**再存得到 409「草稿已在其他窗口更新，本页输入未覆盖原记录。请先保留本页输入，再重新打开工作站」；用旧修订号重放**完全相同**的内容得到 200 且修订号不变（重复保存不误报冲突）；带新修订号存新内容正常通过。界面侧由 `useStudio` 把该错误显示为「草稿保存失败…请保持页面开启」，不会静默覆盖。

孤儿凭据的成因也顺带清楚了：每建立一个全新数据目录，应用就会在系统凭据库里新铸一枚密钥，而 `Bun.secrets` 在 1.4.3 没有 `remove`，旧库删掉后那枚密钥就无人回收——本轮为核这些行为起的实例又各留下一枚，当前计数 179 条、被引用 6 条、孤儿 176 条。这不是本轮引入的缺陷（属既有取舍的副作用），但要清干净只能靠外部逐条 `cmdkey /delete`；差集名单已更新留在本机。

## 2026-10-28 撤除 AI 分镜团队与分镜草案通道

作者决定连 AI 侧一起撤。删除 `packages/teams/storyboardTeam` 整个团队包（`team.json`、三名成员文档、内置技能与 readme），删除 Agent 工具 `proposeStoryboardDraft`（`agent/tools/index.ts`，它此前直接调 `proposeStoryboard` 记录操作），并从记录操作联合里删掉 `proposeStoryboard` 与 `acceptStoryboard` 两条及其实现分支。`createProject` 随工具删除成为无用导入，一并去掉。

与模板字段同样的兼容处理：记录里的 `storyboardDrafts` 字段保留为只读遗留，旧项目已有的草案仍可被 `referenceState` 的引用校验读出，但不再能新建或采纳——直接删字段会让带草案历史的项目解析失败。`packages/teams` 现为空目录，根 `package.json` 的 `packages/teams/*` glob 与团队脚手架保留，自建团队仍可用；`teamScaffold/readme.md` 里把「可参考 storyboardTeam」改成不指向已删目录的说法、示例团队名改为 `demoTeam`，`development.md` 删掉指向已删 readme 的分镜团队链接。

验证：server 与 web typecheck 均退出 0；i18n 重新抽取后源词典 3307 → 3303。桌面应用随后重打并换装（构建产物 hash `3vjo68psdziey`，替换前 `2wmcmz221f4cu`）：已安装目录里搜不到 `proposeStoryboardDraft` 与「提交分镜草案」，保留功能字面量仍在；冷启动后本机服务端口监听，`/api/workspace/trash` 返回 200、`/api/production/get` 返回参数校验 400（说明路由在、只是未带参），日志无错误。

## 2026-10-28 按作者决定移除分镜、素材版本、项目包与制作模板

制作链路只保留剪辑。前端删 13 个面板/组件（`storyboardPanel`、`productionAssets`、`candidatePanel`、`versionPreview`、`imageCandidateEditor`、`versionFileRecovery`、`referenceUpdatePanel`、`projectPackagePanel`、四个 `productionTemplate*`）与 `stores/productionTemplates.ts`；后端删 `routes/productionTemplates/**`、`routes/production/packages/**`、`impact.ts`、`images/prepare.ts` 与 `utils/productionTemplates/**`、`utils/production/{template,package,archive}.ts`，路由表 173 → 160，`bun run routes` 后文件数与注册数一致。同步清掉的入口：画布顶部按钮只剩「剪辑」、制作抽屉标签只剩成片/批次/快照、节点右键「查看关联分镜」、画布节点上的镜头徽标、任务中心与工作站跳转里的镜头/素材版本定位，以及素材带入后的「跳到素材版本」。`stores/production.ts` 的 panel 联合类型收窄为 `edit | batches | snapshots`，并删掉只服务已移除面板的 `focusShot/focusAsset/openShot/openAsset` 与每 5 秒一轮的 `shotTasks` 轮询（该轮询此前只在分镜面板消费）。

两处刻意保留。`zeromuProject.json` 的 `templateApplications` 在 schema 里降级为 `z.looseObject` 的遗留读取字段，重复与引用校验照旧，但不再写入——直接删字段会让带模板历史的旧项目解析失败、打不开。`proposeStoryboard` / `acceptStoryboard` 记录操作和 AI 分镜团队未动，代价是 AI 仍能产出分镜草案而界面已无采纳入口，这条留给作者决定是否连 AI 侧一起撤。

已确认的后果：`addSequence`、`adoptCandidate`、`createAssetVersion` 的唯一入口随面板消失，新项目无法再建立镜头与采用关系，剪辑只能导出移除前已建立的制作记录；备份与换机迁移失去项目包，只能整体拷贝项目文件夹。这些按作者「剪辑断了也能修」的决定执行，不按缺陷处理。

验证：`bun run --filter '@toonflow/server' --filter '@toonflow/web' typecheck` 均退出 0；`@toonflow/web` 生产构建退出 0（模板与 SCSS 只有构建能查）；`bun run --cwd packages/i18n extract` 重新抽取后源词典由 3944 条降到 3307 条。文档同步改了 `guides/creation.md`（删模板与项目包段落，改为提示词库与成片交付）、`design.md`、`architecture.md` 与 `plan.md` 的新增小节。真实界面上的按钮消失与剪辑在既有记录上仍可导出，需换装后的桌面应用由作者点一次确认。

## 2026-10-28 本机桌面应用换装为本轮修复后的构建

把源码里已验证的改动装进本机桌面应用（`work/native228`，桌面快捷方式实际指向处）。替换前逐项备份：程序本体 `appBackup20261028013251`、含模型 key 与设置的 `dataBackup20261028013251`；`data` 目录本次未覆盖。

构建走 `bun run build:desktop`（stable 通道）。两处环境坑记下来：一次是 electrobun 打包调 `tar` 时被 `PATH` 里靠前的 Git GNU tar 抢走，Windows 路径 `C:\...` 被它当成远程主机名报 `Cannot connect to C:`，改用系统 bsdtar 的垫片后通过；二是 `build` 模式只出应用本体与更新归档，不含 NSIS 安装器，要安装器得跑 `package`。

装后核验（不是只看构建退出码）：新包 `version.json` 指纹由 `2tmmzxy324ups` 变为 `30dk3bbw2ejnn`；在已安装目录里能搜到本轮的功能字面量 `zeromuTrash`、界面串「清空回收目录」与导出修复后的新文案「制作模板文件已导出」（minify 只保留字符串字面量，函数名验不了，这是本次验证口径的上限）；新旧文件清单逐条比对，除前端资源哈希改名外，旧包仅多 `Resources/desktopRuntime.json` 与 `bin/app.log` 两个运行时自生成文件，因此按覆盖替换保留它们，并先删旧的 mainview 目录避免残渣。冷启动一次：launcher 与 bun 进程正常起、MCP 端口与本机服务端口监听、`/` 返回 200、`/api/workspace/trash` 对真实工作空间返回 200 且条目为空（旧版是硬删除，磁盘上本来就没有回收条目），日志无错误后关闭进程，无残留监听。

仍属未验：侧键拦截的实际手感、导出四处「另存为」真机落盘、macOS 滚轮与 Linux 中键（本机无对应系统）、beta/dev/canary 通道 WebView2 的安装判定。回滚是一条拷贝命令：把 `appBackup20261028013251` 覆盖回 `app`。

## 2026-10-27 桌面端下载静默失效、节点全局写接口口径与三处吞错清理

对照参考仓复核时查出四类既有缺陷，全部为单文件小改，不新增能力。

桌面端导出点了没反应：`main.ts` 起的 `registerDesktopDownloads` 在 `document` 捕获阶段接管带 `download` 的锚点点击，而游离元素的 `click()` 事件路径不经过 `document`，所以四处自建 `<a>` 后直接 `click()` 的导出在桌面端一次都不会触发，只有浏览器版正常。两个纯内容导出（提示词 `pages/prompts/index.vue`、制作模板 `components/productionTemplateLibrary.vue`）改回复用 `lib/saveFile`，并把「已准备下载」的措辞改成按保存结果反馈；另外两个按服务端地址下载的入口（`workspace/components/filmPanel.vue`、`projectPackagePanel.vue`）保留原有 URL 流程，只按 `saveFile` 自身的做法先 `document.body.append(link)` 再 `click()` 再 `remove()`。顺带把 `filmPanel` 里 blob 预览地址的释放从 1 秒放宽到 60 秒：桌面端的顺序是「先弹保存框、用户选完路径再取内容」，1 秒会在用户还没选完时就 revoke。

节点开关与卸载少了本机守卫：`routes/nodes/setEnabled.ts` 与 `uninstall.ts` 写的是全局数据目录下的节点文件，而同类的 `nodes/install`、`tools/setEnabled`、`tools/uninstall` 都要求 `isLocalWorkspaceRequest`。行为差异实测过边界——全局 `localRequest` 已挡住跨源与非环回请求，唯一漏网的是同机进程伪造 `sec-fetch-site: same-origin` 且不带 `Origin`：补守卫前该请求能进到处理器改动节点安装，补后返回 403。这不改变 MCP 转发的能力边界，`utils/mcp/operations.ts` 本来就连带 `x-toonflow-workspace` 与 Origin/Referer，实测补前补后一致；界面侧没有这两个接口的调用方，属于只由 MCP 与本机进程可达的路径，因此按「与同族接口统一口径」记录，不夸成公网风险。

吞掉错误仍报成功的地方清了三类：素材库导入里 `JSON.parse` 的 `catch {}` 会把损坏的素材包 JSON 当成普通文件上传并计入「已导入 N 个素材」，改为记录失败并跳过该文件；`utils/media/tasks.ts` 的 `hasActiveProjectTasks`、`utils/production/edit.ts` 的 `hasRunningExport`、`utils/production/package.ts` 的 `hasRunningPackage` 全仓只有定义行、没有任何调用方（含 packages 与前端），按「删比加好」移除，真要拦「导出进行中不许删项目」应在删除入口显式判定，那是另一件事；`restoreTrash.ts` 的 `z`、`utils/media/generation.ts` 的 `hasProjectLayout` 是无用导入，一并删。

验证：`bun run --filter '@toonflow/server' --filter '@toonflow/web' typecheck` 均退出 0，`@toonflow/web` 生产构建退出 0。守卫用独立 `TOONFLOW_DATA_DIR` 实例实测三组——带 Origin 与 `x-toonflow-workspace: 1` 的本机口径返回 404「节点不存在」（说明守卫放行）、无来源头的请求 403（来自全局 `localRequest`）、伪造 `sec-fetch-site` 且无 `Origin` 的请求命中新加的 403「请在桌面端或服务器本机管理节点」。临时数据目录与测试进程已清理，3000 端口已释放。四处导出在桌面端的实际保存行为（另存为对话框与落盘）需要真机桌面会话确认，浏览器版行为未变。

## 2026-10-27 摘取上游四项修复与回收目录清空出口

上游那四个单文件候选修复全部落地。四个补丁在零幕上 `git apply --check` 一律不通过——零幕的分叉基线早于这些提交，且这四处所在文件都已被零幕改写，所以逐条按零幕现有结构手工改写，不整文件覆盖：

- 鼠标侧键误退出工作区：零幕的 `pages/workspace/index.vue` 里没有 `onMounted`，新增 `onMounted` 注册 `mousedown`/`mouseup`/`auxclick` 的捕获阶段监听，卸载复用页内已有的 `onScopeDispose`，不再加第二个清理钩子。
- macOS 实体 Ctrl + 滚轮缩放步长暴增：零幕的 `zoomCanvas` 没有上游那条「实体 Ctrl 未绑定缩放」分支，只把原三元式展平成 `if / else if / else`，并在 `else` 里按 `event.ctrlKey && isMacOs()` 除掉 `wheelDelta` 的 10 倍；`isMacOs` 直接用 `@vue-flow/core@1.48.2` 的导出（已确认隔离安装目录下 `dist/index.d.ts` 确有该符号），不另写平台判断。
- Linux 画布中键误触发主选择区粘贴：零幕模板的捕获绑定与上游不同（没有 `updateCanvasSelection` 挂在 pointerdown/click 上），新增 `@auxclick.capture="preventMiddleClick"`。
- WebView2 版本比较：零幕的 `installer/checkWebView2.cs` 只有 54 行，与上游那个 300 多行带 stage 日志的版本不是同一形态，无法照搬补丁。改为引入同一 `WebView2Loader.dll` 的 `CompareBrowserVersions`，替换掉 `Version.TryParse` + `Version` 比较路径；比较调用失败仍按「不可用」返回 1，交给安装器补装运行时，保持原有的 fail-closed 语义。用 `packageWindows.ts` 里同一条 csc 命令（.NET Framework 4.x）编译通过，并把产物与 `build/desktop/nsis/webview2/WebView2Loader.dll` 放同目录实跑，本机输出 `WebView2 Runtime available: 155.0.4283.62`、退出码 0。临时产物与探针 exe 已删除。真实 beta/dev/canary 通道运行时不在本机，这条只验证了「不回归 + 能编译能跑」，通道后缀场景未实测。

回收目录补了一个用户可控的出口。此前 `zeromuTrash` 只进不出，单个「彻底删除」要逐条点，目录会无限增长：新增 `clearWorkspaceTrash` 与 `/api/workspace/clearTrash`（仍是一个接口一个文件，`bun run routes` 后路由表 173 个 import 与 173 个磁盘路由文件一致），接口要求 `confirm` 显式为 `true`，批量删除不可撤销，不接受无确认位的调用；实现里逐条重新走 `trashEntryAt` 的软链与越界校验并取目录级冲突锁，不因为是「整个回收目录」就跳过检查。面板头部加「清空回收目录」按钮，确认文案写明搜索筛选只影响列表显示、清空会连同未显示条目一起删除。

**不做自动过期清理**：这是对创作内容的定时销毁，未经用户逐次同意就删掉旧条目比无限增长风险更高；改为把「不会自动清理」写进面板说明与确认文案，由用户手动清空。保留期上限如果以后要做，应做成设置项而不是常量。

顺手修掉两处同源缺陷：回收面板里「彻底删除」按钮此前没有上危险色——`.deleteAction` 只定义在 `.projectRow .projectActions` 作用域内，回收行与新增的头部按钮都命中不到，在 `.trashPanel` 里补了一条；素材页 `projectCollection.vue` 的删除确认文案还在说「可按目录名从磁盘取回」，与同页已有的还原面板口径不一致，改为指向项目页的回收目录。

验证：`bun run --filter '@toonflow/server' --filter '@toonflow/web' typecheck` 均退出 0。清空链路用独立 `TOONFLOW_DATA_DIR` + `NODE_ENV=dev` 实例端到端跑通——建两个项目并各写哨兵文件、删除后回收目录出现两条且哨兵在条目内、不带 `confirm` 返回 400、`confirm: true` 返回 `removed: 2` 且条目归零、两条哨兵文件在磁盘上消失、还原不存在条目返回 409。同日再用浏览器连同一隔离实例的静态构建产物走了一遍界面：面板标题显示条目数 2、行名已剥掉时间戳（`我的项目2` 而非 `我的项目2-2026…`）、「清空回收目录」与行内「彻底删除」都取到 `--el-color-danger` 的红色、确认框文案完整、确认后吐司「已彻底删除 2 个回收条目」且面板随之消失。临时数据目录与测试进程已清理，3000 端口已释放。四项输入修复的实际手感（侧键、触控板缩放、Linux 中键）与安装器在真实 beta 运行时的表现，需用户在对应环境试用。

## 2026-10-26 项目删除可恢复与回收目录界面

删除项目不再递归销毁原件：`deleteWorkspaceProject` 改为把项目文件夹整体移入 `<工作空间>/zeromuTrash/<项目名>-<yyyyMMddHHmmss>`，沿用既有的 409 防错目标、projectId 复核与受保护目录校验；改名失败即报错，不降级为删除。回收目录本身不含 `zeromuProject.json`，因此不会被工作空间一层枚举当成项目。

新增回收目录界面：`/api/workspace/trash`（列表）、`restoreTrash`（还原）、`removeTrash`（彻底删除）三个接口，按「一个接口一个文件」放在 `apps/server/src/routes/workspace/`，并用 `bun run routes` 重新生成路由表（172 个 import 与 172 个磁盘路由文件一致）。工作空间页在回收条目存在时显示一个可折叠面板，带还原与彻底删除，条目名跟随项目搜索框过滤；越界条目名返回 400，条目不存在返回 409。

过程中修掉两个真实缺陷：回收条目的时间戳最初生成成 `2026-10-26172027`（含连字符）而剥离正则要求 14 位纯数字，导致还原名一直带着时间戳，改为生成纯数字并在还原与展示两处反复剥离到基础名；样式里误用的 `--homeSoft` 不是本页既有变量，换成 `--homeSurface`，否则会静默没有 hover 背景。

验证：`bun run --filter '@toonflow/server' --filter '@toonflow/web' typecheck` 均退出 0。用独立 `TOONFLOW_DATA_DIR` + `NODE_ENV=dev` 实例端到端跑完整生命周期——新建并在项目内写入哨兵文件、删除后回收目录出现条目且哨兵文件在条目内、还原后项目列表恢复且目录内容（`keep.txt`、`projectData`、`zeromuProject.json`、`无限画布1.json`）完整、再次删除并彻底删除后条目归零且磁盘目录消失；连做三轮「删除→还原」目录名稳定回到原名；`../../escape` 作为条目名返回 400，不存在条目返回 409。临时数据目录与测试进程已清理，3000 端口已释放。界面观感与真实项目的删除还原由用户最终试用。

对当日两项能力做了独立复核（不依赖当日记录，直接跑代码）：图片网格拆分的纯函数 `imageTiles` 在 1000×1000 3×3、1024×576 2×2、**997×503 3×3（不能整除）**、800×600 1×8、1000×1000 8×8、1500×1000 4×6 六组参数下均满足格内面积合计等于原图像素、行列齐全唯一、不越界、同行首尾无缝相接；`inset=12` 时每格宽高各减 24、原点向内偏移 12；整数行列、8192 边长、3355 万总像素、至少 2 张、行列 1–8、裁边 0–256 与裁边过小共 7 类非法输入全部按预期拒绝。镜头参数为景别 5、视角 4、等效焦距 5、景深 3、运镜 6 五个维度加 6 条中文拍摄预设，且 `imageGenerationNode` 在生成调用处以 `appendCameraPrompt` 拼接，节点保存的 `prompt` 保持原文，重试不累积镜头描述，与该轮记录的说法一致。

## 2026-10-26 移除自动化回归入口与本轮对外整改

按仓库禁令执行：删除 `apps/web/src/lib/nodeFrameFiles.test.ts`、`packages/nodeScaffold/src/workspaceFiles.test.ts` 与根 `package.json` 的 `test:node-isolation`。删除前确认这两个文件除自身外没有任何引用，被测模块 `nodeFrameFiles.ts` 与 `workspaceFiles.ts` 仍被隔离节点视图、媒体历史、参考卡与视频播放器正常使用，功能不受影响。

需要如实记录的代价：隔离文件桥与上传范围的 6 项 24 断言从此不能重跑，相关修复的证据退化为类型检查、构建与浏览器手工核查；历史结果仍保留在本页与验收清单作为当时证据。同一轮里还确认了两项现状：插件安装只保留 `zeromu://` 协议链路（设置内的市场与本地文件入口已删除），`toonflow:*` 安装事件名与 `pluginMarketApiKey` 暂不清除，理由见计划文档的裁决记录。

验证：全仓 `bun run typecheck` 28 个包退出码 0，无 `error TS`；`package.json` 移除脚本后仍可解析；`grep` 确认仓库内不再有 `test:node-isolation` 与两个 `.test.ts` 的引用残留（文档中的历史记述除外）。未执行桌面构建与安装。

## 2026-10-26 公开仓库对外状态与版本链核查

本轮不改功能，只核对「源码 / 构建 / 安装 / 运行」四类状态是否可分辨，并修掉公开仓库里面向外说错的东西。

| 状态 | 实测值 | 证据 |
| --- | --- | --- |
| 源码 | Git `2cbc218`，默认版本 `2.0.36` | `appVersion.ts` |
| 构建 | `2.0.36` / `2tmmzxy324ups`，stable-win-x64 | `build/desktop/artifacts/stable-win-x64-update.json`，同目录 `stable-win-x64-zeromu.tar.zst` 72,933,234 字节与 `win-x64-zeromu-Setup.zip` 73,352,768 字节 |
| 安装 | `2.0.36` / `2tmmzxy324ups` | `work/native228/app/Resources/version.json`；同日 `appBackup-20261026172333` 与 `appBackup-20261026182000` 仍为 `2.0.28`，是替换前的原件备份 |
| 运行 | 未运行 | 无 `zeromu.exe` 与 `launcher.exe` 进程，MCP 端口 10588 无监听 |

结论修正：源码、构建、安装三者版本一致，G18 的四态口径在数值上已对齐；此前的差异只存在于**文档**——本页与验收清单一直停在 2.0.28 轮次，`2.0.36` 与 `2tmmzxy324ups` 在 docs 里此前没有任何记录。本条目即为补齐该缺口的当前真值，历史条目按原样保留，不改写既有轮次的结论。

同日对外整改：公开仓库的 `docs/` 曾带有机本绝对路径、Windows 用户名与机器名，已改为不含身份信息的写法；仅本机留存的 `work/` 验证记录由相对链接改成本机路径标注，消除公开面 404，这些产物本身含大量 `path` 字段与本机路径，不随仓库分发；`package.json`、贡献指南与行为准则的自我指涉由上游 Toonflow 改回零幕，`LICENSE` 与关于面板的上游署名保留；发布工作流去掉打 tag 即自动触发，macOS 产物校验中残留的 `toonflow.app` 更正为 `zeromu.app`。提交 `2cbc218` 已推送，GitHub 侧 `commits/main` 与本地一致。

删除本地遗留 tag `v2.0.3`：它是指向上游提交 `f37b772`（即零幕分叉点）的上游 annotated tag，随仓库复制而来。公开仓库此前 tags 与 releases 均为 0，风险只在本地——一旦误推，发布工作流会把它建成 `make_latest: true` 的 Release，使 `electrobun.config.ts` 中取 `releases/latest/download` 的构建基线与增量补丁以纯上游代码为参照。恢复方式：`git fetch upstream --tags`。运行时更新不受影响，因为 `getUpdateBaseUrl` 仅在设置中显式配置专用 HTTPS 更新源时才生效，未配置即报错。

## 2026-10-26 Ku 功能借鉴：图片拆分与镜头参数

调研 Ku 中 Toonflow、basketikun 无限画布和 tigerowo 无限画布后，选择对零幕现有创作链路有直接帮助的两项能力独立实现：图片网格拆分，以及图片/视频镜头参数。沿用工作区文件入口、节点上传、批量历史和主题，没有引入新依赖，没有复制 AGPL 项目源码或文案。

图片支持四宫格、九宫格、横向/纵向三格、自定义行列和每格裁边；本地生成独立 PNG 节点，保留原图，一次撤销/重做整批节点，完成后定位新切片并收起原图创作面板。镜头参数包含景别、视角、焦距、景深及视频运镜，提供六种原创中文拍摄预设；附加描述仅在提交时拼接，原始提示词不变，配置随节点保存、复制与重开。

Web、节点脚手架及四种图片/视频节点类型检查通过，Web 与四个节点构建通过。隔离项目完成浏览器与实际文件读写验证：九宫格逐像素核对 61,103 像素，裁边尺寸、批量撤销/重做、复制及重开恢复、视频运镜、写入失败不加入切片、拆分结果自动定位均通过。未调用付费模型，未新增测试文件；生成画面的实际镜头效果未验收。


已将 136 个新 Web 资源及画布入口 HTML 更新至开始菜单快捷方式实际指向的 `work/native228`，并更新四类图片/视频节点；资源摘要与源码构建一致。原入口页与四个节点均有备份。按该快捷方式冷启动成功并打开无限画布页，现有工作区显示 0 张画布，本轮未创建或编辑用户画布。安装与冷启动记录见 安装核查（本机 `work/kuIntegration20261026/installedDeployment.json`，验证记录仅本机留存，未随仓库分发）。

开发目录的四个节点已备份并更新。使用方法见 [创作指南](guides/creation.md#画布图片拆分与镜头参数)，核查见 记录（本机 `work/kuIntegration20261026/summary.json`，验证记录仅本机留存，未随仓库分发） 与 节点同步（本机 `work/kuIntegration20261026/nodeSync.json`，验证记录仅本机留存，未随仓库分发）。

## 2026-10-25 三类媒体画布预览

图片沿用节点内直接显示及点击放大。视频保留现有封面预览；没有封面或封面失效时，由浏览器读取首帧，仅加载视口内的视频且不自动播放，节点内可播放、暂停及拖动进度。离开视口释放视频，再进入时恢复进度并保持暂停。音频在节点内读取时长并提供原生播放、暂停及进度控件，切换画布时暂停；视频和音频加载失败均提供可见提示及重试。无需先安装 FFmpeg 即可预览浏览器支持的媒体格式，保留既有节点尺寸。

节点脚手架及四个视频/音频节点类型检查通过，四个节点构建通过。独立浏览器验证图片显示、无 FFmpeg 的视频首帧、播放/暂停/进度拖动、音频时长与试听、视频视口释放和进度恢复、失败重试、三种旧版节点及画布重开，媒体引用、节点位置和连线未变；未操作真实项目文件、未调用付费模型、未新增测试文件。四个节点的安装与内置副本共 8 份资源已更新并核对摘要，图片节点、后端、前端入口、真实设置及启动资源保持不变。完全退出零幕后重开生效。见 核查摘要（本机 `work/canvasMediaPreview20261025/summary.json`，验证记录仅本机留存，未随仓库分发） 与 部署记录（本机 `work/canvasMediaPreview20261025/deployment.json`，验证记录仅本机留存，未随仓库分发）。

## 2026-10-25 画布图片直接预览

修复图片节点在缺少 FFmpeg 时只显示“查看原图”的问题。优先显示缩略图，缩略图不可用或加载失败时直接显示原图；节点内等比包含显示，点击或键盘确认可放大，加载失败时显示重试。原图无法读取时明确提示重新上传，避免一直显示加载中。图片和旧版图片生成节点同步修复，保留 320×240 px 主体尺寸。

两个节点类型检查和构建通过。独立浏览器使用原画布副本验证无 FFmpeg 的原图预览、模拟缩略图失败后的回退、点击与键盘放大、原图失败后的重试及画布重开，核对节点位置、输出与连线未变；未操作真实项目文件、未调用付费模型、未新增测试文件。两种节点的安装与内置副本共 4 份资源已更新并核对摘要，后端、前端入口、其他节点、真实设置及启动资源保持不变。完全退出零幕后重新打开生效。见 核查摘要（本机 `work/canvasImagePreview20261025/summary.json`，验证记录仅本机留存，未随仓库分发） 与 部署记录（本机 `work/canvasImagePreview20261025/deployment.json`，验证记录仅本机留存，未随仓库分发）。

## 2026-10-25 项目找回与页面重做

修复旧项目未进入新工作空间列表的问题：此前只读取新工作空间的 `projects` 文件夹，旧默认目录与旧项目索引没有接入。已将用户原目录完整复制到当前工作空间，项目名为“原有创作”，共 8 个文件、1 张画布、4 个节点、3 条连线；逐项核对内容摘要，原目录保留未变。实际项目列表已能读取该项目。

旧内容现在直接作为“待接入”项目出现在主列表，复制接入后记录来源并去重，主动删除后不会自动恢复；仍可显式重新导入。读取异常会明确提示，避免误报空列表。页面以项目列表为主体，工作空间压缩为顶部位置栏，显示项目名称、保存路径、画布数量和更新时间，提供搜索、行内新建、重命名及确认删除；普通创建和导入完成后留在列表。

独立 HTTP 与浏览器核查通过，覆盖旧项目发现与复制、去重、删除不复活、异常提示、搜索、新建、重命名、删除取消及确认、390 px 窄屏和深浅主题，并实际打开原画布确认节点与连线。Web、Server、桌面类型检查和构建通过，未新增测试文件、未调用付费模型；不代表完整原生或真实模型验收完成。见 核查摘要（本机 `work/projectPage20261025/summary.json`，验证记录仅本机留存，未随仓库分发） 和 真实项目恢复记录（本机 `work/projectPage20261025/userRecovery.json`，验证记录仅本机留存，未随仓库分发）。

已更新桌面程序前端与后端，1,058 份前端构建文件核对一致，保留旧前端资源；真实设置、刚更新的节点尺寸、品牌与启动资源摘要保持不变。完全退出零幕后重开生效。见 部署记录（本机 `work/projectPage20261025/deployment.json`，验证记录仅本机留存，未随仓库分发）。

## 2026-10-25 四类节点尺寸

画布 100% 缩放时，文本、图片、视频、音频主体卡片分别为 320×200、320×240、384×216、360×144 px（不含标题栏与浮动输入区）。长文本在固定框内滚动，图片和视频等比包含显示；移除按媒体原始比例扩张节点宽度的逻辑。旧版三类生成节点同步尺寸，未改变原媒体文件或画布位置。

七种节点构建、节点脚手架及七种节点类型检查通过。独立项目实测空节点/已有内容、长文本滚动、横图和竖图上传、视频及音频播放、控件边界、连接端口、缩放和保存重开；三种旧版生成节点另有尺寸核对。未新增测试文件、未调用付费模型。证据见 节点尺寸核查（本机 `work/nodeSizing20261025/summary.json`，验证记录仅本机留存，未随仓库分发）。

已将七种节点的安装与内置副本共 14 份资源更新到桌面程序并核对摘要。后端、前端入口、真实设置、导演节点、品牌与启动资源未变，完全退出零幕后重开生效。见 部署记录（本机 `work/nodeSizing20261025/deployment.json`，验证记录仅本机留存，未随仓库分发）。

## 2026-10-25 我的项目管理

项目列表新增外显的重命名和删除按钮，移除“之前的项目”和“返回首页”。重命名更新项目记录，保留原保存路径与文件引用；删除前弹窗明确范围，确认后删除该项目文件夹及其画布、作品和参考素材。生成、批次、成片或项目包导出期间阻止删除，删除当前项目后清空当前选择。

任务读取、列表与费用统计同时核对项目标识，避免删除后在同一路径重建项目时混入旧任务。专用临时项目已验证重命名持久化、内容摘要不变、空名称校验、取消操作、当前与非当前项目删除、工作空间/外部目录/错误项目标识拒绝、生成中拒绝删除，以及同名重建和服务重启后的隔离。浏览器检查桌面与窄屏布局和确认弹窗；未操作真实用户项目，未调用付费模型，未新增测试文件。

Web、Server、桌面类型检查通过；路由已生成，前端、Server 和桌面后端构建通过。前端及桌面后端已更新到当前快捷方式使用的程序，节点、真实设置、品牌和启动资源保持不变，完全退出零幕后重开生效。证据见 核查摘要（本机 `work/projectManagement20261025/summary.json`，验证记录仅本机留存，未随仓库分发） 与 部署记录（本机 `work/projectManagement20261025/deployment.json`，验证记录仅本机留存，未随仓库分发）。

## 2026-10-24 项目保存隔离核查与修复

复现并修复未选项目草稿的一次性来源标记残留：首次归入项目后清除，后续切换或新建项目不再重复带入旧草稿。首页传入的提示词也在保存后清除来源参数，刷新保留用户后续编辑；选择其他项目时不转发旧的输入来源。

使用两个独立项目验证六份创作草稿、参数与参考文件、六项图片/视频/音频任务、媒体原件和生成记录；两项目使用同名画布，分别保存文本及三类媒体节点，并核对连线、节点位置与视角。切换前立即编辑文本仍能落盘；反复切换及页面重开后内容正确。生成中的甲项目切到乙项目，结果仍写入甲项目，乙项目无此任务，跨项目任务读取被拒绝。

验证使用独立数据目录和本地模拟渠道，实际经过任务队列、媒体保存、历史归集及浏览器界面，未调用真实付费模型；不代表模型质量或原生联合验收完成。Web 类型检查和生产构建通过，未新增测试文件。证据见 本轮核查记录（本机 `work/projectIsolation20261024/summary.json`，验证记录仅本机留存，未随仓库分发）。

修复已更新到桌面程序前端，1,058 份构建资源核对一致；后台、节点及真实设置摘要保持不变，已有用户作品未改动。完全退出零幕后重开生效。部署记录（本机 `work/projectIsolation20261024/deployment.json`，验证记录仅本机留存，未随仓库分发）。

## 2026-10-24 恢复画布与创作中心入口

恢复画布列表和创作中心原界面，进入栏目不再跳转到项目页；新建或导入画布、生成作品时再选择项目，项目保存结构继续保留。左侧新增 03“我的项目”，提示词库和我的素材顺延到 04、05。

浏览器已验证无工作空间、仅有工作空间两种状态下的栏目访问，三类创作切换、项目入口高亮、选择项目后的草稿保留及写盘，以及 390 px 窄屏六项导航。Web 类型检查和生产构建通过，未调用付费模型、未新增测试文件。

已将本轮前端更新到桌面快捷方式实际使用的程序，后台、节点资源与真实设置保持不变；完全退出零幕后重开生效。验证与部署记录位于 work/projectNavigation20261024。以下工作空间实施记录保留当时范围，页面进入门禁以上述新规则为准。

## 2026-10-24 工作空间与项目结构

已实现用户选择工作空间、新建/打开/复制导入项目，以及画布和创作中心的项目门禁。新项目按 `canvases`、`media`、`references`、`exports`、`projectData` 分类保存；素材库与提示词库按工作空间隔离。旧项目复制导入，保留源文件和原有相对路径。

隔离验证覆盖首次无默认项目、取消目录选择、创建和同名保护、草稿隔离、三类媒体实际文件保存、任务归属、切换空间恢复、旧目录复制、项目包往返，以及文本节点与图片上传保存重开。浏览器还核对了深浅主题、窄窗口、提示词跨空间缓存清理；独立桌面候选验证了启动、项目创建、工作空间搬迁、只读任务历史和素材资料隔离。未调用付费模型。证据位于 `work/workspaceProjects20261024`。

这属于项目保存结构的实施，不代表 R1–R5、真实模型或完整节点隔离验收已经完成。以下 R0 条目保留当时的版本与验证范围。

已将本轮前端、后端和七种相关节点资源更新到桌面快捷方式实际使用的本地程序，保留修改前备份。真实设置、品牌与启动资源的摘要校验一致；已有作品未自动移动。完全退出零幕后重新打开生效。部署记录见 `work/workspaceProjects20261024/deployment.json`。

Web、Server、桌面及节点脚手架相关类型检查和构建通过；既有文件桥及上传回归为 6 项、24 个断言通过。未新增测试文件。

更新：2026-10-24（R0 版本核查与现有缺陷修复完成）。本轮修复进入源码及独立前端验证构建，尚未更新已安装程序；节点隔离迁移仍在进行。

## 2026-10-24 R0 完成

按新版计划完成源码、打包目录、安装目录与运行状态核查，并保存修改前源码清单、相关文件、注册登记及快捷方式备份。证据入口为 R0 摘要（本机 `work/r0Audit/summary.json`，验证记录仅本机留存，未随仓库分发），明细见 版本清单（本机 `work/r0Audit/versionAudit.json`，验证记录仅本机留存，未随仓库分发） 与 入口资源引用（本机 `work/r0Audit/webEntries.json`，验证记录仅本机留存，未随仓库分发）。

| 已确认问题 | 本轮处理 | 验证范围 |
| --- | --- | --- |
| 隔离媒体节点未继承保留文件配置，删除后撤销可能丢原件 | 在隔离应用入口补齐 `retainNodeFiles`，与主画布保持一致 | 使用真实文件工具和专用临时媒体，确认修复前删除文件、修复后保留原内容；未做原生撤销 UI 验收 |
| 隔离节点保存/复制可能在数据同步前返回，待同步页面可能被卸载 | 生命周期等待宿主确认；在途变化继续同步；待同步/失败状态阻止卸载，失败向调用方报告 | 内联核对修改前后源码，覆盖保存、在途变更、复制及同步失败；属于受控消息验证 |
| 项目搬迁后，卸载登记、协议及快捷方式仍指向不存在的旧目录 | 修正为当前 `work/native228`，保留修改前登记和两份快捷方式 | 回读无旧路径，桌面与开始菜单快捷方式指向现有 launcher；未启动应用或安装器 |
| 文档混用不同 2.0.28 构建号，并错误描述生产隔离资源已移除 | 按实际文件和入口引用修正文档，保留历史记录的适用日期 | 安装版为 `kcvq2irtj53j`，当前打包归档为 `1mav7e0p4gqu2`；不能视为同一构建 |

全仓类型检查通过；修改后 Web 类型检查再次通过；已有隔离文件桥回归 **6 项、24 个断言通过**。生产前端构建输出到 `work/r0Audit/webBuild`，退出 0，未覆盖既有 `build/web` 或安装资源。构建仍有大块体积等非阻断警告。安装程序资源共 1,522 份，修改前后摘要全部一致。

本轮没有新增测试文件、外部付费生成或原生人工试用。上述两处代码修复只在源码和本次独立验证构建中；后续候选打包时须纳入并重新核对，不能把当前安装版算作已含本轮修复。R0 按本阶段范围完成，R1 尚未开始，原 M0–M5/P2 和完整节点隔离门槛不因此通过。

## 2026-10-24 计划扩充，新增功能尚未实施

[计划书](plan.md#缺少或不完整的功能表) 已按两份参考项目及当前源码整理 G01–G24：12 项缺少或需补齐的交互、8 项已有基础但需完善/验收的能力、4 项独立候选方向。新增 F13–F18（首用与草稿、远程提示词来源、外部工作流、导演场景资产、手动动画、镜头参数复用）目前仅进入规划，不计为已完成。F09 的蒙版/扩图仍是原计划未实现项。

旧的 M0–M5 与 P2 完成要求全部保留；执行顺序改按 R0–R5 管理。此前仅修订计划时未运行程序、未新增生成、未修改安装状态；随后 R0 的实际变更和验证见上节，不能与单纯计划修订混同。

## 2026-10-23 隔离文件桥补充验证

新增节点上传辅助函数及隔离文件桥的自动化回归，可用 `bun run test:node-isolation` 重跑。6 项测试通过；包含真实 `File` 经上传辅助函数生成唯一节点路径，以及 1 MB 以上 `Blob` 经真实 `MessageChannel` 完整传输并写入宿主。超过 100 MB、跨节点路径和项目切换后的旧会话写入均被拒绝。Web/Scaffold 类型检查退出 0，生产构建退出 0。

该自动化验证覆盖文件选择器选中文件后的隔离传输与写盘边界，不模拟 Windows 文件选择器本身。按用户最新安排，原生观感、Windows 文件选择器及人工交互试用统一由用户在最终试用阶段完成；当前不启动候选桌面窗口，也不做此类 UI 验收。

2026-10-23 安装记录：当时源码修复后的 2.0.28 安装器以静默方式安装成功（退出码 0），目录为 `work/native228`；其中 `app/Resources/version.json` 为 2.0.28 / `kcvq2irtj53j`。当时安装包 `build/desktop/artifacts/zeromu-2.0.28-Setup.exe` 为 69,817,832 字节，SHA-256 为 `93ed1bda981759c023d3d0c98e07efebb7821c0225f07d205f5bd26e8089b61c`。当时稳定版卸载项、安装目录和 `zeromu://` 指向此候选；隔离页面 JS chunk 为 1,581,605 字节，安装副本与当时 `build/web` 输出摘要一致，八种节点 UMD 同样吻合且包含 `canGenerate` 门。完整历史安装核对见 `installSummary228.json`（本机 `work/nodeFramePilotData/installSummary228.json`，验证记录仅本机留存，未随仓库分发）。该轮候选 launcher 未运行，原 2.0.27 launcher 继续运行；原生观感与文件选择器留给用户最终试用，未调用付费生成。R0 复核时，上述 `.exe` 已不在产物目录，当前构建输出和进程状态均已变化，以本页版本表为准。

为避免本机后续无显式环境变量时误打成仓库初始默认 `2.0.0`，该轮把 `appVersion.ts` 的默认版本对齐到当时的计划候选 `2.0.28`；打包后仍需核对 manifest 与安装资源版本。当前默认版本已随后续轮次推进到 `2.0.36`，四类状态真值见本页顶部「公开仓库对外状态与版本链核查」。

后续静态界面复核发现图片、音频、视频生成节点的“替换媒体”按钮在上传中仍保持可点击，而文件输入已禁用，造成点击无响应。三处现已将上传中状态加入按钮禁用条件；全仓 `bun run typecheck`、隔离桥 6 项自动化回归（24 个断言）、完整 `bun run package:desktop` 均退出 0。又发现宿主没有向隔离节点提供主题变量，现新增共享外观快照和单一 DOM 观察器，向节点同步深浅主题、字号及 `--el-*` / `--ui-*` CSS 变量；子页面主题变化时会应用新变量并清理旧值。Web 类型检查和生产构建通过。导演引导页对 sandbox opaque origin 的 `localStorage` 异常增加内存回退，导演节点类型检查通过。上述修复已重打并安装进当前 2.0.28 候选；八种节点 UMD 与隔离 JS chunk 均逐字节匹配构建输出。原生观感与文件选择器 UI 由用户在最终试用阶段检查，本轮不做。

2026-10-23：按用户要求将当前 A 路径收窄为现有问题核查与必要修复；不新增功能，不启动安装版、不做原生观感、文件选择器或人工交互试用，这些留给用户最终试用。使用 `bun.cmd run test:node-isolation` 复跑 6 项/24 断言通过，全仓 `bun.cmd run typecheck` 退出 0。抽查隔离文件桥的范围校验、操作后会话复核、忙碌重试与节点上传/卸载忙碌门；本轮未发现需要追加修复的可复现缺陷。计划与本记录已同步，未产生新付费生成。

**项目已具备多数核心功能和本机制作链路，整体仍处于开发验收阶段。M0–M5 与 P2 尚未全部通过，当前不是正式发行版。**

## 版本与验证范围

| 项目 | 当前记录 |
| --- | --- |
| 源码基线 | Git `018a812916789011ce6eaf7f8eacc1744ef95d45` 加当前未提交修改；默认版本 `2.0.28`。提交号不能独自代表当前工作区 |
| 历史原生复验候选 | **2.0.27 / 2vi3s0ct4ezw7**；当时已打包、冻结、安装并完成表单与历史卡片复验，不代表当前运行版本 |
| 当前桌面打包归档 | **2.0.28 / 1mav7e0p4gqu2**；更新 manifest 与 `.tar.zst` 内部 `version.json` 一致。当前另有 Setup.zip；历史记录中的 Setup.exe 已缺失，未重新验证该文件 |
| 本机实际安装 | **2.0.28 / kcvq2irtj53j**，位于 `work/native228`；R0 已修复搬迁后失效的卸载登记、`zeromu://` 及两份快捷方式。1,522 份程序资源未改动，本轮代码修复尚未安装 |
| 当前运行状态 | R0 查询时未发现桌面 launcher/应用进程；未启动桌面候选，不能沿用历史“2.0.27 正在运行”的描述 |
| 隔离入口与资源 | 安装版入口引用 `isolatedNodeView-COA4cjKU.js`，当前 `build/web` 引用 `isolatedNodeView-CRFYrnG6.js`；八种节点 UMD 一致，整体 Web 资源不同。生产资源包含隔离入口，但仅 `?nodeFramePilot=1` 显式开启，隔离模式关闭节点生成；此为静态资源核对，非实际运行轨迹 |
| 本轮修复验证构建 | 独立输出 `work/r0Audit/webBuild`，入口引用 `isolatedNodeView-5oDW3nN7.js`；包含 R0 两处修复。仅为前端生产构建，没有新的桌面安装构建号；原生观感、文件选择器及人工联合试用仍由用户最终验收 |
| 数据保护 | 第五十七批核对 639 份原项目文件内容及元数据保持；这只适用于该轮冻结基线 |
| 发行 | 未签名、未公开发布；干净机器、不同设备、试用与发行资源未齐备 |
| GitHub 阶段快照 | [目标验收 · 018a812](https://github.com/Geng0214/ZeroMu/commit/018a812916789011ce6eaf7f8eacc1744ef95d45)；后续第五十五至五十七批改动及本次整理尚不能视为已上传 |

“实现”表示功能已接入；“本地验证”表示在记录环境中执行过；“真实/原生验收”需要各自证据。不能用类型检查、模拟渠道或候选构建替代后两者，因此不采用一个笼统完成百分比。

## 功能进度

| 功能 | 已实现并有记录的范围 | 仍需完成 |
| --- | --- | --- |
| F01 任务中心 | 工作站、节点、Agent 统一任务；持久化、防重、未知状态、部分恢复、排队及依赖批次 | 真实视频/云音频成功与恢复、实际并发和计费 |
| F02 分镜 | 8 镜头拖动、按钮与键盘排序；重开保序；与画布定位；原生已有一轮记录 | 完整真实范例、更多系统缩放与中断场景 |
| F03 素材版本 | 固定身份/版本、影响范围、全局素材独立带入、缺失原件补回、包恢复 | 真实人物/场景跨镜头一致性与质量 |
| F04 工作站衔接 | 三类结果追加到已有画布/镜头；草稿、参数、参考与历史恢复 | 真实媒体联合流程与其他历史来源缓存处理 |
| F05 候选采用 | 比较、采用、旧依据、撤销/快照、影响确认与恢复 | 实际创作中的候选选择、返工与采用率 |
| F06 导演台 | 场景/机位、PNG/MP4、三机位绑定、参考快照和候选追溯 | 真实模型对构图/动作的遵循，真实 Agent 范围控制 |
| F07 成片 | 本地六片段剪辑、裁切、混音、字幕与 MP4；窗口/字号/键盘已有验证 | 三类最终作品、真实声音听审及跨设备输出 |
| F08 模型与费用 | 能力预检、配置状态、固定单价估算、用量、账单录入与项目预算 | 供应商实付账单、未知提交核对及独立云音频 |
| F09 素材编辑 | 裁剪、旋转、尺寸调整、BiRefNet 背景移除；新候选和来源追溯 | **蒙版局部重绘与扩图尚未实现**；更多样本质量 |
| F10 提示词/模板 | 个人库、变量、收藏、输入映射、可审阅导入导出、独立项目应用 | 完整成品范例、真实模型质量和更多原生交互 |
| F11 打包恢复 | 完整包、工作站历史归集、独立目录和无凭据/模型环境查看；1.20 GiB 原生恢复 | 另一台机器、完整作品、大型项目稳定性能 |
| F12 桌面 | 本机安装/重开、升级、超时回滚、卸载保留、原生另存为与目录选择 | 最新候选联合验收、干净环境/WebView2、DPI、跨设备、签名及更新源 |

## 里程碑判断

| 阶段 | 当前位置 |
| --- | --- |
| M0 | 范例输入、备份、制作字段、参考设备和统计口径已有；可用渠道、明确预算和新设性能目标的参考采集仍待落实；完整成片归 M4 |
| M1 | 核心可靠性功能已实现、本机有证据；真实渠道成功/失败/恢复尚未闭环 |
| M2 | 制作对象、分镜、版本、候选与工作站本地链路已通；真实作品回归待完成 |
| M3 | 导演参考与模型规则分流已实现；真实遵循程度及自然语言 Agent 联合验收待完成 |
| M4 | 本地成片与项目迁移链路已通；三部最终示范作品待完成 |
| M5 | 本机生命周期多轮通过；设备矩阵、5–8 人指定/自选项目、竞品对照和正式发行条件待完成 |
| P2 | 预算、提示词/模板、基础编辑和大包已有实现；蒙版/扩图、实际账单和稳定性能仍有缺口 |

## 最近一次开发结果

已将表单标签源码修正打入 **2.0.27 / `2vi3s0ct4ezw7`** 并原地安装到隔离安装目录。首次完整打包完成应用归档后因默认 NSIS 路径缺失退出 1；使用已有 NSIS 3.13 续跑安装器步骤退出 0，实际安装器退出 0。冻结安装器 SHA-256 为 `c6e4d53a1b0a885f6ac3fefa30b70534c58e6c5f9bf73f4112d7923500c49a3d`；1313 份安装资源逐项与候选归档吻合。升级前 1048 份、约 3.06 GB 数据全部备份且摘要相同；安装后只移除两个可重建的插件初始化标记。首次启动后原 1048 份均在，除了重建标记，只有最近打开项目和已读更新说明相关设置变化。

2.0.27 安装版显示正确版本与构建代码；模型弹层中的“选择模型”组合框及“推理等级”单选按钮组可见。该次 WebView2 开发工具控制台 0 条消息、问题面板 0 项。10 张旧画布在正常关闭并重开后保留；`toolViewDemo` 两节点和 `mediaScaleCanvas` 300 节点、25 连线均实际打开。记录见 2.0.27 安装摘要（本机 `work/nativeFormFix226/installSummary227.json`，验证记录仅本机留存，未随仓库分发）。这关闭了表单修正的安装版复验，但节点 UMD 仍在主页面执行，节点界面隔离、真实 Agent/团队/A2A、完整性能门槛均未完成；本轮没有外部付费生成。

同一安装版重开后又打开 `toolViewDemo` 历史会话：`selectNodes` 与 `askUser` 两张工具子页面、已答“镜头交付”表单均可见；点击“镜头说明甲”后画布定位并选中节点。此时 WebView2 控制台 0 条消息、问题面板 0 项。操作后的 1048 份数据无新增或缺失；相对安装前基线，除设置与重建标记外仅 `toolViewDemo.json` 随节点定位变化。该会话是历史手动记录，未调用模型，不代替真实 Agent 联合验收。差异见同一安装摘要（本机 `work/nativeFormFix226/installSummary227.json`，验证记录仅本机留存，未随仓库分发）。

节点隔离源码清查已细化到 Vue Flow 状态与端口、生命周期/Agent 函数、工作区文件与文本草稿、模型任务、FFmpeg 和导演台。现有八种 UMD 在默认画布仍共用主页面运行时，迁移边界与逐类验收顺序见[架构](architecture.md#节点界面隔离迁移清查进行中)。显式 `?nodeFramePilot=1` 下，七种非导演内置节点 UMD 在独立来源的受限 `srcdoc` 子页面执行；宿主保留节点拖动、端口及实际连线，并以固定项目/画布/节点会话代理文件、节点数据、只读模型列表和部分生命周期。2.0.28 已安装在 `work/native228`，包含隔离子页面资源，但默认不启用。隔离数据目录中已实际验证文本编辑保存与重开、三节点显示、拖动连线、上游引用显示和删除/撤销、复制后独立文本路径，以及编辑弹层打开/关闭时的 `canUnload` 变化。持久化数据见试运行摘要（本机 `work/nodeFramePilotData/acceptanceSummary.json`，验证记录仅本机留存，未随仓库分发）。开发日志显示画布两个同级组件的重复 `key` 警告，已改为不同的稳定键。**文件选择器上传、导演节点、插件节点、真实生成、完整性能与 2.0.28 原生边界仍未验收。**

同一开发标志现也接入 `imageNode` 与 `imageGenerationNode` 的 UMD；其中 `imageNode` 在隔离项目中以 1068 字节本机 PNG 验证了预览和重开，浏览器显示 32 × 32、1.0 KB，四张受限子页面均可卸载且无控制台错误或警告。共享 `nodeAi` 对独立来源的文本/媒体生成显式拒绝，未提交付费任务。文件代理只对自身媒体写入允许最大 100 MB 且同节点一次仅一笔，2 MB Blob 请求通过协议，2 MB 普通状态请求被拒绝；**浏览器文件选择器上传、大媒体预览、图片生成和 `imageGenerationNode` 交互尚未验收**。此次前端、节点脚手架及图片节点类型检查和完整前端构建通过；详情补在同一试运行摘要（本机 `work/nodeFramePilotData/acceptanceSummary.json`，验证记录仅本机留存，未随仓库分发）。

开发标志随后扩到 `audioNode`、`audioGenerationNode`、`videoNode`、`videoGenerationNode`；这些 UI 仍只在显式 `?nodeFramePilot=1` 下切换，默认路径保持原界面。隔离目录中的 `audioNode` 使用本机生成的 3 秒 WAV：重开后出现试听控件，点击播放显示“暂停”；从文本节点连入后，创作面板显示正文引用，删除空引用会移除相应画布连线。`videoNode` 使用本机 FFmpeg 生成的 3 秒 MP4：重开后点击播放显示“暂停”、0:03 时长和进度。六张子页面的 `canUnload` 均为真，最后检查无页面错误提示及控制台错误/警告；七种非导演内置类型的源码入口已加入试运行，其中三个生成别名仅构建，未做 UI 实测。九个相关包的类型检查及完整前端构建退出 0，试运行不包含任何外部生成。**文件选择器上传、生成授权、导演台、插件节点、300 节点性能和安装版原生界面验收仍缺失；大媒体整文件分段预览另见下文，按播放进度流式预览尚未接入。**

隔离目录又建立了 300 节点、2 连线的开发浏览器样本。初始视口只挂载 6 张子页面；定位远处时发现并发初始化触发工作区祖先/子路径锁的 `EBUSY`，长距离平移动画还曾累计 114 张已就绪子页面。文件代理现合并根目录首次创建，并仅对建目录、独占新建做短暂 `EBUSY` 重试；视口外可卸载子页面延时释放，编辑中及生命周期操作中的页面保留。修正后重开并跨区域定位，末尾区域保留 6 张，中段区域保留 15 张，返回开头区域后只保留 4 张；所见页面全部可卸载且无页面警报，中段检查的浏览器日志无错误或警告；末尾 6 个内容文件均已落盘。前端类型检查、完整构建退出 0。此记录仅说明开发浏览器中的视口挂载与文件恢复，尚无帧数峰值、交互 p95、内存或安装版 300 节点性能结论。见试运行摘要（本机 `work/nodeFramePilotData/acceptanceSummary.json`，验证记录仅本机留存，未随仓库分发）。

文本节点的未保存草稿现由宿主按固定项目和节点路径代理，受限子页面不再依赖不可用的 `localStorage`。在隔离数据目录中，仅对开发浏览器标签页暂时阻断文件写入：修改正文后磁盘保持旧内容、宿主保留新草稿；恢复网络并重开出现“恢复文本”，确认后新正文落盘且草稿键清除。该验证还发现文本写盘失败时关闭编辑弹层曾过早报告可卸载，已将未落盘状态纳入 `canUnload`；再次阻断写入、移到远处节点后，原子页面仍保留，恢复写入后才回到可卸载。网络故障注入已撤销，文本节点和前端类型检查、文本 UMD 构建通过。记录及截图见同一试运行摘要（本机 `work/nodeFramePilotData/acceptanceSummary.json`，验证记录仅本机留存，未随仓库分发）。这仍是开发浏览器验证，未计为安装版节点隔离通过。

媒体预览已在开发隔离路径改为宿主授权的 4 MiB HTTP Range 分段读取，经 MessagePort 转移字节，在无同源权限的子页面合成 Blob URL；单文件上限 100 MiB，分段以总长和 ETag 校验。隔离数据目录复制画布并生成 35,651,628 字节的本机 WAV（约 34 MiB），重开后浏览器读取到 404.21 秒、`readyState=4`，点击播放后时间推进，再暂停成功；未请求外部生成。前端及节点脚手架类型检查、完整前端构建均退出 0；2.0.28 已包含隔离 chunk，但默认路径仍未切换。证据见试运行摘要（本机 `work/nodeFramePilotData/acceptanceSummary.json`，验证记录仅本机留存，未随仓库分发）和界面截图（本机 `work/nodeFramePilotData/mediaRangePilot.png`，验证记录仅本机留存，未随仓库分发）。这验证了上限内的完整文件分段装载，并非按播放进度流式取块；图片文件选择器仍未取得，上传 UI 及原生安装版节点仍未验收。

为防止隔离试运行中误点已配置模型的付费生成按钮，`nodeAiBridge` 增加只读 `canGenerate` 能力标志；受限子页面显式为 false，文本、图片、音频和视频生成节点显示“隔离试运行暂未开放生成”并禁用提交按钮，生成中的停止控件仍可用。后来发现导演台仍在主页面执行，故又将显式试运行标志注入整个画布，并在共享 `nodeAi` 的文本/媒体生成方法中强制检查；导演台面板也显示关闭说明并禁用提交。普通主页面默认保持现有行为。已运行根目录 `bun run build:nodes`，全部八种内置节点 UMD 均重新生成，产物含共享生成门；全仓 `bun run typecheck` 退出 0，前端生产构建也退出 0，资源不含 `nodeFrameStart` / `zeromuNodeFrame` 启动标记，没有接入试运行提交通道，也没有发起生成。尝试恢复浏览器验收时，本机 CUA 内核无法初始化，因此这次界面状态仍只有源码和构建证据，没有浏览器可视确认；详见试运行摘要（本机 `work/nodeFramePilotData/acceptanceSummary.json`，验证记录仅本机留存，未随仓库分发）。

第五十六、五十七批接通了独立进程内的自定义 `prepareArguments`、`renderCall`、`renderResult`。实际 SDK 组件身份、共享状态、主题、焦点输入、异步刷新及释放已核对；生产 Agent 装配 35 项、HTTP MCP 目录 46 项及文件工具路径通过。同步等待总上限约两秒。

第五十八批在本机安装冻结的 2.0.26：安装器退出 0，468 份程序资源摘要吻合；安装前备份 1,048 份数据文件，首次启动后只有设置、两个按安装设计重建的插件标记和专用验收画布变化。原生两张历史工具卡片、已答表单、节点定位及正常重开通过；重开后默认控制台为 0 条消息。三处表单标签问题仍出现，已定位并修正源码中的推理等级控件组，前端类型检查与构建通过；该修正尚未进入安装版。详见 [原生记录](archive/nativeStartupDiagnostics.md) 与 本机证据（本机 `work/candidateAcceptance226/nativeAcceptanceSummary.json`，验证记录仅本机留存，未随仓库分发）。

自定义同步钩子仍只有此前的源码、SDK 与编译冷运行结果；没有新增模型请求，未把受控回调或 HTML 导出当作安装版真实 Agent 验收。2.0.25 未安装。最新专项记录见 [同步钩子归档](archive/toolSyncHooks.md)。

2.0.26 原生卡片首次加载和重开后可见，重开后的控制台为 0 条消息；首次启动没有独立读取控制台。已答表单与节点定位恢复。随后在安装版 WebView2 的“应用程序 → 帧”面板直接核对两张 `about:srcdoc` 卡片：两者的内联 CSP 均限制 `connect-src 'none'`，权限策略禁用相机、麦克风、定位、剪贴板及支付等能力。这证明了所查看子页面的浏览器权限范围，不等于原生桥全局对象或操作系统权限审计。三项表单标签提示在当前安装版仍存在；节点界面隔离及真实 Agent/团队/A2A 仍未完成。详见 [原生记录](archive/nativeStartupDiagnostics.md)。

第六十批使用经清单逐项校验的 2.0.24 与 2.0.26 冻结便携资源，各自在独立数据目录打开相同摘要的 300 节点、25 连线项目。窗口同为 1280×720、暗色、35% 缩放；三次暖开均见节点控制与首项文字，画布截图可见连线。2.0.24 的自动化观察上界为 3097/2391/2332 毫秒，中位数 2391 毫秒；2.0.26 为 2464/2660/2354 毫秒，中位数 2464 毫秒，增加 3.05%，低于当前大项目 10 秒和同机参考 120% 的子项界限。计时包含 UI 自动化及轮询，不是 Web Vitals；两版是便携运行，原安装版不参与本次计时。样本 JSON 前后摘要相同，隔离实例已正常关闭，原安装版 2.0.26 已重启。30 次交互 p95、大包处理、可比 RSS/堆、冷开及长任务仍待验收，性能总门槛保持未通过。数据见 对照记录（本机 `work/performanceComparison226/warmOpenComparison.json`，验证记录仅本机留存，未随仓库分发）。

同一隔离环境随后补测单节点、无连线的小画布：1266×953、暗色、100% 缩放，2.0.24 三次观察值 421/404/415 毫秒，中位数 415；2.0.26 为 397/408/403 毫秒，中位数 403。六次均显示节点标题，样本前后摘要一致。此差值接近轮询方法的分辨率，不作交互速度改善结论；只支持小画布暖开子项的上界观察。原安装版已再次恢复运行，见同一 对照记录（本机 `work/performanceComparison226/warmOpenComparison.json`，验证记录仅本机留存，未随仓库分发）。

随后在安装版 WebView2 控制台只读查询主页面和两张 `about:srcdoc` 的全局对象类型：主页面的 internal/host/bun 桥为 `undefined`，事件桥为 `function`；两张工具子页面的这四项及 `electrobun`、`toonflowNodeHost` 均为 `undefined`。这是所查页面当时的直接观察，仍不证明操作系统沙箱或所有间接通道。节点 UMD 目前同主页面运行，因而能接触主页面作用域，需要迁移加载与交互契约。详见 本机摘要（本机 `work/candidateAcceptance226/nativeAcceptanceSummary.json`，验证记录仅本机留存，未随仓库分发）。

表单标签源码修正已做一次独立原生预览：前端类型检查和构建均退出 0，将新网页资源覆盖到复制的 2.0.26 程序副本后，WebView2 中打开模型弹层，推理等级作为带标题的控件组可见，开发工具显示控制台 0 条消息、问题 0 项。截图与资源摘要保存在 界面预览记录（本机 `work/nativeFormFix226/nativeFormFixSummary.json`，验证记录仅本机留存，未随仓库分发）。该副本不是冻结候选；原安装版的网页资源摘要仍与 2.0.26 冻结包一致，故不能将源码修正算作安装版已修复。预览已正常关闭，原安装版已恢复运行。

## 真实媒体与三类范例

| 项目 | 实际结果 |
| --- | --- |
| Agnes 图片 | 两次成功：文生图与单张本地参考生成 |
| Agnes 视频 | 一次标准版额度拒绝；三次 Flash 返回无 `video_id` 的未知提交；**尚无成功视频** |
| 音频 | Windows 本机配音有成功、恢复与播放记录；独立云音频未确认 |
| 双人对话《雨停以后》 | 8 镜头、约 32 秒的输入项目及标准已备妥；没有完整成片 |
| 广告《雨栖便携茶杯》 | 6 镜头、约 30 秒的输入项目及商品概念已备妥；没有完整成片 |
| 漫剧《迟到的回信》 | 8 句本机配音、32 秒声音草稿、字幕与完整包；画面、人工听审及最终采用未完成 |

历史 Agnes 共六次生成请求，保留 0.445 USD 估计占用，实际账单未知。早期内部上限 ¥10、项目提交预算 0.45 USD；这不是新一轮支出授权。最近对新增渠道/费用的答复为“无”，当前不新增外部付费生成，三笔未知视频不自动重发。详见 [渠道与费用](guides/channels.md)。

## 接下来优先做

1. **R0 已完成**：四类版本状态已核清，修复两处隔离节点数据保护缺陷和搬迁后的失效登记；源码修复经过独立构建，尚未更新安装程序。下一次候选打包须纳入并复核。
2. **R1 首用与第一部作品**：下一阶段获明确开发指令后，先补首页草稿/附件保护，再做最近作品和首用路径；渠道和预算到位后，用现有任务、分镜、采用、成片与恢复完成第一部真实作品。
3. **R2–R4 丰富创作能力**：依次规划图片蒙版/扩图和内容复用、ComfyUI 与渠道映射、全景/GLB/动画编辑与镜头预设；复用现有工具和制作数据，每项在同一作品中验证。
4. **持续准备外部条件**：可用渠道、明确预算、未知提交与账单、设备、试用者、签名和更新源；当前仍不新增外部付费请求。
5. **R5 完成完整交付**：其余两部作品、第一部回归、真实 Agent/团队/A2A、竞品对照、性能、异机与 5–8 人指定及自选项目；原生观感、文件选择器和人工交互仍由用户最终验收。

范围、依赖和 53–88 人日初估只在 [计划书](plan.md#资源与排期) 维护；旧 18–28 人日不再适用于扩充后总范围。本页不把估算记成完成进度。G21–G24 保持候选，不计入本次本地完整版。

现阶段已有实现主要欠缺完整真实制作与发行证据；新扩充能力另列为未实施。两类缺口分别推进，不通过增加功能掩盖原有验收欠项。

## 证据入口

- 完整旧日志：[逐批执行记录](archive/productDevelopmentProgress.md)；原目标细项：[原计划](archive/productDevelopmentPlan.md)。
- 当前 R0：结果摘要（本机 `work/r0Audit/summary.json`，验证记录仅本机留存，未随仓库分发）；历史同步钩子候选：`work/currentToolRenderHooksFixture.json` → `work/toolRenderHooks1792686909441/toolRenderHooksSummary.json`。
- 2026-10-28 本机瘦身：`work/` 下 34 个未被任何文档引用的验收目录整体删除；其余 75 个目录里的应用副本（`installedApp/`、`extracted/`、`self-extraction/`、`node_modules/`、`dataBackup*/`、`appBackup*/`、`updateStage*/`）与大于 5MB 且未被文档点名的文件一并清除。共回收约 34GB，`work/` 由 40.7GB 降到 3.3GB，6845 个 JSON 证据与截图保留，安装目录 `work/native228` 与构建垫片 `work/buildbin` 未动。代价如实记下：`windowsIntegratedAcceptance1792343968893`、`windowsLifecycleAcceptance1792161753287`、`windowsSpeechIntegration1792430288397`、`windowsTemplateIntegration1792415669053` 四处指向 `installedApp/` 的引用在本机已无文件，对应结论的 JSON 仍在原目录。
- 按主题查阅：[归档目录](archive/readme.md)；正式门槛：[验收清单](acceptance.md)。

本页只汇总有实际证据的结果；本轮 R0 的验证范围单列于顶部，历史 `bun test` 无匹配文件、退出 1 的运行不计为通过。
