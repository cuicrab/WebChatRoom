/**
 * LAN chat — QID + password, SQLite-backed. WebSocket uses session cookie.
 */

const screenAuth = document.getElementById("screen-auth");
const screenApp = document.getElementById("screen-app");
const tabLogin = document.getElementById("tab-login");
const tabRegister = document.getElementById("tab-register");
const formLogin = document.getElementById("form-login");
const formRegister = document.getElementById("form-register");
const loginError = document.getElementById("login-error");
const regError = document.getElementById("reg-error");
const meQid = document.getElementById("me-qid");
const meDisplayName = document.getElementById("me-display-name");
const meAvatarImg = document.getElementById("me-avatar-img");
const meAvatarLetter = document.getElementById("me-avatar-letter");
const avatarInput = document.getElementById("avatar-input");
const saveProfileBtn = document.getElementById("save-profile-btn");
const logoutBtn = document.getElementById("logout-btn");
const profileHint = document.getElementById("profile-hint");

const friendInput = document.getElementById("friend-input");
const addFriendBtn = document.getElementById("add-friend-btn");
const groupNameInput = document.getElementById("group-name-input");
const createGroupBtn = document.getElementById("create-group-btn");
const friendListEl = document.getElementById("friend-list");
const groupListEl = document.getElementById("group-list");
const navPublic = document.getElementById("nav-public");
const messagesEl = document.getElementById("messages");
const messageInput = document.getElementById("message-input");
const sendBtn = document.getElementById("send-btn");
const statusEl = document.getElementById("status");
const chatTitle = document.getElementById("chat-title");
const chatDesc = document.getElementById("chat-desc");
const groupInvitePanel = document.getElementById("group-invite-panel");
const inviteFriendSelect = document.getElementById("invite-friend-select");
const inviteBtn = document.getElementById("invite-btn");
const leaveGroupBtn = document.getElementById("leave-group-btn");
const attachmentInput = document.getElementById("attachment-input");
const navPublicHint = document.getElementById("nav-public-hint");

const MAX_SEND_FILE = 2 * 1024 * 1024;

const THEME_STORAGE_KEY = "lan-chat-theme";

function applyTheme(theme) {
  const t = theme === "dark" ? "dark" : "fresh";
  document.documentElement.setAttribute("data-theme", t);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, t);
  } catch {
    /* ignore */
  }
  document.querySelectorAll("[data-theme-pick]").forEach((btn) => {
    const pick = btn.getAttribute("data-theme-pick");
    btn.classList.toggle("is-active", pick === t);
  });
}

function initThemeControls() {
  const attr = document.documentElement.getAttribute("data-theme");
  applyTheme(attr === "dark" ? "dark" : "fresh");
  document.body.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-theme-pick]");
    if (!btn) return;
    const pick = btn.getAttribute("data-theme-pick");
    if (pick === "fresh" || pick === "dark") applyTheme(pick);
  });
}

let socket = null;
let joined = false;
/** @type {{ id:number, qid:string, display_name:string, avatar:string|null }} */
let me = null;
let currentUserId = 0;
let currentUser = "";
/** @type {{ kind: 'public' } | { kind: 'dm', peer: string, peerId: number } | { kind: 'group', id: number, name: string }}} */
let view = { kind: "public" };
let friends = [];
/** @type {Array<{id:number,name:string,owner:string,owner_qid?:string,members:Array<{qid:string,name:string}>}>} */
let groupSummaries = [];
/** pending avatar data URL from file, applied on save */
let pendingAvatar = null;
let onlineCount = 0;
/** @type {Set<number>} */
let onlineUserIds = new Set();

