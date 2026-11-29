<template>
  <panel class="canvasMenuPanel" position="top-left">
    <el-card class="canvasMenu" shadow="never" :bodyStyle="{ padding: '0' }">
      <div class="menuContent">
        <el-popover v-model:visible="menuVisible" trigger="click" placement="bottom-start" :width="172" :showArrow="false">
          <template #reference><el-button class="menuIcon canvasTopButton" text aria-label="画布菜单" :aria-expanded="menuVisible" @keydown.esc.stop="menuVisible = false"><icon-menu-2 :size="20" :strokeWidth="1.75" /></el-button></template>
          <nav class="canvasMenuActions" aria-label="画布导航" @keydown.esc.stop="menuVisible = false">
            <router-link to="/home"><icon-home :size="16" aria-hidden="true" />回到主页</router-link>
            <el-popover v-model:visible="overviewVisible" trigger="click" placement="bottom-start" width="min(520px, calc(100vw - 32px))" :showArrow="false" popperClass="canvasOverviewPopover">
              <template #reference><button type="button" :aria-expanded="overviewVisible" @click="previewCanvas(activeCanvasId)"><icon-layout-grid :size="16" aria-hidden="true" />画布管理</button></template>
              <section class="canvasOverview" aria-label="画布预览" @keydown.stop @keydown.esc="overviewVisible = false">
                <header><strong>画布管理</strong><el-button text aria-label="关闭画布预览" @click="overviewVisible = false">关闭</el-button></header>
                <nav aria-label="选择预览画布"><button v-for="canvas in canvases" :key="canvas.id" type="button" :aria-pressed="previewId === canvas.id" @click="previewCanvas(canvas.id)">{{ canvas.name }}</button></nav>
                <p v-if="previewError" role="alert">{{ previewError }}</p>
                <canvasPreview v-else-if="previewDocument" :key="previewId" class="overviewFlow" :canvasDocument="previewDocument" />
                <footer><span>{{ previewDocument?.nodes.length ?? 0 }} 个节点 · {{ previewDocument?.edges.length ?? 0 }} 条连线</span><el-button :loading="previewLoading" :disabled="busy || previewLoading || !previewDocument" @click="handleSwitchCanvas(previewId); overviewVisible = false">{{ previewId === activeCanvasId ? '返回当前画布' : '打开此画布' }}</el-button></footer>
              </section>
            </el-popover>
          </nav>
        </el-popover>
        <el-popover v-model:visible="canvasListVisible" trigger="click" placement="bottom-start" :width="300" :showArrow="false" :disabled="!directory" popperClass="canvasPickerPopover"
          :popperOptions="{ strategy: 'fixed', modifiers: [{ name: 'preventOverflow', options: { rootBoundary: 'viewport', tether: false, altAxis: true, padding: 12 } }] }">
          <template #reference>
            <el-button class="canvasTrigger" :loading="busy" :disabled="busy || !directory" aria-label="画布列表" :title="activeCanvasName" :aria-expanded="canvasListVisible" @keydown.esc.stop="canvasListVisible = false">
              <span class="canvasName">{{ activeCanvasName }}</span><span class="canvasChevron" :class="{ expanded: canvasListVisible }"><icon-chevron-down :size="16" /></span>
            </el-button>
          </template>
          <div class="canvasPicker" @keydown.stop @keydown.esc="canvasListVisible = false">
            <div class="pickerHeader">
              <span>画布</span>
              <el-button class="addCanvasButton" text :icon="IconPlus" aria-label="新建画布" title="新建画布" :disabled="busy || editingId !== null || !directory" @click="handleAddCanvas" />
            </div>
            <el-scrollbar maxHeight="min(320px, 50dvh)">
              <div v-for="canvas in canvases" :key="canvas.id" class="canvasItem" :class="{ selected: activeCanvasId === canvas.id }">
                <el-input v-if="editingId === canvas.id" ref="nameInputs" v-model="canvasName" class="nameEditor" size="small" :disabled="busy" :maxlength="120" :aria-label="newCanvasId === canvas.id ? '新画布名称' : '画布名称'" @keydown.stop @keydown.enter="saveCanvas" @blur="saveCanvas" />
                <template v-else>
                  <button class="canvasChoice" type="button" :disabled="busy || editingId !== null" :aria-pressed="activeCanvasId === canvas.id" :title="canvas.name" @click="handleSwitchCanvas(canvas.id)">{{ canvas.name }}</button>
                  <div class="itemAction">
                    <icon-check v-if="activeCanvasId === canvas.id" class="selectedIcon" :size="18" aria-hidden="true" />
                    <el-button class="iconButton renameButton" text :icon="IconEdit" :disabled="busy || editingId !== null" :aria-label="`编辑 ${canvas.name}`" title="编辑" @click="editCanvas(canvas)" />
                    <el-button class="iconButton deleteButton" text type="danger" :icon="IconTrash" :disabled="busy || editingId !== null || canvases.length <= 1" :aria-label="`删除 ${canvas.name}`" :title="canvases.length <= 1 ? '至少保留一个画布' : '删除画布'" @click="removeCanvas(canvas)" />
                  </div>
                </template>
              </div>
            </el-scrollbar>
            <el-text v-if="renameError" type="danger" role="alert">{{ renameError }}</el-text>
          </div>
        </el-popover>
        <div v-if="activeCanvasId" class="canvasMeta">
          <el-popover v-model:visible="elementsVisible" trigger="click" placement="bottom-start" :width="300" :showArrow="false" popperClass="canvasElementsPopover"
            :popperOptions="{ strategy: 'fixed', modifiers: [{ name: 'preventOverflow', options: { rootBoundary: 'viewport', tether: false, altAxis: true, padding: 12 } }] }">
            <template #reference><button type="button" class="nodeCount" :aria-label="`画布元素，${nodeCount} 个节点`" :aria-expanded="elementsVisible" @keydown.esc.stop="elementsVisible = false">节点 {{ nodeCount }}</button></template>
            <div v-if="elementsVisible" @keydown.stop @keydown.esc="elementsVisible = false"><slot name="elements" /></div>
          </el-popover>
          <span class="statusDivider" aria-hidden="true"></span>
          <div class="canvasSaveStatus" :class="{ failed: saveStatus.includes('失败') }" role="status">
            <span :title="saveStatus">{{ saveStatus }}</span><button v-if="saveStatus.includes('失败')" type="button" @click="emit('retrySave')">重试保存</button>
          </div>
        </div>
      </div>
    </el-card>
  </panel>
