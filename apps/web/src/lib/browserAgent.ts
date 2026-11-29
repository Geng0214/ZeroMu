import { canvasOperations } from "@toonflow/tool-canvas/runtime";
import type { CanvasContext } from "@toonflow/tool-canvas/runtime";
import type { AgentEvent, AgentMention } from "@toonflow/server/agent/types";
import type { AgentAttachment, AgentConversation, AgentHistory, AgentMessage } from "@/components/agent/types";
import { browserSkillPrompt } from "./browserSkills";
import { createLocalDirectories, listLocalFiles, readLocalFile, readLocalJson, storageError, writeLocalJson } from "./browserStorage";

export const browserAgentModel = { value: JSON.stringify(["agnes", "agnes-2.5-flash"]), providerId: "agnes", modelId: "agnes-2.5-flash", label: "Agnes 2.5 Flash", contextWindow: 12000, maxOutputTokens: 1000 };
const folder = "data/agent";
const supportedActions = new Set(["getCanvas", "findCanvasNodes", "getCanvasNodes", "getCanvasEdges", "addNode", "moveNodes", "renameNodes", "connectNodes", "arrangeCanvas", "fitCanvas"]);
const tools = canvasOperations.filter(tool => supportedActions.has(tool.name));
type TurnInput = { directory: string; prompt: string; attachments?: Omit<AgentAttachment, "file">[]; mentions?: AgentMention[]; sessionFile?: string; resendFrom?: string };
type TurnMessage = { role: "user" | "system" | "assistant" | "tool"; content: string; tool_call_id?: string;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] };

function checkedFile(file: string) {
  if (!/^data\/agent\/[a-f\d-]{36}\.json$/i.test(file)) throw storageError(400, "本地对话编号无效");
  return file;
}

export async function browserConversation(directory: string, file: string) {
  return readLocalJson<AgentConversation>(directory, checkedFile(file));
}

export async function browserAgentHistory(directory: string): Promise<AgentHistory[]> {
  await createLocalDirectories(directory, ["data", folder]);
  const items = await listLocalFiles(directory, folder);
  const conversations = await Promise.all(items.filter(item => /^data\/agent\/[a-f\d-]{36}\.json$/i.test(item.path))
    .map(async item => {
      const data = await readLocalFile(directory, item.path);
      const conversation = JSON.parse(await data.blob.text()) as AgentConversation;
      return { file: item.path, name: conversation.name, modified: new Date(data.mtime).toISOString(), messageCount: conversation.messages.length };
    }));
  return conversations.sort((left, right) => right.modified.localeCompare(left.modified));
}

export async function renameBrowserConversation(directory: string, file: string, name: string) {
  const current = await browserConversation(directory, file);
  const value = name.trim().slice(0, 120);
  if (!value) throw storageError(400, "请输入对话名称");
  await writeLocalJson(directory, file, { ...current.value, name: value }, false, current.hash);
  return { name: value };
}

export async function removeBrowserMessage(directory: string, file: string, id: string, replyOnly: boolean) {
  const current = await browserConversation(directory, file);
  const target = current.value.messages.find(item => replyOnly ? item.replyTo === id : item.entryId === id);
  if (!target) throw storageError(404, "找不到此对话消息");
  current.value.messages = current.value.messages.filter(item => item !== target && (replyOnly || item.replyTo !== id));
  await writeLocalJson(directory, file, current.value, false, current.hash);
  return current.value;
}

