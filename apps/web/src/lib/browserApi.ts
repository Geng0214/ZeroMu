import axios, { AxiosError, AxiosHeaders } from "axios";
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from "axios";
import type { NodeMediaPreview } from "@toonflow/nodes-scaffold/workspaceFiles";
import { browserEditContext, createBrowserProduction, getBrowserProduction, updateBrowserProduction } from "./browserProduction";
import { browserAgentHistory, browserAgentModel, browserConversation, browserTextRequest, removeBrowserMessage, renameBrowserConversation } from "./browserAgent";
import { browserAssets, browserAssetSource } from "./browserAssets";
import { browserSkillAction, browserSkillList } from "./browserSkills";
import { browserMediaRequest, listBrowserTasks } from "./browserMedia";
import { cancelBrowserExport, listBrowserExports, startBrowserExport } from "./browserExport";
import { activateBrowserFolder, activeBrowserFolder, browserPreferences, createLocalDirectories, listLocalFiles, localPath, mkdirLocal, readLocalFile, readLocalJson,
  removeLocal, renameLocal, storageError, writeLocalFile, writeLocalJson } from "./browserStorage";

type WorkspaceProject = { directory: string; name: string; projectId: string; layout: "organized"; lastOpenedAt: number };
const projectFolders = ["canvases", "assets", "assets/library", "assets/studio", "data", "data/history", "data/agent", "data/skills", "data/trash"];

async function readOptional<T>(directory: string, path: string, fallback: T) {
  try { return await readLocalJson<T>(directory, path); }
  catch (error) {
    if ((error as { status?: number }).status === 404) return { value: fallback, hash: undefined };
    throw error;
  }
}

async function openDirectory(directory: string): Promise<WorkspaceProject> {
  const path = "data/layout.json";
  const saved = await readOptional<{ zeromuProjectLayout: number; projectId?: string } | null>(directory, path, null);
  if (saved.value && saved.value.zeromuProjectLayout !== 5) throw storageError(409, "此目录使用旧版零幕格式，请先用桌面版转换，或导入画布文件");
  await createLocalDirectories(directory, projectFolders);
  const projectId = saved.value?.projectId ?? directory.split("/").at(-2)!;
  if (!saved.value) {
    try { await writeLocalJson(directory, path, { zeromuProjectLayout: 5, projectId }, true); }
    catch (error) {
      if ((error as { code?: string }).code === "EEXIST") return openDirectory(directory);
      throw error;
    }
  }
  return { directory, projectId, name: directory.split("/").at(-1)!, layout: "organized", lastOpenedAt: Date.now() };
}

async function workspaceState(chosen?: string) {
  const directory = chosen || await activeBrowserFolder();
  if (!directory) return { workspace: null, project: null, projects: [], issues: [] };
  const project = await openDirectory(directory);
  if (chosen) await activateBrowserFolder(directory);
  return { workspace: { directory, workspaceId: project.projectId, name: project.name }, project, projects: [project], issues: [] };
}

function input(config: InternalAxiosRequestConfig) {
  if (typeof config.data === "string" && String(config.headers.getContentType() ?? "").includes("json")) {
    return JSON.parse(config.data) as Record<string, unknown>;
  }
  return config.data && typeof config.data === "object" && !(config.data instanceof Blob) ? config.data as Record<string, unknown> : {};
}

const string = (value: unknown, fallback = "") => typeof value === "string" ? value : fallback;
const payload = (data: unknown) => ({ code: 200, data, message: "成功" });

async function returnFile(request: URL, config: InternalAxiosRequestConfig, directory: string, path: string) {
  const file = await readLocalFile(directory, path);
  const headers = new AxiosHeaders({
    "x-toonflow-mtime": String(file.mtime), "last-modified": new Date(file.mtime).toUTCString(),
    etag: '"' + file.hash + '"', "content-type": file.blob.type || "application/octet-stream",
  });
  let status = 200;
  let blob: Blob = file.blob;
  const range = config.headers.get("Range");
  if (range) {
    const match = /^bytes=(\d+)-(\d+)$/.exec(String(range));
    const start = Number(match?.[1]);
    const end = Math.min(Number(match?.[2]), blob.size - 1);
    if (!match || start >= blob.size || end < start) throw storageError(416, "读取范围超出本地文件");
    status = 206;
    headers.set("content-range", "bytes " + start + "-" + end + "/" + blob.size);
    blob = blob.slice(start, end + 1, blob.type);
  }
  const data = config.responseType === "blob" ? blob
    : config.responseType === "arraybuffer" ? await blob.arrayBuffer() : await blob.text();
  return { data, status, statusText: request.pathname, headers, config } satisfies AxiosResponse;
}

