require('dotenv').config();
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
});

const initDb = async () => {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                username TEXT UNIQUE NOT NULL,
                password TEXT NOT NULL,
                public_key TEXT, 
                theme_pref TEXT DEFAULT 'light',
                is_admin BOOLEAN DEFAULT FALSE
            );
            CREATE TABLE IF NOT EXISTS contacts (
                owner_id INTEGER REFERENCES users(id),
                target_id INTEGER REFERENCES users(id),
                custom_name TEXT,
                PRIMARY KEY(owner_id, target_id)
            );
            CREATE TABLE IF NOT EXISTS messages (
                id SERIAL PRIMARY KEY,
                sender_id INTEGER REFERENCES users(id),
                receiver_id INTEGER REFERENCES users(id),
                content TEXT, 
                iv TEXT,
                is_view_once BOOLEAN DEFAULT FALSE,
                is_burned BOOLEAN DEFAULT FALSE,
                is_edited BOOLEAN DEFAULT FALSE,
                status TEXT DEFAULT 'sent', 
                timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // Initialize default admin automatically
        const hash = bcrypt.hashSync('admin123', 10);
        await pool.query(`
            INSERT INTO users (username, password, is_admin) 
            VALUES ($1, $2, $3) ON CONFLICT (username) DO NOTHING
        `, ['elite_punith', hash, true]);
        
        console.log('✅ PostgreSQL Database Ready.');
    } catch (err) { console.error('Database Error:', err); }
};
initDb();
module.exports = pool;