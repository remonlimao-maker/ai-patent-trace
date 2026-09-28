# 腾讯云新加坡部署

本方案适用于腾讯云轻量应用服务器、新加坡地域、Ubuntu 24.04、2 核 2 GB。生产数据固定挂载在 `/opt/ai-patent-trace/data`，更新代码不会覆盖数据库或证据文件。

## 1. 防火墙

在腾讯云防火墙中：

- SSH 部署阶段开放 TCP 22，优先只允许管理员当前公网 IP；
- 配置域名后开放 TCP 80、TCP 443 和 UDP 443；
- 不要向公网开放 4317。

## 2. 首次连接和服务器初始化

在 Mac 上收紧私钥权限并连接：

```bash
chmod 600 /path/to/server-key.pem
ssh -i /path/to/server-key.pem ubuntu@SERVER_IP
```

首次可先把代码同步到服务器，然后运行：

```bash
cd /opt/ai-patent-trace
chmod +x scripts/*.sh
./scripts/bootstrap-server.sh
```

脚本完成后退出 SSH 并重新登录，使 Docker 用户组权限生效。

## 3. 服务器配置

在服务器创建 `.env`：

```bash
cd /opt/ai-patent-trace
cp .env.example .env
chmod 600 .env
nano .env
```

必须填写：

```dotenv
PATENT_MODEL_PROVIDER=deepseek
PATENT_MODEL_BASE_URL=https://api.deepseek.com
PATENT_MODEL_API_KEY=仅在服务器填写
PATENT_MODEL=填写账户实际可用的模型ID
PATENT_API_STYLE=chat
TAVILY_API_KEY=需要自动公开扫描时填写
PATENT_TRACE_HOST=0.0.0.0
PATENT_TRACE_ACCESS_USERNAME=team
PATENT_TRACE_ACCESS_PASSWORD=至少20位独立强密码
PATENT_TRACE_SESSION_HOURS=12
PATENT_TRACE_PUBLIC_ADMIN=0
PATENT_TRACE_ALLOWED_HOSTS=127.0.0.1,patent.example.com
PATENT_SCAN_ARCHIVE_DIR=/app/data/scan-archive
APP_DOMAIN=patent.example.com
PORT=4317
```

不要把 `.env`、API 密钥或管理密码提交到 Git。

## 4. 安全的首次验证

没有域名时，只启动应用：

```bash
cd /opt/ai-patent-trace
./scripts/deploy-server.sh
```

Mac 保持以下 SSH 隧道运行：

```bash
ssh -i /path/to/server-key.pem -L 4317:127.0.0.1:4317 ubuntu@SERVER_IP
```

浏览器打开 `http://127.0.0.1:4317`。此时 4317 仅绑定服务器本机，不会暴露到公网。

## 5. 域名与 HTTPS

把域名 A 记录指向服务器公网 IP，等待解析生效，然后运行：

```bash
cd /opt/ai-patent-trace
./scripts/deploy-server.sh --public
```

- 团队工作区：`https://patent.example.com/`（先进入网站登录页）
- 旧地址 `https://patent.example.com/public` 会跳转到同一个受保护工作区

Caddy 自动申请并续期证书。公开部署前必须设置至少 12 位管理密码，本方案建议 20 位以上。

如明确需要“获得网址的所有同事均可完整操作”，可设置 `PATENT_TRACE_PUBLIC_ADMIN=1`。此模式会绕过管理密码，允许任何访客查看和修改专利资料、上传文件、调整设置并触发产生 API 费用的任务；仅应在理解风险后启用。API 密钥仍不会返回浏览器。

## 6. 迁移 Mac 数据

先停止 Mac 上的应用，再打包除密钥和 Swift 缓存外的数据：

```bash
cd "/Users/limao/Documents/ChatGPT/Looking for Patent Agent"
tar --exclude='./swift-cache' --exclude='./settings.json' -C data -czf /tmp/ai-patent-trace-data.tar.gz .
scp -i /path/to/server-key.pem /tmp/ai-patent-trace-data.tar.gz ubuntu@SERVER_IP:/tmp/
```

在服务器停止应用、解包并重新启动：

```bash
cd /opt/ai-patent-trace
docker compose stop app
tar -C data -xzf /tmp/ai-patent-trace-data.tar.gz
docker compose up -d app
```

云端上线后应把服务器数据库作为正式主库，Mac 只用于开发和测试，避免两边同时写入后产生分叉。

## 7. 后续更新

从 Mac 推送代码并部署：

```bash
./scripts/push-to-server.sh ubuntu@SERVER_IP /path/to/server-key.pem
```

已经启用域名时：

```bash
./scripts/push-to-server.sh ubuntu@SERVER_IP /path/to/server-key.pem --public
```

服务器会在每次部署前创建一份“核心备份”，包含数据库、上传文件、证据资料库和任务状态，但不重复压缩可以重新生成、当前已超过数 GB 的 `scan-archive`。核心备份默认保存在 `/opt/ai-patent-trace/backups`，保留最近 3 份；`settings.json` 因含密钥不会进入普通备份。

首次通过 `push-to-server.sh` 更新后，会安装每日完整备份定时器。系统在服务器当地时间 02:15、03:15、04:15、05:15 依次检查：最近 6 小时已有完整备份就不重复执行；如果扫描、拆解或分析任务仍在运行，则安全跳过并在下一时段重试。完整备份包含扫描归档，保留最近 7 份；一周前的可重建 Docker 构建缓存也在这个夜间维护窗口清理，不再阻塞部署命令。

手动创建备份或查看计划：

```bash
cd /opt/ai-patent-trace
# 快速核心备份
./scripts/backup-server.sh manual core
# 完整备份，包含扫描归档
./scripts/backup-server.sh manual full
# 查看下一次计划时间
systemctl list-timers ai-patent-trace-backup.timer
```

普通部署默认复用已有基础镜像。如需主动获取 Node 基础镜像的安全更新，可在服务器运行：

```bash
PATENT_TRACE_REFRESH_BASE_IMAGE=1 ./scripts/deploy-server.sh --public
```

## 8. 验收

1. 手机蜂窝网络打开 `/` 或旧 `/public` 地址时都会进入同一个团队登录流程；
2. 登录后可看到完整工作区，侧栏可安全退出；
3. DeepSeek、Tavily 以及可选的智慧芽开放平台测试状态变蓝；
4. 手动运行一轮扫描并看到候选专利、逐字引文和原始链接；
5. 重启 Docker 后数据仍存在；
6. 下载一份备份到 Mac 并确认可以解压。
