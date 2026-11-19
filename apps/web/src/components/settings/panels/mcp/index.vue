<template>
  <div class="mcpSettings">
    <el-tabs v-model="activeTab" :beforeLeave="canLeave" aria-label="MCP 功能">
      <el-tab-pane label="外部工具" name="external" />
      <el-tab-pane label="允许外部控制" name="server" />
    </el-tabs>
    <mcpServers v-if="activeTab === 'external'" ref="toolsRef" :visible />
    <mcpServer v-else ref="serverRef" :visible />
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import mcpServers from "./mcpServers.vue";
import mcpServer from "./server.vue";

const { visible = true } = defineProps<{ visible?: boolean }>();
const activeTab = ref("external");
const toolsRef = ref<InstanceType<typeof mcpServers>>();
const serverRef = ref<InstanceType<typeof mcpServer>>();
async function canLeave() {
  return await (activeTab.value === "external" ? toolsRef.value?.canLeave() : serverRef.value?.canLeave()) ?? true;
}
defineExpose({ canLeave });
</script>

<style scoped lang="scss">
.mcpSettings {
  min-width: 0;
  .el-tabs { margin-bottom: 16px; }
}
</style>