async function apiJson(url, options = {}) {
  const r = await fetch(url, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const text = await r.text();
  let j = {};
  try {
    j = text ? JSON.parse(text) : {};
  } catch {
    j = {};
  }
  if (!r.ok) {
    const d = j.detail;
    let msg = r.statusText;
    if (typeof d === "string") msg = d;
    else if (Array.isArray(d)) msg = d.map((x) => x.msg || String(x)).join("; ");
    throw new Error(msg || "请求失败");
  }
  return j;
}

function showAuth() {
  screenAuth.classList.remove("hidden");
  screenApp.classList.add("hidden");
}

function showApp() {
  screenAuth.classList.add("hidden");
  screenApp.classList.remove("hidden");
}

function renderProfile() {
  if (!me) return;
  meQid.textContent = me.qid;
  meDisplayName.value = me.display_name;
  pendingAvatar = null;
  if (me.avatar && String(me.avatar).startsWith("data:image")) {
    meAvatarImg.src = me.avatar;
    meAvatarImg.classList.remove("hidden");
    meAvatarLetter.classList.add("hidden");
  } else {
    meAvatarImg.classList.add("hidden");
    meAvatarLetter.classList.remove("hidden");
    meAvatarLetter.textContent = avatarText(me.display_name);
  }
}

function avatarText(name) {
  if (!name) return "?";
  return String(name).trim().charAt(0).toUpperCase();
}

function bubbleVariantForUser(name) {
  let h = 0;
  const s = String(name || "");
  for (let i = 0; i < s.length; i += 1) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) >>> 0;
  }
  return h % 8;
}

/** 气泡颜色以 QID 为主，昵称变更后仍一致 */
function bubbleVariantFromMessage(data) {
  const key = data.sender_qid || data.sender || "";
  return bubbleVariantForUser(key);
}

/** 元信息：QID 为主，昵称为辅 */
function formatSenderMeta(data) {
  const q = data.sender_qid || "";
  const name = data.sender || "";
  const t = data.time || "";
  if (q) return `[${q}] ${name} · ${t}`.trim();
  return `${name} · ${t}`.trim();
}

function fillAvatarBox(el, label, imageData) {
  el.innerHTML = "";
  if (imageData && String(imageData).startsWith("data:image")) {
    const img = document.createElement("img");
    img.className = "avatar-img";
    img.src = imageData;
    img.alt = label || "";
    el.appendChild(img);
  } else {
    const t = document.createElement("span");
    t.className = "avatar-letter-fallback";
    t.textContent = avatarText(label);
    el.appendChild(t);
  }
}

function applyUserListPayload(data) {
  const users = data.users || [];
  onlineCount =
    typeof data.online_count === "number" ? data.online_count : users.length;
  onlineUserIds = new Set(
    users.map((u) => u.id).filter((id) => id != null && !Number.isNaN(Number(id)))
  );
  friends = friends.map((f) => ({ ...f, online: onlineUserIds.has(f.id) }));
  updateFriendListDOM();
  updatePublicNavHint();
  updateHeader();
}

function updatePublicNavHint() {
  if (navPublicHint) {
    navPublicHint.textContent = joined ? `${onlineCount} 人在线` : "—";
  }
}

function guessFileMime(file) {
  if (file.type) return file.type;
  const n = file.name.toLowerCase();
  if (n.endsWith(".zip")) return "application/zip";
  if (n.endsWith(".pdf")) return "application/pdf";
  if (n.endsWith(".txt")) return "text/plain";
  if (n.endsWith(".md")) return "text/markdown";
  return "application/octet-stream";
}

function appliesToCurrentView(data) {
  if (data.type === "system") {
    if (data.scope === "public") return view.kind === "public";
    if (data.scope === "group") return view.kind === "group" && data.group_id === view.id;
    return false;
  }
  if (data.type === "chat_public") return view.kind === "public";
  if (data.type === "chat_dm") {
    if (view.kind !== "dm") return false;
    const a = Number(data.sender_id);
    const b = Number(data.recipient_id);
    const p = view.peerId;
    const u = currentUserId;
    return (a === u && b === p) || (a === p && b === u);
  }
  if (data.type === "chat_group") {
    return view.kind === "group" && data.group_id === view.id;
  }
  return false;
}

