# 局域网网页聊天室（FastAPI + SQLite）

支持 **QID + 密码** 注册/登录（类似 QQ）、**全局唯一昵称**、**可更换头像**；用户、好友、群与聊天记录均保存在本机 **SQLite**（`data/chat.db`），重启服务后数据仍保留。

## 功能概要

| 项目 | 说明 |
|------|------|
| 账号 | QID（4–16 位字母数字）、密码、昵称；昵称全局唯一，可随时修改 |
| 会话 | 登录后写入 HttpOnly Cookie，WebSocket 自动携带 |
| 聊天 | 公共频道、好友私聊、群聊；消息与系统提示写入数据库 |
| 在线 | 同一账号仅保留一条 WebSocket；新连接会顶掉旧连接 |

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

浏览器访问 `http://127.0.0.1:8000`，先 **注册** 再使用。局域网内其它设备使用 `http://<本机IP>:8000`（勿用 `127.0.0.1`，那是手机/平板自己本机）。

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
| POST | `/api/register` | JSON: `qid`, `password`, `display_name`；成功后登录并下发 Cookie |
| POST | `/api/login` | JSON: `qid`, `password` |
| POST | `/api/logout` | 清除会话 |
| GET | `/api/me` | 当前用户（需登录） |
| PATCH | `/api/me` | JSON: `display_name` 与/或 `avatar`（base64 图片，勿过大） |

WebSocket：`/ws`（需已登录，依赖 Cookie）。

## 说明

- 头像以 base64 存于数据库，建议选择 **200KB 以内** 小图。
- 私聊/群聊内容不会写入公共频道历史。
- 删除 `data/chat.db` 可清空全部本地数据。
