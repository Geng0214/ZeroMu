<template>
  <details class="sharePanel" @toggle="onToggle">
    <summary>只读分享</summary>
    <div class="shareForm">
      <p v-if="notice" role="status">{{ notice }}</p>
      <p v-if="blocked" role="status">此画布的公开分享已下架，请联系站主复核。</p>
      <div v-if="published" class="shareLink">
        <label>
          已发布链接
          <input :value="url" readonly @focus="selectLink" />
        </label>
        <a :href="url" target="_blank" rel="noopener noreferrer">打开分享</a>
        <button type="button" :disabled="busy" @click="revoke">撤回分享</button>
      </div>
      <label>
        公开标题
        <input v-model.trim="title" maxlength="120" />
      </label>
      <div v-if="choices.length" class="nodeChoices">
        <div v-for="node in choices" :key="node.id" class="nodeChoice">
          <label><input v-model="node.selected" type="checkbox" />{{ node.label }}</label>
          <label v-if="node.text" class="extra"><input v-model="node.showText" type="checkbox" :disabled="!node.selected" />公开正文</label>
          <label v-if="node.media" class="extra"><input v-model="node.showMedia" type="checkbox" :disabled="!node.selected" />公开素材</label>
        </div>
      </div>
      <p v-else>先在画布上添加节点。</p>
      <p v-if="hasDraft">等画布保存后再预览和发布。</p>
      <div class="shareActions">
        <button :disabled="busy || hasDraft || !selection.nodes.length || !title" type="button" @click="preview">预览访客视图</button>
        <button v-if="currentPreview" :disabled="busy || hasDraft || blocked" type="button" @click="publish">{{ published ? "更新已发布版本" : "发布分享" }}</button>
      </div>
      <shareCanvas v-if="currentPreview" :key="previewVersion" :snapshot="currentPreview.snapshot" />
    </div>
  </details>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import shareCanvas from "./shareCanvas.vue";
import { canvasAsset, canvasText, coreNodes, coreType, normalNodeData } from "./pilotCanvas";
import type { ProjectView } from "./pilotCanvas";
import { projectShareSnapshot } from "./shareSnapshot";
import type { ShareSelection, ShareSnapshot, ShareView } from "./shareSnapshot";

type ShareResult = { share: ShareView | null; blocked?: boolean };
type Choice = { id: string; label: string; text: boolean; media: boolean; selected: boolean; showText: boolean; showMedia: boolean };
const props = defineProps<{
  project: ProjectView;
  hasDraft: boolean;
  load: (id: string) => Promise<ShareResult>;
  publish: (id: string, selection: ShareSelection) => Promise<ShareResult>;
  revoke: (id: string) => Promise<ShareResult>;
}>();
const title = ref(props.project.name);
const choices = ref<Choice[]>([]);
const published = shallowRef<ShareView | null>(null);
const blocked = ref(false);
const busy = ref(false);
const notice = ref("");
const previewVersion = ref(0);
const inspected = shallowRef<{ selection: ShareSelection; snapshot: ShareSnapshot }>();
const url = computed(() => published.value ? new URL(`/share/${published.value.token}`, location.origin).href : "");
const selection = computed<ShareSelection>(() => ({
  title: title.value,
  revision: props.project.revision,
  nodes: choices.value.filter(node => node.selected).map(node => ({ id: node.id, text: node.showText, media: node.showMedia })),
}));
const currentPreview = computed(() => inspected.value && JSON.stringify(inspected.value.selection) === JSON.stringify(selection.value) ? inspected.value : undefined);

function refreshChoices(snapshot?: ShareSnapshot) {
  const prior = new Map(choices.value.map(node => [node.id, node]));
  const active = new Map((snapshot?.nodes ?? []).map(node => [node.id, node]));
  choices.value = props.project.canvas.nodes.map(node => {
    const previous = prior.get(node.id);
    const publicNode = active.get(node.id);
    const type = coreType(node.type);
    const data = normalNodeData(node.data);
    const text = node.type === "remote-textNode" && !!canvasText(node).trim();
    const media = !!canvasAsset(node, props.project.assets);
    return {
      id: node.id, label: typeof data.label === "string" && data.label.trim() ? data.label : type ? coreNodes[type] : "只读节点",
      text, media, selected: snapshot ? !!publicNode : previous?.selected ?? false,
      showText: text && (snapshot ? publicNode?.text !== undefined : previous?.showText ?? false),
      showMedia: media && (snapshot ? !!publicNode?.media : previous?.showMedia ?? false),
    };
  });
}
watch(() => props.project.revision, () => refreshChoices(), { immediate: true });

async function run(action: () => Promise<ShareResult>) {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  try {
    const result = await action();
    published.value = result.share;
    if (result.blocked !== undefined) blocked.value = result.blocked;
  }
  catch (error) { notice.value = error instanceof Error ? error.message : "分享操作未完成"; }
  finally { busy.value = false; }
}

function selectLink(event: FocusEvent) { (event.target as HTMLInputElement).select(); }
async function onToggle(event: Event) {
  if (!(event.target as HTMLDetailsElement).open) return;
  await run(() => props.load(props.project.id));
  if (published.value && !inspected.value) {
    title.value = published.value.snapshot.title;
    refreshChoices(published.value.snapshot);
  }
}
function preview() {
  inspected.value = { selection: selection.value, snapshot: projectShareSnapshot(props.project, selection.value) };
  previewVersion.value++;
}
function publish() {
  const current = currentPreview.value;
  if (!current || props.hasDraft) return;
  return run(async () => {
    const result = await props.publish(props.project.id, current.selection);
    notice.value = "访客可通过链接查看已发布版本。";
    return result;
  });
}
function revoke() {
  if (!window.confirm("撤回后，访客将无法再通过原链接访问。继续吗？")) return;
  return run(async () => {
    const result = await props.revoke(props.project.id);
    notice.value = "分享已撤回。";
    return result;
  });
}
</script>

<style scoped>
.sharePanel {
  margin-top: 12px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  background: var(--paper);
  summary { cursor: pointer; }
  .shareForm { display: grid; gap: 10px; padding-top: 10px; }
  .shareLink, .shareActions { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px; }
  .shareLink {
    label { flex: 1 1 260px; }
    a { align-self: center; color: var(--primary); }
  }
  label { display: grid; gap: 5px; min-width: 0; }
  .nodeChoices {
    display: grid;
    gap: 5px;
    max-height: 225px;
    overflow: auto;
    .nodeChoice {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px 15px;
      label { display: flex; align-items: center; gap: 6px; overflow-wrap: anywhere; }
      .extra { color: #345d54; font-size: .86rem; }
    }
  }
  .shareCanvas { margin-top: 8px; }
}
</style>