function appendMessage(data) {
  const messageType = data.type || "chat_public";
  const row = document.createElement("div");

  if (messageType === "system") {
    row.className = "msg-row msg-row-system";
    const pill = document.createElement("div");
    pill.className = "msg msg-system";
    pill.textContent = `${data.time || ""} ${data.message || ""}`.trim();
    row.appendChild(pill);
    messagesEl.appendChild(row);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return;
  }

  const sender = data.sender || "";
  const sid = data.sender_id != null ? Number(data.sender_id) : NaN;
  const isSelf =
    (!Number.isNaN(sid) && sid === currentUserId) ||
    (Number.isNaN(sid) && sender === currentUser);
  const variant = bubbleVariantFromMessage(data);
  row.className = `msg-row ${isSelf ? "msg-row-self" : "msg-row-other"}`;
  if (!isSelf) row.classList.add(`msg-bubble-v${variant}`);

  const avatar = document.createElement("div");
  avatar.className = isSelf ? "avatar avatar-self" : `avatar avatar-v${variant}`;
  const avSrc = isSelf ? data.sender_avatar || (me && me.avatar) : data.sender_avatar;
  fillAvatarBox(avatar, sender, avSrc);

  const content = document.createElement("div");
  content.className = "msg-content";

  const meta = document.createElement("div");
  meta.className = `meta ${isSelf ? "meta-self" : "meta-other"}`;
  meta.textContent = formatSenderMeta(data);

  const item = document.createElement("div");
  item.className = isSelf ? "msg msg-self" : `msg msg-other msg-other-v${variant}`;

  const body = document.createElement("div");
  body.className = "msg-body";
  const att = data.attachment;
  if (att && att.data) {
    const mime = String(att.mime || "application/octet-stream")
      .split(";")[0]
      .trim()
      .toLowerCase();
    const fname = att.name || "file";
    const src = `data:${mime};base64,${String(att.data)}`;
    const msgText = data.message != null ? String(data.message).trim() : "";
    if (msgText && msgText !== fname) {
      const cap = document.createElement("div");
      cap.className = "msg-caption";
      cap.textContent = msgText;
      body.appendChild(cap);
    }
    if (mime.startsWith("image/")) {
      const img = document.createElement("img");
      img.className = "msg-attach-img";
      img.src = src;
      img.alt = fname;
      body.appendChild(img);
    } else {
      const a = document.createElement("a");
      a.className = "msg-attach-file";
      a.href = src;
      a.download = fname;
      a.textContent = `下载：${fname}`;
      body.appendChild(a);
    }
  } else {
    body.textContent = data.message != null ? String(data.message) : "";
  }

  item.appendChild(body);
  content.appendChild(meta);
  content.appendChild(item);

  if (isSelf) {
    row.appendChild(content);
    row.appendChild(avatar);
  } else {
    row.appendChild(avatar);
    row.appendChild(content);
  }

  messagesEl.appendChild(row);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function renderHistory(messages) {
  messagesEl.innerHTML = "";
  (messages || []).forEach((m) => {
    if (
      m.type === "system" ||
      m.type === "chat_public" ||
      m.type === "chat_dm" ||
      m.type === "chat_group"
    ) {
      appendMessage(m);
    }
  });
}

function syncDmPeerTitle() {
  if (view.kind !== "dm") return;
  const f = friends.find((x) => x.id === view.peerId);
  if (f) {
    view = { kind: "dm", peer: f.name, peerId: f.id };
    updateHeader();
  }
}

function updateNavActive() {
  navPublic.classList.toggle("is-active", view.kind === "public");
  document.querySelectorAll("[data-dm-peer]").forEach((el) => {
    const id = parseInt(el.getAttribute("data-dm-peer"), 10);
    el.classList.toggle("is-active", view.kind === "dm" && view.peerId === id);
  });
  document.querySelectorAll("[data-group-id]").forEach((el) => {
    const id = parseInt(el.getAttribute("data-group-id"), 10);
    el.classList.toggle("is-active", view.kind === "group" && view.id === id);
  });
}

function updateHeader() {
  leaveGroupBtn.hidden = view.kind !== "group";
  groupInvitePanel.hidden = view.kind !== "group";
  if (view.kind === "public") {
    chatTitle.textContent = "公共频道";
    chatDesc.textContent = `当前 ${onlineCount} 人在线 · 历史记录保存在本机数据库`;
  } else if (view.kind === "dm") {
    const peerOn = onlineUserIds.has(view.peerId);
    chatTitle.textContent = `私聊 · ${view.peer}`;
    chatDesc.textContent = peerOn ? "对方在线 · 仅双方可见" : "对方离线 · 仅双方可见";
  } else {
    chatTitle.textContent = `群聊 · ${view.name}`;
    chatDesc.textContent = `群成员可见 · ID ${view.id}`;
  }
  updateInviteSelect();
}

function currentGroupMembers() {
  if (view.kind !== "group") return [];
  const g = groupSummaries.find((x) => x.id === view.id);
  return g ? g.members : [];
}

function groupMemberQidSet(members) {
  const set = new Set();
  (members || []).forEach((m) => {
    if (typeof m === "string") set.add(String(m).toLowerCase());
    else if (m && m.qid) set.add(String(m.qid).toLowerCase());
  });
  return set;
}

function updateInviteSelect() {
  inviteFriendSelect.innerHTML = "";
  if (view.kind !== "group") return;
  const qids = groupMemberQidSet(currentGroupMembers());
  const opts = friends.filter(
    (f) => f.qid && !qids.has(String(f.qid).toLowerCase())
  );
  opts.forEach((f) => {
    const o = document.createElement("option");
    o.value = f.qid || f.name;
    o.textContent = `${f.name} (${f.qid})${f.online ? " 在线" : ""}`;
    inviteFriendSelect.appendChild(o);
  });
  inviteBtn.disabled = opts.length === 0 || !joined;
}

function requestHistoryForCurrent() {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  if (view.kind === "public") {
    socket.send(JSON.stringify({ type: "get_history", scope: "public" }));
  } else if (view.kind === "dm") {
    socket.send(
      JSON.stringify({
        type: "get_history",
        scope: "dm",
        with: view.peer,
        peer_id: view.peerId,
      })
    );
  } else if (view.kind === "group") {
    socket.send(JSON.stringify({ type: "get_history", scope: "group", group_id: view.id }));
  }
}

function setView(next) {
  view = next;
  updateNavActive();
  updateHeader();
  messagesEl.innerHTML = "";
  requestHistoryForCurrent();
}

function updateFriendListDOM() {
  friendListEl.innerHTML = "";
  friends.forEach((f) => {
    const li = document.createElement("li");
    li.className = "nav-list-item";
    const openDm = document.createElement("button");
    openDm.type = "button";
    openDm.className = "nav-list-main";
    openDm.setAttribute("data-dm-peer", String(f.id));
    openDm.setAttribute("data-online", f.online ? "1" : "0");
    openDm.textContent = f.name;
    openDm.disabled = !joined;
    openDm.addEventListener("click", () => {
      if (!joined) return;
      setView({ kind: "dm", peer: f.name, peerId: f.id });
    });

    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "nav-list-action";
    rm.textContent = "删";
    rm.title = "删除好友";
    rm.disabled = !joined;
    rm.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify({ type: "friend_remove", friend: f.name }));
    });

    li.appendChild(openDm);
    li.appendChild(rm);
    friendListEl.appendChild(li);
  });
  syncDmPeerTitle();
  updateNavActive();
  updateInviteSelect();
}

