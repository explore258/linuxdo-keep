<div align="center">
  <img src="./public/icon/logo.svg" alt="DoKeep Logo" width="88" height="88" />
  <h1>DoKeep (<code>linuxdo-keep</code>)</h1>
  <p><strong>面向 Linux.do 的本地优先离线留档与 AI 智能收藏浏览器扩展</strong></p>
  <p>
    <a href="https://github.com/explore258/linuxdo-keep/actions/workflows/ci.yml">
      <img src="https://github.com/explore258/linuxdo-keep/actions/workflows/ci.yml/badge.svg" alt="CI" />
    </a>
    <a href="https://github.com/explore258/linuxdo-keep/releases">
      <img src="https://img.shields.io/github/v/release/explore258/linuxdo-keep?display_name=tag&color=0d9488" alt="Release" />
    </a>
    <a href="./LICENSE">
      <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" />
    </a>
    <img src="https://img.shields.io/badge/Chrome%20%2F%20Edge-Manifest%20V3-14b8a6" alt="Chrome MV3" />
    <img src="https://img.shields.io/badge/Firefox-MV2-ff7139" alt="Firefox MV2" />
  </p>
  <p>
    <a href="#安装使用">安装使用</a> ·
    <a href="./USER_GUIDE.md">详细使用说明书</a> ·
    <a href="#权限与隐私透明说明">权限与隐私</a> ·
    <a href="./CHANGELOG.md">更新日志</a>
  </p>
</div>

---

**DoKeep** 是一款专为 **Linux.do（及通用 Discourse 社区）** 打造的本地优先浏览器扩展，旨在解决论坛原生书签扁平难找、标题党回看困难、干货藏在楼层以及删帖/深水区失效等痛点。

> **免责声明**：DoKeep 为社区开发者维护的**非官方第三方开源项目**，与 LINUX DO 官方团队无任何隶属或授权关系。请遵守目标社区的使用条款，合理、低频使用数据导入与巡检功能。

## 核心特性

- **极简无感注入与手机端单向增量同步**：Content Script 不打包 React/UI 框架（生产构建约 20 KiB，分页解析和限速由后台复用），在帖子各楼层原生操作栏注入轻量 `☆ 收藏` 按钮（支持取消收藏与撤销）；同时支持**自动识别账号全量导入历史书签**（映射真实板块名、同步手机书签备注至个人批注、慢速分批补抓完整离线快照、404/403 自动兜底）与**访问 Linux.do 低频顺风车单向增量同步**（默认 24h 冷却、置顶安全早停、删后防复活、Cloudflare/429 自动熔断）。
- **冷热分表 + gzip 离线快照**：热表存储轻量元数据（5,000 条记录毫秒级响应），冷表通过浏览器原生 `CompressionStream('gzip')` 压缩纯 Markdown 正文（自动剥离点赞反应区、楼层按钮与签名小尾巴，过滤 Base64 大图），即便原帖 404/无权限依然可离线精读。
- **在线高清图片渲染与灯箱**：自动解包 Discourse Lightbox 高清原图并补全相对路径，支持防盗链与站内登录态自动代理兜底、点击全屏灯箱放大及一键「显图 / 无图」极速模式切换，且不增加额外本地磁盘占用。
- **幕后 AI 分类与全量分类/标签治理**：兼容任意 OpenAI 接口（OpenAI / DeepSeek / Qwen / GLM / Gemini / OpenRouter / 中转站 / 本地 Ollama）。自动注入现有目录树、分类说明与高频标签，支持「开放复用 / 严格标签库」双模式与大小写自动归一化；低置信度或新建分类建议进入 **AI 审核台**（大屏支持一键批量采纳 / 仅采纳已有分类），并内置 **分类管理（重命名 / 拖拽排序 / 24 款极简图标 / 合并与迁移 / 分类说明）** 与 **标签管理（重命名 / 合并 / 清理低频）**；不配置大模型也可作为纯本地离线收藏库正常使用。
- **隐私板块防线 + 本地前置规则**：命中高权限/隐私板块自动执行「跳过 AI / 仅发标题绝不发正文 / 改走本机 Ollama」；支持按原板块与标题正则零 Token 预分类。
- **侧边栏快查 + 沉浸式三栏大屏精读**：提供 Chrome/Edge 原生侧边栏（横向分类渐隐滚轮滚动）、全库 `Alt+K` 命令面板、中英双语 + 个人批注 + 快照全文搜索、**16px/46em 黄金精读排版（2px 阅读进度条 / `F` 专注模式 / 长文按需目录 / `J/K/S/R/O` 键盘流 / 个人批注）**、**未读待看防跳动自动已读**、**显隐式多选批量操作**、**原地 3 秒撤销与定时自动清理回收站**、以及内置「使用帮助」的页内设置弹窗，原生适配四级层次浅色 / 深色主题。
- **无服务器多端同步与开放导出**：支持 WebDAV 与 GitHub 私有 Gist 双向同步（同步保留自定义分类图标与排序），以及 JSON（强制剔除全部 API Key 与同步密码）、Excel CSV、Obsidian Markdown 导出（均包含个人批注）。

