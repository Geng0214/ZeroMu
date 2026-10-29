// ACT: 渠道与供应商的错误正文有可能把密钥回显出来，而这些文本会落进任务记录、调试报告与界面提示，
// 所以落盘/外发前统一盖掉。规则只针对凭据形状，不改变可读内容。
const bearerPattern = /(Bearer\s+)[^\s"'<>]+/gi;
const querySecretPattern = /([?&](?:api.?key|token|secret|password|signature)=)[^&\s"']*/gi;
const literalKeyPattern = /\b(?:sk|pk|ak|api|key|token|secret)-[A-Za-z0-9_\-]{12,}\b/g;

export function redactCredentialText(value: string, secrets: string[] = []) {
  let text = value;
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, "••••••");
  return text.replace(bearerPattern, "$1••••••")
    .replace(querySecretPattern, "$1••••••")
    .replace(literalKeyPattern, "••••••");
}
