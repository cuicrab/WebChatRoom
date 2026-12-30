# LAN Chat Room · WebChatRoom

[简体中文](README.md) | English

A **LAN web chat room** built with Web technologies and Python: when the people around you are on the same Wi‑Fi (or the same local network), they can chat with each other simply by opening a browser — no app to install and no internet required. It supports a public channel, friend private chats, and group chats, with all chat history stored in a local SQLite database. Features such as **one‑tap guest entry without registration**, **join by QR code**, **automatic reconnection**, and **offline message queueing with auto‑resend** are designed for emergency situations where the internet is down.

> **Quick download**: grab the standalone executable for your OS (Windows / Linux / macOS) from the [Releases](https://github.com/cuicrab/WebChatRoom/releases) page — unzip and run, no Python required. On Android / iOS, just scan the QR code with the phone browser and choose "Add to Home Screen".

![Login page](docs/screenshots/01-login.jpg)

---

## Table of Contents

- [Purpose and Use Cases](#purpose-and-use-cases)
- [Screenshots](#screenshots)
- [Features](#features)
- [Technology Stack](#technology-stack)
- [Project Structure](#project-structure)
- [Download and Install (Release Builds)](#download-and-install-release-builds)
- [Run from Source](#run-from-source)
- [Usage Guide](#usage-guide)
- [Tips for Emergency Use](#tips-for-emergency-use)
- [API and WebSocket Protocol](#api-and-websocket-protocol)
- [FAQ](#faq)
- [Changelog and License](#changelog-and-license)

---

## Purpose and Use Cases

The original idea behind this project: **when an earthquake or similar emergency cuts off the public internet, people who are trapped or nearby may still be connected to the same local network** (the same router, the same phone hotspot, or a hotspot shared by a laptop that still has battery). Public social apps may be unavailable, but devices on the LAN can still reach each other.

The project is therefore built around a few simple goals:

| Design goal | How it is addressed |
|---|---|
| **Zero‑friction joining** | Guest entry with just a nickname — no registration needed; optional QID + password accounts are also supported |
| **No address to remember** | A QR code is shown in the terminal and in the web page at startup; a phone can scan it and open the chat directly. `chat.local` is advertised via mDNS |
| **No internet dependency** | No CDN at all — styles, scripts, QR codes, and mDNS are all generated locally |
| **No lost messages on flaky networks** | Automatic WebSocket reconnect, local pending queue, server‑side deduplication by message ID, delivery receipts |
| **Data stays local** | Users, friends, groups, and messages are stored in `data/chat.db` on the host machine, easy to back up or move |

Beyond emergencies, it also fits homes, dormitories, small offices, classrooms — any **LAN environment without (or not wanting to use) the internet**.

---

## Screenshots

### 1. Login Page with Guest Entry

Enter a nickname at the top and tap "免注册，直接进入" (enter without registration); QID + password login/registration remains below, and a "扫码加入" (join by QR) entry sits at the bottom.

![Login page](docs/screenshots/01-login.jpg)

### 2. Join by QR Code

Tap "扫码加入" to open a modal with a QR code and all available LAN addresses (LAN IP and the `chat.local` domain); tap an address to switch the QR code. The terminal also prints addresses and a QR code at startup.

![Join by QR code](docs/screenshots/02-join-qr.jpg)

### 3. Public Channel

The public channel visible to all online users: online count, message bubbles, sender QID and nickname, and delivery receipts ("已送达" — delivered).

![Public channel](docs/screenshots/03-public-chat.jpg)

### 4. Group Chat

Create a group and invite friends into it; messages are visible only to group members, and the system notes who invited whom.

![Group chat](docs/screenshots/04-group-chat.jpg)

### 5. Friend Private Chat

After adding each other as friends, two users can chat privately; messages are visible only to both sides, with online status shown.

![Private chat](docs/screenshots/05-private-chat.jpg)

### 6. Reconnection and Offline Pending Messages

When the connection drops, the composer stays usable; messages go into a local pending queue and show "发送中…" (sending…). The status bar shows a reconnect countdown and a "重新连接" (reconnect) button. Once the connection is back, queued messages are sent automatically and show "已送达" (delivered).

![Reconnection and offline pending](docs/screenshots/06-offline-pending.jpg)

### 7. Dark Theme

Two built‑in themes — "清新" (fresh) and "黑夜" (dark) — can be switched at any time and the choice is remembered.

![Dark theme](docs/screenshots/07-dark-theme.jpg)

---

## Features

### Accounts and Sessions

- **Guest identity without registration**: Enter a nickname (or leave it blank to auto‑generate "邻居-XXXX", meaning "Neighbor‑XXXX") and join without a password. The guest identity lives in a session cookie on the current device; the UI labels it as "临时身份" (temporary identity), and system notices hide the random QID.
- **Registered accounts**: QID (4–16 letters/digits) + password (at least 6 characters) + a globally unique display name (up to 20 characters). Nickname and avatar can be changed anytime.
- **Password security**: Passwords are hashed with PBKDF2‑HMAC‑SHA256 (200,000 iterations, random salt); plaintext is never stored.
- **Sessions**: After login, an HttpOnly cookie is set; the WebSocket automatically carries it. Valid for 14 days.

### Chat

| Feature | Description |
|---|---|
| Public channel | Visible to everyone; history stored in the database; the latest 200 messages are shown on join |
| Friend private chat | Add friends by nickname or QID; messages only visible to both sides; private chat is restricted to friends |
| Group chat | Create groups and invite friends; members can leave; ownership transfers automatically and empty groups are cleaned up |
| Attachments | Images, PDF, TXT, Markdown, ZIP; max 2MB per file; sent and stored as base64 with the message |
| Online presence | One WebSocket connection per account; a new connection replaces the old one (the old window does not auto‑reconnect, preventing windows from kicking each other in a loop) |
| System notices | Join/leave and group invitations appear as system messages and are stored in the database |

### Emergency‑Friendly Features

- **Join by QR code**: The startup banner prints LAN addresses and an ASCII QR code; the in‑page "扫码加入" modal shows SVG QR codes and all available addresses (LAN IP and `chat.local`).
- **mDNS LAN domain**: `chat.local` is advertised automatically, so `http://chat.local:8000` keeps working even if DHCP changes the host's IP.
- **Automatic reconnection**: Exponential backoff of 1s → 2s → 4s → 8s → 15s; retries immediately when the browser fires `online` or the tab becomes visible again; a manual "重新连接" button is also available.
- **Offline message queue**: Text and attachments can still be sent while disconnected; messages are stored in browser `localStorage` (survive a page refresh) and resent after reconnecting. The server deduplicates messages with the same `cid` within 10 minutes, so retries never create duplicate messages.
- **Delivery receipts**: "已送达" (delivered) after server confirmation; "发送中…" (sending…) while pending; the actual failure reason is shown if the server rejects a message.

### Interface

- Single‑page app in vanilla JavaScript — no build step, no external CDN.
- Two themes ("清新" fresh / "黑夜" dark), preference stored in `localStorage`.
- Responsive layout for phones, tablets, and desktop browsers.
- **PWA support**: Android Chrome and iOS Safari can "Add to Home Screen" and open it like an app from a home‑screen icon; a Service Worker caches the page shell so the UI still opens when offline.

---

## Technology Stack

```text
┌──────────────────────────────┐        ┌──────────────────────────────┐
│  Browser (phone/tablet/PC)   │        │         FastAPI service       │
│  index.html + app.js + css   │  HTTP  │  REST APIs + static + page    │
│  • WebSocket client/reconnect│◄──────►│  • /api/guest /api/register   │
│  • localStorage pending queue│   WS   │  • /api/join-info /api/me ... │
│  • QR modal / theme switch   │◄──────►│  ChatManager (presence, push) │
└──────────────────────────────┘        │  qrcode (QR generation)       │
            ▲                            │  zeroconf (mDNS chat.local)   │
            │ QR scan / chat.local       └──────────────┬───────────────┘
            └───────────────────────────────────────────┤
                                                         ▼
                                              SQLite: data/chat.db
```

| Layer | Technology | Notes |
|---|---|---|
| Backend | **FastAPI** + **Uvicorn** | REST endpoints, WebSocket endpoint, Jinja2 template rendering |
| Realtime | **WebSocket** (JSON messages) | Public broadcast, targeted DM/group push, history queries |
| Storage | **SQLite** (stdlib `sqlite3`) | Single file `data/chat.db`, tables created automatically on first run |
| Password hashing | `hashlib.pbkdf2_hmac` | PBKDF2‑HMAC‑SHA256, random 16‑byte salt, 200k iterations |
| QR codes | **qrcode** (pure Python, SVG output) | Generated locally on the server; no network needed |
| LAN discovery | **zeroconf** (mDNS/DNS‑SD) | Advertises `chat.local` and an `_http._tcp` service; uses `ifaddr` to enumerate local interface addresses |
| Frontend | Vanilla **JavaScript** + CSS custom properties | No framework, no bundler, no CDN; single Jinja2 template |
| Offline queue | Browser `localStorage` | Persists pending messages and theme preference |

### Database Tables

| Table | Key columns | Purpose |
|---|---|---|
| `users` | `id`, `qid`, `password_hash`, `password_salt`, `display_name`, `avatar`, `created_at`, `is_guest` | Users and guest identities; display name and QID are globally unique |
| `sessions` | `token`, `user_id`, `expires_at` | Login sessions (cookie) |
| `friendships` | `user_low`, `user_high`, `created_at` | Friend pairs (undirected, lower ID first) |
| `chat_groups` | `id`, `name`, `owner_id`, `created_at` | Group chats |
| `group_members` | `group_id`, `user_id` | Group membership |
| `messages` | `id`, `scope`, `group_id`, `dm_low`, `dm_high`, `sender_id`, `body`, `msg_kind`, `created_at` | Public/DM/group messages and system notices; attachments stored as JSON in `body` |

> When upgrading from an older version, the server detects and adds the `is_guest` column to `users` at startup — no manual migration needed.

---

## Project Structure

```text
WebChatRoom/
├─ README.md                    # Chinese README
├─ README_EN.md                 # English README (this file)
├─ CHANGELOG.md                 # Changelog (Chinese)
├─ .gitignore
├─ .github/
│  └─ workflows/release.yml     # Tag push → build executables for all platforms → GitHub Release
├─ docs/
│  └─ screenshots/              # Screenshots used by the README files
└─ 聊天室/                       # "Chat Room" — application directory
   ├─ main.py                   # FastAPI app: REST, WebSocket, QR codes, mDNS
   ├─ db.py                     # SQLite schema and data access
   ├─ requirements.txt
   ├─ WebChatRoom.spec          # PyInstaller build spec
   ├─ data/chat.db              # Database file (auto-created, gitignored)
   ├─ templates/index.html      # Single-page frontend template
   └─ static/
      ├─ css/style.css          # Styles and themes
      ├─ js/app.js              # Frontend logic: chat, reconnect, offline queue…
      ├─ manifest.webmanifest   # PWA manifest
      ├─ sw.js                  # Service Worker (page shell cache)
      └─ icons/                 # PWA / home-screen icons
```

---

## Download and Install (Release Builds)

If you do not want to install Python, download the archive for your OS from the GitHub [Releases](https://github.com/cuicrab/WebChatRoom/releases) page:

| OS | Release file | How to run |
|---|---|---|
| Windows (x64) | `WebChatRoom-windows-x64.zip` | Unzip and double‑click `WebChatRoom.exe` |
| Linux (x64) | `WebChatRoom-linux-x64.tar.gz` | Unzip, then `chmod +x WebChatRoom && ./WebChatRoom` |
| macOS (Intel) | `WebChatRoom-macos-x64.tar.gz` | Unzip, then run `./WebChatRoom` in Terminal |
| macOS (Apple Silicon) | `WebChatRoom-macos-arm64.tar.gz` | Unzip, then run `./WebChatRoom` in Terminal |

The release build is a **single‑file executable** with the Python runtime and all dependencies bundled:

- On startup it prints the LAN addresses and a QR code in the terminal, and **opens the local page in your default browser** automatically (set `NO_BROWSER=1` to disable).
- The database lives in `data/chat.db` next to the executable — copy that file to back it up or move it to another machine.
- The program listens on `0.0.0.0:8000`; other devices on the same Wi‑Fi scan the QR code or open the printed address to join.
- On Windows, if SmartScreen shows "Windows protected your PC" on first run, click "More info" → "Run anyway".
- On macOS, if the system refuses to verify the developer: right‑click `WebChatRoom` and choose "Open", or run `xattr -d com.apple.quarantine WebChatRoom` (add `chmod +x WebChatRoom` if it is not executable).
- On some Linux distributions, run `chmod +x WebChatRoom` first; if your glibc is very old (e.g. CentOS 7), use "Run from Source" below instead.

### Using It on Phones (Android / iOS)

The chat client is a web page, so **phones do not need an installer**:

1. Connect the phone to the same Wi‑Fi as the host, then scan the QR code on the host screen (or enter `http://<host-IP>:8000` / `http://chat.local:8000`).
2. On the page, tap the guest entry to start chatting right away.
3. To keep it on your home screen like an app: in **Android Chrome** open the menu → "Add to Home screen / Install app"; in **iOS Safari** tap "Share" → "Add to Home Screen". It then opens in its own window from the icon.

---

## Run from Source

### Requirements

- Python 3.9 or newer
- Dependencies in `聊天室/requirements.txt`: `fastapi`, `uvicorn[standard]`, `jinja2`, `qrcode`, `zeroconf`

### Install and Run

```bash
cd 聊天室
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000
```

> If PyPI is slow from your network, try a mirror:
>
> ```bash
> pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
> ```

You can also run `python main.py` directly; it listens on `0.0.0.0:8000` by default.

On startup the terminal prints the LAN addresses and a QR code, for example:

```text
========================================================
局域网聊天室已启动，身边的人连同一 Wi-Fi 后访问：
  http://192.168.1.10:8000
  http://chat.local:8000
  本机访问：http://127.0.0.1:8000
  网页内也有「扫码加入」二维码，可直接让手机扫码打开
========================================================
(terminal QR code)
```

### Access

- **On the host machine**: `http://127.0.0.1:8000`
- **Other devices on the LAN**: connect them to the same Wi‑Fi, then scan the QR code in the terminal or web page, or open `http://<host-IP>:8000` / `http://chat.local:8000` printed above
- Note: do not tell others to open `127.0.0.1` — that points to their own device

### About Optional Dependencies

- `qrcode`: generates QR codes. Without it the server still runs; the "join by QR" modal explains that no QR code is available and users can type the address manually.
- `zeroconf`: advertises `chat.local` via mDNS. Without it the server still runs; only the `chat.local` domain is unavailable, and IP addresses keep working.

---

## Usage Guide

1. **Join**: On the home page, type a nickname and press "免注册，直接进入" (enter without registration); or register a regular account with QID + password and log in.
2. **Chat**: You start in the public channel. Press Enter to send (Shift+Enter for a new line). The `+` button next to the input sends images or files (max 2MB).
3. **Add friends**: In the "好友" (friends) section on the left, enter a nickname or QID and add. Online friends show a green dot; click a friend to open a private chat.
4. **Create groups**: Enter a group name under "群聊" (groups) to create one. Inside the group, pick a friend at the top and press "邀请" (invite).
5. **Edit profile**: The profile card on the left lets you change your nickname and avatar (images under 200KB recommended). Press "保存资料" (save) to apply.
6. **Connection drops**: No page refresh needed. The status bar shows a reconnect countdown, pending messages are sent automatically after reconnecting, or press "重新连接" (reconnect) to retry immediately.
7. **Where is the data**: Everything is stored in `聊天室/data/chat.db`; back up that file to back up everything, or delete it to reset all local data.

---

## Tips for Emergency Use

Given the project's purpose, a few practical suggestions for when it really matters:

- **Prepare a "host" device**: a charged laptop, a phone with a power bank, or a battery‑powered router. Use a phone hotspot or an offline router so people nearby join the same network.
- **Start and show the QR code**: after starting the server, open the page and tap "扫码加入" (join by QR) so people can scan the screen or terminal; or just tell them `http://<host-IP>:8000`.
- **Use the public channel for broadcasts first**: everyone can see it — good for assembly points, supply locations, and safety status.
- **Create groups per building/team**: coordinate water, medicine, or missing‑person requests in groups to keep the public channel readable; use private chats for one‑to‑one communication.
- **Keep messages traceable**: every message is written to the local database and can be reviewed later; copy `data/chat.db` to a USB drive or another device regularly as a backup.
- **If something does not work, check the FAQ first**: make sure the server listens on `0.0.0.0`, the firewall allows the port, and AP isolation is off.

---

## API and WebSocket Protocol

### REST Endpoints

| Method | Path | Description |
|---|---|---|
| GET | `/` | Single‑page frontend |
| POST | `/api/guest` | Create a guest identity and sign in; JSON: `display_name` (optional) |
| POST | `/api/register` | Register and sign in; JSON: `qid`, `password`, `display_name` |
| POST | `/api/login` | Sign in; JSON: `qid`, `password` |
| POST | `/api/logout` | Sign out and clear the session |
| GET | `/api/me` | Current user info (login required) |
| PATCH | `/api/me` | Update nickname and/or avatar; JSON: `display_name`, `avatar` (base64 Data URL) |
| GET | `/api/join-info` | Returns LAN URL list, `chat.local` domain, and QR SVG for each |

### WebSocket `/ws`

Requires the login cookie. Client and server exchange JSON text messages:

**Client → Server**

| `type` | Fields | Description |
|---|---|---|
| `chat_public` | `message`, `attachment?`, `cid?` | Send a public channel message |
| `chat_dm` | `to`, `message`, `attachment?`, `cid?` | Send a private message (`to` is a friend's nickname or QID) |
| `chat_group` | `group_id`, `message`, `attachment?`, `cid?` | Send a group message |
| `friend_add` / `friend_remove` | `friend` | Add / remove a friend |
| `group_create` | `name` | Create a group |
| `group_invite` | `group_id`, `user` | Invite a friend to a group |
| `group_leave` | `group_id` | Leave a group |
| `get_history` | `scope`, `with?`, `peer_id?`, `group_id?` | Fetch history (latest 200 messages) |

**Server → Client**

| `type` | Description |
|---|---|
| `user_list` | Online users and count |
| `friend_list` / `group_list` | The current user's friend list / group list |
| `history` | History messages |
| `chat_public` / `chat_dm` / `chat_group` | New messages (the sender receives an echo carrying the same `cid` as a delivery receipt) |
| `system` | System notices (join/leave, group invitations…) |
| `error` | Errors (`code`, `message`, `cid?`) |
| `profile_updated` / `group_removed` | Profile updated / group removed notifications |

> `cid` is an optional client‑generated message ID. On success the server echoes it back and caches the result in memory for 10 minutes to deduplicate retried messages after reconnects; error responses also carry `cid` so the client can mark a send as failed.

---

## FAQ

**1. Other devices on the LAN cannot open port 8000?**

- The server must listen on `0.0.0.0`: run `uvicorn main:app --host 0.0.0.0 --port 8000` or simply `python main.py`. Plain `uvicorn main:app` listens on `127.0.0.1` only, which other devices can never reach.
- Check that the firewall allows the port. On Windows (elevated PowerShell, adjust the port as needed):
  `netsh advfirewall firewall add rule name="ChatPort8000" dir=in action=allow protocol=TCP localport=8000`
- Make sure the devices are on the same LAN (same Wi‑Fi or subnet) and use the host's IPv4 address, not `127.0.0.1`.
- Some public/guest Wi‑Fi networks enable **AP isolation**, which blocks device‑to‑device traffic. Switch to a home router or phone hotspot, or disable isolation.

**2. `chat.local` does not open?**

- `chat.local` relies on mDNS; some Android browsers or older systems have limited `.local` support — use the IP address behind the QR code instead.
- Make sure `zeroconf` is installed (`pip install zeroconf`); without it the startup banner only shows IP addresses.
- If another device on the LAN already uses `chat.local`, there may be a conflict — use the IP address instead.

**3. No QR code shown?**

- Make sure `qrcode` is installed (`pip install qrcode`) and restart the server. Without it, the modal tells you so, and you can still type the address manually.

**4. Lost my guest identity?**

- Guest identities have no password and rely on the browser's session cookie. Clearing site data, switching browsers, or using a private window gives you a new identity. Register a regular account for long‑term use.

**5. Logging in on a second window kicks the first window offline?**

- To keep exactly one connection per account, a new login disconnects the old one. The old window does not auto‑reconnect so the two windows never kick each other in a loop; press "重新连接" (reconnect) to switch back, or log out in the new window first.

**6. Where is the data, and how do I clear it?**

- Data lives in `聊天室/data/chat.db`. Copy the file to back up; delete it and restart the server to clear all local data (an empty database is recreated).

**7. The downloaded release executable will not open, or the system warns about it?**

- Release executables are not commercially code‑signed, so the OS or browser may show a warning: on Windows click "More info" → "Run anyway" in the SmartScreen dialog; on macOS right‑click `WebChatRoom` → "Open", or run `xattr -d com.apple.quarantine WebChatRoom`; on Linux run `chmod +x WebChatRoom` first. Alternatively, use "Run from Source" above.
- If GitHub Release downloads are slow from your network, try downloading from a better‑connected environment or a GitHub mirror/proxy.

---

## Changelog and License

- Changelog: [CHANGELOG.md](CHANGELOG.md) (Chinese).
- More deployment and API notes: [聊天室/README.md](聊天室/README.md) (Chinese).
- No open‑source license has been specified for this project yet; please add a LICENSE file before public distribution.