</template>

<script setup lang="ts">
import axios from "axios";
import { useRoute } from "vue-router";
import { translate } from "@toonflow/i18n/vue";
import { computed, inject, nextTick, ref, shallowRef, watch, type ShallowRef } from "vue";
import { Panel, useVueFlow, type FlowExportObject } from "@vue-flow/core";
import { ElMessage, ElMessageBox, type InputInstance } from "element-plus";
import { IconEdit, IconCheck, IconChevronDown, IconPlus, IconTrash, IconMenu2, IconHome, IconLayoutGrid } from "@tabler/icons-vue";
import { canvasDraftKey, clearCanvasDraft } from "@/lib/canvasDraft";
import { trashCanvasFile, validateCanvas, validCanvasName } from "@/pages/canvasLibrary/canvasTransfer";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { getCanvasAssetDirectories, isCanvasFile, canvasContentName, canvasInfoName, isFolderCanvasId, canvasFolderOf, readCanvasInfo, writeCanvasInfo } from "@/pages/workspace/canvasFile";
import { canvasLayout } from "@/lib/canvasStorage";
import createNumberedCanvas from "@/pages/workspace/createCanvas";
import canvasPreview from "@/pages/canvasLibrary/canvasPreview.vue";
import type { CanvasDocument } from "@/pages/canvasLibrary/canvasTransfer";

