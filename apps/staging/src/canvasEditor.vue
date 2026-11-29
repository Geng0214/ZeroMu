<template>
  <section class="editor" aria-label="零幕画布编辑器">
    <div class="editorBar">
      <label class="nameField">
        画布名称
        <input v-model="name" maxlength="120" required />
      </label>
      <div class="editorActions">
        <label>
          <span class="visuallyHidden">节点类型</span>
          <select v-model="newType">
            <option v-for="(label, type) in coreNodes" :key="type" :value="type">{{ label }}</option>
          </select>
        </label>
        <button :disabled="canvas.nodes.length >= 500" type="button" @click="addNode">添加节点</button>
        <button class="secondary" :disabled="!canvas.nodes.length" type="button" @click="fitCanvas">适应画布</button>
      </div>
      <div class="saveState">
        <span role="status">{{ saveStatus }}</span>
        <button v-if="saveError && !conflict" class="secondary" :disabled="!name.trim()" type="button" @click="saveDraft">重试保存</button>
        <button v-if="conflict" class="secondary" type="button" @click="reloadDraft">重新载入本地版本</button>
        <button v-if="saveError && dirty" class="secondary" type="button" @click="downloadDraft">下载当前修改</button>
      </div>
    </div>
    <p v-if="saveError" class="editorError" role="alert">{{ saveError }}</p>
    <div class="canvasArea">
      <div ref="pane" class="canvasPane">
        <vue-flow
          :id="project.id"
          :nodes="graphNodes"
          :edges="graphEdges"
          :defaultViewport="initialViewport"
          :minZoom="0.015"
          :maxZoom="4"
          :deleteKeyCode="null"
          :edgesUpdatable="false"
          @nodeDragStop="moveNodes"
          @nodeClick="selectNode"
          @edgeClick="selectEdge"
          @paneClick="clearSelection"
          @connect="connect"
          @viewportChangeEnd="updateViewport"
        >
          <template #node-stage="entry">
            <div class="nodeCard" :class="{ activeNode: entry.id === selectedNodeId, unknownNode: !entry.data.editable }">
              <handle v-for="(port, index) in entry.data.inputs" :id="port" :key="port" type="target" :position="Position.Left"
                :connectable="entry.data.editable" :style="{ top: portPosition(Number(index), entry.data.inputs.length) }" />
              <button class="nodeBody" type="button" @click="openNode(entry.id)">
                <span class="nodeKind">{{ entry.data.kind }}</span>
                <strong>{{ entry.data.label }}</strong>
                <span v-if="entry.data.asset?.generated" class="nodeKind">AI 生成</span>
                <img v-if="entry.data.asset?.mime.startsWith('image/')" :src="assetUrl(entry.data.asset.id)" alt="" draggable="false" />
                <span v-else-if="entry.data.asset" class="nodeExcerpt">{{ fileName(entry.data.asset.path) }}</span>
                <span v-else-if="entry.data.excerpt" class="nodeExcerpt">{{ entry.data.excerpt }}</span>
              </button>
              <handle v-for="(port, index) in entry.data.outputs" :id="port" :key="port" type="source" :position="Position.Right"
                :connectable="entry.data.editable" :style="{ top: portPosition(Number(index), entry.data.outputs.length) }" />
            </div>
          </template>
        </vue-flow>
      </div>
      <div v-if="selectedNode || selectedEdge" class="inspector" aria-label="节点与连线属性">
        <template v-if="selectedNode">
          <div class="inspectorHeading">
            <strong>{{ selectedType ? coreNodes[selectedType] : '只读节点' }}</strong>
            <div class="inspectorActions">
              <button v-if="selectedType" class="secondary" type="button" @click="removeNode">删除节点</button>
              <button class="secondary" type="button" aria-label="关闭属性" @click="clearSelection">关闭</button>
            </div>
          </div>
          <template v-if="selectedType">
            <label>
              节点名称
              <input :value="nodeLabel(selectedNode)" maxlength="120" @input="editField('label', $event)" />
            </label>
            <label v-if="textField">
              {{ textField === "textSnapshot" ? "文本内容" : "生成提示词" }}
              <textarea :value="canvasText(selectedNode)" :maxlength="textField === 'textSnapshot' ? 30000 : 1800" rows="4"
                @input="editField(textField, $event)" />
            </label>
            <div v-if="selectedMediaKind" class="mediaFields">
              <label>
                画布素材
                <select :value="selectedAsset?.id || ''" @change="chooseAsset">
                  <option value="" disabled>选择已有素材</option>
                  <option v-for="asset in matchingAssets" :key="asset.id" :value="asset.id">{{ fileName(asset.path) }}</option>
                </select>
              </label>
              <label>
                {{ uploading ? "正在保存素材" : "添加本地素材" }}
                <input type="file" :accept="selectedMediaKind === 'image' ? 'image/png,image/jpeg,image/webp' : 'video/mp4,video/webm'"
                  :disabled="uploading" @change="uploadMedia" />
              </label>
              <mediaPreview v-if="selectedAsset" :src="assetUrl(selectedAsset.id)" :mime="selectedAsset.mime"
                :assetId="selectedAsset.id" :label="nodeLabel(selectedNode)" :generated="selectedAsset.generated" />
            </div>
            <label v-if="connectableNodes.length">
              连接到
              <select value="" @change="linkToNode">
                <option value="" disabled>选择目标节点</option>
                <option v-for="node in connectableNodes" :key="node.id" :value="node.id">{{ nodeLabel(node) }}</option>
              </select>
            </label>
            <div v-if="selectedMediaKind" class="generationControls">
              <label v-if="selectedMediaKind === 'video'">
                视频首帧
                <select v-model="sourceAssetId">
                  <option value="">使用连入的图片节点</option>
                  <option v-for="asset in imageAssets" :key="asset.id" :value="asset.id">{{ fileName(asset.path) }}</option>
                </select>
              </label>
              <p>{{ selectedMediaKind === "image" ? "1K · 1 张" : "720P · 5 秒" }}，目录价预占 {{ quotaUsd(generationEstimate[selectedMediaKind]) }}</p>
              <p v-if="promptLength > 1800" class="editorError">节点和连入文本合计最多 1800 字。</p>
              <p v-if="selectedJob" role="status">{{ generationLabels[selectedJob.state] }}{{ selectedJob.message ? `。 ${selectedJob.message}` : "" }}</p>
              <div class="inspectorActions">
                <button :disabled="!canGenerate" type="button" @click="startGeneration">
                  {{ selectedJob ? "再次生成" : selectedMediaKind === "image" ? "生成图片" : "生成 5 秒视频" }}
                </button>
                <button v-if="selectedJob?.state === 'queued'" :disabled="starting" class="secondary" type="button" @click="cancelSelectedJob">取消排队</button>
              </div>
            </div>
          </template>
          <p v-else>{{ nodeLabel(selectedNode) }}（{{ selectedNode.type || "未指定类型" }}）的原始内容已保留。</p>
        </template>
        <template v-else-if="selectedEdge">
          <div class="inspectorHeading">
            <strong>{{ edgeName(selectedEdge) }}</strong>
            <div class="inspectorActions">
              <button class="secondary" type="button" @click="removeEdge">删除连线</button>
              <button class="secondary" type="button" aria-label="关闭属性" @click="clearSelection">关闭</button>
            </div>
          </div>
        </template>
        <p v-if="editError" class="editorError" role="alert">{{ editError }}</p>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from "vue";