function updateGroupListDOM() {
  groupListEl.innerHTML = "";
  groupSummaries.forEach((g) => {
    const li = document.createElement("li");
    li.className = "nav-list-item";
    const openG = document.createElement("button");
    openG.type = "button";
    openG.className = "nav-list-main";
    openG.setAttribute("data-group-id", String(g.id));
    const mc = Array.isArray(g.members) ? g.members.length : 0;
    openG.textContent = `${g.name} (${mc}人)`;
    openG.disabled = !joined;
    openG.addEventListener("click", () => {
      if (!joined) return;
      setView({ kind: "group", id: g.id, name: g.name });
    });
    li.appendChild(openG);
    groupListEl.appendChild(li);
  });
  updateNavActive();
}

function setConnectedUI(connected) {
  joined = connected;
  messageInput.disabled = !connected;
  sendBtn.disabled = !connected;
  if (attachmentInput) attachmentInput.disabled = !connected;
  addFriendBtn.disabled = !connected;
  createGroupBtn.disabled = !connected;
  friendInput.disabled = !connected;
  groupNameInput.disabled = !connected;
  navPublic.disabled = !connected;
  document.querySelectorAll(".nav-list-main").forEach((el) => {
    el.disabled = !connected;
  });
  document.querySelectorAll(".nav-list-action").forEach((el) => {
    el.disabled = !connected;
  });
}

