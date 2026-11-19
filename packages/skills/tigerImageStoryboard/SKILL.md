---
name: tigerImageStoryboard
description: "把一个镜头或一段剧本变成按顺序排列的分镜拼图，检查构图、节奏和角色连续性。"
disable-model-invocation: false
license: AGPL-3.0
metadata:
  userSelectable: true
  displayName: "制作分镜拼图"
  author: "Tigerowo"
  version: "1.0.0"
  github: https://github.com/tigerowo/infinite-canvas
---

# 制作分镜拼图

- 读取 [拼图模板与核对清单](guide.md)。按实际剧情组织每格，一般从 2×2 开始，已指定布局时沿用用户要求。
- 核对剧本原文、画面比例、实际参考图与主体身份。交付可以直接填入图像生成节点的完整提示词。
- 需要上画布时，查询 ZeroMu 的实际节点与参考连线，按当前引用顺序绑定素材。资料中原宿主的节点名与操作只用于理解工作流程。
- 用户明确要求生成图片时，按本轮工具要求核对模型、规格与数量并取得授权。

来源：infinite-canvas-tigerowo/web/src/app/(user)/canvas/agent/skills/image-storyboard.ts；许可：AGPL-3.0，详见 [许可文件](license.txt)。移植日期：2026-11-14；变更包括入口、文件命名、内部链接和宿主操作适配。