const previews = new Map<string, { url: string; hash: string }>();
async function previewLocal(directory: string, path: string, mime: string) {
  const file = await readLocalFile(directory, path);
  const type = mime || file.blob.type;
  const key = localPath(directory, path) + "|" + type;
  const previous = previews.get(key);
  if (previous?.hash === file.hash) return previous.url;
  if (previous) URL.revokeObjectURL(previous.url);
  if (previews.size >= 256) {
    const oldest = previews.entries().next().value;
    if (oldest) { URL.revokeObjectURL(oldest[1].url); previews.delete(oldest[0]); }
  }
  const url = URL.createObjectURL(file.blob.slice(0, file.blob.size, type));
  previews.set(key, { url, hash: file.hash });
  return url;
}

async function localResponse(url: URL, config: InternalAxiosRequestConfig): Promise<AxiosResponse | undefined> {
  const method = config.method?.toUpperCase() ?? "GET";
  const route = url.pathname;
  const body = input(config);
  const directory = string(body.directory ?? url.searchParams.get("directory"));
  const path = string(body.path ?? url.searchParams.get("path"));
  const reply = (data: unknown): AxiosResponse => ({ data: payload(data), status: 200, statusText: "OK", headers: new AxiosHeaders(), config });

  if (route === "/api/skills/get" && method === "GET") {
    const folder = await activeBrowserFolder();
    const response = reply(await browserSkillList(folder));
    response.headers["x-toonflow-can-manage"] = String(!!folder);
    return response;
  }
  if (route === "/api/agent/skills" && method === "GET") return reply(await browserSkillList(directory || await activeBrowserFolder()));
  if (route.startsWith("/api/skills/")) return reply(await browserSkillAction(url, method, body));
  if (route === "/api/assets/read" && method === "GET") {
    const source = await browserAssetSource(url);
    return returnFile(url, config, source.directory, source.path);
  }
  if (route.startsWith("/api/assets/")) return reply(await browserAssets(url, config, body));

  if (route === "/api/workspace/state" && method === "GET") return reply(await workspaceState());
  if (route === "/api/workspace/select" && method === "POST") return reply(await workspaceState(directory));
  if (route === "/api/workspace/openProject" && method === "POST") return reply((await workspaceState(directory)).project);
  if (route === "/api/production/get" && method === "GET") return reply(await getBrowserProduction(directory));
  if (route === "/api/production/create" && method === "POST") return reply(await createBrowserProduction(directory, string(body.name)));
  if (route === "/api/production/update" && method === "POST") return reply(await updateBrowserProduction(directory, body.expectedRevision, body.operation));
  if (route === "/api/production/edit/context" && method === "GET") return reply(await browserEditContext(directory, string(url.searchParams.get("sequenceId"))));
  if (route === "/api/production/exports/list" && method === "GET") return reply(await listBrowserExports(directory));
  if (route === "/api/production/exports/start" && method === "POST") return reply(await startBrowserExport(directory, string(body.sequenceId), Number(body.expectedRevision), string(body.exportId)));
  if (route === "/api/production/exports/cancel" && method === "POST") return reply(cancelBrowserExport(directory, string(body.exportId)));
  if (route === "/api/agent/list" && method === "GET") return reply(await browserAgentHistory(directory));
  if (route === "/api/agent/get" && method === "GET") return reply((await browserConversation(directory, string(url.searchParams.get("sessionFile")))).value);
  if (route === "/api/agent/rename" && method === "PATCH") return reply(await renameBrowserConversation(directory, string(body.sessionFile), string(body.name)));
  if (route === "/api/agent/message" && method === "DELETE") return reply(await removeBrowserMessage(directory, string(body.sessionFile),
    string(body.replyTo ?? (Array.isArray(body.entryIds) ? body.entryIds[0] : undefined)), typeof body.replyTo === "string"));
  if (route === "/api/ai/media/tasks/list" && method === "GET") return reply(await listBrowserTasks(directory,
    Math.max(0, Number(url.searchParams.get("offset")) || 0), Math.min(100, Number(url.searchParams.get("limit")) || 50)));
  if (route.startsWith("/api/ai/media/tasks/")) {
    const local = await browserMediaRequest(route, new Request(url, { method, body: method === "GET" ? undefined : JSON.stringify(body) }), url);
    if (local) {
      const data = await local.json();
      if (!local.ok) throw storageError(local.status, data.message);
      return reply(data.data);
    }
  }
  if (route === "/api/settings/get" || route === "/api/settings/save") {
    if (method === "GET") return reply(browserPreferences.read());
    if (route === "/api/settings/save" && method === "PUT") {
      return navigator.locks.request("zeroMuBrowserPreferences", () => {
        if (JSON.stringify(browserPreferences.read()) !== JSON.stringify(body.base ?? {})) throw storageError(409, "本地设置已在另一页面修改，请刷新后重试");
        browserPreferences.write(body.settings);
        return reply(body.settings);
      });
    }
  }
  if (!route.startsWith("/api/workspaces/files/")) return;
  const operation = route.split("/").at(-1);
  if (operation === "list" && method === "GET") {
    const entries = await listLocalFiles(directory, path);
    return reply({ directory, empty: !entries.length, entries });
  }
  if (operation === "read" && method === "GET") return returnFile(url, config, directory, path);
  if (operation === "write" && method === "PUT") {
    const blob = config.data instanceof Blob ? config.data : new Blob([config.data]);
    await writeLocalFile(directory, path, blob, url.searchParams.get("exclusive") === "true", url.searchParams.get("expectedHash") ?? undefined);
    return reply(null);
  }
  if (operation === "mkdir" && method === "POST") { await mkdirLocal(directory, path); return reply(null); }
  if (operation === "rename" && method === "POST") { await renameLocal(directory, path, string(body.target)); return reply(null); }
  if (operation === "remove" && method === "DELETE") { await removeLocal(directory, path, body.recursive === true); return reply(null); }
  if (operation === "previewToken" && method === "POST") return reply({ url: await previewLocal(directory, path, string(body.mimeType)) });
  if (operation === "mediaPreview" && method === "POST") {
    const file = await readLocalFile(directory, path);
    const mimeType = string(body.mimeType, file.blob.type);
    const originalUrl = await previewLocal(directory, path, mimeType);
    return reply({ originalUrl, thumbnailUrl: "", width: 0, height: 0, bytes: file.blob.size, duration: 0, mimeType, message: "" } satisfies NodeMediaPreview);
  }
  throw storageError(404, "找不到此本地文件操作");
}

