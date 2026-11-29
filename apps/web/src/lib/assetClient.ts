import axios from "axios";
import { shallowReactive, watch } from "vue";
import { registerApiLanguage } from "./i18n";

const assetClient = axios.create({ headers: { "x-toonflow-workspace": "1" } });
registerApiLanguage(assetClient);
export default assetClient;

export function useAssetPreviewUrls(directory: () => string, paths: () => string[]) {
  const urls = shallowReactive(new Map<string, string>());
  if (import.meta.env.MODE === "browser") watch([directory, paths], ([location, visible], _previous, onCleanup) => {
    const request = new AbortController();
    onCleanup(() => {
      request.abort();
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    });
    if (!location) return;
    for (const path of new Set(visible)) {
      void assetClient.get<Blob>("/api/assets/read", { params: { directory: location, path }, responseType: "blob", signal: request.signal })
        .then(({ data }) => { if (!request.signal.aborted) urls.set(path, URL.createObjectURL(data)); })
        .catch(() => {});
    }
  }, { immediate: true });
  return (path: string) => import.meta.env.MODE === "browser" ? urls.get(path) : "/api/assets/read?" + new URLSearchParams({ path, directory: directory() });
}
