"""SQLite persistence for users, sessions, friends, groups, messages."""

from __future__ import annotations

import hashlib
import os
import secrets
import sqlite3
import sys
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple


def _default_db_path() -> Path:
    env_db = os.environ.get("CHATROOM_DB_PATH", "").strip()
    if env_db:
        return Path(env_db).expanduser().resolve()
    # 打包为独立可执行文件时，数据库放在可执行文件同目录，方便备份与迁移
    if getattr(sys, "frozen", False):
        base = Path(sys.executable).resolve().parent
    else:
        base = Path(__file__).resolve().parent
    return base / "data" / "chat.db"


DB_PATH = _default_db_path()

MAX_DISPLAY_NAME = 20
MAX_QID_LEN = 16
MIN_QID_LEN = 4
MAX_AVATAR_BYTES = 400_000  # ~300KB base64 text


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with get_conn() as conn:
        conn.executescript(
            """
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                qid TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                password_salt TEXT NOT NULL,
                display_name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                avatar TEXT,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_users_display ON users(display_name COLLATE NOCASE);

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

            CREATE TABLE IF NOT EXISTS friendships (
                user_low INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                user_high INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                PRIMARY KEY (user_low, user_high),
                CHECK (user_low < user_high)
            );

            CREATE TABLE IF NOT EXISTS chat_groups (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                owner_id INTEGER NOT NULL REFERENCES users(id),
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS group_members (
                group_id INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                PRIMARY KEY (group_id, user_id)
            );

            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                scope TEXT NOT NULL CHECK (scope IN ('public', 'dm', 'group')),
                group_id INTEGER REFERENCES chat_groups(id) ON DELETE CASCADE,
                dm_low INTEGER REFERENCES users(id) ON DELETE SET NULL,
                dm_high INTEGER REFERENCES users(id) ON DELETE SET NULL,
                sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                body TEXT NOT NULL DEFAULT '',
                msg_kind TEXT NOT NULL DEFAULT 'text' CHECK (msg_kind IN ('text', 'system')),
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_msg_public ON messages(created_at) WHERE scope = 'public';
            CREATE INDEX IF NOT EXISTS idx_msg_dm ON messages(dm_low, dm_high, created_at);
            CREATE INDEX IF NOT EXISTS idx_msg_group ON messages(group_id, created_at);
            """
        )
        cols = {str(r["name"]) for r in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "is_guest" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0")


@contextmanager
def get_conn():
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _hash_password(password: str, salt_hex: str) -> str:
    salt = bytes.fromhex(salt_hex)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 200_000)
    return dk.hex()


def register_user(qid: str, password: str, display_name: str) -> Tuple[bool, str]:
    qid = qid.strip()
    display_name = display_name.strip()[:MAX_DISPLAY_NAME]
    if not (MIN_QID_LEN <= len(qid) <= MAX_QID_LEN and qid.isalnum()):
        return False, f"QID 需为 {MIN_QID_LEN}-{MAX_QID_LEN} 位字母或数字"
    if len(password) < 6:
        return False, "密码至少 6 位"
    if not display_name:
        return False, "昵称不能为空"
    if len(display_name) > MAX_DISPLAY_NAME:
        return False, f"昵称最多 {MAX_DISPLAY_NAME} 字"

    salt_hex = secrets.token_hex(16)
    pw_hash = _hash_password(password, salt_hex)
    now = _iso(_utc_now())
    try:
        with get_conn() as conn:
            conn.execute(
                "INSERT INTO users (qid, password_hash, password_salt, display_name, avatar, created_at) VALUES (?,?,?,?,?,?)",
                (qid.lower(), pw_hash, salt_hex, display_name, None, now),
            )
        return True, "ok"
    except sqlite3.IntegrityError as e:
        msg = str(e).lower()
        if "qid" in msg or "unique" in msg:
            if "qid" in msg:
                return False, "该 QID 已被注册"
            return False, "该昵称已被使用"
        return False, "注册失败：昵称或 QID 已存在"


GUEST_NAME_PREFIX = "邻居-"


def _generate_guest_qid() -> str:
    return "g" + "".join(secrets.choice("0123456789") for _ in range(7))


def create_guest_user(display_name: str = "") -> Tuple[Optional[int], str]:
    """Create a passwordless temporary account. Empty display_name -> auto-generated name."""
    name = display_name.strip()[:MAX_DISPLAY_NAME]
    auto_name = not name
    salt_hex = secrets.token_hex(16)
    pw_hash = _hash_password(secrets.token_urlsafe(24), salt_hex)
    now = _iso(_utc_now())
    for _ in range(50):
        candidate = f"{GUEST_NAME_PREFIX}{secrets.randbelow(10000):04d}" if auto_name else name
        qid = _generate_guest_qid()
        try:
            with get_conn() as conn:
                cur = conn.execute(
                    """
                    INSERT INTO users (qid, password_hash, password_salt, display_name, avatar, created_at, is_guest)
                    VALUES (?,?,?,?,?,?,1)
                    """,
                    (qid, pw_hash, salt_hex, candidate, None, now),
                )
                return int(cur.lastrowid), "ok"
        except sqlite3.IntegrityError as e:
            msg = str(e).lower()
            if "qid" in msg:
                continue
            if auto_name:
                continue
            return None, "该昵称已被使用，请换一个或留空自动生成"
    return None, "生成临时昵称失败，请手动输入昵称"


