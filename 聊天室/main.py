from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import re
import socket
import sys
import threading
import time
import webbrowser
from collections import OrderedDict
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import db
from db import MAX_DISPLAY_NAME
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
import uvicorn

# 打包为独立可执行文件（PyInstaller）时资源在临时解包目录，源码运行时在项目目录
RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))

MAX_MSG_LEN = 2000
MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024
HISTORY_LIMIT = 200
NICKNAME_MAX = MAX_DISPLAY_NAME

_ATTACHMENT_EXTRA_MIMES = frozenset(
    {
        "application/pdf",
        "text/plain",
        "text/markdown",
        "application/zip",
        "application/x-zip-compressed",
    }
)


def _mime_allowed(mime: str) -> bool:
    m = mime.split(";")[0].strip().lower()
    if m.startswith("image/"):
        return True
    if m == "application/octet-stream":
        return True
    return m in _ATTACHMENT_EXTRA_MIMES


def _safe_upload_filename(name: str) -> str:
    base = os.path.basename((name or "").strip()) or "file"
    base = re.sub(r"[\x00-\x1f\\<>:\"|?*]", "", base)[:120]
    return base or "file"


def validate_and_build_file_body(caption: str, attachment: Dict[str, Any]) -> Tuple[Optional[str], Optional[str]]:
    """Returns (error_message, json_body_for_db) for a file/image message."""
    cap = (caption or "").strip()[:MAX_MSG_LEN]
    mime = str(attachment.get("mime", "")).strip()
    name = _safe_upload_filename(str(attachment.get("name", "file")))
    raw_b64 = str(attachment.get("data", "")).strip()
    if raw_b64.startswith("data:"):
        comma = raw_b64.find(",")
        if comma != -1:
            raw_b64 = raw_b64[comma + 1 :]
    raw_b64 = re.sub(r"\s+", "", raw_b64)
    try:
        try:
            raw = base64.b64decode(raw_b64, validate=True)
        except TypeError:
            raw = base64.b64decode(raw_b64)
    except Exception:
        return "附件解码失败", None
    if len(raw) == 0:
        return "附件为空", None
    if len(raw) > MAX_ATTACHMENT_BYTES:
        return "附件过大（单文件最大 2MB）", None
    mime_clean = mime.split(";")[0].strip().lower() or "application/octet-stream"
    if not _mime_allowed(mime_clean):
        return "不支持的文件类型（支持常见图片、PDF、文本、ZIP）", None
    enc = base64.b64encode(raw).decode("ascii")
    obj = {
        "_chatFile": True,
        "mime": mime_clean,
        "name": name,
        "data": enc,
        "caption": cap,
    }
    return None, json.dumps(obj, ensure_ascii=False)


def parse_stored_body_for_client(body: str) -> Tuple[str, Optional[Dict[str, str]]]:
    """Split DB body into (display_message, attachment_dict or None)."""
    if not body or not str(body).strip().startswith("{"):
        return str(body), None
    try:
        o = json.loads(body)
    except json.JSONDecodeError:
        return str(body), None
    if not isinstance(o, dict) or not o.get("_chatFile"):
        return str(body), None
    mime = str(o.get("mime", "application/octet-stream"))
    name = str(o.get("name", "file"))
    data = str(o.get("data", ""))
    caption = str(o.get("caption", "")).strip()
    display = caption if caption else name
    return display, {"mime": mime, "name": name, "data": data}

MDNS_HOSTNAME = "chat.local."
MDNS_SERVICE_NAME = "局域网聊天室"
_mdns_zc: Any = None
_mdns_info: Any = None
_mdns_url: Optional[str] = None
_qr_cache: Dict[str, str] = {}


def _lan_ipv4_addresses() -> List[str]:
    ips: List[str] = []
    try:
        import ifaddr

        for adapter in ifaddr.get_adapters():
            for ip in adapter.ips:
                if isinstance(ip.ip, str) and not ip.ip.startswith("127."):
                    ips.append(ip.ip)
    except Exception:
        try:
            for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
                ip = info[4][0]
                if not ip.startswith("127."):
                    ips.append(ip)
        except Exception:
            pass

    def rank(ip: str) -> int:
        if ip.startswith("192.168."):
            return 0
        if ip.startswith("10."):
            return 1
        if re.match(r"^172\.(1[6-9]|2\d|3[01])\.", ip):
            return 2
        if ip.startswith("169.254."):
            return 4
        return 3

    return sorted(set(ips), key=lambda x: (rank(x), x))


def _guess_port() -> int:
    env_port = os.environ.get("PORT", "").strip()
    if env_port.isdigit():
        return int(env_port)
    argv = sys.argv
    for i, arg in enumerate(argv):
        if arg == "--port" and i + 1 < len(argv) and argv[i + 1].isdigit():
            return int(argv[i + 1])
        if arg.startswith("--port=") and arg.split("=", 1)[1].isdigit():
            return int(arg.split("=", 1)[1])
    return 8000


