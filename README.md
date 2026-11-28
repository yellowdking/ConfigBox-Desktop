# ConfigBox Desktop

跨平台 Clash / Mihomo 配置工作台（Windows / macOS / Linux）。

## 单文件免安装直开

前往 [Releases](https://github.com/yellowdking/ConfigBox-Desktop/releases) 下载对应平台程序，**无需安装**：

- **Windows (x64)**：下载 `ConfigBox.exe` 放到任意目录双击直接运行，自动在当前目录生成 `BoxConfig/` 配置文件夹（无需安装、不写注册表垃圾，拷走 `ConfigBox.exe` + `BoxConfig` 即完整迁移）。
- **macOS**：下载 `ConfigBox-macos-arm64.app.tar.gz`（Apple Silicon）或 `ConfigBox-macos-x64.app.tar.gz`（Intel），解压后双击 `ConfigBox.app` 运行，同级自动生成 `BoxConfig/`。
- **Linux (x64)**：下载 `ConfigBox-linux-x64`（`chmod +x` 后直接运行，同级自动生成 `BoxConfig/`）。

## 核心特性

- **三栏零弹窗工作台**：左栏全局池与配置池、中栏高密度虚拟表格与双栏穿梭框、右栏实时 YAML 与逐行变更对比（Diff），支持全局 `Ctrl+Z` / `Ctrl+Y` 撤销重做与 `Ctrl+V` 智能粘贴导入。
- **配置池与全局节点池自由撮合**：跨配置自动去重汇总全局节点池，支持任意基底配置与多个混入源的策略组、分流规则及 `rule-providers` 自动补全撮合，支持节点跨配置拖拽复制与移动。
- **直连中转链与策略组开关**：表格内联绑定/解绑前置中转（`dialer-proxy`），策略组支持独立启用/停用并在编译时自动清理失效引用与自环。
- **系统托盘固定端口订阅**：内置固定端口 HTTP 订阅服务（默认 `127.0.0.1:17890`），提供固定当前激活订阅 `/sub/active.yaml` 与按配置独立订阅路径 `/sub/<id>.yaml`。
- **局域网扫码共享**：开启局域网共享后自动识别局域网与 Tailscale 地址并附带访问口令生成二维码，供手机或局域网设备直接扫码拉取。
- **Mihomo 毫秒级无感热重载**：自动探测本机 Clash Verge Rev / Mihomo Party / FlClash 控制端地址与密钥，保存或按 `Ctrl+S` 即刻推送新配置热重载。
- **防 Fake-IP 纯净 DoH 转 IP**：绕过系统代理与 TUN 虚拟网卡直连 DoH 解析真实 A/AAAA 记录，硬性拦截 `198.18.0.0/15` 等虚拟地址，替换节点域名的同时完整保留 TLS `sni` / `servername` 与 WebSocket `Host`。
- **同级 `BoxConfig` 便携存储与同构备份**：所有配置默认保存在程序所在目录 `BoxConfig/` 下，底层结构与 `.configbox` 备份包同 Android 端保持同构互通。

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Ctrl/Cmd + V` | 全局智能粘贴（节点链接 / Base64 / Clash YAML / 订阅链接） |
| `Ctrl/Cmd + Z` / `Y` | 撤销 / 重做 |
| `Ctrl/Cmd + S` | 推送配置至 Mihomo 热重载 |
| `Ctrl/Cmd + K` | 快捷命令面板 |
| `Ctrl/Cmd + B` | 折叠 / 展开左侧导航栏 |
| `Ctrl/Cmd + \` | 折叠 / 展开右侧 YAML 与对比栏 |

## 本地构建

环境要求：Node.js 20+、Rust Stable、对应系统的 Tauri v2 构建依赖。

```bash
npm install
npm run tauri dev
npx tauri build --no-bundle
```
