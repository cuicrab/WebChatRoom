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
const mobileBackBtn = document.getElementById("mobile-back-btn");
const meQidLabel = document.getElementById("me-qid-label");
const profileModal = document.getElementById("profile-modal");
const profileModalClose = document.getElementById("profile-modal-close");
const profileBtn = document.getElementById("profile-btn");
const profileBtnMobile = document.getElementById("profile-btn-mobile");
const railJoinBtn = document.getElementById("rail-join-btn");
const guestForm = document.getElementById("form-guest");
const guestDisplayInput = document.getElementById("guest-display");
const guestError = document.getElementById("guest-error");
const authJoinBtn = document.getElementById("auth-join-btn");
const appJoinBtn = document.getElementById("app-join-btn");
const joinModal = document.getElementById("join-modal");
const joinModalClose = document.getElementById("join-modal-close");
const joinQrEl = document.getElementById("join-qr");
const joinUrlsEl = document.getElementById("join-urls");
const joinHintEl = document.getElementById("join-hint");
const reconnectBtn = document.getElementById("reconnect-btn");

const MAX_SEND_FILE = 2 * 1024 * 1024;
const IMAGE_COMPRESS_TARGET = Math.floor(1.9 * 1024 * 1024); // 压缩后目标大小，留出余量低于服务端 2MB 上限
const IMAGE_MAX_DIMENSION = 2560; // 最长边超过该值的图片也会自动缩小

const THEME_STORAGE_KEY = "lan-chat-theme";
const QUEUE_STORAGE_KEY = "lan-chat-pending-v1";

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
    if (btn) {
      const pick = btn.getAttribute("data-theme-pick");
      if (pick === "fresh" || pick === "dark") applyTheme(pick);
      return;
    }
    const toggle = e.target.closest("[data-theme-toggle]");
    if (toggle) {
      const cur = document.documentElement.getAttribute("data-theme");
      applyTheme(cur === "dark" ? "fresh" : "dark");
    }
  });
}

let socket = null;
let joined = false;
/** @type {{ id:number, qid:string, display_name:string, avatar:string|null, is_guest?:boolean }} */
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

let reconnectTimer = null;
let reconnectCountdown = null;
let reconnectAttempts = 0;
let intentionalClose = false;
let replacedByOther = false;
let firstConnect = true;
/** cids sent on the current connection, awaiting server echo */
let inflightCids = new Set();
/** @type {Array<{cid:string,type:string,viewKey:string,payload:object,createdAt:number}>} */
let pendingQueue = loadPendingQueue();

function timeFromTs(ts) {
  const d = new Date(ts || Date.now());
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function loadPendingQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_STORAGE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x) => x && x.cid && x.type) : [];
  } catch {
    return [];
  }
}

function savePendingQueue() {
  try {
    localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(pendingQueue));
  } catch {
    /* 含大附件时可能超出本地存储配额：保留内存队列继续工作 */
  }
}

function newCid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function currentViewKey() {
  if (view.kind === "dm") return `dm:${view.peerId}`;
  if (view.kind === "group") return `group:${view.id}`;
  return "public";
}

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

/** 手机端两页式布局：false=列表页（侧栏全屏），true=聊天页（聊天区全屏） */
function setMobileChatOpen(open) {
  screenApp.classList.toggle("is-chat-open", !!open);
}