def _build_qr_svg(url: str) -> Optional[str]:
    cached = _qr_cache.get(url)
    if cached is not None:
        return cached
    try:
        import qrcode
        import qrcode.image.svg
    except ImportError:
        return None
    try:
        img = qrcode.make(url, image_factory=qrcode.image.svg.SvgPathImage, box_size=12, border=2)
        raw = img.to_string()
        svg = raw.decode("utf-8") if isinstance(raw, bytes) else str(raw)
    except Exception:
        return None
    if len(_qr_cache) < 32:
        _qr_cache[url] = svg
    return svg


def _start_mdns(port: int, ips: List[str]) -> Optional[str]:
    global _mdns_zc, _mdns_info
    if not ips:
        return None
    try:
        from zeroconf import ServiceInfo, Zeroconf
    except ImportError:
        return None
    zc: Any = None
    try:
        host = socket.gethostname().split(".")[0] or "lan"
        info = ServiceInfo(
            "_http._tcp.local.",
            f"{MDNS_SERVICE_NAME} ({host} {port})._http._tcp.local.",
            addresses=[socket.inet_aton(ips[0])],
            port=port,
            properties={"path": "/"},
            server=MDNS_HOSTNAME,
        )
        zc = Zeroconf()
        zc.register_service(info, allow_name_change=True)
        _mdns_zc, _mdns_info = zc, info
        return f"http://chat.local:{port}"
    except Exception:
        if zc is not None:
            try:
                zc.close()
            except Exception:
                pass
        return None


def _stop_mdns() -> None:
    global _mdns_zc, _mdns_info
    if _mdns_zc is not None:
        try:
            if _mdns_info is not None:
                _mdns_zc.unregister_service(_mdns_info)
            _mdns_zc.close()
        except Exception:
            pass
    _mdns_zc, _mdns_info = None, None


def _print_startup_banner(port: int, urls: List[str]) -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    lines = ["", "=" * 56, "局域网聊天室已启动，身边的人连同一 Wi-Fi 后访问："]
    for u in urls:
        lines.append(f"  {u}")
    lines.append(f"  本机访问：http://127.0.0.1:{port}")
    lines.append("  网页内也有「扫码加入」二维码，可直接让手机扫码打开")
    lines.append("=" * 56)
    try:
        print("\n".join(lines))
    except Exception:
        pass
    primary = urls[0] if urls else f"http://127.0.0.1:{port}"
    try:
        import qrcode

        qr = qrcode.QRCode(border=1)
        qr.add_data(primary)
        qr.make(fit=True)
        qr.print_ascii(invert=True)
    except Exception:
        pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _mdns_url
    port = _guess_port()
    ips = _lan_ipv4_addresses()
    _mdns_url = await asyncio.to_thread(_start_mdns, port, ips)
    urls = [f"http://{ip}:{port}" for ip in ips]
    if _mdns_url:
        urls.append(_mdns_url)
    _print_startup_banner(port, urls)
    if getattr(sys, "frozen", False) and not os.environ.get("NO_BROWSER"):
        threading.Timer(1.0, lambda: webbrowser.open(f"http://127.0.0.1:{port}")).start()
    try:
        yield
    finally:
        await asyncio.to_thread(_stop_mdns)


app = FastAPI(title="LAN Chat Room", lifespan=lifespan)

db.init_db()

app.mount("/static", StaticFiles(directory=str(RESOURCE_DIR / "static")), name="static")
templates = Jinja2Templates(directory=str(RESOURCE_DIR / "templates"))

SESSION_COOKIE = "lan_session"
SESSION_DAYS = 14


def format_time(iso_ts: str) -> str:
    if len(iso_ts) >= 19:
        return iso_ts[11:19]
    return iso_ts


def _sys_body_pub_join(uid: int) -> str:
    return json.dumps({"sys": "pub_join", "uid": uid}, ensure_ascii=False)


def _sys_body_pub_leave(uid: int) -> str:
    return json.dumps({"sys": "pub_leave", "uid": uid}, ensure_ascii=False)


def _sys_body_grp_invite(inviter: int, invitee: int) -> str:
    return json.dumps({"sys": "grp_inv", "inviter": inviter, "invitee": invitee}, ensure_ascii=False)


def uids_from_stored_system_body(body: Optional[str]) -> Set[int]:
    out: Set[int] = set()
    if not body:
        return out
    s = str(body).strip()
    if not s.startswith("{"):
        return out
    try:
        o = json.loads(s)
    except json.JSONDecodeError:
        return out
    k = o.get("sys")
    if k in ("pub_join", "pub_leave"):
        out.add(int(o["uid"]))
    elif k == "grp_inv":
        out.add(int(o["inviter"]))
        out.add(int(o["invitee"]))
    return out


def _user_label(p: Dict[str, Any]) -> str:
    q, n = p.get("qid", ""), p.get("display_name", "")
    if p.get("is_guest") or not q:
        return str(n)
    return f"[{q}] {n}"


