<template>
  <teleport :to="toolbarTarget ?? 'body'" :disabled="!toolbarTarget">
  <span v-show="!!toolbarTarget" class="editingActions">
  <el-button :icon="IconBrush" text :disabled="disabled || busy || !src" @click="open('inpaint')">局部重绘</el-button>
  <el-button :icon="IconSun" text :disabled="disabled || busy || !src" @click="open('lighting')">打光</el-button>
  <el-button :icon="IconCameraRotate" text :disabled="disabled || busy || !src" @click="open('angle')">多角度</el-button>
  <el-button :icon="IconPanoramaHorizontal" text :disabled="disabled || busy || !src" @click="panorama?.open($event)">全景图</el-button>
  </span>
  </teleport>
  <el-dialog :modelValue="!!panel" :title="panel === 'inpaint' ? '局部重绘' : panel === 'lighting' ? '图片打光' : '图片多角度'" width="740px" appendToBody destroyOnClose :closeOnClickModal="false" :closeOnPressEscape="!busy" :showClose="!busy" :beforeClose="close">
    <div class="editingPanel nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @wheel.stop @keydown.stop>
      <template v-if="panel === 'inpaint'">
        <div ref="paintToolbar" />
        <imageEditor ref="editor" :src="src" alt="局部重绘原图" :toolbarTarget="paintToolbar" :disabled="disabled" @load="editor?.start('inpaint')" @error="showNodeError('图片读取失败', '无法编辑图片')" />
        <div ref="inpaintTarget" />
        <imageInpaintPrompt ref="inpaintPrompt" :target="inpaintTarget" :createDraft="createInpaint" :disabled="disabled" />
      </template>
      <div v-else ref="settingsTarget" />
    </div>
  </el-dialog>
  <imageLighting v-if="panel === 'lighting'" ref="lighting" :src="src" :source="source" :target="settingsTarget" :disabled="disabled" @close="panel = undefined" />
  <imageMultiAngle v-if="panel === 'angle'" ref="multiAngle" :src="src" :source="source" :target="settingsTarget" :disabled="disabled" @close="panel = undefined" />
  <imagePanorama ref="panorama" :src="src" :source="source" :disabled="disabled || busy" />
</template>

<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from "vue";
import { useNode } from "@vue-flow/core";
import { ElButton, ElDialog } from "element-plus";
import { IconBrush, IconSun, IconCameraRotate, IconPanoramaHorizontal } from "@tabler/icons-vue";
import { nodeTools, showNodeError, z, type NodeMediaValue } from "@toonflow/nodes-scaffold/runtime";
import imageEditor from "./components/imageEditor.vue";
import imageInpaintPrompt from "./components/imageInpaintPrompt.vue";
import imageLighting from "./components/imageLighting.vue";
import imageMultiAngle from "./components/imageMultiAngle.vue";
import imagePanorama from "./components/imagePanorama.vue";
import { buildLightingPrompt, lightingPresets, readLightingSettings } from "./imageLighting";
import { buildMultiAnglePrompt, readMultiAngleSettings } from "./imageMultiAngle";
import { buildPanoramaPrompt } from "./imagePanorama";
import { useImageVariationNode } from "./useImageVariationNode";
import type { InpaintDraftInput } from "./imageInpaint";

const props = defineProps<{ src: string; source?: NodeMediaValue; toolbarTarget?: HTMLElement; disabled?: boolean }>();
const emit = defineEmits<{ busy: [value: boolean]; editing: [value: boolean] }>();
const { node } = useNode();
const panel = ref<"inpaint" | "lighting" | "angle">();
const editor = ref<InstanceType<typeof imageEditor>>();
const inpaintPrompt = ref<InstanceType<typeof imageInpaintPrompt>>();
const lighting = ref<InstanceType<typeof imageLighting>>();
const multiAngle = ref<InstanceType<typeof imageMultiAngle>>();
const panorama = ref<InstanceType<typeof imagePanorama>>();
const paintToolbar = ref<HTMLElement>();
const inpaintTarget = ref<HTMLElement>();
const settingsTarget = ref<HTMLElement>();
const toolBusy = ref(false);
const busy = computed(() => toolBusy.value || !!editor.value?.busy || !!inpaintPrompt.value?.creating || !!lighting.value?.generating || !!multiAngle.value?.generating || !!panorama.value?.busy);
const createVariation = useImageVariationNode();
watch(busy, value => emit("busy", value), { flush: "sync" });
watch(() => !!panel.value || !!panorama.value?.visible, value => emit("editing", value), { flush: "sync" });
watch(() => props.source?.url, () => { panel.value = undefined; }, { flush: "sync" });
onScopeDispose(() => { emit("busy", false); emit("editing", false); });