const props = defineProps<{
  directory?: string;
  initialCanvasId?: string;
  saveStatus: string;
  activateCanvas?: (id: string, signal?: AbortSignal) => Promise<void>;
  flushSave: (action?: () => Promise<void>) => Promise<void>;
}>();
const emit = defineEmits<{ retrySave: []; loaded: [text: string] }>();
const route = useRoute();
type Canvas = { id: string; name: string; diskText?: string; flow?: Pick<FlowExportObject, "nodes" | "edges" | "viewport"> };
const canvases = inject<ShallowRef<Canvas[]>>("canvasList", shallowRef<Canvas[]>([]));
const getRetainedNodes = inject<(id: string) => { id: string; data?: unknown }[]>("canvasAssetNodes", () => []);
const boundCanvas = shallowRef<Canvas>();
const activeCanvasId = defineModel<string>("canvasId", { default: "" });
watch(canvases, () => {
  if (boundCanvas.value) activeCanvasId.value = canvases.value.includes(boundCanvas.value) ? boundCanvas.value.id : "";
}, { flush: "sync" });
const canvasListVisible = ref(false);
const menuVisible = ref(false);
const elementsVisible = ref(false);
const overviewVisible = ref(false);
const previewId = ref("");
const previewDocument = shallowRef<CanvasDocument>();
const previewLoading = ref(false);
const previewError = ref("");
let previewRequest = 0;
async function previewCanvas(id: string) {
  const request = ++previewRequest;
  const directory = props.directory;
  previewId.value = id;
  previewDocument.value = undefined;
  previewError.value = "";
  if (!directory || !id) return;
  previewLoading.value = true;
  try {
    await props.flushSave();
    const document = id === activeCanvasId.value ? { toonflowCanvas: true, ...toObject() } : await useWorkspaceFiles(directory).readJson(id);
    validateCanvas(document);
    if (request === previewRequest && directory === props.directory) previewDocument.value = document;
  } catch (cause) {
    if (request === previewRequest) previewError.value = errorMessage(cause, "读取画布预览失败");
  } finally { if (request === previewRequest) previewLoading.value = false; }
}
const canvasActive = inject("nodeCanvasActive", ref(true));
watch(canvasActive, active => {
    if (!active) { menuVisible.value = false; canvasListVisible.value = false; elementsVisible.value = false; overviewVisible.value = false; }
}, { flush: "sync" });
const activeCanvasName = computed(() => canvases.value.find(canvas => canvas.id === activeCanvasId.value)?.name || translate("选择画布"));
const busy = ref(false);
const loadError = ref("");
const editingId = ref<string | null>(null);
const newCanvasId = ref<string | null>(null);
const nameInputs = ref<InputInstance[]>([]);
const canvasName = ref("");
const renameError = ref("");
const { toObject, setNodes, setEdges, setViewport, getNodes } = useVueFlow();
const nodeCount = computed(() => getNodes.value.filter(node => !node.hidden).length);

watch(() => props.directory, async (directory, _previous, onCleanup) => {
  let cancelled = false;
  onCleanup(() => { cancelled = true; });
  busy.value = true;
  loadError.value = "";
  boundCanvas.value = undefined;
  activeCanvasId.value = "";
  try {
    if (!props.initialCanvasId) canvases.value = [];
    newCanvasId.value = null;
    editingId.value = null;
    renameError.value = "";
    if (!directory) return;
    if (props.initialCanvasId) {
      await applyCanvas(props.initialCanvasId, directory);
      return;
    }
    let loaded = await listCanvases(directory);
    if (cancelled) return;
    if (!loaded.length) {
      try {
        loaded = [await createCanvasFile(directory, "无限画布1")];
      } catch (err) {
        if (!axios.isAxiosError<{ data?: { code?: string } }>(err) || err.response?.status !== 409 || err.response.data.data?.code !== "EEXIST") throw err;
        // 同时打开工作区时，读取另一请求刚创建的默认画布，不覆盖同名文件。
        const refreshed = await listCanvases(directory);
        // 无限画布1.json 若被其他 JSON 占用，则使用下一个空闲名称，保留原文件。
        loaded = refreshed.length ? refreshed : [await createCanvasFile(directory)];
      }
    }
    if (cancelled) return;
    canvases.value = loaded;
    const requested = typeof route.query.canvas === "string" ? canvases.value.find(canvas => canvas.id === route.query.canvas) : undefined;
    const first = requested ?? canvases.value[0];
    if (first) await applyCanvas(first.id, directory);
  } catch (err) {
    if (!cancelled) {
      loadError.value = errorMessage(err, "读取画布失败");
      if (!props.initialCanvasId) ElMessage.error(loadError.value);
    }
  } finally {
    if (!cancelled) busy.value = false;
  }
}, { immediate: true });

function errorMessage(err: unknown, fallback: string) {
  return axios.isAxiosError<{ message?: string }>(err) ? err.response?.data.message || fallback : err instanceof Error ? err.message : fallback;
}

function getCanvases() {
  return canvases.value.map(({ id, name }) => ({ id, name }));
}

function getCanvasDirectory(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!props.directory) throw new Error("请先选择工作目录");
  if (busy.value || editingId.value !== null) throw new Error("画布正在加载或编辑，请稍后重试");
  return props.directory;
}

