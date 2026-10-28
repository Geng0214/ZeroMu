// 出网目标必须是公网地址。只按主机名字面量判断，不做 DNS 解析：本机代理走 Clash Fake-IP，
// 域名会解析到 198.18.0.0/15，按解析结果拦会废掉正常抓取。URL 解析器已把十进制、八进制、
// 十六进制和缩写形式归一为点分 IPv4，所以字面量判断能挡住这些混淆写法。
// ACT: 残留上限是 DNS 重绑定到回环仍拦不住；彻底堵住要在连接层固定解析后的 IP，与 Fake-IP 代理冲突。
// 同一份判断在 packages/tools/webFetch/src/index.ts 里还有一份（工具独立打包，引用不到 server 的 lib），改这里要同步改那边。
function privateIPv4(value: string) {
  const parts = value.split(".").map(Number);
  if (parts.length !== 4 || parts.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) return false;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
    || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

function internalHost(host: string) {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (bare === "localhost" || bare.endsWith(".localhost") || bare === "metadata.google.internal") return true;
  const mapped = /^::ffff:(.+)$/.exec(bare);
  if (mapped) {
    const tail = mapped[1];
    if (!tail.includes(":")) return privateIPv4(tail);
    const [high, low] = tail.split(":");
    const bits = ((Number.parseInt(high, 16) << 16) | Number.parseInt(low, 16)) >>> 0;
    return privateIPv4([(bits >>> 24) & 255, (bits >>> 16) & 255, (bits >>> 8) & 255, bits & 255].join("."));
  }
  if (bare.includes(":")) {
    if (bare === "::1" || bare === "::") return true;
    const first = Number.parseInt(bare.split(":")[0] || "0", 16);
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }
  return privateIPv4(bare);
}

/** 校验为可公开访问的 HTTP(S) 地址，拒绝回环、私网、链路本地与云元数据等字面量目标。 */
export function assertPublicUrl(value: string, label = "地址") {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error(`${label}不是有效地址`); }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error(`${label}必须使用 HTTP 或 HTTPS 地址`);
  if (url.username || url.password) throw new Error(`${label}不能包含用户名或密码`);
  if (internalHost(url.hostname)) throw new Error(`${label}不能指向本机或内网地址`);
  return url;
}
