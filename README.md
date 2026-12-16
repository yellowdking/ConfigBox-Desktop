# ConfigBox

Clash / Mihomo 配置与订阅工作台，支持 Docker Compose 服务端 Web 模式与跨平台单文件桌面端。

## Docker Compose 部署

创建 `docker-compose.yml`（数据持久化到 `/opt/configbox`）：

```yaml
services:
  configbox:
    image: bbplin/configbox:latest
    container_name: configbox
    restart: unless-stopped
    ports:
      - "17890:17890"
    volumes:
      - /opt/configbox:/data
```

启动服务：

```bash
docker compose up -d
```

- Web 工作台：`http://<服务器IP>:17890`
- 激活订阅地址：`http://<服务器IP>:17890/sub/active.yaml`
- 指定配置订阅：`http://<服务器IP>:17890/sub/<配置ID或别名>.yaml`

## 桌面端单文件直开

前往 [Releases](https://github.com/yellowdking/ConfigBox-Desktop/releases) 下载对应平台程序，无需安装：

- **Windows (x64)**：下载 `ConfigBox.exe` 双击运行，自动在同级生成 `BoxConfig/`。
- **macOS (Apple Silicon `arm64`)**：下载 `ConfigBox-macos-arm64.app.tar.gz` 解压运行 `ConfigBox.app`，同级生成 `BoxConfig/`。
- **Linux (x64)**：下载 `ConfigBox-linux-x64`（`chmod +x` 直接运行，同级生成 `BoxConfig/`）。

## 核心功能

- **配置工作台**：四步引导编排（选策略组 → 选节点 → 配节点 → 最终配置），支持订阅/YAML 导入、规则管理与在线预览。
- **节点池**：支持订阅管理、延迟/下载/出口 IP 测速、域名与 IP 互转、批量标签/重命名/中转绑定与 URI 导入导出。
- **多端同步**：支持加密配对、一次性发送接收与收件箱同步。

## 本地构建

环境要求：Node.js 20+、Go 1.26+、Rust Stable。

```bash
npm install
npm run tauri dev
npx tauri build --no-bundle
```
