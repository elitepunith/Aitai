const socket = io();
let me = null, activeChat = { id: null }, onlineUsers = new Set(), sidebarData = { users: [] };
let ecdhKeyPair = null, sharedKeys = new Map();
let isViewOnceMode = false, typingTimeout;

const Crypto = {
    async init() {
        ecdhKeyPair = await window.crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]);
        const exported = await window.crypto.subtle.exportKey("spki", ecdhKeyPair.publicKey);
        return btoa(String.fromCharCode(...new Uint8Array(exported)));
    },
    async deriveSharedSecret(base64ForeignPublicKey) {
        const binary = Uint8Array.from(atob(base64ForeignPublicKey), c => c.charCodeAt(0));
        const foreignKey = await window.crypto.subtle.importKey("spki", binary.buffer, { name: "ECDH", namedCurve: "P-256" }, true, []);
        return await window.crypto.subtle.deriveKey(
            { name: "ECDH", public: foreignKey }, ecdhKeyPair.privateKey, 
            { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
        );
    },
    async encrypt(text, sharedKey) {
        const iv = window.crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await window.crypto.subtle.encrypt({ name: "AES-GCM", iv }, sharedKey, new TextEncoder().encode(text));
        return { content: btoa(String.fromCharCode(...new Uint8Array(ciphertext))), iv: btoa(String.fromCharCode(...iv)) };
    },
    async decrypt(base64Cipher, base64Iv, sharedKey) {
        const ciphertext = Uint8Array.from(atob(base64Cipher), c => c.charCodeAt(0));
        const iv = Uint8Array.from(atob(base64Iv), c => c.charCodeAt(0));
        try {
            const decrypted = await window.crypto.subtle.decrypt({ name: "AES-GCM", iv }, sharedKey, ciphertext);
            return new TextDecoder().decode(decrypted);
        } catch { return "[Decryption Failed]"; }
    }
};

const AVATAR_PALETTE = ['#E2B4BD', '#C5B3D3', '#F5CBCB', '#F7D6D0'];
const avatarColor = (id) => AVATAR_PALETTE[Math.abs(parseInt(id)) % AVATAR_PALETTE.length];

window.onload = async () => {
    const saved = localStorage.getItem('alone_chat_user');
    if (saved) {
        const user = JSON.parse(saved);
        const pubKey = await Crypto.init();
        socket.emit('relogin', { user_id: user.id, publicKey: pubKey });
    }
};

function handleKey(e, type) {
    if (e.key === 'Enter') {
        e.preventDefault();
        if (type === 'login') doLogin();
        if (type === 'chat') sendMsg();
        return;
    }
}

async function doLogin() {
    const u = document.getElementById('login-user').value, p = document.getElementById('login-pass').value;
    if (u && p) socket.emit('login', { username: u, password: p, publicKey: await Crypto.init() });
}

function logout() {
    localStorage.removeItem('alone_chat_user');
    location.reload();
}

socket.on('login_error', msg => {
    if (msg === 'Invalid Credentials' && localStorage.getItem('alone_chat_user')) logout();
    document.getElementById('login-error').innerText = msg;
});

socket.on('login_success', user => {
    me = user;
    localStorage.setItem('alone_chat_user', JSON.stringify(user));
    document.getElementById('login-view').classList.add('hidden');
    document.getElementById('app-view').classList.remove('hidden');
    if(me.theme === 'dark') document.body.setAttribute('data-theme', 'dark');
});

socket.on('init_data', async d => {
    onlineUsers = new Set(d.online_ids);
    sidebarData.users = d.users;
    
    for (let u of d.users) {
        if (u.public_key && u.id !== me.id) {
            sharedKeys.set(u.id, await Crypto.deriveSharedSecret(u.public_key));
        }
    }
    renderSidebar();
});

function renderSidebar() {
    const l = document.getElementById('chat-list'); l.innerHTML = '';
    sidebarData.users.forEach(u => {
        if (u.id !== me.id) l.appendChild(createItem(u.id, u.display_name, onlineUsers.has(u.id)));
    });
}

