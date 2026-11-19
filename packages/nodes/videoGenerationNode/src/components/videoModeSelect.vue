<template>
  <el-popover trigger="click" placement="top-start" width="min(232px, calc(100vw - 24px))" :disabled="disabled || !modes.length" :showArrow="false" :popperStyle="{ padding: '8px' }">
    <template #reference>
      <el-button class="modeButton" text :disabled="disabled || !modes.length" aria-label="视频生成模式">
        <component :is="iconOf(mode)" :size="16" aria-hidden="true" />
        <span class="summary">{{ labelOf(mode) }}</span>
        <icon-chevron-down :size="12" aria-hidden="true" />
      </el-button>
    </template>
    <div class="modePanel nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @dblclick.stop @keydown.stop @wheel.stop>
      <div class="sectionLabel">视频生成模式</div>
      <button
        v-for="item in modes"
        :key="item.value"
        type="button"
        class="modeItem"
        :class="{ active: mode === item.value }"
        :aria-pressed="mode === item.value"
        :disabled="disabled || item.disabled"
        :title="item.disabled ? '连接对应的参考素材后才能使用' : item.label"
        @click="mode = item.value">
        <component :is="iconOf(item.value)" :size="16" aria-hidden="true" />
        <span>{{ item.label }}</span>
      </button>
    </div>
  </el-popover>
</template>

<script setup lang="ts">
import { ElButton, ElPopover } from "element-plus";
import { IconArrowLeft, IconArrowRight, IconArrowsLeftRight, IconChevronDown, IconPhoto, IconSparkles, IconStack2, IconTypography } from "@tabler/icons-vue";

interface VideoModeOption {
  value: string;
  label: string;
  disabled?: boolean;
}

const props = defineProps<{ modes: VideoModeOption[]; disabled?: boolean }>();
const mode = defineModel<string>({ required: true });

// 模式值统一用 JSON 字符串存储（数组型模式也走同一条路径），这里解析出原始值再挑图标。
function keyOf(value: string) {
  try { return JSON.parse(value) as unknown; } catch { return value; }
}

function iconOf(value: string) {
  const key = keyOf(value);
  if (Array.isArray(key)) return IconStack2;
  if (key === "text") return IconTypography;
  if (key === "singleImage") return IconPhoto;
  if (key === "startEndRequired") return IconArrowsLeftRight;
  if (key === "endFrameOptional") return IconArrowRight;
  if (key === "startFrameOptional") return IconArrowLeft;
  return IconSparkles;
}

function labelOf(value: string) {
  return props.modes.find(item => item.value === value)?.label ?? "选择模式";
}
</script>

<style scoped lang="scss">
.modeButton {
  flex-shrink: 0;
  :deep(> span) { gap: 6px; }
}

.modePanel {
  display: grid;
  gap: 2px;
  text-align: left;

  .sectionLabel {
    margin: 2px 8px 8px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    line-height: 16px;
  }

  .modeItem {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 40px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--el-border-radius-base);
    background: transparent;
    color: var(--el-text-color-regular);
    font: inherit;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.15s, color 0.15s;

    &:hover:not(:disabled) {
      background: var(--el-fill-color-light);
      color: var(--el-text-color-primary);
    }

    &.active {
      background: var(--el-fill-color);
      color: var(--el-text-color-primary);
      font-weight: 500;
    }

    &:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    &:focus-visible {
      outline: 2px solid var(--el-color-primary);
      outline-offset: -2px;
    }
  }
}
</style>