function checkCanvasDirectory(directory: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (props.directory !== directory) throw new Error("工作目录已切换，本次画布操作已停止");
}

async function applyCanvas(canvasId: string, directory: string, signal?: AbortSignal) {
  checkCanvasDirectory(directory, signal);
  const nextCanvas = canvases.value.find(canvas => canvas.id === canvasId);
  const currentCanvas = canvases.value.find(canvas => canvas.id === activeCanvasId.value);
  if (!nextCanvas) throw new Error("画布不存在，请重新获取画布列表");
  if (nextCanvas === currentCanvas) return;
  if (currentCanvas && props.activateCanvas) {
    await props.activateCanvas(canvasId, signal);
    checkCanvasDirectory(directory, signal);
    return;
  }
  if (!nextCanvas.flow || nextCanvas.diskText === undefined) {
    const files = useWorkspaceFiles(directory);
    // 读取内容与版本基线，确认恢复和后续保存均用同一份快照校验。
    const disk = await files.readJsonInfo<Partial<NonNullable<Canvas["flow"]>> & { toonflowCanvas?: boolean } | null>(nextCanvas.id);
    let data = disk.data;
    nextCanvas.diskText = disk.text;
    checkCanvasDirectory(directory, signal);
    if (data?.toonflowCanvas !== true || !Array.isArray(data.nodes) || !Array.isArray(data.edges) || !data.viewport
      || ![data.viewport.x, data.viewport.y, data.viewport.zoom].every(Number.isFinite) || data.viewport.zoom <= 0) throw new Error("画布文件格式无效");
    let backup: string | null = null;
    try { backup = localStorage.getItem(canvasDraftKey(directory, nextCanvas.id)); } catch { /* 浏览器存储不可用时继续读取磁盘。 */ }
    if (backup) {
      let draft: { savedAt: number; data: unknown } | undefined;
      try { draft = JSON.parse(backup); validateCanvas(draft?.data); }
      catch { draft = undefined; ElMessage.warning("本地画布备份无法读取，已打开磁盘版本"); }
      if (draft) {
        const restore = await ElMessageBox.confirm(`发现 ${new Date(draft.savedAt).toLocaleString()} 的未保存修改，是否恢复？`, "恢复画布", { confirmButtonText: "恢复修改", cancelButtonText: "使用磁盘版本", type: "warning", showClose: false, closeOnClickModal: false, closeOnPressEscape: false }).then(() => true, () => false);
        checkCanvasDirectory(directory, signal);
        // 比较完整内容，恢复写入再校验摘要，避免确认期间或读取后的并发覆盖。
        const latest = await files.readJsonInfo<Partial<NonNullable<Canvas["flow"]>> & { toonflowCanvas?: boolean }>(nextCanvas.id);
        checkCanvasDirectory(directory, signal);
        const changed = latest.text !== disk.text;
        if (restore && changed) {
          // 此时写入会覆盖其他窗口刚保存的结果，因此保留本地备份，改用最新磁盘版本打开。
          ElMessage.warning("该画布已被其他窗口保存，本地备份未恢复，已改用磁盘版本");
        } else {
          if (restore) {
            validateCanvas(draft.data);
            await files.writeJson(nextCanvas.id, draft.data, false, signal, latest.text);
            nextCanvas.diskText = `${JSON.stringify(draft.data, null, 2)}\n`;
            data = draft.data;
          }
          clearCanvasDraft(directory, nextCanvas.id, backup);
        }
        if (changed) { data = latest.data; nextCanvas.diskText = latest.text; }
      }
    }
    validateCanvas(data);
    // 旧画布可能保存了临时导出进度，重新打开时任务已不存在。
    for (const node of data.nodes) if (node.type === "remote-videoNode" && node.data) delete node.data.exportProgress;
    nextCanvas.flow = { nodes: data.nodes, edges: data.edges, viewport: data.viewport };
  }
  await props.flushSave();
  checkCanvasDirectory(directory, signal);
  if (currentCanvas) currentCanvas.flow = toObject();
  // 应用画布数据时暂时清空文件名，避免初始化触发自动保存。
  activeCanvasId.value = "";
  setNodes(nextCanvas.flow.nodes);
  // 命中宽度由画布统一配置，不使用旧文件中的覆盖值。
  setEdges(nextCanvas.flow.edges.map(({ interactionWidth, ...edge }) => edge));
  await setViewport(nextCanvas.flow.viewport);
  await nextTick();
  checkCanvasDirectory(directory);
  emit("loaded", nextCanvas.diskText);
  boundCanvas.value = nextCanvas;
  activeCanvasId.value = nextCanvas.id;
  signal?.throwIfAborted();
}