function createItem(id, name, online) {
    const d = document.createElement('div');
    d.className = `item ${activeChat.id === id ? 'active' : ''}`;
    d.dataset.name = name.toLowerCase();
    d.onclick = () => loadChat(id, name, d);
    d.innerHTML = `
        <div class="avatar ${online ? 'online' : ''}" style="background:${avatarColor(id)}">${name[0].toUpperCase()}</div>
        <div class="meta-line">
            <div class="item-name">${name}</div>
            <div class="item-sub">${online ? 'Online' : 'Offline'}</div>
        </div>`;
    return d;
}

function filterChats(query) {
    const q = query.trim().toLowerCase();
    document.querySelectorAll('#chat-list .item').forEach(el => {
        el.classList.toggle('hidden', !el.dataset.name.includes(q));
    });
}

function loadChat(id, n, el) {
    activeChat = { id };
    document.querySelectorAll('.item').forEach(i => i.classList.remove('active'));
    el.classList.add('active');
    document.getElementById('chat-title').innerText = n;
    
    const avatarEl = document.getElementById('chat-avatar');
    avatarEl.style.background = avatarColor(id);
    avatarEl.innerText = n[0].toUpperCase();

    document.getElementById('messages').innerHTML = '';
    socket.emit('get_history', { target_id: id });
    document.body.classList.add('chat-open');
}

function closeChat() {
    document.body.classList.remove('chat-open');
    activeChat = { id: null };
}

socket.on('history_loaded', (msgs) => {
    const container = document.getElementById('messages');
    container.innerHTML = '';
    if (!msgs.length) {
        container.innerHTML = `<div class="placeholder"><span class="material-icons-round">local_florist</span><p>No messages yet — say hi</p></div>`;
        return;
    }
    msgs.forEach(msg => renderSingleMessage(msg));
});

async function sendMsg(overrideText = null, isMedia = false) {
    const input = document.getElementById('msg-input');
    const text = overrideText || input.value.trim();
    if (!text || !activeChat.id) return;
    
    const sharedKey = sharedKeys.get(activeChat.id);
    if (!sharedKey) return alert("Security key pending. Wait for the user to come online.");

    const { content, iv } = await Crypto.encrypt(text, sharedKey);
    socket.emit('send_message', { target_id: activeChat.id, content, iv, is_view_once: isViewOnceMode });
    
    input.value = '';
    isViewOnceMode = false;
    document.getElementById('vo-btn').classList.remove('active');
}

