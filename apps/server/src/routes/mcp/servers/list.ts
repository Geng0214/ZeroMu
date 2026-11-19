import { Router } from "express";
import u from "@/utils";
import { success } from "@/lib/responseFormat";

export default Router().get("/", (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const canManage = u.workspace.isLocalWorkspaceRequest(req);
  const servers = u.mcpServers.listMcpServers();
  res.set("Cache-Control", "no-store").json(success({
    servers: canManage ? servers : servers.map(({ id, name, transport, enabled, status, toolCount }) => ({ id, name, transport, enabled, status, toolCount })),
    canManage,
  }));
});
