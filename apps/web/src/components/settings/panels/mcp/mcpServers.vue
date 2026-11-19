<template>
  <div class="mcpServers">
    <div class="toolbar">
      <p>连接本地或远程 MCP 服务，供 Agent 调用工具。保存后在下一轮对话生效。</p>
      <div class="actions">
        <el-button :loading="loading" @click="loadServers">刷新</el-button>
        <el-button v-if="canManage" type="primary" :disabled="loading" @click="openEditor()">添加 MCP</el-button>
      </div>
    </div>
    <el-alert v-if="listError" :title="listError" type="error" :closable="false" showIcon />
    <el-alert v-if="!loading && !listError && !canManage" title="请在桌面端或服务器本机添加、编辑和测试 MCP。" type="info" :closable="false" showIcon />
    <p v-if="!loading && !listError && !servers.length" class="emptyText">尚未添加外部 MCP 服务。</p>
    <ul class="serverList">
      <li v-for="server in servers" :key="server.id">
        <div class="serverInfo">
          <div class="serverHeading"><strong>{{ server.name }}</strong><el-tag :type="server.status === 'error' ? 'danger' : server.status === 'connected' ? 'success' : 'info'" size="small">{{ statusLabels[server.status] }}</el-tag></div>
          <p>{{ transportLabels[server.transport] }}<template v-if="server.toolCount !== undefined"> · {{ server.toolCount }} 个工具</template></p>
          <p v-if="server.loadError" class="errorText" role="alert">{{ server.loadError }}</p>
          <p v-if="server.secretsUnavailable" class="errorText">已保存的凭据不可用，请编辑并重新填写。</p>
        </div>
        <div v-if="canManage" class="actions">
          <el-switch :modelValue="server.enabled" :loading="pendingServers.has(server.id)" :disabled="loading" :aria-label="`${server.enabled ? '停用' : '启用'} ${server.name}`" @change="value => setEnabled(server, value === true)" />
          <el-button :disabled="loading || pendingServers.has(server.id)" @click="openEditor(server)">编辑</el-button>
          <el-popconfirm :title="`移除“${server.name}”及其已保存凭据？需要时需重新添加。`" confirmButtonText="移除服务" confirmButtonType="danger" cancelButtonText="取消" @confirm="removeServer(server)">
            <template #reference><el-button type="danger" plain :disabled="loading || pendingServers.has(server.id)">移除服务</el-button></template>
          </el-popconfirm>
        </div>
      </li>
    </ul>

    <el-dialog v-model="editorVisible" :title="form.id ? '编辑 MCP' : '添加 MCP'" width="min(680px, calc(100vw - 32px))" alignCenter appendToBody :closeOnClickModal="false" :closeOnPressEscape="!saving" :showClose="!saving" :beforeClose="closeEditor" @closed="clearEditor">
      <el-form labelPosition="top" :disabled="saving || testing">
        <div class="formRow">
          <el-form-item label="名称" required><el-input v-model="form.name" :maxlength="100" autocomplete="off" /></el-form-item>
          <el-form-item label="连接方式"><el-select v-model="form.transport" aria-label="MCP 连接方式"><el-option v-for="(label, transport) in transportLabels" :key="transport" :label :value="transport" /></el-select></el-form-item>
        </div>
        <template v-if="form.transport === 'stdio'">
          <el-form-item label="启动命令" required><el-input v-model="form.command" autocomplete="off" dir="ltr" /></el-form-item>
          <p class="fieldHint">命令以运行零幕的系统用户权限启动，请添加你信任的本地服务。</p>
          <el-form-item label="参数（每行一个）"><el-input v-model="form.args" type="textarea" :rows="3" dir="ltr" autocomplete="off" /></el-form-item>
          <p class="fieldHint">每行作为一个完整参数，路径含空格时无需加引号。访问凭据请放在环境变量中。</p>
          <el-form-item label="工作目录（可选）"><el-input v-model="form.cwd" autocomplete="off" dir="ltr" /></el-form-item>
        </template>
        <template v-else>
          <el-form-item label="服务地址" required><el-input v-model="form.url" autocomplete="off" dir="ltr" /></el-form-item>
          <p class="fieldHint">填写 HTTP 或 HTTPS 地址。地址中的查询参数会单独加密保存，不会回显。</p>
          <el-form-item label="查询参数（可选）"><el-input v-model="form.query" type="password" showPassword :disabled="form.clearQuery" autocomplete="off" dir="ltr" /></el-form-item>
          <p class="fieldHint">{{ form.queryConfigured ? '已保存查询参数；留空保留，填写则完整替换。' : '可单独填写 key=value&key2=value2，或直接粘贴含查询参数的服务地址。' }}</p>
          <el-checkbox v-if="form.queryConfigured" v-model="form.clearQuery">清除已保存的查询参数</el-checkbox>
        </template>
        <el-form-item :label="form.transport === 'stdio' ? '环境变量（JSON，可选）' : '请求头（JSON，可选）'">
          <el-input v-model="form.secrets" type="textarea" :rows="4" autocomplete="off" :spellcheck="false" dir="ltr" />
          <p class="fieldHint">{{ form.secretNames.length ? `已保存 ${form.secretNames.join('、')}；值不会回显。留空保留，输入 {} 清除，填写 JSON 则完整替换。` : '填写键和值均为字符串的 JSON 对象。' }}</p>
        </el-form-item>
        <el-switch v-model="form.enabled" aria-label="启用此 MCP 服务" activeText="启用此 MCP" />
      </el-form>
      <el-alert v-if="editorError" class="editorFeedback" :title="editorError" type="error" :closable="false" showIcon />
      <div v-if="testResult" class="testResult" role="status">
        <p>连接成功，发现 {{ testResult.tools.length }} 个工具。</p>
        <details v-if="testResult.tools.length"><summary>查看工具</summary><ul><li v-for="tool in testResult.tools" :key="tool.name"><strong>{{ tool.name }}</strong><p v-if="tool.description">{{ tool.description }}</p></li></ul></details>
      </div>
      <template #footer>
        <el-button :disabled="saving" @click="closeEditor()">取消</el-button>
        <el-button :loading="testing" :disabled="saving" @click="testConnection">测试连接</el-button>
        <el-button type="primary" :loading="saving" :disabled="testing" @click="saveServer">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import axios from "axios";