def verify_login(qid: str, password: str) -> Optional[int]:
    qid = qid.strip().lower()
    if not qid:
        return None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id, password_hash, password_salt FROM users WHERE qid = ? COLLATE NOCASE",
            (qid,),
        ).fetchone()
        if not row:
            return None
        if _hash_password(password, row["password_salt"]) != row["password_hash"]:
            return None
        return int(row["id"])


def get_user_by_id(uid: int) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id, qid, display_name, avatar, is_guest, created_at FROM users WHERE id = ?",
            (uid,),
        ).fetchone()
        if not row:
            return None
        return dict(row)


def get_user_id_by_display(name: str) -> Optional[int]:
    name = name.strip()
    if not name:
        return None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id FROM users WHERE display_name = ? COLLATE NOCASE LIMIT 1",
            (name,),
        ).fetchone()
        return int(row["id"]) if row else None


def get_user_id_by_qid(qid: str) -> Optional[int]:
    qid = qid.strip().lower()
    if not qid:
        return None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id FROM users WHERE qid = ? COLLATE NOCASE LIMIT 1",
            (qid,),
        ).fetchone()
        return int(row["id"]) if row else None


def resolve_friend_identifier(s: str) -> Optional[int]:
    """Resolve add-friend input: display name (unique) or QID."""
    s = s.strip()
    if not s:
        return None
    uid = get_user_id_by_display(s)
    if uid is not None:
        return uid
    return get_user_id_by_qid(s)


def get_display_name(uid: int) -> str:
    with get_conn() as conn:
        row = conn.execute("SELECT display_name FROM users WHERE id = ?", (uid,)).fetchone()
        return str(row["display_name"]) if row else ""


def display_names_for_ids(ids: Iterable[int]) -> Dict[int, str]:
    ids = list(set(ids))
    if not ids:
        return {}
    placeholders = ",".join("?" * len(ids))
    with get_conn() as conn:
        rows = conn.execute(
            f"SELECT id, display_name FROM users WHERE id IN ({placeholders})",
            ids,
        ).fetchall()
        return {int(r["id"]): str(r["display_name"]) for r in rows}


def get_profiles(ids: Iterable[int]) -> Dict[int, Dict[str, Any]]:
    ids = list(set(ids))
    if not ids:
        return {}
    placeholders = ",".join("?" * len(ids))
    with get_conn() as conn:
        rows = conn.execute(
            f"SELECT id, qid, display_name, avatar, is_guest FROM users WHERE id IN ({placeholders})",
            ids,
        ).fetchall()
        return {
            int(r["id"]): {
                "qid": r["qid"],
                "display_name": r["display_name"],
                "avatar": r["avatar"],
                "is_guest": bool(r["is_guest"]),
            }
            for r in rows
        }


def update_profile(uid: int, display_name: Optional[str] = None, avatar: Optional[str] = None) -> Tuple[bool, str]:
    if display_name is not None:
        display_name = display_name.strip()[:MAX_DISPLAY_NAME]
        if not display_name:
            return False, "昵称不能为空"
    if avatar is not None:
        if len(avatar) > MAX_AVATAR_BYTES:
            return False, "头像过大，请选择更小的图片"
    sets: List[str] = []
    args: List[Any] = []
    if display_name is not None:
        sets.append("display_name = ?")
        args.append(display_name)
    if avatar is not None:
        sets.append("avatar = ?")
        args.append(avatar if avatar else None)
    if not sets:
        return True, "ok"
    args.append(uid)
    try:
        with get_conn() as conn:
            conn.execute(f"UPDATE users SET {', '.join(sets)} WHERE id = ?", args)
        return True, "ok"
    except sqlite3.IntegrityError:
        return False, "该昵称已被他人使用"


def create_session(user_id: int, days: int = 14) -> str:
    token = secrets.token_urlsafe(32)
    exp = _iso(_utc_now() + timedelta(days=days))
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)",
            (token, user_id, exp),
        )
    return token


def delete_session(token: str) -> None:
    if not token:
        return
    with get_conn() as conn:
        conn.execute("DELETE FROM sessions WHERE token = ?", (token,))


def get_user_from_session(token: Optional[str]) -> Optional[int]:
    if not token:
        return None
    now = _iso(_utc_now())
    with get_conn() as conn:
        row = conn.execute(
            "SELECT user_id, expires_at FROM sessions WHERE token = ?",
            (token,),
        ).fetchone()
        if not row:
            return None
        if row["expires_at"] < now:
            conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
            return None
        return int(row["user_id"])


def pair_key(a: int, b: int) -> Tuple[int, int]:
    return (a, b) if a < b else (b, a)


def add_friendship(uid: int, fid: int) -> None:
    if uid == fid:
        return
    lo, hi = pair_key(uid, fid)
    now = _iso(_utc_now())
    with get_conn() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO friendships (user_low, user_high, created_at) VALUES (?,?,?)",
            (lo, hi, now),
        )