function connectWs() {
  if (socket && socket.readyState === WebSocket.OPEN) return;
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  const wsUrl = `${protocol}://${window.location.host}/ws`;
  socket = new WebSocket(wsUrl);

  socket.onopen = () => {
    currentUser = me.display_name;
    currentUserId = me.id;
    setConnectedUI(true);
    statusEl.textContent = `已连接：${me.display_name} · 全站 ${onlineCount} 人在线`;
    view = { kind: "public" };
    updateNavActive();
    updatePublicNavHint();
    updateHeader();
    requestHistoryForCurrent();
    messageInput.focus();
  };

  socket.onmessage = (event) => {
    const data = JSON.parse(event.data);

    if (data.type === "error") {
      statusEl.textContent = data.message || "错误";
      if (data.code === "session_replaced") {
        joined = false;
        setConnectedUI(false);
        alert(data.message || "连接已断开");
      }
      return;
    }

    if (data.type === "history") {
      if (data.scope === "public" && view.kind === "public") {
        renderHistory(data.messages);
      } else if (
        data.scope === "dm" &&
        view.kind === "dm" &&
        data.peer_id === view.peerId
      ) {
        renderHistory(data.messages);
        if (data.peer && data.peer !== view.peer) {
          view = { kind: "dm", peer: data.peer, peerId: view.peerId };
          updateHeader();
          updateNavActive();
        }
      } else if (
        data.scope === "group" &&
        view.kind === "group" &&
        data.group_id === view.id
      ) {
        renderHistory(data.messages);
      }
      return;
    }

    if (data.type === "profile_updated") {
      if (joined) {
        syncDmPeerTitle();
        requestHistoryForCurrent();
      }
      return;
    }

    if (data.type === "user_list") {
      applyUserListPayload(data);
      if (me) {
        statusEl.textContent = `已连接：${me.display_name} · 全站 ${onlineCount} 人在线`;
      }
      return;
    }

    if (
      data.type === "friend_list" &&
      me &&
      (String(data.owner_qid || "").toLowerCase() === String(me.qid).toLowerCase() ||
        (!data.owner_qid && data.owner === me.display_name))
    ) {
      friends = data.friends || [];
      updateFriendListDOM();
      return;
    }

    if (data.type === "group_list") {
      groupSummaries = data.groups || [];
      updateGroupListDOM();
      updateHeader();
      return;
    }

    if (data.type === "group_removed") {
      groupSummaries = groupSummaries.filter((g) => g.id !== data.group_id);
      updateGroupListDOM();
      if (view.kind === "group" && view.id === data.group_id) {
        setView({ kind: "public" });
      }
      return;
    }

    if (
      data.type === "system" ||
      data.type === "chat_public" ||
      data.type === "chat_dm" ||
      data.type === "chat_group"
    ) {
      if (appliesToCurrentView(data)) {
        appendMessage(data);
      }
      return;
    }
  };

  socket.onclose = (ev) => {
    joined = false;
    setConnectedUI(false);
    if (ev.code === 4401) {
      statusEl.textContent = "未登录或会话失效，请重新登录";
      showAuth();
      return;
    }
    statusEl.textContent = "连接已断开";
  };

  socket.onerror = () => {
    statusEl.textContent = "连接失败";
  };
}