function open(value: typeof panel.value) {
  if (props.disabled || busy.value || !props.src) return;
  panel.value = value;
}

function close(done: () => void) {
  if (busy.value) return;
  panel.value = undefined;
  done();
}

async function createInpaint(input: InpaintDraftInput, signal: AbortSignal) {
  if (!editor.value) throw new Error("请先打开局部重绘");
  const result = await editor.value.createInpaint(input, signal);
  panel.value = undefined;
  return result;
}

nodeTools.register({
  name: "getImageEditing",
  description: "读取此图片节点的编辑能力、打光预设和参数；编辑会创建引用原图的新节点，不覆盖原图。",
  parameters: z.strictObject({}),
  execute() { return { source: props.source, busy: busy.value, editing: panel.value, lightingPresets, lighting: readLightingSettings(node.data.lighting), multiAngle: readMultiAngleSettings(node.data.multiAngle), actions: ["inpaint", "lighting", "angle", "sphere", "cylinder"] }; },
});

nodeTools.register({
  name: "createImageEdit",
  description: "创建图片编辑草稿并连接原图，不启动模型生成。局部重绘提供归一化矩形选区（坐标0到1）与修改要求；打光、多角度和全景生成完整提示词。生成前在新节点查询模型能力并获得授权。",
  parameters: z.strictObject({
    action: z.enum(["inpaint", "lighting", "angle", "sphere", "cylinder"]),
    prompt: z.string().trim().min(1).max(10000).optional(),
    regions: z.array(z.strictObject({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), width: z.number().positive().max(1), height: z.number().positive().max(1) }).refine(region => region.x + region.width <= 1 && region.y + region.height <= 1, "选区不能超出图片")).min(1).max(100).optional(),
    lighting: z.strictObject({ preset: z.string().refine(value => lightingPresets.some(item => item.id === value)).optional(), azimuth: z.number().min(-180).max(180).optional(), elevation: z.number().min(-90).max(90).optional(), brightness: z.number().min(0).max(100).optional(), lightColor: z.string().regex(/^#[\da-f]{6}$/i).optional(), rimLight: z.boolean().optional(), rimAzimuth: z.number().min(-180).max(180).optional(), rimElevation: z.number().min(-90).max(90).optional(), rimBrightness: z.number().min(0).max(100).optional(), rimColor: z.string().regex(/^#[\da-f]{6}$/i).optional() }).optional(),
    angle: z.strictObject({ azimuth: z.number().min(-180).max(180).optional(), elevation: z.number().min(-80).max(80).optional(), distance: z.number().min(2).max(10).optional(), lens: z.enum(["standard", "wide"]).optional() }).optional(),
  }).refine(value => value.action !== "inpaint" || !!value.prompt && !!value.regions, "局部重绘需要 prompt 和 regions"),
  async execute(args, { signal }) {
    signal?.throwIfAborted();
    if (props.disabled || busy.value || panel.value || !props.source || !props.src) throw new Error("图片不可编辑，请先完成当前操作并确认原图可读取");
    if (args.action === "inpaint") {
      panel.value = "inpaint";
      await nextTick();
      if (!editor.value) { panel.value = undefined; throw new Error("重绘面板尚未就绪"); }
      try {
        await editor.value.setMask(args.regions!, signal);
        return await createInpaint({ prompt: args.prompt! }, signal ?? new AbortController().signal);
      } finally { panel.value = undefined; }
    }
    toolBusy.value = true;
    try {
      const preset = lightingPresets.find(item => item.id === args.lighting?.preset);
      const light = readLightingSettings({ ...preset?.settings, ...args.lighting, smartMode: !!args.prompt, smartDesc: args.prompt });
      const angle = readMultiAngleSettings(args.angle);
      const prompt = args.action === "lighting" ? buildLightingPrompt(light) : args.action === "angle" ? buildMultiAnglePrompt(angle) : buildPanoramaPrompt(args.action);
      const label = args.action === "lighting" ? "打光" : args.action === "angle" ? "多角度" : args.action === "sphere" ? "720°全景图" : "360°环绕图";
      return await createVariation({ label, prompt, model: typeof node.data.model === "string" ? node.data.model : "", size: typeof node.data.size === "string" ? node.data.size : "", ratio: args.action === "sphere" ? "2:1" : args.action === "cylinder" ? "4:1" : typeof node.data.ratio === "string" ? node.data.ratio : "" }, signal);
    } finally { toolBusy.value = false; }
  },
});
</script>

<style scoped lang="scss">
.editingActions { display: inline-flex; align-items: center; }
.editingPanel {
  min-width: 0;
  :deep(.imageEditor) { margin: 12px 0; img { max-height: 55vh; } }
}
</style>