async function switchCanvas(canvasId: string, signal?: AbortSignal) {
  const directory = getCanvasDirectory(signal);
  canvasListVisible.value = false;
  busy.value = true;
  try {
    if (props.activateCanvas) await props.activateCanvas(canvasId, signal);
    else await applyCanvas(canvasId, directory, signal);
    checkCanvasDirectory(directory, signal);
  } finally {
    if (props.directory === directory) busy.value = false;
  }
}

async function handleSwitchCanvas(canvasId: string) {
  const directory = props.directory;
  try {
    await switchCanvas(canvasId);
  } catch (err) {
    if (props.directory === directory) ElMessage.error(errorMessage(err, "切换画布失败"));
  }
}

async function removeCanvas(canvas: Canvas) {
  if (busy.value || editingId.value !== null || !props.directory || canvases.value.length <= 1) return;
  const directory = props.directory;
  const id = canvas.id;
  busy.value = true;
  canvasListVisible.value = false;
  try {
    const confirmed = await ElMessageBox.confirm(`确定删除“${canvas.name}”？画布文件会移入工作空间的回收目录，需要时可以从那里取回结构；对应的 ${id} 独占节点素材仍会被删除，其他画布共用的素材会保留。`, "删除画布", {
      type: "warning", confirmButtonText: "删除", cancelButtonText: "取消", closeOnClickModal: false,
    }).then(() => true, () => false);
    if (!confirmed) return;
    checkCanvasDirectory(directory);
    const nextCanvas = canvases.value.find(item => item.id !== id);
    if (!nextCanvas) throw new Error("至少保留一个画布");
    if (activeCanvasId.value === id) await applyCanvas(nextCanvas.id, directory);
    await props.flushSave(async () => {
      checkCanvasDirectory(directory);
      if (canvas.id !== id || !canvases.value.includes(canvas)) throw new Error("画布已变更，请重新选择");
      if (canvases.value.length <= 1) throw new Error("至少保留一个画布");
      const files = useWorkspaceFiles(directory);
      const storedCanvases = await Promise.all((await listCanvases(directory)).map(async canvas => {
        const data = await files.readJson<{ toonflowCanvas?: boolean; nodes?: { id: string; data?: unknown }[] }>(canvas.id);
        if (data?.toonflowCanvas !== true || !Array.isArray(data.nodes) || data.nodes.some(node => !node || typeof node.id !== "string")) {
          throw new Error(`无法确认 ${canvas.id} 的素材引用，已停止删除`);
        }
        return { id: canvas.id, nodes: [...data.nodes, ...getRetainedNodes(canvas.id)] };
      }));
      const removedCanvas = storedCanvases.find(canvas => canvas.id === id);
      if (!removedCanvas) throw new Error("画布不存在，请重新获取画布列表");
      if (storedCanvases.length <= 1) throw new Error("至少保留一个画布");
      const assetDirectories = getCanvasAssetDirectories(removedCanvas.nodes, storedCanvases.filter(canvas => canvas.id !== id).flatMap(canvas => canvas.nodes));
      checkCanvasDirectory(directory);
      await trashCanvasFile(files, id);
      checkCanvasDirectory(directory);
      canvases.value = canvases.value.filter(item => item !== canvas);
      // 等待宿主停止并卸载已删除画布，再恢复其他画布的自动保存。
      await nextTick();
      const results = await Promise.allSettled(assetDirectories.map(path => files.remove(path, true).catch(error => {
        if (!axios.isAxiosError<{ data?: { code?: string } }>(error) || error.response?.data.data?.code !== "ENOENT") throw error;
      })));
      const failed = results.flatMap((result, index) => result.status === "rejected" ? [assetDirectories[index]] : []);
      if (failed.length) throw new Error(`画布已删除，但 ${failed.length} 个素材目录清理失败：${failed.join("、")}`);
    });
    if (props.directory === directory) ElMessage.success(`画布已移入回收目录，独占素材已删除`);
  } catch (err) {
    if (props.directory === directory) ElMessage.error(errorMessage(err, "删除画布失败"));
  } finally {
    if (props.directory === directory) busy.value = false;
  }
}

