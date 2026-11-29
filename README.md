# ConfigBox Desktop

跨平台 Clash 配置编辑与本机订阅同步工具（Windows / macOS / Linux）。

## 单文件免安装直开

前往 [Releases](https://github.com/yellowdking/ConfigBox-Desktop/releases) 下载对应平台程序，无需安装：

- **Windows (x64)**：下载 `ConfigBox.exe` 放到任意目录双击运行，自动在同级生成 `BoxConfig/` 配置目录（拷走 `ConfigBox.exe` + `BoxConfig` 即完整迁移）。
- **macOS**：下载 `ConfigBox-macos-arm64.app.tar.gz`（Apple Silicon）或 `ConfigBox-macos-x64.app.tar.gz`（Intel），解压运行 `ConfigBox.app`，同级生成 `BoxConfig/`。
- **Linux (x64)**：下载 `ConfigBox-linux-x64`（`chmod +x` 直接运行，同级生成 `BoxConfig/`）。

## 核心功能

- **配置**：支持本地 YAML、订阅链接、粘贴文本、空白配置导入及多配置池撮合（基底 + 跨配置混入策略组/规则 + 全局节点池选节点）。
- **节点**：包含「当前节点 · 节点池 · 节点订阅 · 中转绑定」四栏，支持真连接延迟、下载速率与出口 IP 测速（支持实时停止、按延迟/速率排序、超时清理、连通快选）、域名转 IP 与一键恢复原域名、多源节点订阅与 `dialer-proxy` 中转绑定。
- **策略组**：支持新建/编辑策略组、快捷 Emoji、独立启用/停用开关、成员排序及从配置池混入。
- **规则**：支持分流规则搜索、新建/编辑、独立启用/停用开关及按目标策略组从配置池批量混入。
- **导出**：内置本机 HTTP 订阅服务（默认 `127.0.0.1:17890`，支持 `/sub/<id>.yaml` 与固定入口 `/sub/active.yaml`），支持一键导入 Clash、导出 `.yaml` 文件、复制 YAML 与预览。

## 本地构建

环境要求：Node.js 20+、Go 1.26+、Rust Stable 及对应系统 Tauri v2 依赖。

```bash
npm install
npm run tauri dev
npx tauri build --no-bundle
```