import { ElMessage, ElMessageBox } from "element-plus";

type McpServerConfig = {
  id: string; revision: string; name: string; enabled: boolean; transport: "stdio" | "http" | "sse";
  command?: string; args?: string[]; cwd?: string; url?: string; env?: Record<string, string>; headers?: Record<string, string>;
  secretNames: string[]; queryConfigured?: boolean; secretsUnavailable?: boolean; status: "disabled" | "idle" | "connected" | "error"; toolCount?: number; loadError?: string;
};
type TestResult = { serverName?: string; tools: { name: string; description?: string }[] };
const props = withDefaults(defineProps<{ visible?: boolean }>(), { visible: true });
const requestHeaders = { "x-toonflow-workspace": "1" };
const transportLabels = { stdio: "本地（stdio）", http: "远程（Streamable HTTP）", sse: "远程（SSE）" };
const statusLabels = { disabled: "已停用", idle: "待使用", connected: "已连接", error: "连接失败" };
const servers = ref<McpServerConfig[]>([]);
const canManage = ref(false);
const loading = ref(false);
const listError = ref("");
const pendingServers = ref(new Set<string>());
const editorVisible = ref(false);
const saving = ref(false);
const testing = ref(false);
const editorError = ref("");
const testResult = ref<TestResult>();
const form = ref({
  id: "", revision: "", name: "", enabled: true, transport: "stdio" as McpServerConfig["transport"],
  command: "", args: "", cwd: "", url: "", query: "", clearQuery: false, queryConfigured: false, secrets: "", secretNames: [] as string[],
});
const formSnapshot = computed(() => JSON.stringify(form.value));
let originalArgs: string[] = [];
let originalForm = "";
let confirmingLeave = false;
let controller = new AbortController();
let listController: AbortController | undefined;
let testController: AbortController | undefined;

function errorMessage(cause: unknown) {
  return axios.isAxiosError<{ message?: string }>(cause) ? cause.response?.data?.message || cause.message : cause instanceof Error ? cause.message : "操作失败";
}

function clearEditor() {
  form.value.secrets = "";
  form.value.query = "";
  if (URL.canParse(form.value.url)) {
    const url = new URL(form.value.url);
    url.search = "";
    form.value.url = url.href;
  }
  testResult.value = undefined;
  editorError.value = "";
}