async function createCanvasFile(directory: string, name?: string, signal?: AbortSignal) {
  if (name === undefined) return createNumberedCanvas(directory, signal);
  name = normalizeCanvasName(name);
  const files = useWorkspaceFiles(directory);
  const flow = { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } };
  checkCanvasDirectory(directory, signal);
  const { folder, folderCanvas } = await canvasLayout(directory);
  const diskText = `${JSON.stringify({ toonflowCanvas: true, ...flow }, null, 2)}\n`;
  if (folderCanvas) {
    const id = `${folder}/${name}/${canvasContentName}`;
    await files.mkdir(`${folder}/${name}`, signal);
    try {
      await files.write(id, diskText, true, signal);
      await writeCanvasInfo(files, id, { nodeCount: 0, edgeCount: 0 });
    } catch (error) {
      await files.remove(`${folder}/${name}`, true).catch(() => {});
      throw error;
    }
    return { id, name, flow, diskText };
  }
  const id = `${folder ? folder + "/" : ""}${name}.json`;
  await files.write(id, diskText, true, signal);
  return { id, name, flow, diskText };
}

async function listCanvases(directory: string): Promise<Canvas[]> {
  const files = useWorkspaceFiles(directory);
  const { folder, folderCanvas } = await canvasLayout(directory);
  const { entries } = await files.list(folder);
  const loaded = await Promise.all(entries.map(async entry => {
    if (folderCanvas && entry.type === "directory") {
      const id = `${folder}/${entry.name}/${canvasContentName}`;
      if (!await isCanvasFile(files, id)) return null;
      return { id, name: entry.name };
    }
    if (entry.type !== "file" || !/\.json$/i.test(entry.name)) return null;
    if (!await isCanvasFile(files, entry.path)) return null;
    return { id: entry.path, name: entry.name.slice(0, -5) };
  }));
  return loaded.filter((canvas): canvas is Canvas => canvas !== null).sort((left, right) => left.name.localeCompare(right.name, "zh-CN", { numeric: true }));
}

async function addCanvas(name?: string, signal?: AbortSignal): Promise<string> {
  const directory = getCanvasDirectory(signal);
  busy.value = true;
  try {
    const canvas = await createCanvasFile(directory, name, signal);
    checkCanvasDirectory(directory);
    canvases.value = [...canvases.value, canvas];
    signal?.throwIfAborted();
    await applyCanvas(canvas.id, directory, signal);
    canvasListVisible.value = false;
    return canvas.id;
  } finally {
    if (props.directory === directory) busy.value = false;
  }
}

async function handleAddCanvas() {
  if (busy.value || editingId.value !== null || !props.directory) return;
  const directory = props.directory;
  try {
    await addCanvas();
  } catch (err) {
    if (props.directory === directory) ElMessage.error(errorMessage(err, "新增画布失败"));
  } finally {
    if (props.directory === directory) busy.value = false;
  }
}

async function editCanvas(canvas: { id: string; name: string }) {
  if (busy.value || editingId.value !== null) return;
  editingId.value = canvas.id;
  canvasName.value = canvas.name;
  renameError.value = "";
  await nextTick();
  nameInputs.value[0]?.focus();
  nameInputs.value[0]?.select();
}

async function finishEdit() {
  if (busy.value) return;
  editingId.value = null;
  renameError.value = "";
  const createdId = newCanvasId.value;
  newCanvasId.value = null;
  if (createdId) await handleSwitchCanvas(createdId);
}

function normalizeCanvasName(name: string) {
  name = name.trim();
  if (!validCanvasName(name)) {
    throw new Error("画布名称不是有效文件名");
  }
  return name;
}