## 界面预览

### 独立三栏大屏精读页（四级深色层次 · 个人批注 · 长文目录 · 高清离线快照）

![DoKeep 独立三栏大屏精读页](./docs/screenshots/fullpage.png)

### 贴内双向收藏 & 页内管理中心

| 贴内一键收藏 / 取消收藏与轻提示 | 页内管理中心：分类管理、自定义图标与排序 |
| :---: | :---: |
| ![贴内一键收藏效果](./docs/screenshots/inpage.png) | ![页内管理中心](./docs/screenshots/settings.png) |

### Chrome / Edge 原生侧边栏快查

<p align="center">
  <img src="./docs/screenshots/sidepanel.png" alt="DoKeep 侧边栏快查视图" width="380" />
</p>

## 安装使用

### 方式一：直接下载安装包（推荐普通用户）

无需安装 Node.js 开发环境：

1. 前往 [**GitHub Releases**](https://github.com/explore258/linuxdo-keep/releases/latest) 下载对应浏览器的 `.zip` 压缩包：
   - Chrome / Edge：`linuxdo-keep-x.y.z-chrome.zip`
   - Firefox：`linuxdo-keep-x.y.z-firefox.zip`
2. **Chrome / Edge 加载步骤**：
   - 将下载的 `.zip` 解压到本地固定目录；
   - 打开 `chrome://extensions/`（或 `edge://extensions/`），开启右上角「开发者模式」；
   - 点击「加载已解压的扩展程序」，选择解压后的目录即可使用。
3. **Firefox 加载步骤**：
   - 打开 `about:debugging#/runtime/this-firefox` → 点击「临时载入附加组件」→ 选择解压目录中的 `manifest.json`（或 `.zip` 包）。

### 方式二：从源码本地构建（开发者）

前置要求：Node.js `>= 22`、pnpm `>= 10`。

```bash
git clone https://github.com/explore258/linuxdo-keep.git
cd linuxdo-keep

# 安装依赖
pnpm install

# 启动热更新开发
pnpm dev

# 生产打包（Chrome/Edge MV3 与 Firefox MV2）
pnpm build
pnpm build:firefox

# 打包发布用 zip 压缩包
pnpm zip
pnpm zip:firefox
```

构建完成后，在浏览器扩展管理页加载 `.output/chrome-mv3`（或 `.output/firefox-mv2/manifest.json`）即可。

> 更多关于大模型配置、隐私板块策略、导入历史书签与 WebDAV/Gist 同步的图文指南，请阅读 [详细使用说明书 (USER_GUIDE.md)](./USER_GUIDE.md)。

## 权限与隐私透明说明

DoKeep 坚持 **Local-First（本地优先）** 与 **零遥测** 原则：不含任何统计分析代码，不设自建后端服务器，所有收藏数据与密钥均保存在你的本机浏览器中。

| 扩展权限 | 用途说明 |
| :--- | :--- |
| `storage` | 在本地保存你的模型配置、隐私策略、前置规则与同步设置 |
| `sidePanel` | 提供 Chrome / Edge 原生侧边栏快查体验 |
| `unlimitedStorage` | 防止收藏数千篇离线 Markdown 快照时触碰默认存储配额上限 |
| `https://linux.do/*` | 注入贴内 `☆ 收藏` 按钮、提取纯净正文、复用登录态导入历史书签与图片代理兜底 |
| `http://localhost/*`、`http://127.0.0.1/*` | 允许隐私模式下直接请求你本机运行的 Ollama 等本地大模型接口 |
| 可选主机权限 (`optional_host_permissions`) | 仅在你主动配置第三方 LLM API、WebDAV 或 GitHub Gist 同步时用于发起对应请求 |

- **密钥强制脱敏**：无论导出 JSON 备份还是执行 WebDAV / GitHub 私有 Gist 同步，系统均会强制置空 `apiKey`、`webdavPassword` 与 `gistToken`，杜绝密钥意外泄露。

## 开发与质量门禁

```bash
pnpm typecheck      # TypeScript 严格类型检查
pnpm lint           # Biome 代码规范与格式校验
pnpm test           # L1 单元 + L2 集成 (MSW / Dexie) + L3 React 组件测试
pnpm test:coverage  # 输出核心 src/core/ 模块测试覆盖率报告
pnpm test:e2e       # 构建真实 MV3 扩展并运行 Playwright Chrome 端到端测试
pnpm check          # 全量质量门禁串联验收
```

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源，欢迎提 Issue、PR 与交流改进建议。
