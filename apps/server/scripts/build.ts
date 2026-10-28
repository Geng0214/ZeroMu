import { $ } from "bun";
import { cp, mkdir, rm } from "@toonflow/file";
import { resolve } from "node:path";
import copyImageRuntime from "./copyImageRuntime";
import buildToolRuntime from "./buildToolRuntime";

const projectDir = resolve(import.meta.dirname, "../../..");
// 路由表由文件树生成；构建前先跑一次，避免新增接口忘记手动 `bun run routes` 后永久 404。
await $`${process.execPath} run routes`.cwd(resolve(projectDir, "apps/server"));
// ACT: 团队暂不打包，恢复时取消注释。
// await $`${process.execPath} run build:teams`.cwd(projectDir);
await $`${process.execPath} run build`.cwd(resolve(projectDir, "packages/mcp"));
// bun build 的 --outdir 不会自行创建缺失的嵌套目录，干净仓库首次构建会直接 ENOENT 失败。
const serverOutput = resolve(projectDir, "build/server");
await mkdir(serverOutput, { recursive: true });
await $`${process.execPath} build src/index.ts --target=bun --minify --outdir ../../build/server`.cwd(resolve(projectDir, "apps/server"));
await buildToolRuntime();
const skillsOutput = resolve(projectDir, "build/skills");
await rm(skillsOutput, { recursive: true, force: true });
await cp(resolve(projectDir, "packages/skills"), skillsOutput, { recursive: true });
const providersOutput = resolve(projectDir, "build/providers");
await rm(providersOutput, { recursive: true, force: true });
await cp(resolve(projectDir, "packages/providers/src"), providersOutput, { recursive: true });
await copyImageRuntime(resolve(projectDir, "build/server"));
