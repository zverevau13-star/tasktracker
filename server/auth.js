import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import db from './db.js';

// In a real deployment set JWT_SECRET via an env var. The fallback keeps dev simple.
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const router = express.Router();

function sign(user) {
  return jwt.sign({ id: user.id, email: user.email, name: user.name }, JWT_SECRET, {
    expiresIn: '7d',
  });
}

// POST /api/auth/register  { email, name, password }
router.post('/register', (req, res) => {
  const { email, name, password } = req.body || {};
  if (!email || !name || !password)
    return res.status(400).json({ error: 'email, name and password are required' });
  if (password.length < 6)
    return res.status(400).json({ error: 'password must be at least 6 characters' });

  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (exists) return res.status(409).json({ error: 'email already registered' });

  const hash = bcrypt.hashSync(password, 10);
  const info = db
    .prepare('INSERT INTO users (email, name, password) VALUES (?, ?, ?)')
    .run(email.toLowerCase(), name, hash);
  const user = { id: Number(info.lastInsertRowid), email, name };
  res.json({ token: sign(user), user });
});

// POST /api/auth/login  { email, password }
router.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get((email || '').toLowerCase());
  if (!user || !bcrypt.compareSync(password || '', user.password))
    return res.status(401).json({ error: 'invalid email or password' });

  res.json({ token: sign(user), user: { id: user.id, email: user.email, name: user.name } });
});

// Express middleware: verifies the Bearer token and attaches req.user.
export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  // Normal requests send a Bearer header; EventSource (SSE) can't set headers,
  // so it falls back to a ?token= query param.
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token || null;
  if (!token) return res.status(401).json({ error: 'missing token' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'invalid or expired token' });
  }
}

export default router;
