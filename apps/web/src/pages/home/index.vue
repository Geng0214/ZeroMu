<template>
  <libraryShell :settingsHandler="openSettings">
    <cinematicHome @openAbout="openSettings('about')" />
    <settings v-model="settingsVisible" :initialPanel="settingsPanel" />
    <workspacePicker ref="workspaceDirectoryPicker" hideTrigger />
  </libraryShell>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import libraryShell from "@/components/libraryShell.vue";
import workspacePicker from "./workspacePicker.vue";
import { useWorkspaceStore } from "@/stores/workspace";
import settings from "@/components/settings/index.vue";
import cinematicHome from "./cinematicHome.vue";

const settingsVisible = ref(false);
const settingsPanel = ref("ui");
const router = useRouter();
const route = useRoute();
const opening = ref(false);
const workspaceStore = useWorkspaceStore();
const workspaceDirectoryPicker = ref<InstanceType<typeof workspacePicker>>();

function openSettings(panel = "ui") { settingsPanel.value = panel; settingsVisible.value = true; }
async function chooseWorkspace() {
  const picker = workspaceDirectoryPicker.value;
  if (opening.value || !picker) return;
  opening.value = true;
  try {
    const directory = await picker.chooseDirectory();
    if (directory && workspaceDirectoryPicker.value === picker) await workspaceStore.selectWorkspace(directory);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : "无法切换到该工作空间，请重试");
  } finally { opening.value = false; }
}
watch([() => route.query.selectWorkspace, workspaceDirectoryPicker], async ([requested, picker]) => {
  if (requested !== "1" || !picker || route.path !== "/home") return;
  const query = { ...route.query };
  delete query.selectWorkspace;
  try {
    const failure = await router.replace({ path: "/home", query, hash: route.hash });
    if (!failure && route.path === "/home") await chooseWorkspace();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : "无法打开工作空间选择器，请重试");
  }
}, { immediate: true, flush: "post" });
</script>
