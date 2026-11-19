import { $ } from "bun";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "@toonflow/file";
import { file, write } from "@toonflow/file/bun";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import desktopConfig from "../../../electrobun.config";

if (process.platform !== "win32" || process.arch !== "x64") {
  throw new Error("NSIS 打包需要 Windows x64 环境。");
}

const { values } = parseArgs({ options: { outputDirectory: { type: "string" } } });
if (values.outputDirectory !== undefined && !isAbsolute(values.outputDirectory)) {
  throw new Error("--outputDirectory 必须是绝对路径。");
}

const projectDir = realpathSync(resolve(import.meta.dirname, "../../.."));
process.chdir(projectDir);
const nsisDir = resolve("build/desktop/nsis");
const artifactDir = resolve(desktopConfig.build.artifactFolder);
const outputDir = values.outputDirectory === undefined ? artifactDir : resolve(values.outputDirectory);
const setupName = `zeromu-${desktopConfig.app.version}-Setup.exe`;
const installerDir = resolve("apps/desktop/installer");
const appIcon = resolve("packages/assets/logo.ico");
const makensis = process.env.NSIS_PATH ?? "C:/Program Files (x86)/NSIS/makensis.exe";
const windowsRoot = process.env.SystemRoot ?? process.env.windir ?? process.env.WINDIR;
if (!windowsRoot) throw new Error("无法定位 Windows 系统目录，请检查 SystemRoot 环境变量。");
const csc = join(windowsRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
if (!existsSync(makensis)) throw new Error("未找到 NSIS。请安装 NSIS 3，或通过 NSIS_PATH 指定 makensis.exe 的完整路径。");
if (!existsSync(csc)) throw new Error("未找到 .NET Framework 4.x 编译器，无法构建 Windows 安装检查程序。");
const webViewDir = join(nsisDir, "webview2");
const bootstrapper = join(webViewDir, "MicrosoftEdgeWebview2Setup.exe");
const loader = join(webViewDir, "WebView2Loader.dll");
const runningChecker = join(nsisDir, "checkRunning.exe");
const initializeInstallScript = join(nsisDir, "initializeInstall.js");

mkdirSync(webViewDir, { recursive: true });
// ACT: 安装脚本在临时目录执行，先打包文件层依赖，避免依赖开发目录的 node_modules。
const initializeInstallBuild = await Bun.build({
  entrypoints: [join(installerDir, "initializeInstall.ts")],
  outdir: nsisDir,
  target: "bun",
  minify: true,
});
if (!initializeInstallBuild.success) throw new AggregateError(initializeInstallBuild.logs, "安装初始化脚本构建失败。");

const dependencies = await file(".hutch/dependencies.lock").json();
const electrobun = dependencies.objects.find(
  (item: { type: string; platform: string }) => item.type === "electrobun" && item.platform === "windows-x64"
);
const hutchHome = process.env.HUTCH_HOME ?? join(homedir(), ".hutch");
if (!electrobun?.relativeRoot) throw new Error("缺少 Windows Electrobun 运行时，请先执行 bun run prepare:desktop 并重新构建。");
copyFileSync(join(hutchHome, electrobun.relativeRoot, "WebView2Loader.dll"), loader);

await $`${csc} /nologo /target:exe /platform:x64 /optimize+ /out:${join(webViewDir, "checkWebView2.exe")} ${join(installerDir, "checkWebView2.cs")}`;
await $`${csc} /nologo /target:exe /platform:x64 /optimize+ /out:${runningChecker} ${join(installerDir, "checkRunning.cs")}`;
const quotePowerShell = (value: string) => `'${value.replaceAll("'", "''")}'`;
const temporary = existsSync(bootstrapper) ? null : `${bootstrapper}.tmp.exe`;
try {
  if (temporary) {
    await $`curl.exe --fail --location --max-time 120 --output ${temporary} https://go.microsoft.com/fwlink/p/?LinkId=2124703`;
  }
  await $`powershell.exe -NoProfile -NonInteractive -Command ${`
$ErrorActionPreference = 'Stop'
Import-Module "$PSHOME/Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1"
foreach ($file in @(${quotePowerShell(loader)}, ${quotePowerShell(temporary ?? bootstrapper)})) {
  $signature = Get-AuthenticodeSignature -LiteralPath $file
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') {
    throw "Microsoft signature verification failed: $file"
  }
}`}`;
  if (temporary) renameSync(temporary, bootstrapper);
} finally {
  if (temporary) rmSync(temporary, { force: true });
}

const stagingRoot = values.outputDirectory === undefined ? nsisDir : outputDir;
mkdirSync(stagingRoot, { recursive: true });
const stagingDir = mkdtempSync(join(realpathSync(stagingRoot), "payload"));
const tarFile = join(stagingDir, "app.tar");
const setupFile = join(stagingDir, setupName);
try {
  const manifest = await file(join(artifactDir, "stable-win-x64-update.json")).json();
  // ACT: 平台、通道和 Hash 由本机 SDK 生成，只检查独立打包时容易遗留的旧版本。
  if (manifest.version !== desktopConfig.app.version) throw new Error("构建产物版本不一致，请重新构建。");
  // ACT: NSIS 仅打包原始 tar，安装时释放应用并保留它作为增量更新基线。
  const archive = await file(join(artifactDir, manifest.artifact.file)).arrayBuffer();
  await write(tarFile, Bun.zstdDecompressSync(archive));
  await $`${makensis} /INPUTCHARSET UTF8 /DwebView2Dir=${webViewDir} /DrunningChecker=${runningChecker} /DappIcon=${appIcon} /DappVersion=${
    desktopConfig.app.version
  } /DappIdentifier=${desktopConfig.app.identifier} /DappTar=${tarFile} /DappHash=${manifest.hash} /DoutputFile=${setupFile} /DinitializeInstallScript=${initializeInstallScript} ${join(installerDir, "installer.nsi")}`;
  const outputFile = join(outputDir, setupName);
  renameSync(setupFile, outputFile);
  console.log(`NSIS 安装包：${outputFile}`);
} finally {
  if (dirname(realpathSync(stagingDir)) !== realpathSync(stagingRoot)) throw new Error("拒绝清理暂存目录以外的路径。");
  rmSync(stagingDir, { recursive: true });
}
