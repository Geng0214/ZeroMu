<template>
  <details class="jobReview" @toggle="onToggle">
    <summary>生成额度与账单核对</summary>
    <div class="reviewBody">
      <button type="button" :disabled="busy" @click="refresh">刷新记录</button>
      <p v-if="quota">全站本月占用 {{ quotaUsd(quota.siteUsed) }} / {{ quotaUsd(quota.siteLimit) }}</p>
      <p v-if="quota && quota.siteUsed * 5 >= quota.siteLimit * 4" class="warning" role="status">全站已使用至少 80% 的生成额度。</p>
      <div v-if="operations" class="reviewDetails">
        <p>任务处理中 {{ operations.pending }}，最久排队 {{ operations.queuedSeconds }} 秒，待核对 {{ operations.review }}，结果取回异常 {{ operations.resultRetries }}</p>
        <p>本次启动后画布保存失败 {{ operations.failedSaves }} / {{ operations.saves }}，磁盘剩余 {{ operations.diskFreePercent ?? "未知" }}{{ operations.diskFreePercent === null ? "" : "%" }}</p>
        <p>今日已核对实扣 {{ quotaUsd(operations.confirmedToday) }}，未核对预占 {{ quotaUsd(operations.estimatedToday) }}</p>
        <button :disabled="busy" type="button" @click="toggleGeneration">{{ operations.paused ? "恢复接收新生成任务" : "暂停接收新生成任务" }}</button>
      </div>
      <section v-if="operations?.pilot" class="reviewDetails">
        <h2>近七天试用指标</h2>
        <p class="metricNote">统计从 {{ new Date(operations.pilot.from).toISOString().slice(0, 16).replace("T", " ") }} UTC 开始。首次成功保存 AI 结果记为完成作品。</p>
        <dl class="pilotMetrics">
          <div>
            <dt>新用户首作完成率</dt>
            <dd>{{ formatRate(operations.pilot.registrations.firstWorks, operations.pilot.registrations.registered) }}</dd>
          </div>
          <div>
            <dt>画布保存失败率</dt>
            <dd>{{ formatRate(operations.pilot.saves.failed, operations.pilot.saves.attempts) }}</dd>
          </div>
          <div>
            <dt>生成成功率</dt>
            <dd>{{ formatRate(operations.pilot.generation.completed, operations.pilot.generation.finished) }}</dd>
          </div>
          <div>
            <dt>完成项目平均模型费</dt>
            <dd v-if="operations.pilot.costs.average !== null">{{ quotaUsd(operations.pilot.costs.average) }}（已核对 {{ operations.pilot.costs.settled }} / {{ operations.pilot.costs.completed }} 个项目）</dd>
            <dd v-else>{{ operations.pilot.costs.completed ? `${operations.pilot.costs.completed} 个完成项目待核对` : "暂无完成项目" }}</dd>
          </div>
        </dl>
      </section>
      <p v-if="notice" role="alert">{{ notice }}</p>
      <label v-if="jobs.length">
        选择任务
        <select v-model="selectedId">
          <option v-for="job in jobs" :key="job.id" :value="job.id">
            {{ job.projectName }} · {{ job.username }} · {{ generationLabels[job.state] }} · {{ job.id.slice(0, 8) }}
          </option>
        </select>
      </label>
      <p v-else-if="quota">当前没有待核对的任务。</p>
      <form v-if="selected" class="reviewDetails" @submit.prevent="submit">
        <p>任务号 {{ selected.id }}</p>
        <p v-if="selected.providerId || selected.providerRef">Agnes 记录 {{ selected.providerId || selected.providerRef }}</p>
        <p v-if="selected.message">{{ selected.message }}</p>
        <label>
          核对操作
          <select v-model="action" required>
            <option value="">选择操作</option>
            <option v-if="canRecordBill" value="recordBill">记录账单实扣</option>
            <option v-if="selected.state === 'unknown' && selected.canResume" value="retryResult">重取已记录的结果</option>
            <option v-if="selected.state === 'unknown' && selected.kind === 'video'" value="resumeVideo">查询已确认的视频任务</option>
            <option v-if="canConfirmRejected" value="confirmRejected">确认供应商未接单</option>
          </select>
        </label>
        <label v-if="action === 'recordBill'">
          实扣金额（美元）
          <input v-model="amount" required type="number" min="0" max="100" step="0.001" />
        </label>
        <label v-if="action === 'resumeVideo'">
          Agnes 视频编号
          <input v-model.trim="providerId" required maxlength="200" />
        </label>
        <label v-if="action && action !== 'retryResult'">
          核对依据
          <textarea v-model.trim="note" required minlength="3" maxlength="500" rows="2" />
        </label>
        <p v-if="action === 'confirmRejected'">请根据供应商任务记录确认未接单。零金额账单也可能对应已接单的试用任务。</p>
        <button type="submit" :disabled="busy || !action">保存核对记录</button>
      </form>
    </div>
  </details>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { generationLabels, quotaUsd } from "./pilotCanvas";
