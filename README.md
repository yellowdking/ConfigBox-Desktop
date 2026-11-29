# ConfigBox Desktop

跨平台 Clash 配置编辑与本机订阅同步工具（Windows / macOS / Linux），界面与核心流程同 Android 端 ConfigBox 保持一致。

## 单文件免安装直开

前往 [Releases](https://github.com/yellowdking/ConfigBox-Desktop/releases) 下载对应平台程序，**无需安装**：

- **Windows (x64)**：下载 `ConfigBox.exe` 放到任意目录双击直接运行，自动在当前目录生成 `BoxConfig/` 配置文件夹（拷走 `ConfigBox.exe` + `BoxConfig` 即完整迁移）。
- **macOS**：下载 `ConfigBox-macos-arm64.app.tar.gz`（Apple Silicon）或 `ConfigBox-macos-x64.app.tar.gz`（Intel），解压后双击 `ConfigBox.app` 运行，同级自动生成 `BoxConfig/`。
- **Linux (x64)**：下载 `ConfigBox-linux-x64`（`chmod +x` 后直接运行，同级自动生成 `BoxConfig/`）。

## 五大核心模块

- **配置**：支持本地 YAML、订阅链接、粘贴文本、空白配置导入及多配置池自由撮合（基底 + 跨配置混入策略组/规则 + 全局节点池选节点）。
- **节点**：包含「当前节点 · 节点池 · 节点订阅 · 中转绑定」四栏，支持节点并发测速、域名解析真实 IP、多源节点订阅自动归组、跨配置转移与 `dialer-proxy` 前置中转绑定。
- **策略组**：支持新建/编辑策略组、快捷 Emoji 标题、独立启用/停用开关、成员排序及从配置池混入。
- **规则**：支持分流规则搜索、新建/编辑、独立启用/停用开关及按目标策略组从配置池一键批量混入。
- **导出**：内置本机 HTTP 订阅服务（默认 `127.0.0.1:17890`，支持 `/sub/<id>.yaml` 与固定入口 `/sub/active.yaml`），提供一键唤起 Clash 导入、导出 `.yaml` 文件、复制 YAML 与实时预览。

## 本地构建

环境要求：Node.js 20+、Rust Stable、对应系统的 Tauri v2 构建依赖。

```bash
npm install
npm run tauri dev
npx tauri build --no-bundle
```
