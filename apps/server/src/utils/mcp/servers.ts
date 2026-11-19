import { createHash, randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { connectMcpServer, getMcpError, mcpServerSchema } from "@toonflow/mcp/client";
import type { McpServerConfig, SavedMcpServer } from "@toonflow/mcp/client";
import conf, { getCredentialRevision } from "@/utils/conf";

export { mcpServerSchema };

type Connection = Awaited<ReturnType<typeof connectMcpServer>>;
type ActiveConnection = { id: string; revision: string; controller: AbortController; pending: Promise<Connection> };
const connections = new Set<ActiveConnection>();
const serverStates = new Map<string, { toolCount?: number; loadError?: string }>();

function serverRevision(server: SavedMcpServer) {
  return getCredentialRevision(Object.fromEntries(Object.entries(server).sort(([left], [right]) => left.localeCompare(right))));
}

function publicServer(server: SavedMcpServer) {
  const secrets = server.transport === "stdio" ? server.env : server.headers;
  const { env: _env, headers: _headers, query: _query, ...visible } = server as SavedMcpServer & { env?: unknown; headers?: unknown; query?: unknown };
  return {
    ...visible, revision: serverRevision(server),
    secretNames: Object.keys(secrets ?? {}),
    queryConfigured: server.transport !== "stdio" && !!server.query,
    secretsUnavailable: Object.values(secrets ?? {}).some(value => typeof value !== "string") || server.transport !== "stdio" && server.query !== undefined && typeof server.query !== "string",
    status: !server.enabled ? "disabled" : serverStates.get(server.id)?.loadError ? "error" : [...connections].some(entry => entry.id === server.id) ? "connected" : "idle",
    ...(server.enabled ? serverStates.get(server.id) : {}),
  };
}

export function listMcpServers() {
  return conf.get("mcpServers", []).map(publicServer);
}

function currentServer(id: string, revision?: string) {
  const server = conf.get("mcpServers", []).find(item => item.id === id);
  if (!server) throw Object.assign(new Error("MCP 配置不存在，请刷新后重试"), { status: 404 });
  if (revision !== serverRevision(server)) throw Object.assign(new Error("MCP 配置已改变，请刷新后重试"), { status: 409 });
  return server;
}

function resolveServer(input: McpServerConfig, revision?: string) {
  const server = mcpServerSchema.parse(input);
  const previous = server.id ? currentServer(server.id, revision) : undefined;
  if (server.transport !== "stdio") {
    const url = new URL(server.url);
    if (url.search) {
      if (server.query !== undefined) throw Object.assign(new Error("地址和查询参数不能同时填写查询内容"), { status: 400 });
      server.query = url.search;
      url.search = "";
      server.url = url.href;
    }
    if (server.query === undefined && previous && previous.transport !== "stdio") {
      if (previous.query && (server.transport !== previous.transport || server.url !== previous.url)) throw Object.assign(new Error("服务地址或连接方式已改变，请重新填写查询参数，或勾选清除"), { status: 400 });
      server.query = previous.query;
    }
  }
  if (server.transport === "stdio") {
    if (server.cwd && !isAbsolute(server.cwd)) throw Object.assign(new Error("MCP 工作目录必须是绝对路径"), { status: 400 });
    if (server.env === undefined && previous?.transport === "stdio") {
      if (Object.keys(previous.env ?? {}).length && (server.command !== previous.command || JSON.stringify(server.args ?? []) !== JSON.stringify(previous.args ?? []) || (server.cwd ?? "") !== (previous.cwd ?? ""))) {
        throw Object.assign(new Error("启动命令、参数或目录已改变，请重新填写环境变量，或输入 {} 清除"), { status: 400 });
      }
      server.env = previous.env;
    }
  } else if (server.headers === undefined && previous && previous.transport !== "stdio") {
    if (Object.keys(previous.headers ?? {}).length && (server.transport !== previous.transport || server.url !== previous.url)) {
      throw Object.assign(new Error("服务地址或连接方式已改变，请重新填写请求头，或输入 {} 清除"), { status: 400 });
    }
    server.headers = previous.headers;
  }
  const validated = mcpServerSchema.safeParse(server);
  if (!validated.success) throw Object.assign(new Error("保存的 MCP 凭据不可用，请重新填写环境变量或请求头"), { status: 400 });
  return validated.data;
}

async function closeServer(id: string) {
  const active = [...connections].filter(entry => entry.id === id);
  for (const entry of active) { connections.delete(entry); entry.controller.abort(); }
  await Promise.allSettled(active.map(async entry => (await entry.pending).close()));
  serverStates.delete(id);
}

export async function saveMcpServer(input: McpServerConfig, revision?: string) {
  const parsed = resolveServer(input, revision);
  const servers = conf.get("mcpServers", []);
  const index = parsed.id ? servers.findIndex(server => server.id === parsed.id) : -1;
  if (index < 0 && servers.length >= 128) throw Object.assign(new Error("最多添加 128 个 MCP 服务"), { status: 400 });
  const server: SavedMcpServer = { ...parsed, id: parsed.id ?? randomUUID() };
  if (index < 0) servers.push(server); else servers[index] = server;
  conf.set("mcpServers", servers);
  await closeServer(server.id);
  return publicServer(server);
}

export async function setMcpServerEnabled(id: string, enabled: boolean, revision: string) {
  const current = currentServer(id, revision);
  if (enabled && !mcpServerSchema.safeParse(current).success) throw Object.assign(new Error("MCP 凭据不可用，请重新编辑后启用"), { status: 400 });
  const server = { ...current, enabled };
  conf.set("mcpServers", conf.get("mcpServers", []).map(item => item.id === id ? server : item));
  await closeServer(id);
  return publicServer(server);
}

export async function removeMcpServer(id: string, revision: string) {
  currentServer(id, revision);
  conf.set("mcpServers", conf.get("mcpServers", []).filter(server => server.id !== id));
  await closeServer(id);
}

async function openConnection(server: SavedMcpServer, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const connectionSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const entry: ActiveConnection = { id: server.id, revision: serverRevision(server), controller, pending: connectMcpServer(server, connectionSignal) };
  connections.add(entry);
  try {
    const connection = await entry.pending;
    connection.client.onclose = () => {
      connections.delete(entry);
      if (!connectionSignal.aborted) serverStates.set(server.id, { loadError: "MCP 连接已断开，请重新发送消息以加载工具" });
    };
    return { ...connection, signal: connectionSignal, close: async () => {
      connections.delete(entry);
      controller.abort();
      await connection.close();
    } };
  } catch (error) { connections.delete(entry); throw error; }
}

async function readTools(connection: Connection, signal?: AbortSignal) {
  const tools = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  if (!connection.client.getServerCapabilities()?.tools) return [];
  do {
    const result = await connection.client.listTools(cursor ? { cursor } : undefined, { signal, timeout: 15_000, cacheMode: "refresh" });
    tools.push(...result.tools);
    cursor = result.nextCursor;
    if (tools.length > 2048 || cursor && seen.has(cursor)) throw new Error("MCP 工具列表过大或分页无效");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return tools;
}

export async function testMcpServer(input: McpServerConfig, revision?: string, signal?: AbortSignal) {
  const server = resolveServer(input, revision);
  let connection: Connection | undefined;
  try {
    connection = await connectMcpServer(server, signal);
    const tools = await readTools(connection, signal);
    return { serverName: connection.client.getServerVersion()?.name, tools: tools.map(tool => ({ name: tool.name, description: tool.description ?? "" })) };
  } catch (error) {
    throw Object.assign(new Error(getMcpError(error, server)), { status: 400 });
  } finally { await connection?.close().catch(() => {}); }
}

function toolName(id: string, name: string) {
  return `mcp_${name.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 32)}_${createHash("sha256").update(`${id}\0${name}`).digest("hex").slice(0, 16)}`;
}

export async function createMcpAgentTools(signal?: AbortSignal) {
  // ACT: 连接随现有 AgentTools.dispose 结束；不另设长期连接池，避免停用后残留子进程。
  const opened: Awaited<ReturnType<typeof openConnection>>[] = [];
  const dispose = async () => { await Promise.allSettled(opened.map(connection => connection.close())); };
  try {
    const groups = await Promise.all(conf.get("mcpServers", []).filter(server => server.enabled).map(async stored => {
      const parsed = mcpServerSchema.safeParse(stored);
      const server = parsed.success ? { ...parsed.data, id: stored.id } : undefined;
      let connection: Awaited<ReturnType<typeof openConnection>> | undefined;
      try {
        if (!server) throw new Error("MCP 配置或凭据不可用，请在设置中重新编辑");
        connection = await openConnection(server, signal);
        opened.push(connection);
        const definitions = await readTools(connection, connection.signal);
        const active = connection;
        serverStates.set(server.id, { toolCount: definitions.length });
        return definitions.map((definition): ToolDefinition => ({
          name: toolName(server.id, definition.name),
          label: `${server.name} · ${definition.title ?? definition.name}`,
          description: `[MCP: ${server.name}] ${definition.description ?? definition.name}`,
          parameters: definition.inputSchema,
          async execute(_id, args, callSignal) {
            const requestSignal = callSignal ? AbortSignal.any([callSignal, active.signal]) : active.signal;
            requestSignal.throwIfAborted();
            const current = conf.get("mcpServers", []).find(item => item.id === server.id);
            if (!current?.enabled || serverRevision(current) !== serverRevision(server)) throw new Error("MCP 配置已改变，请重新发送消息以加载工具");
            try {
              const result = await active.client.callTool({ name: definition.name, arguments: args as Record<string, unknown> }, { signal: requestSignal, timeout: 30 * 60_000 });
              const content = result.content.map(part => part.type === "text" ? { type: "text" as const, text: part.text }
                : part.type === "image" ? { type: "image" as const, data: part.data, mimeType: part.mimeType }
                  : { type: "text" as const, text: JSON.stringify(part) });
              if (result.isError) throw new Error(content.filter(part => part.type === "text").map(part => part.text).join("\n") || "MCP 工具执行失败");
              if (!content.length && result.structuredContent !== undefined) content.push({ type: "text", text: JSON.stringify(result.structuredContent) });
              return { content, details: { serverId: server.id, toolName: definition.name, structuredContent: result.structuredContent } };
            } catch (error) { throw new Error(getMcpError(error, server)); }
          },
        }));
      } catch (error) {
        await connection?.close().catch(() => {});
        if (signal?.aborted) return [];
        const loadError = server ? getMcpError(error, server) : "MCP 配置或凭据不可用，请在设置中重新编辑";
        serverStates.set(stored.id, { loadError });
        return [{
          name: toolName(stored.id, "connectionError"), label: `${stored.name} · 连接失败`,
          description: `MCP ${stored.name} 无法连接：${loadError}。请告知用户在 MCP 设置的外部工具中检查此服务。`,
          parameters: { type: "object", properties: {}, additionalProperties: false },
          async execute() { throw new Error(loadError); },
        } satisfies ToolDefinition];
      }
    }));
    signal?.throwIfAborted();
    return { tools: groups.flat(), dispose };
  } catch (error) { await dispose(); throw error; }
}

conf.onDidChange("mcpServers", next => {
  for (const entry of connections) {
    const current = next?.find(server => server.id === entry.id);
    if (!current?.enabled || serverRevision(current) !== entry.revision) void closeServer(entry.id);
  }
});
