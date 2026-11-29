<template>
  <header class="topBar">
    <span class="wordmark">零幕</span>
    <span>预发布工作台</span>
    <span v-if="account" class="accountName">{{ account.username }}</span>
    <button v-if="account" class="quiet" :disabled="busy" type="button" @click="logout">退出登录</button>
  </header>
  <main v-if="!account" class="loginPage">
    <section v-if="recoveryCode" class="loginForm">
      <h1>保存恢复码</h1>
      <p>请将恢复码保存在安全的地方。忘记密码时需要用它重设密码。</p>
      <input :value="recoveryCode" readonly aria-label="恢复码" @focus="selectCode" />
      <button type="button" @click="setMode('login')">已保存，去登录</button>
    </section>
    <form v-else class="loginForm" @submit.prevent="authenticate">
      <h1>{{ authLabels[mode] }}</h1>
      <label for="username">账号名</label>
      <input id="username" v-model="username" required maxlength="32" autocomplete="username" autocapitalize="none" />
      <template v-if="mode !== 'login'">
        <label for="accessCode">{{ mode === "register" ? "邀请码" : "恢复码" }}</label>
        <input id="accessCode" v-model.trim="accessCode" required maxlength="64" autocomplete="off" autocapitalize="none" spellcheck="false" />
      </template>
      <label for="password">{{ mode === "login" ? "密码" : "新密码" }}</label>
      <input id="password" v-model="password" type="password" required minlength="12" maxlength="72"
        :autocomplete="mode === 'login' ? 'current-password' : 'new-password'" />
      <p v-if="mode === 'register'" class="fieldHint">账号名使用 3–32 位英文字母、数字、点、下划线或连字符，以字母开头。</p>
      <button :disabled="busy" type="submit">{{ authLabels[mode] }}</button>
      <p v-if="notice" role="alert">{{ notice }}</p>
      <div class="authLinks">
        <template v-if="mode === 'login'">
          <button type="button" :disabled="busy" @click="setMode('register')">使用邀请码</button>
          <button type="button" :disabled="busy" @click="setMode('recover')">忘记密码</button>
        </template>
        <button v-else type="button" :disabled="busy" @click="setMode('login')">返回登录</button>
      </div>
    </form>
  </main>
  <main v-else class="workspace">
    <div class="projectHeader">
      <label class="projectPicker">
        我的项目
        <select :value="project?.id || ''" :disabled="busy || projects.length === 0" @change="openProject">
          <option value="" disabled>选择已导入的画布</option>
          <option v-for="item in projects" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
      </label>
      <div class="projectActions">
        <button :disabled="busy" type="button" @click="createCanvas">新建画布</button>
        <button :disabled="busy" type="button" @click="importInput?.click()">导入零幕画布</button>
        <button v-if="project" class="secondary" :disabled="busy" type="button" @click="trashProject">移入回收站</button>
      </div>
      <input ref="importInput" hidden type="file" accept=".json,application/json" @change="importCanvas" />
    </div>
    <details class="trashPanel" @toggle="openTrash">
      <summary>画布回收站</summary>
      <p v-if="trashItems?.length === 0">回收站为空。</p>
      <ul v-else-if="trashItems?.length">
        <li v-for="item in trashItems" :key="item.id">
          <span>{{ item.name }}</span>
          <button class="secondary" :disabled="busy" type="button" @click="restoreProject(item.id)">恢复</button>
          <button class="danger" :disabled="busy" type="button" @click="purgeProject(item)">永久删除</button>
        </li>
      </ul>
    </details>
    <details v-if="account.canInvite || account.canGetRecoveryCode" class="accountTools">
      <summary>账户管理</summary>
      <div class="accountActions">
        <button v-if="account.canInvite" :disabled="busy" type="button" @click="invite">生成邀请码</button>
        <button v-if="account.canGetRecoveryCode" :disabled="busy" type="button" @click="issueRecoveryCode">生成恢复码</button>
      </div>
      <label v-if="inviteCode" class="codeField">
        一次性邀请码，24 小时内有效
        <input :value="inviteCode" readonly @focus="selectCode" />
      </label>
      <label v-if="recoveryCode" class="codeField">
        请妥善保存恢复码，用于忘记密码时重设
        <input :value="recoveryCode" readonly @focus="selectCode" />
      </label>
    </details>
    <jobReview v-if="account.canInvite" :load="loadReviews" :record="recordReview"
      :loadOperations="loadOperations" :setPaused="setGenerationPaused" />
    <generationScreeningPanel v-if="account.canInvite" :load="loadScreening" :record="recordScreening" />
    <shareReports v-if="account.canInvite" :load="loadShareReports" :review="reviewShareReport" :release="releaseShareRestriction" />
    <sharePanel v-if="project" :key="project.id" :project="project" :hasDraft="!!(editor?.hasUnsaved() || editor?.hasPending())"
      :load="loadShare" :publish="publishShare" :revoke="revokeShare" />
    <p v-if="notice" class="notice" role="alert">{{ notice }}</p>
    <section v-if="pendingImport" class="importReview" aria-label="导入预览">
      <h2>导入 {{ pendingImport.name }}</h2>
      <p>{{ pendingImport.canvas.nodes.length }} 个节点，{{ pendingImport.canvas.edges.length }} 条连线，{{ pendingImport.report.bundled }} 份随附文件</p>
      <p v-if="pendingImport.report.unsupported.length">以下节点会保留为只读：{{ pendingImport.report.unsupported.join("、") }}</p>
      <details v-if="pendingImport.report.missing.length">
        <summary>缺失 {{ pendingImport.report.missing.length }} 份素材</summary>
        <ul><li v-for="path in pendingImport.report.missing" :key="path">{{ path }}</li></ul>
      </details>
      <div class="importActions">
        <button :disabled="busy" type="button" @click="confirmImport">确认导入</button>
        <button :disabled="busy" type="button" @click="pendingImport = undefined">取消</button>
      </div>
    </section>
    <div v-if="project" class="workArea">
      <canvasEditor :key="project.id" ref="editor" :project="project" :saveProject="saveProject" :reloadProject="reloadProject"
        :uploadAsset="uploadAsset" :agnesReady="agnesReady && !generationPaused" :submitJob="submitJob" :cancelJob="cancelJob" />
      <aside class="workflow">
        <section class="step">
          <h2>生成任务</h2>
          <p>本月可用额度 {{ quotaUsd(project.quota.remaining) }}</p>
          <p v-if="generationPaused" class="notice">站主已暂时关闭新生成任务。</p>
          <p v-else-if="!agnesReady" class="notice">待配置 Agnes API 密钥。</p>
          <p v-else-if="!project.jobs.length">选中图片或视频节点即可提交生成。</p>
          <details v-for="job in jobHistory" :key="job.id" class="taskItem">
            <summary>{{ job.kind === "image" ? "生图" : "图生视频" }} · {{ generationLabels[job.state] }}</summary>
            <p>任务号 {{ job.id }}</p>
            <p v-if="job.message">{{ job.message }}</p>
            <p v-if="job.chargeState === 'held'">预占 {{ quotaUsd(job.estimate) }}</p>
            <p v-if="job.chargeState === 'estimated'">额度按目录价计 {{ quotaUsd(job.estimate) }}，实际费用待核对。</p>
            <mediaPreview v-if="job.asset" :src="assetUrl(job.asset.id)" :mime="job.asset.mime" :assetId="job.asset.id"
              :label="job.kind === 'image' ? '生成图' : '生成视频'" :generated="job.asset.generated" videoPreload="none" />
          </details>
        </section>
        <details v-if="mediaAssets.length" class="importedMedia">
          <summary>画布素材</summary>
          <figure v-for="asset in mediaAssets" :key="asset.id">
            <mediaPreview :src="assetUrl(asset.id)" :mime="asset.mime" :label="asset.path"
              :assetId="asset.id" :generated="asset.generated" videoPreload="none" />
            <figcaption>{{ asset.path }}</figcaption>
          </figure>
        </details>
        <details v-if="projectReport?.missing.length" class="importedMedia">
          <summary>缺失 {{ projectReport.missing.length }} 份素材</summary>
          <ul><li v-for="path in projectReport.missing" :key="path">{{ path }}</li></ul>
        </details>
      </aside>
    </div>
    <section v-else class="emptyCanvas">
      <h1>我的项目</h1>
      <p>新建画布，或从桌面零幕的画布库导入已导出的 JSON。</p>
    </section>
  </main>
  <footer class="dataNotice">
    <details>
      <summary>画布与素材的数据说明</summary>
      <p>画布和素材默认仅账号内可见。发布分享时，持有链接的人可查看你选择公开的内容。画布移入回收站后，已有分享链接立即失效。</p>
      <p>发起 AI 生成时，节点提示词和连到生成节点的文本会发送给 Agnes。图生视频还会向 Agnes 提供所选首帧的临时访问链接。开启人工审核后，站主可查看待审输入和结果。</p>
      <p>永久删除会清除预发布数据库中的画布内容和素材。站内备份滚动保留 30 天，已生成的站外加密备份由运维保管。站点会保留删除记录和用于核对账单的任务记录。</p>
    </details>
  </footer>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import canvasEditor from "./canvasEditor.vue";
