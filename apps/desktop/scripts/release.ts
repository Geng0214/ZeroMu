import { $ } from "bun";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeAtomicSync } from "@toonflow/file";
import { file } from "@toonflow/file/bun";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import desktopConfig from "../../../electrobun.config";
import { signatureSuffix, updatePublicKey } from "../src/update/updateSignature";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { initial: { type: "boolean" }, auto: { type: "boolean" } },
});
const version = positionals[0];
if (positionals.length !== 1 || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error("用法：bun run release:desktop 2.0.1 [--auto | --initial]；--auto 在更新源没有基线时自动构建首次版本。");
}
if (values.initial && values.auto) throw new Error("--initial 与 --auto 不能同时使用。");
const isMac = process.platform === "darwin";
if ((!isMac || !["x64", "arm64"].includes(process.arch)) && (process.platform !== "win32" || process.arch !== "x64")) {
  throw new Error("增量发布需在 Windows x64 或 macOS x64/arm64 本机执行。");
}

const projectDir = resolve(import.meta.dirname, "../../..");
const platform = isMac ? "macos" : "win";
const targetFolder = isMac ? process.arch === "x64" ? "macX64" : "macArm64" : "";
const releasesDir = join(projectDir, "build/desktop/releases", targetFolder);
const releaseDir = join(releasesDir, version);
const artifactDir = resolve(projectDir, desktopConfig.build.artifactFolder);
const prefix = `stable-${platform}-${process.arch}`;
const manifestName = `${prefix}-update.json`;
const manifestUrl = `${desktopConfig.release.baseUrl.replace(/\/+$/, "")}/${manifestName}`;
if (existsSync(releaseDir)) throw new Error(`版本已保留，请使用新版本号：${releaseDir}`);
// ACT: 私钥在跑昂贵的打包之前就检查到位——否则要等 `package:desktop` 全跑完才报缺钥匙，白耗六七分钟。
const signingKeyPath = process.env.ZEROMU_UPDATE_SIGN_KEY;
const signingKeyPem = process.env.ZEROMU_UPDATE_SIGN_KEY_PEM;
delete process.env.ZEROMU_UPDATE_SIGN_KEY;
delete process.env.ZEROMU_UPDATE_SIGN_KEY_PEM;
if (!signingKeyPem && !signingKeyPath) throw new Error("缺少更新签名私钥：本机通过 ZEROMU_UPDATE_SIGN_KEY 指定私钥文件，CI 通过 ZEROMU_UPDATE_SIGN_KEY_PEM 提供 PEM。");
const signingKey = createPrivateKey(signingKeyPem || readFileSync(resolve(signingKeyPath!)));
const publicKey = createPublicKey(signingKey).export({ type: "spki", format: "der" });
if (!publicKey.equals(createPublicKey(updatePublicKey).export({ type: "spki", format: "der" }))) {
  throw new Error("更新签名私钥与客户端内置公钥不匹配，已停止构建。");
}

