<template>
  <header class="sharedHeader"><strong>零幕</strong><span>只读分享</span></header>
  <main class="sharedPage">
    <shareCanvas v-if="snapshot" :snapshot="snapshot" :shareToken="token" />
    <p v-else role="status">{{ notice || "正在打开画布" }}</p>
    <details v-if="snapshot" class="reportShare">
      <summary>举报此分享</summary>
      <form @submit.prevent="reportShare">
        <label for="reportReason">举报原因</label>
        <select id="reportReason" v-model="reason" required :disabled="reporting">
          <option value="" disabled>选择原因</option>
          <option v-for="(label, value) in reportReasons" :key="value" :value="value">{{ label }}</option>
        </select>
        <button type="submit" :disabled="reporting || !reason">提交举报</button>
        <p v-if="reportNotice" role="status">{{ reportNotice }}</p>
      </form>
    </details>
  </main>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, shallowRef, ref } from "vue";
import shareCanvas from "./shareCanvas.vue";
import { reportReasons } from "./shareSnapshot";
import type { ShareReportReason, ShareSnapshot } from "./shareSnapshot";

const token = location.pathname.split("/")[2] ?? "";
const snapshot = shallowRef<ShareSnapshot & { published: number }>();
const notice = ref("");
const reason = ref<ShareReportReason | "">("");
const reporting = ref(false);
const reportNotice = ref("");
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
      const updated = JSON.parse(body) as ShareSnapshot & { published: number };
      if (snapshot.value && updated.published !== snapshot.value.published && reason.value) {
        reason.value = "";
        reportNotice.value = "分享已更新，请查看新版后选择举报原因。";
      }
      snapshot.value = updated;
      last = body;
    }
  } catch (error) {
    if (!snapshot.value) notice.value = error instanceof Error ? error.message : "分享暂时无法打开。";
  } finally { loading = false; }
}

async function reportShare() {
  const current = snapshot.value;
  if (!current || !reason.value || reporting.value) return;
  reporting.value = true;
  reportNotice.value = "";
  try {
    const response = await fetch(`/api/shares/${encodeURIComponent(token)}/reports`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: current.published, reason: reason.value }),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      if (response.status === 404 || response.status === 409) void load();
      throw new Error(result.message || "举报暂时无法提交，请稍后再试");
    }
    reportNotice.value = "已收到，站主会核对该分享。";
    reason.value = "";
  } catch (error) {
    reportNotice.value = error instanceof Error ? error.message : "举报暂时无法提交";
  } finally {
    reporting.value = false;
  }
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
.sharedPage {
  margin: 0 auto;
  max-width: 1400px;
  padding: clamp(16px, 4vw, 52px);

  .reportShare {
    margin-top: 16px;
    padding: 10px 12px;
    border: 1px solid #c9dad3;
    background: #fcfdf9;
    color: #13292a;

    summary { cursor: pointer; }
    form { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
    select, button { font: inherit; padding: 6px 10px; }
    p { flex-basis: 100%; margin: 0; }
  }
}
</style>
