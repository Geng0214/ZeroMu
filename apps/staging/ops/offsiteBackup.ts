import { appendFile, createReadStream, createWriteStream, link, lstat, mkdir, mkdtemp, open, readdir, rm, stat, unlink, writeFile } from "@toonflow/file";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const magic = Buffer.from("ZEROMU01");
const nonceLength = 12;
const tagLength = 16;
const headerLength = magic.length + 2 + nonceLength;
const retention = 30 * 24 * 60 * 60_000;
const archiveName = /^stage-\d{8}T\d{6}Z-[a-f0-9]{8}\.zmb$/;
const windows = process.env.LOCALAPPDATA;
if (process.platform !== "win32" || !windows) throw new Error("此站外备份入口需要 Windows 当前用户的 DPAPI");
const store = resolve(windows, "ZeroMuStaging", "offsite");

const aclScript = [
  "$ErrorActionPreference = 'Stop'",
  "$folder = [Console]::ReadLine()",
  "$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
  "$acl = [System.IO.Directory]::GetAccessControl($folder)",
  "$acl.SetAccessRuleProtection($true, $false)",
  "foreach ($entry in @($acl.Access)) { $acl.RemoveAccessRuleAll($entry) }",
  "$rule = [System.Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')",
  "$acl.SetAccessRule($rule)",
  "[System.IO.Directory]::SetAccessControl($folder, $acl)",
].join("\n");

async function powerShell(command: string, input: string) {
  const child = Bun.spawn(["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], {
    stdin: new Blob([input]), stdout: "pipe", stderr: "inherit",
  });
  const result = await new Response(child.stdout).text();
  if (await child.exited !== 0) throw new Error("Windows 私有备份操作失败");
  return result.trim();
}

async function dpapi(method: "Protect" | "Unprotect", data: Buffer) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "[void] [Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')",
    "$bytes = [Convert]::FromBase64String([Console]::ReadLine())",
    "$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser",
    "$result = [System.Security.Cryptography.ProtectedData]::METHOD($bytes, $null, $scope)",
    "[Console]::WriteLine([Convert]::ToBase64String($result))",
  ].join("\n").replace("METHOD", method);
  return Buffer.from(await powerShell(script, data.toString("base64") + "\n"), "base64");
}

async function privateStore() {
  await mkdir(store, { recursive: true });
  if (!(await lstat(store)).isDirectory()) throw new Error("备份目录必须是实际目录");
  await powerShell(aclScript, store + "\n");
}

const remoteScript = [
  "set -eu",
  "cd /",
  "sudo -n systemctl start zeromu-staging-backup.service",
  "dir=/var/lib/zeromu-staging/backups",
  "name=$(sudo -n -u zeromu find \"$dir\" -maxdepth 1 -type f -name 'stage-*.sqlite' -printf '%f\\n' | LC_ALL=C sort | tail -n 1)",
  "test -n \"$name\"",
  "sudo -n -u zeromu /usr/local/bin/bun /opt/zeromu-releases/ops/backupDb.ts verify \"$dir/$name\" >&2",
  "sudo -n -u zeromu cat -- \"$dir/$name\"",
].join("\n");

