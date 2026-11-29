<template>
  <el-dialog v-model="visible" :title="`技能 · ${skill.displayName}`" width="min(1080px, calc(100vw - 32px))" alignCenter appendToBody :closeOnClickModal="false" :beforeClose="close" @closed="emit('closed')">
    <el-alert v-if="error" :title="error" type="error" :closable="false" showIcon />
    <div v-loading="loading" class="skillEditor">
      <nav class="fileList" aria-label="技能文件">
        <el-button v-for="path in files" :key="path" text :type="selectedPath === path ? 'primary' : undefined" :disabled="saving || loading || confirming" @click="selectFile(path)"><span class="fileName">{{ path }}</span><span v-if="drafts.get(path) && drafts.get(path)!.content !== drafts.get(path)!.original" class="dirtyMark" aria-label="未保存">●</span></el-button>
      </nav>
      <div class="fileContent">
        <el-text v-if="selectedPath === mainPath" size="small" type="info">name 为技能标识，不可修改</el-text>
        <el-input v-if="selectedFile" v-model="selectedFile.content" class="sourceInput" type="textarea" :rows="20" resize="none" :readonly="readOnly" :disabled="saving || loading" :spellcheck="false" :aria-label="`${selectedPath} 源码`" />
      </div>
    </div>
    <template #footer>
      <el-button :disabled="saving || confirming" @click="close()">关闭</el-button>
      <el-button v-if="!readOnly" type="primary" :loading="saving" :disabled="loading || confirming || !selectedFile || selectedFile.content === selectedFile.original" @click="save">保存当前文件</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import axios from "axios";
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import type { Plugin } from "./types";

const { skill, readOnly } = defineProps<{ skill: Plugin; readOnly?: boolean }>();
const emit = defineEmits<{ saved: []; closed: [] }>();
const visible = ref(true);
const files = ref<string[]>([]);
const mainPath = ref("");
const selectedPath = ref("");
const drafts = reactive(new Map<string, { content: string; original: string }>());
const selectedFile = computed(() => drafts.get(selectedPath.value));
const loading = ref(true);
const saving = ref(false);
const confirming = ref(false);
const error = ref("");
const headers = { "x-toonflow-workspace": "1" };
let controller = new AbortController();

function errorMessage(cause: unknown) {
  return axios.isAxiosError(cause) ? cause.response?.data?.message || cause.message : cause instanceof Error ? cause.message : "操作失败，请重试";
}

onMounted(async () => {
  try {
    const { data } = await axios.get("/api/skills/list", { params: { name: skill.name }, headers, signal: controller.signal });
    if (data.code !== 200 || typeof data.data?.mainPath !== "string" || !Array.isArray(data.data.files) || !data.data.files.every((path: unknown) => typeof path === "string")) throw new Error(data.message || "技能文件列表格式错误");
    mainPath.value = data.data.mainPath;
    files.value = data.data.files;
    await selectFile(mainPath.value);
  } catch (cause) {
    if (!controller.signal.aborted) error.value = errorMessage(cause);
  } finally { loading.value = false; }
});
onBeforeUnmount(() => controller.abort());

async function selectFile(path: string) {
  if (saving.value || confirming.value) return;
  controller.abort();
  const request = new AbortController();
  controller = request;
  selectedPath.value = path;
  error.value = "";
  loading.value = true;
  try {
    if (drafts.has(path)) return;
    const { data } = await axios.get("/api/skills/read", { params: { name: skill.name, ...(path === mainPath.value ? {} : { path }) }, headers, signal: request.signal });
    if (request.signal.aborted) return;
    if (data.code !== 200 || typeof data.data?.content !== "string") throw new Error(data.message || "技能内容格式错误");
    drafts.set(path, { content: data.data.content, original: data.data.content });
  } catch (cause) {
    if (!request.signal.aborted) error.value = errorMessage(cause);
  } finally {
    if (!request.signal.aborted) loading.value = false;
  }
}

async function close(done?: () => void) {
  if (saving.value || confirming.value) return false;
  if ([...drafts.values()].some(file => file.content !== file.original)) {
    confirming.value = true;
    try { await ElMessageBox.confirm("修改尚未保存，确定放弃修改并关闭吗？", "未保存的修改", { confirmButtonText: "放弃修改", cancelButtonText: "继续编辑", type: "warning" }); }
    catch { return false; }
    finally { confirming.value = false; }
  }
  if (done) done();
  else visible.value = false;
  return true;
}

defineExpose({ close });

async function save() {
  const file = selectedFile.value;
  if (!file || loading.value || saving.value || confirming.value || file.content === file.original) return;
  const path = selectedPath.value;
  const content = file.content;
  saving.value = true;
  error.value = "";
  try {
    const { data } = await axios.put("/api/skills/save", { name: skill.name, ...(path === mainPath.value ? {} : { path }), content }, { headers });
    if (data.code !== 200) throw new Error(data.message || "保存失败");
    file.original = content;
    emit("saved");
    ElMessage.success("技能文件已保存");
  } catch (cause) { error.value = errorMessage(cause); }
  finally { saving.value = false; }
}
</script>

<style scoped lang="scss">
.skillEditor {
  display: flex;
  gap: 16px;
  height: min(60vh, 560px);
  min-height: 220px;
  margin-top: 12px;

  .fileList {
    display: flex;
    flex-direction: column;
    flex: 0 0 min(220px, 30%);
    overflow-y: auto;
    .el-button {
      justify-content: flex-start;
      margin: 0;
      min-height: 32px;
      flex-shrink: 0;
      :deep(> span) { min-width: 0; gap: 6px; }
      .fileName { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dirtyMark { color: var(--el-color-warning); }
    }
  }
  .fileContent {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    gap: 8px;
    .sourceInput { flex: 1; :deep(textarea) { height: 100%; font-family: ui-monospace, Consolas, monospace; line-height: 1.6; tab-size: 2; } }
  }
}
</style>
