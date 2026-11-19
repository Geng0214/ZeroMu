import { t } from "@/lib/i18n";
import { z } from "zod";
import { assertApiUrl } from "@/utils/conf/credentialSettings";
import conf from "@/utils/conf";

const modelSchema = z.object({
  id: z.string().optional(), name: z.string().optional(),
  display_name: z.string().optional(), displayName: z.string().optional(),
  inputTokenLimit: z.number().int().positive().optional(),
  outputTokenLimit: z.number().int().positive().optional(),
});

export async function fetchProviderModels({ apiUrl, protocol, apiKey }: { apiUrl: string; protocol: string; apiKey: string }, signal?: AbortSignal) {
  assertApiUrl(apiUrl);
  const url = new URL(apiUrl);
  if (url.pathname === "/") url.pathname = "/v1";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/models`;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (protocol === "anthropic-messages") {
    headers["anthropic-version"] = "2023-06-01";
    headers["x-api-key"] = apiKey;
    url.searchParams.set("limit", "1000");
  } else if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const models = new Map<string, { id: string; label: string; contextWindow?: number; maxOutputTokens?: number }>();
  const cursors = new Set<string>();
  const timeout = AbortSignal.timeout(15000);
  const requestSignal = AbortSignal.any([timeout, ...(signal ? [signal] : [])]);
  try {
    while (true) {
      const response = await fetch(url, { headers, signal: requestSignal, redirect: "error" });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(t`获取模型列表失败（HTTP ${response.status}），请检查 API 地址、协议和密钥`);
      }
      const result = z.object({
        data: z.array(modelSchema),
        has_more: z.boolean().optional(), last_id: z.string().nullable().optional(),
      }).parse(await response.json());
      const items = result.data;
      for (const item of items) {
        const id = item.id?.trim();
        if (!id) throw new Error("模型列表包含无效的模型 ID");
        models.set(id, { id, label: item.display_name || item.displayName || id, contextWindow: item.inputTokenLimit, maxOutputTokens: item.outputTokenLimit });
      }
      const cursor = protocol === "anthropic-messages" && result.has_more ? result.last_id : undefined;
      if (protocol === "anthropic-messages" && result.has_more && !cursor) throw new Error("模型列表缺少分页游标");
      if (!cursor) break;
      if (cursors.has(cursor)) throw new Error("模型列表分页游标重复");
      cursors.add(cursor);
      url.searchParams.set("after_id", cursor);
    }
  } catch (cause) {
    if (timeout.aborted && !signal?.aborted) throw Object.assign(new Error("拉取模型超时（15 秒），请检查网络后重试"), { status: 504 });
    throw cause;
  }
  return [...models.values()];
}

export function providerModelCredentials(input: { id?: string; apiUrl: string; protocol: string; apiKey?: string }) {
  assertApiUrl(input.apiUrl);
  if (input.apiKey !== undefined) return { ...input, apiKey: input.apiKey };
  const providers = conf.get("settings", {}).customProviders;
  const provider = Array.isArray(providers) ? providers.find(item => item?.id === input.id) : undefined;
  if (!provider || new URL(provider.apiUrl).href.replace(/\/+$/, "") !== new URL(input.apiUrl).href.replace(/\/+$/, "") || provider.protocol !== input.protocol) {
    throw Object.assign(new Error("API 地址或协议已改变，请重新输入密钥"), { status: 400 });
  }
  if (typeof provider.apiKey !== "string") throw Object.assign(new Error("密钥无法解密，请重新输入"), { status: 400 });
  return { ...input, apiKey: provider.apiKey };
}
