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

// IPv6 字面量展开成八段十六进制；末尾允许点分 IPv4 写法。展不开就按内部地址拒绝。
function ipv6Groups(host: string) {
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  const text = dotted ? `${host.slice(0, dotted.index)}${((+dotted[1] << 8) | +dotted[2]).toString(16)}:${((+dotted[3] << 8) | +dotted[4]).toString(16)}` : host;
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => part === "" ? [] : part.split(":").map(group => Number.parseInt(group, 16));
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  if (head.some(group => !isGroup(group)) || tail.some(group => !isGroup(group))) return null;
  const groups = halves.length === 2 ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill(0), ...tail] : head;
  return groups.length === 8 ? groups : null;
}
function isGroup(value: number) { return Number.isInteger(value) && value >= 0 && value <= 0xffff; }
// 三类把 IPv4 藏在 IPv6 里的写法：映射前缀（后两段就是 IPv4）、RFC 6052 知名前缀 64:ff9b::/96、6to4 2002::/16。
function embeddedIPv4(groups: number[]) {
  const zeros = (count: number) => groups.slice(0, count).every(group => group === 0);
  if ((groups[5] === 0xffff && zeros(5)) || (groups[4] === 0xffff && zeros(4) && groups[5] === 0)) return tailIPv4(groups, 6);
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups.slice(2, 6).every(group => group === 0)) return tailIPv4(groups, 6);
  if (groups[0] === 0x2002) return tailIPv4(groups, 1);
  return "";
}
function tailIPv4(groups: number[], offset: number) {
  const [high, low] = groups.slice(offset, offset + 2);
  return [(high >> 8) & 255, high & 255, (low >> 8) & 255, low & 255].join(".");
}

function internalHost(host: string) {
  // 去掉最外层方括号与结尾点：结尾点形式（localhost.）同样解析到回环。
  const bare = host.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (/^(?:ip[46]-)?localhost(?:\.localdomain)?$/.test(bare) || bare.endsWith(".localhost") || bare === "metadata.google.internal") return true;
  if (!bare.includes(":")) return privateIPv4(bare);
  if (bare === "::1" || bare === "::") return true;
  const groups = ipv6Groups(bare);
  if (!groups) return true;
  const embedded = embeddedIPv4(groups);
  if (embedded && privateIPv4(embedded)) return true;
  return (groups[0] & 0xfe00) === 0xfc00 || (groups[0] & 0xffc0) === 0xfe80;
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
