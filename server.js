require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const { router: authRouter, requireAuth, toClient } = require('./auth');
const { itemsRouter, locationsRouter } = require('./items');
const { claimsRouter, meRouter } = require('./claims');
const { notificationsRouter } = require('./notifications');
const { leaderboardRouter } = require('./leaderboard');
const { flagsRouter } = require('./flags');
require('./expiryJobs');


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

// Trust first proxy when hosted (Render/Railway/Nginx) so rate-limit & secure cookies work
app.set('trust proxy', 1);

// Security headers
app.use(helmet());

if (process.env.FRONTEND_ORIGIN) {
  const cors = require('cors');
  app.use(cors({ origin: process.env.FRONTEND_ORIGIN, credentials: true }));
}

app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

app.use((req, res, next) => {
  res.on('finish', () => console.log(req.method, req.originalUrl, res.statusCode));
  next();
});

// Rate limiters
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please wait 15 minutes and try again.' },
});

app.use('/api', generalLimiter);
app.use('/api/auth/request-otp', authLimiter);
app.use('/api/auth/verify-otp', authLimiter);

app.get('/api/health', (req, res) => res.json({ ok: true }));

app.use('/api/auth', authRouter);
app.use('/api/locations', locationsRouter);
app.use('/api/items', itemsRouter);
app.use('/api/items', claimsRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/leaderboard', leaderboardRouter);
app.use('/api/flags', flagsRouter);

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: toClient(req.user) });
});
app.use('/api/me', meRouter);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
