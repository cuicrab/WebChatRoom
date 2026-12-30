# 局域网网页聊天室（FastAPI + SQLite）

> 项目总览、界面截图与创作背景见根目录 [中文 README](../README.md) / [English README](../README_EN.md)。本文档侧重部署与接口细节。

支持 **免注册临时身份一键进入**、**扫码加入**、**QID + 密码** 注册/登录（类似 QQ）、**全局唯一昵称**、**可更换头像**；断线自动重连、离线消息自动补发；用户、好友、群与聊天记录均保存在本机 **SQLite**（`data/chat.db`），重启服务后数据仍保留。适合灾后断网等应急场景下的局域网互通。

## 功能概要

| 项目 | 说明 |
|------|------|
| 快速进入 | 登录页「免注册，直接进入」：填个昵称即可加入，留空自动生成「邻居-XXXX」；也可用 QID + 密码注册正式账号 |
| 账号 | QID（4–16 位字母数字）、密码、昵称；昵称全局唯一，可随时修改 |
| 会话 | 登录后写入 HttpOnly Cookie，WebSocket 自动携带 |
| 聊天 | 公共频道、好友私聊、群聊；消息与系统提示写入数据库 |
| 在线 | 同一账号仅保留一条 WebSocket；新连接会顶掉旧连接 |
| 扫码加入 | 启动终端打印局域网地址与二维码；网页登录页/聊天界面提供「扫码加入」弹窗，展示二维码与所有可用地址 |
| 局域网域名 | 自动通过 mDNS 广播 `chat.local`，`http://chat.local:8000` 可直接访问（需安装 `zeroconf`） |
| 断线重连 | WebSocket 断开后按 1s→15s 指数退避自动重连，网络恢复/切回页面时立即重试，也可点「重新连接」手动重连 |
| 离线补发 | 断线时仍可发送，消息暂存浏览器本地队列（刷新不丢），重连后自动补发，服务端按消息 ID 去重 |
| 送达回执 | 消息送达后显示「已送达」，待发显示「发送中…」，被拒绝显示失败原因 |

## 项目结构

```text
聊天室/
├─ main.py           # FastAPI、REST、WebSocket
├─ db.py             # SQLite 初始化与数据访问
├─ data/chat.db      # 数据库文件（首次运行自动创建）
├─ requirements.txt
├─ templates/index.html
└─ static/
   ├─ css/style.css
   └─ js/app.js
```

## 启动

```bash
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000
```

浏览器访问 `http://127.0.0.1:8000`，先 **注册** 再使用，或直接点「免注册，直接进入」。

启动后终端会打印局域网访问地址和二维码：让身边的人连上同一个 Wi‑Fi，用手机扫码（或在网页里点「扫码加入」）即可打开。局域网内其它设备也可使用 `http://<本机IP>:8000` 或 `http://chat.local:8000`（勿用 `127.0.0.1`，那是手机/平板自己本机）。

> `qrcode` 用于生成二维码，`zeroconf` 用于 mDNS 广播 `chat.local`。两者缺失时服务仍可正常运行，只是无法显示二维码或使用 `chat.local` 域名，网页会给出提示；重新执行 `pip install -r requirements.txt` 安装后重启即可。

国内网络安装较慢时可以使用镜像：

```bash
pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
```

### 其它设备打不开 8000 时排查

1. **必须用 `0.0.0.0` 监听**  
   若用命令行启动，请写全：  
   `uvicorn main:app --host 0.0.0.0 --port 8000`  
   只写 `uvicorn main:app` 时，默认是 `127.0.0.1`，**只有本机能访问**，其它设备一定连不上。

2. **Windows 防火墙**  
   首次允许 Python 入站，或在 **管理员** PowerShell 执行（按需改端口）：  
   `netsh advfirewall firewall add rule name="ChatPort8000" dir=in action=allow protocol=TCP localport=8000`

3. **同一局域网**  
   手机/电脑需连同一 Wi‑Fi（或同网段）；用 `ipconfig` 看本机 **IPv4**，手机浏览器输入 `http://该IPv4:8000`。

4. **公共 Wi‑Fi / 访客网络**  
   部分路由器禁止设备互访（AP 隔离），换到家用路由或关闭隔离后再试。

## API 摘要

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/guest` | JSON: `display_name`（可选，留空自动生成「邻居-XXXX」）；创建临时身份并下发 Cookie |
| POST | `/api/register` | JSON: `qid`, `password`, `display_name`；成功后登录并下发 Cookie |
| POST | `/api/login` | JSON: `qid`, `password` |
| POST | `/api/logout` | 清除会话 |
| GET | `/api/me` | 当前用户（需登录） |
| PATCH | `/api/me` | JSON: `display_name` 与/或 `avatar`（base64 图片，勿过大） |
| GET | `/api/join-info` | 返回局域网访问地址列表、`chat.local` 域名及对应二维码 SVG |

WebSocket：`/ws`（需已登录，依赖 Cookie）。聊天消息可携带可选字段 `cid`（客户端消息 ID），服务端会在回显消息与错误响应中原样带回，用于送达回执与断线补发去重。

## 说明

- 头像以 base64 存于数据库，建议选择 **200KB 以内** 小图。
- 私聊/群聊内容不会写入公共频道历史。
- 临时身份没有密码，仅凭当前设备会话有效；清除浏览器网站数据后会丢失，需要重新进入。
- 删除 `data/chat.db` 可清空全部本地数据。

## 更新日志

见仓库根目录的 [CHANGELOG.md](../CHANGELOG.md)。

## 打包与发布

- **单文件可执行程序**：安装 `pyinstaller` 后在 `聊天室` 目录执行 `pyinstaller WebChatRoom.spec`，产物在 `dist/`（Windows 为 `WebChatRoom.exe`）。打包版运行后在可执行文件同目录创建 `data/chat.db`，启动会自动打开默认浏览器（设置环境变量 `NO_BROWSER=1` 可关闭）。
- **手机 PWA**：`static/manifest.webmanifest`、`static/sw.js` 与 `static/icons/` 提供「添加到主屏幕」支持，Android Chrome / iOS Safari 可将页面安装为独立窗口应用。
- **自动发布**：推送 `v*` 标签会触发 `.github/workflows/release.yml`，在 Windows / Linux / macOS（x64、arm64）上原生构建并把压缩包附加到 GitHub Release。
