<template>
  <div v-click-outside:[clickOutsideExclude]="closeMenu" class="skillMenu" @keydown.capture="handleKeydown">
    <el-button class="skillButton" text circle :disabled="disabled" :aria-expanded="visible" :aria-controls="listId" aria-label="选择技能" title="选择技能（/）" @mousedown.prevent @click="toggleMenu"><icon-book :size="15" /></el-button>
    <teleport to="body">
      <div v-if="visible" ref="popupElement" class="skillMenu skillOverlay" :style="popupStyle" @keydown.capture="handleKeydown">
        <el-card class="skillPopup" shadow="always" :bodyStyle="{ padding: '6px' }" :style="{ maxHeight: `${popupHeight}px` }">
          <el-input ref="searchInput" v-model="search" clearable placeholder="搜索技能" aria-label="搜索技能" containerRole="combobox" aria-expanded="true" aria-autocomplete="list" :aria-controls="listId" :aria-activedescendant="activeId" />
          <el-scrollbar :maxHeight="`${Math.max(70, popupHeight - 52)}px`">
            <div :id="listId" role="listbox" aria-label="技能指令" :aria-busy="loading">
              <div v-if="loading || loadError || !filteredSkills.length" class="skillStatus" :role="loadError ? 'alert' : 'status'">{{ loading ? '正在加载技能…' : loadError || (skills.length ? '没有匹配的技能' : '暂无已安装的技能') }}</div>
              <button v-for="(skill, index) in filteredSkills" v-else :id="`${listId}-${index}`" :key="skill.name" class="skillItem" :class="{ active: index === activeIndex }" type="button" role="option" :aria-selected="index === activeIndex" @mouseenter="activeIndex = index" @mousedown.prevent @click="selectSkill(skill.name)">
                <span class="skillName">{{ skill.displayName || skill.name }}</span>
                <span class="skillCommand">/skill:{{ skill.name }}</span>
                <span class="skillDescription">{{ skill.description }}</span>
              </button>
            </div>
          </el-scrollbar>
        </el-card>
      </div>
    </teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, useId, watch, type CSSProperties } from "vue";
import axios from "axios";
import { IconBook } from "@tabler/icons-vue";
import { ClickOutside as vClickOutside, type InputInstance } from "element-plus";

const props = defineProps<{ directory?: string; active: boolean; disabled: boolean; query?: string; editor?: HTMLElement }>();
const emit = defineEmits<{ select: [name: string]; dismiss: []; open: [] }>();
const listId = useId();
const buttonVisible = ref(false);
const visible = computed(() => props.active && !props.disabled && (buttonVisible.value || props.query !== undefined));
const skills = ref<{ name: string; displayName?: string; description: string }[]>([]);
const search = ref("");
const searchInput = ref<InputInstance>();
const loading = ref(false);
const loadError = ref("");
const activeIndex = ref(0);
const popupElement = ref<HTMLElement>();
const popupStyle = ref<CSSProperties>({});
const popupHeight = ref(320);
const clickOutsideExclude = computed(() => [props.editor, popupElement.value]);
const filteredSkills = computed(() => {
  const keyword = search.value.trim().replace(/^\//, "").toLocaleLowerCase();
  return skills.value.filter(skill => `skill:${skill.name} ${skill.displayName ?? ""} ${skill.description}`.toLocaleLowerCase().includes(keyword));
});
const activeId = computed(() => !loading.value && !loadError.value && filteredSkills.value[activeIndex.value] ? `${listId}-${activeIndex.value}` : undefined);
let previousFocus: HTMLElement | undefined;

async function toggleMenu() {
  if (visible.value) {
    closeMenu();
    return;
  }
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  buttonVisible.value = true;
  await nextTick();
  searchInput.value?.focus();
}

function closeMenu() {
  buttonVisible.value = false;
  previousFocus = undefined;
  emit("dismiss");
}

function selectSkill(name: string) {
  emit("select", name);
  closeMenu();
}

function handleKeydown(event: KeyboardEvent) {
  if (!visible.value || event.isComposing || event.keyCode === 229) return false;
  if (event.key === "Tab" && (event.shiftKey || loading.value || loadError.value || !filteredSkills.value.length)) { closeMenu(); return false; }
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"].includes(event.key)) return false;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === "Escape") {
    const target = previousFocus;
    closeMenu();
    target?.focus();
  }
  else if (!loading.value && !loadError.value && filteredSkills.value.length) {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") activeIndex.value = (activeIndex.value + (event.key === "ArrowDown" ? 1 : -1) + filteredSkills.value.length) % filteredSkills.value.length;
    else selectSkill(filteredSkills.value[activeIndex.value]!.name);
  }
  return true;
}

