# ConfigBox Desktop

跨平台 Clash 配置编辑与本机订阅同步工具（Windows / macOS / Linux）。

## 单文件免安装直开

前往 [Releases](https://github.com/yellowdking/ConfigBox-Desktop/releases) 下载对应平台程序，无需安装：

- **Windows (x64)**：下载 `ConfigBox.exe` 放到任意目录双击运行，自动在同级生成 `BoxConfig/` 配置目录（拷走 `ConfigBox.exe` + `BoxConfig` 即完整迁移）。
- **macOS**：下载 `ConfigBox-macos-arm64.app.tar.gz`（Apple Silicon）或 `ConfigBox-macos-x64.app.tar.gz`（Intel），解压运行 `ConfigBox.app`，同级生成 `BoxConfig/`。
- **Linux (x64)**：下载 `ConfigBox-linux-x64`（`chmod +x` 直接运行，同级生成 `BoxConfig/`）。

## 核心功能

- **配置**：支持本地 YAML、订阅链接、粘贴文本、空白配置导入，支持基础配置编辑、订阅流量与到期展示及多配置池撮合。
- **节点**：包含「当前节点 · 节点池 · 节点订阅 · 中转绑定」四栏，支持延迟/下载/出口 IP 测速、域名与 IP 双向转换、多选批量操作、链接导入/导出及中转绑定。
- **策略组**：支持 `select` / `url-test` / `fallback` / `load-balance` / `smart`，支持独立启停、排序与配置池混入。
- **规则**：支持筛选、多选批量启停/改策略/删除、失效目标提示及配置池批量混入。
- **导出**：内置本机订阅服务（支持 `/sub/<id>.yaml` 与 `/sub/active.yaml`），支持一键导入 Clash、导出 `.yaml` 文件与预览。

## 本地构建

环境要求：Node.js 20+、Go 1.26+、Rust Stable 及对应系统 Tauri v2 依赖。

```bash
npm install
npm run tauri dev
npx tauri build --no-bundle
```
