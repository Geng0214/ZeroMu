# 零幕多语言

[返回项目首页](../../README.md) · [文档目录](../../docs/readme.md) · [开发与扩展指南](../../docs/development.md)

语言字典集中在 `src/locales/`，共 3 种语言：简体中文、繁体中文（`zhTw.json`）和英语（`en.json`）。`zhCn.json` 是抽取的中文源文案，其他语言使用同一消息键。原先随上游保留的 18 份部分译版已删除，语言选择不再列出它们。

## 使用

Web 设置和首次引导复用 `languageSelect.vue`：设置页直接展示语言卡片，首次引导通过按钮弹出同一组卡片。卡片使用本地 SVG 国旗和原生语言名，支持方向键、Home/End 选择。首次默认跟随 `navigator.languages`；手动选择保存在现有 `settings.ui.language`，不会覆盖主题、模型或其他设置。选择“跟随系统”后继续监听系统语言变化。中文按 Hans/Hant 区分简繁；不支持的系统语言回退英语。

语言卡片使用本地 SVG 国旗：简体中文与繁体中文共用 `cn`，英语使用 `us`，均为 [flag-icons 7.3.2](https://github.com/lipis/flag-icons/tree/7.3.2/flags/4x3) 的现成 4:3 资源，仅将根元素包装为本地 `languageFlags.svg` 的 symbol，保留原始路径、定义、比例和 MIT 授权声明，运行时不请求 CDN。图集里仍留有语言收缩前的其他国旗 symbol，当前没有任何组件引用，修改图案时应更新对应上游资源，不再手绘。

`normalizeLocale` 只识别中文与英语：中文按 `maximize()` 的 Hans/Hant 区分简繁，其他语言返回空；`detectLocale` 按系统语言列表逐项尝试，全部不匹配时回退英语。保存的语言值统一收敛为 `zh-CN`、`zh-TW`、`en` 三者之一。

Element Plus 使用 `src/elementPlus/` 中的 3 份完整语言 JSON（`zhCn`、`zhTw`、`en`），通过 `@toonflow/i18n/elementPlus` 接入全局 ConfigProvider；分页、日期、上传、筛选及无障碍提示随语言即时更新，不再因官方语言包缺失而回退英语。日期格式和星期名称使用 Web 已注册的 Day.js 语言包（`zh-cn`、`zh-tw`，英语为默认值）。TDesign 缺少的语言仍使用英语基底，聊天控件由应用字典补齐。

Web 静态文本和明确的展示属性由 `@toonflow/i18n/vite` 在 Vue 编译前转换，业务源码继续写中文。转换仅作用于 `apps/web/src`；编译器只处理已知显示位置，不遍历 DOM，不调用在线翻译，不关闭 Vue 静态优化，也不通过重新挂载页面切换语言。

动态文案可以使用原生 JavaScript 标签模板，无需 Babel 宏：

```ts
import { t, msg, translate } from "@toonflow/i18n/vue";

// 操作发生时显示当前语言。
ElMessage.success(t`文件 ${fileName} 已保存`);

// 配置保存消息描述，显示时翻译；参数会在创建描述时取值。
const saveLabel = msg`保存`;
const label = computed(() => translate(saveLabel));

// 动态参数在响应式作用域内求值。
const countLabel = computed(() => t`已选择 ${selectedCount.value} 个节点`);
```

`msg` 保留模板与参数，`t` 立即翻译。Vue 入口中的翻译函数读取响应式语言；模块初始化或 setup 中一次性得到的普通字符串不会自动更新。参数原样插入，不被当成新模板解析；花括号与引号由标签模板转义。需要复数时，译文可使用 ICU MessageFormat 的 `plural`，不要把句子拆开拼接。

后端使用 `apps/server/src/lib/i18n.ts` 的请求上下文。`success/error` 兼容旧中文字符串和消息描述；动态错误使用该模块的 `t`。FFmpeg 服务端错误可用 `@toonflow/i18n/errors` 的 `messageError`，传入 `msg` 标签模板生成的描述，保存原文和参数，到系统错误出口再翻译。后端不要调用 core 的 `setLocale` 切换全局语言。

语言来源按每个请求的 `Accept-Language`（含 q 权重）隔离；无支持的请求语言时使用保存的应用语言或系统语言。Zod 使用一次注册、按请求读取的语言分派器。SSE、MCP 和 FFmpeg 仅处理已识别的系统错误，模型正文、工具成功结果、供应商未知错误、用户内容和日志详情保持原样。

供应商、tools、nodes 子包和节点脚手架不接入多语言，也不参与文案抽取。插件名称和插件自身文案使用原值；Web 中的插件管理菜单、安装操作和配置校验提示仍属于应用界面。节点构建和宿主之间不提供语言运行时接口。

## 更新文案

在仓库根目录执行：

```sh
bun run --cwd packages/i18n extract
```

此命令只更新中文源字典和 `src/messageSources.json`（消息来源索引），不会覆盖其他语言的人工译文。补齐 `zhTw.json` 与 `en.json` 中新增的键，保留 `{0}` 等参数；变更中文原文后要同步调整译文。相同中文需要不同语义时，应明确拆分消息，不能通过翻译后的文字判断业务状态。

Element Plus JSON 独立于应用文案抽取维护，基于 2.14.5 的完整 142 项组件文案，保留上游 MIT 授权于 `src/elementPlus/license.txt`。升级 Element Plus 时对照其英语包核对所有键与数组结构，再补齐 3 份 JSON。组件模板保留 `{total}`、`{pager}`、`{column}` 等原始命名参数，不使用应用字典的 ICU 语法；`name` 必须匹配已注册的 Day.js 语言名。类型检查会检查语言覆盖及相对于本地英语包的结构，但不能代替与升级后上游的核对或译文校对。

校对时沿来源索引追到按钮事件、状态分支和接口实际行为，确认操作对象、影响范围及完成条件。例如收藏分类与“添加收藏”是不同语义，关闭弹窗与“不使用高亮颜色”也应分别翻译；音频裁剪区间、表格行、版本说明和消费金额须按所在功能理解。

未支持的显示代码应在显示边界显式调用 `translate/t`，不要扩大规则到任意 `message`、`label` 或所有中文字符串。`data`、`inputs`、`outputs` 等用户数据不属于自动翻译范围。已有 `[aria-label="中文"]` 逻辑定位应改为稳定的 `data-*` 标识。

字典随应用打包，运行时不依赖翻译服务。简体中文是完整源文案（3218 条）；`en.json` 与 `zhTw.json` 各 1377 条，相对源文案缺 1930 条，缺译条目在界面回落简体中文原文，因此这两种语言的覆盖并不完整。另有 89 条译文键无法由 `bun run extract` 的扫描面追到来源，其中包含节点与工具包里静态提取看不到的模板文案，不能按“孤儿键”批量删除，需逐条确认后再清理，并对术语、否定条件、操作对象、数字和模板参数进行复核；这不等同于各语言母语人员的出版级审校。供应商、tools、nodes 子包、第三方网站与安装器不在本次翻译范围。

本次验证过程见 [回归记录](./regression.md)。
