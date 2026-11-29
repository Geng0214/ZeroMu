# 零幕预发布运维

## 发布与回滚

预发布使用悉尼 Lightsail 上的 `zeromu-staging`，Caddy 负责 HTTPS，Bun 应用与 SQLite 运行在同一台实例。配置文件为 `/etc/zeromu-staging/server.env`，数据库为 `/var/lib/zeromu-staging/staging.sqlite`。

用当前分支上已验证的完整提交 SHA 发布。脚本先构建独立版本并检查数据库备份，再切换服务目录。健康检查失败时，脚本会切回此前的目录。主动回滚也用同一命令传入上一个兼容版本的提交。项目、账号、素材和在途任务继续使用同一数据库。

```sh
git -C /opt/zeromu-staging fetch origin codex/zeromu-staging
git -C /opt/zeromu-staging show origin/codex/zeromu-staging:apps/staging/ops/release.sh | sudo bash -s -- "$releaseCommit"
systemctl is-active zeromu-staging caddy zeromu-staging-backup.timer zeromu-staging-health.timer
journalctl -u zeromu-staging -u zeromu-staging-health -n 25 --no-pager
```

AI 任务表迁移完成后，只能回滚到支持新任务表的版本。已有画布删除记录时，发布脚本仅允许切换到支持回收站的版本。排队中、提交中和已获得供应商结果的任务使用不同状态。提交过程中发生中断的任务进入「待核对」。

## 监控与账单

站主在「生成额度与账单核对」中查看队列等待、待核对任务、结果取回异常、当日费用、保存失败和磁盘剩余空间。保存计数从服务本次启动开始。服务器每五分钟检查 HTTPS 和证书有效期。距离到期不足 24 小时，检查服务会失败并在日志中记录到期时间。通过 `ZEROMU_TLS_MINIMUM_HOURS` 可调整这个阈值。

「近七天试用指标」统计包含今天的七个 UTC 自然日，从首次启用统计开始累计，排除站主账号。新用户首作按受邀注册后首次成功保存生成结果计算。保存失败率统计已登录用户对自己画布发起的保存，含版本冲突。生成成功率按已结束的成功、失败和拒绝任务计算，排队、待核对和主动取消的任务不进入分母。模型费按首次完成项目计算，只纳入全项目任务均已核对的实扣，包含 0 美元。上述记录跨进程重启，恢复旧数据库快照时回到该快照时点。

目录价预占和 Agnes 实扣分别记录。预发布默认按 UTC 月份计算，每账号 1 美元、全站 5 美元。需要调整时，在服务器配置中设置 `ZEROMU_ACCOUNT_MONTHLY_MILLI_USD` 和 `ZEROMU_SITE_MONTHLY_MILLI_USD`。单位为千分之一美元。发生供应商故障或异常扣费时，站主可以暂停接收新任务，已保存作品仍可查看和编辑。记账金额为零时，仍需以供应商任务记录确认是否接单。

## 公开分享举报

访客可在只读分享页选择原因提交举报。工作台的「分享举报」仅站主可见，按公开版本核对后选择关闭举报或下架。下架会撤回公开页和素材地址，并暂停该项目发布。站主复核后可允许重新发布，发布者需要生成新链接。草稿和私有素材仍可在账号内访问。站点保存举报原因及处理时间，同一版本的同类举报合并。

## AI 图片标识

站内生成任务绑定的图片及视频在画布、任务结果和公开分享中显示「AI 生成」。对图片使用「下载带标识的 PNG」会读取当前有权访问的素材，生成带可见文字和 AIGC 元数据的 PNG。导出使用素材编号，原素材及生成任务保留原记录。重新上传或导入带可识别 PNG 标识的文件时保留提示。原素材读取接口仍供预览和首帧使用，现有视频继续显示页面标识。

## 人工生成审核

在环境文件设置 `ZEROMU_GENERATION_REVIEW=1` 并重启应用后，新任务进入站主的「生成内容审核」。站主审核的是实际发往 Agnes 的提示词和所选首帧。通过请求后才提交 Agnes，生成结果通过审核后才写回画布。请求被驳回时释放预占。结果被驳回时清除待审文件，已发生的费用仍进入账单核对。

审核默认关闭。关闭后，新任务继续使用现有生成流程，已进入审核的任务仍待站主处理。审核开启期间或有待审任务时，回滚目标须支持生成审核。从旧快照恢复时，使用当前数据库重放已经做出的驳回决定。

## 备份与恢复

每日任务为 SQLite 创建包含画布、任务和素材的完整快照，备份保存在 `/var/lib/zeromu-staging/backups`，滚动保留 30 天。预发布还可手动生成独立于实例的 Windows 加密副本。生产环境仍需安排定期站外备份和跨机器恢复演练。