import { Handle, Position, useVueFlow, VueFlow } from "@vue-flow/core";
import type { Connection, EdgeMouseEvent, Node, NodeDragEvent, NodeMouseEvent } from "@vue-flow/core";
import mediaPreview from "./mediaPreview.vue";
import { activeJobStates, bindNodeAsset, canvasAsset, canvasText, coreNodes, coreType, generationEstimate, generationLabels,
  linkedText, maxUploadBytes, nodeMediaKind, normalNodeData, quotaUsd } from "./pilotCanvas";
import type { CanvasNode, CanvasView, CoreNode, JobRequest, ProjectUpdate, ProjectView } from "./pilotCanvas";

type Asset = ProjectView["assets"][number];
type MediaKind = NonNullable<ReturnType<typeof nodeMediaKind>>;
type Edge = CanvasView["edges"][number];
const props = defineProps<{
  project: ProjectView;
  saveProject: (id: string, update: ProjectUpdate) => Promise<ProjectView>;
  reloadProject: (id: string) => Promise<ProjectView>;
  uploadAsset: (id: string, kind: MediaKind, file: File) => Promise<Asset>;
  agnesReady: boolean;
  assetUrl: (id: string) => string;
  exportDraft: (canvas: CanvasView, name: string) => Promise<void>;
  submitJob: (id: string, request: JobRequest) => Promise<void>;
  cancelJob: (id: string, job: string) => Promise<void>;
}>();

