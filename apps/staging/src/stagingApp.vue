<template>
  <header class="topBar">
    <span class="wordmark">零幕</span>
    <span>预发布工作台</span>
    <button v-if="signedIn" class="quiet" type="button" @click="logout">退出登录</button>
  </header>
  <main v-if="!signedIn" class="loginPage">
    <form class="loginForm" @submit.prevent="login">
      <h1>登录工作台</h1>
      <label for="password">验收口令</label>
      <input id="password" v-model="password" type="password" required autocomplete="current-password" />
      <button :disabled="busy || !password" type="submit">登录</button>
      <p v-if="notice" role="alert">{{ notice }}</p>
    </form>
  </main>
  <main v-else class="workspace">
    <div class="projectHeader">
      <label class="projectPicker">
        画布
        <select :value="project?.id || ''" :disabled="busy || projects.length === 0" @change="openProject(($event.target as HTMLSelectElement).value)">
          <option value="" disabled>选择已导入的画布</option>
          <option v-for="item in projects" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
      </label>
      <button :disabled="busy" type="button" @click="importInput?.click()">导入零幕画布</button>
      <input ref="importInput" hidden type="file" accept=".json,application/json" @change="importCanvas" />
    </div>
    <p v-if="notice" class="notice" role="alert">{{ notice }}</p>
    <div v-if="project" class="workArea">
      <section class="canvasArea" aria-label="导入的零幕画布">
        <vue-flow
          :key="project.id"
          :nodes="graphNodes"
          :edges="graphEdges"
          :nodesDraggable="false"
          :nodesConnectable="false"
          :edgesUpdatable="false"
          :elementsSelectable="false"
          :fitViewOnInit="true"
          :minZoom="0.015"
          :maxZoom="2"
        />
      </section>
      <aside class="workflow">
        <p v-if="!studioReady" class="notice">待配置百炼业务空间和 API Key，配置后即可提交真实任务。</p>
        <form class="step" @submit.prevent="generate('image')">
          <h2>1. 文生图</h2>
          <label for="imagePrompt">图片提示词</label>
          <textarea id="imagePrompt" v-model="imagePrompt" rows="3" maxlength="1800" :disabled="!!imageJob" required />
          <button :disabled="busy || !studioReady || !!imageJob || !imagePrompt.trim()" type="submit">生成图片</button>
          <p v-if="imageJob" role="status">{{ stateLabels[imageJob.state] }}{{ imageJob.message ? `。 ${imageJob.message}` : "" }}</p>
          <img v-if="imageJob?.assetId" :src="assetUrl(imageJob.assetId)" alt="已保存的生成图，也是下一步的视频首帧" />
        </form>
        <form class="step" @submit.prevent="generate('video')">
          <h2>2. 用这张图生成视频</h2>
          <label for="videoPrompt">视频动作提示词</label>
          <textarea id="videoPrompt" v-model="videoPrompt" rows="3" maxlength="1800" :disabled="!!videoJob" required />
          <button :disabled="busy || !studioReady || imageJob?.state !== 'complete' || !!videoJob || !videoPrompt.trim()" type="submit">生成 5 秒视频</button>
          <p v-if="videoJob" role="status">{{ stateLabels[videoJob.state] }}{{ videoJob.message ? `。 ${videoJob.message}` : "" }}</p>
          <video v-if="videoJob?.assetId" :src="assetUrl(videoJob.assetId)" controls playsinline preload="metadata" />
        </form>
        <details v-if="importedAssets.length" class="importedMedia">
          <summary>随画布导入的媒体</summary>
          <figure v-for="asset in importedAssets" :key="asset.id">
            <img v-if="asset.mime.startsWith('image/')" :src="assetUrl(asset.id)" :alt="asset.path" loading="lazy" />
            <video v-else :src="assetUrl(asset.id)" controls playsinline preload="none" />
            <figcaption>{{ asset.path }}</figcaption>
          </figure>
        </details>
      </aside>
    </div>
    <section v-else class="emptyCanvas">
      <h1>导入一张零幕画布</h1>
      <p>在桌面零幕的画布库选择「导出画布」，然后上传导出的 JSON。</p>
    </section>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { VueFlow } from "@vue-flow/core";