import jobReview from "./jobReview.vue";
import generationScreeningPanel from "./generationScreeningPanel.vue";
import sharePanel from "./sharePanel.vue";
import shareReports from "./shareReports.vue";
import mediaPreview from "./mediaPreview.vue";
import { activeJobStates, canvasSchema, generationLabels, inspectCanvas, quotaUsd } from "./pilotCanvas";
import type { CanvasDocument, GenerationQuota, JobRequest, JobReview, ProjectUpdate, ProjectView } from "./pilotCanvas";
import type { ShareSelection, ShareView } from "./shareSnapshot";
import type { OperationsSummary } from "./operations";
import type { GenerationScreeningView, ScreeningDecision } from "./generationScreening";
import type { ShareReportsView } from "./shareModeration";
import type { TrashedProject } from "./projectLifecycle";

type AuthMode = "login" | "register" | "recover";
type AccountView = { username: string; canInvite: boolean; canGetRecoveryCode: boolean };
const authLabels = { login: "登录工作台", register: "接受邀请并注册", recover: "重设密码" };
const mode = ref<AuthMode>("login");
const account = ref<AccountView>();
const agnesReady = ref(false);
const generationPaused = ref(false);
const busy = ref(false);
const notice = ref("");
const password = ref("");
const username = ref("");
const accessCode = ref("");
const recoveryCode = ref("");
const inviteCode = ref("");
const projects = ref<Pick<ProjectView, "id" | "name">[]>([]);
const project = ref<ProjectView>();
const trashItems = ref<TrashedProject[]>();
const trashOpen = ref(false);
const editor = ref<InstanceType<typeof canvasEditor>>();
const importInput = ref<HTMLInputElement>();
const pendingImport = ref<{ name: string; canvas: CanvasDocument; report: ReturnType<typeof inspectCanvas> }>();
const jobHistory = computed(() => {
  const current = project.value;
  if (!current) return [];
  const assets = new Map(current.assets.map(asset => [asset.id, asset]));
  return current.jobs.map(job => ({ ...job, asset: job.assetId ? assets.get(job.assetId) : undefined })).reverse();
});
const projectReport = computed(() => project.value && inspectCanvas(project.value.canvas, project.value.assets.map(asset => asset.path)));
const mediaAssets = computed(() => project.value?.assets.filter(asset => (asset.mime.startsWith("image/") || asset.mime.startsWith("video/")) &&
  !project.value?.jobs.some(job => job.assetId === asset.id)) ?? []);
