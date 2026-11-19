import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { error, success } from "@/lib/responseFormat";

export default Router().post("/", validateFields({ server: u.mcpServers.mcpServerSchema, revision: z.string().max(128).optional() }), async (req, res) => {
  if (!u.workspace.isLocalWorkspaceRequest(req)) return res.status(403).json(error("请在桌面端或服务器本机测试 MCP", null, 403));
  const controller = new AbortController();
  const close = () => controller.abort();
  res.once("close", close);
  req.once("aborted", close);
  try {
    const result = await u.mcpServers.testMcpServer(req.body.server, req.body.revision, controller.signal);
    if (!controller.signal.aborted) res.set("Cache-Control", "no-store").json(success(result, "MCP 连接成功"));
  } finally {
    res.off("close", close);
    req.off("aborted", close);
  }
});
