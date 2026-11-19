import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { error, success } from "@/lib/responseFormat";

export default Router().put("/", validateFields({ server: u.mcpServers.mcpServerSchema, revision: z.string().max(128).optional() }), async (req, res) => {
  if (!u.workspace.isLocalWorkspaceRequest(req)) return res.status(403).json(error("请在桌面端或服务器本机管理 MCP", null, 403));
  res.set("Cache-Control", "no-store").json(success(await u.mcpServers.saveMcpServer(req.body.server, req.body.revision), "MCP 配置已保存"));
});