document.getElementById('media-input').onchange = (e) => {
    const file = e.target.files[0];
    if(!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => sendMsg(ev.target.result, true);
    reader.readAsDataURL(file);
};

window.toggleViewOnce = () => {
    isViewOnceMode = !isViewOnceMode;
    document.getElementById('vo-btn').classList.toggle('active', isViewOnceMode);
};

socket.on('receive_message', msg => {
    const placeholder = document.querySelector('#messages .placeholder');
    if (placeholder) placeholder.remove();
    renderSingleMessage(msg);
});

socket.on('message_mutated', msg => {
    const el = document.getElementById(`msg-${msg.id}`);
    if (el) el.remove(); 
    renderSingleMessage(msg, true);
});

async function renderSingleMessage(msg, reRender = false) {
    if (msg.sender_id !== activeChat.id && msg.receiver_id !== activeChat.id) return;
    
    const isMine = msg.sender_id === me.id;
    const partnerId = isMine ? msg.receiver_id : msg.sender_id;
    let plaintext = msg.is_burned ? "🔥 Burned Media" : await Crypto.decrypt(msg.content, msg.iv, sharedKeys.get(partnerId));
    
    const d = document.createElement('div');
    d.className = `msg ${isMine ? 'sent' : 'received'}`;
    d.id = `msg-${msg.id}`;
    
    if (msg.is_view_once && !msg.is_burned) {
        plaintext = `<button onclick="revealMedia(${msg.id}, '${plaintext}', ${partnerId})" class="vo-reveal">📸 View Once</button>`;
    } else if (plaintext.startsWith('data:image')) {
        plaintext = `<img src="${plaintext}" style="max-width: 100%; border-radius: 8px;">`;
    }

    let ticks = '';
    if (isMine) {
        const tickClass = msg.status === 'read' ? 'read' : (msg.status === 'delivered' ? 'delivered' : '');
        const icon = msg.status === 'sent' ? 'done' : 'done_all';
        ticks = `<span class="material-icons-round tick ${tickClass}">${icon}</span>`;
    }
    
    let timeStr = msg.timestamp;
    if (timeStr.includes('T')) timeStr = new Date(timeStr).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});

    d.innerHTML = `${plaintext} <div class="meta">${msg.is_edited ? '<i>edited</i> ' : ''} ${timeStr} ${ticks}</div>`;
    
    if (isMine && !msg.is_view_once && !msg.is_burned) {
        d.oncontextmenu = async (e) => {
            e.preventDefault();
            const newText = prompt("Edit message:", plaintext);
            if (newText && newText !== plaintext) {
                const { content, iv } = await Crypto.encrypt(newText, sharedKeys.get(partnerId));
                socket.emit('edit_message', { msg_id: msg.id, new_content: content, new_iv: iv, target_id: partnerId });
            }
        };
    }

    const c = document.getElementById('messages');
    c.appendChild(d);
    if(!reRender) c.scrollTop = c.scrollHeight;
    
    if (!isMine && msg.status !== 'read') {
        const observer = new IntersectionObserver((entries) => {
            if(entries[0].isIntersecting) {
                socket.emit('mark_read', { target_id: msg.sender_id });
                observer.disconnect();
            }
        });
        observer.observe(d);
    }
}

window.revealMedia = (msgId, data, targetId) => {
    document.getElementById('modal-img').src = data;
    document.getElementById('vo-modal').classList.remove('hidden');
    socket.emit('burn_view_once', { msg_id: msgId, target_id: targetId });
};
window.closeModal = () => document.getElementById('vo-modal').classList.add('hidden');

document.getElementById('msg-input').addEventListener('input', () => {
    socket.emit('typing', { target_id: activeChat.id, is_typing: true });
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => socket.emit('typing', { target_id: activeChat.id, is_typing: false }), 1500);
});

socket.on('typing_indicator', ({ sender_id, is_typing }) => {
    if (activeChat.id === sender_id) {
        document.getElementById('chat-status').innerText = is_typing ? 'typing...' : 'Online';
    }
});

socket.on('receipt_update', ({ reader_id, status }) => {
    if (activeChat.id === reader_id) {
        document.querySelectorAll('.msg.sent .tick').forEach(t => {
            t.innerText = 'done_all'; t.classList.add('read');
        });
    }
});

socket.on('user_status', ({ id, status }) => {
    status === 'online' ? onlineUsers.add(id) : onlineUsers.delete(id);
    const itemEl = document.getElementById(`chat-list`).querySelector(`[onclick*="${id}"]`);
    if (itemEl) {
        itemEl.querySelector('.avatar').classList.toggle('online', status === 'online');
        itemEl.querySelector('.item-sub').innerText = status === 'online' ? 'Online' : 'Offline';
    }
    if (activeChat.id === id) document.getElementById('chat-status').innerText = status === 'online' ? 'Online' : '';
});

window.renameContact = () => {
    if(!activeChat.id) return;
    const newName = prompt("Set custom name for this contact:");
    if(newName) {
        socket.emit('set_custom_name', { target_id: activeChat.id, custom_name: newName });
        document.getElementById('chat-title').innerText = newName;
    }
};

window.toggleTheme = () => {
    const isDark = document.body.getAttribute('data-theme') === 'dark';
    document.body.setAttribute('data-theme', isDark ? 'light' : 'dark');
};