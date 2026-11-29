#!/usr/bin/env bash
set -euo pipefail

if [[ ${EUID} -ne 0 || $# -ne 1 || ! $1 =~ ^[a-f0-9]{40}$ ]]; then
  printf '用法：sudo bash release.sh <已推送至预发布分支的提交 SHA>\n' >&2
  exit 2
fi

release="$1"
sourceRepo=/opt/zeromu-staging
releaseRoot=/opt/zeromu-releases
service=zeromu-staging
dataRoot=/var/lib/zeromu-staging
bun=/usr/local/bin/bun
current="$releaseRoot/current"
candidate="$releaseRoot/versions/$release"

install -d -m 0755 "$releaseRoot"
install -d -o ubuntu -g ubuntu -m 0755 "$releaseRoot/versions"
exec 8>"$releaseRoot/release.lock"
flock -n 8
runuser -u ubuntu -- git -C "$sourceRepo" fetch origin codex/zeromu-staging
runuser -u ubuntu -- git -C "$sourceRepo" merge-base --is-ancestor "$release" origin/codex/zeromu-staging
# 阶段三的服务不能读取迁移后的供应商结果表。
runuser -u ubuntu -- git -C "$sourceRepo" cat-file -e "$release:apps/staging/src/generation.ts"

compatible_data() {
  local root="$1"
  local compatible
  compatible="$(runuser -u zeromu -- env RELEASE_DB="$dataRoot/staging.sqlite" "$bun" -e '
    import { Database } from "bun:sqlite";
    const db = new Database(process.env.RELEASE_DB, { readonly: true, create: false });
    const migrated = db.query("PRAGMA table_info(projects)").all().some(column => column.name === "deletedAt");
    const hasTable = name => db.query("SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?").get("table", name);
    const needsTrash = migrated && Boolean(db.query("SELECT 1 FROM projects WHERE deletedAt IS NOT NULL LIMIT 1").get());
    const needsModeration = (hasTable("shareRestrictions") && db.query("SELECT 1 FROM shareRestrictions LIMIT 1").get()) ||
      (hasTable("shareReports") && db.query("SELECT 1 FROM shareReports LIMIT 1").get());
    const needsScreening = (hasTable("generationScreeningPolicy") && db.query("SELECT 1 FROM generationScreeningPolicy WHERE enabled = 1").get()) ||
      (hasTable("generationScreening") && db.query("SELECT 1 FROM generationScreening LIMIT 1").get());
    console.log((process.argv[1] === "yes" || !needsTrash) && (process.argv[2] === "yes" || !needsModeration) &&
      (process.argv[3] === "yes" || !needsScreening));
  ' "$([[ -f "$root/apps/staging/src/projectLifecycle.ts" ]] && printf yes || printf no)" \
    "$([[ -f "$root/apps/staging/src/shareModeration.ts" ]] && printf yes || printf no)" \
    "$([[ -f "$root/apps/staging/src/generationScreening.ts" ]] && printf yes || printf no)")" || return 1
  [[ "$compatible" == true ]]
}

previous="$sourceRepo"
if [[ -L "$current" ]]; then
  previous="$(readlink -f -- "$current")"
fi
test -f "$previous/apps/staging/src/generation.ts"
if [[ "$previous" != "$candidate" ]]; then
  if [[ ! -e "$candidate/.git" ]]; then
    runuser -u ubuntu -- git -C "$sourceRepo" worktree add --detach "$candidate" "$release"
  fi
  test "$(runuser -u ubuntu -- git -C "$candidate" rev-parse HEAD)" = "$release"
fi
if ! compatible_data "$candidate"; then
  printf '目标版本无法安全处理数据库中的画布删除、分享举报或生成审核记录。\n' >&2
  exit 1
fi
if [[ "$previous" != "$candidate" ]]; then
  runuser -u ubuntu -- bash -c 'cd "$1" && "$2" install --frozen-lockfile --filter @toonflow/staging && "$2" --bun run --cwd apps/staging build' bash "$candidate" "$bun"
fi

backupScript="$candidate/apps/staging/ops/backupDb.ts"
if [[ ! -f "$backupScript" ]]; then
  backupScript="$previous/apps/staging/ops/backupDb.ts"
fi
test -f "$backupScript"
runuser -u zeromu -- "$bun" "$backupScript" backup "$dataRoot/staging.sqlite" "$dataRoot/backups"

install -d -m 0755 "/etc/systemd/system/$service.service.d"
cat > "/etc/systemd/system/$service.service.d/release.conf" <<UNIT
[Service]
WorkingDirectory=$current/apps/staging
UNIT

switch_release() {
  local target="$1"
  local temporary="$releaseRoot/.current.$BASHPID"
  ln -s -- "$target" "$temporary"
  mv -Tf -- "$temporary" "$current"
}

ready() {
  local attempt
  for attempt in $(seq 1 12); do
    if curl --silent --fail --max-time 3 http://127.0.0.1:5181/health >/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}

if [[ ! -f "$candidate/apps/staging/src/projectLifecycle.ts" || ! -f "$candidate/apps/staging/src/shareModeration.ts" ||
  ! -f "$candidate/apps/staging/src/generationScreening.ts" ]]; then
  systemctl stop "$service"
  if ! compatible_data "$candidate"; then
    systemctl start "$service"
    printf '发布期间出现新的处理限制，仍运行当前兼容版本。\n' >&2
    exit 1
  fi
fi
switch_release "$candidate"
systemctl daemon-reload
if ! systemctl restart "$service" || ! ready; then
  systemctl stop "$service"
  if ! compatible_data "$previous"; then
    printf '数据库需要支持现有处置记录的版本，自动回滚已中止。\n' >&2
    exit 1
  fi
  switch_release "$previous"
  systemctl restart "$service"
  ready
  printf '发布健康检查失败，已恢复上一版本。\n' >&2
  exit 1
fi

opsRoot="$releaseRoot/ops"
install -d -m 0755 "$opsRoot"
projectData="$(dirname "$backupScript")/projectData.ts"
if [[ -f "$projectData" ]]; then
  install -m 0644 "$projectData" "$opsRoot/projectData.ts"
fi
install -m 0644 "$backupScript" "$opsRoot/backupDb.ts"
# 脚本依赖工作区文件包，从有效发行版本解析模块；只读链接保留原路径权限。
ln -sfn -- "$candidate/node_modules" "$opsRoot/node_modules"
if [[ ! -d "$candidate/node_modules/@toonflow/file" ]]; then
  ln -sfn -- "$candidate/apps/staging/node_modules" "$opsRoot/node_modules"
fi

cat > /etc/systemd/system/zeromu-staging-backup.service <<UNIT
[Unit]
Description=ZeroMu staging SQLite backup
[Service]
Type=oneshot
User=zeromu
Group=zeromu
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=$dataRoot
ExecStart=$bun $opsRoot/backupDb.ts backup $dataRoot/staging.sqlite $dataRoot/backups
UNIT
cat > /etc/systemd/system/zeromu-staging-backup.timer <<'UNIT'
[Unit]
Description=Daily ZeroMu staging backup
[Timer]
OnCalendar=daily
Persistent=true
[Install]
WantedBy=timers.target
UNIT
healthScript="$candidate/apps/staging/ops/checkHealth.ts"
if [[ ! -f "$healthScript" ]]; then
  healthScript="$previous/apps/staging/ops/checkHealth.ts"
fi
if [[ -f "$healthScript" ]]; then
  install -m 0644 "$healthScript" "$opsRoot/checkHealth.ts"
  healthCheck="$bun $opsRoot/checkHealth.ts"
else
  healthCheck='/usr/bin/curl --silent --show-error --fail --max-time 10 ${ZEROMU_STAGING_ORIGIN}/health'
fi
cat > /etc/systemd/system/zeromu-staging-health.service <<UNIT
[Unit]
Description=ZeroMu staging public HTTPS health
[Service]
Type=oneshot
User=zeromu
EnvironmentFile=/etc/zeromu-staging/server.env
NoNewPrivileges=true
TimeoutStartSec=15
ExecStart=$healthCheck
UNIT
cat > /etc/systemd/system/zeromu-staging-health.timer <<'UNIT'
[Unit]
Description=Frequent ZeroMu HTTPS health probe
[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now zeromu-staging-backup.timer zeromu-staging-health.timer
systemctl is-active "$service" zeromu-staging-backup.timer zeromu-staging-health.timer
printf '运行版本 %s\n' "$release"