async function saveProfile() {
  profileHint.textContent = "";
  const display_name = meDisplayName.value.trim();
  const body = { display_name };
  if (pendingAvatar) {
    body.avatar = pendingAvatar;
  }
  try {
    const { user } = await apiJson("/api/me", {
      method: "PATCH",
      body: JSON.stringify(body),
    });
    me = user;
    currentUser = user.display_name;
    renderProfile();
    profileHint.textContent = "已保存";
    if (joined) {
      syncDmPeerTitle();
      requestHistoryForCurrent();
    }
    setTimeout(() => {
      profileHint.textContent = "";
    }, 2000);
  } catch (e) {
    profileHint.textContent = e.message || "保存失败";
  }
}

async function logout() {
  try {
    await apiJson("/api/logout", { method: "POST" });
  } catch {
    /* ignore */
  }
  if (socket) {
    socket.close();
    socket = null;
  }
  me = null;
  currentUserId = 0;
  currentUser = "";
  onlineCount = 0;
  onlineUserIds = new Set();
  friends = [];
  groupSummaries = [];
  friendListEl.innerHTML = "";
  groupListEl.innerHTML = "";
  messagesEl.innerHTML = "";
  view = { kind: "public" };
  updatePublicNavHint();
  showAuth();
}

function sendMessage() {
  const text = messageInput.value.trim();
  if (!text || !socket || socket.readyState !== WebSocket.OPEN) return;

  if (view.kind === "public") {
    socket.send(JSON.stringify({ type: "chat_public", message: text }));
  } else if (view.kind === "dm") {
    socket.send(JSON.stringify({ type: "chat_dm", to: view.peer, message: text }));
  } else if (view.kind === "group") {
    socket.send(JSON.stringify({ type: "chat_group", group_id: view.id, message: text }));
  }
  messageInput.value = "";
}

function sendWithAttachment(attachment) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  const caption = messageInput.value.trim().slice(0, 2000);
  const payload = { message: caption, attachment };
  if (view.kind === "public") {
    socket.send(JSON.stringify({ type: "chat_public", ...payload }));
  } else if (view.kind === "dm") {
    socket.send(JSON.stringify({ type: "chat_dm", to: view.peer, ...payload }));
  } else if (view.kind === "group") {
    socket.send(JSON.stringify({ type: "chat_group", group_id: view.id, ...payload }));
  }
  messageInput.value = "";
}

function handleAttachmentFile(file) {
  if (!file || !socket || socket.readyState !== WebSocket.OPEN) return;
  if (file.size > MAX_SEND_FILE) {
    statusEl.textContent = "文件不能超过 2MB";
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const result = String(reader.result || "");
    let mime = guessFileMime(file);
    let data = result;
    const b64Mark = ";base64,";
    const bi = result.indexOf(b64Mark);
    if (bi !== -1 && result.startsWith("data:")) {
      const meta = result.slice(5, bi);
      mime = meta.split(";")[0].trim() || mime;
      data = result.slice(bi + b64Mark.length).replace(/\s/g, "");
    } else if (result.startsWith("data:")) {
      const comma = result.indexOf(",");
      if (comma > 0) data = result.slice(comma + 1).replace(/\s/g, "");
    }
    sendWithAttachment({ mime, name: file.name, data });
    statusEl.textContent = `已连接：${me.display_name} · 全站 ${onlineCount} 人在线`;
  };
  reader.onerror = () => {
    statusEl.textContent = "读取文件失败";
  };
  reader.readAsDataURL(file);
}

function addFriend() {
  const friend = friendInput.value.trim();
  if (!friend || !socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ type: "friend_add", friend }));
  friendInput.value = "";
}