import type { GenerationQuota, JobReview } from "./pilotCanvas";
import type { OperationsSummary } from "./operations";

type ReviewList = { jobs: JobReview[]; quota: GenerationQuota };
const props = defineProps<{
  load: () => Promise<ReviewList>;
  record: (id: string, input: object) => Promise<ReviewList>;
  loadOperations: () => Promise<OperationsSummary>;
  setPaused: (paused: boolean) => Promise<OperationsSummary>;
}>();
const jobs = ref<JobReview[]>([]);
const quota = ref<GenerationQuota>();
const operations = ref<OperationsSummary>();
const selectedId = ref("");
const selected = computed(() => jobs.value.find(job => job.id === selectedId.value));
const action = ref("");
const amount = ref<number | "">("");
const providerId = ref("");
const note = ref("");
const busy = ref(false);
const notice = ref("");
const percentage = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const canRecordBill = computed(() => selected.value && !["released", "confirmed"].includes(selected.value.chargeState));
const canConfirmRejected = computed(() => selected.value?.state === "unknown" && !selected.value.providerId &&
  !selected.value.canResume && selected.value.chargeState !== "confirmed");

function formatRate(count: number, total: number) {
  return total ? `${percentage.format(count / total)}（${count} / ${total}）` : "暂无样本";
}

watch(selectedId, () => {
  action.value = "";
  amount.value = "";
  providerId.value = selected.value?.providerId ?? "";
  note.value = "";
});

async function update(load: () => Promise<ReviewList>) {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  try {
    const result = await load();
    quota.value = result.quota;
    jobs.value = result.jobs;
    if (!result.jobs.some(job => job.id === selectedId.value)) selectedId.value = result.jobs[0]?.id ?? "";
  } catch (error) {
    notice.value = error instanceof Error ? error.message : "无法加载核对记录";
  } finally { busy.value = false; }
}

function refresh() {
  return update(async () => {
    const [result, info] = await Promise.all([props.load(), props.loadOperations()]);
    operations.value = info;
    return result;
  });
}
async function toggleGeneration() {
  if (!operations.value || busy.value) return;
  busy.value = true;
  notice.value = "";
  try { operations.value = await props.setPaused(!operations.value.paused); }
  catch (error) { notice.value = error instanceof Error ? error.message : "生成开关更新失败"; }
  finally { busy.value = false; }
}
function onToggle(event: Event) {
  if ((event.target as HTMLDetailsElement).open) void refresh();
}
function submit() {
  const id = selectedId.value;
  if (!id || !action.value) return;
  const input = { action: action.value, amount: amount.value === "" ? undefined : Math.round(amount.value * 1000), providerId: providerId.value, note: note.value };
  return update(async () => {
    const result = await props.record(id, input);
    action.value = "";
    return result;
  });
}
</script>

<style scoped>
.jobReview {
  margin-top: 12px;
  width: min(100%, 620px);
  padding: 8px 12px;
  border: 1px solid var(--line);
  background: var(--paper);
  overflow-wrap: anywhere;
  summary { cursor: pointer; }
  .reviewBody, .reviewDetails, label { display: grid; gap: 7px; }
  .reviewBody { padding-top: 8px; }
  .reviewDetails { border-top: 1px solid var(--line); padding-top: 8px; }
  button { justify-self: start; }
  textarea { resize: vertical; }
  .warning { color: #663916; }
  h2 { font-size: 1rem; }
  .metricNote { font-size: .87rem; }
  .pilotMetrics {
    display: grid;
    gap: 7px 16px;
    grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
    margin: 0;

    dt { font-size: .88rem; }
    dd { margin: 0; font-weight: 600; }
  }
}
</style>
