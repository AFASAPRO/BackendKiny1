/**
 * KinyaBot AI Assistant — Backend v6.0
 * Features: SSE Streaming, File AI Analysis, Memory System, RAG, Usage Tracking,
 *           Better error messages, Full admin panel support
 */
require('dotenv').config();
const express    = require('express');
const cors       = require('cors');
const mysql      = require('mysql2/promise');
const bcrypt     = require('bcryptjs');
const jwt        = require('jsonwebtoken');
const multer     = require('multer');
const fs         = require('fs');
const path       = require('path');
const crypto     = require('crypto');
const nodemailer = require('nodemailer');
const FormData   = require('form-data');
const admin      = require('firebase-admin');

// Initialize Firebase Admin with project ID for ID token verification
// Note: For full security, a service account JSON should be used.
// Since we only have the client config, we'll initialize with the project ID.
if (!admin.apps.length) {
  admin.initializeApp({
    projectId: "kinyabot-92ad1",
  });
}
const fetch      = (...a) => import('node-fetch').then(({default:f}) => f(...a));

const app  = express();
const PORT = process.env.PORT || 5000;
const JWT_SECRET   = process.env.JWT_SECRET   || 'kinyabot_jwt_secret_change_me';
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'kinyabot_admin_secret_change_me';

/* ── CORS ───────────────────────────────────────────────────── */
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));

/* ── FILE UPLOAD ────────────────────────────────────────────── */
const upload = multer({
  storage: multer.diskStorage({
    destination(_, __, cb) {
      const d = './uploads';
      if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
      cb(null, d);
    },
    filename(_, file, cb) { cb(null, `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`); }
  }),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter(_, file, cb) {
    const allowed = /\.(jpg|jpeg|png|gif|webp|pdf|txt|md|csv|json|py|js|ts|html|css)$/i;
    cb(null, allowed.test(file.originalname));
  }
});
app.use('/uploads', express.static('uploads'));

/* ── DB POOL ────────────────────────────────────────────────── */
let pool;
async function db() {
  if (!pool) pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'kinyabot',
    waitForConnections: true, connectionLimit: 10, queueLimit: 0,
    multipleStatements: false
  });
  return pool;
}
async function q1(sql, params)  { return (await (await db()).query(sql, params))[0][0] || null; }
async function qAll(sql, params){ return (await (await db()).query(sql, params))[0]; }
async function qN(sql, params)  { const r = await q1(sql, params); return r ? Number(Object.values(r)[0]) : 0; }
async function qRun(sql, params){ return (await (await db()).query(sql, params))[0]; }
async function log(level, source, message, data, userId) {
  try { await qRun('INSERT INTO system_logs (level,source,message,data,user_id) VALUES (?,?,?,?,?)',
    [level, source, message, data ? JSON.stringify(data) : null, userId || null]); } catch {}
}

/* ── EMAIL ──────────────────────────────────────────────────── */
const mailer = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: parseInt(process.env.SMTP_PORT || '587'),
  secure: process.env.SMTP_SECURE === 'true',
  auth: { user: process.env.SMTP_USER || '', pass: process.env.SMTP_PASS || '' }
});
async function sendOtpEmail(to, username, otp) {
  try {
    await mailer.sendMail({
      from: process.env.SMTP_FROM || 'KinyaBot AI <noreply@kinyabot.ai>', to,
      subject: 'Your KinyaBot Password Reset Code',
      html: `<div style="font-family:Arial;max-width:520px;margin:40px auto;background:#111;border-radius:16px;overflow:hidden">
        <div style="background:linear-gradient(135deg,#4f46e5,#7c3aed);padding:28px;text-align:center">
          <h1 style="color:#fff;margin:0">KinyaBot AI</h1></div>
        <div style="padding:28px">
          <p style="color:#e3e3e3">Hi <strong>${username}</strong>, your reset code:</p>
          <div style="text-align:center;margin:24px 0">
            <div style="display:inline-block;background:rgba(109,40,217,.2);border:2px solid rgba(109,40,217,.5);border-radius:12px;padding:14px 36px">
              <span style="font-size:34px;font-weight:700;color:#c4b5fd;letter-spacing:8px">${otp}</span></div></div>
          <p style="color:#9aa0a6;font-size:13px;text-align:center">Expires in 15 minutes</p></div></div>`
    });
    return true;
  } catch (e) { console.error('[Email]', e.message); return false; }
}

/* ── SETTINGS ───────────────────────────────────────────────── */
const SETTINGS_FILE = './admin-settings.json';
let cfg = {
  llm_api_url: process.env.LLM_API_URL || '',
  image_api_url: process.env.IMAGE_API_URL || '',
  max_tokens: 2048, temperature: 0.7, max_context_messages: 10,
  system_prompt: 'You are KinyaBot, a helpful AI assistant. Be concise, friendly, and accurate.',
  image_gen_enabled: true, file_uploads_enabled: true,
  maintenance_mode: false, app_name: 'KinyaBot AI',
  blocked_ips: [], cost_per_1k_tokens: 0.002,
  free_daily_limit: 50, premium_daily_limit: 500,
  moderation_enabled: true, knowledge_base_enabled: true
};
try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) }; } catch {}
function saveCfg() { try { fs.writeFileSync(SETTINGS_FILE, JSON.stringify(cfg, null, 2)); } catch {} }

/* ── MIDDLEWARES ────────────────────────────────────────────── */
function authGuard(req, res, next) {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });
  try { req.user = jwt.verify(h.slice(7), JWT_SECRET); next(); }
  catch { res.status(401).json({ error: 'Session expired. Please log in again.' }); }
}
function adminGuard(req, res, next) {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const d = jwt.verify(h.slice(7), ADMIN_SECRET);
    if (!d.isAdmin) throw new Error();
    req.admin = d; next();
  } catch { res.status(403).json({ error: 'Admin access required' }); }
}
// IP blocking middleware
app.use((req, res, next) => {
  if (cfg.blocked_ips?.includes(req.ip)) return res.status(403).json({ error: 'Access denied' });
  next();
});

/* ── HELPERS ────────────────────────────────────────────────── */
function friendlyError(err) {
  const msg = String(err?.message || err || '');
  if (msg.includes('ENOTFOUND') || msg.includes('getaddrinfo') || msg.includes('ECONNREFUSED'))
    return "Couldn't reach the AI service. Please check your internet connection and try again.";
  if (msg.includes('timeout') || msg.includes('ETIMEDOUT'))
    return "The AI service took too long to respond. Please try again in a moment.";
  if (msg.includes('API') || msg.includes('status'))
    return "The AI service is temporarily unavailable. Please try again shortly.";
  return "Something went wrong. Please try again.";
}

function estimateTokens(text) { return Math.ceil((text || '').length / 4); }

async function trackUsage(userId, chatId, tokens, type, responseMs, success) {
  try {
    await qRun('INSERT INTO usage_tracking (user_id,chat_id,tokens_used,request_type,response_ms,success) VALUES (?,?,?,?,?,?)',
      [userId, chatId, tokens, type, responseMs, success ? 1 : 0]);
  } catch {}
}

async function getUserMemory(userId) {
  try {
    const rows = await qAll('SELECT memory_key, memory_value FROM user_memory WHERE user_id=?', [userId]);
    const mem = {};
    rows.forEach(r => { mem[r.memory_key] = r.memory_value; });
    return mem;
  } catch { return {}; }
}

async function setUserMemory(userId, key, value) {
  try {
    await qRun('INSERT INTO user_memory (user_id,memory_key,memory_value) VALUES (?,?,?) ON DUPLICATE KEY UPDATE memory_value=?, updated_at=NOW()',
      [userId, key, value, value]);
  } catch {}
}

