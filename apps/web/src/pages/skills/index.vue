<template>
  <libraryShell aria-label="技能仓库">
    <header class="pageHeading">
      <h1>技能仓库</h1>
      <p>在画布的 Agent 对话框输入 /，即可选择技能。</p>
    </header>
    <localExtensions ref="extensions" type="skill" />
  </libraryShell>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { onBeforeRouteLeave } from "vue-router";
import libraryShell from "@/components/libraryShell.vue";
import localExtensions from "@/components/settings/panels/localExtensions/index.vue";

const extensions = ref<InstanceType<typeof localExtensions>>();
onBeforeRouteLeave(() => extensions.value?.canLeave() ?? true);
</script>
