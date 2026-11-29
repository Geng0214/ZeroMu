<template>
  <header class="topBar">
    <span class="wordmark">零幕</span>
    <span>本地工作台</span>
  </header>
  <main class="workspace">
    <div class="projectHeader">
      <label class="projectPicker">
        本地画布
        <select :value="current?.id || ''" :disabled="busy || !projects.length" @change="openProject">
          <option value="" disabled>选择本地画布</option>
          <option v-for="item in projects" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
      </label>
      <div class="projectActions">
        <button :disabled="busy || !store" type="button" @click="createCanvas">新建画布</button>
        <button :disabled="busy || !store" type="button" @click="importInput?.click()">导入画布</button>
        <button :disabled="busy || !current" class="secondary" type="button" @click="exportProject">导出项目</button>
        <button v-if="current" :disabled="busy" class="secondary" type="button" @click="deleteProject">删除画布</button>
      </div>
      <input ref="importInput" hidden type="file" accept=".json,application/json" @change="importCanvas" />
    </div>
    <p v-if="notice" class="notice" role="alert">{{ notice }}</p>
    <section v-if="pendingImport" class="importReview" aria-label="导入预览">
      <h2>导入 {{ pendingImport.name }}</h2>
      <p>{{ pendingImport.canvas.nodes.length }} 个节点，{{ pendingImport.canvas.edges.length }} 条连线，{{ pendingImport.report.bundled }} 份随附文件</p>
      <p v-if="pendingImport.report.unsupported.length">只读节点类型 {{ pendingImport.report.unsupported.join("、") }}</p>
      <details v-if="pendingImport.report.missing.length">
        <summary>缺失 {{ pendingImport.report.missing.length }} 份素材</summary>
        <ul><li v-for="path in pendingImport.report.missing" :key="path">{{ path }}</li></ul>
      </details>
      <div class="projectActions">
        <button :disabled="busy" type="button" @click="confirmImport">确认导入</button>
        <button :disabled="busy" class="secondary" type="button" @click="pendingImport = undefined">取消</button>
      </div>
    </section>
    <div v-if="project" class="workArea">
      <canvasEditor :key="project.id" ref="editor" :project="project" :saveProject="saveProject" :reloadProject="reloadProject"
        :uploadAsset="addLocalAsset" :assetUrl="assetUrl" :exportDraft="exportDraft" :agnesReady="onlineGeneration"
        :submitJob="enqueue" :cancelJob="cancelJob" />
      <aside class="workflow">
        <section class="step">
          <h2>生成任务</h2>
          <p v-if="onlineGeneration">当前网络可用额度 {{ quotaUsd(quota.remaining) }}</p>
          <p v-else>生成暂不可用，画布仍可编辑和保存。</p>
          <p v-if="generationNotice" class="notice" role="status">{{ generationNotice }}</p>
          <details v-for="job in jobHistory" :key="job.id">
            <summary>{{ job.kind === "image" ? "生图" : "图生视频" }} · {{ generationLabels[job.state] }}</summary>
            <p v-if="job.message">{{ job.message }}</p>
            <mediaPreview v-if="job.asset" :src="assetUrl(job.asset.id)" :mime="job.asset.mime" :assetId="job.asset.id"
              :label="job.kind === 'image' ? '生成图' : '生成视频'" :generated="true" videoPreload="none" />
          </details>
        </section>
      </aside>
    </div>
    <p v-else-if="store && !busy && !notice" class="notice">新建画布，或导入零幕画布文件。</p>
    <details class="dataNotice">
      <summary>保存与生成说明</summary>
      <p>项目保存在当前浏览器。换电脑、换网址或清理浏览器数据之前，请导出项目文件。</p>
      <p>生成时，提示词与所选视频首帧会发送给 Agnes。本站的结果在浏览器确认保存后删除，未取回的结果最多暂存 24 小时。</p>
    </details>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from "vue";
import canvasEditor from "./canvasEditor.vue";
import mediaPreview from "./mediaPreview.vue";
import { exportLocalCanvas, importLocalCanvas, openLocalProjects, toBase64 } from "./localProjects";
import type { LocalAsset, LocalJob, LocalProject } from "./localProjects";
import { activeJobStates, bindNodeAsset, canvasAsset, generationEstimate, generationLabels, inspectCanvas, linkedText,
  maxUploadBytes, mediaType, nodeMediaKind, quotaUsd } from "./pilotCanvas";