def format_system_message_body(
    body: str,
    profs: Dict[int, Dict[str, Any]],
) -> str:
    """Render system message for display; legacy plain-text rows returned as-is."""
    if not body:
        return ""
    s = str(body).strip()
    if not s.startswith("{"):
        return body
    try:
        o = json.loads(s)
    except json.JSONDecodeError:
        return body
    k = o.get("sys")
    if k == "pub_join":
        uid = int(o["uid"])
        p = profs.get(uid, {})
        return f"{_user_label(p)} 加入了聊天室"
    if k == "pub_leave":
        uid = int(o["uid"])
        p = profs.get(uid, {})
        return f"{_user_label(p)} 离开了聊天室"
    if k == "grp_inv":
        a, b = int(o["inviter"]), int(o["invitee"])
        pa, pb = profs.get(a, {}), profs.get(b, {})
        return f"{_user_label(pa)} 邀请 {_user_label(pb)} 加入了群聊"
    return body


def session_user_id(request: Request) -> Optional[int]:
    token = request.cookies.get(SESSION_COOKIE)
    return db.get_user_from_session(token)


def user_payload(u: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": u["id"],
        "qid": u["qid"],
        "display_name": u["display_name"],
        "avatar": u["avatar"],
        "is_guest": bool(u.get("is_guest", 0)),
    }


def _session_response(user: Dict[str, Any]) -> JSONResponse:
    token = db.create_session(int(user["id"]), days=SESSION_DAYS)
    resp = JSONResponse({"ok": True, "user": user_payload(user)})
    resp.set_cookie(
        SESSION_COOKIE,
        token,
        httponly=True,
        max_age=SESSION_DAYS * 86400,
        samesite="lax",
    )
    return resp


