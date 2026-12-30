# 局域网聊天室 · WebChatRoom

简体中文 | [English](README_EN.md)

一个基于 Web 与 Python 的**局域网网页聊天室**：身边的人都连在同一个 Wi‑Fi（或同一个局域网）时，无需安装 App、无需外网，打开浏览器就能互相聊天。支持公共频道、好友私聊、群聊，聊天记录保存在本机 SQLite 数据库中；并提供**免注册一键进入**、**扫码加入**、**断线自动重连**与**离线消息补发**，为断网、灾害等应急场景下的身边互通而设计。

> **快速下载**：在 [Releases](https://github.com/cuicrab/WebChatRoom/releases) 页面下载对应系统的独立可执行文件（Windows / Linux / macOS），解压即可运行，无需安装 Python；Android / iOS 用手机浏览器扫码访问并「添加到主屏幕」即可使用。

![登录页](docs/screenshots/01-login.jpg)

---

## 目录

- [创作初衷与适用场景](#创作初衷与适用场景)
- [界面截图](#界面截图)
- [功能特性](#功能特性)
- [技术构成](#技术构成)
- [项目结构](#项目结构)
- [下载安装（发布版）](#下载安装发布版)
- [从源码运行](#从源码运行)
- [使用指南](#使用指南)
- [应急使用建议](#应急使用建议)
- [API 与 WebSocket 协议](#api-与-websocket-协议)
- [常见问题](#常见问题)
- [更新日志与许可](#更新日志与许可)

---

## 创作初衷与适用场景

这个项目最初的设想是：**当遇到地震等突发情况、公网中断时，被困或身边的邻居仍可能处在同一个局域网内**（同一路由器、同一手机热点，或一台仍有电的电脑所开的热点）。此时公网社交软件可能无法使用，而局域网内的设备之间依然可以通信。

因此整个项目围绕几个朴素的目标设计：

| 设计目标 | 对应做法 |
|---|---|
| **零门槛加入** | 免注册临时身份，填个昵称就能进；也支持 QID + 密码注册正式账号 |
| **不用记地址** | 启动即在终端和网页展示二维码，手机扫一扫直接打开；自动广播 `chat.local` 域名 |
| **不依赖外网** | 不引用任何 CDN，样式、脚本、二维码、mDNS 全部本地生成 |
| **弱网/断线不丢消息** | WebSocket 自动重连、本地待发队列、服务端按消息 ID 去重、送达回执 |
| **数据留在本地** | 所有用户、好友、群聊与消息都保存在本机 `data/chat.db`，可随时备份与迁移 |

除应急场景外，它同样适合家庭内部、宿舍、小型办公室、培训教室等**无外网或不便使用外网**的局域网环境。

---

## 界面截图

### 1. 登录页与免注册入口

顶部直接填写昵称即可「免注册，直接进入」；下方保留 QID + 密码登录 / 注册，底部提供「扫码加入」入口。

![登录页](docs/screenshots/01-login.jpg)

### 2. 扫码加入

点击「扫码加入」后弹出二维码与所有可用的局域网地址（局域网 IP 与 `chat.local` 域名），点击地址可切换二维码。服务启动时终端同样会打印地址与二维码。

![扫码加入](docs/screenshots/02-join-qr.jpg)

### 3. 公共频道

所有在线用户可见的公共频道：多人在线状态、消息气泡、发送者 QID 与昵称、送达回执（「已送达」）。

![公共频道](docs/screenshots/03-public-chat.jpg)

### 4. 群聊

可创建群聊并把好友拉进群，群成员之间的消息仅群内可见，系统会提示谁邀请了谁入群。

![群聊](docs/screenshots/04-group-chat.jpg)

### 5. 好友私聊

互加好友后即可私聊，消息仅双方可见，并显示对方是否在线。

![私聊](docs/screenshots/05-private-chat.jpg)

### 6. 断线重连与离线待发

连接断开时输入框仍可使用，消息进入本地待发队列并显示「发送中…」；状态栏显示重连倒计时，也可点击「重新连接」；连接恢复后自动补发并显示「已送达」。

![断线重连与离线待发](docs/screenshots/06-offline-pending.jpg)

### 7. 黑夜主题

内置「清新 / 黑夜」两套主题，可随时切换并记住偏好。

![黑夜主题](docs/screenshots/07-dark-theme.jpg)

---

## 功能特性

### 账号与会话

- **免注册临时身份**：填写昵称（或留空自动生成「邻居-XXXX」）即可进入，无需密码；临时身份保存在当前设备的会话 Cookie 中，界面显示为「临时身份」，系统提示中不显示随机 QID。
- **正式账号**：QID（4–16 位字母或数字）+ 密码（至少 6 位）+ 全局唯一昵称（最多 20 字），可随时修改昵称与头像。
- **密码安全**：密码使用 PBKDF2‑HMAC‑SHA256（20 万次迭代、随机盐）哈希后存储，不保存明文。
- **会话**：登录成功后写入 HttpOnly Cookie，WebSocket 自动携带，有效期 14 天。

### 聊天

| 功能 | 说明 |
|---|---|
| 公共频道 | 所有用户可见，历史消息保存在数据库，接入时显示最近 200 条 |
| 好友私聊 | 通过昵称或 QID 添加好友，仅双方可见，仅好友之间可私聊 |
| 群聊 | 创建群并邀请好友加入；成员可退出，群主自动转移，最后一人退出后群被清理 |
| 附件 | 支持图片、PDF、TXT、Markdown、ZIP，单个文件最大 2MB，以 base64 随消息发送与存储 |
| 在线状态 | 同一账号仅保留一条 WebSocket 连接，新连接会顶掉旧连接（旧窗口不会自动重连，避免互相顶号） |
| 系统提示 | 加入/离开聊天室、邀请入群等事件以系统消息形式展示并写入数据库 |

### 应急友好特性

- **扫码加入**：终端启动横幅打印局域网地址与 ASCII 二维码；网页「扫码加入」弹窗展示 SVG 二维码和全部可用地址（局域网 IP、`chat.local`）。
- **mDNS 局域网域名**：自动广播 `chat.local`，局域网内设备可用 `http://chat.local:8000` 访问，DHCP 更换 IP 后地址依然有效。
- **断线自动重连**：按 1s → 2s → 4s → 8s → 15s 的指数退避自动重连；网络恢复（`online` 事件）或切回页面时立即重试；也可手动点击「重新连接」。
- **离线消息队列**：断线时仍可发送文字或附件，消息保存在浏览器 `localStorage`（刷新页面不丢失），重连后自动补发；服务端对 10 分钟内相同 `cid` 的消息去重，避免重复发送产生重复消息。
- **送达回执**：服务器确认后显示「已送达」；待发显示「发送中…」；被拒绝时显示具体失败原因。

### 界面

- 单页应用，原生 JavaScript 实现，无构建步骤、无外部 CDN 依赖。
- 「清新 / 黑夜」双主题，偏好保存在 `localStorage`。
- 响应式布局，手机、平板、桌面浏览器均可使用。
- 支持 **PWA**：Android Chrome / iOS Safari 可「添加到主屏幕」，像 App 一样从桌面图标打开；Service Worker 缓存页面外壳，断网时仍能打开界面。

---

## 技术构成

```text
┌──────────────────────────────┐        ┌──────────────────────────────┐
│  浏览器（手机 / 平板 / 电脑）  │        │         FastAPI 服务          │
│  index.html + app.js + css   │  HTTP  │  REST 接口 + 静态资源 + 页面   │
│  • WebSocket 客户端与重连      │◄──────►│  • /api/guest /api/register   │
│  • localStorage 待发队列       │   WS   │  • /api/join-info /api/me …   │
│  • 扫码弹窗 / 主题切换         │◄──────►│  ChatManager（在线连接、广播）  │
└──────────────────────────────┘        │  qrcode（二维码）              │
            ▲                            │  zeroconf（mDNS chat.local）   │
            │ 扫码 / http://chat.local   └──────────────┬───────────────┘
            └───────────────────────────────────────────┤
                                                         ▼
                                              SQLite：data/chat.db
```

| 层次 | 技术选型 | 说明 |
|---|---|---|
| 后端框架 | **FastAPI** + **Uvicorn** | REST 接口、WebSocket 端点、Jinja2 模板渲染 |
| 实时通信 | **WebSocket**（JSON 消息） | 公共频道广播、私聊/群聊定向推送、历史记录查询 |
| 数据存储 | **SQLite**（Python 标准库 `sqlite3`） | 单文件数据库 `data/chat.db`，首次运行自动建表 |
| 密码安全 | Python `hashlib.pbkdf2_hmac` | PBKDF2‑HMAC‑SHA256，随机 16 字节盐，20 万次迭代 |
| 二维码 | **qrcode**（纯 Python，SVG 输出） | 服务端本地生成二维码，无需联网 |
| 局域网发现 | **zeroconf**（mDNS/DNS‑SD） | 广播 `chat.local` 与 `_http._tcp` 服务；依赖 `ifaddr` 枚举本机网卡地址 |
| 前端 | 原生 **JavaScript** + CSS 变量主题 | 无框架、无打包、无 CDN；Jinja2 单页模板 |
| 离线队列 | 浏览器 `localStorage` | 待发消息与主题偏好持久化 |

### 数据库表

| 表 | 主要字段 | 用途 |
|---|---|---|
| `users` | `id`, `qid`, `password_hash`, `password_salt`, `display_name`, `avatar`, `created_at`, `is_guest` | 用户与临时身份；昵称与 QID 全局唯一 |
| `sessions` | `token`, `user_id`, `expires_at` | 登录会话（Cookie） |
| `friendships` | `user_low`, `user_high`, `created_at` | 好友关系（无向，小 ID 在前） |
| `chat_groups` | `id`, `name`, `owner_id`, `created_at` | 群聊 |
| `group_members` | `group_id`, `user_id` | 群成员 |
| `messages` | `id`, `scope`, `group_id`, `dm_low`, `dm_high`, `sender_id`, `body`, `msg_kind`, `created_at` | 公共/私聊/群聊消息与系统提示；附件以 JSON 形式存于 `body` |

> 从旧版本升级时，服务启动会自动检测并为 `users` 表补充 `is_guest` 列，无需手动迁移。

---

## 项目结构

```text
WebChatRoom/
├─ README.md                    # 中文说明（本文档）
├─ README_EN.md                 # English README
├─ CHANGELOG.md                 # 更新日志
├─ .gitignore
├─ .github/
│  └─ workflows/release.yml     # 打 tag 自动构建各平台可执行文件并发布 Release
├─ docs/
│  └─ screenshots/              # README 使用的界面截图
└─ 聊天室/
   ├─ main.py                   # FastAPI 应用：REST、WebSocket、二维码、mDNS
   ├─ db.py                     # SQLite 建表与数据访问
   ├─ requirements.txt
   ├─ WebChatRoom.spec          # PyInstaller 打包配置
   ├─ data/chat.db              # 数据库文件（首次运行自动创建，已加入 .gitignore）
   ├─ templates/index.html      # 单页前端模板
   └─ static/
      ├─ css/style.css          # 样式与双主题
      ├─ js/app.js              # 前端逻辑：聊天、重连、离线队列等
      ├─ manifest.webmanifest   # PWA 清单
      ├─ sw.js                  # Service Worker（页面外壳缓存）
      └─ icons/                 # PWA / 主屏幕图标
```

---

## 下载安装（发布版）

不想安装 Python 环境时，直接到 GitHub [Releases](https://github.com/cuicrab/WebChatRoom/releases) 页面下载对应系统的压缩包：

| 系统 | 发布文件 | 运行方式 |
|---|---|---|
| Windows（x64） | `WebChatRoom-windows-x64.zip` | 解压后双击 `WebChatRoom.exe` |
| Linux（x64） | `WebChatRoom-linux-x64.tar.gz` | 解压后执行 `chmod +x WebChatRoom && ./WebChatRoom` |
| macOS（Intel） | `WebChatRoom-macos-x64.tar.gz` | 解压后终端执行 `./WebChatRoom` |
| macOS（Apple Silicon） | `WebChatRoom-macos-arm64.tar.gz` | 解压后终端执行 `./WebChatRoom` |

发布版是**单文件可执行程序**，已内置 Python 运行时与全部依赖：

- 运行后会在终端打印局域网地址和二维码，并**自动打开默认浏览器**访问本机页面（设置环境变量 `NO_BROWSER=1` 可关闭自动打开）。
- 数据库保存在可执行文件同目录的 `data/chat.db`，复制该文件即可备份或迁移到另一台机器继续使用。
- 程序监听 `0.0.0.0:8000`，局域网内其它设备连接同一 Wi‑Fi 后扫码或输入打印出的地址即可加入。
- Windows 首次运行如出现「Windows 已保护你的电脑」（SmartScreen），点击「更多信息」→「仍要运行」。
- macOS 首次运行如提示无法验证开发者：右键点击 `WebChatRoom` 选择「打开」，或在终端执行 `xattr -d com.apple.quarantine WebChatRoom`（如提示无权限再加 `chmod +x WebChatRoom`）。
- 部分 Linux 发行版上如遇权限不足，先执行 `chmod +x WebChatRoom`；GLIBC 版本过旧（如 CentOS 7）时建议改用下方「从源码运行」。

### 手机使用（Android / iOS）

聊天室客户端是一个网页，**手机端无需安装安装包**：

1. 让手机与主机连接同一个 Wi‑Fi，用相机或浏览器扫描主机上的二维码（或手动输入 `http://<主机IP>:8000` / `http://chat.local:8000`）。
2. 打开页面后可直接「免注册，直接进入」开始聊天。
3. 想让它像 App 一样常驻桌面：**Android Chrome** 点击右上角菜单 →「添加到主屏幕 / 安装应用」；**iOS Safari** 点击底部「分享」→「添加到主屏幕」。之后从桌面图标即可独立窗口打开。

---

## 从源码运行

### 环境要求

- Python 3.9 及以上
- 依赖见 `聊天室/requirements.txt`：`fastapi`、`uvicorn[standard]`、`jinja2`、`qrcode`、`zeroconf`

### 安装与启动

```bash
cd 聊天室
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000
```

> 国内网络安装较慢时可以使用镜像：
>
> ```bash
> pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
> ```

也可以直接运行 `python main.py`，默认监听 `0.0.0.0:8000`。

启动后终端会打印局域网访问地址与二维码，例如：

```text
========================================================
局域网聊天室已启动，身边的人连同一 Wi-Fi 后访问：
  http://192.168.1.10:8000
  http://chat.local:8000
  本机访问：http://127.0.0.1:8000
  网页内也有「扫码加入」二维码，可直接让手机扫码打开
========================================================
（终端二维码）
```

### 访问

- **本机**：`http://127.0.0.1:8000`
- **局域网内其它设备**：让对方的手机/电脑连上同一个 Wi‑Fi，扫描终端或网页里的二维码，或在浏览器输入上面打印的 `http://<本机IP>:8000` / `http://chat.local:8000`
- 注意：不要让对方输入 `127.0.0.1`，那指的是对方自己的设备

### 关于可选依赖

- `qrcode`：用于生成二维码。未安装时服务仍可正常运行，只是网页「扫码加入」提示无法显示二维码，可手动输入地址加入。
- `zeroconf`：用于 mDNS 广播 `chat.local`。未安装时服务仍可正常运行，只是无法使用 `chat.local` 域名，不影响 IP 地址访问。

---

## 使用指南

1. **加入**：打开首页后，直接填个昵称点「免注册，直接进入」；或使用 QID + 密码注册正式账号后登录。
2. **聊天**：默认进入公共频道，输入消息按 Enter 发送（Shift+Enter 换行），点击左下角 `+` 可发送图片或文件（最大 2MB）。
3. **加好友**：在左侧「好友」栏输入对方昵称或 QID 点击添加，好友在线时会显示绿点，点击好友即可私聊。
4. **建群**：在「群聊」栏输入群名称创建群，进入群聊后在顶部选择好友并点击「邀请」。
5. **修改资料**：左侧资料卡可修改昵称、更换头像（图片建议 200KB 以内），点击「保存资料」生效。
6. **断线**：网络或服务短暂中断时无需刷新页面，顶部状态栏会显示重连倒计时，恢复后自动补发待发消息；也可点「重新连接」立即重连。
7. **数据位置**：所有数据保存在 `聊天室/data/chat.db`，备份该文件即可备份全部数据；删除该文件可清空全部本地数据。

---

## 应急使用建议

结合项目的用途，在真正需要它的时候可以参考：

- **准备一台“房主”设备**：例如仍有电的笔记本电脑、充电宝供电的手机或带电池的路由器；用手机热点或离线路由器让身边的人连入同一网络。
- **启动并展示二维码**：房主启动服务后，打开网页点击「扫码加入」，把屏幕或终端里的二维码给大家扫；也可直接口头告诉大家 `http://<本机IP>:8000`。
- **优先使用公共频道广播**：公共频道所有人都能看到，适合发布集合点、物资点、安全情况等公共信息。
- **按楼栋/小组建群**：用群聊协调具体的送水、药品、寻人等信息，减少公共频道刷屏；私聊用于点对点沟通。
- **保持消息可追溯**：所有消息写入本地数据库，事后可随时回看；定期复制 `data/chat.db` 到 U 盘或另一台设备作为备份。
- **遇到问题先看常见问题**：确认监听 `0.0.0.0`、防火墙放行端口、路由器未开启 AP 隔离。

---

## API 与 WebSocket 协议

### REST 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/` | 单页前端 |
| POST | `/api/guest` | 创建临时身份并登录；JSON：`display_name`（可选） |
| POST | `/api/register` | 注册并登录；JSON：`qid`, `password`, `display_name` |
| POST | `/api/login` | 登录；JSON：`qid`, `password` |
| POST | `/api/logout` | 退出登录并清除会话 |
| GET | `/api/me` | 当前用户信息（需登录） |
| PATCH | `/api/me` | 修改昵称与/或头像；JSON：`display_name`, `avatar`（base64 Data URL） |
| GET | `/api/join-info` | 返回局域网地址列表、`chat.local` 域名、对应二维码 SVG |

### WebSocket `/ws`

需携带登录 Cookie。客户端与服务端通过 JSON 文本消息通信：

**客户端 → 服务端**

| `type` | 字段 | 说明 |
|---|---|---|
| `chat_public` | `message`, `attachment?`, `cid?` | 发送公共频道消息 |
| `chat_dm` | `to`, `message`, `attachment?`, `cid?` | 发送私聊消息（`to` 为好友昵称或 QID） |
| `chat_group` | `group_id`, `message`, `attachment?`, `cid?` | 发送群聊消息 |
| `friend_add` / `friend_remove` | `friend` | 添加 / 删除好友 |
| `group_create` | `name` | 创建群聊 |
| `group_invite` | `group_id`, `user` | 邀请好友入群 |
| `group_leave` | `group_id` | 退出群聊 |
| `get_history` | `scope`, `with?`, `peer_id?`, `group_id?` | 获取公共/私聊/群聊历史（最近 200 条） |

**服务端 → 客户端**

| `type` | 说明 |
|---|---|
| `user_list` | 在线用户列表与在线人数 |
| `friend_list` / `group_list` | 当前用户的好友列表 / 群列表 |
| `history` | 历史消息 |
| `chat_public` / `chat_dm` / `chat_group` | 新消息（发送者会收到带回 `cid` 的回显，用作送达回执） |
| `system` | 系统提示（加入/离开、邀请入群等） |
| `error` | 错误（`code`, `message`, `cid?`） |
| `profile_updated` / `group_removed` | 资料更新 / 群被移除通知 |

> `cid` 为客户端生成的消息 ID（可选）。服务端成功处理后会原样带回，并在内存中缓存 10 分钟，用于断线补发的幂等去重；错误响应同样带回 `cid`，便于客户端标记发送失败。

---

## 常见问题

**1. 局域网内其它设备打不开 8000 端口？**

- 必须监听 `0.0.0.0`：使用 `uvicorn main:app --host 0.0.0.0 --port 8000` 或直接 `python main.py`；只写 `uvicorn main:app` 默认只监听 `127.0.0.1`，其它设备一定连不上。
- 检查防火墙是否放行端口。Windows 下可在**管理员** PowerShell 执行（按需修改端口）：
  `netsh advfirewall firewall add rule name="ChatPort8000" dir=in action=allow protocol=TCP localport=8000`
- 确认设备处于同一局域网（同一 Wi‑Fi 或同网段），使用本机 IPv4 地址访问，而不是 `127.0.0.1`。
- 部分公共 Wi‑Fi / 访客网络开启了 **AP 隔离**，设备之间无法互访，可换用家用路由、手机热点或关闭隔离后再试。

**2. `chat.local` 打不开？**

- `chat.local` 依赖 mDNS，部分 Android 浏览器或较旧的系统对 `.local` 域名支持有限，请改用二维码对应的 IP 地址。
- 确认已安装 `zeroconf`（`pip install zeroconf`）；未安装时启动横幅只显示 IP 地址。
- 局域网内已有其它设备占用 `chat.local` 时可能冲突，可改用 IP 地址。

**3. 二维码不显示？**

- 确认已安装 `qrcode`（`pip install qrcode`）并重启服务；未安装时弹窗会给出提示，但不影响手动输入地址。

**4. 临时身份丢失了？**

- 临时身份没有密码，仅凭当前浏览器的会话 Cookie 有效。清除浏览器网站数据、更换浏览器或无痕窗口打开后会得到新身份；如需长期使用请注册正式账号。

**5. 同一账号在一个窗口登录后，另一个窗口提示被顶下线？**

- 为保证“一个账号一条连接”，新登录会断开旧连接。被顶下线的窗口不会自动重连，避免两个窗口互相顶号；如需切回，点击「重新连接」或在新窗口退出后重连。

**6. 数据存在哪里？如何清空？**

- 数据保存在 `聊天室/data/chat.db`。复制该文件即可备份；删除该文件后重启服务即清空全部本地数据（会重新创建一个空数据库）。

**7. 下载的发布版可执行文件打不开 / 提示有风险？**

- 发布版可执行文件没有商业代码签名，系统和浏览器可能给出安全提示：Windows 在 SmartScreen 提示中点「更多信息」→「仍要运行」；macOS 右键 `WebChatRoom` 选择「打开」，或执行 `xattr -d com.apple.quarantine WebChatRoom`；Linux 先执行 `chmod +x WebChatRoom`。也可以直接使用「从源码运行」方式启动。
- 若是在国内下载 GitHub Release 附件较慢，可尝试在网络较好的环境下载，或使用 GitHub 镜像/代理服务。

---

## 更新日志与许可

- 更新日志见 [CHANGELOG.md](CHANGELOG.md)。
- 详细部署与接口说明另见 [聊天室/README.md](聊天室/README.md)。
- 本项目暂未指定开源许可证；如用于公开分发，请先补充许可证文件。
