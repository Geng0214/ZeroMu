import type { MediaGenerationRequest, MediaModel, MediaTaskRecord, MediaTaskSource } from "@toonflow/tools-scaffold/runtime";
import { createLocalDirectories, listLocalFiles, localDigest, localPath, readLocalFile, readLocalJson, storageError, writeLocalFile, writeLocalJson } from "./browserStorage";

const models: MediaModel[] = [
  { providerId: "agnes", providerLabel: "Agnes", modelId: "agnes-image-2.5-flash", label: "Agnes Image 2.5 Flash", type: "image",
    maxImageCount: 1, imageSizes: ["1K"], imageRatios: ["16:9"], imageReferenceLimit: 0 },
  { providerId: "agnes", providerLabel: "Agnes", modelId: "agnes-video-2.5-flash", label: "Agnes Video 2.5 Flash", type: "video",
    mode: ["singleImage"], videoRatios: ["16:9"], durationResolutionMap: [{ duration: [5], resolution: ["720P"] }], audio: false },
];
const active = ["queued", "submitting", "running", "downloading"];
const folder = "data/tasks";
type LocalTask = { task: MediaTaskRecord; secret: string; submitted: boolean };
type TaskInput = { id: string; directory: string; request: MediaGenerationRequest; mediaType: MediaTaskRecord["mediaType"]; source?: MediaTaskSource };
const idPattern = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const filePath = (id: string) => {
  if (!idPattern.test(id)) throw storageError(400, "任务编号无效");
  return folder + "/" + id + ".json";
};
const tasksInFlight = new Map<string, Promise<MediaTaskRecord>>();

async function load(directory: string, id: string) {
  try { return await readLocalJson<LocalTask>(directory, filePath(id)); }
  catch (error) {
    if ((error as { status?: number }).status === 404) return;
    throw error;
  }
}

async function encodeFrame(directory: string, input: MediaGenerationRequest) {
  const source = input.firstFrame ?? input.images?.[0];
  if (!source?.path || !source.mimeType.startsWith("image/")) throw storageError(400, "请选择一张本地首帧图片");
  const { blob } = await readLocalFile(directory, source.path);
  if (blob.size > 24 * 1024 * 1024) throw storageError(413, "视频首帧最多 24 MB");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]!);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function jobUrl(id: string, suffix = "") { return "/api/generation/jobs/" + id + suffix; }
function headers(secret: string) { return { Authorization: "Bearer " + secret }; }

async function refreshTask(directory: string, id: string, signal?: AbortSignal): Promise<MediaTaskRecord> {
  const saved = await load(directory, id);
  if (!saved) throw storageError(404, "找不到本地生成任务");
  const { task, secret } = saved.value;
  if (!active.includes(task.status)) return task;
  let hash = saved.hash;
  const save = async () => {
    task.updatedAt = Date.now();
    try { await writeLocalJson(directory, filePath(id), saved.value, false, hash); }
    catch (error) {
      if ((error as { status?: number }).status === 409) return (await load(directory, id))?.value.task ?? task;
      throw error;
    }
    return task;
  };
  let state: { state: string; message?: string };
  try {
    signal?.throwIfAborted();
    const response = saved.value.submitted
      ? await fetch(jobUrl(id), { credentials: "omit", headers: headers(secret), signal })
      : await fetch("/api/generation/jobs", {
        method: "POST", credentials: "omit", signal, headers: { ...headers(secret), "Content-Type": "application/json" },
        body: JSON.stringify({ id, created: task.createdAt, kind: task.mediaType, prompt: task.request.prompt,
          frame: task.mediaType === "video" ? await encodeFrame(directory, task.request) : undefined }),
      });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body) {
      if (![400, 402, 404, 410, 413].includes(response.status)) return { ...task, error: body?.message || "生成服务暂不可用，正在核对同一任务" };
      task.status = "failed";
      task.error = body?.message || "找不到原生成任务";
      task.canCancel = false;
      return save();
    }
    saved.value.submitted = true;
    state = body;
  } catch (error) {
    signal?.throwIfAborted();
    const status = (error as { status?: number }).status;
    if (status && [400, 413].includes(status)) {
      task.status = "failed";
      task.error = (error as Error).message;
      task.canCancel = false;
      return save();
    }
    return { ...task, error: "连接中断，将核对同一任务" };
  }
  task.error = state.message ?? undefined;
  task.canCancel = state.state === "queued";
  task.phase = state.state === "queued" || state.state === "submitting" ? "submission" : state.state === "saving" ? "download" : "generation";
  if (state.state === "complete") {
    const download = await fetch(jobUrl(id, "/result"), { credentials: "omit", headers: headers(secret), signal });
    if (download.status === 410) {
      const latest = await load(directory, id);
      if (latest?.value.task.status === "completed") return latest.value.task;
      task.status = "failed";
      task.error = "服务端暂存结果已过期";
      return save();
    }
    if (!download.ok) return { ...task, status: "downloading", error: "暂时无法下载结果" };
    const blob = await download.blob();
    if (!blob.type.startsWith(task.mediaType + "/")) throw storageError(409, "返回的媒体格式有误");
    const output = task.request.outputDirectory || "assets/studio";
    const parts = output.split("/");
    await createLocalDirectories(directory, parts.map((_value, index) => parts.slice(0, index + 1).join("/")));
    const path = output + "/" + id + "." + blob.type.split("/")[1];
    const contentHash = await localDigest(blob);
    try { await writeLocalFile(directory, path, blob, true); }
    catch (error) {
      if ((error as { status?: number }).status !== 409 || (await readLocalFile(directory, path)).hash !== contentHash) throw error;
    }
    task.results = [{ taskId: id, path, contentHash, mimeType: blob.type, mediaType: task.mediaType }];
    task.status = "completed";
    task.phase = "download";
    const latest = await load(directory, id);
    if (latest?.value.task.status === "completed") return latest.value.task;
    if (latest) hash = latest.hash;
    const completed = await save();
    if (completed.status === "completed") {
      await fetch(jobUrl(id, "/received"), { method: "POST", credentials: "omit", headers: headers(secret), signal }).catch(() => {});
    }
    return completed;
  }
  task.status = state.state === "saving" ? "downloading" : state.state === "rejected" ? "failed" : state.state as MediaTaskRecord["status"];
  return save();
}