const flow = useVueFlow({ id: props.project.id });
const name = ref(props.project.name);
const canvas = shallowRef(props.project.canvas);
const initialViewport = props.project.canvas.viewport;
const revision = ref(props.project.revision);
const pane = ref<HTMLElement>();
const selectedNodeId = ref("");
const selectedEdgeId = ref("");
const newType = ref<CoreNode>("remote-textNode");
const saving = ref(false);
const uploading = ref(false);
const starting = ref(false);
const reloading = ref(false);
const sourceAssetId = ref("");
const editError = ref("");
const saveError = ref("");
const conflict = ref(false);
const changed = ref(0);
const saved = ref(0);
const dirty = computed(() => changed.value !== saved.value);
const saveStatus = computed(() => {
  if (saving.value) return "保存中";
  if (conflict.value) return "出现保存冲突";
  if (saveError.value) return "保存失败";
  if (dirty.value) return name.value.trim() ? "等待自动保存" : "请填写画布名称";
  return "已保存到本机";
});
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saveTask: Promise<void> | undefined;
let resetting = false;
let disposed = false;

const selectedNode = computed(() => canvas.value.nodes.find(node => node.id === selectedNodeId.value));
const selectedEdge = computed(() => canvas.value.edges.find(edge => edge.id === selectedEdgeId.value));
const selectedType = computed(() => coreType(selectedNode.value?.type));
const selectedMediaKind = computed(() => nodeMediaKind(selectedType.value));
const selectedAsset = computed(() => selectedNode.value && nodeAsset(selectedNode.value));
const matchingAssets = computed(() => props.project.assets.filter(asset => asset.mime.startsWith(`${selectedMediaKind.value}/`)));
const imageAssets = computed(() => props.project.assets.filter(asset => asset.mime.startsWith("image/")));
const selectedJob = computed(() => props.project.jobs.findLast(job => job.nodeId === selectedNodeId.value));
const promptLength = computed(() => selectedNode.value ? linkedText(canvas.value, selectedNode.value).length : 0);
const canGenerate = computed(() => {
  const node = selectedNode.value;
  const kind = selectedMediaKind.value;
  const job = selectedJob.value;
  if (!props.agnesReady || !node || !kind || starting.value || uploading.value || conflict.value ||
    !promptLength.value || promptLength.value > 1800 || props.project.quota.remaining < generationEstimate[kind]) return false;
  if (job && (activeJobStates.includes(job.state) || job.state === "unknown" || job.chargeState === "held")) return false;
  return kind === "image" || !!sourceAssetId.value || canvas.value.edges.some(edge => edge.target === node.id &&
    canvas.value.nodes.some(item => item.id === edge.source && nodeAsset(item)?.mime.startsWith("image/")));
});
const textField = computed(() => {
  if (selectedType.value === "remote-textNode") return "textSnapshot";
  if (selectedMediaKind.value) return "prompt";
});
const connectableNodes = computed(() => canvas.value.nodes.filter(node => node.id !== selectedNodeId.value && coreType(node.type)));

function fileName(path: string) { return path.split("/").at(-1) ?? path; }
function outputKey(node: CanvasNode) { return nodeMediaKind(node.type) ?? "text"; }

function nodeLabel(node: CanvasNode) {
  const data = normalNodeData(node.data);
  const kind = coreType(node.type);
  const label = data.label ?? data.title;
  return typeof label === "string" ? label : kind ? coreNodes[kind] : node.type || "未知节点";
}

const mediaById = computed(() => new Map(props.project.assets.map(asset => [asset.id, asset])));
function nodeAsset(node: CanvasNode) {
  return canvasAsset(node, props.project.assets);
}

function graphPorts(node: CanvasNode, direction: "source" | "target", edgePorts: (string | null)[]) {
  const data = normalNodeData(node.data);
  const handles = Array.isArray(data.handles) ? data.handles.map(normalNodeData) : [];
  const ports = handles.filter(handle => handle.type === direction && typeof handle.id === "string").map(handle => handle.id as string);
  if (coreType(node.type)) ports.push(direction === "source" ? outputKey(node) : "in");
  return [...new Set([...ports, ...edgePorts])];
}

