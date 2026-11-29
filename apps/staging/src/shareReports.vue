<template>
  <details class="shareReports" @toggle="onToggle">
    <summary>分享举报</summary>
    <button class="secondary" type="button" :disabled="busy" @click="run(load)">刷新</button>
    <p v-if="notice" role="status">{{ notice }}</p>
    <template v-if="data">
      <p v-if="!data.reports.length">暂无举报。</p>
      <ul v-else>
        <li v-for="item in data.reports" :key="item.id">
          <div>
            <strong>{{ item.name }}</strong>
            <p>{{ reportReasons[item.reason] }} · {{ statusLabels[item.status] }} · {{ new Date(item.reportedAt).toLocaleString() }}</p>
            <p v-if="item.status === 'pending' && !item.current">被举报的分享版本已更新或撤回。</p>
          </div>
          <template v-if="item.status === 'pending'">
            <a v-if="item.current" :href="`/share/${item.token}`" target="_blank" rel="noopener noreferrer">查看公开版本</a>
            <button class="secondary" type="button" :disabled="busy" @click="run(() => review(item.id, 'dismiss'))">关闭举报</button>
            <button v-if="item.current" type="button" :disabled="busy" @click="remove(item.id)">下架分享</button>
          </template>
        </li>
      </ul>
      <template v-if="data.restricted.length">
        <h2>暂停公开分享的画布</h2>
        <ul>
          <li v-for="item in data.restricted" :key="item.id">
            <strong>{{ item.name }}</strong>
            <button class="secondary" type="button" :disabled="busy" @click="release(item.id)">允许重新发布</button>
          </li>
        </ul>
      </template>
    </template>
  </details>
</template>

<script setup lang="ts">
import { ref, shallowRef } from "vue";
import { reportReasons } from "./shareSnapshot";
import type { ShareReportsView } from "./shareModeration";

const props = defineProps<{
  load: () => Promise<ShareReportsView>;
  review: (id: string, action: "dismiss" | "remove") => Promise<ShareReportsView>;
  release: (id: string) => Promise<ShareReportsView>;
}>();
const statusLabels = { pending: "待处理", dismissed: "已关闭", removed: "已下架" };
const data = shallowRef<ShareReportsView>();
const notice = ref("");
const busy = ref(false);

async function run(action: () => Promise<ShareReportsView>) {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  try { data.value = await action(); }
  catch (error) { notice.value = error instanceof Error ? error.message : "暂时无法处理举报"; }
  finally { busy.value = false; }
}

function onToggle(event: Event) {
  if ((event.currentTarget as HTMLDetailsElement).open) return run(props.load);
}
function remove(id: string) {
  if (window.confirm("下架后，原分享链接会立即失效，画布将暂停发布。确定下架吗？")) return run(() => props.review(id, "remove"));
}
function release(id: string) {
  if (window.confirm("允许这张画布重新发布？之前的分享链接仍然失效。")) return run(() => props.release(id));
}
</script>

<style scoped>
.shareReports {
  margin-top: 12px;
  padding: 8px 12px;
  max-width: 760px;
  border: 1px solid var(--line);
  background: var(--paper);
  summary { cursor: pointer; }
  button { margin-block: 6px; }
  h2 { font-size: 1rem; margin-top: 8px; }
  ul {
    margin: 6px 0 0;
    padding: 0;
    list-style: none;
    li {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding: 4px 0;
      border-top: 1px solid var(--line);
      div, strong { flex: 1 1 175px; overflow-wrap: anywhere; }
      p { font-size: .88rem; }
      a { color: var(--primary); }
    }
  }
}
</style>