function check(directory: string, id: string, signal?: AbortSignal) {
  const key = localPath(directory, filePath(id));
  const result = tasksInFlight.get(key) ?? refreshTask(directory, id, signal).finally(() => tasksInFlight.delete(key));
  tasksInFlight.set(key, result);
  return result;
}

async function start(body: TaskInput, signal: AbortSignal) {
  const { directory, id, mediaType, request } = body;
  if (!request || !models.some(item => item.type === mediaType && item.modelId === request.modelId && item.providerId === request.providerId)) {
    throw storageError(400, "请选择网页工作台提供的 Agnes 模型");
  }
  localPath(directory, filePath(id));
  if (!request.prompt?.trim() || request.prompt.length > 1800) throw storageError(400, "请输入 1–1800 字提示词");
  if (mediaType === "image" && (request.images?.length || request.videos?.length || request.audios?.length)) {
    throw storageError(400, "当前 Agnes 生图接口接收文本提示词");
  }
  const now = Date.now();
  await createLocalDirectories(directory, ["data", folder]);
  if (!await load(directory, id)) {
    const local: LocalTask = { secret: crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", ""), submitted: false,
      task: { id, directory, mediaType, source: body.source ?? { kind: "node" }, request, createdAt: now, updatedAt: now,
        status: "queued", phase: "submission", canResume: false, canCancel: true, results: [] } };
    try { await writeLocalJson(directory, filePath(id), local, true); }
    catch (error) { if ((error as { status?: number }).status !== 409) throw error; }
  }
  return check(directory, id, signal);
}

export async function listBrowserTasks(directory: string, offset: number, size: number) {
  await createLocalDirectories(directory, ["data", folder]);
  const listed = await listLocalFiles(directory, folder);
  const values = (await Promise.all(listed.filter(item => item.type === "file" && item.name.endsWith(".json"))
    .map(item => load(directory, item.name.slice(0, -5))))).flatMap(item => item ? [item.value.task] : []);
  values.sort((a, b) => b.createdAt - a.createdAt);
  return { tasks: values.slice(offset, offset + size), total: values.length, warnings: [], runningCount: values.filter(item => active.includes(item.status)).length,
    attentionCount: values.filter(item => item.status === "failed" || item.status === "unknown").length };
}

export async function browserMediaRequest(route: string, req: Request, url: URL): Promise<Response | undefined> {
  const response = (data: unknown) => Response.json({ code: 200, data, message: "成功" });
  try {
    if (route === "/api/ai/media/models" && req.method === "GET") return response(models);
    if (route === "/api/ai/media/tasks/start" && req.method === "POST") return response(await start(await req.json(), req.signal));
    if (route === "/api/ai/media/tasks/get" && req.method === "GET") {
      return response(await check(url.searchParams.get("directory") ?? "", url.searchParams.get("id") ?? "", req.signal));
    }
    if (route === "/api/ai/media/tasks/cancel" && req.method === "POST") {
      const { directory, id } = await req.json() as { directory: string; id: string };
      const saved = await load(directory, id);
      if (!saved) throw storageError(404, "找不到本地任务");
      const cancellation = await fetch(jobUrl(id, "/cancel"), { credentials: "omit", method: "POST", headers: headers(saved.value.secret), signal: req.signal });
      if (!cancellation.ok) throw storageError(cancellation.status, "任务已提交或尚在确认，暂时无法取消");
      return response(await check(directory, id, req.signal));
    }
  } catch (cause) {
    if (req.signal.aborted) throw cause;
    const error = cause as Error & { status?: number };
    return Response.json({ code: error.status ?? 500, message: error.message, data: null }, { status: error.status ?? 500 });
  }
}