const graphNodes = computed<Node[]>(() => {
  const inputs = new Map<string, (string | null)[]>();
  const outputs = new Map<string, (string | null)[]>();
  for (const edge of canvas.value.edges) {
    if (!inputs.has(edge.target)) inputs.set(edge.target, []);
    if (!outputs.has(edge.source)) outputs.set(edge.source, []);
    inputs.get(edge.target)!.push(edge.targetHandle ?? null);
    outputs.get(edge.source)!.push(edge.sourceHandle ?? null);
  }
  return canvas.value.nodes.map(node => {
    const kind = coreType(node.type);
    return {
      id: node.id, position: { ...node.position }, type: "stage", draggable: !!kind, connectable: !!kind,
      data: {
        label: nodeLabel(node), kind: kind ? coreNodes[kind] : "只读节点", editable: !!kind,
        excerpt: canvasText(node).slice(0, 180), asset: nodeAsset(node),
        inputs: graphPorts(node, "target", inputs.get(node.id) ?? []),
        outputs: graphPorts(node, "source", outputs.get(node.id) ?? []),
      },
    };
  });
});
const graphEdges = computed(() => canvas.value.edges.map(({ id, source, target, sourceHandle, targetHandle }) => ({
  id, source, target, sourceHandle, targetHandle, selected: id === selectedEdgeId.value,
})));

function portPosition(index: number, size: number) { return `${(index + 1) * 100 / (size + 1)}%`; }
function edgeName(edge: Edge) {
  const source = canvas.value.nodes.find(node => node.id === edge.source);
  const target = canvas.value.nodes.find(node => node.id === edge.target);
  return `${source ? nodeLabel(source) : edge.source} → ${target ? nodeLabel(target) : edge.target}`;
}

function clearSelection() {
  selectedNodeId.value = "";
  selectedEdgeId.value = "";
  editError.value = "";
  sourceAssetId.value = "";
}

function openNode(id: string) {
  if (selectedNodeId.value === id) return;
  clearSelection();
  selectedNodeId.value = id;
}
function selectNode({ node }: NodeMouseEvent) { openNode(node.id); }
function selectEdge({ edge }: EdgeMouseEvent) {
  clearSelection();
  selectedEdgeId.value = edge.id;
}

