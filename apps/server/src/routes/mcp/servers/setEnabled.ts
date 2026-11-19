import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { error, success } from "@/lib/responseFormat";

export default Router().post("/", validateFields({ id: z.uuid(), enabled: z.boolean(), revision: z.string().min(1).max(128) }), async (req, res) => {
  if (!u.workspace.isLocalWorkspaceRequest(req)) return res.status(403).json(error("请在桌面端或服务器本机管理 MCP", null, 403));
  res.set("Cache-Control", "no-store").json(success(await u.mcpServers.setMcpServerEnabled(req.body.id, req.body.enabled, req.body.revision)));
});
