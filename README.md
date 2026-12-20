# 找飞机头 · 双人同步联机版

> *061和ytr的高中生活罢了......*

基于 **Node.js 零外部依赖**（原生 HTTP + RFC 6455 WebSocket）开发的实时双人对战 Web 游戏，支持手机与桌面浏览器直接打开联机游玩。

## 核心玩法与功能

- **同房间码同步进房（必填不重名称呼）**：两位好友各自填写必填称呼（同一房间内不可重名），输入相同的 6 位房间码（或打开邀请链接 `?room=XXXXXX` 预填房间码）即可自动进入同一房间（不设随机建房）。
- **1 分钟（60 秒）同时布阵**：双方各自隐藏摆放 3 架 10 格飞机，可提前完成就绪；60 秒超时后由服务端自动随机补齐。
- **1 分钟交替进攻**：每回合 60 秒思考倒计时，超时自动跳过本回合（不随机乱炸、不判负）；击毁机头不暴露机身，直至 3 架全部击毁后公开完整复盘与克制胜利动效。
- **推理辅助与实时互动**：敌方棋盘支持桌面**鼠标右键标记 `O`** / 移动端工具栏切换标记（仅本地可见）；联机房内支持 **50 字以内文字聊天**与 **7 款内置手绘纸飞机表情包**（`你好` / `纳尼` / `得意` / `伤心` / `害羞` / `思考` / `生气`，存放于 `public/stickers/`）；支持断线自动重连与再来一局。
- **单人练习模式**：内置单一平衡难度推理 AI（同样配备 1 分钟布阵与 1 分钟回合计时），离线也可随时练习。

---

## 本地运行与测试

环境要求：`Node.js >= 18.0.0`（无需 `npm install`，零第三方依赖）。

```bash
# 运行全部单元测试与联机集成测试
npm test

# 启动本地服务（默认监听 0.0.0.0:3000，支持 PORT / HOST 环境变量）
npm start
```

启动后访问 `http://localhost:3000`（同一局域网设备可直接访问终端输出的局域网地址）。健康检查接口：`GET /health`。

---

## 一键云端部署（GitHub -> 云平台）

> 提示：房间状态保存在单实例内存中，云平台保持 **1 个实例**（`numInstances: 1`）即可稳定支持 WebSocket 实时对战与断线重连。

### 方式一：Render（推荐，内置 `render.yaml` Blueprint）

1. 在 GitHub 创建一个新仓库，将本仓库代码推送到 `main` 分支：
   ```bash
   git remote add origin https://github.com/<你的用户名>/<仓库名>.git
   git push -u origin main
   ```
2. 登录 [Render](https://render.com/)，点击 **New +** -> **Blueprint**（或 **Web Service**）。
3. 授权并选择你的 GitHub 仓库：
   - **Blueprint 方式**：自动读取仓库根目录 `render.yaml`（`runtime: node`、`buildCommand: node --version`、`startCommand: npm start`、`healthCheckPath: /health`、`numInstances: 1`），点击 **Apply** 即可完成部署。
   - **手动 Web Service 方式**：Runtime 选 `Node`，Build Command 填 `node --version`，Start Command 填 `npm start`，Health Check Path 填 `/health`，实例数保持 `1`。
4. 等待部署变绿后，直接把生成的 `https://<service>.onrender.com` 链接发给好友即可联机。
   > 注：Render 免费版闲置 15 分钟后会休眠，首次打开唤醒约需 30–50 秒。

### 方式二：Zeabur

1. 将本仓库推送至 GitHub（同上）。
2. 登录 [Zeabur](https://zeabur.com/)，点击 **Create Project** -> **Deploy New Service** -> **Git**。
3. 选择你的 GitHub 仓库，Zeabur 会自动识别 `package.json` 中的 `npm start` 与 Node.js 环境并完成构建。
4. 在服务的 **Networking / Domains** 页面生成一个免费 `*.zeabur.app` 域名（自动支持 HTTPS 与 `wss://` WebSocket），打开链接即可与好友联机。
