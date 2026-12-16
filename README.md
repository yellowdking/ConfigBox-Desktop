# ConfigBox Hub

[![CI & Docker Release](https://github.com/yellowdking/ConfigBox-hub/actions/workflows/ci-release.yml/badge.svg)](https://github.com/yellowdking/ConfigBox-hub/actions/workflows/ci-release.yml)

轻量级 Docker Clash / Mihomo 配置与订阅工作台，集成全局节点池、四步编排工作台、固定端口订阅分发与多端加密同步。

## Docker Compose 部署

```yaml
services:
  configbox-hub:
    image: bbplin/configbox-hub:latest
    container_name: configbox-hub
    restart: unless-stopped
    ports:
      - "17890:17890"
    volumes:
      - /opt/configbox:/data
```

启动与升级：

```bash
docker compose up -d
docker compose pull && docker compose up -d
```

- Web 工作台：`http://<服务器IP>:17890`
- 激活订阅地址：`http://<服务器IP>:17890/sub/active.yaml`
- 指定配置订阅：`http://<服务器IP>:17890/sub/<配置ID或别名>.yaml`

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `CONFIGBOX_HOST` | `0.0.0.0` | HTTP 监听地址 |
| `CONFIGBOX_PORT` | `17890` | Web UI 与订阅服务端口 |
| `CONFIGBOX_DATA_DIR` | `/data` | 配置、模板、节点库与同步状态目录 |
| `CONFIGBOX_DEVICE_LABEL` | `ConfigBox Hub` | 多端同步设备显示名称 |

## 核心功能

- **配置工作台**：四步引导编排（选策略组 → 选节点 → 配节点 → 最终配置），支持订阅/YAML 导入、自定义规则管理与在线预览。
- **节点池**：支持订阅管理、延迟/下载/出口 IP 测速、域名与 IP 互转、批量标签/重命名/中转绑定与 URI 导入导出。
- **多端同步**：支持加密配对、一次性发送接收与收件箱同步。

## 项目结构

```text
ConfigBox-hub/
├── src/            # React + TypeScript + Tailwind Web UI
├── server/         # Rust Axum Web/订阅服务端 + Go Mihomo 测速/同步核心
├── Dockerfile      # 多架构镜像构建（linux/amd64, linux/arm64）
└── docker-compose.yml
```

## 本地构建与测试

环境要求：Node.js 20+、Go 1.26+、Rust Stable。

```bash
npm ci && npm run build
cd server/go-speedtest && go test -v ./...
cd .. && cargo test
```
