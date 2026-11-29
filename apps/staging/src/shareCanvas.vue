<template>
  <section class="shareCanvas" aria-label="只读画布">
    <h1>{{ snapshot.title }}</h1>
    <div class="shareGraph">
      <vue-flow :id="flowId" :nodes="nodes" :edges="edges" :fitViewOnInit="true"
        :minZoom="0.015" :maxZoom="4" :nodesDraggable="false" :nodesConnectable="false"
        :edgesUpdatable="false" :elementsSelectable="false" :deleteKeyCode="null">
        <template #node-shared="{ data }">
          <article class="sharedNode">
            <handle type="target" :position="Position.Left" :connectable="false" />
            <span>{{ data.kind }}</span>
            <strong>{{ data.label }}</strong>
            <p v-if="data.text">{{ data.text }}</p>
            <a v-if="data.media" :href="`#sharedMedia${data.media.id}`" class="nopan">{{ data.media.generated ? "查看 AI 生成素材" : "查看素材" }}</a>
            <handle type="source" :position="Position.Right" :connectable="false" />
          </article>
        </template>
      </vue-flow>
    </div>
    <div v-if="media.length" class="shareMedia">
      <figure v-for="item in media" :id="`sharedMedia${item.media.id}`" :key="item.media.id">
        <mediaPreview :src="assetUrl(item.media.id)" :mime="item.media.mime" :label="item.label"
          :assetId="item.media.id" :generated="item.media.generated" />
        <figcaption>{{ item.label }}</figcaption>
      </figure>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { Handle, Position, VueFlow } from "@vue-flow/core";
import mediaPreview from "./mediaPreview.vue";
import type { ShareSnapshot } from "./shareSnapshot";

const props = defineProps<{ snapshot: ShareSnapshot; shareToken?: string }>();
const flowId = props.shareToken ? "publicShare" : "sharePreview";
const nodes = computed(() => props.snapshot.nodes.map(node => ({ id: node.id, type: "shared", position: { ...node.position }, data: node })));
const edges = computed(() => props.snapshot.edges.map(edge => ({ ...edge })));
const media = computed(() => [...new Map(props.snapshot.nodes.flatMap(node => node.media
  ? [[node.media.id, { label: node.label, media: node.media }] as const] : [])).values()]);
function assetUrl(id: string) {
  return props.shareToken ? `/api/shares/${props.shareToken}/assets/${encodeURIComponent(id)}` : `/api/assets/${encodeURIComponent(id)}`;
}
</script>

<style scoped>
.shareCanvas {
  min-width: 0;
  color: #13292a;
  h1 { margin: 0 0 12px; font-size: clamp(1.3rem, 3vw, 2rem); overflow-wrap: anywhere; }
  .shareGraph {
    height: clamp(320px, 55vh, 730px);
    border: 1px solid #c9dad3;
    border-radius: 8px;
    background: radial-gradient(#a8beb4 1px, transparent 1px) 0 0 / 20px 20px #eaf0eb;
    .sharedNode {
      display: grid;
      gap: 4px;
      width: 228px;
      padding: 12px;
      border: 1px solid #65877b;
      border-radius: 8px;
      background: #fcfdf9;
      overflow-wrap: anywhere;
      span { font-size: .78rem; color: #245a52; }
      p { margin: 0; max-height: 190px; overflow: auto; white-space: pre-wrap; }
      a { color: #155a51; }
    }
  }
  .shareMedia {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(284px, 100%), 1fr));
    gap: 14px;
    margin: 16px 0;
    figure {
      margin: 0;
      padding: 10px;
      background: #fcfdf9;
      border: 1px solid #c9dad3;
      border-radius: 8px;
      figcaption { padding-top: 5px; overflow-wrap: anywhere; }
    }
  }
}
</style>