import type { CanvasView, GenerationQuota, JobKind, JobRequest, JobState, ProjectUpdate, ProjectView } from "./pilotCanvas";

type GenerationInfo = { agnesReady: boolean; paused: boolean; quota: GenerationQuota };
type JobResponse = GenerationInfo & { id: string; state: JobState; message: string | null };
type ImportPreview = Awaited<ReturnType<typeof importLocalCanvas>> & { report: ReturnType<typeof inspectCanvas> };

const store = shallowRef<Awaited<ReturnType<typeof openLocalProjects>>>();
const current = shallowRef<LocalProject>();
const projects = shallowRef<LocalProject[]>([]);
const importInput = ref<HTMLInputElement>();
const editor = ref<InstanceType<typeof canvasEditor>>();
const notice = ref("");
const generationNotice = ref("");
const busy = ref(false);
const pendingImport = shallowRef<ImportPreview>();
const settings = shallowRef<GenerationInfo>();
const urls = shallowRef(new Map<string, string>());
const quota = computed(() => settings.value?.quota ?? { accountUsed: 0, accountLimit: 0, siteUsed: 0, siteLimit: 0, remaining: 0 });
const onlineGeneration = computed(() => Boolean(settings.value?.agnesReady && !settings.value.paused));
const project = computed<ProjectView | undefined>(() => current.value && { ...current.value, quota: quota.value });
const jobHistory = computed(() => (current.value?.jobs ?? []).slice().reverse().map(job => ({
  ...job, asset: current.value?.assets.find(asset => asset.id === job.assetId),
})));
const assetUrl = (id: string) => urls.value.get(id) ?? "";
const describe = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试";
let selected = "";
let reading = 0;
let polling = false;
let pollTimer: ReturnType<typeof setInterval> | undefined;

function useStore() {
  if (!store.value) throw new Error("浏览器本地存储尚未就绪");
  return store.value;
}

async function refreshCurrent() {
  const version = ++reading;
  const id = selected;
  const latest = id ? await useStore().byId(id) : undefined;
  const present = id === current.value?.id ? urls.value : new Map<string, string>();
  const missing = latest?.assets.filter(asset => (asset.mime.startsWith("image/") || asset.mime.startsWith("video/")) && !present.has(asset.id)) ?? [];
  const loaded = await Promise.all(missing.map(async asset => [asset.id, await useStore().blob(id, asset.id)] as const));
  if (version !== reading) return;
  const nextUrls = new Map(present);
  for (const [asset, blob] of loaded) nextUrls.set(asset, URL.createObjectURL(blob));
  for (const [asset, url] of urls.value) if (!nextUrls.has(asset)) URL.revokeObjectURL(url);
  urls.value = nextUrls;
  current.value = latest;
}

async function selectProject(id: string) {
  selected = id;
  await refreshCurrent();
  const route = new URL(location.href);
  if (id) route.searchParams.set("canvas", id);
  else route.searchParams.delete("canvas");
  history.replaceState(null, "", route);
}

async function run(action: () => Promise<unknown>) {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  try { await action(); }
  catch (error) { notice.value = describe(error); }
  finally { busy.value = false; }
}

async function flushEditor() {
  if (!(await editor.value?.flush() ?? true)) throw new Error("当前画布还有未保存的修改，请先保存或导出");
  if (editor.value?.hasPending()) throw new Error("当前编辑尚未结束，请稍后重试");
}

function openProject(event: Event) {
  const select = event.target as HTMLSelectElement;
  const id = select.value;
  select.value = selected;
  return run(async () => {
    await flushEditor();
    await selectProject(id);
  });
}