let refreshTimer: ReturnType<typeof setInterval>;
let refreshing = false;
let trashRequest = 0;

function assetUrl(id: string) { return `/api/assets/${encodeURIComponent(id)}`; }

function clearWorkspace() {
  account.value = undefined;
  project.value = undefined;
  projects.value = [];
  trashItems.value = undefined;
  trashOpen.value = false;
  trashRequest++;
  agnesReady.value = false;
  generationPaused.value = false;
  pendingImport.value = undefined;
  recoveryCode.value = "";
  inviteCode.value = "";
}

async function request<T>(path: string, body?: object, method = "POST"): Promise<T> {
  const response = await fetch(`/api${path}`, body instanceof File
    ? { method, headers: { "Content-Type": "application/octet-stream" }, body }
    : body ? { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : method === "POST" ? {} : { method });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && account.value && !editor.value?.hasUnsaved() && !editor.value?.hasPending()) clearWorkspace();
    const message = response.status === 401 && account.value ? "登录已过期，请在新标签页登录后重试" : result.message;
    throw Object.assign(new Error(message || "请求未完成，请重试"), { status: response.status });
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

async function loadProjects(preserveOpen = false) {
  const result = await request<{ projects: typeof projects.value; agnesReady: boolean; generationPaused: boolean; account: AccountView }>("/projects");
  projects.value = result.projects;
  agnesReady.value = result.agnesReady;
  generationPaused.value = result.generationPaused;
  account.value = result.account;
  if (preserveOpen && project.value && result.projects.some(item => item.id === project.value?.id)) return;
  const selected = new URLSearchParams(location.search).get("canvas");
  const id = result.projects.find(item => item.id === selected)?.id ?? result.projects[0]?.id;
  showProject(id ? await request<ProjectView>(`/projects/${id}`) : undefined);
}

function showProject(value: ProjectView | undefined) {
  project.value = value;
  const url = new URL(location.href);
  if (value) url.searchParams.set("canvas", value.id);
  else url.searchParams.delete("canvas");
  history.replaceState(null, "", url);
}

function setMode(value: AuthMode) {
  mode.value = value;
  accessCode.value = "";
  password.value = "";
  recoveryCode.value = "";
  notice.value = "";
}

function selectCode(event: FocusEvent) {
  (event.target as HTMLInputElement).select();
}

function authenticate() {
  return run(async () => {
    const credentials = { username: username.value, password: password.value };
    if (mode.value === "login") {
      await request("/login", credentials);
      password.value = "";
      await loadProjects();
      return;
    }
    const result = await request<{ recoveryCode: string }>(`/${mode.value}`, { ...credentials, code: accessCode.value });
    password.value = "";
    accessCode.value = "";
    recoveryCode.value = result.recoveryCode;
  });
}

function logout() {
  if (!canLeave()) return;
  return run(async () => {
    await request("/logout", {});
    clearWorkspace();
    setMode("login");
  });
}

function invite() {
  return run(async () => {
    const result = await request<{ code: string }>("/invitations", {});
    inviteCode.value = result.code;
  });
}

function issueRecoveryCode() {
  return run(async () => {
    const current = account.value;
    if (!current) return;
    const result = await request<{ recoveryCode: string }>("/recoveryCode", {});
    current.canGetRecoveryCode = false;
    recoveryCode.value = result.recoveryCode;
  });
}

function canLeave() {
  if (editor.value?.hasPending()) {
    notice.value = "正在保存或上传，请稍候";
    return false;
  }
  return !editor.value?.hasUnsaved() || window.confirm("当前画布有未保存的修改，确定离开吗？");
}

async function openProject(event: Event) {
  const select = event.target as HTMLSelectElement;
  const id = select.value;
  select.value = project.value?.id ?? "";
  if (!canLeave()) return;
  await run(async () => showProject(await request<ProjectView>(`/projects/${encodeURIComponent(id)}`)));
}

async function loadTrash() {
  const current = ++trashRequest;
  const result = await request<{ projects: TrashedProject[] }>("/projectTrash");
  if (current === trashRequest) trashItems.value = result.projects;
}

async function openTrash(event: Event) {
  trashOpen.value = (event.currentTarget as HTMLDetailsElement).open;
  if (!trashOpen.value || !account.value) return;
  try { await loadTrash(); }
  catch (error) { notice.value = error instanceof Error ? error.message : "无法打开回收站"; }
}

function trashProject() {
  const current = project.value;
  if (!current || !canLeave() || !window.confirm(`将「${current.name}」移入回收站？你可以恢复画布，已有的分享链接会立即失效。`)) return;
  return run(async () => {
    await request(`/projects/${current.id}`, undefined, "DELETE");
    projects.value = projects.value.filter(item => item.id !== current.id);
    showProject(undefined);
    if (trashOpen.value) await loadTrash();
    await loadProjects();
  });
}

function restoreProject(id: string) {
  return run(async () => {
    await request(`/projectTrash/${id}/restore`, {}, "POST");
    await loadTrash();
    await loadProjects(true);
  });
}

function purgeProject(item: TrashedProject) {
  if (!window.confirm(`永久删除「${item.name}」及其素材？完成后无法从回收站恢复。`)) return;
  return run(async () => {
    await request(`/projectTrash/${item.id}`, undefined, "DELETE");
    await loadTrash();
  });
}

async function addProject(name: string, canvas: object) {
  const value = await request<ProjectView>("/projects", { name, canvas });
  projects.value.unshift({ id: value.id, name: value.name });
  showProject(value);
}

function createCanvas() {
  if (!canLeave()) return;
  return run(() => addProject("未命名画布", { toonflowCanvas: true, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }));
}

function importCanvas(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  return run(async () => {
    pendingImport.value = undefined;
    if (file.size > 29 * 1024 * 1024) throw new Error("画布导出文件超过 29 MB，请先移除大素材");
    let raw: unknown;
    try { raw = JSON.parse((await file.text()).replace(/^\uFEFF/, "")); }
    catch { throw new Error("文件不是有效的 JSON"); }
    const parsed = canvasSchema.safeParse(raw);
    if (!parsed.success) throw new Error(parsed.error.issues.find(issue => issue.code === "custom" && !issue.path.length)?.message || "文件不是有效的零幕画布");
    const canvas = parsed.data;
    pendingImport.value = {
      name: file.name.replace(/\.json$/i, "").trim().slice(0, 120) || "导入画布",
      canvas, report: inspectCanvas(canvas, (canvas.bundledAssets ?? []).map(asset => asset.path)),
    };
  });
}

function confirmImport() {
  const selected = pendingImport.value;
  if (!selected || !canLeave()) return;
  return run(async () => {
    await addProject(selected.name, selected.canvas);
    pendingImport.value = undefined;
  });
}

function setProjectResult(updated: ProjectView) {
  const item = projects.value.find(value => value.id === updated.id);
  if (item) item.name = updated.name;
  if (project.value?.id === updated.id && project.value.revision <= updated.revision) project.value = updated;
  return updated;
}

async function saveProject(id: string, update: ProjectUpdate) {
  return setProjectResult(await request<ProjectView>(`/projects/${id}`, update, "PUT"));
}

async function reloadProject(id: string) {
  return setProjectResult(await request<ProjectView>(`/projects/${id}`));
}

function loadShare(id: string) {
  return request<{ share: ShareView | null; blocked: boolean }>(`/projects/${id}/share`);
}

function publishShare(id: string, selection: ShareSelection) {
  return request<{ share: ShareView | null }>(`/projects/${id}/share`, selection, "PUT");
}

function revokeShare(id: string) {
  return request<{ share: ShareView | null }>(`/projects/${id}/share`, undefined, "DELETE");
}

function loadShareReports() {
  return request<ShareReportsView>("/shareReports");
}

function reviewShareReport(id: string, action: "dismiss" | "remove") {
  return request<ShareReportsView>(`/shareReports/${id}`, { action });
}

function releaseShareRestriction(id: string) {
  return request<ShareReportsView>(`/shareReports/restrictions/${id}`, {});
}

async function uploadAsset(id: string, kind: "image" | "video", file: File) {
  const params = new URLSearchParams({ name: file.name, kind });
  const asset = await request<ProjectView["assets"][number]>(`/projects/${id}/assets?${params}`, file);
  if (project.value?.id === id && !project.value.assets.some(item => item.id === asset.id)) {
    project.value = { ...project.value, assets: [...project.value.assets, asset] };
  }
  return asset;
}

async function submitJob(id: string, input: JobRequest) {
  setProjectResult(await request<ProjectView>(`/projects/${id}/jobs`, input));
}

async function cancelJob(id: string, job: string) {
  setProjectResult(await request<ProjectView>(`/projects/${id}/jobs/${job}/cancel`, {}));
}

type ReviewList = { jobs: JobReview[]; quota: GenerationQuota };
function loadScreening() {
  return request<GenerationScreeningView>("/generationScreening");
}

function recordScreening(id: string, decision: ScreeningDecision) {
  return request<GenerationScreeningView>(`/generationScreening/${id}`, decision);
}

function loadReviews() {
  return request<ReviewList>("/generationReview");
}

async function loadOperations() {
  const result = await request<OperationsSummary>("/operations");
  generationPaused.value = result.paused;
  return result;
}

async function setGenerationPaused(paused: boolean) {
  const result = await request<OperationsSummary>("/operations/generation", { paused }, "PUT");
  generationPaused.value = result.paused;
  return result;
}

async function recordReview(id: string, input: object) {
  const result = await request<ReviewList>(`/generationReview/${id}`, input);
  const current = project.value;
  if (current) {
    project.value = { ...current, quota: result.quota };
    if (current.jobs.some(job => job.id === id)) await reloadProject(current.id);
  }
  return result;
}

async function refreshJobs() {
  const current = project.value;
  if (busy.value || refreshing || !account.value || !current?.jobs.some(job => activeJobStates.includes(job.state))) return;
  refreshing = true;
  try {
    const next = await request<ProjectView>(`/projects/${current.id}`);
    if (!busy.value && project.value === current) setProjectResult(next);
    if (notice.value === "查询任务暂时失败，稍后会继续查询") notice.value = "";
  } catch {
    notice.value = account.value ? "查询任务暂时失败，稍后会继续查询" : "登录已过期，请重新登录";
  } finally {
    refreshing = false;
  }
}

function warnUnsaved(event: BeforeUnloadEvent) {
  if (!editor.value?.hasUnsaved() && !editor.value?.hasPending()) return;
  event.preventDefault();
  event.returnValue = true;
}

onMounted(async () => {
  window.addEventListener("beforeunload", warnUnsaved);
  try { await loadProjects(); }
  catch (error) { if (account.value) notice.value = error instanceof Error ? error.message : "画布读取失败"; }
  refreshTimer = setInterval(() => void refreshJobs(), 4_000);
});
onUnmounted(() => {
  clearInterval(refreshTimer);
  window.removeEventListener("beforeunload", warnUnsaved);
});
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
button.secondary { color: var(--primary); border-color: var(--line); background: var(--paper); }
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
.dataNotice {
  margin: 0 auto;
  max-width: 1700px;
  padding: 4px clamp(12px, 3.2vw, 48px) 24px;
  font-size: .88rem;

  summary { cursor: pointer; }
  p { margin-top: 6px; max-width: 72ch; }
}
.topBar {
  display: flex;
  align-items: center;
  gap: 15px;
  padding: 9px clamp(16px, 3.2vw, 48px);
  min-height: 58px;
  background: #173b37;
  color: #effaf7;

  .wordmark { font-weight: 750; font-size: 1.4rem; letter-spacing: .08em; }
  .accountName { margin-left: auto; }
  .quiet { border-color: #79a19a; background: transparent; }
}
.loginPage {
  display: grid;
  place-items: center;
  min-height: 68vh;
  padding: 24px;

  .loginForm {
    width: min(100%, 420px);
    background: var(--paper);
    padding: 30px;
    border: 1px solid var(--line);
    display: grid;
    gap: 12px;

    .fieldHint, .authLinks { font-size: .88rem; }
    .authLinks {
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;

      button { background: transparent; color: var(--primary); padding-inline: 0; text-decoration: underline; }
    }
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
    .projectActions { display: flex; flex-wrap: wrap; gap: 8px; }
  }
  .accountTools, .trashPanel {
    margin-top: 12px;
    width: min(100%, 520px);
    padding: 8px 12px;
    border: 1px solid var(--line);
    background: var(--paper);

    summary { cursor: pointer; }
    .accountActions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    .codeField { display: grid; gap: 4px; margin-top: 8px; }
  }
  .trashPanel {
    p, ul { margin: 8px 0 0; }
    ul { list-style: none; padding: 0; }
    li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding: 6px 0;

      span { flex: 1 1 160px; overflow-wrap: anywhere; }
    }
    .danger { color: #842c22; border-color: #d4a89f; background: var(--paper); }
  }
  .importReview {
    display: grid;
    gap: 8px;
    margin-top: 16px;
    padding: 12px;
    max-width: 720px;
    overflow-wrap: anywhere;
    background: var(--paper);
    border: 1px solid var(--line);
    h2 { font-size: 1rem; }
    .importActions { display: flex; gap: 8px; }
  }
  .emptyCanvas { padding: clamp(28px, 8vw, 96px) 18px; text-align: center; }
  .workArea {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(290px, 355px);
    margin-top: 16px;
    border: 1px solid var(--line);
    background: var(--paper);

    .workflow {
      min-width: 0;
      border-left: 1px solid var(--line);

      .step, .importedMedia {
        display: grid;
        gap: 8px;
        padding: 17px;
        border-bottom: 1px solid var(--line);

        h2 { font-size: 1rem; }
        label, figcaption, p, li { font-size: .88rem; overflow-wrap: anywhere; }
        textarea { width: 100%; resize: vertical; }
        .taskItem { padding-top: 8px; border-top: 1px solid var(--line); }
        --mediaPreviewHeight: 250px;
        figure { margin-top: 10px; }
      }
    }
  }
  .notice { background: #ffefce; color: #663916; padding: 10px 14px; margin-top: 8px; }
}
@media (max-width: 980px) {
  .workspace .workArea {
    grid-template-columns: minmax(0, 1fr);
    .workflow { border-left: 0; border-top: 1px solid var(--line); }
  }
}
</style>