function renderProfile() {
  if (!me) return;
  if (meQidLabel) meQidLabel.textContent = me.is_guest ? "身份" : "QID";
  meQid.textContent = me.is_guest ? "临时身份" : me.qid;
  meDisplayName.value = me.display_name;
  pendingAvatar = null;
  if (me.is_guest) {
    profileHint.textContent = "临时身份仅保存在本设备，改个昵称即可使用";
  } else {
    profileHint.textContent = "";
  }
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

/** 元信息：QID 为主，昵称为辅；临时身份不显示随机 QID */
function formatSenderMeta(data) {
  const q = data.sender_is_guest ? "" : data.sender_qid || "";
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
  if (isSelf && data.cid) {
    const status = document.createElement("div");
    status.className = "msg-status";
    status.textContent = "已送达";
    content.appendChild(status);
  }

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
  renderPendingForCurrentView();
}

function pendingPreview(item) {
  const p = item.payload || {};
  if (p.attachment) {
    return p.message ? String(p.message) : `[附件] ${p.attachment.name || "文件"}`;
  }
  return String(p.message || "");
}

function buildSelfBubbleRow(data) {
  const row = document.createElement("div");
  row.className = "msg-row msg-row-self";
  const avatar = document.createElement("div");
  avatar.className = "avatar avatar-self";
  const avSrc = data.sender_avatar || (me && me.avatar);
  fillAvatarBox(avatar, data.sender || (me && me.display_name) || "", avSrc);
  const content = document.createElement("div");
  content.className = "msg-content";
  const meta = document.createElement("div");
  meta.className = "meta meta-self";
  meta.textContent = formatSenderMeta(data);
  const item = document.createElement("div");
  item.className = "msg msg-self";
  const body = document.createElement("div");
  body.className = "msg-body";
  content.appendChild(meta);
  content.appendChild(item);
  item.appendChild(body);
  row.appendChild(content);
  row.appendChild(avatar);
  return { row, content, body };
}

function appendPendingMessage(item) {
  if (!me) return;
  const { row, content, body } = buildSelfBubbleRow({
    sender: me.display_name,
    sender_qid: me.qid,
    sender_avatar: me.avatar,
    sender_is_guest: me.is_guest,
    time: timeFromTs(item.createdAt),
  });
  row.classList.add("msg-row-pending");
  row.setAttribute("data-cid", item.cid);
  body.textContent = pendingPreview(item);
  const status = document.createElement("div");
  status.className = "msg-status msg-status-pending";
  status.textContent = "发送中…";
  content.appendChild(status);
  messagesEl.appendChild(row);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function appendFailedMessage(item, reason) {
  if (!me) return;
  const { row, content, body } = buildSelfBubbleRow({
    sender: me.display_name,
    sender_qid: me.qid,
    sender_avatar: me.avatar,
    sender_is_guest: me.is_guest,
    time: timeFromTs(item.createdAt),
  });
  body.textContent = pendingPreview(item);
  const status = document.createElement("div");
  status.className = "msg-status msg-status-failed";
  status.textContent = `发送失败：${reason || "未知原因"}`;
  content.appendChild(status);
  messagesEl.appendChild(row);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function renderPendingForCurrentView() {
  const key = currentViewKey();
  pendingQueue
    .filter((item) => item.viewKey === key)
    .forEach((item) => appendPendingMessage(item));
}

function enqueueOutgoing(type, payload) {
  const item = {
    cid: newCid(),
    type,
    viewKey: currentViewKey(),
    payload,
    createdAt: Date.now(),
  };
  pendingQueue.push(item);
  savePendingQueue();
  appendPendingMessage(item);
  flushPendingQueue();
  return item;
}

function flushPendingQueue() {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  pendingQueue.forEach((item) => {
    if (inflightCids.has(item.cid)) return;
    try {
      socket.send(JSON.stringify({ type: item.type, ...item.payload, cid: item.cid }));
      inflightCids.add(item.cid);
    } catch {
      /* 连接刚好断开：保留在队列中，重连后补发 */
    }
  });
}

function removePendingByCid(cid) {
  inflightCids.delete(cid);
  const before = pendingQueue.length;
  pendingQueue = pendingQueue.filter((x) => x.cid !== cid);
  if (pendingQueue.length !== before) savePendingQueue();
  messagesEl.querySelectorAll(`[data-cid="${CSS.escape(cid)}"]`).forEach((el) => el.remove());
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
    o.textContent = f.is_guest
      ? `${f.name}${f.online ? " 在线" : ""}`
      : `${f.name} (${f.qid})${f.online ? " 在线" : ""}`;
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
  setMobileChatOpen(true);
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

    const av = document.createElement("span");
    av.className = `row-avatar avatar-v${bubbleVariantForUser(f.name)}`;
    av.textContent = avatarText(f.name);
    const info = document.createElement("span");
    info.className = "row-info";
    const nm = document.createElement("span");
    nm.className = "row-name";
    nm.textContent = f.name;
    const sub = document.createElement("span");
    sub.className = "row-sub";
    sub.textContent = f.online ? "在线" : "离线";
    info.appendChild(nm);
    info.appendChild(sub);
    openDm.appendChild(av);
    openDm.appendChild(info);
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

    const av = document.createElement("span");
    av.className = "row-avatar row-avatar-group";
    av.setAttribute("aria-hidden", "true");
    av.textContent = "群";
    const info = document.createElement("span");
    info.className = "row-info";
    const nm = document.createElement("span");
    nm.className = "row-name";
    nm.textContent = g.name;
    const sub = document.createElement("span");
    sub.className = "row-sub";
    const mc = Array.isArray(g.members) ? g.members.length : 0;
    sub.textContent = `${mc} 人`;
    info.appendChild(nm);
    info.appendChild(sub);
    openG.appendChild(av);
    openG.appendChild(info);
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
  const canCompose = connected || (!!me && !replacedByOther && !intentionalClose);
  messageInput.disabled = !canCompose;
  sendBtn.disabled = !canCompose;
  if (attachmentInput) attachmentInput.disabled = !canCompose;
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

function clearReconnectTimers() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (reconnectCountdown) {
    clearInterval(reconnectCountdown);
    reconnectCountdown = null;
  }
}

function showReconnectButton(show) {
  if (reconnectBtn) reconnectBtn.classList.toggle("hidden", !show);
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delay = Math.min(1000 * Math.pow(2, reconnectAttempts), 15000);
  reconnectAttempts += 1;
  let remain = Math.max(1, Math.ceil(delay / 1000));
  statusEl.textContent = `连接已断开，${remain} 秒后自动重连…`;
  showReconnectButton(true);
  reconnectCountdown = setInterval(() => {
    remain -= 1;
    if (remain > 0) {
      statusEl.textContent = `连接已断开，${remain} 秒后自动重连…`;
    }
  }, 1000);
  reconnectTimer = setTimeout(() => {
    clearReconnectTimers();
    statusEl.textContent = "正在重连…";
    connectWs();
  }, delay);
}

function reconnectNow() {
  if (!me || intentionalClose) return;
  if (socket && socket.readyState === WebSocket.OPEN) return;
  clearReconnectTimers();
  reconnectAttempts = 0;
  replacedByOther = false;
  statusEl.textContent = "正在重连…";
  connectWs();
}

function connectWs() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  intentionalClose = false;
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  const wsUrl = `${protocol}://${window.location.host}/ws`;
  socket = new WebSocket(wsUrl);

  socket.onopen = () => {
    clearReconnectTimers();
    reconnectAttempts = 0;
    replacedByOther = false;
    inflightCids = new Set();
    currentUser = me.display_name;
    currentUserId = me.id;
    setConnectedUI(true);
    showReconnectButton(false);
    statusEl.textContent = `已连接：${me.display_name} · 全站 ${onlineCount} 人在线`;
    if (firstConnect) {
      firstConnect = false;
      view = { kind: "public" };
    }
    updateNavActive();
    updatePublicNavHint();
    updateHeader();
    requestHistoryForCurrent();
    flushPendingQueue();
    messageInput.focus();
  };

  socket.onmessage = (event) => {
    const data = JSON.parse(event.data);

    if (data.type === "error") {
      statusEl.textContent = data.message || "错误";
      if (data.cid) {
        inflightCids.delete(data.cid);
        const item = pendingQueue.find((x) => x.cid === data.cid);
        removePendingByCid(data.cid);
        if (item && item.viewKey === currentViewKey()) {
          appendFailedMessage(item, data.message || "发送失败");
        }
      }
      if (data.code === "session_replaced") {
        replacedByOther = true;
        setConnectedUI(false);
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
      if (me && joined) {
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
      if (data.cid && pendingQueue.some((x) => x.cid === data.cid)) {
        removePendingByCid(data.cid);
      }
      if (appliesToCurrentView(data)) {
        appendMessage(data);
      }
      return;
    }
  };

  socket.onclose = (ev) => {
    joined = false;
    inflightCids = new Set();
    setConnectedUI(false);
    updatePublicNavHint();
    if (intentionalClose) {
      intentionalClose = false;
      return;
    }
    if (ev.code === 4401) {
      showReconnectButton(false);
      statusEl.textContent = "未登录或会话失效，请重新登录";
      showAuth();
      return;
    }
    if (ev.code === 4001 || replacedByOther) {
      replacedByOther = true;
      statusEl.textContent = "账号在其它窗口登录，当前连接已断开";
      showReconnectButton(true);
      return;
    }
    scheduleReconnect();
  };

  socket.onerror = () => {
    if (joined) statusEl.textContent = "连接失败";
  };
}

window.addEventListener("online", () => {
  if (me && !joined && !replacedByOther && !intentionalClose) reconnectNow();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && me && !joined && !replacedByOther) {
    reconnectNow();
  }
});

if (reconnectBtn) {
  reconnectBtn.addEventListener("click", () => {
    replacedByOther = false;
    reconnectNow();
  });
}

if (mobileBackBtn) {
  mobileBackBtn.addEventListener("click", () => setMobileChatOpen(false));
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
  intentionalClose = true;
  clearReconnectTimers();
  showReconnectButton(false);
  try {
    await apiJson("/api/logout", { method: "POST" });
  } catch {
    /* ignore */
  }
  if (socket) {
    socket.close();
    socket = null;
  } else {
    intentionalClose = false;
  }
  me = null;
  currentUserId = 0;
  currentUser = "";
  onlineCount = 0;
  onlineUserIds = new Set();
  friends = [];
  groupSummaries = [];
  pendingQueue = [];
  inflightCids = new Set();
  try {
    localStorage.removeItem(QUEUE_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  firstConnect = true;
  replacedByOther = false;
  reconnectAttempts = 0;
  friendListEl.innerHTML = "";
  groupListEl.innerHTML = "";
  messagesEl.innerHTML = "";
  view = { kind: "public" };
  updatePublicNavHint();
  setMobileChatOpen(false);
  showAuth();
}

function currentSendTarget(payload) {
  if (view.kind === "dm") return { type: "chat_dm", payload: { to: view.peer, ...payload } };
  if (view.kind === "group") return { type: "chat_group", payload: { group_id: view.id, ...payload } };
  return { type: "chat_public", payload };
}

function sendMessage() {
  const text = messageInput.value.trim();
  if (!text) return;
  const { type, payload } = currentSendTarget({ message: text });
  enqueueOutgoing(type, payload);
  messageInput.value = "";
}

function sendWithAttachment(attachment) {
  if (!me) return;
  const caption = messageInput.value.trim().slice(0, 2000);
  const { type, payload } = currentSendTarget({ message: caption, attachment });
  enqueueOutgoing(type, payload);
  messageInput.value = "";
}

let flashStatusTimer = null;

function flashStatus(text, ms = 5000) {
  clearTimeout(flashStatusTimer);
  statusEl.textContent = text;
  flashStatusTimer = setTimeout(() => {
    flashStatusTimer = null;
    if (joined && me) {
      statusEl.textContent = `已连接：${me.display_name} · 全站 ${onlineCount} 人在线`;
    }
  }, ms);
}

function formatBytes(n) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  if (n >= 1024) return `${Math.round(n / 1024)}KB`;
  return `${n}B`;
}

function splitDataUrl(dataUrl, fallbackMime) {
  const result = String(dataUrl || "");
  const b64Mark = ";base64,";
  const bi = result.indexOf(b64Mark);
  if (bi !== -1 && result.startsWith("data:")) {
    const meta = result.slice(5, bi);
    return {
      mime: meta.split(";")[0].trim() || fallbackMime,
      data: result.slice(bi + b64Mark.length).replace(/\s/g, ""),
    };
  }
  if (result.startsWith("data:")) {
    const comma = result.indexOf(",");
    if (comma > 0) return { mime: fallbackMime, data: result.slice(comma + 1).replace(/\s/g, "") };
  }
  return { mime: fallbackMime, data: result.replace(/\s/g, "") };
}

function readFileAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(blob);
  });
}

let webpEncodeSupported = null;

function canEncodeWebp() {
  if (webpEncodeSupported !== null) return webpEncodeSupported;
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    webpEncodeSupported = c.toDataURL("image/webp").startsWith("data:image/webp");
  } catch {
    webpEncodeSupported = false;
  }
  return webpEncodeSupported;
}