function createCanvas() {
  return run(async () => {
    await flushEditor();
    const value = await useStore().create("未命名画布", { toonflowCanvas: true, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    projects.value = await useStore().list();
    await selectProject(value.id);
  });
}

function importCanvas(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  return run(async () => {
    pendingImport.value = undefined;
    const imported = await importLocalCanvas(file);
    pendingImport.value = { ...imported, report: inspectCanvas(imported.canvas, (imported.canvas.bundledAssets ?? []).map(item => item.path)) };
  });
}

function confirmImport() {
  return run(async () => {
    const pending = pendingImport.value;
    if (!pending) return;
    await flushEditor();
    const value = await useStore().create(pending.name, pending.canvas, pending.generatedPaths);
    pendingImport.value = undefined;
    projects.value = await useStore().list();
    await selectProject(value.id);
  });
}

function exportProject() {
  return run(async () => {
    await flushEditor();
    const local = await useStore().byId(selected);
    if (local) await exportLocalCanvas(useStore(), local);
  });
}

async function exportDraft(canvas: CanvasView, name: string) {
  if (current.value) await exportLocalCanvas(useStore(), current.value, canvas, name);
}

function deleteProject() {
  return run(async () => {
    const local = current.value;
    if (!local) return;
    if (local.jobs.some(job => activeJobStates.includes(job.state))) throw new Error("请等生成任务结束后再删除画布");
    await flushEditor();
    if (!window.confirm("删除这张本地画布和素材？")) return;
    await useStore().remove(local.id);
    projects.value = await useStore().list();
    await selectProject(projects.value[0]?.id ?? "");
  });
}

async function saveProject(id: string, update: ProjectUpdate): Promise<ProjectView> {
  const canvas = JSON.parse(JSON.stringify(update.canvas)) as CanvasView;
  const value = await useStore().update(id, local => {
    if (local.revision !== update.revision) throw Object.assign(new Error("此画布已在其他页面更新，请重新载入本地版本"), { status: 409 });
    local.name = update.name.trim();
    local.canvas = canvas;
    local.revision++;
  });
  projects.value = projects.value.map(item => item.id === id ? value : item);
  if (selected === id) await refreshCurrent();
  return { ...value, quota: quota.value };
}

async function reloadProject(id: string): Promise<ProjectView> {
  const local = await useStore().byId(id);
  if (!local) throw new Error("找不到本地画布");
  if (selected === id) await refreshCurrent();
  return { ...local, quota: quota.value };
}

async function addLocalAsset(id: string, kind: JobKind, file: File): Promise<LocalAsset> {
  const mime = mediaType(new Uint8Array(await file.slice(0, 128).arrayBuffer()));
  if (!mime?.startsWith(kind + "/") || file.size > maxUploadBytes) throw new Error("素材类型不符或超过 24 MB");
  const assetId = crypto.randomUUID();
  const name = file.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "").trim().slice(0, 150) || "素材";
  const asset = { id: assetId, path: "media/" + assetId + "/" + name, mime, generated: false, size: file.size };
  await useStore().update(id, (_local, add) => add(asset, file.slice(0, file.size, mime)));
  if (selected === id) await refreshCurrent();
  return asset;
}

function jobPath(job: LocalJob, suffix = "") {
  return "/api/generation/jobs/" + encodeURIComponent(job.id) + suffix;
}
function jobHeaders(job: LocalJob) { return { Authorization: "Bearer " + job.secret }; }
async function responseData<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw Object.assign(new Error(data?.message || "生成服务暂时无法响应"), { status: response.status });
  return data;
}

function request(path: string, init?: RequestInit, timeout = 15_000) {
  return fetch(path, { ...init, credentials: "omit", signal: AbortSignal.timeout(timeout) });
}

async function enqueue(id: string, input: JobRequest) {
  await useStore().update(id, local => {
    const latest = local.jobs.findLast(job => job.nodeId === input.nodeId);
    if ((latest?.id ?? "") !== (input.afterJobId ?? "") || (latest && [...activeJobStates, "unknown"].includes(latest.state))) {
      throw new Error("节点已有任务，请查看当前生成状态");
    }
    const node = local.canvas.nodes.find(item => item.id === input.nodeId);
    if (!node || nodeMediaKind(node.type) !== input.kind) throw new Error("找不到对应的生成节点");
    const prompt = linkedText(local.canvas, node);
    if (!prompt || prompt.length > 1800) throw new Error("请输入或连接 1–1800 字的提示词");
    let frameId: string | undefined;
    if (input.kind === "video") {
      const sources = new Set(local.canvas.edges.filter(edge => edge.target === node.id).map(edge => edge.source));
      const linked = local.canvas.nodes.filter(item => sources.has(item.id)).map(item => canvasAsset(item, local.assets));
      frameId = input.sourceAssetId ?? linked.find(item => item?.mime.startsWith("image/"))?.id;
      if (!local.assets.some(asset => asset.id === frameId && asset.mime.startsWith("image/"))) throw new Error("请先选择本地首帧图片");
    }
    local.jobs.push({
      id: crypto.randomUUID(), secret: crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", ""),
      nodeId: node.id, kind: input.kind, submitted: false, frameId, state: "queued", created: Date.now(), prompt, message: null, assetId: null,
      estimate: generationEstimate[input.kind], providerRef: null, submitCount: 0, chargeState: "held",
    });
  });
  if (selected === id) await refreshCurrent();
  void pollGeneration();
}

