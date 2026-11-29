<template>
  <details class="screeningPanel" @toggle="openPanel">
    <summary>生成内容审核</summary>
    <button class="secondary" type="button" :disabled="busy" @click="run(load)">刷新审核队列</button>
    <p v-if="notice" role="status">{{ notice }}</p>
    <template v-if="data">
      <p>{{ data.enabled ? "已开启新任务审核。" : "新任务审核已关闭。此前进入审核的任务仍需处理。" }}</p>
      <p v-if="!data.jobs.length">暂无待审核内容。</p>
      <label v-else>
        待审核任务
        <select v-model="selectedId" :disabled="busy">
          <option v-for="job in data.jobs" :key="job.id" :value="job.id">
            {{ job.stage === "input" ? "生成请求" : "生成结果" }} · {{ job.username }} · {{ job.projectName }}
          </option>
        </select>
      </label>
      <section v-if="selected" :key="selected.id" class="screeningItem">
        <h2>{{ selected.kind === "image" ? "生图" : "图生视频" }} · {{ selected.stage === "input" ? "生成请求" : "生成结果" }}</h2>
        <p>提示词</p>
        <p class="prompt">{{ selected.prompt }}</p>
        <img v-if="selected.mime?.startsWith('image/')" :src="assetUrl" :alt="selected.stage === 'input' ? '待审首帧' : '待审生成图'" />
        <video v-else-if="selected.mime" :src="assetUrl" controls playsinline preload="metadata" />
        <div class="reviewActions">
          <button type="button" :disabled="busy" @click="decide(true)">{{ selected.stage === "input" ? "通过并提交生成" : "通过并写回画布" }}</button>
          <button class="secondary" type="button" :disabled="busy" @click="decide(false)">驳回</button>
        </div>
      </section>
    </template>
  </details>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import type { GenerationScreeningView, ScreeningDecision } from "./generationScreening";

const props = defineProps<{
  load: () => Promise<GenerationScreeningView>;
  record: (id: string, decision: ScreeningDecision) => Promise<GenerationScreeningView>;
}>();
const data = shallowRef<GenerationScreeningView>();
const selectedId = ref("");
const selected = computed(() => data.value?.jobs.find(job => job.id === selectedId.value));
const assetUrl = computed(() => `/api/generationScreening/${encodeURIComponent(selectedId.value)}/asset`);
const notice = ref("");
const busy = ref(false);

async function run(action: () => Promise<GenerationScreeningView>) {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  try {
    data.value = await action();
    if (!selected.value) selectedId.value = data.value.jobs[0]?.id ?? "";
  } catch (error) {
    notice.value = error instanceof Error ? error.message : "处理审核失败，请重试";
  } finally { busy.value = false; }
}

function openPanel(event: Event) {
  if ((event.currentTarget as HTMLDetailsElement).open) return run(props.load);
}

function decide(approved: boolean) {
  const item = selected.value;
  if (!item) return;
  const message = approved
    ? (item.stage === "input" ? "通过后会提交 Agnes 并可能产生费用，确认通过？" : "通过后结果对创作者可见，确认通过？")
    : (item.stage === "input" ? "驳回后会取消本次请求，确认驳回？" : "驳回会清除待审结果，已产生的 Agnes 费用仍需核对，确认驳回？");
  if (window.confirm(message)) return run(() => props.record(item.id, { stage: item.stage, approved }));
}
</script>

<style scoped>
.screeningPanel {
  margin-top: 12px;
  width: min(100%, 620px);
  padding: 8px 12px;
  border: 1px solid var(--line);
  background: var(--paper);
  overflow-wrap: anywhere;

  summary { cursor: pointer; }
  p, label { margin-block: 6px; }
  label, .screeningItem { display: grid; gap: 6px; }
  button { margin-top: 6px; }
  .screeningItem { border-top: 1px solid var(--line); padding-top: 8px; }
  h2 { font-size: 1rem; }
  .prompt { white-space: pre-wrap; }
  img, video { max-width: 100%; max-height: 320px; }
  .reviewActions { display: flex; flex-wrap: wrap; gap: 6px; }
}
</style>
