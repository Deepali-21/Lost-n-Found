require('dotenv').config();
const express = require('express');
const cookieParser = require('cookie-parser');
const { router: authRouter, requireAuth, toClient } = require('./auth');
const { itemsRouter, locationsRouter } = require('./items');

// Fail early with a clear message if the setup is incomplete
const missing = ['DATABASE_URL', 'JWT_SECRET', 'ANSWER_PEPPER', 'ALLOWED_EMAIL_DOMAINS'].filter(
  (key) => !process.env[key]
);
if (missing.length) {
  console.error(`Missing in .env: ${missing.join(', ')}`);
  process.exit(1);
}
if (process.env.JWT_SECRET.length < 32 || process.env.ANSWER_PEPPER.length < 32) {
  console.error('JWT_SECRET and ANSWER_PEPPER must each be at least 32 characters long.');
  process.exit(1);
}

const app = express();

// Only needed when the frontend runs on a different address than this server.
// Set FRONTEND_ORIGIN in .env (e.g. https://your-app.replit.app) and run: npm install cors
if (process.env.FRONTEND_ORIGIN) {
  const cors = require('cors');
  app.use(cors({ origin: process.env.FRONTEND_ORIGIN, credentials: true }));
}

app.use(express.json());
app.use(cookieParser());

// Simple request log: shows e.g. "GET /api/locations 200" in this terminal
app.use((req, res, next) => {
  res.on('finish', () => console.log(req.method, req.originalUrl, res.statusCode));
  next();
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

app.use('/api/auth', authRouter);
app.use('/api/locations', locationsRouter);
app.use('/api/items', itemsRouter);

// Returns the signed-in user (a quick way to test that login worked)
app.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: toClient(req.user) });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));