function createGroup() {
  const name = groupNameInput.value.trim();
  if (!name || !socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ type: "group_create", name }));
  groupNameInput.value = "";
}

function inviteToGroup() {
  const user = inviteFriendSelect.value;
  if (!user || view.kind !== "group" || !socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ type: "group_invite", group_id: view.id, user }));
}

function leaveGroup() {
  if (view.kind !== "group" || !socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ type: "group_leave", group_id: view.id }));
  setView({ kind: "public" });
}

tabLogin.addEventListener("click", () => {
  tabLogin.classList.add("is-active");
  tabRegister.classList.remove("is-active");
  formLogin.classList.remove("hidden");
  formRegister.classList.add("hidden");
  loginError.hidden = true;
  regError.hidden = true;
});

tabRegister.addEventListener("click", () => {
  tabRegister.classList.add("is-active");
  tabLogin.classList.remove("is-active");
  formRegister.classList.remove("hidden");
  formLogin.classList.add("hidden");
  loginError.hidden = true;
  regError.hidden = true;
});

formLogin.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.hidden = true;
  const qid = document.getElementById("login-qid").value.trim();
  const password = document.getElementById("login-password").value;
  try {
    const { user } = await apiJson("/api/login", {
      method: "POST",
      body: JSON.stringify({ qid, password }),
    });
    me = user;
    currentUserId = user.id;
    currentUser = user.display_name;
    showApp();
    renderProfile();
    connectWs();
  } catch (err) {
    loginError.textContent = err.message || "登录失败";
    loginError.hidden = false;
  }
});

formRegister.addEventListener("submit", async (e) => {
  e.preventDefault();
  regError.hidden = true;
  const qid = document.getElementById("reg-qid").value.trim();
  const password = document.getElementById("reg-password").value;
  const display_name = document.getElementById("reg-display").value.trim();
  try {
    const { user } = await apiJson("/api/register", {
      method: "POST",
      body: JSON.stringify({ qid, password, display_name }),
    });
    me = user;
    currentUserId = user.id;
    currentUser = user.display_name;
    showApp();
    renderProfile();
    connectWs();
  } catch (err) {
    regError.textContent = err.message || "注册失败";
    regError.hidden = false;
  }
});

logoutBtn.addEventListener("click", logout);
saveProfileBtn.addEventListener("click", saveProfile);
avatarInput.addEventListener("change", (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file || !file.type.startsWith("image/")) return;
  if (file.size > 200 * 1024) {
    profileHint.textContent = "图片请小于 200KB";
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    pendingAvatar = String(reader.result || "");
    meAvatarImg.src = pendingAvatar;
    meAvatarImg.classList.remove("hidden");
    meAvatarLetter.classList.add("hidden");
    profileHint.textContent = "头像已选，点击保存资料生效";
  };
  reader.readAsDataURL(file);
  e.target.value = "";
});

sendBtn.addEventListener("click", sendMessage);
if (attachmentInput) {
  attachmentInput.addEventListener("change", (e) => {
    const input = e.target;
    const file = input.files && input.files[0];
    input.value = "";
    if (file) handleAttachmentFile(file);
  });
}
addFriendBtn.addEventListener("click", addFriend);
createGroupBtn.addEventListener("click", createGroup);
inviteBtn.addEventListener("click", inviteToGroup);
leaveGroupBtn.addEventListener("click", leaveGroup);

navPublic.addEventListener("click", () => {
  if (!joined) return;
  setView({ kind: "public" });
});

messageInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

friendInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") addFriend();
});

groupNameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") createGroup();
});

meDisplayName.addEventListener("keydown", (e) => {
  if (e.key === "Enter") saveProfile();
});

async function boot() {
  try {
    const { user } = await apiJson("/api/me");
    me = user;
    currentUserId = user.id;
    currentUser = user.display_name;
    showApp();
    renderProfile();
    connectWs();
  } catch {
    showAuth();
  }
}

initThemeControls();
boot();