async function renameCanvasFile(id: string, name: string, directory: string, signal?: AbortSignal) {
  checkCanvasDirectory(directory, signal);
  const canvas = canvases.value.find(item => item.id === id);
  if (!canvas) throw new Error("画布不存在，请重新获取画布列表");
  name = normalizeCanvasName(name);
  if (name === canvas.name) return;
  await props.flushSave(async () => {
    checkCanvasDirectory(directory, signal);
    // v4 文件夹画布重命名整个文件夹并同步信息文件；平铺画布改名 JSON 文件。
    const folderRename = isFolderCanvasId(id);
    const target = folderRename
      ? `${canvasFolderOf(id).replace(/[^/]+$/, name)}/${canvasContentName}`
      : id.replace(/[^/]+$/, `${name}.json`);
    const files = useWorkspaceFiles(directory);
    await files.rename(folderRename ? canvasFolderOf(id) : id, folderRename ? canvasFolderOf(target) : target);
    checkCanvasDirectory(directory);
    // 文件已改名时先更新保存路径，再响应取消，避免自动保存重新创建旧文件。
    if (activeCanvasId.value === id) activeCanvasId.value = target;
    if (newCanvasId.value === id) newCanvasId.value = target;
    if (editingId.value === id) editingId.value = target;
    if (folderRename) {
      const info = await readCanvasInfo(files, target).catch(() => null);
      if (info) await files.writeJson(`${canvasFolderOf(target)}/${canvasInfoName}`, { ...info, canvasId: target, name, updatedAt: Date.now() });
    }
    Object.assign(canvas, { id: target, name });
    canvases.value = [...canvases.value];
    signal?.throwIfAborted();
  });
  checkCanvasDirectory(directory, signal);
}

async function renameCanvas(canvasId: string, name: string, signal?: AbortSignal) {
  const directory = getCanvasDirectory(signal);
  busy.value = true;
  try {
    await renameCanvasFile(canvasId, name, directory, signal);
  } finally {
    if (props.directory === directory) busy.value = false;
  }
}

async function saveCanvas(event?: Event) {
  if (event instanceof KeyboardEvent && event.isComposing) return;
  const id = editingId.value;
  if (busy.value || !props.directory || id === null) return;
  const directory = props.directory;
  const canvas = canvases.value.find(item => item.id === id);
  if (!canvasName.value.trim() || canvasName.value.trim() === canvas?.name) {
    await finishEdit();
    return;
  }
  busy.value = true;
  renameError.value = "";
  try {
    await renameCanvasFile(id, canvasName.value, directory);
    busy.value = false;
    await finishEdit();
  } catch (err) {
    if (props.directory === directory) {
      renameError.value = errorMessage(err, "重命名画布失败");
      canvasListVisible.value = true;
    }
  } finally {
    if (props.directory === directory) busy.value = false;
  }
}

defineExpose({ getCanvases, addCanvas, switchCanvas, renameCanvas, loadError,
  rememberSavedText(id: string, text: string) {
    const canvas = canvases.value.find(item => item.id === id);
    if (canvas) canvas.diskText = text;
  },
  async openOverview(id = activeCanvasId.value) {
    if (!canvases.value.some(canvas => canvas.id === id)) throw new Error("画布不存在");
    menuVisible.value = true; overviewVisible.value = true;
    await previewCanvas(id);
    if (previewError.value) throw new Error(previewError.value);
    return { visible: overviewVisible.value, canvasId: activeCanvasId.value, previewId: previewId.value, nodes: previewDocument.value?.nodes.length, edges: previewDocument.value?.edges.length };
  },
});
</script>

<style lang="scss" scoped>
.canvasMenuActions {
  display: flex; flex-direction: column; gap: 4px;
  a, button { display: flex; align-items: center; gap: 9px; padding: 10px; color: var(--el-text-color-primary); text-decoration: none; border: 0; background: transparent; cursor: pointer; border-radius: var(--ui-radius, 8px); font-size: 13px; &:hover { background: var(--el-fill-color); } &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; } }
}
.canvasOverview {
  display: grid; gap: 12px;
  header, footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  footer { font-size: 12px; color: var(--el-text-color-secondary); }
  nav { display: flex; gap: 8px; overflow: auto; max-height: 120px; flex-wrap: wrap;
    button { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; border: 1px solid var(--el-border-color); border-radius: 999px; padding: 7px 13px; color: var(--el-text-color-regular); background: var(--el-bg-color); cursor: pointer;
      &[aria-pressed='true'] { color: var(--el-color-primary); border-color: currentColor; }
      &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
    }
  }
  .overviewFlow { height: min(32vh, 260px); min-height: 180px; }
}
.canvasMenuPanel.vue-flow__panel {
  left: 0;
  max-width: calc(100% - 175px);
}

