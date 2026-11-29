import { get } from "node:https";
import type { TLSSocket } from "node:tls";

const origin = new URL(process.argv[2] ?? process.env.ZEROMU_STAGING_ORIGIN ?? "");
if (origin.protocol !== "https:" || origin.username || origin.password) throw new Error("健康检查需要 HTTPS 来源地址");
const minimumHours = Number(process.env.ZEROMU_TLS_MINIMUM_HOURS ?? 24);
if (!Number.isFinite(minimumHours) || minimumHours <= 0) throw new Error("TLS 到期预警小时数无效");

const expires = await new Promise<Date>((resolve, reject) => {
  const request = get(new URL("/health", origin), response => {
    const expiration = new Date((response.socket as TLSSocket).getPeerCertificate().valid_to);
    if (response.statusCode !== 200 || !Number.isFinite(expiration.valueOf())) {
      response.destroy();
      reject(new Error(`HTTPS 健康检查失败（HTTP ${response.statusCode}）`));
      return;
    }
    let json = "";
    response.setEncoding("utf8").on("data", (chunk: string) => {
      json += chunk;
      if (json.length > 4096) response.destroy(new Error("健康响应超出预期大小"));
    }).once("error", reject).once("end", () => {
      try {
        const result = JSON.parse(json);
        if (result?.ok !== true) throw new Error("应用未就绪");
        resolve(expiration);
      } catch (error) { reject(error); }
    });
  });
  request.setTimeout(9000, () => request.destroy(new Error("HTTPS 健康检查超时")));
  request.once("error", reject);
});

const hours = Math.floor((expires.valueOf() - Date.now()) / 3_600_000);
if (hours < minimumHours) throw new Error(`HTTPS 证书剩余 ${hours} 小时，到期时间 ${expires.toISOString()}`);
console.log(`HTTPS 健康检查通过，证书剩余 ${hours} 小时，到期时间 ${expires.toISOString()}`);
