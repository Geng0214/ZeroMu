<template>
  <header class="sharedHeader"><strong>零幕</strong><span>只读分享</span></header>
  <main class="sharedPage">
    <shareCanvas v-if="snapshot" :snapshot="snapshot" :shareToken="token" />
    <p v-else role="status">{{ notice || "正在打开画布" }}</p>
  </main>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, shallowRef, ref } from "vue";
import shareCanvas from "./shareCanvas.vue";
import type { ShareSnapshot } from "./shareSnapshot";

const token = location.pathname.split("/")[2] ?? "";
const snapshot = shallowRef<ShareSnapshot>();
const notice = ref("");
let timer: ReturnType<typeof setInterval>;
let loading = false;
let last = "";

async function load() {
  if (loading) return;
  loading = true;
  try {
    const response = await fetch(`/api/shares/${encodeURIComponent(token)}`);
    if (response.status === 404) {
      snapshot.value = undefined;
      notice.value = "此分享链接已撤回或不存在。";
      clearInterval(timer);
      return;
    }
    if (!response.ok) throw new Error("分享暂时无法打开。");
    const body = await response.text();
    if (body !== last) {
      snapshot.value = JSON.parse(body) as ShareSnapshot;
      last = body;
    }
  } catch (error) {
    if (!snapshot.value) notice.value = error instanceof Error ? error.message : "分享暂时无法打开。";
  } finally { loading = false; }
}

onMounted(() => {
  timer = setInterval(() => void load(), 15_000);
  void load();
});
onUnmounted(() => clearInterval(timer));
</script>

<style>
body:has(.sharedPage) { margin: 0; background: #f1f5f1; font: 16px/1.55 "Microsoft YaHei", "PingFang SC", system-ui, sans-serif; }
.sharedHeader {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px clamp(16px, 4vw, 54px);
  background: #173b37;
  color: #effaf7;
  strong { font-size: 1.3rem; }
}
.sharedPage { margin: 0 auto; max-width: 1400px; padding: clamp(16px, 4vw, 52px); }
</style>
