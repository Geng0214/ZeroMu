<template>
  <el-popover
    trigger="click"
    placement="top-start"
    :width="PANEL_WIDTH"
    :disabled="disabled"
    :show-arrow="false"
    :popper-style="popperStyle">
    <template #reference>
      <el-button class="settingsButton" text :disabled="disabled" aria-label="图片生成设置">
        <span v-if="ratio" class="ratioShape" :style="ratioStyle(ratio)" aria-hidden="true" />
        <span class="summary">{{ summary }}</span>
        <icon-chevron-down :size="12" aria-hidden="true" />
      </el-button>
    </template>
    <div class="optionPanel nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @dblclick.stop @keydown.stop @wheel.stop>
      <section v-if="ratios.length" class="optionSection">
        <div class="optionLabel">比例</div>
        <div class="ratioGrid">
          <button
            v-for="item in ratios"
            :key="item"
            type="button"
            class="ratioButton"
            :class="{ isActive: ratio === item }"
            :aria-pressed="ratio === item"
            :aria-label="`比例 ${item}`"
            :disabled="disabled"
            :title="ratio === item ? '再次点击恢复渠道默认' : `比例 ${item}`"
            @click="ratio = ratio === item ? '' : item">
            <span class="ratioShape" :style="ratioStyle(item)" aria-hidden="true" />
            <span>{{ item }}</span>
          </button>
        </div>
      </section>

      <section v-if="sizes.length || model?.imageSizeRange" class="optionSection">
        <div class="optionLabel">清晰度</div>
        <div v-if="sizes.length" class="optionGrid" :style="gridStyle(sizes.length)">
          <button
            v-for="item in sizes"
            :key="item"
            type="button"
            class="optionButton"
            :class="{ isActive: size === item }"
            :aria-pressed="size === item"
            :disabled="disabled"
            :title="size === item ? '再次点击恢复渠道默认' : item"
            @click="size = size === item ? '' : item">{{ item }}</button>
        </div>
        <label v-if="model?.imageSizeRange" class="customSize">
          <span>自定义尺寸</span>
          <el-input v-model="size" :disabled="disabled" placeholder="宽x高" aria-label="自定义图片尺寸" />
          <small>{{ model.imageSizeRange.min }}–{{ model.imageSizeRange.max }} 像素，且为 {{ model.imageSizeRange.step }} 的倍数；也可使用已声明档位。</small>
        </label>
      </section>

      <section v-if="qualityOptions.length" class="optionSection">
        <div class="optionLabel">画质</div>
        <div class="optionGrid" :style="gridStyle(qualityOptions.length)">
          <button
            v-for="item in qualityOptions"
            :key="item.value"
            type="button"
            class="optionButton"
            :class="{ isActive: quality === item.value }"
            :aria-pressed="quality === item.value"
            :disabled="disabled"
            :title="quality === item.value ? '再次点击恢复渠道默认' : item.label"
            @click="quality = quality === item.value ? '' : item.value">{{ item.label }}</button>
        </div>
      </section>

      <section v-if="countOptions.length > 1" class="optionSection">
        <div class="optionLabel">生成数量</div>
        <div class="optionGrid" :style="gridStyle(countOptions.length)">
          <button
            v-for="item in countOptions"
            :key="item"
            type="button"
            class="optionButton"
            :class="{ isActive: count === item }"
            :aria-pressed="count === item"
            :disabled="disabled"
            @click="count = item">{{ item }}张</button>
        </div>
      </section>
    </div>
  </el-popover>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { ElButton, ElPopover, ElInput } from "element-plus";
import type { NodeMediaModel } from "@toonflow/nodes-scaffold/runtime";
import { IconChevronDown } from "@tabler/icons-vue";

const props = defineProps<{ sizes: string[]; ratios: string[]; model?: NodeMediaModel; disabled?: boolean }>();
const size = defineModel<string>("size", { required: true });
const ratio = defineModel<string>("ratio", { required: true });
const count = defineModel<number>("count", { required: true });
const quality = defineModel<string>("quality", { default: "" });

const PANEL_WIDTH = "min(380px, calc(100vw - 24px))";
const popperStyle = { padding: "16px", borderRadius: "12px", boxShadow: "0 16px 40px rgba(0, 0, 0, 0.45)" };
const qualityLabels: Record<string, string> = { high: "高画质", medium: "标准画质", low: "低画质" };

const qualityOptions = computed(() => (props.model?.imageQualities ?? []).map(value => ({ value, label: qualityLabels[value] ?? value })));
const countOptions = computed(() => Array.from({ length: Math.max(1, Math.min(props.model?.maxImageCount ?? 1, 8)) }, (_item, index) => index + 1));
// 摘要只列已设置的项；一项都没设置时用「默认」占位，避免出现「默认 · 2K」这种自相矛盾的组合。
const details = computed(() => [ratio.value, size.value, quality.value ? qualityLabels[quality.value] ?? quality.value : ""].filter(Boolean));
const summary = computed(() => [...(details.value.length ? details.value : ["默认"]), `${count.value}张`].join(" · "));

// 分段按钮最多三列，选项不足三列时按实际数量均分，和参考图里两三项撑满一行的效果一致。
function gridStyle(length: number) {
  return { gridTemplateColumns: `repeat(${Math.min(Math.max(length, 1), 3)}, minmax(0, 1fr))` };
}

function ratioStyle(value: string) {
  const [width = 1, height = 1] = value.split(":").map(Number);
  return { width: `${20 * Math.min(width / height, 1)}px`, height: `${20 * Math.min(height / width, 1)}px` };
}
</script>

<style scoped lang="scss">
.ratioShape {
  display: inline-block;
  flex: none;
  border: 1px solid currentColor;
  border-radius: 2px;
  box-sizing: border-box;
}

.settingsButton {
  flex-shrink: 0;
  :deep(> span) { gap: 6px; }
  .summary { font-variant-numeric: tabular-nums; }
}

.optionPanel {
  display: flex;
  flex-direction: column;
  text-align: left;

  .optionSection + .optionSection { margin-top: 14px; }

  .optionLabel {
    margin-bottom: 8px;
    color: var(--el-text-color-secondary);
    font-size: 13px;
    line-height: 18px;
  }

  .optionGrid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }

  button {
    min-width: 0;
    border: 1px solid var(--el-border-color-light);
    border-radius: 8px;
    background: transparent;
    color: var(--el-text-color-regular);
    font: inherit;
    cursor: pointer;
    transition: border-color 0.15s, background-color 0.15s, color 0.15s;

    &:hover:not(:disabled) {
      border-color: var(--el-border-color-darker);
      color: var(--el-text-color-primary);
    }

    &.isActive {
      border-color: var(--el-text-color-regular);
      background: var(--el-fill-color-light);
      color: var(--el-text-color-primary);
    }

    &:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    &:focus-visible {
      outline: 2px solid var(--el-color-primary);
      outline-offset: 1px;
    }
  }

  .optionButton {
    height: 40px;
    padding: 0 10px;
    overflow: hidden;
    font-size: 14px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ratioGrid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 8px;
  }

  .ratioButton {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    height: 58px;
    padding: 0 4px;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }

  .customSize {
    display: grid;
    gap: 6px;
    margin-top: 8px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    small { line-height: 1.6; }
  }
}
</style>
