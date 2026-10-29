// 生成更新发布签名密钥对（Ed25519，只用 Node/Bun 内置 crypto，不引新依赖）。
// 用法：bun run apps/updateServer/scripts/makeSigningKey.ts <私钥输出路径>
// 私钥只留在本机或密钥管理器里，绝不提交；公钥 PEM 贴进 apps/desktop/src/update/updateSignature.ts。
import { generateKeyPairSync } from "node:crypto";
import { dirname, resolve } from "node:path";
import { existsSync, mkdirSync, writeAtomicSync } from "@toonflow/file";

const args = process.argv.slice(2);
if (args.length !== 1) throw new Error("用法：bun run apps/updateServer/scripts/makeSigningKey.ts <私钥输出路径>");
const privatePath = resolve(args[0]!);
const publicPath = `${privatePath.replace(/\.pem$/, "")}-public.pem`;
if (existsSync(privatePath) || existsSync(publicPath)) throw new Error(`签名密钥已存在，不覆盖：${privatePath}`);
mkdirSync(dirname(privatePath), { recursive: true });

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
writeAtomicSync(privatePath, privateKey.export({ type: "pkcs8", format: "pem" }).toString(), { exclusive: true });
writeAtomicSync(publicPath, publicKey.export({ type: "spki", format: "pem" }).toString(), { exclusive: true });
console.log(`私钥：${privatePath}（放进密钥管理器或本机备份，不要提交）`);
console.log(`公钥：${publicPath}`);
console.log("把下面这段 PEM 整段替换 apps/desktop/src/update/updateSignature.ts 里的 updatePublicKey：");
console.log(publicKey.export({ type: "spki", format: "pem" }).toString().trimEnd());
