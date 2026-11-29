import { appendFile, chmod, createReadStream, createWriteStream, link, lstat, mkdir, mkdtemp, open, readFile, readdir, rm, stat, unlink, writeAtomic, writeFile } from "@toonflow/file";
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";
import type { CipherGCM, KeyObject } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const magic = Buffer.from("ZEROMU01");
const portableMagic = Buffer.from("ZEROMU02");
const portablePurpose = Buffer.from("ZeroMu portable SQLite backup v2");
const nonceLength = 12;
const tagLength = 16;
const headerLength = magic.length + 2 + nonceLength;
const retention = 30 * 24 * 60 * 60_000;
const archiveName = /^stage-\d{8}T\d{6}Z-[a-f0-9]{8}\.zmb$/;
const windows = process.platform === "win32";
const stateDirectory = windows ? process.env.LOCALAPPDATA : process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
if (!stateDirectory) throw new Error("未找到用户本地备份目录");
const root = resolve(stateDirectory, "ZeroMuStaging");
const store = join(root, "offsite");
const recovery = join(root, "recovery");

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
  if (!windows) throw new Error("此格式的备份只能在创建备份的 Windows 用户中打开");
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

async function privateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory()) throw new Error("备份目录必须是实际目录");
  if (windows) await powerShell(aclScript, path + "\n");
  else await chmod(path, 0o700);
}

async function readPrivateKey(path: string) {
  const bytes = await readFile(path);
  try {
    const key = createPrivateKey({ key: bytes, type: "pkcs8", format: "der" });
    if (key.asymmetricKeyType !== "x25519") throw new Error("恢复私钥必须是 X25519");
    return key;
  } finally { bytes.fill(0); }
}