async function cancelJob(id: string, jobId: string) {
  if (polling) throw new Error("正在更新任务，请稍后重试");
  polling = true;
  try {
    const local = await useStore().byId(id);
    const job = local?.jobs.find(item => item.id === jobId);
    if (!job || job.state !== "queued") return;
    const response = await request(jobPath(job, "/cancel"), { method: "POST", headers: jobHeaders(job) });
    if (response.status === 404) throw new Error("服务端尚未确认此任务，请稍后重试");
    if (!response.ok) await responseData(response);
    await setJob(id, job.id, value => {
      value.state = "cancelled";
      value.message = "提交前已取消";
      value.chargeState = "released";
    });
  } finally { polling = false; }
}

async function setJob(id: string, jobId: string, update: (job: LocalJob, project: LocalProject, add: (asset: LocalAsset, blob: Blob) => void) => void) {
  await useStore().update(id, (local, add) => {
    const job = local.jobs.find(item => item.id === jobId);
    if (job) update(job, local, add);
  });
  if (selected === id) await refreshCurrent();
}

async function acknowledge(job: LocalJob, id: string) {
  const response = await request(jobPath(job, "/received"), { method: "POST", headers: jobHeaders(job) });
  if (!response.ok && response.status !== 404) return;
  await setJob(id, job.id, value => { value.received = true; value.secret = ""; });
}

async function pollJob(id: string, job: LocalJob) {
  if (job.state === "complete") return acknowledge(job, id);
  let result: JobResponse;
  try {
    const frame = !job.submitted && job.frameId ? await toBase64(await useStore().blob(id, job.frameId)) : undefined;
    const response = job.submitted
      ? await request(jobPath(job), { headers: jobHeaders(job) })
      : await request("/api/generation/jobs", { method: "POST", headers: { ...jobHeaders(job), "Content-Type": "application/json" },
        body: JSON.stringify({ id: job.id, created: job.created, kind: job.kind, prompt: job.prompt, frame }) }, 60_000);
    result = await responseData<JobResponse>(response);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (![400, 402, 404, 410, 413].includes(status ?? 0)) throw error;
    await setJob(id, job.id, value => {
      if (!activeJobStates.includes(value.state)) return;
      value.state = status === 404 && value.submitted ? "failed" : "rejected";
      value.message = describe(error);
      value.chargeState = "released";
    });
    return;
  }
  settings.value = result;
  if (result.state !== "complete") {
    await setJob(id, job.id, value => {
      if (!activeJobStates.includes(value.state)) return;
      value.submitted = true;
      value.state = result.state;
      value.message = result.message;
      if (result.state === "rejected" || result.state === "cancelled") value.chargeState = "released";
      else if (!activeJobStates.includes(result.state)) value.chargeState = "estimated";
    });
    return;
  }
  if (id === selected && editor.value?.hasUnsaved()) return;
  const response = await request(jobPath(job, "/result"), { headers: jobHeaders(job) }, 60_000);
  if (response.status === 410) {
    await setJob(id, job.id, value => {
      if (value.state !== "complete") {
        value.state = "failed";
        value.message = "结果暂存期已结束";
        value.chargeState = "estimated";
      }
    });
    return;
  }
  if (!response.ok) await responseData(response);
  const blob = await response.blob();
  const mime = mediaType(new Uint8Array(await blob.slice(0, 128).arrayBuffer()));
  if (!mime?.startsWith(job.kind + "/") || blob.size > maxUploadBytes) throw new Error("生成素材格式不符，无法保存");
  await setJob(id, job.id, (value, local, add) => {
    if (value.state === "complete") return;
    const asset = { id: job.id, mime, path: "generated/" + job.id + "." + mime.split("/")[1], size: blob.size, generated: true };
    add(asset, blob);
    const node = local.canvas.nodes.find(item => item.id === value.nodeId && nodeMediaKind(item.type) === value.kind);
    if (node) {
      node.data = bindNodeAsset(node, value.kind, asset);
      local.revision++;
    }
    value.state = "complete";
    value.submitted = true;
    value.assetId = asset.id;
    value.message = null;
    value.chargeState = "estimated";
  });
  await acknowledge(job, id);
}