```sh
sudo systemctl start zeromu-staging-backup.service
journalctl -u zeromu-staging-backup -n 10 --no-pager
sudo -u zeromu /usr/local/bin/bun /opt/zeromu-releases/ops/backupDb.ts verify "$snapshot"
sudo -u zeromu /usr/local/bin/bun /opt/zeromu-releases/ops/backupDb.ts restore "$snapshot" "$newDatabase" /var/lib/zeromu-staging/staging.sqlite
```

恢复命令写入新文件，可在不同端口启动隔离实例验证。演练时移除独立进程的 Agnes 密钥，检查登录、画布、私有媒体和分享撤回。使用当前数据库核对分享版本并重放画布的回收、恢复、永久删除及分享举报和下架状态。旧队列中可能已提交的任务移入「待核对」，恢复后需要重新登录。启用恢复库前应先停止旧服务，再用停机后的当前数据库生成最终恢复文件。

Windows 站外副本保存在当前用户的 `%LOCALAPPDATA%\ZeroMuStaging\offsite`，通过 SSH 接收内容并以 AES-256-GCM 加密。加密密钥由当前 Windows 用户的 DPAPI 保护。请从同一 Windows 用户会话执行验证或恢复。下载用的临时 SSH 密钥可在备份后清理。

```powershell
bun run --cwd apps/staging ops/offsiteBackup.ts capture $stageSshTarget $stageTemporaryIdentity $stageKnownHosts
bun run --cwd apps/staging ops/offsiteBackup.ts verify $stageEncryptedArchive
bun run --cwd apps/staging ops/offsiteBackup.ts restore $stageEncryptedArchive
```

需要换电脑恢复时，可创建可移植加密备份。备份端使用 X25519 公钥，恢复端使用对应私钥。Windows 默认在 `%LOCALAPPDATA%\ZeroMuStaging\offsite` 存放归档和公钥，在同级 `recovery` 目录存放私钥。Linux 默认用 `$XDG_STATE_HOME` 或 `~/.local/state`。将归档和私钥分别保存在不同故障域，恢复环境也需要与归档格式兼容的脚本。

```powershell
bun run --cwd apps/staging ops/offsiteBackup.ts createRecoveryKey
bun run --cwd apps/staging ops/offsiteBackup.ts capturePortable $stageSshTarget $stageTemporaryIdentity $stageKnownHosts $stageBackupPublicKey
bun run --cwd apps/staging ops/offsiteBackup.ts verify $stagePortableArchive $stageRecoveryPrivateKey
bun run --cwd apps/staging ops/offsiteBackup.ts restore $stagePortableArchive $stageRecoveryPrivateKey
```

也可用 `sealPortable <SQLite 快照> <备份公钥>` 加密已验证的一致性快照。创建公钥的命令可重复执行，保留已有恢复私钥。恢复时先校验归档认证标签和 SQLite 完整性，再生成新的隔离数据库。恢复前独立保存服务配置与恢复私钥。

该副本包含数据库和媒体，独立服务配置仍由运维方保存。Windows 还原会在受限目录产生一个用于隔离验收的 SQLite 文件，完成后可清理。如果只能找到旧快照，先保持恢复环境隔离，核对快照之后的回收与永久删除记录再开放访问。仅凭单个旧快照无法重放其创建之后的删除。

## 切换正式域名和试用

取得域名管理权后，在原 DNS 服务商为正式子域配置指向生产实例静态 IPv4 的 A 记录。生产实例使用独立数据库、素材目录及 Agnes 凭据。Caddy 用正式域名配置 HTTPS 并代理到应用监听端口，`ZEROMU_STAGING_ORIGIN` 设置为相同的完整 HTTPS 来源。

预发布实例目前使用动态公网 IPv4 `13.239.183.92`。为实例绑定静态 IPv4 会替换当前动态地址，原 IP 的登录及分享链接需要换成新入口。生产实例可先绑定静态地址，确认 HTTPS 和应用入口后再切换正式 DNS。[AWS Lightsail 公网地址说明](https://docs.aws.amazon.com/lightsail/latest/userguide/understanding-public-ip-and-private-ip-addresses-in-amazon-lightsail.html)

使用 AWS 托管子域需要先有 Lightsail CDN 分配和符合 HTTPS 回源条件的实例。分配须转发 Cookie 和 `Origin`，并允许画布使用的 GET、POST、PUT、DELETE 等方法。私有页面、API 和分享素材路径需保持实时回源，确保账号隔离与分享撤回生效。[Lightsail 网址](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-web-addresses.html) · [Lightsail 分配的请求和响应](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-distribution-request-and-response.html)

切换后从两条独立网络检查 DNS 和 HTTPS，再用受邀账号验证登录、保存、跨会话读回、私有素材、分享及撤回。检查跨账号拒绝、`__Host-` 安全会话 Cookie 和旧分享地址失效。通过后再开放真用户试用。

先在明确获邀的账号中试用，核对生成成功率、排队和保存失败，以及当日实际账单，再决定扩大范围。正式试用和生产部署使用各自核准的账号、域名、费用上限、备份位置与告警接收人。