async function canLeave() {
  if (saving.value || testing.value || pendingServers.value.size) {
    ElMessage.warning("MCP 操作正在进行，请等待完成或先取消连接测试");
    return false;
  }
  if (!editorVisible.value || formSnapshot.value === originalForm) return true;
  if (confirmingLeave) return false;
  confirmingLeave = true;
  try {
    await ElMessageBox.confirm("MCP 配置尚未保存，确定放弃修改吗？", "未保存的配置", { confirmButtonText: "放弃修改", cancelButtonText: "继续编辑", type: "warning" });
    return true;
  } catch { return false; }
  finally { confirmingLeave = false; }
}

async function closeEditor(done?: () => void) {
  testController?.abort();
  testing.value = false;
  if (await canLeave()) (done ?? (() => { editorVisible.value = false; }))();
}
defineExpose({ canLeave });

function stopRequests() {
  controller.abort();
  listController?.abort();
  testController?.abort();
  loading.value = false;
  editorVisible.value = false;
  clearEditor();
}

async function loadServers() {
  if (!props.visible || controller.signal.aborted) return;
  listController?.abort();
  listController = new AbortController();
  const signal = AbortSignal.any([controller.signal, listController.signal]);
  loading.value = true;
  listError.value = "";
  try {
    const { data } = await axios.get<{ code: number; data: { servers: McpServerConfig[]; canManage: boolean }; message?: string }>("/api/mcp/servers/list", { headers: requestHeaders, signal });
    if (signal.aborted) return;
    if (data.code !== 200) throw new Error(data.message || "读取 MCP 服务失败");
    if (!Array.isArray(data.data?.servers) || data.data.servers.some(server => !server || typeof server.id !== "string" || typeof server.name !== "string" || !Object.hasOwn(transportLabels, server.transport) || !Object.hasOwn(statusLabels, server.status))) throw new Error("MCP 服务列表格式错误");
    servers.value = data.data.servers;
    canManage.value = data.data.canManage === true;
  } catch (cause) {
    if (!signal.aborted) listError.value = errorMessage(cause);
  } finally { if (!signal.aborted) loading.value = false; }
}

function openEditor(server?: McpServerConfig) {
  if (!canManage.value || loading.value || server && pendingServers.value.has(server.id)) return;
  originalArgs = [...(server?.args ?? [])];
  form.value = {
    id: server?.id ?? "", revision: server?.revision ?? "", name: server?.name ?? "", enabled: server?.enabled ?? true,
    transport: server?.transport ?? "stdio", command: server?.command ?? "", args: originalArgs.join("\n"),
    cwd: server?.cwd ?? "", url: server?.url ?? "", query: "", clearQuery: false, queryConfigured: server?.queryConfigured ?? false, secrets: "", secretNames: server?.secretNames ?? [],
  };
  clearEditor();
  originalForm = formSnapshot.value;
  editorVisible.value = true;
}

function serverFromForm() {
  const value = form.value;
  if (!value.name.trim()) throw new Error("请填写 MCP 名称");
  let secrets: Record<string, string> | undefined;
  if (value.secrets.trim()) {
    let parsed: unknown;
    try { parsed = JSON.parse(value.secrets); } catch { throw new Error("环境变量或请求头必须是有效的 JSON 对象"); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.values(parsed).some(item => typeof item !== "string")) throw new Error("环境变量或请求头的所有值必须是字符串");
    secrets = parsed as Record<string, string>;
  }
  const common = { ...(value.id ? { id: value.id } : {}), name: value.name.trim(), enabled: value.enabled };
  if (value.transport === "stdio") {
    if (!value.command.trim()) throw new Error("请填写启动命令");
    return { ...common, transport: "stdio", command: value.command.trim(), args: value.args === originalArgs.join("\n") ? originalArgs : value.args ? value.args.split(/\r?\n/) : [], cwd: value.cwd.trim() || undefined, env: secrets };
  }
  if (!URL.canParse(value.url.trim())) throw new Error("请输入有效的 MCP 服务地址");
  return { ...common, transport: value.transport, url: value.url.trim(), query: value.clearQuery ? "" : value.query || undefined, headers: secrets };
}

async function saveServer() {
  if (!canManage.value || saving.value || testing.value) return;
  const signal = controller.signal;
  editorError.value = "";
  try {
    const server = serverFromForm();
    saving.value = true;
    const { data } = await axios.put("/api/mcp/servers/save", { server, revision: form.value.revision || undefined }, { headers: requestHeaders, signal });
    if (signal.aborted) return;
    if (data.code !== 200) throw new Error(data.message || "保存 MCP 配置失败");
    editorVisible.value = false;
    await loadServers();
    if (!signal.aborted) ElMessage.success("MCP 配置已保存");
  } catch (cause) {
    if (!signal.aborted) editorError.value = errorMessage(cause);
  } finally { saving.value = false; }
}