import type { JobKind, JobState, ProjectView } from "./pilotCanvas";

const signedIn = ref(false);
const studioReady = ref(false);
const busy = ref(false);
const notice = ref("");
const password = ref("");
const projects = ref<Pick<ProjectView, "id" | "name">[]>([]);
const project = ref<ProjectView>();
const importInput = ref<HTMLInputElement>();
const imagePrompt = ref("");
const videoPrompt = ref("");
const imageJob = computed(() => project.value?.jobs.find(job => job.kind === "image"));
const videoJob = computed(() => project.value?.jobs.find(job => job.kind === "video"));
const stateLabels: Record<JobState, string> = {
  queued: "排队中", submitting: "正在提交", running: "正在生成或保存", complete: "已保存", failed: "生成失败", unknown: "提交结果待核对",
};
const graphNodes = computed(() => project.value?.canvas.nodes.map(node => {
  const data = node.data as { label?: unknown; title?: unknown } | undefined;
  const title = data?.label ?? data?.title;
  return { id: node.id, position: node.position, data: { label: typeof title === "string" && title.trim() ? title : node.type ?? "节点" } };
}) ?? []);
const graphEdges = computed(() => project.value?.canvas.edges.map(({ id, source, target }) => ({ id, source, target })) ?? []);
const importedAssets = computed(() => project.value?.assets.filter(asset => asset.mime !== "application/octet-stream" && !project.value?.jobs.some(job => job.assetId === asset.id)) ?? []);
let refreshTimer: ReturnType<typeof setInterval>;
let refreshing = false;

function assetUrl(id: string) { return `/api/assets/${encodeURIComponent(id)}`; }