.canvasPicker {
  max-height: calc(100dvh - 120px);
  overflow: auto;
  scrollbar-width: thin;
  .iconButton { width: 28px; height: 28px; padding: 0; margin: 0; }

  .pickerHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 14px 10px;
    font-size: 14px;
    font-weight: 600;
    color: var(--el-text-color-regular);
    .addCanvasButton { width: 32px; height: 32px; padding: 0; margin: 0; color: var(--el-text-color-primary); }
  }

  .canvasItem {
    display: flex;
    align-items: center;
    min-height: 52px;
    border-radius: var(--ui-radius-large, 12px);

    .nameEditor {
      width: 100%;
      padding: 2px 0;
    }

    &:hover, &:focus-within {
      background: var(--el-fill-color);
      .itemAction {
        .renameButton, .deleteButton { opacity: 1; }
        .selectedIcon { visibility: hidden; }
      }
    }

    .canvasChoice {
      flex: 1;
      min-width: 0;
      padding: 12px 14px;
      border: 0;
      background: transparent;
      color: var(--el-text-color-primary);
      font: inherit;
      font-size: 16px;
      text-align: left;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      cursor: pointer;

      &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; border-radius: inherit; }
    }

    .itemAction {
      position: relative;
      display: flex;
      flex-shrink: 0;
      width: 56px;
      height: 28px;
      margin-right: 10px;

      .selectedIcon { position: absolute; top: 5px; right: 12px; pointer-events: none; }
      .renameButton, .deleteButton { opacity: 0; }
    }
  }

  @media (hover: none) {
    .canvasItem .itemAction {
      display: flex;
      width: auto;
      align-items: center;
      .selectedIcon { position: static; visibility: visible; }
      .renameButton, .deleteButton { opacity: 1; }
    }
  }
}

.canvasMenu {
  margin-left: 0;
  border: 1px solid var(--el-border-color-light);
  border-radius: calc(var(--ui-radius, 8px) * 1.25);
  background: var(--el-bg-color-overlay);
  overflow: visible;
  max-width: 100%;

  .menuIcon { margin: 0; flex-shrink: 0; }

  .menuContent {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 4px;

    .canvasTrigger {
      padding: 0;
      min-width: 0;
      max-width: clamp(100px, 20cqw, 240px);
      height: var(--canvasTopButtonSize, 36px);
      border: 0;
      border-radius: var(--ui-radius, 8px);
      background: var(--el-fill-color-light);
      color: var(--el-text-color-primary);
      overflow: hidden;
      :deep(> span) { display: flex; align-items: stretch; min-width: 0; height: 100%; }
      :deep(> .el-icon) { margin-left: 10px; }
      .canvasName { align-self: center; padding: 0 12px; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      .canvasChevron { display: grid; place-items: center; width: 26px; flex-shrink: 0; &.expanded svg { transform: rotate(180deg); } }
      &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
    }
    .canvasMeta {
      display: flex; align-items: center; gap: 10px; min-width: 0; padding: 0 8px 0 2px; color: var(--el-text-color-secondary); font-size: 12px;
      .nodeCount { flex-shrink: 0; padding: 6px 0; border: 0; border-radius: 4px; background: transparent; color: inherit; font: inherit; font-variant-numeric: tabular-nums; cursor: pointer; &:hover, &[aria-expanded="true"] { color: var(--el-text-color-primary); } &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 3px; } }
      .statusDivider { width: 1px; height: 12px; flex-shrink: 0; background: var(--el-border-color); }
      .canvasSaveStatus {
        display: flex; align-items: center; gap: 8px; min-width: 0;
        > span { max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        &.failed { color: var(--el-color-danger); }
        button { flex-shrink: 0; padding: 4px; border: 0; border-radius: 4px; background: transparent; color: inherit; font: inherit; cursor: pointer; text-decoration: underline; text-underline-offset: 3px; &:focus-visible { outline: 2px solid var(--el-color-primary); } }
      }
    }
  }
}
@container (max-width: 640px) {
  .canvasMenuPanel.vue-flow__panel { max-width: calc(100% - 2 * var(--canvasTopButtonSize, 36px) - 22px); }
  .canvasMenu .menuContent { display: grid; grid-template-columns: var(--canvasTopButtonSize, 36px) minmax(0, max-content); gap: 2px 6px; .canvasTrigger { max-width: min(220px, 40cqw); .canvasName { padding: 0 8px; } } .canvasMeta { grid-column: 1 / -1; gap: 8px; padding: 0 8px 2px 4px; } }
}
</style>

<style lang="scss">
.canvasPickerPopover.el-popover { max-width: calc(100vw - 24px); padding: 8px; border-radius: var(--ui-radius-large, 12px); }
.canvasElementsPopover.el-popover { max-width: calc(100vw - 24px); border-radius: var(--ui-radius-large, 12px); }
</style>
