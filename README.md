# 小红书爆款内容创作工作台 🔥

一键生成 12 段式小红书爆款内容，并自动发布到小红书创作者平台。

## 功能

- **内容生成** — 选择关键词 → 选标题公式 → 选内容结构 → AI 生成完整小红书笔记
- **标题切换** — 从 10 个爆款标题中随机切换
- **自动封面** — 根据关键词自动生成渐变封面图
- **一键发布** — 自动登录小红书创作者平台 → 上传封面 → 填写标题+正文 → 发布

## 快速开始

```bash
# 1. 安装依赖
cd xhs-tool
npm install

# 2. 设置 DeepSeek API Key
export DEEPSEEK_API_KEY=sk-your-key-here

# 3. 启动
node server.js
```

打开 http://localhost:3000

## 第一次使用

1. 点击右上角「登录小红书」，扫码登录创作者平台
2. 选择关键词，选标题公式和内容结构
3. 点击「生成内容」
4. 点击 🚀 一键发布到小红书

## 项目结构

```
xhs-tool/
├── server.js          # Express 服务 + DeepSeek API
├── publish.js         # Playwright 自动发布引擎
├── start.sh           # 一键启动脚本
├── public/
│   └── index.html     # 前端工作台
└── package.json
```

## 技术栈

- **前端** — 原生 HTML/CSS/JS，深色主题
- **后端** — Node.js + Express + Server-Sent Events
- **AI** — DeepSeek API（内容生成）
- **自动化** — Playwright（浏览器自动化发布）