watch(() => props.query, query => { search.value = query ?? ""; });
watch(filteredSkills, () => { activeIndex.value = 0; });
watch(visible, open => {
  if (open) { search.value = props.query ?? ""; emit("open"); }
  else { buttonVisible.value = false; previousFocus = undefined; }
});
watch([visible, activeId, filteredSkills], async () => {
  await nextTick();
  const editor = props.editor?.querySelector('[role="textbox"]');
  if (visible.value) {
    editor?.setAttribute("aria-haspopup", "listbox");
    editor?.setAttribute("aria-expanded", "true");
    editor?.setAttribute("aria-controls", listId);
    if (activeId.value) {
      editor?.setAttribute("aria-activedescendant", activeId.value);
      document.getElementById(activeId.value)?.scrollIntoView({ block: "nearest" });
    } else editor?.removeAttribute("aria-activedescendant");
  } else if (editor?.getAttribute("aria-controls") === listId) {
    editor.setAttribute("aria-expanded", "false");
    editor.removeAttribute("aria-activedescendant");
  }
});
watch([visible, () => props.directory], async ([open], _previous, onCleanup) => {
  if (!open) return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  loading.value = true;
  loadError.value = "";
  try {
    const { data } = await axios.get("/api/agent/skills", { params: { directory: props.directory }, signal: controller.signal, headers: { "x-toonflow-workspace": "1" } });
    if (controller.signal.aborted) return;
    if (data.code !== 200 || !Array.isArray(data.data) || !data.data.every((item: { name?: unknown; displayName?: unknown; description?: unknown }) => item && typeof item.name === "string" && (item.displayName === undefined || typeof item.displayName === "string") && typeof item.description === "string")) throw new Error(data.message || "技能列表格式错误");
    skills.value = data.data;
  } catch (error) {
    if (!controller.signal.aborted) loadError.value = axios.isAxiosError(error) ? error.response?.data?.message || "加载技能失败，请重新打开重试" : error instanceof Error ? error.message : "加载技能失败，请重新打开重试";
  } finally { if (!controller.signal.aborted) loading.value = false; }
});
watch([visible, () => props.editor], ([open, editor], _previous, onCleanup) => {
  if (!open || !editor) return;
  const input = editor.closest(".messageInput") ?? editor;
  function updatePosition() {
    const bounds = input.getBoundingClientRect();
    const above = Math.max(0, bounds.top - 16);
    const below = Math.max(0, window.innerHeight - bounds.bottom - 16);
    const openBelow = above < 180 && below > above;
    const width = Math.min(bounds.width, Math.max(0, window.innerWidth - 16));
    popupHeight.value = Math.min(320, openBelow ? below : above);
    popupStyle.value = { width: `${width}px`, left: `${Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8))}px`, top: openBelow ? `${bounds.bottom + 8}px` : "auto", bottom: openBelow ? "auto" : `${window.innerHeight - bounds.top + 8}px` };
  }
  const observer = new ResizeObserver(updatePosition);
  for (const element of [input, editor.closest(".agentConversation"), editor.closest(".floatingAgent")]) if (element) observer.observe(element);
  window.addEventListener("resize", updatePosition);
  window.addEventListener("scroll", updatePosition, true);
  updatePosition();
  onCleanup(() => {
    observer.disconnect();
    window.removeEventListener("resize", updatePosition);
    window.removeEventListener("scroll", updatePosition, true);
  });
}, { flush: "post" });

defineExpose({ handleKeydown, closeMenu });
</script>

<style scoped lang="scss">
.skillMenu {
  flex-shrink: 0;
  &.skillOverlay { position: fixed; z-index: 3001; font-size: 13px; }
  .skillButton { width: 24px; height: 24px; padding: 0; }
  .skillPopup {
    box-sizing: border-box;
    overflow-y: auto;
    overscroll-behavior: contain;
    .skillStatus { padding: 12px; color: var(--el-text-color-secondary); }
    .skillItem {
      display: flex;
      flex-direction: column;
      gap: 4px;
      width: 100%;
      padding: 8px;
      border: none;
      border-radius: var(--el-border-radius-base);
      background: transparent;
      color: var(--el-text-color-primary);
      font: inherit;
      text-align: left;
      overflow-wrap: anywhere;
      cursor: pointer;
      &.active, &:focus-visible { background: var(--el-fill-color-light); }
      .skillName { font-weight: 600; }
      .skillCommand, .skillDescription { color: var(--el-text-color-secondary); font-size: 12px; }
    }
  }
}
</style>