async function pollGeneration() {
  if (!store.value || polling) return;
  polling = true;
  let problem = "";
  try {
    try { settings.value = await responseData<GenerationInfo>(await request("/api/generation")); }
    catch (error) { settings.value = undefined; problem = describe(error); }
    for (const local of await useStore().list()) {
      for (const job of local.jobs) {
        if (!activeJobStates.includes(job.state) && (job.state !== "complete" || job.received)) continue;
        try { await pollJob(local.id, job); }
        catch (error) { problem = describe(error); }
      }
    }
  } catch (error) { problem = describe(error); }
  finally {
    generationNotice.value = problem;
    polling = false;
  }
}

function warnUnsaved(event: BeforeUnloadEvent) {
  if (editor.value?.hasUnsaved()) {
    event.preventDefault();
    event.returnValue = "";
  }
}

onMounted(async () => {
  window.addEventListener("beforeunload", warnUnsaved);
  await run(async () => {
    store.value = await openLocalProjects();
    projects.value = await useStore().list();
    if (!projects.value.length) {
      projects.value = [await useStore().create("未命名画布", { toonflowCanvas: true, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } })];
    }
    const requested = new URL(location.href).searchParams.get("canvas");
    await selectProject(projects.value.find(item => item.id === requested)?.id ?? projects.value[0]!.id);
  });
  void pollGeneration();
  pollTimer = setInterval(() => void pollGeneration(), 5_000);
});
onUnmounted(() => {
  clearInterval(pollTimer);
  window.removeEventListener("beforeunload", warnUnsaved);
  for (const url of urls.value.values()) URL.revokeObjectURL(url);
  store.value?.close();
});
</script>

<style>
:root {
  color: #142b29;
  background: #eaf0eb;
  font: 16px/1.5 system-ui, "Microsoft YaHei", sans-serif;
  --ink: #142b29;
  --paper: #f9fcfa;
  --line: #c9dad3;
  --primary: #155a51;
}
* { box-sizing: border-box; }
body { margin: 0; }
button, input, textarea, select { font: inherit; }
button { cursor: pointer; color: white; background: var(--primary); border: 1px solid transparent; border-radius: 6px; padding: 7px 14px; }
button:disabled { opacity: .5; cursor: default; }
button.secondary { color: var(--primary); border-color: var(--line); background: var(--paper); }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, summary:focus-visible {
  outline: 2px solid #08796c; outline-offset: 3px;
}
input, textarea, select { color: var(--ink); background: var(--paper); border: 1px solid var(--line); border-radius: 5px; padding: 7px 9px; min-width: 0; }
p, h2, figure { margin: 0; }
.topBar {
  display: flex; align-items: center; gap: 15px; padding: 9px clamp(16px, 3.2vw, 48px); min-height: 58px; background: #173b37; color: #effaf7;
  .wordmark { font-weight: 750; font-size: 1.4rem; letter-spacing: .08em; }
}
.workspace {
  margin: 0 auto; padding: 20px clamp(12px, 3.2vw, 48px) 36px; max-width: 1700px;
  .projectHeader {
    display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    .projectPicker { display: grid; gap: 4px; flex: 0 1 360px; font-size: .88rem; }
  }
  .projectActions { display: flex; flex-wrap: wrap; gap: 8px; }
  .importReview { display: grid; gap: 8px; margin-top: 16px; padding: 12px; border: 1px solid var(--line); background: var(--paper); }
  .workArea {
    display: grid; grid-template-columns: minmax(0, 1fr) minmax(200px, 280px); gap: 12px; margin-top: 16px;
    .workflow {
      min-width: 0;
      .step {
        display: grid; gap: 8px; padding: 12px; border: 1px solid var(--line); background: var(--paper);
        h2 { font-size: 1rem; }
        details { border-top: 1px solid var(--line); padding-top: 6px; }
      }
    }
  }
  .notice { color: #842c22; margin-top: 8px; }
  .dataNotice {
    margin-top: 16px; font-size: .88rem;
    p { margin-top: 6px; max-width: 72ch; }
  }
  summary { cursor: pointer; }
}
@media (max-width: 850px) {
  .workspace .workArea { grid-template-columns: minmax(0, 1fr); }
}
</style>
