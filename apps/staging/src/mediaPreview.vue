<template>
  <div class="mediaPreview">
    <span v-if="generated" class="generatedLabel">AI 生成</span>
    <img v-if="mime.startsWith('image/')" :src="src" :alt="label" loading="lazy" />
    <video v-else :src="src" controls playsinline :preload="videoPreload ?? 'metadata'" :aria-label="label" />
    <button v-if="generated && mime.startsWith('image/')" type="button" :disabled="downloading" @click="downloadLabeledImage">
      {{ downloading ? "正在准备 PNG" : "下载带标识的 PNG" }}
    </button>
    <p v-if="downloadError" role="alert">{{ downloadError }}</p>
  </div>
</template>

<script setup lang="ts">
import { onUnmounted, ref } from "vue";
import { labelPng } from "./pngLabels";

const props = defineProps<{
  src: string; label: string; mime: string; assetId: string; generated: boolean; videoPreload?: "none" | "metadata";
}>();
const downloading = ref(false);
const downloadError = ref("");
let request: AbortController | undefined;

async function downloadLabeledImage() {
  if (downloading.value) return;
  const { src, assetId, label } = props;
  const controller = new AbortController();
  request = controller;
  downloading.value = true;
  downloadError.value = "";
  try {
    const response = await fetch(src, { signal: controller.signal });
    if (!response.ok) throw new Error("图片无法读取，请重新打开画布或分享链接");
    const bitmap = await createImageBitmap(await response.blob());
    const canvas = document.createElement("canvas");
    try {
      canvas.width = Math.max(160, bitmap.width);
      canvas.height = Math.max(80, bitmap.height);
      if (canvas.width > 8192 || canvas.height > 8192 || canvas.width * canvas.height > 16_777_216) throw new Error("图片尺寸超过浏览器导出上限");
      const context = canvas.getContext("2d");
      if (!context) throw new Error("当前浏览器无法导出 PNG");
      context.drawImage(bitmap, 0, 0);
      const text = "AI 生成";
      const size = Math.max(14, Math.ceil(Math.min(canvas.width, canvas.height) * 0.028));
      const padding = Math.ceil(size * 0.45);
      const margin = Math.ceil(size * 0.55);
      context.font = `600 ${size}px "Microsoft YaHei", "PingFang SC", sans-serif`;
      const width = Math.ceil(context.measureText(text).width) + padding * 2;
      const height = size + padding * 2;
      const x = canvas.width - width - margin;
      const y = canvas.height - height - margin;
      context.fillStyle = "#13292a";
      context.fillRect(x, y, width, height);
      context.fillStyle = "#ffffff";
      context.textBaseline = "middle";
      context.fillText(text, x + padding, y + height / 2);
    } finally {
      bitmap.close();
    }
    const encoded = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
    if (!encoded) throw new Error("当前浏览器无法导出 PNG");
    const file = await labelPng(encoded, assetId);
    if (controller.signal.aborted) return;
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    const name = label.replace(/\.[^.]{1,8}$/, "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "").trim().slice(0, 80);
    link.download = `${name || "零幕"}-AI生成.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch (error) {
    if (!controller.signal.aborted) downloadError.value = error instanceof Error ? error.message : "PNG 下载失败，请重试";
  } finally {
    if (request === controller) {
      request = undefined;
      downloading.value = false;
    }
  }
}

onUnmounted(() => request?.abort());
</script>

<style scoped>
.mediaPreview {
  display: grid;
  justify-items: start;
  gap: 6px;
  min-width: 0;

  .generatedLabel { padding: 2px 7px; border-radius: 4px; background: #173b37; color: white; font-size: .82rem; }
  img, video { display: block; width: 100%; max-height: var(--mediaPreviewHeight, 420px); object-fit: contain; background: #eaf0eb; }
  button { font: inherit; font-size: .88rem; padding: 5px 10px; }
  p { color: #842c22; overflow-wrap: anywhere; }
}
</style>