async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(`/api${path}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401) signedIn.value = false;
    throw new Error(result.message || "请求未完成，请重试");
  }
  return result;
}

async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  try { await action(); }
  catch (error) { notice.value = error instanceof Error ? error.message : "操作未完成，请重试"; }
  finally { busy.value = false; }
}

async function loadProjects() {
  const result = await request<{ projects: typeof projects.value; studioReady: boolean }>("/projects");
  projects.value = result.projects;
  studioReady.value = result.studioReady;
  signedIn.value = true;
  const selected = new URLSearchParams(location.search).get("canvas");
  const id = result.projects.find(item => item.id === selected)?.id ?? result.projects[0]?.id;
  if (id) showProject(await request<ProjectView>(`/projects/${id}`));
}

function showProject(value: ProjectView) {
  project.value = value;
  imagePrompt.value = imageJob.value?.prompt ?? "";
  videoPrompt.value = videoJob.value?.prompt ?? "";
  const url = new URL(location.href);
  url.searchParams.set("canvas", value.id);
  history.replaceState(null, "", url);
}

function login() {
  return run(async () => {
    await request("/login", { password: password.value });
    password.value = "";
    await loadProjects();
  });
}

function logout() {
  return run(async () => {
    await request("/logout", {});
    project.value = undefined;
    projects.value = [];
    signedIn.value = false;
  });
}

function openProject(id: string) {
  return run(async () => showProject(await request<ProjectView>(`/projects/${encodeURIComponent(id)}`)));
}

function importCanvas(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  return run(async () => {
    if (file.size > 29 * 1024 * 1024) throw new Error("画布导出文件超过 29 MB，请先移除大素材");
    let canvas: object;
    try { canvas = JSON.parse(await file.text()); }
    catch { throw new Error("文件不是有效的 JSON"); }
    const value = await request<ProjectView>("/projects", { name: file.name.replace(/\.json$/i, ""), canvas });
    projects.value.unshift({ id: value.id, name: value.name });
    showProject(value);
  });
}

function generate(kind: JobKind) {
  return run(async () => {
    const value = project.value;
    if (!value) return;
    project.value = await request<ProjectView>(`/projects/${value.id}/jobs`, { kind, prompt: kind === "image" ? imagePrompt.value : videoPrompt.value });
  });
}

async function refreshJobs() {
  const current = project.value;
  if (busy.value || refreshing || !signedIn.value || !current?.jobs.some(job => ["queued", "submitting", "running"].includes(job.state))) return;
  refreshing = true;
  try {
    const next = await request<ProjectView>(`/projects/${current.id}`);
    if (!busy.value && project.value === current) project.value = next;
    if (notice.value === "查询任务暂时失败，稍后会继续查询") notice.value = "";
  } catch {
    notice.value = signedIn.value ? "查询任务暂时失败，稍后会继续查询" : "登录已过期，请重新登录";
  } finally {
    refreshing = false;
  }
}

onMounted(async () => {
  try { await loadProjects(); }
  catch (error) { if (signedIn.value) notice.value = error instanceof Error ? error.message : "画布读取失败"; }
  refreshTimer = setInterval(() => void refreshJobs(), 4_000);
});
onUnmounted(() => clearInterval(refreshTimer));
</script>

<style>
:root {
  font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
  color: #13292a;
  background: #f1f5f1;
  line-height: 1.55;
  --ink: #13292a;
  --paper: #fcfdf9;
  --line: #c9dad3;
  --primary: #155a51;
}
* { box-sizing: border-box; }
body { margin: 0; }
button, input, textarea, select { font: inherit; }
button {
  cursor: pointer;
  background: var(--primary);
  color: white;
  border: 1px solid transparent;
  border-radius: 6px;
  padding: 7px 14px;
}
button:disabled { opacity: .5; cursor: default; }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, summary:focus-visible {
  outline: 2px solid #08796c;
  outline-offset: 3px;
}
input, textarea, select {
  color: var(--ink);
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 5px;
  padding: 7px 9px;
  min-width: 0;
}
p, h1, h2, figure { margin: 0; }
.topBar {
  display: flex;
  align-items: center;
  gap: 15px;
  padding: 9px clamp(16px, 3.2vw, 48px);
  min-height: 58px;
  background: #173b37;
  color: #effaf7;

  .wordmark { font-weight: 750; font-size: 1.4rem; letter-spacing: .08em; }
  .quiet { margin-left: auto; border-color: #79a19a; background: transparent; }
}
.loginPage {
  display: grid;
  place-items: center;
  min-height: 68vh;
  padding: 24px;

  .loginForm {
    width: min(100%, 350px);
    background: var(--paper);
    padding: 30px;
    border: 1px solid var(--line);
    display: grid;
    gap: 12px;
  }
}
.workspace {
  margin: 0 auto;
  padding: 20px clamp(12px, 3.2vw, 48px) 36px;
  max-width: 1700px;

  .projectHeader {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;

    .projectPicker {
      display: grid;
      gap: 4px;
      flex: 0 1 360px;
      font-size: .88rem;
    }
  }
  .emptyCanvas { padding: clamp(28px, 8vw, 96px) 18px; text-align: center; }
  .workArea {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(290px, 355px);
    margin-top: 16px;
    border: 1px solid var(--line);
    background: var(--paper);

    .canvasArea {
      min-width: 0;
      height: min(78vh, 850px);
      min-height: 500px;
      background: radial-gradient(#9fb9af 1px, transparent 1px) 0 0 / 20px 20px #e9f1eb;

      .vue-flow__node-default {
        color: var(--ink);
        background: var(--paper);
        border: 1px solid #5f887d;
        border-radius: 6px;
        overflow-wrap: anywhere;
      }
    }
    .workflow {
      min-width: 0;
      border-left: 1px solid var(--line);

      .step, .importedMedia {
        display: grid;
        gap: 8px;
        padding: 17px;
        border-bottom: 1px solid var(--line);

        h2 { font-size: 1rem; }
        label, figcaption, p { font-size: .88rem; overflow-wrap: anywhere; }
        textarea { width: 100%; resize: vertical; }
        img, video { display: block; width: 100%; max-height: 250px; object-fit: contain; background: #e9f1eb; }
        figure { margin-top: 10px; }
      }
    }
  }
  .notice { background: #ffefce; color: #663916; padding: 10px 14px; margin-top: 8px; }
}
@media (max-width: 720px) {
  .workspace .workArea {
    grid-template-columns: minmax(0, 1fr);
    .canvasArea { height: 44vh; min-height: 290px; }
    .workflow { border-left: 0; border-top: 1px solid var(--line); }
  }
}
</style>
