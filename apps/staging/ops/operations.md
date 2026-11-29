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

AI 任务表迁移完成后，至少回滚到支持新任务表的版本。排队中、提交中和已获得供应商结果的任务使用不同状态。提交过程中发生中断的任务进入「待核对」。

## 监控与账单

站主在「生成额度与账单核对」中查看队列等待、待核对任务、结果取回异常、当日费用、保存失败和磁盘剩余空间。保存计数从服务本次启动开始。服务器上的健康检查用正式配置的 HTTPS 地址每五分钟请求一次。站外检查可以用相同的 `/health` 地址，并另行确认服务证书有效期。

目录价预占和 Agnes 实扣分别记录。预发布默认按 UTC 月份计算，每账号 1 美元、全站 5 美元。需要调整时，在服务器配置中设置 `ZEROMU_ACCOUNT_MONTHLY_MILLI_USD` 和 `ZEROMU_SITE_MONTHLY_MILLI_USD`。单位为千分之一美元。发生供应商故障或异常扣费时，站主可以暂停接收新任务，已保存作品仍可查看和编辑。记账金额为零时，仍需以供应商任务记录确认是否接单。

## 备份与恢复

每日任务为 SQLite 创建包含画布、任务和素材的完整快照，备份保存在 `/var/lib/zeromu-staging/backups`，滚动保留 30 天。预发布备份与应用在同一实例，生产环境需要将备份复制到独立的受控存储，并做恢复演练。

```sh
sudo systemctl start zeromu-staging-backup.service
journalctl -u zeromu-staging-backup -n 10 --no-pager
sudo -u zeromu /usr/local/bin/bun /opt/zeromu-releases/ops/backupDb.ts verify "$snapshot"
sudo -u zeromu /usr/local/bin/bun /opt/zeromu-releases/ops/backupDb.ts restore "$snapshot" "$newDatabase" /var/lib/zeromu-staging/staging.sqlite
```

恢复命令写入新文件，可在不同端口启动隔离实例验证。演练时移除独立进程的 Agnes 密钥，检查登录、画布、私有媒体和分享撤回。恢复旧快照时，仅保留能与当前数据库核对一致的分享版本。旧队列中可能已提交的任务移入「待核对」，恢复后需要重新登录。

## 切换正式域名和试用

取得域名管理权后，在域名服务商设置指向正式实例的 DNS 记录，再配置 Caddy 和 `ZEROMU_STAGING_ORIGIN`。在独立数据目录和密钥下验证 HTTPS、登录、深链接、只读分享及撤回。现有预发布公网 IP 仅用于验收。

先在明确获邀的账号中试用，核对生成成功率、排队和保存失败，以及当日实际账单，再决定扩大范围。正式试用和生产部署使用各自核准的账号、域名、费用上限、备份位置与告警接收人。