async function testConnection() {
  if (!canManage.value || saving.value || testing.value) return;
  testController?.abort();
  const currentTest = new AbortController();
  testController = currentTest;
  const signal = AbortSignal.any([controller.signal, currentTest.signal]);
  const snapshot = formSnapshot.value;
  editorError.value = "";
  testResult.value = undefined;
  try {
    const server = serverFromForm();
    testing.value = true;
    const { data } = await axios.post<{ code: number; data: TestResult; message?: string }>("/api/mcp/servers/test", { server, revision: form.value.revision || undefined }, { headers: requestHeaders, signal });
    if (signal.aborted || snapshot !== formSnapshot.value) return;
    if (data.code !== 200) throw new Error(data.message || "MCP 连接失败");
    if (!Array.isArray(data.data?.tools)) throw new Error("MCP 工具列表格式错误");
    testResult.value = data.data;
  } catch (cause) {
    if (!signal.aborted) editorError.value = errorMessage(cause);
  } finally { if (testController === currentTest) testing.value = false; }
}

async function setEnabled(server: McpServerConfig, enabled: boolean) {
  if (!canManage.value || loading.value || pendingServers.value.has(server.id)) return;
  const signal = controller.signal;
  pendingServers.value.add(server.id);
  try {
    const { data } = await axios.post("/api/mcp/servers/setEnabled", { id: server.id, enabled, revision: server.revision }, { headers: requestHeaders, signal });
    if (signal.aborted) return;
    if (data.code !== 200) throw new Error(data.message || "更新 MCP 状态失败");
    Object.assign(server, data.data);
  } catch (cause) {
    if (!signal.aborted) listError.value = errorMessage(cause);
  } finally { pendingServers.value.delete(server.id); }
}

async function removeServer(server: McpServerConfig) {
  if (!canManage.value || loading.value || pendingServers.value.has(server.id)) return;
  const signal = controller.signal;
  pendingServers.value.add(server.id);
  try {
    const { data } = await axios.delete("/api/mcp/servers/remove", { data: { id: server.id, revision: server.revision }, headers: requestHeaders, signal });
    if (signal.aborted) return;
    if (data.code !== 200) throw new Error(data.message || "移除 MCP 失败");
    servers.value = servers.value.filter(item => item.id !== server.id);
  } catch (cause) {
    if (!signal.aborted) listError.value = errorMessage(cause);
  } finally { pendingServers.value.delete(server.id); }
}

watch(formSnapshot, () => { testResult.value = undefined; });
watch(editorVisible, visible => { if (!visible) testController?.abort(); });
watch(() => props.visible, visible => {
  stopRequests();
  if (!visible) return;
  controller = new AbortController();
  void loadServers();
}, { immediate: true });
onBeforeUnmount(stopRequests);
</script>

<style scoped lang="scss">
.mcpServers {
  .toolbar { display: flex; align-items: start; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 16px;
    > p { flex: 1 1 240px; margin: 0; color: var(--el-text-color-secondary); line-height: 1.7; }
  }
  .actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; .el-button { margin-left: 0; } }
  .emptyText { margin: 24px 0; color: var(--el-text-color-secondary); }
  .serverList { list-style: none; padding: 0; margin: 16px 0;
    > li { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 16px; padding: 16px 0; border-bottom: 1px solid var(--el-border-color-light);
      .serverInfo { flex: 1 1 220px; min-width: 0;
        .serverHeading { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; strong { overflow-wrap: anywhere; } }
        p { margin: 6px 0 0; color: var(--el-text-color-secondary); font-size: 12px; overflow-wrap: anywhere; }
        .errorText { color: var(--el-color-danger); }
      }
    }
  }
}
.formRow { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; @media (max-width: 520px) { grid-template-columns: 1fr; gap: 0; } }
.fieldHint { margin: 6px 0 16px; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.editorFeedback { margin-top: 16px; }
.testResult { margin-top: 16px; color: var(--el-text-color-regular);
  > p { color: var(--el-text-color-primary); }
  summary { cursor: pointer; }
  ul { padding-left: 20px; max-height: 260px; overflow: auto;
    li { margin-bottom: 12px; overflow-wrap: anywhere; p { margin: 4px 0; color: var(--el-text-color-secondary); font-size: 12px; } }
  }
}
</style>