export function startBrowserAgent(input: TurnInput, canvas: CanvasContext | undefined, signal: AbortSignal): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: AgentEvent) => controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      let file = input.sessionFile;
      try {
        signal.throwIfAborted();
        await createLocalDirectories(input.directory, ["data", folder]);
        let conversation: AgentConversation;
        let originalHash: string | undefined;
        if (file) {
          const existing = await browserConversation(input.directory, file);
          originalHash = existing.hash;
          conversation = existing.value;
        } else {
          file = folder + "/" + crypto.randomUUID() + ".json";
          conversation = { file, name: (input.prompt.trim() || "新对话").slice(0, 80), messages: [],
            providerId: browserAgentModel.providerId, modelId: browserAgentModel.modelId };
        }
        if (input.resendFrom) {
          const index = conversation.messages.findIndex(item => item.entryId === input.resendFrom && item.role === "user");
          if (index < 0) throw new Error("找不到要重发的消息");
          conversation.messages.splice(index);
        }
        const id = crypto.randomUUID();
        const user: AgentMessage = { id, entryId: id, role: "user", content: input.prompt, attachments: input.attachments, mentions: input.mentions };
        conversation.messages.push(user);
        await writeLocalJson(input.directory, file, conversation, !originalHash, originalHash);
        emit({ type: "session", file });
        emit({ type: "userMessage", id, content: input.prompt, attachments: input.attachments, mentions: input.mentions });

        const messages: TurnMessage[] = [{ role: "system", content: "你是零幕的创作 Agent。用用户的语言协作。仅在用户要求时修改当前画布。只调用提供的画布工具，不猜测节点类型，不声称完成了实际未执行的操作。" }];
        for (const item of conversation.messages.slice(-7)) messages.push({ role: item.role, content: item.content.slice(0, 4000) });
        const extras: string[] = [];
        const selectedSkill = await browserSkillPrompt(input.directory, input.prompt);
        if (selectedSkill) extras.push("用户选择的技能：\n" + selectedSkill);
        for (const item of (input.attachments ?? []).slice(0, 4)) {
          if (!item.mimeType?.startsWith("text/") && !/\.(txt|md|json)$/i.test(item.name)) continue;
          const source = await readLocalFile(input.directory, item.path);
          extras.push(item.name + "\n" + await source.blob.slice(0, 1600).text());
        }
        for (const item of (input.mentions ?? []).slice(0, 4)) {
          if (typeof item.value === "string" && !/^(blob:|data:)/i.test(item.value)) extras.push(item.label + "\n" + item.value.slice(0, 1000));
        }
        if (extras.length) {
          const message = messages.at(-1)!;
          message.content = [message.content, ...extras].join("\n\n").slice(0, 7500);
        }
        const descriptors = canvas ? tools.map(tool => ({
          type: "function", function: { name: tool.name, description: tool.description.slice(0, 320), parameters: tool.parameters.toJSONSchema({ io: "input" }) },
        })) : [];
        const parts: NonNullable<AgentMessage["parts"]> = [];
        let replyText = "";
        for (let round = 0; round < 4; round++) {
          signal.throwIfAborted();
          const response = await fetch("/api/browserAgent/turn", {
            method: "POST", headers: { "Content-Type": "application/json" }, credentials: "omit", signal,
            body: JSON.stringify({ messages: [messages[0], ...messages.slice(round ? -12 : -5).filter(item => item.role !== "system")], tools: round === 3 ? [] : descriptors }),
          });
          const data = await response.json().catch(() => null) as { text?: string; message?: string; calls?: { id: string; name: string; args: string }[] } | null;
          if (!response.ok || !data) throw new Error(data?.message || "创作 Agent 暂时不可用");
          const text = data.text ?? "";
          if (text) {
            const blockId = crypto.randomUUID();
            replyText += (replyText ? "\n\n" : "") + text;
            parts.push({ id: blockId, type: "text", content: text });
            emit({ type: "text", blockId, content: text, done: true });
          }
          if (!data.calls?.length || !canvas || round === 3) break;
          messages.push({ role: "assistant", content: text.slice(0, 2000), tool_calls: data.calls.map(call => ({
            id: call.id, type: "function", function: { name: call.name, arguments: call.args },
          })) });
          for (const call of data.calls) {
            const tool = tools.find(item => item.name === call.name);
            let result: string;
            try {
              if (!tool) throw new Error("网页 Agent 未启用此画布操作");
              const args = JSON.parse(call.args);
              if (!tool.parameters.safeParse(args).success) throw new Error("画布操作参数无效");
              emit({ type: "tool", blockId: call.id, tool: { id: call.id, name: call.name, args, status: "running" } });
              result = JSON.stringify(await canvas.call({ name: call.name, args }, signal) ?? null).slice(0, 1000);
              const item = { id: call.id, name: call.name, args, status: "success" as const, result };
              parts.push({ id: call.id, type: "tool", tool: item });
              emit({ type: "tool", blockId: call.id, tool: item });
            } catch (error) {
              result = (error as Error).message || "画布操作没有完成";
              const item = { id: call.id, name: call.name, status: "error" as const, result };
              parts.push({ id: call.id, type: "tool", tool: item });
              emit({ type: "tool", blockId: call.id, tool: item });
            }
            messages.push({ role: "tool", tool_call_id: call.id, content: result });
          }
        }
        const current = await browserConversation(input.directory, file);
        current.value.messages.push({ id: crypto.randomUUID(), entryId: crypto.randomUUID(), replyTo: id, role: "assistant", parts, content: replyText });
        await writeLocalJson(input.directory, file, current.value, false, current.hash);
        emit({ type: "done" });
      } catch (error) {
        emit({ type: "error", message: signal.aborted ? "已停止生成" : (error as Error).message || "创作 Agent 请求失败" });
      } finally { controller.close(); }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } });
}

export async function browserTextRequest(request: Request) {
  const { context } = await request.json() as { context?: { systemPrompt?: string; messages?: { role: string; content: string | { type: string; text?: string }[] }[] } };
  const messages: TurnMessage[] = (context?.messages ?? []).slice(-6).flatMap(item => {
    if (item.role !== "user" && item.role !== "assistant") return [];
    const content = typeof item.content === "string" ? item.content : item.content.filter(part => part.type === "text").map(part => part.text || "").join("\n");
    return [{ role: item.role, content: content.slice(0, 4000) }];
  });
  if (context?.systemPrompt) messages.unshift({ role: "system", content: context.systemPrompt.slice(0, 3000) });
  if (!messages.some(item => item.role === "user" && item.content.trim())) return Response.json({ message: "请输入生成文本" }, { status: 400 });
  const response = await fetch("/api/browserAgent/turn", { method: "POST", credentials: "omit",
    signal: request.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages, tools: [] }) });
  if (!response.ok) return response;
  const { text } = await response.json() as { text: string };
  const message = { role: "assistant", content: [{ type: "text", text }], api: "openai-completions", provider: "agnes", model: browserAgentModel.modelId,
    timestamp: Date.now(), stopReason: "stop", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  return new Response([ { type: "text", delta: text }, { type: "done", message } ].map(item => "data: " + JSON.stringify(item) + "\n\n").join(""),
    { headers: { "Content-Type": "text/event-stream" } });
}