async function capture(host: string, identity: string, knownHosts: string) {
  if (!/^[a-z0-9_][a-z0-9_.-]*@[a-z0-9][a-z0-9.-]*$/i.test(host)) throw new Error("请输入 SSH 的用户@主机");
  await privateStore();
  const scratch = await mkdtemp(join(store, ".capture"));
  const pending = join(scratch, "archive.zmb");
  const key = randomBytes(32);
  try {
    const wrapped = await dpapi("Protect", key);
    const nonce = randomBytes(nonceLength);
    const fixed = Buffer.alloc(headerLength);
    magic.copy(fixed);
    fixed.writeUInt16BE(wrapped.length, magic.length);
    nonce.copy(fixed, magic.length + 2);
    const header = Buffer.concat([fixed, wrapped]);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(header);
    await writeFile(pending, header, { flag: "wx" });
    const child = Bun.spawn([
      "ssh.exe", "-i", resolve(identity), "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "ConnectTimeout=10",
      "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile=" + resolve(knownHosts), host, remoteScript,
    ], { stdout: "pipe", stderr: "inherit" });
    try {
      await pipeline(Readable.from(child.stdout), cipher, createWriteStream(pending, { flags: "a" }));
      if (await child.exited !== 0 || (await stat(pending)).size <= header.length) throw new Error("远程备份未完整返回");
    } catch (error) {
      child.kill();
      await child.exited;
      throw error;
    }
    await appendFile(pending, cipher.getAuthTag());
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(/[-:]/g, "") + "Z";
    const target = join(store, "stage-" + stamp + "-" + crypto.randomUUID().slice(0, 8) + ".zmb");
    await link(pending, target);
    for (const entry of await readdir(store, { withFileTypes: true })) {
      if (!entry.isFile() || !archiveName.test(entry.name)) continue;
      const old = join(store, entry.name);
      if (Date.now() - (await stat(old)).mtimeMs > retention) await unlink(old);
    }
    return target;
  } finally {
    key.fill(0);
    await rm(scratch, { recursive: true, force: true });
  }
}

async function archiveHeader(file: string) {
  const input = await open(file, "r");
  try {
    const { size } = await input.stat();
    const fixed = Buffer.alloc(headerLength);
    const fixedRead = await input.read(fixed, 0, fixed.length, 0);
    if (fixedRead.bytesRead !== fixed.length || !fixed.subarray(0, magic.length).equals(magic)) {
      throw new Error("无法识别站外备份格式");
    }
    const wrappedLength = fixed.readUInt16BE(magic.length);
    const start = headerLength + wrappedLength;
    if (!wrappedLength || wrappedLength > 4096 || size <= start + tagLength) throw new Error("站外备份不完整");
    const wrapped = Buffer.alloc(wrappedLength);
    const tag = Buffer.alloc(tagLength);
    const keyRead = await input.read(wrapped, 0, wrapped.length, headerLength);
    const tagRead = await input.read(tag, 0, tag.length, size - tagLength);
    if (keyRead.bytesRead !== wrapped.length || tagRead.bytesRead !== tag.length) throw new Error("站外备份已截断");
    return { fixed, wrapped, start, tag, end: size - tagLength - 1 };
  } finally { await input.close(); }
}

async function archiveAction(file: string, restore: boolean) {
  await privateStore();
  const { fixed, wrapped, start, tag, end } = await archiveHeader(file);
  const key = await dpapi("Unprotect", wrapped);
  const scratch = await mkdtemp(join(store, ".verify"));
  try {
    const cleartext = join(scratch, "snapshot.sqlite");
    const decipher = createDecipheriv("aes-256-gcm", key, fixed.subarray(magic.length + 2));
    decipher.setAAD(Buffer.concat([fixed, wrapped]));
    decipher.setAuthTag(tag);
    await pipeline(createReadStream(file, { start, end }), decipher, createWriteStream(cleartext, { flags: "wx" }));
    const target = join(store, "restored-" + crypto.randomUUID() + ".sqlite");
    const args = restore ? ["restore", cleartext, target] : ["verify", cleartext];
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "backupDb.ts"), ...args], { stdout: "inherit", stderr: "inherit" });
    if (await child.exited !== 0) throw new Error("站外数据库完整性检查失败");
  } finally {
    key.fill(0);
    await rm(scratch, { recursive: true, force: true });
  }
}

const [action, ...args] = process.argv.slice(2);
if (action === "capture" && args.length === 3) console.log(await capture(args[0]!, args[1]!, args[2]!));
else if ((action === "verify" || action === "restore") && args.length === 1) await archiveAction(resolve(args[0]!), action === "restore");
else throw new Error("用法：capture <用户@主机> <临时密钥文件> <已验证的 known_hosts 文件> | verify <.zmb> | restore <.zmb>");