def remove_friendship(uid: int, fid: int) -> None:
    lo, hi = pair_key(uid, fid)
    with get_conn() as conn:
        conn.execute("DELETE FROM friendships WHERE user_low = ? AND user_high = ?", (lo, hi))


def list_friend_ids(uid: int) -> List[int]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT CASE WHEN user_low = ? THEN user_high ELSE user_low END AS fid
            FROM friendships WHERE user_low = ? OR user_high = ?
            """,
            (uid, uid, uid),
        ).fetchall()
        return [int(r["fid"]) for r in rows]


def create_group(owner_id: int, name: str) -> int:
    name = name.strip()[:40]
    now = _iso(_utc_now())
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO chat_groups (name, owner_id, created_at) VALUES (?,?,?)",
            (name, owner_id, now),
        )
        gid = int(cur.lastrowid)
        conn.execute(
            "INSERT INTO group_members (group_id, user_id) VALUES (?,?)",
            (gid, owner_id),
        )
        return gid


def get_group_row(gid: int) -> Optional[sqlite3.Row]:
    with get_conn() as conn:
        return conn.execute("SELECT * FROM chat_groups WHERE id = ?", (gid,)).fetchone()


def list_group_member_ids(gid: int) -> List[int]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT user_id FROM group_members WHERE group_id = ? ORDER BY user_id",
            (gid,),
        ).fetchall()
        return [int(r["user_id"]) for r in rows]


def user_in_group(gid: int, uid: int) -> bool:
    with get_conn() as conn:
        r = conn.execute(
            "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?",
            (gid, uid),
        ).fetchone()
        return r is not None


def add_group_member(gid: int, uid: int) -> None:
    with get_conn() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?,?)",
            (gid, uid),
        )


def remove_group_member(gid: int, uid: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM group_members WHERE group_id = ? AND user_id = ?", (gid, uid))


def list_groups_for_user(uid: int) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT g.id, g.name, g.owner_id
            FROM chat_groups g
            INNER JOIN group_members m ON m.group_id = g.id
            WHERE m.user_id = ?
            ORDER BY g.id
            """,
            (uid,),
        ).fetchall()
    out = []
    for r in rows:
        mids = list_group_member_ids(int(r["id"]))
        out.append(
            {
                "id": int(r["id"]),
                "name": r["name"],
                "owner_id": int(r["owner_id"]),
                "member_ids": mids,
            }
        )
    return out


def delete_group_if_empty(gid: int) -> bool:
    with get_conn() as conn:
        n = conn.execute("SELECT COUNT(*) AS c FROM group_members WHERE group_id = ?", (gid,)).fetchone()
        if n and int(n["c"]) == 0:
            conn.execute("DELETE FROM messages WHERE scope = 'group' AND group_id = ?", (gid,))
            conn.execute("DELETE FROM chat_groups WHERE id = ?", (gid,))
            return True
    return False


def delete_group_cascade(gid: int) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM messages WHERE scope = 'group' AND group_id = ?", (gid,))
        conn.execute("DELETE FROM group_members WHERE group_id = ?", (gid,))
        conn.execute("DELETE FROM chat_groups WHERE id = ?", (gid,))


def set_group_owner(gid: int, owner_id: int) -> None:
    with get_conn() as conn:
        conn.execute("UPDATE chat_groups SET owner_id = ? WHERE id = ?", (owner_id, gid))


def insert_message(
    scope: str,
    sender_id: Optional[int],
    body: str,
    *,
    group_id: Optional[int] = None,
    dm_low: Optional[int] = None,
    dm_high: Optional[int] = None,
    msg_kind: str = "text",
) -> int:
    now = _iso(_utc_now())
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO messages (scope, group_id, dm_low, dm_high, sender_id, body, msg_kind, created_at)
            VALUES (?,?,?,?,?,?,?,?)
            """,
            (scope, group_id, dm_low, dm_high, sender_id, body, msg_kind, now),
        )
        return int(cur.lastrowid)


def fetch_public_history(limit: int = 200) -> List[sqlite3.Row]:
    with get_conn() as conn:
        return list(
            conn.execute(
                """
                SELECT id, scope, sender_id, body, msg_kind, created_at
                FROM messages
                WHERE scope = 'public'
                ORDER BY id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        )[::-1]


def fetch_dm_history(uid: int, peer_id: int, limit: int = 200) -> List[sqlite3.Row]:
    lo, hi = pair_key(uid, peer_id)
    with get_conn() as conn:
        return list(
            conn.execute(
                """
                SELECT id, scope, sender_id, body, msg_kind, created_at
                FROM messages
                WHERE scope = 'dm' AND dm_low = ? AND dm_high = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (lo, hi, limit),
            ).fetchall()
        )[::-1]


def fetch_group_history(gid: int, limit: int = 200) -> List[sqlite3.Row]:
    with get_conn() as conn:
        return list(
            conn.execute(
                """
                SELECT id, scope, group_id, sender_id, body, msg_kind, created_at
                FROM messages
                WHERE scope = 'group' AND group_id = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (gid, limit),
            ).fetchall()
        )[::-1]
