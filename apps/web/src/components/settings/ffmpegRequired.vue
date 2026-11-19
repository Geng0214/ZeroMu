<template>
  <el-dialog v-model="visible" title="需要 FFmpeg" width="min(680px, calc(100vw - 32px))" alignCenter appendToBody destroyOnClose>
    <el-alert class="installationHint" title="当前音视频操作缺少可用的 FFmpeg 或 ffprobe。安装或配置完成后，请重新发起刚才的操作。" type="warning" :closable="false" showIcon />
    <ffmpeg v-if="visible" :visible />
  </el-dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import ffmpeg from "./panels/ffmpeg.vue";

const visible = ref(false);
let events: EventSource | undefined;

onMounted(() => {
  events = new EventSource("/api/ffmpeg/events");
  events.onmessage = event => {
    let data: { type?: string };
    try { data = JSON.parse(event.data); }
    catch { return; }
    if (data?.type === "required") visible.value = true;
  };
});
onBeforeUnmount(() => {
  events?.close();
  visible.value = false;
});
</script>

<style scoped lang="scss">
.installationHint { margin-bottom: 12px; }
</style>