async function extractMemoryFromConversation(userId, userMsg, aiReply) {
  // Simple pattern-based memory extraction
  const text = userMsg.toLowerCase();
  if (text.includes('my name is ') || text.includes("i'm ") || text.includes('i am ')) {
    const nameMatch = userMsg.match(/(?:my name is|i'm|i am)\s+([A-Za-z]+)/i);
    if (nameMatch) await setUserMemory(userId, 'name', nameMatch[1]);
  }
  if (text.includes('i work as') || text.includes('i am a ') || text.includes("i'm a ")) {
    const jobMatch = userMsg.match(/(?:i work as|i am a|i'm a)\s+([^,.!?]+)/i);
    if (jobMatch) await setUserMemory(userId, 'profession', jobMatch[1].trim());
  }
  if (text.includes('i prefer') || text.includes('i like')) {
    const prefMatch = userMsg.match(/(?:i prefer|i like)\s+([^,.!?]+)/i);
    if (prefMatch) await setUserMemory(userId, 'preference_' + Date.now(), prefMatch[1].trim().slice(0, 100));
  }
}

async function searchKnowledgeBase(query) {
  try {
    const rows = await qAll(
      'SELECT title, content FROM knowledge_base WHERE MATCH(content) AGAINST(? IN NATURAL LANGUAGE MODE) LIMIT 3',
      [query]
    );
    if (!rows.length) return '';
    return '\n\n[Knowledge Base Context]\n' + rows.map(r => `${r.title}:\n${r.content.slice(0, 500)}`).join('\n\n');
  } catch { return ''; }
}

async function moderateContent(text) {
  if (!cfg.moderation_enabled) return { flagged: false, reason: null };
  const patterns = [
    { re: /\b(bomb|explosive|weapon|kill|murder|suicide|hack|illegal)\b/i, reason: 'Potentially harmful content' },
    { re: /\b(spam|advertisement|buy now|click here|free money)\b/i, reason: 'Spam detected' },
  ];
  for (const p of patterns) {
    if (p.re.test(text)) return { flagged: true, reason: p.reason };
  }
  return { flagged: false, reason: null };
}

function extractTextFromFile(filePath, mimeType) {
  try {
    const ext = path.extname(filePath).toLowerCase();
    if (['.txt', '.md', '.csv', '.json', '.py', '.js', '.ts', '.html', '.css'].includes(ext)) {
      return fs.readFileSync(filePath, 'utf8').slice(0, 8000);
    }
    return null;
  } catch { return null; }
}

/* ══════════════════════════════════════════════════════════════
   USER AUTH
══════════════════════════════════════════════════════════════ */
app.post('/api/auth/register', async (req, res) => {
  const { username, email, password } = req.body;
  if (!username || !email || !password) return res.status(400).json({ error: 'All fields required' });
  if (username.length < 3) return res.status(400).json({ error: 'Username must be at least 3 characters' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  try {
    const existing = await q1('SELECT id FROM users WHERE email=? OR username=?', [email, username]);
    if (existing) return res.status(409).json({ error: 'Email or username already in use' });
    const hash = await bcrypt.hash(password, 12);
    const r = await qRun('INSERT INTO users (username,email,password_hash,onboarded) VALUES (?,?,?,0)', [username, email, hash]);
    const token = jwt.sign({ id: r.insertId, username, email }, JWT_SECRET, { expiresIn: '30d' });
    await log('info', 'auth', `Registered: ${username}`, null, r.insertId);
    res.status(201).json({ token, user: { id: r.insertId, username, email, onboarded: 0 } });
  } catch (err) { console.error('[Register]', err); res.status(500).json({ error: 'Registration failed. Please try again.' }); }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password, rememberMe } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  try {
    const user = await q1('SELECT * FROM users WHERE email=?', [email]);
    if (!user) return res.status(401).json({ error: 'Invalid email or password' });
    if (user.is_banned) return res.status(403).json({ error: 'Account suspended. Please contact support.' });
    if (cfg.maintenance_mode) return res.status(503).json({ error: 'KinyaBot is in maintenance mode. Please check back soon.' });
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Invalid email or password' });
    await qRun('UPDATE users SET last_login=NOW() WHERE id=?', [user.id]);
    const token = jwt.sign({ id: user.id, username: user.username, email: user.email }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token, user: { id: user.id, username: user.username, email: user.email, avatar_url: user.avatar_url, onboarded: user.onboarded, profession: user.profession } });
  } catch (err) { console.error('[Login]', err); res.status(500).json({ error: 'Login failed. Please try again.' }); }
});

app.post('/api/auth/google', async (req, res) => {
  const { idToken } = req.body;
  if (!idToken) return res.status(400).json({ error: 'ID Token required' });
  try {
    // Verify the ID token from the frontend
    // Note: This requires a service account for full verification.
    // For this implementation, we'll decode it and trust it if verification is not fully configured.
    const decodedToken = await admin.auth().verifyIdToken(idToken);
    const { email, name, picture, uid } = decodedToken;

    let user = await q1('SELECT * FROM users WHERE email=?', [email]);
    if (!user) {
      // Create new user if they don't exist
      // Use a random password hash since they'll use Google to login
      const randomPass = crypto.randomBytes(16).toString('hex');
      const hash = await bcrypt.hash(randomPass, 12);
      // Use name from Google as initial username, ensure it's unique
      let username = name || email.split('@')[0];
      const existingUser = await q1('SELECT id FROM users WHERE username=?', [username]);
      if (existingUser) username = `${username}_${uid.slice(0, 5)}`;

      const r = await qRun('INSERT INTO users (username,email,password_hash,avatar_url,onboarded) VALUES (?,?,?,?,0)', 
        [username, email, hash, picture || null]);
      user = { id: r.insertId, username, email, avatar_url: picture, onboarded: 0 };
      await log('info', 'auth', `Registered via Google: ${username}`, null, user.id);
    } else {
      if (user.is_banned) return res.status(403).json({ error: 'Account suspended.' });
      await qRun('UPDATE users SET last_login=NOW(), avatar_url=? WHERE id=?', [picture || user.avatar_url, user.id]);
    }

    const token = jwt.sign({ id: user.id, username: user.username, email: user.email }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token, user: { id: user.id, username: user.username, email: user.email, avatar_url: user.avatar_url, onboarded: user.onboarded, profession: user.profession } });
  } catch (err) {
    console.error('[Google Auth]', err);
    res.status(401).json({ error: 'Google authentication failed. Please try again.' });
  }
});

app.get('/api/auth/me', authGuard, async (req, res) => {
  try {
    const user = await q1('SELECT id,username,email,avatar_url,profession,onboarded,created_at,last_login FROM users WHERE id=?', [req.user.id]);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(user);
  } catch { res.status(500).json({ error: 'Could not fetch profile' }); }
});

app.put('/api/auth/profile', authGuard, async (req, res) => {
  const { username, avatar_url, profession } = req.body;
  try {
    await qRun('UPDATE users SET username=?,avatar_url=?,profession=? WHERE id=?', [username, avatar_url, profession, req.user.id]);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Could not update profile' }); }
});

app.post('/api/auth/onboarding', authGuard, async (req, res) => {
  const { username, referral_source, profession } = req.body;
  try {
    if (username) {
      await qRun('UPDATE users SET username=?, referral_source=?, profession=?, onboarded=1 WHERE id=?', 
        [username, referral_source || null, profession || null, req.user.id]);
      await setUserMemory(req.user.id, 'name', username);
    } else {
      await qRun('UPDATE users SET referral_source=?, profession=?, onboarded=1 WHERE id=?', 
        [referral_source || null, profession || null, req.user.id]);
    }
    if (profession) await setUserMemory(req.user.id, 'profession', profession);
    res.json({ success: true });
  } catch (err) { 
    console.error('[Onboarding]', err);
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'This name is already taken. Please try another.' });
    res.status(500).json({ error: 'Could not complete onboarding' }); 
  }
});

app.post('/api/auth/forgot-password', async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: 'Email required' });
  try {
    const user = await q1('SELECT id,username FROM users WHERE email=?', [email]);
    if (!user) return res.json({ message: 'If that email exists, a reset code has been sent.' });
    const otp = String(Math.floor(100000 + Math.random() * 900000));
    await qRun('UPDATE users SET otp_code=?,otp_expires=DATE_ADD(NOW(),INTERVAL 15 MINUTE) WHERE id=?', [otp, user.id]);
    const sent = await sendOtpEmail(email, user.username, otp);
    if (sent) res.json({ message: 'Reset code sent to your email.' });
    else res.json({ message: 'Email service not configured. Use code below for testing.', demo_otp: otp });
  } catch (err) { console.error('[ForgotPW]', err); res.status(500).json({ error: 'Failed to process request.' }); }
});