function updateCanvas(patch: Partial<CanvasView>) { canvas.value = { ...canvas.value, ...patch }; }
function addNode() {
  if (canvas.value.nodes.length >= 500) return;
  const type = newType.value;
  const rect = pane.value?.getBoundingClientRect();
  const center = rect ? flow.screenToFlowCoordinate({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 0, y: 0 };
  const id = crypto.randomUUID();
  const offset = canvas.value.nodes.length % 6 * 22;
  updateCanvas({ nodes: [...canvas.value.nodes, {
    id, type, position: { x: center.x - 95 + offset, y: center.y - 35 + offset }, data: { label: coreNodes[type] },
  }] });
  openNode(id);
}

function moveNodes(event: NodeDragEvent) {
  const moved = new Map(event.nodes.map(node => [node.id, { ...node.position }]));
  const nodes = canvas.value.nodes.map(node => {
    const position = moved.get(node.id);
    return coreType(node.type) && position && (node.position.x !== position.x || node.position.y !== position.y) ? { ...node, position } : node;
  });
  if (nodes.some((node, index) => node !== canvas.value.nodes[index])) updateCanvas({ nodes });
}

function updateViewport(viewport: CanvasView["viewport"]) {
  const current = canvas.value.viewport;
  if (!resetting && (viewport.x !== current.x || viewport.y !== current.y || viewport.zoom !== current.zoom)) updateCanvas({ viewport: { ...viewport } });
}

async function fitCanvas() {
  await flow.fitView({ padding: 0.16 });
  updateViewport(flow.viewport.value);
}

function connect(connection: Connection) {
  const { source, target, sourceHandle, targetHandle } = connection;
  if (source === target || ![source, target].every(id => coreType(canvas.value.nodes.find(node => node.id === id)?.type))) return;
  if (canvas.value.edges.length >= 1500) {
    editError.value = "画布已达到 1500 条连线";
    return;
  }
  if (canvas.value.edges.some(edge => edge.source === source && edge.target === target && (edge.sourceHandle ?? null) === (sourceHandle ?? null)
    && (edge.targetHandle ?? null) === (targetHandle ?? null))) return;
  const id = crypto.randomUUID();
  updateCanvas({ edges: [...canvas.value.edges, { id, source, target, sourceHandle, targetHandle }] });
}

function linkToNode(event: Event) {
  const input = event.target as HTMLSelectElement;
  const node = selectedNode.value;
  if (node) connect({ source: node.id, target: input.value, sourceHandle: outputKey(node), targetHandle: "in" });
  input.value = "";
}

function removeEdge() {
  updateCanvas({ edges: canvas.value.edges.filter(edge => edge.id !== selectedEdgeId.value) });
  clearSelection();
}

function removeNode() {
  const id = selectedNodeId.value;
  if (!selectedType.value || !window.confirm("删除这个节点及与它相连的线？")) return;
  updateCanvas({
    nodes: canvas.value.nodes.filter(node => node.id !== id),
    edges: canvas.value.edges.filter(edge => edge.source !== id && edge.target !== id),
  });
  clearSelection();
}

function changeNode(id: string, values: Record<string, unknown>) {
  updateCanvas({ nodes: canvas.value.nodes.map(node => node.id === id
    ? { ...node, data: { ...normalNodeData(node.data), ...values } }
    : node) });
}

function editField(field: string, event: Event) {
  const value = (event.target as HTMLInputElement | HTMLTextAreaElement).value;
  changeNode(selectedNodeId.value, field === "prompt"
    ? { prompt: value, promptModel: value.split("\n").map(text => [{ type: "Write", text }]) }
    : { [field]: value });
}

function attachAsset(id: string, kind: MediaKind, asset: Asset) {
  const node = canvas.value.nodes.find(node => node.id === id);
  if (!node) return;
  changeNode(id, bindNodeAsset(node, kind, asset));
}

function chooseAsset(event: Event) {
  const asset = mediaById.value.get((event.target as HTMLSelectElement).value);
  if (asset && selectedMediaKind.value) attachAsset(selectedNodeId.value, selectedMediaKind.value, asset);
}

async function uploadMedia(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  const kind = selectedMediaKind.value;
  const id = selectedNodeId.value;
  if (!file || !kind || uploading.value) return;
  editError.value = "";
  if (file.size > maxUploadBytes) {
    editError.value = "单个文件最多 24 MB";
    return;
  }
  uploading.value = true;
  try { attachAsset(id, kind, await props.uploadAsset(props.project.id, kind, file)); }
  catch (error) { editError.value = error instanceof Error ? error.message : "素材保存失败，请重试"; }
  finally { uploading.value = false; }
}

function queueSave() {
  clearTimeout(saveTimer);
  if (dirty.value && !saving.value && !conflict.value && name.value.trim()) saveTimer = setTimeout(() => void saveDraft(), 650);
}

watch([name, canvas], () => {
  if (resetting) return;
  changed.value++;
  if (!conflict.value) saveError.value = "";
  queueSave();
}, { flush: "sync" });

function saveDraft() {
  if (saveTask) return saveTask;
  if (!dirty.value || conflict.value || !name.value.trim()) return;
  const sequence = changed.value;
  saving.value = true;
  saveError.value = "";
  saveTask = props.saveProject(props.project.id, { name: name.value, canvas: canvas.value, revision: revision.value }).then(result => {
    revision.value = result.revision;
    saved.value = sequence;
  }).catch(error => {
    conflict.value = (error as { status?: number }).status === 409;
    saveError.value = error instanceof Error ? error.message : "自动保存失败，请重试";
  }).finally(() => {
    saveTask = undefined;
    saving.value = false;
    if (!disposed && changed.value !== sequence) queueSave();
    syncCleanCanvas();
  });
  return saveTask;
}

function syncCleanCanvas() {
  if (dirty.value || saving.value || reloading.value || props.project.revision <= revision.value) return;
  resetting = true;
  revision.value = props.project.revision;
  name.value = props.project.name;
  canvas.value = props.project.canvas;
  resetting = false;
}
watch(() => props.project.revision, syncCleanCanvas);

async function startGeneration() {
  const kind = selectedMediaKind.value;
  const nodeId = selectedNodeId.value;
  if (!canGenerate.value || !kind || !nodeId) return;
  const input: JobRequest = { kind, nodeId, afterJobId: selectedJob.value?.id, sourceAssetId: kind === "video" ? sourceAssetId.value || undefined : undefined };
  if (input.afterJobId && !window.confirm(`重新生成会另预占 ${quotaUsd(generationEstimate[kind])}。继续吗？`)) return;
  starting.value = true;
  editError.value = "";
  try {
    await saveDraft();
    if (dirty.value && !saveError.value) await saveDraft();
    if (dirty.value) throw new Error("请先保存当前画布修改，再生成");
    await props.submitJob(props.project.id, input);
  } catch (error) {
    editError.value = error instanceof Error ? error.message : "提交未确认，请检查任务记录";
  } finally { starting.value = false; }
}

async function cancelSelectedJob() {
  const job = selectedJob.value;
  if (!job || starting.value) return;
  starting.value = true;
  editError.value = "";
  try { await props.cancelJob(props.project.id, job.id); }
  catch (error) { editError.value = error instanceof Error ? error.message : "取消未完成"; }
  finally { starting.value = false; }
}

async function reloadDraft() {
  if (reloading.value || !window.confirm("载入本地版本会丢弃本页未保存的修改。继续吗？")) return;
  const sequence = changed.value;
  reloading.value = true;
  try {
    const latest = await props.reloadProject(props.project.id);
    if (changed.value !== sequence) {
      saveError.value = "加载时本页产生了新修改，当前草稿仍已保留";
      return;
    }
    resetting = true;
    name.value = latest.name;
    canvas.value = latest.canvas;
    saved.value = changed.value;
    revision.value = latest.revision;
    await flow.setViewport(latest.canvas.viewport);
    saveError.value = "";
    conflict.value = false;
    clearSelection();
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : "本地版本读取失败";
  } finally {
    resetting = false;
    reloading.value = false;
  }
}

async function downloadDraft() {
  try { await props.exportDraft(canvas.value, name.value); }
  catch (error) { editError.value = error instanceof Error ? error.message : "导出失败"; }
}

defineExpose({
  hasUnsaved: () => dirty.value,
  hasPending: () => saving.value || uploading.value || starting.value || reloading.value,
  flush: async () => {
    await saveDraft();
    if (dirty.value && !saveError.value) await saveDraft();
    return !dirty.value;
  },
});
onUnmounted(() => {
  disposed = true;
  clearTimeout(saveTimer);
});
</script>

<style scoped>
.visuallyHidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.editor {
  min-width: 0;
  .editorBar {
    display: flex;
    align-items: flex-end;
    flex-wrap: wrap;
    gap: 12px;
    padding: 12px;
    border-bottom: 1px solid var(--line);

    .nameField { display: grid; gap: 3px; font-size: .85rem; }
    .editorActions, .saveState { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
    .saveState { margin-left: auto; min-height: 39px; font-size: .85rem; color: #245a52; }
  }
  .secondary { background: var(--paper); color: var(--ink); border-color: var(--line); }
  .canvasArea { position: relative; }
  .canvasPane {
    height: clamp(350px, 62vh, 760px);
    background: radial-gradient(#a8beb4 1px, transparent 1px) 0 0 / 20px 20px #eaf0eb;
    .nodeCard {
      width: 195px;
      border: 1px solid #65877b;
      border-radius: 9px;
      background: #fcfdf9;
      box-shadow: 0 2px 12px #163d3710;

      &.activeNode { border-color: #0b6757; outline: 2px solid #1a7869; }
      &.unknownNode { border-style: dashed; }
      .nodeBody {
        display: grid;
        gap: 3px;
        width: 100%;
        background: transparent;
        color: var(--ink);
        cursor: inherit;
        padding: 9px 11px;
        text-align: left;
        overflow-wrap: anywhere;
        .nodeKind { color: #356659; font-size: .75rem; }
        .nodeExcerpt { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; font-size: .78rem; }
        img { width: 100%; max-height: 98px; object-fit: contain; }
      }
    }
  }
  .inspector {
    position: absolute;
    right: 12px;
    bottom: 12px;
    z-index: 5;
    display: grid;
    gap: 10px;
    width: min(350px, calc(100% - 24px));
    max-height: calc(100% - 24px);
    overflow: auto;
    padding: 12px;
    background: var(--paper);
    border: 1px solid #9cb1a8;
    border-radius: 8px;
    box-shadow: 0 4px 18px #163d3724;
    .inspectorHeading { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .inspectorActions { display: flex; flex-wrap: wrap; gap: 5px; }
    label, .mediaFields { display: grid; gap: 5px; min-width: 0; }
    .generationControls { display: grid; gap: 7px; padding-top: 9px; border-top: 1px solid var(--line); font-size: .86rem; }
    textarea { resize: vertical; }
    .mediaFields { --mediaPreviewHeight: 260px; }
  }
  .editorError { padding: 8px 12px; background: #ffefce; color: #663916; }
}
</style>
