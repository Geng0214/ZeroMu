---
name: h3PromptWriting
description: "为 MiniMax H3 的文生视频、图生视频、首尾帧或参考素材模式编写提示词。"
disable-model-invocation: false
license: AGPL-3.0
metadata:
  userSelectable: true
  displayName: "编写 MiniMax H3 视频提示词"
  author: "Tigerowo"
  version: "1.0.0"
  github: https://github.com/tigerowo/infinite-canvas
---

# 编写 MiniMax H3 视频提示词

- 读取 [模式与提示词模板](guide.md)，按实际渠道支持的模式选择写法。以用户提供的参考素材、镜头内容和所选模式为准。
- 保留已有剧情、对白和动作顺序，明确每段的主体、运动、镜头和声音。只为明确选用 MiniMax H3 的任务使用本技能。
- 需要放进节点时使用 ZeroMu 实际的参数和引用顺序。用户明确要求生成时，先按本轮工具要求核对模型、规格与数量并取得授权。

来源：infinite-canvas-tigerowo/service/skills/h3-prompt-writing/SKILL.md；许可：AGPL-3.0，详见 [许可文件](license.txt)。移植日期：2026-11-14；变更包括入口、文件命名、内部链接和宿主操作适配。