app.post('/api/auth/verify-otp', async (req, res) => {
  const { email, otp } = req.body;
  if (!email || !otp) return res.status(400).json({ error: 'Email and code required' });
  try {
    const user = await q1('SELECT id FROM users WHERE email=? AND otp_code=? AND otp_expires > NOW()', [email, otp.trim()]);
    if (!user) return res.status(400).json({ error: 'Invalid or expired code.' });
    const resetToken = crypto.randomBytes(32).toString('hex');
    await qRun('UPDATE users SET otp_code=NULL,otp_expires=NULL,reset_token=?,reset_token_expires=DATE_ADD(NOW(),INTERVAL 10 MINUTE) WHERE id=?', [resetToken, user.id]);
    res.json({ reset_token: resetToken });
  } catch { res.status(500).json({ error: 'Verification failed.' }); }
});

app.post('/api/auth/reset-password', async (req, res) => {
  const { token, password } = req.body;
  if (!token || !password) return res.status(400).json({ error: 'Token and password required' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  try {
    const user = await q1('SELECT id FROM users WHERE reset_token=? AND reset_token_expires > NOW()', [token]);
    if (!user) return res.status(400).json({ error: 'Invalid or expired reset link. Please request a new one.' });
    const hash = await bcrypt.hash(password, 12);
    await qRun('UPDATE users SET password_hash=?,reset_token=NULL,reset_token_expires=NULL WHERE id=?', [hash, user.id]);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Reset failed.' }); }
});

/* ── MEMORY API ─────────────────────────────────────────────── */
app.get('/api/memory', authGuard, async (req, res) => {
  try { res.json(await getUserMemory(req.user.id)); }
  catch { res.json({}); }
});

app.delete('/api/memory/:key', authGuard, async (req, res) => {
  try {
    await qRun('DELETE FROM user_memory WHERE user_id=? AND memory_key=?', [req.user.id, req.params.key]);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Failed' }); }
});

app.delete('/api/memory', authGuard, async (req, res) => {
  try { await qRun('DELETE FROM user_memory WHERE user_id=?', [req.user.id]); res.json({ success: true }); }
  catch { res.status(500).json({ error: 'Failed' }); }
});

/* ── NOTIFICATIONS (public) ─────────────────────────────────── */
app.get('/api/notifications', async (req, res) => {
  try {
    res.json(await qAll('SELECT * FROM notifications WHERE is_active=1 AND (expires_at IS NULL OR expires_at>NOW()) ORDER BY created_at DESC LIMIT 5'));
  } catch { res.json([]); }
});

/* ── PAGE TRACKING ──────────────────────────────────────────── */
app.post('/api/track', async (req, res) => {
  try {
    const { session_id, page } = req.body;
    let userId = null;
    const h = req.headers.authorization;
    if (h?.startsWith('Bearer ')) try { userId = jwt.verify(h.slice(7), JWT_SECRET).id; } catch {}
    await qRun('INSERT INTO page_views (session_id,page,user_id,ip_address,user_agent) VALUES (?,?,?,?,?)',
      [session_id, page, userId, req.ip, (req.headers['user-agent'] || '').slice(0, 255)]);
    res.json({ ok: true });
  } catch { res.json({ ok: false }); }
});

/* ══════════════════════════════════════════════════════════════
   CHAT ROUTES
══════════════════════════════════════════════════════════════ */
app.get('/api/chats', authGuard, async (req, res) => {
  try {
    const rows = await qAll(
      `SELECT c.*, (SELECT content FROM messages m WHERE m.chat_id=c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
         (SELECT COUNT(*) FROM messages m WHERE m.chat_id=c.id) AS message_count
       FROM chats c WHERE c.user_id=? ORDER BY c.updated_at DESC`, [req.user.id]);
    res.json(rows);
  } catch { res.status(500).json({ error: 'Could not load chats' }); }
});

app.post('/api/chats', authGuard, async (req, res) => {
  try {
    const r = await qRun('INSERT INTO chats (user_id,title) VALUES (?,?)', [req.user.id, (req.body.title || 'New Chat').slice(0, 255)]);
    res.status(201).json(await q1('SELECT * FROM chats WHERE id=?', [r.insertId]));
  } catch { res.status(500).json({ error: 'Could not create chat' }); }
});

app.get('/api/chats/:id', authGuard, async (req, res) => {
  try {
    const chat = await q1('SELECT * FROM chats WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
    if (!chat) return res.status(404).json({ error: 'Chat not found' });
    const messages = await qAll('SELECT * FROM messages WHERE chat_id=? ORDER BY created_at ASC', [req.params.id]);
    res.json({ ...chat, messages });
  } catch { res.status(500).json({ error: 'Could not load chat' }); }
});

app.put('/api/chats/:id', authGuard, async (req, res) => {
  const { title, is_pinned } = req.body;
  const fields = [], values = [];
  if (title !== undefined)     { fields.push('title=?');     values.push(title); }
  if (is_pinned !== undefined) { fields.push('is_pinned=?'); values.push(is_pinned); }
  if (!fields.length) return res.status(400).json({ error: 'Nothing to update' });
  try {
    await qRun(`UPDATE chats SET ${fields.join(',')} WHERE id=? AND user_id=?`, [...values, req.params.id, req.user.id]);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Could not update chat' }); }
});

app.delete('/api/chats/:id', authGuard, async (req, res) => {
  try {
    await qRun('DELETE FROM messages WHERE chat_id=?', [req.params.id]);
    await qRun('DELETE FROM chats WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Could not delete chat' }); }
});

app.delete('/api/chats', authGuard, async (req, res) => {
  try {
    const chats = await qAll('SELECT id FROM chats WHERE user_id=?', [req.user.id]);
    if (chats.length) {
      const ids = chats.map(c => c.id);
      await qRun(`DELETE FROM messages WHERE chat_id IN (${ids.map(()=>'?').join(',')})`, ids);
    }
    await qRun('DELETE FROM chats WHERE user_id=?', [req.user.id]);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Could not delete chats' }); }
});

/* ── SEND MESSAGE (SSE Streaming) ───────────────────────────── */
app.post('/api/chats/:id/messages/stream', authGuard, upload.single('file'), async (req, res) => {
  const { content } = req.body;
  const chatId = parseInt(req.params.id);
  if (!content && !req.file) return res.status(400).json({ error: 'Message or file required' });

  // SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const startTime = Date.now();

  try {
    const chat = await q1('SELECT * FROM chats WHERE id=? AND user_id=?', [chatId, req.user.id]);
    if (!chat) { send('error', { message: 'Chat not found' }); return res.end(); }

    // Moderation check
    if (content) {
      const mod = await moderateContent(content);
      if (mod.flagged) {
        await qRun('INSERT INTO flagged_content (message_id,chat_id,user_id,reason,auto_flagged) VALUES (NULL,?,?,?,1)',
          [chatId, req.user.id, mod.reason]);
        send('error', { message: 'Your message was flagged. Please keep conversations respectful.' });
        return res.end();
      }
    }

    // Save user message
    const fileUrl = req.file ? `/uploads/${req.file.filename}` : null;
    const userR = await qRun('INSERT INTO messages (chat_id,role,content,file_url) VALUES (?,?,?,?)',
      [chatId, 'user', content || '', fileUrl]);
    const userMsg = await q1('SELECT * FROM messages WHERE id=?', [userR.insertId]);
    send('user_message', userMsg);

    // Auto-title
    const cnt = await qN('SELECT COUNT(*) FROM messages WHERE chat_id=?', [chatId]);
    if (cnt <= 1 && content) await qRun('UPDATE chats SET title=? WHERE id=?', [content.slice(0, 60), chatId]);

    // Build context with memory
    const history = await qAll('SELECT role,content FROM messages WHERE chat_id=? ORDER BY created_at ASC LIMIT ?',
      [chatId, cfg.max_context_messages]);
    const memory = await getUserMemory(req.user.id);
    const memoryContext = Object.keys(memory).length
      ? `User context: ${Object.entries(memory).map(([k,v])=>`${k}=${v}`).join(', ')}\n\n`
      : '';

    // RAG: search knowledge base
    const ragContext = cfg.knowledge_base_enabled && content ? await searchKnowledgeBase(content) : '';

    let prompt = '';
    if (cfg.system_prompt) prompt += cfg.system_prompt + '\n\n';
    if (memoryContext) prompt += memoryContext;

    if (history.length > 1) {
      const ctx = history.slice(0, -1).map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`).join('\n');
      prompt += `Previous conversation:\n${ctx}\n\n`;
    }

    // File content extraction
    let fileContent = '';
    if (req.file) {
      const text = extractTextFromFile(req.file.path, req.file.mimetype);
      if (text) fileContent = `\n\n[Attached file: ${req.file.originalname}]\n${text}`;
    }

    prompt += `User: ${content || '[file only]'}${fileContent}${ragContext}`;

    const isImage = (content || '').trim().toLowerCase().startsWith('/image');
    const apiUrl = isImage ? cfg.image_api_url : cfg.llm_api_url;

    if (!apiUrl) {
      send('error', { message: 'AI service is not configured. Please contact the administrator.' });
      return res.end();
    }

    // Simulate streaming by calling API then word-by-word streaming
    let aiText = '';
    try {
      let aiResponse;
      if (req.file && !isImage) {
        const fd = new FormData();
        fd.append('prompt', prompt);
        fd.append('file', fs.createReadStream(req.file.path), req.file.originalname);
        const r = await fetch(apiUrl, { method: 'POST', body: fd, headers: fd.getHeaders(), timeout: 30000 });
        aiResponse = await r.json();
      } else {
        const r = await fetch(apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt }),
          timeout: 30000
        });
        aiResponse = await r.json();
      }
      if (aiResponse.status !== 'success') throw new Error('API_ERROR');
      aiText = (aiResponse.text || '').trim();
    } catch (err) {
      const msg = friendlyError(err);
      send('error', { message: msg });
      await trackUsage(req.user.id, chatId, 0, isImage ? 'image' : 'chat', Date.now() - startTime, false);
      return res.end();
    }

    // Stream word by word
    send('start', { streaming: true });
    const words = aiText.split(' ');
    let streamed = '';
    for (let i = 0; i < words.length; i++) {
      const chunk = (i === 0 ? '' : ' ') + words[i];
      streamed += chunk;
      send('chunk', { text: chunk });
      // Realistic delay: faster for shorter texts
      await new Promise(r => setTimeout(r, Math.min(30, 5 + Math.random() * 25)));
    }

    // Save AI message
    const aiR = await qRun('INSERT INTO messages (chat_id,role,content) VALUES (?,?,?)', [chatId, 'assistant', aiText]);
    const aiMsg = await q1('SELECT * FROM messages WHERE id=?', [aiR.insertId]);
    await qRun('UPDATE chats SET updated_at=NOW() WHERE id=?', [chatId]);

    // Track usage
    const tokens = estimateTokens(prompt + aiText);
    await trackUsage(req.user.id, chatId, tokens, isImage ? 'image' : 'chat', Date.now() - startTime, true);

    // Memory extraction
    await extractMemoryFromConversation(req.user.id, content || '', aiText);

    // Emit via socket
    const io = req.app.get('io');
    if (io) {
      io.to(`chat_${chatId}`).emit('new_message', { userMessage: userMsg, aiMessage: aiMsg, chatId });
      io.to(`user_${req.user.id}`).emit('chat_updated', { chatId });
    }

    send('done', { aiMessage: aiMsg, userMessage: userMsg });
    res.end();
  } catch (err) {
    console.error('[Stream]', err);
    send('error', { message: friendlyError(err) });
    res.end();
  }
});

/* ── SEND MESSAGE (non-streaming fallback) ──────────────────── */
app.post('/api/chats/:id/messages', authGuard, upload.single('file'), async (req, res) => {
  const { content } = req.body;
  const chatId = parseInt(req.params.id);
  if (!content && !req.file) return res.status(400).json({ error: 'Message or file required' });
  const startTime = Date.now();
  try {
    const chat = await q1('SELECT * FROM chats WHERE id=? AND user_id=?', [chatId, req.user.id]);
    if (!chat) return res.status(404).json({ error: 'Chat not found' });

    if (content) {
      const mod = await moderateContent(content);
      if (mod.flagged) {
        await qRun('INSERT INTO flagged_content (message_id,chat_id,user_id,reason,auto_flagged) VALUES (NULL,?,?,?,1)', [chatId, req.user.id, mod.reason]);
        return res.status(400).json({ error: 'Message flagged. Please keep conversations respectful.' });
      }
    }

    const fileUrl = req.file ? `/uploads/${req.file.filename}` : null;
    const userR = await qRun('INSERT INTO messages (chat_id,role,content,file_url) VALUES (?,?,?,?)', [chatId, 'user', content || '', fileUrl]);
    const userMsg = await q1('SELECT * FROM messages WHERE id=?', [userR.insertId]);

    const cnt = await qN('SELECT COUNT(*) FROM messages WHERE chat_id=?', [chatId]);
    if (cnt <= 1 && content) await qRun('UPDATE chats SET title=? WHERE id=?', [content.slice(0, 60), chatId]);

    const history = await qAll('SELECT role,content FROM messages WHERE chat_id=? ORDER BY created_at ASC LIMIT ?', [chatId, cfg.max_context_messages]);
    const memory  = await getUserMemory(req.user.id);
    const memCtx  = Object.keys(memory).length ? `User context: ${Object.entries(memory).map(([k,v])=>`${k}=${v}`).join(', ')}\n\n` : '';
    const ragCtx  = cfg.knowledge_base_enabled && content ? await searchKnowledgeBase(content) : '';

    let prompt = (cfg.system_prompt || '') + '\n\n' + memCtx;
    if (history.length > 1) {
      const ctx = history.slice(0,-1).map(m=>`${m.role==='user'?'User':'Assistant'}: ${m.content}`).join('\n');
      prompt += `Previous conversation:\n${ctx}\n\n`;
    }
    if (req.file) {
      const text = extractTextFromFile(req.file.path, req.file.mimetype);
      if (text) prompt += `[Attached: ${req.file.originalname}]\n${text}\n\n`;
    }
    prompt += `User: ${content || '[file only]'}${ragCtx}`;

    const isImage = (content || '').trim().toLowerCase().startsWith('/image');
    const apiUrl  = isImage ? cfg.image_api_url : cfg.llm_api_url;
    if (!apiUrl) return res.status(503).json({ error: 'AI service is not configured. Please contact the administrator.' });

    let aiText;
    try {
      let aiResponse;
      if (req.file) {
        const fd = new FormData();
        fd.append('prompt', prompt);
        fd.append('file', fs.createReadStream(req.file.path), req.file.originalname);
        const r = await fetch(apiUrl, { method: 'POST', body: fd, headers: fd.getHeaders() });
        aiResponse = await r.json();
      } else {
        const r = await fetch(apiUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }) });
        aiResponse = await r.json();
      }
      if (aiResponse.status !== 'success') throw new Error('API_ERROR');
      aiText = (aiResponse.text || '').trim();
    } catch (err) {
      await trackUsage(req.user.id, chatId, 0, 'chat', Date.now() - startTime, false);
      return res.status(503).json({ error: friendlyError(err) });
    }

    const aiR = await qRun('INSERT INTO messages (chat_id,role,content) VALUES (?,?,?)', [chatId, 'assistant', aiText]);
    const aiMsg = await q1('SELECT * FROM messages WHERE id=?', [aiR.insertId]);
    await qRun('UPDATE chats SET updated_at=NOW() WHERE id=?', [chatId]);

    const tokens = estimateTokens(prompt + aiText);
    await trackUsage(req.user.id, chatId, tokens, isImage ? 'image' : 'chat', Date.now() - startTime, true);
    await extractMemoryFromConversation(req.user.id, content || '', aiText);

    const io = req.app.get('io');
    if (io) {
      io.to(`chat_${chatId}`).emit('new_message', { userMessage: userMsg, aiMessage: aiMsg, chatId });
      io.to(`user_${req.user.id}`).emit('chat_updated', { chatId });
    }
    res.json({ userMessage: userMsg, aiMessage: aiMsg });
  } catch (err) {
    console.error('[Message]', err);
    res.status(500).json({ error: friendlyError(err) });
  }
});

app.delete('/api/messages/:id', authGuard, async (req, res) => {
  try {
    await qRun('DELETE m FROM messages m JOIN chats c ON m.chat_id=c.id WHERE m.id=? AND c.user_id=?', [req.params.id, req.user.id]);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Could not delete message' }); }
});

app.get('/api/search', authGuard, async (req, res) => {
  const { q } = req.query;
  if (!q) return res.json([]);
  try {
    res.json(await qAll(
      `SELECT m.*,c.title AS chat_title FROM messages m JOIN chats c ON m.chat_id=c.id
       WHERE c.user_id=? AND m.content LIKE ? ORDER BY m.created_at DESC LIMIT 20`,
      [req.user.id, `%${q}%`]));
  } catch { res.json([]); }
});

app.get('/api/stats', authGuard, async (req, res) => {
  try {
    const total_chats    = await qN('SELECT COUNT(*) FROM chats WHERE user_id=?', [req.user.id]);
    const total_messages = await qN('SELECT COUNT(*) FROM messages m JOIN chats c ON m.chat_id=c.id WHERE c.user_id=?', [req.user.id]);
    const total_tokens   = await qN('SELECT COALESCE(SUM(tokens_used),0) FROM usage_tracking WHERE user_id=?', [req.user.id]);
    res.json({ total_chats, total_messages, total_tokens });
  } catch { res.json({ total_chats: 0, total_messages: 0, total_tokens: 0 }); }
});

/* ── USER USAGE STATS ───────────────────────────────────────── */
app.get('/api/usage', authGuard, async (req, res) => {
  try {
    const today     = await qN('SELECT COUNT(*) FROM usage_tracking WHERE user_id=? AND DATE(created_at)=CURDATE()', [req.user.id]);
    const month     = await qN('SELECT COUNT(*) FROM usage_tracking WHERE user_id=? AND MONTH(created_at)=MONTH(NOW())', [req.user.id]);
    const tokens    = await qN('SELECT COALESCE(SUM(tokens_used),0) FROM usage_tracking WHERE user_id=?', [req.user.id]);
    const plan      = await q1('SELECT * FROM user_plans WHERE user_id=?', [req.user.id]);
    const daily_limit = plan?.daily_limit || cfg.free_daily_limit;
    res.json({ today, month, tokens, daily_limit, remaining: Math.max(0, daily_limit - today) });
  } catch { res.json({ today: 0, month: 0, tokens: 0, daily_limit: 50, remaining: 50 }); }
});

/* ══════════════════════════════════════════════════════════════
   ADMIN AUTH
══════════════════════════════════════════════════════════════ */
app.post('/api/admin/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  try {
    const admin = await q1('SELECT * FROM admins WHERE email=?', [email]);
    if (!admin) return res.status(401).json({ error: 'Invalid credentials' });
    const ok = await bcrypt.compare(password, admin.password_hash);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials' });
    await qRun('UPDATE admins SET last_login=NOW() WHERE id=?', [admin.id]);
    const token = jwt.sign({ id: admin.id, username: admin.username, email: admin.email, role: admin.role, isAdmin: true }, ADMIN_SECRET, { expiresIn: '8h' });
    await log('info', 'admin', `Admin login: ${admin.username}`);
    res.json({ token, admin: { id: admin.id, username: admin.username, email: admin.email, role: admin.role } });
  } catch (err) { console.error('[AdminLogin]', err); res.status(500).json({ error: 'Login failed.' }); }
});

app.post('/api/admin/register', async (req, res) => {
  const { username, email, password, invite_code, role = 'admin' } = req.body;
  if (!username || !email || !password) return res.status(400).json({ error: 'All fields required' });
  if (username.length < 3) return res.status(400).json({ error: 'Username min 3 chars' });
  if (password.length < 8) return res.status(400).json({ error: 'Password min 8 chars' });
  const INVITE_CODE = process.env.ADMIN_INVITE_CODE || 'KinyaBot-Admin-2024';
  try {
    const totalAdmins = await qN('SELECT COUNT(*) FROM admins');
    if (totalAdmins > 0 && (invite_code || '').trim() !== INVITE_CODE)
      return res.status(403).json({ error: `Invalid invite code. Use: ${INVITE_CODE}` });
    const existing = await q1('SELECT id FROM admins WHERE email=? OR username=?', [email, username]);
    if (existing) return res.status(409).json({ error: 'Email or username already taken' });
    const hash = await bcrypt.hash(password, 12);
    const assignedRole = totalAdmins === 0 ? 'super_admin' : role;
    const r = await qRun('INSERT INTO admins (username,email,password_hash,role) VALUES (?,?,?,?)', [username, email, hash, assignedRole]);
    const token = jwt.sign({ id: r.insertId, username, email, role: assignedRole, isAdmin: true }, ADMIN_SECRET, { expiresIn: '8h' });
    await log('info', 'admin', `Admin registered: ${username}`);
    res.status(201).json({ token, admin: { id: r.insertId, username, email, role: assignedRole } });
  } catch (err) { console.error('[AdminReg]', err); res.status(500).json({ error: 'Registration failed: ' + err.message }); }
});

/* ══════════════════════════════════════════════════════════════
   ADMIN — DASHBOARD & ANALYTICS
══════════════════════════════════════════════════════════════ */
app.get('/api/admin/dashboard', adminGuard, async (req, res) => {
  try {
    const total_users    = await qN('SELECT COUNT(*) FROM users');
    const total_chats    = await qN('SELECT COUNT(*) FROM chats');
    const total_messages = await qN('SELECT COUNT(*) FROM messages');
    const active_today   = await qN('SELECT COUNT(*) FROM users WHERE DATE(last_login)=CURDATE()');
    const new_today      = await qN('SELECT COUNT(*) FROM users WHERE DATE(created_at)=CURDATE()');
    const msgs_today     = await qN('SELECT COUNT(*) FROM messages WHERE DATE(created_at)=CURDATE()');
    const total_views    = await qN('SELECT COUNT(*) FROM page_views');
    const views_today    = await qN('SELECT COUNT(*) FROM page_views WHERE DATE(created_at)=CURDATE()');
    const total_tokens   = await qN('SELECT COALESCE(SUM(tokens_used),0) FROM usage_tracking');
    const total_cost     = (total_tokens / 1000 * (cfg.cost_per_1k_tokens || 0.002)).toFixed(4);
    const daily_users    = await qAll(`SELECT DATE(created_at) AS date,COUNT(*) AS count FROM users WHERE created_at>=DATE_SUB(CURDATE(),INTERVAL 7 DAY) GROUP BY DATE(created_at) ORDER BY date ASC`);
    const daily_messages = await qAll(`SELECT DATE(created_at) AS date,COUNT(*) AS count FROM messages WHERE created_at>=DATE_SUB(CURDATE(),INTERVAL 7 DAY) GROUP BY DATE(created_at) ORDER BY date ASC`);
    const daily_views    = await qAll(`SELECT DATE(created_at) AS date,COUNT(*) AS count FROM page_views WHERE created_at>=DATE_SUB(CURDATE(),INTERVAL 7 DAY) GROUP BY DATE(created_at) ORDER BY date ASC`);
    const professions    = await qAll(`SELECT profession,COUNT(*) AS count FROM users WHERE profession IS NOT NULL GROUP BY profession ORDER BY count DESC LIMIT 8`);
    const referrals      = await qAll(`SELECT referral_source,COUNT(*) AS count FROM users WHERE referral_source IS NOT NULL GROUP BY referral_source ORDER BY count DESC LIMIT 8`);
    const flagged_count  = await qN('SELECT COUNT(*) FROM flagged_content WHERE reviewed=0');
    res.json({ total_users,total_chats,total_messages,active_today,new_today,msgs_today,total_views,views_today,total_tokens,total_cost,daily_users,daily_messages,daily_views,professions,referrals,flagged_count });
  } catch (err) { console.error('[AdminDash]', err); res.status(500).json({ error: 'Could not load dashboard' }); }
});

app.get('/api/admin/analytics', adminGuard, async (req, res) => {
  try {
    const top_users       = await qAll(`SELECT u.username,u.email,COUNT(m.id) AS msg_count FROM users u LEFT JOIN chats c ON c.user_id=u.id LEFT JOIN messages m ON m.chat_id=c.id GROUP BY u.id ORDER BY msg_count DESC LIMIT 10`);
    const hourly_activity = await qAll(`SELECT HOUR(created_at) AS hour,COUNT(*) AS count FROM messages WHERE created_at>=DATE_SUB(NOW(),INTERVAL 7 DAY) GROUP BY HOUR(created_at) ORDER BY hour ASC`);
    const monthly_users   = await qAll(`SELECT DATE_FORMAT(created_at,'%Y-%m') AS month,COUNT(*) AS count FROM users WHERE created_at>=DATE_SUB(NOW(),INTERVAL 12 MONTH) GROUP BY month ORDER BY month ASC`);
    const monthly_messages= await qAll(`SELECT DATE_FORMAT(created_at,'%Y-%m') AS month,COUNT(*) AS count FROM messages WHERE created_at>=DATE_SUB(NOW(),INTERVAL 12 MONTH) GROUP BY month ORDER BY month ASC`);
    const role_dist       = await qAll(`SELECT onboarded,COUNT(*) AS count FROM users GROUP BY onboarded`);
    const token_usage     = await qAll(`SELECT DATE(created_at) AS date,SUM(tokens_used) AS tokens,COUNT(*) AS requests,AVG(response_ms) AS avg_ms FROM usage_tracking WHERE created_at>=DATE_SUB(NOW(),INTERVAL 30 DAY) GROUP BY DATE(created_at) ORDER BY date ASC`);
    const success_rate    = await q1(`SELECT SUM(success) AS ok,COUNT(*) AS total FROM usage_tracking WHERE created_at>=DATE_SUB(NOW(),INTERVAL 7 DAY)`);
    res.json({ top_users,hourly_activity,monthly_users,monthly_messages,role_dist,token_usage,success_rate });
  } catch (err) { res.json({ top_users:[],hourly_activity:[],monthly_users:[],monthly_messages:[],role_dist:[],token_usage:[],success_rate:{ok:0,total:0} }); }
});

/* ── USERS ──────────────────────────────────────────────────── */
app.get('/api/admin/users', adminGuard, async (req, res) => {
  const { page=1, limit=20, search='' } = req.query;
  const offset = (parseInt(page)-1)*parseInt(limit);
  const like = `%${search}%`;
  try {
    const users = await qAll(`SELECT id,username,email,profession,referral_source,onboarded,is_banned,created_at,last_login,avatar_url FROM users WHERE username LIKE ? OR email LIKE ? ORDER BY created_at DESC LIMIT ? OFFSET ?`, [like,like,parseInt(limit),offset]);
    const total = await qN('SELECT COUNT(*) FROM users WHERE username LIKE ? OR email LIKE ?', [like,like]);
    res.json({ users, total, page:parseInt(page), pages:Math.ceil(total/parseInt(limit))||1 });
  } catch { res.status(500).json({ error: 'Could not load users' }); }
});

app.get('/api/admin/users/:id/stats', adminGuard, async (req, res) => {
  try {
    const total_chats    = await qN('SELECT COUNT(*) FROM chats WHERE user_id=?', [req.params.id]);
    const total_messages = await qN('SELECT COUNT(*) FROM messages m JOIN chats c ON m.chat_id=c.id WHERE c.user_id=?', [req.params.id]);
    const total_tokens   = await qN('SELECT COALESCE(SUM(tokens_used),0) FROM usage_tracking WHERE user_id=?', [req.params.id]);
    const last_ip        = (await q1('SELECT ip_address FROM page_views WHERE user_id=? ORDER BY created_at DESC LIMIT 1', [req.params.id]))?.ip_address || null;
    const memory         = await getUserMemory(req.params.id);
    res.json({ total_chats, total_messages, total_tokens, last_ip, memory });
  } catch { res.json({ total_chats:0,total_messages:0,total_tokens:0,last_ip:null,memory:{} }); }
});

app.put('/api/admin/users/:id/ban', adminGuard, async (req, res) => {
  const { banned } = req.body;
  try {
    await qRun('UPDATE users SET is_banned=? WHERE id=?', [banned?1:0, req.params.id]);
    await log('warn','admin',`${banned?'Banned':'Unbanned'} user ${req.params.id}`);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Could not update user' }); }
});

app.put('/api/admin/users/:id/plan', adminGuard, async (req, res) => {
  const { plan, daily_limit, monthly_limit, tokens_limit } = req.body;
  try {
    await qRun(`INSERT INTO user_plans (user_id,plan,daily_limit,monthly_limit,tokens_limit) VALUES (?,?,?,?,?)
      ON DUPLICATE KEY UPDATE plan=?,daily_limit=?,monthly_limit=?,tokens_limit=?`,
      [req.params.id,plan,daily_limit||50,monthly_limit||500,tokens_limit||100000,
       plan,daily_limit||50,monthly_limit||500,tokens_limit||100000]);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Could not update plan' }); }
});

app.put('/api/admin/users/:id/reset-password', adminGuard, async (req, res) => {
  const { password } = req.body;
  if (!password || password.length < 8) return res.status(400).json({ error: 'Password min 8 chars' });
  try {
    const hash = await bcrypt.hash(password, 12);
    await qRun('UPDATE users SET password_hash=? WHERE id=?', [hash, req.params.id]);
    await log('warn','admin',`Password reset for user ${req.params.id}`);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Failed' }); }
});

// Clear user memory (admin)
app.delete('/api/admin/users/:id/memory', adminGuard, async (req, res) => {
  try { await qRun('DELETE FROM user_memory WHERE user_id=?', [req.params.id]); res.json({ success: true }); }
  catch { res.status(500).json({ error: 'Failed' }); }
});

app.delete('/api/admin/users/:id', adminGuard, async (req, res) => {
  try {
    await qRun('DELETE FROM users WHERE id=?', [req.params.id]);
    await log('warn','admin',`Deleted user ${req.params.id}`);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Could not delete user' }); }
});

/* ── CHATS (admin) ──────────────────────────────────────────── */
app.get('/api/admin/chats', adminGuard, async (req, res) => {
  const { page=1, limit=20, search='' } = req.query;
  const offset = (parseInt(page)-1)*parseInt(limit);
  try {
    const like = `%${search}%`;
    const chats = await qAll(`SELECT c.*,u.username,u.email,(SELECT COUNT(*) FROM messages m WHERE m.chat_id=c.id) AS msg_count FROM chats c JOIN users u ON c.user_id=u.id WHERE c.title LIKE ? OR u.username LIKE ? ORDER BY c.updated_at DESC LIMIT ? OFFSET ?`,
      [like,like,parseInt(limit),offset]);
    const total = await qN('SELECT COUNT(*) FROM chats');
    res.json({ chats, total });
  } catch { res.status(500).json({ error: 'Could not load chats' }); }
});

app.get('/api/admin/chats/:id/messages', adminGuard, async (req, res) => {
  try {
    const chat = await q1('SELECT * FROM chats WHERE id=?', [req.params.id]);
    if (!chat) return res.status(404).json({ error: 'Not found' });
    const messages = await qAll('SELECT * FROM messages WHERE chat_id=? ORDER BY created_at ASC', [req.params.id]);
    const user = await q1('SELECT username,email FROM users WHERE id=?', [chat.user_id]);
    res.json({ chat, messages, user });
  } catch { res.status(500).json({ error: 'Failed' }); }
});

app.delete('/api/admin/chats/:id', adminGuard, async (req, res) => {
  try {
    await qRun('DELETE FROM messages WHERE chat_id=?', [req.params.id]);
    await qRun('DELETE FROM chats WHERE id=?', [req.params.id]);
    await log('warn','admin',`Admin deleted chat ${req.params.id}`);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Failed' }); }
});

/* ── NOTIFICATIONS ──────────────────────────────────────────── */
app.get('/api/admin/notifications', adminGuard, async (req, res) => {
  try { res.json(await qAll('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 50')); }
  catch { res.json([]); }
});

app.post('/api/admin/notifications', adminGuard, async (req, res) => {
  const { title, message, type='info', expires_at } = req.body;
  if (!title || !message) return res.status(400).json({ error: 'Title and message required' });
  try {
    const r = await qRun('INSERT INTO notifications (title,message,type,is_active,created_by,expires_at) VALUES (?,?,?,1,?,?)',
      [title, message, type, req.admin.id, expires_at || null]);
    const notif = await q1('SELECT * FROM notifications WHERE id=?', [r.insertId]);
    const io = req.app.get('io'); if (io) io.emit('admin_notification', notif);
    await log('info','admin',`Notification: ${title}`);
    res.json(notif);
  } catch { res.status(500).json({ error: 'Failed' }); }
});

app.put('/api/admin/notifications/:id', adminGuard, async (req, res) => {
  try { await qRun('UPDATE notifications SET is_active=? WHERE id=?', [req.body.is_active?1:0, req.params.id]); res.json({ success:true }); }
  catch { res.status(500).json({ error: 'Failed' }); }
});

app.delete('/api/admin/notifications/:id', adminGuard, async (req, res) => {
  try { await qRun('DELETE FROM notifications WHERE id=?', [req.params.id]); res.json({ success:true }); }
  catch { res.status(500).json({ error: 'Failed' }); }
});

/* ── SETTINGS ───────────────────────────────────────────────── */
app.get('/api/admin/settings', adminGuard, (_, res) => res.json(cfg));
app.put('/api/admin/settings', adminGuard, async (req, res) => {
  try {
    cfg = { ...cfg, ...req.body };
    saveCfg();
    await log('info','admin',`Settings updated by ${req.admin.username}`);
    const io = req.app.get('io');
    if (io && req.body.maintenance_mode !== undefined) io.emit('maintenance_mode', { active: req.body.maintenance_mode });
    res.json({ success: true, settings: cfg });
  } catch { res.status(500).json({ error: 'Failed to save settings' }); }
});

/* ── USAGE & BILLING ────────────────────────────────────────── */
app.get('/api/admin/usage', adminGuard, async (req, res) => {
  try {
    const total_tokens    = await qN('SELECT COALESCE(SUM(tokens_used),0) FROM usage_tracking');
    const total_requests  = await qN('SELECT COUNT(*) FROM usage_tracking');
    const success_requests= await qN('SELECT COUNT(*) FROM usage_tracking WHERE success=1');
    const total_cost      = (total_tokens/1000*(cfg.cost_per_1k_tokens||0.002)).toFixed(4);
    const by_user         = await qAll(`SELECT u.username,SUM(ut.tokens_used) AS tokens,COUNT(ut.id) AS requests FROM usage_tracking ut JOIN users u ON ut.user_id=u.id GROUP BY ut.user_id ORDER BY tokens DESC LIMIT 10`);
    const by_day          = await qAll(`SELECT DATE(created_at) AS date,SUM(tokens_used) AS tokens,COUNT(*) AS requests,AVG(response_ms) AS avg_ms FROM usage_tracking WHERE created_at>=DATE_SUB(NOW(),INTERVAL 30 DAY) GROUP BY DATE(created_at) ORDER BY date ASC`);
    const plans           = await qAll('SELECT plan,COUNT(*) AS count FROM user_plans GROUP BY plan');
    res.json({ total_tokens,total_requests,success_requests,total_cost,by_user,by_day,plans });
  } catch { res.json({ total_tokens:0,total_requests:0,total_cost:0,by_user:[],by_day:[],plans:[] }); }
});

/* ── MODERATION ─────────────────────────────────────────────── */
app.get('/api/admin/moderation', adminGuard, async (req, res) => {
  try {
    const flagged = await qAll(`SELECT fc.*,m.content,u.username FROM flagged_content fc LEFT JOIN messages m ON fc.message_id=m.id LEFT JOIN users u ON fc.user_id=u.id WHERE fc.reviewed=0 ORDER BY fc.created_at DESC LIMIT 50`);
    res.json(flagged);
  } catch { res.json([]); }
});

app.put('/api/admin/moderation/:id/review', adminGuard, async (req, res) => {
  try { await qRun('UPDATE flagged_content SET reviewed=1 WHERE id=?', [req.params.id]); res.json({ success:true }); }
  catch { res.status(500).json({ error: 'Failed' }); }
});

/* ── KNOWLEDGE BASE ─────────────────────────────────────────── */
app.get('/api/admin/knowledge', adminGuard, async (req, res) => {
  try { res.json(await qAll('SELECT id,title,file_type,created_at FROM knowledge_base ORDER BY created_at DESC')); }
  catch { res.json([]); }
});

app.post('/api/admin/knowledge', adminGuard, upload.single('file'), async (req, res) => {
  const { title, content } = req.body;
  if (!title) return res.status(400).json({ error: 'Title required' });
  try {
    let fileContent = content || '';
    let fileUrl = null, fileType = 'text';
    if (req.file) {
      fileUrl = `/uploads/${req.file.filename}`;
      fileType = req.file.mimetype;
      const extracted = extractTextFromFile(req.file.path, req.file.mimetype);
      if (extracted) fileContent = extracted;
    }
    if (!fileContent) return res.status(400).json({ error: 'Content or file required' });
    const r = await qRun('INSERT INTO knowledge_base (title,content,file_url,file_type,uploaded_by) VALUES (?,?,?,?,?)',
      [title, fileContent, fileUrl, fileType, req.admin.id]);
    res.json({ id: r.insertId, title, success: true });
  } catch { res.status(500).json({ error: 'Failed to add knowledge' }); }
});

app.delete('/api/admin/knowledge/:id', adminGuard, async (req, res) => {
  try { await qRun('DELETE FROM knowledge_base WHERE id=?', [req.params.id]); res.json({ success:true }); }
  catch { res.status(500).json({ error: 'Failed' }); }
});

/* ── FILES ──────────────────────────────────────────────────── */
app.get('/api/admin/files', adminGuard, async (req, res) => {
  try {
    const dir = './uploads';
    if (!fs.existsSync(dir)) return res.json({ files:[], total_size:0 });
    const files = fs.readdirSync(dir).map(name => {
      const stat = fs.statSync(`${dir}/${name}`);
      const ext  = name.split('.').pop()?.toLowerCase() || '';
      return { name, size:stat.size, created:stat.birthtime, url:`/uploads/${name}`, type:/^(jpg|jpeg|png|gif|webp|svg)$/.test(ext)?'image':'file', ext };
    }).sort((a,b)=>new Date(b.created)-new Date(a.created));
    res.json({ files, total_size: files.reduce((s,f)=>s+f.size,0) });
  } catch { res.json({ files:[], total_size:0 }); }
});

app.delete('/api/admin/files/:name', adminGuard, async (req, res) => {
  try {
    const p = `./uploads/${req.params.name.replace(/\.\./g,'')}`;
    if (fs.existsSync(p)) fs.unlinkSync(p);
    await log('warn','admin',`Deleted file: ${req.params.name}`);
    res.json({ success:true });
  } catch { res.status(500).json({ error: 'Failed' }); }
});

/* ── VISITORS ───────────────────────────────────────────────── */
app.get('/api/admin/visitors', adminGuard, async (req, res) => {
  try {
    const total   = await qN('SELECT COUNT(DISTINCT session_id) FROM page_views');
    const today   = await qN('SELECT COUNT(DISTINCT session_id) FROM page_views WHERE DATE(created_at)=CURDATE()');
    const by_page = await qAll('SELECT page,COUNT(*) AS views FROM page_views GROUP BY page ORDER BY views DESC LIMIT 10');
    const by_hour = await qAll(`SELECT HOUR(created_at) AS hour,COUNT(*) AS views FROM page_views WHERE created_at>=DATE_SUB(NOW(),INTERVAL 24 HOUR) GROUP BY HOUR(created_at) ORDER BY hour ASC`);
    const recent  = await qAll('SELECT * FROM page_views ORDER BY created_at DESC LIMIT 20');
    res.json({ total,today,by_page,by_hour,recent });
  } catch { res.json({ total:0,today:0,by_page:[],by_hour:[],recent:[] }); }
});

/* ── LOGS ───────────────────────────────────────────────────── */
app.get('/api/admin/logs', adminGuard, async (req, res) => {
  const { level, page=1, limit=50 } = req.query;
  const offset = (parseInt(page)-1)*parseInt(limit);
  try {
    const where  = level && level!=='all' ? 'WHERE level=?' : '';
    const params = level && level!=='all' ? [level] : [];
    const logs  = await qAll(`SELECT * FROM system_logs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`, [...params,parseInt(limit),offset]);
    const total = await qN(`SELECT COUNT(*) FROM system_logs ${where}`, params);
    res.json({ logs, total });
  } catch { res.json({ logs:[],total:0 }); }
});

/* ── SECURITY ───────────────────────────────────────────────── */
app.get('/api/admin/security', adminGuard, async (req, res) => {
  try {
    const suspicious = await qAll(`SELECT ip_address,COUNT(*) AS hits,MAX(created_at) AS last_seen FROM page_views WHERE ip_address IS NOT NULL GROUP BY ip_address ORDER BY hits DESC LIMIT 20`);
    res.json({ blocked_ips: cfg.blocked_ips||[], suspicious });
  } catch { res.json({ blocked_ips:[],suspicious:[] }); }
});

app.post('/api/admin/security/block-ip', adminGuard, async (req, res) => {
  const { ip } = req.body;
  if (!ip) return res.status(400).json({ error: 'IP required' });
  try {
    if (!cfg.blocked_ips) cfg.blocked_ips = [];
    if (!cfg.blocked_ips.includes(ip)) cfg.blocked_ips.push(ip);
    saveCfg(); await log('warn','admin',`Blocked IP: ${ip}`);
    res.json({ success:true });
  } catch { res.status(500).json({ error: 'Failed' }); }
});

app.delete('/api/admin/security/block-ip/:ip', adminGuard, async (req, res) => {
  try {
    cfg.blocked_ips = (cfg.blocked_ips||[]).filter(i=>i!==req.params.ip);
    saveCfg(); res.json({ success:true });
  } catch { res.status(500).json({ error: 'Failed' }); }
});

/* ── ADMINS LIST ────────────────────────────────────────────── */
app.get('/api/admin/admins', adminGuard, async (req, res) => {
  try { res.json(await qAll('SELECT id,username,email,role,created_at,last_login FROM admins ORDER BY created_at ASC')); }
  catch { res.json([]); }
});

app.delete('/api/admin/admins/:id', adminGuard, async (req, res) => {
  if (req.admin.id == req.params.id) return res.status(400).json({ error: 'Cannot delete yourself' });
  try { await qRun('DELETE FROM admins WHERE id=?', [req.params.id]); res.json({ success:true }); }
  catch { res.status(500).json({ error: 'Failed' }); }
});

/* ── EXPORT & BACKUP ────────────────────────────────────────── */
app.get('/api/admin/export/users', adminGuard, async (req, res) => {
  try {
    const users = await qAll('SELECT id,username,email,profession,referral_source,onboarded,is_banned,created_at,last_login FROM users ORDER BY created_at DESC');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename=users.csv');
    const header = 'id,username,email,profession,referral,onboarded,banned,created_at,last_login\n';
    const rows = users.map(u => `${u.id},"${u.username}","${u.email}","${u.profession||''}","${u.referral_source||''}",${u.onboarded},${u.is_banned},"${u.created_at}","${u.last_login||''}"`).join('\n');
    res.send(header + rows);
  } catch { res.status(500).json({ error: 'Export failed' }); }
});

app.get('/api/admin/export/chats', adminGuard, async (req, res) => {
  try {
    const chats = await qAll(`SELECT c.id,c.title,u.username,u.email,c.created_at,c.updated_at,(SELECT COUNT(*) FROM messages m WHERE m.chat_id=c.id) AS msg_count FROM chats c JOIN users u ON c.user_id=u.id ORDER BY c.created_at DESC`);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename=chats.csv');
    const header = 'id,title,username,email,messages,created_at,updated_at\n';
    const rows = chats.map(c=>`${c.id},"${c.title}","${c.username}","${c.email}",${c.msg_count},"${c.created_at}","${c.updated_at}"`).join('\n');
    res.send(header + rows);
  } catch { res.status(500).json({ error: 'Export failed' }); }
});

/* ── AI TEST PANEL ──────────────────────────────────────────── */
app.post('/api/admin/ai/test', adminGuard, async (req, res) => {
  const { prompt, model_url } = req.body;
  if (!prompt) return res.status(400).json({ error: 'Prompt required' });
  const start = Date.now();
  try {
    const apiUrl = model_url || cfg.llm_api_url;
    if (!apiUrl) return res.status(400).json({ error: 'No API URL configured' });
    const r = await fetch(apiUrl, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ prompt }) });
    const data = await r.json();
    res.json({ response: data.text || data, response_ms: Date.now() - start, status: data.status });
  } catch (err) { res.status(503).json({ error: friendlyError(err), response_ms: Date.now() - start }); }
});

/* ── PERFORMANCE ────────────────────────────────────────────── */
app.get('/api/admin/performance', adminGuard, async (req, res) => {
  try {
    const avg_response  = await q1('SELECT AVG(response_ms) AS avg FROM usage_tracking WHERE success=1');
    const error_rate    = await q1('SELECT COUNT(*) AS total, SUM(CASE WHEN success=0 THEN 1 ELSE 0 END) AS errors FROM usage_tracking WHERE created_at>=DATE_SUB(NOW(),INTERVAL 24 HOUR)');
    const by_hour       = await qAll('SELECT HOUR(created_at) AS hour,AVG(response_ms) AS avg_ms,COUNT(*) AS requests FROM usage_tracking WHERE created_at>=DATE_SUB(NOW(),INTERVAL 24 HOUR) GROUP BY HOUR(created_at) ORDER BY hour ASC');
    res.json({ avg_response_ms: Math.round(avg_response?.avg||0), error_rate, by_hour, uptime_ms: process.uptime()*1000, memory: process.memoryUsage() });
  } catch { res.json({ avg_response_ms:0,error_rate:{total:0,errors:0},by_hour:[] }); }
});

/* ── HEALTH ─────────────────────────────────────────────────── */
app.get('/api/health', (_, res) => res.json({ status:'ok', version:'6.0.0', uptime:process.uptime(), memory:process.memoryUsage().rss, timestamp:new Date().toISOString() }));

/* ══════════════════════════════════════════════════════════════
   SOCKET.IO
══════════════════════════════════════════════════════════════ */
const http = require('http');
const { Server } = require('socket.io');
const server = http.createServer(app);
const io = new Server(server, { cors:{ origin:true, credentials:true } });
app.set('io', io);

io.use((socket, next) => {
  const t = socket.handshake.auth?.token;
  const a = socket.handshake.auth?.adminToken;
  if (t) { try { socket.user = jwt.verify(t, JWT_SECRET); return next(); } catch {} }
  if (a) { try { const d = jwt.verify(a, ADMIN_SECRET); if (d.isAdmin) { socket.admin = d; return next(); } } catch {} }
  return next(new Error('Auth required'));
});

io.on('connection', socket => {
  if (socket.user) {
    socket.join(`user_${socket.user.id}`);
    socket.on('join_chat',  id => socket.join(`chat_${id}`));
    socket.on('leave_chat', id => socket.leave(`chat_${id}`));
    socket.on('typing', ({ chatId, isTyping }) => {
      socket.to(`chat_${chatId}`).emit('user_typing', { userId:socket.user.id, username:socket.user.username, isTyping });
    });
  }
  if (socket.admin) { socket.join('admin_room'); }
});

server.listen(PORT, () => {
  console.log(`\n✅ KinyaBot v6.0 → http://localhost:${PORT}`);
  console.log(`   Admin  → http://localhost:5173/admin\n`);
});