@app.post("/api/guest")
async def api_guest(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    display_name = str(body.get("display_name", "") or "").strip()
    uid, msg = db.create_guest_user(display_name)
    if uid is None:
        raise HTTPException(status_code=400, detail=msg)
    u = db.get_user_by_id(uid)
    if not u:
        raise HTTPException(status_code=500, detail="创建临时身份失败")
    return _session_response(u)


@app.get("/api/join-info")
async def api_join_info(request: Request):
    port = request.url.port or _guess_port()
    ips = _lan_ipv4_addresses()
    urls = [f"http://{ip}:{port}" for ip in ips]
    if not urls:
        base = str(request.base_url).rstrip("/")
        urls = [base]
    mdns_url = _mdns_url
    all_urls = urls + ([mdns_url] if mdns_url else [])
    qr: Dict[str, str] = {}
    qr_available = False
    for u in all_urls:
        svg = _build_qr_svg(u)
        if svg:
            qr[u] = svg
            qr_available = True
    return {
        "urls": urls,
        "mdns_url": mdns_url,
        "qr": qr,
        "qr_available": qr_available,
    }


@app.post("/api/register")
async def api_register(request: Request):
    body = await request.json()
    qid = str(body.get("qid", "")).strip()
    password = str(body.get("password", ""))
    display_name = str(body.get("display_name", "")).strip()
    ok, msg = db.register_user(qid, password, display_name)
    if not ok:
        raise HTTPException(status_code=400, detail=msg)
    uid = db.verify_login(qid, password)
    if uid is None:
        raise HTTPException(status_code=500, detail="注册后登录失败")
    token = db.create_session(uid, days=SESSION_DAYS)
    u = db.get_user_by_id(uid)
    resp = JSONResponse({"ok": True, "user": user_payload(u)})
    resp.set_cookie(
        SESSION_COOKIE,
        token,
        httponly=True,
        max_age=SESSION_DAYS * 86400,
        samesite="lax",
    )
    return resp


@app.post("/api/login")
async def api_login(request: Request):
    body = await request.json()
    qid = str(body.get("qid", "")).strip()
    password = str(body.get("password", ""))
    uid = db.verify_login(qid, password)
    if uid is None:
        raise HTTPException(status_code=401, detail="QID 或密码错误")
    token = db.create_session(uid, days=SESSION_DAYS)
    u = db.get_user_by_id(uid)
    resp = JSONResponse({"ok": True, "user": user_payload(u)})
    resp.set_cookie(
        SESSION_COOKIE,
        token,
        httponly=True,
        max_age=SESSION_DAYS * 86400,
        samesite="lax",
    )
    return resp


@app.post("/api/logout")
async def api_logout(request: Request):
    token = request.cookies.get(SESSION_COOKIE)
    db.delete_session(token or "")
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(SESSION_COOKIE)
    return resp


@app.get("/api/me")
async def api_me(request: Request):
    uid = session_user_id(request)
    if uid is None:
        raise HTTPException(status_code=401, detail="未登录")
    u = db.get_user_by_id(uid)
    if not u:
        raise HTTPException(status_code=401, detail="无效会话")
    return {"user": user_payload(u)}


class ChatManager:
    CID_CACHE_TTL = 600.0
    CID_CACHE_MAX = 2000

    def __init__(self) -> None:
        self._ws_to_uid: Dict[WebSocket, int] = {}
        self._uid_to_ws: Dict[int, WebSocket] = {}
        self._cid_cache: "OrderedDict[Tuple[int, str], Tuple[float, dict]]" = OrderedDict()

    def _prune_cid_cache(self) -> None:
        cutoff = time.time() - self.CID_CACHE_TTL
        while self._cid_cache:
            key, (ts, _payload) = next(iter(self._cid_cache.items()))
            if ts >= cutoff:
                break
            self._cid_cache.popitem(last=False)

    def cached_cid_payload(self, uid: int, cid: str) -> Optional[dict]:
        if not cid:
            return None
        self._prune_cid_cache()
        ent = self._cid_cache.get((uid, cid))
        return ent[1] if ent else None

    def remember_cid_payload(self, uid: int, cid: str, payload: Optional[dict]) -> None:
        if not cid or not payload:
            return
        self._prune_cid_cache()
        self._cid_cache[(uid, cid)] = (time.time(), payload)
        while len(self._cid_cache) > self.CID_CACHE_MAX:
            self._cid_cache.popitem(last=False)

    async def _chat_error(self, uid: int, cid: str, code: str, message: str) -> None:
        err: Dict[str, Any] = {"type": "error", "code": code, "message": message}
        if cid:
            err["cid"] = cid
        await self.send_json_user(uid, err)

    def _now(self) -> str:
        return datetime.now().strftime("%H:%M:%S")

    async def send_json_user(self, uid: int, payload: dict) -> None:
        ws = self._uid_to_ws.get(uid)
        if not ws:
            return
        try:
            await ws.send_json(payload)
        except Exception:
            await self.disconnect(ws)

    async def broadcast_json_all(self, payload: dict) -> None:
        dead: List[WebSocket] = []
        for ws in list(self._ws_to_uid.keys()):
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            await self.disconnect(ws)

    def _online_users_payload(self) -> List[Dict[str, Any]]:
        uids = list(self._uid_to_ws.keys())
        profs = db.get_profiles(uids)
        out = []
        for uid in sorted(uids, key=lambda x: profs.get(x, {}).get("display_name") or ""):
            p = profs.get(uid)
            if not p:
                continue
            out.append(
                {
                    "id": uid,
                    "display_name": p["display_name"],
                    "qid": p["qid"],
                    "avatar": p["avatar"],
                    "is_guest": bool(p.get("is_guest")),
                }
            )
        return out

    def _user_list_broadcast(self) -> dict:
        users = self._online_users_payload()
        return {"type": "user_list", "users": users, "online_count": len(users)}

    async def connect(self, websocket: WebSocket, user_id: int) -> bool:
        await websocket.accept()
        old = self._uid_to_ws.pop(user_id, None)
        if old is not None:
            self._ws_to_uid.pop(old, None)
            try:
                await old.send_json(
                    {
                        "type": "error",
                        "code": "session_replaced",
                        "message": "账号在其它窗口登录，当前连接已断开",
                    }
                )
                await old.close(code=4001)
            except Exception:
                pass

        self._ws_to_uid[websocket] = user_id
        self._uid_to_ws[user_id] = websocket

        await websocket.send_json(self._user_list_broadcast())
        await self._send_friend_list(user_id)
        await self._send_group_list(user_id)

        for fid in db.list_friend_ids(user_id):
            await self._send_friend_list(fid)

        await self.broadcast_json_all(self._user_list_broadcast())

        body_json = _sys_body_pub_join(user_id)
        db.insert_message("public", None, body_json, msg_kind="system")
        profs_line = db.get_profiles([user_id])
        join_msg = {
            "type": "system",
            "scope": "public",
            "message": format_system_message_body(body_json, profs_line),
            "time": self._now(),
        }
        await self.broadcast_json_all(join_msg)
        return True

    async def disconnect(self, websocket: WebSocket) -> None:
        uid = self._ws_to_uid.pop(websocket, None)
        if uid is None:
            return
        self._uid_to_ws.pop(uid, None)
        await self.broadcast_json_all(self._user_list_broadcast())
        body_json = _sys_body_pub_leave(uid)
        db.insert_message("public", None, body_json, msg_kind="system")
        profs_line = db.get_profiles([uid])
        leave_msg = {
            "type": "system",
            "scope": "public",
            "message": format_system_message_body(body_json, profs_line),
            "time": self._now(),
        }
        await self.broadcast_json_all(leave_msg)
        for fid in db.list_friend_ids(uid):
            await self._send_friend_list(fid)

    async def _send_friend_list(self, uid: int) -> None:
        online = set(self._uid_to_ws.keys())
        fids = db.list_friend_ids(uid)
        profs = db.get_profiles(fids + [uid])
        owner_p = profs.get(uid, {})
        owner_name = owner_p.get("display_name", db.get_display_name(uid))
        owner_qid = owner_p.get("qid", "")
        friends = []
        for fid in sorted(fids, key=lambda i: profs.get(i, {}).get("display_name") or ""):
            p = profs.get(fid)
            if not p:
                continue
            friends.append(
                {
                    "id": fid,
                    "name": p["display_name"],
                    "qid": p["qid"],
                    "online": fid in online,
                    "avatar": p["avatar"],
                    "is_guest": bool(p.get("is_guest")),
                }
            )
        await self.send_json_user(
            uid,
            {
                "type": "friend_list",
                "owner": owner_name,
                "owner_qid": owner_qid,
                "friends": friends,
            },
        )

    async def _send_group_list(self, uid: int) -> None:
        groups = db.list_groups_for_user(uid)
        mine = []
        for g in groups:
            mids = g["member_ids"]
            oid = int(g["owner_id"])
            profs = db.get_profiles(mids + [oid])
            op = profs.get(oid, {})
            mem_objs = []
            for mid in sorted(mids, key=lambda m: (profs.get(m, {}).get("qid") or "", m)):
                p = profs.get(mid)
                if not p:
                    continue
                mem_objs.append({"qid": p["qid"], "name": p["display_name"]})
            mine.append(
                {
                    "id": g["id"],
                    "name": g["name"],
                    "owner": op.get("display_name", ""),
                    "owner_qid": op.get("qid", ""),
                    "members": mem_objs,
                }
            )
        await self.send_json_user(uid, {"type": "group_list", "groups": mine})

    async def _notify_group_members_list(self, group_id: int) -> None:
        mids = db.list_group_member_ids(group_id)
        for m in mids:
            await self._send_group_list(m)

    def _row_to_payload_public(self, row: Any, profs: Dict[int, Dict[str, Any]]) -> dict:
        if row["msg_kind"] == "system":
            return {
                "type": "system",
                "scope": "public",
                "message": format_system_message_body(row["body"], profs),
                "time": format_time(row["created_at"]),
            }
        sid = int(row["sender_id"])
        p = profs.get(sid, {})
        display, att = parse_stored_body_for_client(row["body"])
        out: Dict[str, Any] = {
            "type": "chat_public",
            "scope": "public",
            "sender_id": sid,
            "sender": p.get("display_name", ""),
            "sender_qid": p.get("qid", ""),
            "sender_avatar": p.get("avatar"),
            "sender_is_guest": bool(p.get("is_guest")),
            "message": display,
            "time": format_time(row["created_at"]),
        }
        if att:
            out["attachment"] = att
        return out

    def _row_to_payload_dm(self, row: Any, me_id: int, peer_id: int, profs: Dict[int, Dict[str, Any]]) -> dict:
        if row["msg_kind"] == "system":
            return {
                "type": "system",
                "scope": "dm",
                "message": format_system_message_body(row["body"], profs),
                "time": format_time(row["created_at"]),
            }
        sid = int(row["sender_id"])
        sp = profs.get(sid, {})
        rid = peer_id if sid == me_id else me_id
        rp = profs.get(rid, {})
        display, att = parse_stored_body_for_client(row["body"])
        out_dm: Dict[str, Any] = {
            "type": "chat_dm",
            "scope": "dm",
            "sender_id": sid,
            "recipient_id": rid,
            "sender": sp.get("display_name", ""),
            "recipient": rp.get("display_name", ""),
            "sender_qid": sp.get("qid", ""),
            "recipient_qid": rp.get("qid", ""),
            "sender_avatar": sp.get("avatar"),
            "sender_is_guest": bool(sp.get("is_guest")),
            "message": display,
            "time": format_time(row["created_at"]),
        }
        if att:
            out_dm["attachment"] = att
        return out_dm

    def _row_to_payload_group(self, row: Any, gid: int, gname: str, profs: Dict[int, Dict[str, Any]]) -> dict:
        if row["msg_kind"] == "system":
            return {
                "type": "system",
                "scope": "group",
                "group_id": gid,
                "message": format_system_message_body(row["body"], profs),
                "time": format_time(row["created_at"]),
            }
        sid = int(row["sender_id"])
        sp = profs.get(sid, {})
        display, att = parse_stored_body_for_client(row["body"])
        out_g: Dict[str, Any] = {
            "type": "chat_group",
            "scope": "group",
            "group_id": gid,
            "group_name": gname,
            "sender_id": sid,
            "sender": sp.get("display_name", ""),
            "sender_qid": sp.get("qid", ""),
            "sender_avatar": sp.get("avatar"),
            "sender_is_guest": bool(sp.get("is_guest")),
            "message": display,
            "time": format_time(row["created_at"]),
        }
        if att:
            out_g["attachment"] = att
        return out_g

    async def handle_chat_public(
        self, uid: int, message: str, attachment: Optional[Dict[str, Any]] = None, cid: str = ""
    ) -> Optional[dict]:
        cap = (message or "").strip()[:MAX_MSG_LEN]
        if attachment:
            err, body = validate_and_build_file_body(cap, attachment)
            if err:
                await self._chat_error(uid, cid, "bad_attachment", err)
                return None
        else:
            body = cap.strip()
            if not body:
                return None
        db.insert_message("public", uid, body, msg_kind="text")
        profs = db.get_profiles([uid])
        p = profs.get(uid, {})
        display, att = parse_stored_body_for_client(body)
        payload: Dict[str, Any] = {
            "type": "chat_public",
            "scope": "public",
            "sender_id": uid,
            "sender": p.get("display_name", ""),
            "sender_qid": p.get("qid", ""),
            "sender_avatar": p.get("avatar"),
            "sender_is_guest": bool(p.get("is_guest")),
            "message": display,
            "time": self._now(),
        }
        if att:
            payload["attachment"] = att
        if cid:
            payload["cid"] = cid
        await self.broadcast_json_all(payload)
        return payload

    async def handle_chat_dm(
        self, uid: int, peer_name: str, message: str, attachment: Optional[Dict[str, Any]] = None, cid: str = ""
    ) -> Optional[dict]:
        cap = (message or "").strip()[:MAX_MSG_LEN]
        if attachment:
            err, body = validate_and_build_file_body(cap, attachment)
            if err:
                await self._chat_error(uid, cid, "bad_attachment", err)
                return None
        else:
            body = cap.strip()
            if not body:
                return None
        peer_id = db.resolve_friend_identifier(peer_name)
        if peer_id is None:
            await self._chat_error(uid, cid, "user_not_found", "找不到该用户（可输入对方昵称或 QID）")
            return None
        if peer_id == uid:
            await self._chat_error(uid, cid, "self_dm", "不能给自己发私聊消息")
            return None
        if peer_id not in db.list_friend_ids(uid):
            await self._chat_error(uid, cid, "not_friends", "只能与好友私聊，请先添加对方为好友")
            return None
        lo, hi = db.pair_key(uid, peer_id)
        db.insert_message("dm", uid, body, dm_low=lo, dm_high=hi, msg_kind="text")
        profs = db.get_profiles([uid, peer_id])
        su = profs.get(uid, {})
        ru = profs.get(peer_id, {})
        display, att = parse_stored_body_for_client(body)
        payload_dm: Dict[str, Any] = {
            "type": "chat_dm",
            "scope": "dm",
            "sender_id": uid,
            "recipient_id": peer_id,
            "sender": su.get("display_name", ""),
            "recipient": ru.get("display_name", ""),
            "sender_qid": su.get("qid", ""),
            "recipient_qid": ru.get("qid", ""),
            "sender_avatar": su.get("avatar"),
            "sender_is_guest": bool(su.get("is_guest")),
            "message": display,
            "time": self._now(),
        }
        if att:
            payload_dm["attachment"] = att
        if cid:
            payload_dm["cid"] = cid
        await self.send_json_user(uid, payload_dm)
        await self.send_json_user(peer_id, payload_dm)
        return payload_dm

    async def handle_chat_group(
        self, uid: int, group_id: int, message: str, attachment: Optional[Dict[str, Any]] = None, cid: str = ""
    ) -> Optional[dict]:
        cap = (message or "").strip()[:MAX_MSG_LEN]
        if attachment:
            err, body = validate_and_build_file_body(cap, attachment)
            if err:
                await self._chat_error(uid, cid, "bad_attachment", err)
                return None
        else:
            body = cap.strip()
            if not body:
                return None
        if not db.user_in_group(group_id, uid):
            await self._chat_error(uid, cid, "not_in_group", "您不在该群中")
            return None
        gr = db.get_group_row(group_id)
        if not gr:
            await self._chat_error(uid, cid, "group_not_found", "群不存在")
            return None
        gname = str(gr["name"])
        db.insert_message("group", uid, body, group_id=group_id, msg_kind="text")
        profs = db.get_profiles([uid])
        su = profs.get(uid, {})
        display, att = parse_stored_body_for_client(body)
        payload_g: Dict[str, Any] = {
            "type": "chat_group",
            "scope": "group",
            "group_id": group_id,
            "group_name": gname,
            "sender_id": uid,
            "sender": su.get("display_name", ""),
            "sender_qid": su.get("qid", ""),
            "sender_avatar": su.get("avatar"),
            "sender_is_guest": bool(su.get("is_guest")),
            "message": display,
            "time": self._now(),
        }
        if att:
            payload_g["attachment"] = att
        if cid:
            payload_g["cid"] = cid
        mids = db.list_group_member_ids(group_id)
        for m in mids:
            await self.send_json_user(m, payload_g)
        return payload_g

    async def add_friend(self, uid: int, target: str) -> None:
        fid = db.resolve_friend_identifier(target)
        if fid is None:
            await self.send_json_user(
                uid, {"type": "error", "code": "user_not_found", "message": "用户不存在（可输入昵称或 QID）"}
            )
            return
        if fid == uid:
            return
        db.add_friendship(uid, fid)
        await self._send_friend_list(uid)
        await self._send_friend_list(fid)

    async def remove_friend(self, uid: int, peer_name: str) -> None:
        fid = db.resolve_friend_identifier(peer_name)
        if fid is None or fid == uid:
            return
        db.remove_friendship(uid, fid)
        await self._send_friend_list(uid)
        await self._send_friend_list(fid)

    async def handle_group_create(self, uid: int, name: str) -> None:
        raw = name.strip()[:40]
        if not raw:
            await self.send_json_user(
                uid, {"type": "error", "code": "bad_group_name", "message": "群名称不能为空"}
            )
            return
        gid = db.create_group(uid, raw)
        await self._notify_group_members_list(gid)

    async def handle_group_invite(self, uid: int, group_id: int, invitee_name: str) -> None:
        invitee_name = invitee_name.strip()[:NICKNAME_MAX]
        if not invitee_name:
            return
        invitee_id = db.resolve_friend_identifier(invitee_name)
        if invitee_id is None:
            await self.send_json_user(uid, {"type": "error", "code": "user_not_found", "message": "找不到该用户"})
            return
        if not db.user_in_group(group_id, uid):
            await self.send_json_user(
                uid, {"type": "error", "code": "not_in_group", "message": "您不在该群中"}
            )
            return
        if invitee_id not in db.list_friend_ids(uid):
            await self.send_json_user(
                uid,
                {"type": "error", "code": "not_friend", "message": "只能邀请好友入群"},
            )
            return
        mids = db.list_group_member_ids(group_id)
        if invitee_id in mids:
            return
        db.add_group_member(group_id, invitee_id)
        await self._notify_group_members_list(group_id)
        body_json = _sys_body_grp_invite(uid, invitee_id)
        db.insert_message("group", None, body_json, group_id=group_id, msg_kind="system")
        profs_inv = db.get_profiles([uid, invitee_id])
        sys_payload = {
            "type": "system",
            "scope": "group",
            "group_id": group_id,
            "message": format_system_message_body(body_json, profs_inv),
            "time": self._now(),
        }
        mids2 = db.list_group_member_ids(group_id)
        for m in mids2:
            await self.send_json_user(m, sys_payload)

    async def handle_group_leave(self, uid: int, group_id: int) -> None:
        if not db.user_in_group(group_id, uid):
            return
        gr = db.get_group_row(group_id)
        if not gr:
            return
        db.remove_group_member(group_id, uid)
        mids = db.list_group_member_ids(group_id)
        if not mids:
            db.delete_group_cascade(group_id)
            await self.send_json_user(uid, {"type": "group_removed", "group_id": group_id})
            return
        owner_id = int(gr["owner_id"])
        if owner_id == uid:
            db.set_group_owner(group_id, min(mids))
        await self._send_group_list(uid)
        await self._notify_group_members_list(group_id)

    async def handle_get_history(
        self,
        uid: int,
        scope: str,
        peer: str = "",
        group_id: Optional[int] = None,
        peer_id_hint: Optional[int] = None,
    ) -> None:
        if scope == "public":
            rows = db.fetch_public_history(HISTORY_LIMIT)
            uids: Set[int] = set()
            for r in rows:
                if r["sender_id"] is not None:
                    uids.add(int(r["sender_id"]))
                if r["msg_kind"] == "system":
                    uids |= uids_from_stored_system_body(r["body"])
            profs = db.get_profiles(list(uids))
            msgs = [self._row_to_payload_public(r, profs) for r in rows]
            await self.send_json_user(uid, {"type": "history", "scope": "public", "messages": msgs})
            return
        if scope == "dm":
            peer_id: Optional[int] = None
            if peer_id_hint is not None:
                try:
                    cand = int(peer_id_hint)
                except (TypeError, ValueError):
                    cand = -1
                if cand > 0 and cand in db.list_friend_ids(uid):
                    peer_id = cand
            if peer_id is None:
                p = peer.strip()[:NICKNAME_MAX]
                if not p:
                    return
                peer_id = db.resolve_friend_identifier(p)
                if peer_id is None:
                    return
                if peer_id not in db.list_friend_ids(uid):
                    await self.send_json_user(
                        uid, {"type": "error", "code": "not_friends", "message": "非好友无法查看会话"}
                    )
                    return
            rows = db.fetch_dm_history(uid, peer_id, HISTORY_LIMIT)
            uids_dm: Set[int] = {uid, peer_id}
            for r in rows:
                if r["sender_id"] is not None:
                    uids_dm.add(int(r["sender_id"]))
                if r["msg_kind"] == "system":
                    uids_dm |= uids_from_stored_system_body(r["body"])
            profs = db.get_profiles(list(uids_dm))
            peer_label = str(profs.get(peer_id, {}).get("display_name", ""))
            msgs = [self._row_to_payload_dm(r, uid, peer_id, profs) for r in rows]
            await self.send_json_user(
                uid,
                {
                    "type": "history",
                    "scope": "dm",
                    "peer": peer_label,
                    "peer_id": peer_id,
                    "messages": msgs,
                },
            )
            return
        if scope == "group":
            if group_id is None:
                await self.send_json_user(
                    uid, {"type": "error", "code": "bad_request", "message": "缺少 group_id"},
                )
                return
            if not db.user_in_group(group_id, uid):
                await self.send_json_user(
                    uid, {"type": "error", "code": "not_in_group", "message": "您不在该群中"}
                )
                return
            gr = db.get_group_row(group_id)
            if not gr:
                await self.send_json_user(
                    uid, {"type": "error", "code": "group_not_found", "message": "群不存在"}
                )
                return
            gname = str(gr["name"])
            rows = db.fetch_group_history(group_id, HISTORY_LIMIT)
            uids_g: Set[int] = set()
            for r in rows:
                if r["sender_id"] is not None:
                    uids_g.add(int(r["sender_id"]))
                if r["msg_kind"] == "system":
                    uids_g |= uids_from_stored_system_body(r["body"])
            profs = db.get_profiles(list(uids_g))
            msgs = [self._row_to_payload_group(r, group_id, gname, profs) for r in rows]
            await self.send_json_user(
                uid,
                {"type": "history", "scope": "group", "group_id": group_id, "messages": msgs},
            )


manager = ChatManager()


@app.patch("/api/me")
async def api_me_patch(request: Request):
    uid = session_user_id(request)
    if uid is None:
        raise HTTPException(status_code=401, detail="未登录")
    body = await request.json()
    dn = body.get("display_name")
    av = body.get("avatar")
    display_name = str(dn).strip()[:MAX_DISPLAY_NAME] if dn is not None else None
    avatar = str(av) if av is not None else None
    if avatar is not None and avatar == "":
        avatar = ""
    ok, msg = db.update_profile(uid, display_name=display_name, avatar=avatar)
    if not ok:
        raise HTTPException(status_code=400, detail=msg)
    for fid in db.list_friend_ids(uid):
        await manager._send_friend_list(fid)
    for g in db.list_groups_for_user(uid):
        await manager._notify_group_members_list(g["id"])
    await manager.broadcast_json_all(manager._user_list_broadcast())
    await manager.broadcast_json_all({"type": "profile_updated", "user_id": uid})
    if uid in manager._uid_to_ws:
        await manager._send_friend_list(uid)
        await manager._send_group_list(uid)
    u = db.get_user_by_id(uid)
    if not u:
        raise HTTPException(status_code=500, detail="用户丢失")
    return {"user": user_payload(u)}


@app.get("/", response_class=HTMLResponse)
async def index(request: Request):
    return templates.TemplateResponse(request, "index.html")


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    token = websocket.cookies.get(SESSION_COOKIE)
    user_id = db.get_user_from_session(token)
    if user_id is None:
        await websocket.close(code=4401)
        return

    await manager.connect(websocket, user_id)

    try:
        while True:
            data = await websocket.receive_json()
            typ = str(data.get("type", "")).strip()
            cid = str(data.get("cid", "") or "").strip()[:64]

            if typ == "chat_public":
                dup = manager.cached_cid_payload(user_id, cid)
                if dup is not None:
                    await manager.send_json_user(user_id, dup)
                    continue
                msg = str(data.get("message", ""))
                raw_att = data.get("attachment")
                att = raw_att if isinstance(raw_att, dict) else None
                payload = await manager.handle_chat_public(user_id, msg, att, cid)
                manager.remember_cid_payload(user_id, cid, payload)
                continue

            if typ == "chat_dm":
                dup = manager.cached_cid_payload(user_id, cid)
                if dup is not None:
                    await manager.send_json_user(user_id, dup)
                    continue
                to = str(data.get("to", "")).strip()[:NICKNAME_MAX]
                msg = str(data.get("message", ""))
                raw_att_dm = data.get("attachment")
                att_dm = raw_att_dm if isinstance(raw_att_dm, dict) else None
                payload = await manager.handle_chat_dm(user_id, to, msg, att_dm, cid)
                manager.remember_cid_payload(user_id, cid, payload)
                continue

            if typ == "chat_group":
                dup = manager.cached_cid_payload(user_id, cid)
                if dup is not None:
                    await manager.send_json_user(user_id, dup)
                    continue
                gid = int(data.get("group_id", 0))
                msg = str(data.get("message", ""))
                raw_att_g = data.get("attachment")
                att_g = raw_att_g if isinstance(raw_att_g, dict) else None
                payload = await manager.handle_chat_group(user_id, gid, msg, att_g, cid)
                manager.remember_cid_payload(user_id, cid, payload)
                continue

            if typ == "friend_add":
                friend = str(data.get("friend", "")).strip()
                if friend:
                    await manager.add_friend(user_id, friend)
                continue

            if typ == "friend_remove":
                friend = str(data.get("friend", "")).strip()
                if friend:
                    await manager.remove_friend(user_id, friend)
                continue

            if typ == "group_create":
                name = str(data.get("name", ""))
                await manager.handle_group_create(user_id, name)
                continue

            if typ == "group_invite":
                gid = int(data.get("group_id", 0))
                invitee = str(data.get("user", "")).strip()
                await manager.handle_group_invite(user_id, gid, invitee)
                continue

            if typ == "group_leave":
                gid = int(data.get("group_id", 0))
                await manager.handle_group_leave(user_id, gid)
                continue

            if typ == "get_history":
                scope = str(data.get("scope", "public")).strip()
                peer = str(data.get("with", "")).strip()[:NICKNAME_MAX]
                gid: Optional[int] = None
                raw_gid = data.get("group_id")
                if raw_gid is not None and raw_gid != "":
                    try:
                        gid = int(raw_gid)
                    except (TypeError, ValueError):
                        gid = None
                peer_id_hint: Optional[int] = None
                raw_peer = data.get("peer_id")
                if raw_peer is not None and raw_peer != "":
                    try:
                        peer_id_hint = int(raw_peer)
                    except (TypeError, ValueError):
                        peer_id_hint = None
                await manager.handle_get_history(user_id, scope, peer, gid, peer_id_hint)
                continue

    except WebSocketDisconnect:
        await manager.disconnect(websocket)


@app.get("/sw.js", include_in_schema=False)
async def service_worker():
    sw = RESOURCE_DIR / "static" / "sw.js"
    if not sw.exists():
        raise HTTPException(status_code=404)
    return FileResponse(
        str(sw),
        media_type="application/javascript",
        headers={"Cache-Control": "no-cache", "Service-Worker-Allowed": "/"},
    )


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=_guess_port(), reload=False)
