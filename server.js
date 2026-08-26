const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const bcrypt = require('bcryptjs');
const db = require('./database'); 

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" }, maxHttpBufferSize: 1e8 }); 

app.use(express.static('public'));
app.use(express.json());

const onlineUsers = new Map(); 

io.on('connection', (socket) => {
    socket.on('login', async ({ username, password, publicKey }) => {
        try {
            const res = await db.query('SELECT * FROM users WHERE username = $1', [username]);
            const user = res.rows[0];
            if (user && bcrypt.compareSync(password, user.password)) {
                await db.query('UPDATE users SET public_key = $1 WHERE id = $2', [publicKey, user.id]);
                setupUserSession(socket, user);
            } else {
                socket.emit('login_error', 'Invalid Credentials');
            }
        } catch (e) { console.error(e); }
    });

    socket.on('relogin', async ({ user_id, publicKey }) => {
        try {
            const res = await db.query('SELECT * FROM users WHERE id = $1', [user_id]);
            if (res.rows[0]) {
                await db.query('UPDATE users SET public_key = $1 WHERE id = $2', [publicKey, user_id]);
                setupUserSession(socket, res.rows[0]);
            } else {
                socket.emit('login_error', 'Session Expired');
            }
        } catch (e) { console.error(e); }
    });

    async function setupUserSession(socket, user) {
        socket.userData = { id: user.id, username: user.username, isAdmin: user.is_admin, theme: user.theme_pref };
        onlineUsers.set(user.id, socket.id);
        socket.join(`user_${user.id}`);
        socket.emit('login_success', socket.userData);
        
        const uRes = await db.query(`
            SELECT u.id, COALESCE(c.custom_name, u.username) as display_name, u.public_key 
            FROM users u LEFT JOIN contacts c ON c.target_id = u.id AND c.owner_id = $1
        `, [user.id]);
        
        socket.emit('init_data', { users: uRes.rows, online_ids: Array.from(onlineUsers.keys()) });
        socket.broadcast.emit('user_status', { id: user.id, status: 'online' });
    }

    socket.on('get_history', async ({ target_id }) => {
        try {
            const res = await db.query(
                'SELECT * FROM messages WHERE (sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1) ORDER BY timestamp ASC',
                [socket.userData.id, target_id]
            );
            socket.emit('history_loaded', res.rows);
        } catch (e) { console.error(e); }
    });

    socket.on('send_message', async (data) => {
        const { target_id, content, iv, is_view_once } = data;
        const sender_id = socket.userData.id;
        const targetOnline = onlineUsers.has(target_id);
        const status = targetOnline ? 'delivered' : 'sent';

        try {
            const res = await db.query(
                'INSERT INTO messages (sender_id, receiver_id, content, iv, is_view_once, status) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
                [sender_id, target_id, content, iv, is_view_once, status]
            );
            const msg = res.rows[0];
            socket.emit('receive_message', msg);
            io.to(`user_${target_id}`).emit('receive_message', msg);
        } catch (e) { console.error(e); }
    });

    socket.on('mark_read', async ({ target_id }) => {
        await db.query("UPDATE messages SET status = 'read' WHERE sender_id = $1 AND receiver_id = $2 AND status != 'read'", [target_id, socket.userData.id]);
        io.to(`user_${target_id}`).emit('receipt_update', { reader_id: socket.userData.id, status: 'read' });
    });

    socket.on('typing', ({ target_id, is_typing }) => {
        io.to(`user_${target_id}`).emit('typing_indicator', { sender_id: socket.userData.id, is_typing });
    });

    socket.on('edit_message', async ({ msg_id, new_content, new_iv, target_id }) => {
        const res = await db.query(
            "UPDATE messages SET content = $1, iv = $2, is_edited = TRUE WHERE id = $3 AND sender_id = $4 RETURNING *",
            [new_content, new_iv, msg_id, socket.userData.id]
        );
        if(res.rows[0]) {
            io.to(`user_${target_id}`).emit('message_mutated', res.rows[0]);
            socket.emit('message_mutated', res.rows[0]);
        }
    });

    socket.on('burn_view_once', async ({ msg_id, target_id }) => {
        const res = await db.query(
            "UPDATE messages SET is_burned = TRUE, content = '[Burned]' WHERE id = $1 RETURNING *", [msg_id]
        );
        io.to(`user_${target_id}`).emit('message_mutated', res.rows[0]);
        socket.emit('message_mutated', res.rows[0]);
    });

    socket.on('set_custom_name', async ({ target_id, custom_name }) => {
        await db.query(
            `INSERT INTO contacts (owner_id, target_id, custom_name) VALUES ($1, $2, $3)
             ON CONFLICT (owner_id, target_id) DO UPDATE SET custom_name = $3`,
            [socket.userData.id, target_id, custom_name]
        );
    });

    socket.on('disconnect', () => {
        if (socket.userData) {
            onlineUsers.delete(socket.userData.id);
            io.emit('user_status', { id: socket.userData.id, status: 'offline' });
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Aitai Secure Server Active on port ${PORT}`));