export function installBrowserApi() {
  const networkFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, location.origin);
    if (url.origin === location.origin && url.pathname === "/api/ai/models") {
      return Response.json(payload([{ ...browserAgentModel, providerLabel: "Agnes", protocol: "openai-completions" }]));
    }
    if (url.origin === location.origin && url.pathname === "/api/ai/generate") return browserTextRequest(new Request(input, init));
    if (url.origin === location.origin && url.pathname.startsWith("/api/ai/media/")) {
      const request = new Request(input, init);
      return await browserMediaRequest(url.pathname, request, url) ?? networkFetch(request);
    }
    return networkFetch(input, init);
  }, globalThis.fetch);
  const network = axios.getAdapter(axios.defaults.adapter);
  const adapter: AxiosAdapter = async config => {
    const url = new URL(axios.getUri(config), location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return network(config);
    if (config.signal?.aborted) throw new axios.CanceledError("本地请求已取消");
    try {
      const response = await localResponse(url, config);
      if (config.signal?.aborted) throw new axios.CanceledError("本地请求已取消");
      return response ?? network(config);
    } catch (cause) {
      if (axios.isCancel(cause)) throw cause;
      const error = cause as Error & { status?: number; code?: string };
      const status = error.status ?? 500;
      const data = { code: status, message: error.message || "浏览器本地操作失败", data: error.code ? { code: error.code } : null };
      throw new AxiosError(data.message, status >= 500 ? "ERR_BAD_RESPONSE" : "ERR_BAD_REQUEST", config, undefined,
        { data, status, statusText: data.message, headers: new AxiosHeaders(), config });
    }
  };
  axios.defaults.adapter = adapter;
}