let previousResponse: Response | undefined;
if (!values.initial) {
  console.log(`读取构建基线：${manifestUrl}`);
  try {
    previousResponse = await fetch(manifestUrl, {
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    throw new Error("无法读取上一版本，请检查更新地址与网络；为避免漏打补丁，已停止构建。", { cause: error });
  }
}
const initial = values.initial || (values.auto && previousResponse?.status === 404);
let previousHash: string | undefined;
if (!initial) {
  if (!previousResponse?.ok) {
    throw new Error(previousResponse?.status === 404
      ? "更新源尚无基线，请使用 --initial 或 --auto 构建首次版本。"
      : `读取上一版本失败（HTTP ${previousResponse?.status}），已停止构建。`);
  }
  const previous = await previousResponse.json().catch((error) => {
    throw new Error(`上一版本清单不是有效 JSON：${manifestUrl}（Content-Type: ${previousResponse.headers.get("content-type") || "未提供"}）`, { cause: error });
  });
  if (!previous || previous.platform !== platform || previous.arch !== process.arch ||
      typeof previous.hash !== "string" || !/^[a-zA-Z0-9]+$/.test(previous.hash) ||
      typeof previous.version !== "string" || !/^\d+\.\d+\.\d+$/.test(previous.version)) {
    throw new Error("更新清单的平台、架构、版本或 Hash 无效。");
  }
  // ACT: Intel 固定使用 1.18.1 旧协议；不向独立发布服务器传递桌面配置。
  const legacy = isMac && process.arch === "x64" && previous.schemaVersion === undefined;
  if (!legacy && (previous.identifier !== desktopConfig.app.identifier || previous.channel !== "stable")) {
    throw new Error("更新清单的应用标识或通道不一致。");
  }
  const archive = legacy ? `${prefix}-${desktopConfig.app.name.replace(/\s/g, "")}.app.tar.zst` : previous.artifact?.file;
  if (typeof archive !== "string" || !archive.startsWith(`${prefix}-`) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.tar\.zst$/.test(archive)) {
    throw new Error("更新清单的归档名称无效。");
  }
  previousHash = previous.hash;
  const nextParts = version.split(".").map(Number);
  const oldParts = previous.version.split(".").map(Number);
  const changedPart = nextParts.findIndex((part, index) => part !== oldParts[index]);
  if (changedPart < 0 || nextParts[changedPart]! <= oldParts[changedPart]!) {
    throw new Error(`新版本 ${version} 必须高于服务器版本 ${previous.version}。`);
  }
  console.log(`构建增量更新：${previous.version} → ${version}`);
} else {
  console.log(`构建首次完整版本：${version}，不生成增量补丁。`);
}

await $`${process.execPath} run package:desktop`
  .cwd(projectDir)
  .env({ ...process.env, appVersion: version, generateUpdatePatch: initial ? "0" : "1" });

// ACT: 本机 SDK 产物直接读取，完整清单校验仅用于远程基线。
const manifest = await file(join(artifactDir, manifestName)).json();
if (manifest.version !== version) {
  throw new Error("本次构建的更新 JSON 与请求版本不一致。");
}
const names: string[] = [isMac && process.arch === "x64"
  ? `${prefix}-${desktopConfig.app.name.replace(/\s/g, "")}.app.tar.zst`
  : manifest.artifact.file];
if (isMac) {
  const installers = readdirSync(artifactDir).filter((name) => name.endsWith(".dmg"));
  if (installers.length !== 1) throw new Error("Mac 发布必须包含且仅包含一个 DMG 安装包。");
  names.push(installers[0]!);
} else names.push(`zeromu-${version}-Setup.exe`);
if (previousHash) names.push(`${prefix}-${previousHash}.patch`);
for (const name of names) {
  if (!existsSync(join(artifactDir, name))) throw new Error(`构建产物缺失，未创建发布快照：${name}`);
}
mkdirSync(releasesDir, { recursive: true });
mkdirSync(releaseDir);
// ACT: 签名在这一步一次做完，GitHub Releases 与独立更新服务器两条下游都直接带 .sig 走；
// 签的是文件本身的字节，与 apps/desktop/src/update/updateSignature.ts 的校验一一对应，私钥已在开头校验过。
try {
  for (const name of [...names, manifestName]) {
    const source = join(artifactDir, name);
    copyFileSync(source, join(releaseDir, name));
    writeAtomicSync(join(releaseDir, `${name}${signatureSuffix}`), sign(null, readFileSync(source), signingKey).toString("base64"), { exclusive: true });
  }
} catch (error) {
  if (dirname(realpathSync(releaseDir)) !== realpathSync(releasesDir)) throw new Error("拒绝清理发布目录以外的路径。", { cause: error });
  rmSync(releaseDir, { recursive: true });
  throw error;
}
console.log(`版本快照：${releaseDir}`);
console.log(`将此目录交给独立更新服务器发布：bun run publish:update ${releaseDir}`);
console.log("上传到 GitHub Release 时，构建产物与更新清单需连同各自的 .sig 一起上传。");
