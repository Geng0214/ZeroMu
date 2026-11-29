import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { existsSync, readdirSync } from "@toonflow/file";
import { build, defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import components from "unplugin-vue-components/vite";
import { ElementPlusResolver } from "unplugin-vue-components/resolvers";
import { appVersion } from "../../appVersion.ts";
import postcssConfig from "../../postcss.config.ts";
import { i18nPlugin } from "@toonflow/i18n/vite";

// 后端端口与 apps/server 读同一个变量，换端口时两侧一起生效。
const apiTarget = `http://127.0.0.1:${Number(process.env.TOONFLOW_PORT) || 3000}`;

const elementPlusDirectory = dirname(createRequire(import.meta.url).resolve("element-plus/package.json"));
// Element Plus 会声明这些样式入口，但实际规则在基础、弹层和父组件样式中。
const elementPlusStyleAliases = ["config-provider", "dropdown-item", "dropdown-menu", "tab-pane", "tooltip"]
  .map(name => `el-${name}.css`)
  .filter(name => !existsSync(join(elementPlusDirectory, "theme-chalk", name)))
  .map(name => ({ find: `element-plus/theme-chalk/${name}`, replacement: join(elementPlusDirectory, "theme-chalk/base.css") }));
const elementPlusStyles = readdirSync(join(elementPlusDirectory, "es/components"))
  .filter(name => existsSync(join(elementPlusDirectory, "es/components", name, "style/css.mjs")))
  .map(name => `element-plus/es/components/${name}/style/css`);

const frameBuilds = new Map<string, Promise<{ code: string; css: string }>>();
function buildFrame(name: string) {
  let pending = frameBuilds.get(name);
  if (pending) return pending;
  pending = build({
    configFile: false,
    root: fileURLToPath(new URL(".", import.meta.url)),
    css: { postcss: postcssConfig },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      cssCodeSplit: false,
      assetsInlineLimit: Number.MAX_SAFE_INTEGER,
      lib: { entry: fileURLToPath(new URL(`./src/lib/${name}.ts`, import.meta.url)), name: name === "frameRuntime" ? "zeromuFrameRuntime" : name, formats: ["iife"] },
      rolldownOptions: name === "frameRuntime" ? undefined : {
        external: ["vue", "@vue/runtime-core", "@vue/runtime-dom", "element-plus"],
        output: { globals: { vue: "zeromuFrameRuntime.vue", "@vue/runtime-core": "zeromuFrameRuntime.vue", "@vue/runtime-dom": "zeromuFrameRuntime.vue", "element-plus": "zeromuFrameRuntime.elementPlus" } },
      },
    },
  }).then(result => {
    const output = Array.isArray(result) ? result.flatMap(item => item.output) : "output" in result ? result.output : [];
    const chunks = output.filter(item => item.type === "chunk");
    if (chunks.length !== 1 || output.some(item => item.type === "asset" && !item.fileName.endsWith(".css"))) throw new Error(`隔离运行时必须为独立单文件：${name}`);
    return { code: chunks[0]!.code, css: output.filter(item => item.type === "asset").map(item => typeof item.source === "string" ? item.source : new TextDecoder().decode(item.source)).join("\n") };
  }).catch(error => { frameBuilds.delete(name); throw error; });
  frameBuilds.set(name, pending);
  return pending;
}

export default defineConfig(({ mode }) => ({
  css: { postcss: postcssConfig },
  define: {
    "import.meta.env.appVersion": JSON.stringify(appVersion),
  },
  optimizeDeps: {
    // 自动导入的样式入口不会出现在初始扫描中；提前打包，避免切换面板时重建共享 Vue 依赖。
    include: ["vue", "element-plus/es", ...elementPlusStyles],
  },
  server: {
    proxy: {
      "/mcp": { target: apiTarget, changeOrigin: false },
      "/a2a": { target: apiTarget, changeOrigin: false },
      "/api": {
        target: apiTarget,
        changeOrigin: false,
        configure(proxy) {
          proxy.on("proxyReq", (request, incoming) => {
            request.setHeader("x-toonflow-local-client", ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(incoming.socket.remoteAddress ?? "") ? "1" : "0");
          });
        },
      },
    },
  },
  resolve: {
    dedupe: ["vue"],
    alias: [
      { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      { find: /^shiki$/, replacement: fileURLToPath(new URL("./src/lib/shiki.ts", import.meta.url)) },
      ...elementPlusStyleAliases,
    ],
  },
  build: {
    outDir: mode === "browser" ? "../../build/browser" : "../../build/web",
    emptyOutDir: true,
  },
  plugins: [
    ...(mode === "browser" ? [{
      name: "browserEntry",
      transformIndexHtml: {
        order: "pre" as const,
        handler: (html: string) => html.replace("/src/main.ts", "/src/browserMain.ts"),
      },
    }] : []),
    ...["frameRuntime", "toolFrame", "nodeFrame"].map(name => ({
      name: `isolated${name}`,
      resolveId(id: string) { if (id === `virtual:${name}`) return `\0${name}`; },
      async load(id: string) { if (id === `\0${name}`) return `export default ${JSON.stringify(await buildFrame(name))};`; },
      handleHotUpdate(context: import("vite").HmrContext) {
        const path = context.file.replaceAll("\\", "/");
        if (!/\/(?:src\/lib\/(?:nodeFrame|toolFrame|frameRuntime)[^/]*|src\/assets\/accentTheme\.scss|packages\/nodeScaffold\/)/.test(path)) return;
        frameBuilds.delete(name);
        const module = context.server.moduleGraph.getModuleById(`\0${name}`);
        if (module) return [module];
      },
    })),
    i18nPlugin(),
    vue(),
    components({
      syncMode: "overwrite",
      globsExclude: ["src/components/settings/panels/**/*Dialog.vue"],
      dts: "src/types/components.d.ts",
      resolvers: [
        ElementPlusResolver(),
        (name) => {
          if (name.startsWith("Icon")) return { name, from: "@tabler/icons-vue" };
        },
      ],
    }),
  ],
}));
