<template>
  <selectionHandle
    v-if="!singleGroupSelected"
    ref="selectionHandleRef"
    @start="startSelectionConnection"
    @release="(event, nodes) => openMenu(event, true, [], undefined, nodes)" />
  <selectionHandle
    v-for="group in groups"
    :key="group.id"
    ref="groupHandleRefs"
    :nodes="[group]"
    @start="startSelectionConnection"
    @release="(event, nodes) => openMenu(event, true, [], undefined, nodes)" />
  <el-dropdown
    ref="menu"
    trigger="contextmenu"
    virtualTriggering
    :virtualRef="menuAnchor"
    :placement="toolbarTrigger ? 'top-start' : 'bottom-start'"
    maxHeight="min(460px, calc(100dvh - 24px))"
    :showArrow="false"
    :showTimeout="0"
    :hideTimeout="0"
    :hideOnClick="false"
    @command="handleCommand"
    @visibleChange="handleMenuVisibility">
    <template #dropdown>
      <div v-if="menuLevel === 'nodes'" class="nodeFilter">
        <icon-search :size="16" aria-hidden="true" />
        <input ref="nodeFilterInput" v-model="nodeQuery" type="search" aria-label="搜索可添加的节点"
          placeholder="搜索节点类型" :aria-controls="nodeListId"
          :aria-activedescendant="shownNodes[activeNodeIndex] ? nodeOptionId(activeNodeIndex) : undefined"
          autocomplete="off" @keydown.stop="navigateNodeFilter" />
      </div>
      <el-dropdown-menu
        ref="menuList"
        :id="nodeListId"
        class="nodeMenu"
        @focus.self="focusNodeFilter"
        :aria-label="menuLevel === 'selection' ? '选区操作' : menuLevel === 'arrange' ? '整理选中节点' : menuLevel === 'actions' ? '操作菜单' : '添加节点和资源'">
        <template v-if="menuLevel === 'selection'">
          <el-dropdown-item command="duplicateSelection" :icon="IconCopyPlus" :disabled="selectionBusy || deleting || !selectedNodes.length">
            创建副本
          </el-dropdown-item>
          <el-dropdown-item command="arrange" :icon="IconLayoutGrid" :disabled="!canArrangeSelection">
            <span>整理选中节点</span>
            <icon-chevron-right class="nextIcon" :size="14" />
          </el-dropdown-item>
          <el-dropdown-item
            command="deleteSelection"
            :icon="IconTrash"
            :disabled="selectionBusy || deleting || !selectedNodes.some((node) => node.deletable !== false)">
            {{ deleting ? "删除中…" : `删除选中节点（${selectedNodes.length}）` }}
          </el-dropdown-item>
        </template>
        <template v-else-if="menuLevel === 'arrange'">
          <el-dropdown-item command="selection" :icon="IconChevronLeft">返回选区操作</el-dropdown-item>
          <el-divider />
          <el-dropdown-item command="horizontal" :icon="IconLayoutColumns" :disabled="!canArrangeSelection">水平排列</el-dropdown-item>
          <el-dropdown-item command="vertical" :icon="IconLayoutRows" :disabled="!canArrangeSelection">垂直排列</el-dropdown-item>
          <el-dropdown-item command="grid" :icon="IconLayoutGrid" :disabled="!canArrangeSelection">宫格排列</el-dropdown-item>
        </template>
        <template v-else-if="menuLevel === 'actions'">
          <el-dropdown-item command="upload" :icon="IconUpload" :disabled="!uploadFiles">从电脑导入</el-dropdown-item>
          <el-dropdown-item command="library" :icon="IconFolders" :disabled="!openLibrary">从素材库添加</el-dropdown-item>
          <el-dropdown-item command="generationHistory" :icon="IconHistory" :disabled="!directory || historyLoading">从生成历史选择</el-dropdown-item>
          <el-dropdown-item command="nodes" :icon="IconPlus">
            <span>添加节点</span>
            <icon-chevron-right class="nextIcon" :size="14" />
          </el-dropdown-item>
          <el-divider />
          <el-dropdown-item command="undo" :icon="IconArrowBackUp" :disabled="!canUndo">
            <span>撤销</span>
            <span v-if="undoShortcut" class="shortcut">{{ undoShortcut }}</span>
          </el-dropdown-item>
          <el-dropdown-item command="redo" :icon="IconArrowForwardUp" :disabled="!canRedo">
            <span>重做</span>
            <span v-if="redoShortcut" class="shortcut">{{ redoShortcut }}</span>
          </el-dropdown-item>
          <el-divider />
          <el-dropdown-item command="paste" :icon="IconClipboard" :disabled="!pasteNode || pasting">
            <span>{{ pasting ? "粘贴中…" : "粘贴" }}</span>
            <span v-if="pasteShortcut" class="shortcut">{{ pasteShortcut }}</span>
          </el-dropdown-item>
        </template>
        <template v-else>
          <el-dropdown-item v-if="!directNodes" command="actions" :icon="IconChevronLeft">返回操作菜单</el-dropdown-item>
          <el-dropdown-item v-if="preparingNodes || nodeListLoading" disabled>
            {{ preparingNodes ? '正在读取可连接节点…' : '正在读取节点类型…' }}
          </el-dropdown-item>
          <el-dropdown-item v-for="(node, index) in shownNodes" :id="nodeOptionId(index)" :key="node.type" :command="node.type"
            :class="{ activeOption: activeNodeIndex === index }" @mouseenter="activeNodeIndex = index">
            <component :is="node.icon" class="nodeTypeIcon" :size="16" />
            {{ node.label }}
          </el-dropdown-item>
          <el-dropdown-item v-if="!preparingNodes && !nodeListLoading && !shownNodes.length" disabled>
            {{ nodeQuery.trim() ? '没有匹配的节点' : pendingHandle || pendingGroup.length ? '没有可连接的节点' : '没有可添加的节点' }}
          </el-dropdown-item>
          <template v-if="showChooserSections && !toolbarTrigger && !nodeQuery.trim()">
            <el-divider />
            <el-dropdown-item disabled class="sectionTitle">添加资源</el-dropdown-item>
            <el-dropdown-item command="upload" :icon="IconUpload" :disabled="!uploadFiles">从电脑导入</el-dropdown-item>
            <el-dropdown-item command="library" :icon="IconFolders" :disabled="!openLibrary">从素材库添加</el-dropdown-item>
            <el-dropdown-item command="generationHistory" :icon="IconHistory" :disabled="historyLoading">从生成历史选择</el-dropdown-item>
          </template>
        </template>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
  <el-dialog v-model="historyVisible" class="historyDialog" title="从生成历史选择" width="min(760px, calc(100vw - 32px))" alignCenter appendToBody destroyOnClose>
    <p v-if="historyLoading" role="status">正在读取当前画布的生成历史…</p>
    <el-alert v-else-if="historyError" :title="historyError" type="error" :closable="false" />
    <el-empty v-else-if="!historyItems.length" description="当前画布还没有可复用的图片、视频或音频生成结果" />
    <div v-else class="historyPicker">
      <div class="historyList" role="group" aria-label="生成历史文件">
        <button v-for="item in historyItems" :key="item.path" type="button" class="historyItem" :class="{ selected: selectedHistory?.path === item.path }" :aria-pressed="selectedHistory?.path === item.path" :disabled="historyAdding" @click="selectedHistory = item">
          <component :is="historyIcons[item.kind]" :size="18" />
          <span><strong>{{ item.name }}</strong><small>{{ item.nodeLabel }} · {{ item.kind === 'image' ? '图片' : item.kind === 'video' ? '视频' : '音频' }}</small></span>
        </button>
      </div>
      <div class="historyPreview" aria-label="生成结果预览">
        <el-alert v-if="historyPreviewError" :title="historyPreviewError" type="error" :closable="false" />
        <img v-else-if="historyPreviewUrl && selectedHistory?.kind === 'image'" :src="historyPreviewUrl" :alt="selectedHistory.name" />
        <video v-else-if="historyPreviewUrl && selectedHistory?.kind === 'video'" :src="historyPreviewUrl" controls playsinline preload="metadata" />
        <audio v-else-if="historyPreviewUrl" :src="historyPreviewUrl" controls preload="metadata" />
        <span v-else>选择一项预览</span>
      </div>
    </div>
    <p v-if="historyImportError && selectedHistory" class="historyImportError" role="alert">{{ selectedHistory.name }}：{{ historyImportError }}</p>
    <template #footer>
      <el-button @click="historyVisible = false">取消</el-button>
      <el-button v-if="historyError" type="primary" @click="loadGenerationHistory">重试读取</el-button>
      <el-button v-else type="primary" :loading="historyAdding" :disabled="!selectedHistory || historyLoading" @click="addHistoryAsset">
        {{ historyImportError ? '重试添加' : '添加到画布' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { getNodeIcon } from "@toonflow/nodes-scaffold/nodeIcons";
import { newGenerationData } from "@/lib/creationPreferences";
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch, type Component } from "vue";
import { useProductionStore } from "@/stores/production";
import { generalSettings } from "@/stores/settings";
import type { CanvasContext } from "@toonflow/tool-canvas/runtime";
import { useVueFlow, type ConnectingHandle, type GraphNode, type HandleType } from "@vue-flow/core";
import { isTypeCompatible, validateConnection, type NodeHandle } from "@toonflow/nodes-scaffold/connection";
import { useNodeEvent } from "@toonflow/nodes-scaffold/nodeEvent";
import { ElAlert, ElButton, ElDialog, ElEmpty, ElMessage } from "element-plus";
import type { DropdownInstance } from "element-plus";
import { IconFolders, IconHistory, IconMusic, IconPhoto, IconScissors, IconVideo } from "@tabler/icons-vue";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { shortcutLabel } from "@/lib/canvasShortcuts";
import axios from "axios";
import { nodeFileDirectory } from "@toonflow/nodes-scaffold/workspaceFiles";
import { canvasFileMimeType, canvasImportError, type CanvasImportEntry, type CanvasImportResult } from "../canvasDrop";
import selectionHandle from "./selectionHandle.vue";
import { getSelectionConnections } from "../selectionConnections";
import { getSelectionRoots, getSelectionTree } from "../selectionNodes";
import { arrangeSelection } from "../arrangeSelection";
import {
  IconClipboard,
  IconCopyPlus,
  IconTrash,
  IconBox,
  IconUpload,
  IconPlus,
  IconArrowBackUp,
  IconArrowForwardUp,
  IconChevronLeft,
  IconChevronRight,
  IconLayoutColumns,
  IconLayoutRows,
  IconLayoutGrid,
  IconSearch,
} from "@tabler/icons-vue";

const { remoteNodes = [], directory, loadNodes, pasteNode, uploadFiles, openLibrary, importFiles, canUndo = false, canRedo = false, selectionBusy = false, batchHistory, getDefaultPosition, nodeListLoading } = defineProps<{
  remoteNodes?: { type: string; label: string }[];
  directory?: string;
  loadNodes: (types: string[]) => Promise<void>;
  getDefaultPosition: () => { x: number; y: number };
  nodeListLoading: boolean;
  pasteNode?: (position: { x: number; y: number }) => Promise<boolean>;
  uploadFiles?: (position: { x: number; y: number }) => void;
  openLibrary?: (position: { x: number; y: number }) => void;
  importFiles: (entries: CanvasImportEntry[], signal: AbortSignal) => Promise<CanvasImportResult>;
  canUndo?: boolean;
  canRedo?: boolean;
  selectionBusy?: boolean;
  batchHistory?: (action: () => Promise<void>) => Promise<void>;
}>();
const emit = defineEmits<{ history: []; undo: []; redo: []; duplicateSelection: [] }>();
const menu = ref<DropdownInstance>();
const menuList = ref<{ $el: HTMLElement }>();
const menuLevel = ref<"actions" | "nodes" | "selection" | "arrange">("actions");
const selectedNodes = shallowRef<GraphNode[]>([]);
const production = useProductionStore();
const getCanvas = inject<() => CanvasContext | undefined>("canvas");
function boundShot(nodeId: string) { return production.project?.shots.find(shot => !shot.archived && shot.canvasId === getCanvas?.()?.id && shot.nodeId === nodeId); }
const deleting = ref(false);
const pasting = ref(false);
const directNodes = ref(false);
const nodeFilterInput = ref<HTMLInputElement>();
const nodeQuery = ref("");
const activeNodeIndex = ref(0);
const nodeListId = useId();
const toolbarTrigger = shallowRef<HTMLButtonElement>();
const menuVisible = ref(false);
const toolbarPickerVisible = computed(() => menuVisible.value && !!toolbarTrigger.value);
let runningNodeRequest: number | undefined;
const menuAnchor = shallowRef({ getBoundingClientRect: () => new DOMRect() });
const flow = useVueFlow();
const { addNodes, screenToFlowCoordinate, onSelectionContextMenu, onPaneClick, onMoveStart } = flow;
let nodePosition = { x: 0, y: 0 };
type DraggedHandle = { node: GraphNode; id: string; type: HandleType; start: ConnectingHandle };
const pendingHandle = shallowRef<DraggedHandle>();
const pendingGroup = shallowRef<GraphNode[]>([]);
const preparingNodes = ref(false);
let menuRequest = 0;
const selectionHandleRef = ref<InstanceType<typeof selectionHandle>>();
const groupHandleRefs = ref<InstanceType<typeof selectionHandle>[]>([]);
const groups = computed(() => flow.getNodes.value.filter(node => node.type === "canvasGroup" && !node.hidden));
const singleGroupSelected = computed(() => flow.getSelectedNodes.value.length === 1 && flow.getSelectedNodes.value[0]?.type === "canvasGroup");
const showChooserSections = computed(() => !!directory && !pendingHandle.value && !pendingGroup.value.length && !selectedNodes.value.length);
// 菜单右侧的快捷键提示跟随设置里的画布快捷键，用户改键后自动同步。
const undoShortcut = computed(() => shortcutLabel(generalSettings.value.canvasShortcuts.undo));
const redoShortcut = computed(() => shortcutLabel(generalSettings.value.canvasShortcuts.redo));
const pasteShortcut = computed(() => shortcutLabel(generalSettings.value.canvasShortcuts.paste));
const historyVisible = ref(false);
const historyLoading = ref(false);
const historyAdding = ref(false);
const historyError = ref("");
const historyImportError = ref("");
let historyPosition: { x: number; y: number } | undefined;
const historyPreviewError = ref("");
const historyPreviewUrl = ref("");
const historyItems = ref<HistoryItem[]>([]);
const selectedHistory = ref<HistoryItem>();
const historyIcons = { image: IconPhoto, video: IconVideo, audio: IconMusic };
type HistoryKind = keyof typeof historyIcons;
type HistoryItem = { path: string; name: string; mimeType: string; kind: HistoryKind; nodeId: string; nodeLabel: string };
let historyRequest = 0;
let historyController: AbortController | undefined;
let historyImportController: AbortController | undefined;
let releaseHistoryPreview: (() => void) | undefined;
const canArrangeSelection = computed(() => {
  const nodes = getSelectionRoots(selectedNodes.value, flow.getNodes.value);
  return !selectionBusy && !deleting.value && nodes.length > 1
    && nodes.every(node => flow.findNode(node.id) === node && node.draggable !== false
      && Number.isFinite(node.dimensions.width) && node.dimensions.width > 0
      && Number.isFinite(node.dimensions.height) && node.dimensions.height > 0);
});
const filteredNodes = computed(() => {
  const nodes = remoteNodes.map(node => ({
    ...node,
    icon: getNodeIcon(node.type) ?? (flow.nodeTypes?.value?.[node.type] as { icon?: Component } | undefined)?.icon ?? IconBox,
  }));
  if (pendingGroup.value.length) {
    if (!flow.nodesConnectable.value || pendingGroup.value.some(node => flow.findNode(node.id) !== node || node.connectable === false)) return [];
    return nodes.filter(node => {
      const targets = (flow.nodeTypes?.value?.[node.type] as { handles?: NodeHandle[] } | undefined)?.handles?.filter(handle => handle.type === "target") ?? [];
      return pendingGroup.value.every(source => (source.data.handles as NodeHandle[] | undefined)?.some(output =>
        output.type === "source" && targets.some(input => isTypeCompatible(output.dataType, input.dataType))));
    });
  }
  const handle = pendingHandle.value;
  if (!handle) return nodes;
  if (flow.findNode(handle.node.id) !== handle.node || !flow.nodesConnectable.value || handle.node.connectable === false) return [];
  const port = (handle.node.data.handles as NodeHandle[] | undefined)?.find((item) => item.id === handle.id && item.type === handle.type);
  if (!port) return [];
  return nodes.filter((node) => {
    const handles = (flow.nodeTypes?.value?.[node.type] as { handles?: NodeHandle[] } | undefined)?.handles;
    return handles?.some((item) => item.type !== port.type && isTypeCompatible(port.dataType, item.dataType));
  });
});
// 剪辑器与 3D 导演台相邻，菜单里排在导演台之前；导演台未启用时接在末尾。
const menuNodes = computed(() => {
  const nodes = [...filteredNodes.value];
  if (!showChooserSections.value) return nodes;
  const smartEdit = { type: "smartEdit", label: "剪辑器", icon: IconScissors as Component };
  const index = nodes.findIndex((node) => node.type === "remote-director3dNode");
  return index < 0 ? [...nodes, smartEdit] : [...nodes.slice(0, index), smartEdit, ...nodes.slice(index)];
});
const shownNodes = computed(() => {
  if (preparingNodes.value || nodeListLoading) return [];
  const keyword = nodeQuery.value.trim().toLocaleLowerCase();
  return menuNodes.value.filter(node => `${node.label} ${node.type}`.toLocaleLowerCase().includes(keyword));
});
watch(nodeQuery, () => { activeNodeIndex.value = 0; }, { flush: "sync" });
watch(() => shownNodes.value.length, length => {
  activeNodeIndex.value = Math.max(0, Math.min(activeNodeIndex.value, length - 1));
});

function nodeOptionId(index: number) {
  return `${nodeListId}-${index}`;
}

function focusNodeFilter() {
  if (menuLevel.value === "nodes") nodeFilterInput.value?.focus({ preventScroll: true });
}

function handleMenuVisibility(visible: boolean) {
  menuVisible.value = visible;
  if (visible) {
    void nextTick(focusNodeFilter);
    return;
  }
  const target = toolbarTrigger.value ?? flow.vueFlowRef.value;
  toolbarTrigger.value = undefined;
  clearConnection();
  if (document.activeElement === document.body || nodeFilterInput.value === document.activeElement || menuList.value?.$el.contains(document.activeElement)) {
    target?.focus({ preventScroll: true });
  }
}

function navigateNodeFilter(event: KeyboardEvent) {
  if (event.isComposing || !["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(event.key)) return;
  event.preventDefault();
  if (event.key === "Escape") return menu.value?.handleClose();
  if (!shownNodes.value.length) return;
  if (event.key === "Enter") {
    const choice = shownNodes.value[activeNodeIndex.value];
    if (choice && !event.repeat) void handleCommand(choice.type);
    return;
  }
  const step = event.key === "ArrowDown" ? 1 : -1;
  activeNodeIndex.value = Math.max(0, Math.min(activeNodeIndex.value + step, shownNodes.value.length - 1));
  document.getElementById(nodeOptionId(activeNodeIndex.value))?.scrollIntoView({ block: "nearest" });
}

watch(selectedHistory, () => { historyImportError.value = ""; });
watch(historyVisible, visible => {
  if (visible) void loadGenerationHistory();
  else { historyController?.abort(); historyImportController?.abort(); historyRequest++; historyLoading.value = false; }
});
watch([historyVisible, selectedHistory, () => directory], async ([visible, item, path], _, onCleanup) => {
  releaseHistoryPreview?.();
  releaseHistoryPreview = undefined;
  historyPreviewUrl.value = "";
  historyPreviewError.value = "";
  if (!visible || !item || !path) return;
  const preview = useWorkspaceFiles(path).acquireUrl(item.path, item.mimeType);
  releaseHistoryPreview = preview.release;
  let current = true;
  onCleanup(() => { current = false; preview.release(); if (releaseHistoryPreview === preview.release) releaseHistoryPreview = undefined; });
  try { const url = await preview.url; if (current) historyPreviewUrl.value = url; }
  catch (error) { if (current) historyPreviewError.value = error instanceof Error ? error.message : "生成结果预览失败"; }
}, { flush: "sync" });

async function loadGenerationHistory() {
  const path = directory;
  const canvasId = getCanvas?.()?.id;
  if (!path || !canvasId) return;
  historyController?.abort();
  const controller = historyController = new AbortController();
  const request = ++historyRequest;
  historyLoading.value = true;
  historyError.value = "";
  historyItems.value = [];
  selectedHistory.value = undefined;
  const files = useWorkspaceFiles(path);
  const listings = new Map<string, ReturnType<typeof files.list>>();
  function list(relative = "") {
    const cached = listings.get(relative);
    if (cached) return cached;
    const pending = files.list(relative, controller.signal).catch(cause => {
      // 未生成过媒体的节点目录可以不存在，工作区、权限和目录类型错误仍然需要展示。
      if (relative && axios.isAxiosError<{ data?: { code?: string } }>(cause)
        && cause.response?.status === 404 && cause.response.data?.data?.code === "ENOENT") {
        return { directory: path!, empty: true, entries: [] };
      }
      throw cause;
    });
    listings.set(relative, pending);
    return pending;
  }
  const items: HistoryItem[] = [];
  try {
    await list();
    for (const node of flow.getNodes.value) {
      const match = /^remote-(image|video|audio)(?:Generation)?Node$/.exec(node.type);
      if (!match || !node.id || node.id === "." || node.id === ".." || /[\\/]/.test(node.id)) continue;
      const kind = match[1] as HistoryKind;
      const location = await nodeFileDirectory({ list }, node.id, canvasId);
      const { entries } = await list(location);
      for (const entry of entries) {
        const mimeType = canvasFileMimeType(entry.name);
        if (entry.type !== "file" || !mimeType?.startsWith(kind + "/")) continue;
        items.push({ path: entry.path, name: entry.name, mimeType, kind, nodeId: node.id, nodeLabel: String(node.data.label || node.id) });
      }
    }
    if (controller.signal.aborted || request !== historyRequest || path !== directory) return;
    historyItems.value = items.sort((left, right) => right.path.localeCompare(left.path, "zh-CN", { numeric: true }));
    selectedHistory.value = historyItems.value[0];
  } catch (error) {
    if (!controller.signal.aborted && request === historyRequest) historyError.value = canvasImportError(error);
  } finally { if (!controller.signal.aborted && request === historyRequest) historyLoading.value = false; }
}

async function addHistoryAsset() {
  const item = selectedHistory.value;
  const path = directory;
  const position = historyPosition;
  if (!item || !path || !position || historyAdding.value) return;
  const controller = historyImportController = new AbortController();
  historyAdding.value = true;
  historyImportError.value = "";
  try {
    const files = useWorkspaceFiles(path);
    const result = await importFiles([{
      position,
      source: {
        name: item.name,
        async read(signal) {
          if (!flow.findNode(item.nodeId)) throw new Error("生成来源节点已删除，请重新读取历史");
          const data = await files.read(item.path, signal);
          if (!flow.findNode(item.nodeId)) throw new Error("生成来源节点已删除，请重新读取历史");
          return new File([data], item.name, { type: item.mimeType });
        },
      },
    }], controller.signal);
    if (controller.signal.aborted) return;
    if (result.added) {
      historyVisible.value = false;
      ElMessage.success("已添加到画布");
    } else {
      historyImportError.value = result.failed[0]?.reason ?? "添加生成结果失败";
    }
  } catch (error) {
    if (!controller.signal.aborted) historyImportError.value = canvasImportError(error);
  } finally { if (historyImportController === controller) { historyImportController = undefined; historyAdding.value = false; } }
}

function clearSelectionHandles() {
  selectionHandleRef.value?.clear();
  groupHandleRefs.value.forEach(handle => handle.clear());
}

function clearConnection() {
  menuRequest++;
  preparingNodes.value = false;
  if (pendingHandle.value) {
    pendingHandle.value = undefined;
    flow.endConnection();
  }
  if (pendingGroup.value.length) {
    pendingGroup.value = [];
    clearSelectionHandles();
  }
}

function startSelectionConnection() {
  clearConnection();
  clearSelectionHandles();
  menu.value?.handleClose();
}

onBeforeUnmount(clearConnection);
onBeforeUnmount(() => { historyRequest++; historyController?.abort(); historyImportController?.abort(); releaseHistoryPreview?.(); });
flow.onConnectStart(() => {
  pendingHandle.value = undefined;
  clearConnection();
  menu.value?.handleClose();
});

flow.onConnectEnd((event) => {
  const handle = flow.connectionStartHandle.value;
  if (!handle || flow.connectionStatus.value === "valid" || !event || event.type === "touchcancel") return;
  const node = flow.findNode(handle.nodeId);
  if (!node || handle.id == null) return;
  const point = "changedTouches" in event ? event.changedTouches[0] : event;
  if (!point) return;
  const target = document.elementFromPoint(point.clientX, point.clientY);
  if (!target?.classList.contains("vue-flow__pane") || !flow.vueFlowRef.value?.contains(target)) return;
  void openMenu(event, true, [], { node, id: handle.id, type: handle.type, start: { ...handle } });
});

async function openMenu(event: MouseEvent | TouchEvent, nodesOnly = false, selection: GraphNode[] = [], handle?: DraggedHandle, group: GraphNode[] = []) {
  event.preventDefault();
  event.stopPropagation();
  const point = "changedTouches" in event ? event.changedTouches[0] : event;
  if (point) await showMenu(point, nodesOnly, { selection, handle, group });
}

function openToolbarPicker(trigger: HTMLButtonElement) {
  if (toolbarPickerVisible.value) return menu.value?.handleClose();
  const { left, top } = trigger.getBoundingClientRect();
  return showMenu({ clientX: left, clientY: top - 6 }, true, { trigger });
}

async function showMenu(
  { clientX, clientY }: { clientX: number; clientY: number },
  nodesOnly: boolean,
  { selection = [], handle, group = [], trigger }: { selection?: GraphNode[]; handle?: DraggedHandle; group?: GraphNode[]; trigger?: HTMLButtonElement },
) {
  emit("history");
  menu.value?.handleClose();
  clearConnection();
  await nextTick();
  if (!menu.value || (handle && flow.findNode(handle.node.id) !== handle.node)) return;
  toolbarTrigger.value = trigger;
  nodeQuery.value = "";
  activeNodeIndex.value = 0;
  pendingHandle.value = handle;
  pendingGroup.value = group;
  directNodes.value = nodesOnly;
  selectedNodes.value = [...selection];
  menuLevel.value = selection.length ? "selection" : nodesOnly ? "nodes" : "actions";
  nodePosition = screenToFlowCoordinate({ x: clientX, y: clientY });
  menuAnchor.value = { getBoundingClientRect: () => new DOMRect(clientX, clientY, 0, 0) };
  if (handle) {
    const bounds = flow.vueFlowRef.value!.getBoundingClientRect();
    // ACT: VueFlow 在释放后清空拖线；菜单期间复用其预览，避免创建临时节点或边。
    flow.startConnection(handle.start, { x: clientX - bounds.left, y: clientY - bounds.top });
  }
  await nextTick();
  menu.value?.handleOpen();
  if (handle || group.length) {
    const request = ++menuRequest;
    preparingNodes.value = true;
    // 拖线添加节点需要插件声明的端口；按需读取后再筛选兼容类型。
    await Promise.allSettled(remoteNodes.map(node => loadNodes([node.type])));
    if (request === menuRequest) preparingNodes.value = false;
  }
}

// 空白处右键：小幅抖动仍算点击并弹出菜单；按住移动超过阈值即视为拖动画布，不再弹菜单。
const paneDragThreshold = 5;
let rightPress: { x: number; y: number; moved: boolean } | undefined;

function isPaneTarget(target: EventTarget | null) {
  return target instanceof Element && target.classList.contains("vue-flow__pane") && !!flow.vueFlowRef.value?.contains(target);
}

function onPanePointerDown(event: PointerEvent) {
  rightPress = event.button === 2 && isPaneTarget(event.target) ? { x: event.clientX, y: event.clientY, moved: false } : undefined;
}

function onPanePointerMove(event: PointerEvent) {
  if (!rightPress || rightPress.moved) return;
  if (Math.abs(event.clientX - rightPress.x) > paneDragThreshold || Math.abs(event.clientY - rightPress.y) > paneDragThreshold) rightPress.moved = true;
}

function onPanePointerUp(event: PointerEvent) {
  const press = rightPress;
  rightPress = undefined;
  if (press && !press.moved && event.button === 2) void openMenu(event);
}

function clearRightPress() {
  rightPress = undefined;
}

onMounted(() => {
  window.addEventListener("pointerdown", onPanePointerDown, true);
  window.addEventListener("pointermove", onPanePointerMove, true);
  window.addEventListener("pointerup", onPanePointerUp, true);
  window.addEventListener("pointercancel", clearRightPress, true);
});
onBeforeUnmount(() => {
  window.removeEventListener("pointerdown", onPanePointerDown, true);
  window.removeEventListener("pointermove", onPanePointerMove, true);
  window.removeEventListener("pointerup", onPanePointerUp, true);
  window.removeEventListener("pointercancel", clearRightPress, true);
});

onSelectionContextMenu(({ event, nodes }) => openMenu(event, false, nodes));
onPaneClick(() => menu.value?.handleClose());
onMoveStart(() => menu.value?.handleClose());
flow.onNodeContextMenu(({ event, node }) => {
  if (boundShot(node.id)) { void openMenu(event, false, [node]); return; }
  clearConnection();
  menu.value?.handleClose();
});
defineExpose({ openMenu, openToolbarPicker, toolbarPickerVisible, deleteSelection });

async function handleCommand(command: unknown) {
  if (shownNodes.value.some(node => node.type === command)) {
    const request = menuRequest;
    if (runningNodeRequest === request) return;
    runningNodeRequest = request;
    try { await createNodeFromMenu(command); }
    finally { if (runningNodeRequest === request) runningNodeRequest = undefined; }
    return;
  }
  if (typeof command !== "string" || menuNodes.value.some(node => node.type === command)) return;

  if (command === "generationHistory") {
    historyPosition = { ...nodePosition };
    menu.value?.handleClose();
    historyVisible.value = true;
    return;
  }
  if (command === "library") {
    menu.value?.handleClose();
    openLibrary?.({ ...nodePosition });
    return;
  }
  if (command === "nodes" || command === "selection" || command === "arrange") {
    if (command === "arrange" && !canArrangeSelection.value) return;
    menuLevel.value = command;
    await nextTick();
    if (command === "nodes") focusNodeFilter();
    else menuList.value?.$el.focus();
    return;
  }
  if (command === "duplicateSelection") {
    if (selectionBusy || deleting.value || !selectedNodes.value.length) return;
    menu.value?.handleClose();
    emit("duplicateSelection");
    return;
  }
  if (command === "upload") {
    menu.value?.handleClose();
    uploadFiles?.({ ...nodePosition });
    return;
  }
  if (command === "undo" || command === "redo") {
    if (command === "undo" ? !canUndo : !canRedo) return;
    menu.value?.handleClose();
    if (command === "undo") emit("undo");
    else emit("redo");
    return;
  }
  await runInHistory(() => runCommand(command));
}

async function runInHistory(action: () => Promise<void>) {
  try { if (batchHistory) await batchHistory(action); else await action(); }
  catch (error) { ElMessage.error(error instanceof Error ? error.message : "画布操作失败"); }
}

async function createNodeFromMenu(command: unknown) {
  const position = toolbarTrigger.value ? getDefaultPosition : () => ({ ...nodePosition });
  if (command === "smartEdit") {
    await runInHistory(async () => {
      const id = crypto.randomUUID();
      const order = flow.getNodes.value.filter(node => node.type === command).length + 1;
      flow.removeSelectedElements();
      flow.nodesSelectionActive.value = false;
      addNodes({
        id,
        type: command,
        position: position(),
        data: {
          ...newGenerationData(command),
          label: `剪辑器 ${order}`,
        },
      });
      await nextTick();
      const created = flow.findNode(id);
      if (created) flow.addSelectedNodes([created]);
      menu.value?.handleClose();
    });
    return;
  }
  const node = shownNodes.value.find(option => option.type === command);
  if (!node) return;
  const handle = pendingHandle.value;
  const group = pendingGroup.value;
  const request = menuRequest;
  await runInHistory(async () => {
    await loadNodes([node.type]);
    if (request !== menuRequest || (handle && flow.findNode(handle.node.id) !== handle.node) || group.some(source => flow.findNode(source.id) !== source)) return;
    await addChosenNode(node, position(), request, handle, group);
  });
}

async function runCommand(command: unknown) {
  if (command === "horizontal" || command === "vertical" || command === "grid") {
    if (!canArrangeSelection.value) return;
    arrangeSelection(flow, selectedNodes.value, command);
    menu.value?.handleClose();
    return;
  }
  if (command === "paste") {
    if (!pasteNode || pasting.value) return;
    pasting.value = true;
    try {
      if (await pasteNode({ ...nodePosition })) menu.value?.handleClose();
    } finally {
      pasting.value = false;
    }
    return;
  }
  if (command === "deleteSelection") await deleteSelection();
}

async function addChosenNode(
  node: { type: string; label: string }, position: { x: number; y: number }, request: number,
  handle: DraggedHandle | undefined, group: GraphNode[],
) {
  const id = crypto.randomUUID();
  addNodes({ id, type: node.type, position, data: { ...newGenerationData(node.type), label: node.label } });
  if (!handle && !group.length) {
    flow.removeSelectedElements();
    flow.nodesSelectionActive.value = false;
    const created = flow.findNode(id);
    if (created) flow.addSelectedNodes([created]);
    return menu.value?.handleClose();
  }
  // ACT: 远端节点挂载后才注册端口，沿用画布工具的 nextTick 等待方式。
  await nextTick();
  const created = flow.findNode(id);
  if (request !== menuRequest) {
    if (created) flow.removeNodes(id, true);
    return;
  }
  if (group.length) {
    if (!created) return;
    const connections = flow.nodesConnectable.value
      ? getSelectionConnections(group, created, flow.getNodes.value, flow.getEdges.value)
      : undefined;
    if (connections) {
      flow.addEdges(connections);
      flow.removeSelectedElements();
      flow.nodesSelectionActive.value = false;
      clearConnection();
      menu.value?.handleClose();
    } else {
      flow.removeNodes(id, true);
      flow.removeSelectedElements();
      flow.addSelectedNodes(group);
      flow.nodesSelectionActive.value = true;
      ElMessage.warning("该节点的接收规则不允许整组选中节点连接");
    }
    return;
  }
  if (!handle) return;
  if (!created || flow.findNode(handle.node.id) !== handle.node) {
    clearConnection();
    return menu.value?.handleClose();
  }
  const sourceNode = handle.type === "source" ? handle.node : created;
  const targetNode = handle.type === "target" ? handle.node : created;
  const connection = (created.data.handles as NodeHandle[] | undefined)
    ?.filter((item) => item.type !== handle.type)
    .map((item) => ({
      source: sourceNode.id,
      target: targetNode.id,
      sourceHandle: handle.type === "source" ? handle.id : item.id,
      targetHandle: handle.type === "target" ? handle.id : item.id,
    }))
    .find(
      (item) =>
        flow.nodesConnectable.value &&
        sourceNode.connectable !== false &&
        targetNode.connectable !== false &&
        validateConnection(item, { sourceNode, targetNode, nodes: flow.getNodes.value, edges: flow.getEdges.value })
    );
  if (connection) flow.addEdges(connection);
  else ElMessage.warning("节点已创建，但没有兼容的端口可连接");
  clearConnection();
  menu.value?.handleClose();
}

async function deleteSelection(selection = selectedNodes.value) {
  if (selectionBusy || deleting.value) return;
  const nodes = getSelectionTree(selection.filter(node => node.deletable !== false), flow.getNodes.value).reverse();
  const nodeIds = new Set(nodes.filter(node => node.deletable !== false).map(node => node.id));
  deleting.value = true;
  try {
    for (const node of nodes) {
      if (node.deletable === false || flow.findNode(node.id) !== node) continue;
      if (flow.getNodes.value.some(item => item.parentNode === node.id && !nodeIds.has(item.id))) throw new Error("分组中存在不可删除的节点");
      if (flow.getConnectedEdges(node.id).some((edge) => edge.deletable === false)) throw new Error("节点存在不可删除的连接");
    }
    for (const node of nodes) {
      if (node.deletable === false || flow.findNode(node.id) !== node) continue;
      await useNodeEvent(node.id, flow).emit("delete");
      if (flow.getNodes.value.some(item => item.parentNode === node.id)) throw new Error("分组内容已变化，请重新删除");
      if (flow.findNode(node.id) === node) flow.removeNodes(node.id, true);
    }
    menu.value?.handleClose();
  } catch (error) {
    const message = (error as { response?: { data?: { message?: string } } })?.response?.data?.message;
    ElMessage.error(message || (error instanceof Error ? error.message : "删除选中节点失败"));
  } finally {
    selectedNodes.value = selectedNodes.value.filter((node) => flow.findNode(node.id) === node);
    deleting.value = false;
  }
}
</script>

<style lang="scss" scoped>
.nodeFilter {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: min(235px, calc(100vw - 32px));
  padding: 8px 10px;
  border-bottom: 1px solid var(--el-border-color-light);
  background: var(--el-bg-color-overlay);
  color: var(--el-text-color-secondary);

  input {
    width: 100%;
    min-width: 0;
    padding: 4px 0;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--el-text-color-primary);
    font: inherit;
  }
  &:focus-within { box-shadow: inset 0 -1px var(--el-color-primary); }
}
.nodeMenu {
  min-width: 180px;

  // 内置图标与节点图标统一为 16px 方形槽位和 10px 间距，文字才能落在同一列。
  :deep(.el-dropdown-menu__item .el-icon) {
    width: 16px;
    height: 16px;
    margin-right: 10px;
    font-size: 16px;
  }

  .activeOption { background: var(--el-fill-color); color: var(--el-text-color-primary); }

  .nodeTypeIcon {
    flex: none;
    width: 16px;
    height: 16px;
    margin-right: 10px;
  }

  :deep(.el-divider--horizontal) {
    margin: 4px 0;
  }

  .sectionTitle {
    padding: 6px 16px 2px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    line-height: 16px;
    cursor: default;
  }

  .nextIcon {
    margin-left: auto;
  }

  .shortcut {
    margin-left: auto;
    padding-left: 24px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    line-height: 1;
  }

  :deep(.el-dropdown-menu__item.is-disabled) .shortcut {
    color: var(--el-text-color-disabled);
  }
}

.historyImportError { color: var(--el-color-danger); overflow-wrap: anywhere; }

.historyPicker {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) minmax(0, 1.6fr);
  gap: 16px;
  min-height: 300px;

  .historyList { max-height: 360px; overflow: auto; }
  .historyItem { display: flex; width: 100%; align-items: center; gap: 10px; padding: 10px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--el-text-color-primary); text-align: left; cursor: pointer;
    &:hover, &.selected { background: var(--el-fill-color-light); }
    &.selected { border-color: var(--el-color-primary-light-5); }
    span { min-width: 0; display: grid; gap: 4px; }
    strong, small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    strong { font-size: 13px; font-weight: 500; }
    small { color: var(--el-text-color-secondary); font-size: 11px; }
    &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
  }
  .historyPreview { display: grid; min-height: 300px; place-items: center; overflow: hidden; border-radius: 6px; background: var(--el-fill-color-darker); color: var(--el-text-color-secondary);
    img, video { max-width: 100%; max-height: 360px; object-fit: contain; }
    audio { width: min(100%, 440px); }
  }
}

@media (max-width: 620px) {
  .historyPicker { grid-template-columns: 1fr; .historyList { max-height: 180px; } .historyPreview { min-height: 180px; } }
}
</style>