async function createRecoveryKey() {
  await privateDirectory(store);
  await privateDirectory(recovery);
  const privateKeyPath = join(recovery, "portableBackupPrivate.der");
  const publicKeyPath = join(store, "portableBackupPublic.pem");
  const { privateKey } = generateKeyPairSync("x25519");
  const encoded = privateKey.export({ type: "pkcs8", format: "der" });
  try {
    await writeAtomic(privateKeyPath, encoded, { exclusive: true, mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally { encoded.fill(0); }
  const publicKey = createPublicKey(await readPrivateKey(privateKeyPath)).export({ type: "spki", format: "pem" });
  try {
    await writeAtomic(publicKeyPath, publicKey, { exclusive: true, mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if ((await readFile(publicKeyPath, "utf8")) !== publicKey) throw new Error("现有备份公钥与恢复私钥不匹配");
  }
  return { publicKeyPath, privateKeyPath };
}

function archiveKey(privateKey: KeyObject, publicKey: KeyObject, nonce: Buffer) {
  if (publicKey.asymmetricKeyType !== "x25519") throw new Error("备份公钥必须是 X25519");
  const secret = diffieHellman({ privateKey, publicKey });
  try { return Buffer.from(hkdfSync("sha256", secret, nonce, portablePurpose, 32)); }
  finally { secret.fill(0); }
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

async function saveArchive(encode: (pending: string, cipher: CipherGCM) => Promise<unknown>, portableKey?: string) {
  await privateDirectory(store);
  const scratch = await mkdtemp(join(store, ".capture"));
  const pending = join(scratch, "archive.zmb");
  let key: Buffer | undefined;
  try {
    const nonce = randomBytes(nonceLength);
    let wrapped: Buffer;
    if (portableKey) {
      const sender = generateKeyPairSync("x25519");
      const recipient = createPublicKey(await readFile(portableKey, "utf8"));
      key = archiveKey(sender.privateKey, recipient, nonce);
      wrapped = sender.publicKey.export({ type: "spki", format: "der" });
    } else {
      key = randomBytes(32);
      wrapped = await dpapi("Protect", key);
    }
    const fixed = Buffer.alloc(headerLength);
    (portableKey ? portableMagic : magic).copy(fixed);
    fixed.writeUInt16BE(wrapped.length, magic.length);
    nonce.copy(fixed, magic.length + 2);
    const header = Buffer.concat([fixed, wrapped]);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(header);
    await writeFile(pending, header, { flag: "wx", mode: 0o600 });
    await encode(pending, cipher);
    if ((await stat(pending)).size <= header.length) throw new Error("备份未完整返回");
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
    key?.fill(0);
    await rm(scratch, { recursive: true, force: true });
  }
}

async function capture(host: string, identity: string, knownHosts: string, portableKey?: string) {
  if (!/^[a-z0-9_][a-z0-9_.-]*@[a-z0-9][a-z0-9.-]*$/i.test(host)) throw new Error("请输入 SSH 的用户@主机");
  return saveArchive(async (pending, cipher) => {
    const child = Bun.spawn([
      windows ? "ssh.exe" : "ssh", "-i", resolve(identity), "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "ConnectTimeout=10",
      "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile=" + resolve(knownHosts), host, remoteScript,
    ], { stdout: "pipe", stderr: "inherit" });
    try {
      await pipeline(Readable.from(child.stdout), cipher, createWriteStream(pending, { flags: "a" }));
      if (await child.exited !== 0) throw new Error("远程备份未完整返回");
    } catch (error) {
      child.kill();
      await child.exited;
      throw error;
    }
  }, portableKey);
}

async function runDatabaseAction(...args: string[]) {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "backupDb.ts"), ...args], { stdout: "inherit", stderr: "inherit" });
  if (await child.exited !== 0) throw new Error("站外数据库完整性检查失败");
}

async function sealPortable(file: string, publicKey: string) {
  await runDatabaseAction("verify", file);
  return saveArchive((pending, cipher) => pipeline(createReadStream(file), cipher, createWriteStream(pending, { flags: "a" })), publicKey);
}

async function archiveHeader(file: string) {
  const input = await open(file, "r");
  try {
    const { size } = await input.stat();
    const fixed = Buffer.alloc(headerLength);
    const fixedRead = await input.read(fixed, 0, fixed.length, 0);
    const identifier = fixed.subarray(0, magic.length);
    const portable = identifier.equals(portableMagic);
    if (fixedRead.bytesRead !== fixed.length || (!portable && !identifier.equals(magic))) {
      throw new Error("无法识别站外备份格式");
    }
    const wrappedLength = fixed.readUInt16BE(magic.length);
    const start = headerLength + wrappedLength;
    if (!wrappedLength || wrappedLength > (portable ? 256 : 4096) || size <= start + tagLength) throw new Error("站外备份不完整");
    const wrapped = Buffer.alloc(wrappedLength);
    const tag = Buffer.alloc(tagLength);
    const keyRead = await input.read(wrapped, 0, wrapped.length, headerLength);
    const tagRead = await input.read(tag, 0, tag.length, size - tagLength);
    if (keyRead.bytesRead !== wrapped.length || tagRead.bytesRead !== tag.length) throw new Error("站外备份已截断");
    return { fixed, wrapped, start, tag, end: size - tagLength - 1, portable };
  } finally { await input.close(); }
}

async function archiveAction(file: string, restore: boolean, recoveryKey?: string) {
  await privateDirectory(store);
  const { fixed, wrapped, start, tag, end, portable } = await archiveHeader(file);
  if (portable && !recoveryKey) throw new Error("请提供该备份对应的恢复私钥");
  const scratch = await mkdtemp(join(store, ".verify"));
  let key: Buffer | undefined;
  try {
    const cleartext = join(scratch, "snapshot.sqlite");
    const nonce = fixed.subarray(magic.length + 2);
    key = portable
      ? archiveKey(await readPrivateKey(recoveryKey!), createPublicKey({ key: wrapped, type: "spki", format: "der" }), nonce)
      : await dpapi("Unprotect", wrapped);
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(Buffer.concat([fixed, wrapped]));
    decipher.setAuthTag(tag);
    await pipeline(createReadStream(file, { start, end }), decipher, createWriteStream(cleartext, { flags: "wx", mode: 0o600 }));
    const target = join(store, "restored-" + crypto.randomUUID() + ".sqlite");
    const args = restore ? ["restore", cleartext, target] : ["verify", cleartext];
    await runDatabaseAction(...args);
  } finally {
    key?.fill(0);
    await rm(scratch, { recursive: true, force: true });
  }
}

const [action, ...args] = process.argv.slice(2);
if (action === "createRecoveryKey" && args.length === 0) console.log(JSON.stringify(await createRecoveryKey()));
else if (action === "capture" && args.length === 3) console.log(await capture(args[0]!, args[1]!, args[2]!));
else if (action === "capturePortable" && args.length === 4) console.log(await capture(args[0]!, args[1]!, args[2]!, resolve(args[3]!)));
else if (action === "sealPortable" && args.length === 2) console.log(await sealPortable(resolve(args[0]!), resolve(args[1]!)));
else if ((action === "verify" || action === "restore") && (args.length === 1 || args.length === 2)) {
  await archiveAction(resolve(args[0]!), action === "restore", args[1] ? resolve(args[1]) : undefined);
} else {
  throw new Error([
    "用法", "createRecoveryKey", "capture <用户@主机> <SSH 私钥> <known_hosts>",
    "capturePortable <用户@主机> <SSH 私钥> <known_hosts> <备份公钥>",
    "sealPortable <SQLite 快照> <备份公钥>", "verify | restore <.zmb> [恢复私钥]",
  ].join("\n"));
}