/** GIF 动图（压缩会丢帧）与 SVG（矢量）不参与自动压缩 */
function isCompressibleImage(file) {
  const mime = String(guessFileMime(file) || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!mime.startsWith("image/")) return false;
  return mime !== "image/gif" && mime !== "image/svg+xml";
}

async function decodeImage(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close && bmp.close() };
    } catch {
      /* 尝试默认参数或 <img> 解码 */
    }
    try {
      const bmp = await createImageBitmap(file);
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close && bmp.close() };
    } catch {
      /* fallthrough */
    }
  }
  return await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("图片解码失败"));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), mime, quality));
}

/**
 * 图片自动压缩算法：
 * 1. 在每一档尺寸下，对质量做二分查找，找出「不超过 maxBytes 的最高质量」；
 * 2. 若最低质量仍超出，按超出比例自适应缩小尺寸（最多 10 轮）后重试；
 * 3. 优先输出 WebP（同画质体积约小 25%），浏览器不支持时输出 JPEG（透明区域填白）。
 */
async function compressImage(decoded, maxBytes, maxDimension) {
  const { source, width: srcW, height: srcH } = decoded;
  const outMime = canEncodeWebp() ? "image/webp" : "image/jpeg";
  const qualities = [0.32, 0.42, 0.52, 0.62, 0.72, 0.8, 0.87, 0.92]; // 由低到高
  let scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
  let best = null;
  for (let round = 0; round < 10; round += 1) {
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("当前浏览器不支持图片压缩");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    if (outMime === "image/jpeg") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(source, 0, 0, w, h);

    // 二分查找能放进 maxBytes 的最高质量
    let lo = 0;
    let hi = qualities.length - 1;
    let fit = null;
    let smallest = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const blob = await canvasToBlob(canvas, outMime, qualities[mid]);
      if (!blob) {
        hi = mid - 1;
        continue;
      }
      const candidate = {
        blob,
        mime: blob.type && blob.type.startsWith("image/") ? blob.type : outMime,
        width: w,
        height: h,
      };
      if (!smallest || blob.size < smallest.blob.size) smallest = candidate;
      if (blob.size <= maxBytes) {
        fit = candidate;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (fit) {
      if (!best || fit.blob.size < best.blob.size) best = fit;
      return fit;
    }
    const floorSize = smallest ? smallest.blob.size : 0;
    if (smallest && (!best || smallest.blob.size < best.blob.size)) best = smallest;
    // 最低质量仍超出：按当前体积与目标的比值估计下一档尺寸
    const ratio = floorSize > 0 ? Math.sqrt(maxBytes / floorSize) : 0.75;
    scale *= Math.max(0.45, Math.min(0.85, ratio * 0.95));
  }
  if (best) return best;
  throw new Error("图片压缩失败");
}

function nameForMime(name, mime) {
  const base = String(name || "图片").replace(/\.[^./\\]+$/, "") || "图片";
  if (mime === "image/webp") return `${base}.webp`;
  if (mime === "image/jpeg") return `${base}.jpg`;
  if (mime === "image/png") return `${base}.png`;
  return base;
}

async function prepareImageAttachment(file) {
  const srcMime = String(guessFileMime(file) || "image/jpeg")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const decoded = await decodeImage(file);
  try {
    const overLimit = file.size > MAX_SEND_FILE;
    const tooLargeDim = Math.max(decoded.width, decoded.height) > IMAGE_MAX_DIMENSION;
    if (!overLimit && !tooLargeDim) {
      const { mime, data } = splitDataUrl(await readFileAsDataUrl(file), srcMime);
      return { attachment: { mime, name: file.name || "图片", data }, compressed: false };
    }
    const out = await compressImage(decoded, IMAGE_COMPRESS_TARGET, IMAGE_MAX_DIMENSION);
    if (!overLimit && out.blob.size >= file.size) {
      const { mime, data } = splitDataUrl(await readFileAsDataUrl(file), srcMime);
      return { attachment: { mime, name: file.name || "图片", data }, compressed: false };
    }
    if (out.blob.size > MAX_SEND_FILE) {
      throw new Error("图片压缩后仍超过 2MB，请裁剪后再试");
    }
    const { mime, data } = splitDataUrl(await readFileAsDataUrl(out.blob), out.mime);
    return {
      attachment: { mime, name: nameForMime(file.name, mime), data },
      compressed: true,
      originalSize: file.size,
      size: out.blob.size,
      width: out.width,
      height: out.height,
    };
  } finally {
    decoded.close();
  }
}

async function handleAttachmentFile(file) {
  if (!file || !me) return;
  const restoreStatus = () => {
    if (joined && me) {
      statusEl.textContent = `已连接：${me.display_name} · 全站 ${onlineCount} 人在线`;
    }
  };

  if (isCompressibleImage(file)) {
    statusEl.textContent = file.size > MAX_SEND_FILE ? "正在压缩图片…" : "正在处理图片…";
    try {
      const res = await prepareImageAttachment(file);
      sendWithAttachment(res.attachment);
      if (res.compressed) {
        flashStatus(
          `图片已自动压缩：${formatBytes(res.originalSize)} → ${formatBytes(res.size)}（${res.width}×${res.height}）`
        );
      } else {
        restoreStatus();
      }
      return;
    } catch (e) {
      // 解码或压缩失败但原图未超限时，退回原图发送
      if (file.size <= MAX_SEND_FILE) {
        try {
          const { mime, data } = splitDataUrl(await readFileAsDataUrl(file), guessFileMime(file));
          sendWithAttachment({ mime, name: file.name, data });
          restoreStatus();
          return;
        } catch {
          /* fallthrough */
        }
      }
      statusEl.textContent = e.message || "图片处理失败";
      return;
    }
  }

  if (file.size > MAX_SEND_FILE) {
    const m = String(guessFileMime(file) || "").toLowerCase();
    statusEl.textContent = m.startsWith("image/")
      ? "该图片格式不支持自动压缩（如 GIF 动图），请控制在 2MB 以内"
      : "非图片文件不能超过 2MB（图片会自动压缩）";
    return;
  }
  try {
    const { mime, data } = splitDataUrl(await readFileAsDataUrl(file), guessFileMime(file));
    sendWithAttachment({ mime, name: file.name, data });
    restoreStatus();
  } catch {
    statusEl.textContent = "读取文件失败";
  }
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

function enterAppAfterAuth(user) {
  me = user;
  currentUserId = user.id;
  currentUser = user.display_name;
  firstConnect = true;
  replacedByOther = false;
  reconnectAttempts = 0;
  clearReconnectTimers();
  setMobileChatOpen(false);
  showApp();
  renderProfile();
  connectWs();
}

guestForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  guestError.hidden = true;
  const display_name = guestDisplayInput.value.trim();
  try {
    const { user } = await apiJson("/api/guest", {
      method: "POST",
      body: JSON.stringify({ display_name }),
    });
    guestDisplayInput.value = "";
    enterAppAfterAuth(user);
  } catch (err) {
    guestError.textContent = err.message || "进入失败";
    guestError.hidden = false;
  }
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
    enterAppAfterAuth(user);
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
    enterAppAfterAuth(user);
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

function closeJoinModal() {
  joinModal.classList.add("hidden");
}

async function openJoinModal() {
  joinModal.classList.remove("hidden");
  joinHintEl.textContent = "";
  joinQrEl.innerHTML = "";
  joinUrlsEl.innerHTML = "";
  let info;
  try {
    info = await apiJson("/api/join-info");
  } catch {
    joinHintEl.textContent = "获取加入地址失败，请确认服务器仍在运行";
    return;
  }
  const urls = Array.isArray(info.urls) ? info.urls : [];
  const qrMap = info.qr || {};
  const entries = urls.map((u) => ({ url: u, label: u }));
  if (info.mdns_url) {
    entries.push({ url: info.mdns_url, label: `${info.mdns_url}（局域网域名）` });
  }
  if (!entries.length) {
    joinHintEl.textContent = "未检测到可用的局域网地址";
    return;
  }
  if (!info.qr_available) {
    joinHintEl.textContent =
      "服务器未安装 qrcode 库，无法显示二维码，请直接输入下面地址（pip install qrcode 后重启即可显示二维码）";
  }
  const renderQr = (url) => {
    joinQrEl.innerHTML = "";
    const svg = qrMap[url];
    if (svg) {
      joinQrEl.innerHTML = svg;
    } else {
      joinQrEl.textContent = "（该地址暂无二维码）";
    }
  };
  entries.forEach((ent, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "join-url-item";
    btn.textContent = ent.label;
    btn.addEventListener("click", () => {
      joinUrlsEl.querySelectorAll(".join-url-item").forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      renderQr(ent.url);
    });
    joinUrlsEl.appendChild(btn);
    if (idx === 0) {
      btn.classList.add("is-active");
      renderQr(ent.url);
    }
  });
}

function openProfileModal() {
  if (!me || !profileModal) return;
  renderProfile();
  profileModal.classList.remove("hidden");
}

function closeProfileModal() {
  if (profileModal) profileModal.classList.add("hidden");
}

if (authJoinBtn) authJoinBtn.addEventListener("click", openJoinModal);
if (appJoinBtn) appJoinBtn.addEventListener("click", openJoinModal);
if (railJoinBtn) railJoinBtn.addEventListener("click", openJoinModal);
if (joinModalClose) joinModalClose.addEventListener("click", closeJoinModal);
if (joinModal) {
  joinModal.addEventListener("click", (e) => {
    if (e.target === joinModal) closeJoinModal();
  });
}
if (profileModal) {
  if (profileBtn) profileBtn.addEventListener("click", openProfileModal);
  if (profileBtnMobile) profileBtnMobile.addEventListener("click", openProfileModal);
  if (profileModalClose) profileModalClose.addEventListener("click", closeProfileModal);
  profileModal.addEventListener("click", (e) => {
    if (e.target === profileModal) closeProfileModal();
  });
}
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (joinModal && !joinModal.classList.contains("hidden")) closeJoinModal();
  if (profileModal && !profileModal.classList.contains("hidden")) closeProfileModal();
});

async function boot() {
  try {
    const { user } = await apiJson("/api/me");
    me = user;
    currentUserId = user.id;
    currentUser = user.display_name;
    setMobileChatOpen(false);
    showApp();
    renderProfile();
    connectWs();
  } catch {
    showAuth();
  }
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* 不支持或被拒绝时不影响正常使用 */
    });
  });
}

initThemeControls();
boot();
