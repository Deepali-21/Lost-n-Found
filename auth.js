const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const pool = require('./db');

const router = express.Router();

// ---- Settings -------------------------------------------------------
const OTP_TTL_MINUTES = 10;
const MAX_OTP_ATTEMPTS = 5;          // wrong guesses allowed per code
const RESEND_COOLDOWN_SECONDS = 60;  // minimum gap between code requests
const MAX_CODES_PER_10_MIN = 5;      // per email
const SESSION_DAYS = 7;
const COOKIE_NAME = 'session';

const allowedDomains = (process.env.ALLOWED_EMAIL_DOMAINS || '')
  .split(',')
  .map((d) => d.trim().toLowerCase())
  .filter(Boolean);

// ---- Helpers --------------------------------------------------------
function normalizeEmail(raw) {
  return String(raw || '').trim().toLowerCase();
}

function isCampusEmail(email) {
  const m = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/.exec(email);
  if (!m) return false;
  const domain = m[1];
  return allowedDomains.some((d) => domain === d || domain.endsWith('.' + d));
}

// Keyed hash so a leaked database alone can't be used to recover codes
function hashCode(email, code) {
  return crypto
    .createHmac('sha256', process.env.JWT_SECRET)
    .update(`${email}:${code}`)
    .digest('hex');
}

function safeEqualHex(a, b) {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

const transporter = process.env.SMTP_HOST
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_PORT === '465',
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    })
  : null;

async function sendOtpEmail(email, code) {
  if (!transporter) {
    // Dev mode: no email server configured, so print the code in the server terminal
    console.log(`\n[DEV] Login code for ${email}: ${code}\n`);
    return;
  }
  await transporter.sendMail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to: email,
    subject: "Your Where'd It Go? login code",
    text:
      `Your login code is ${code}. It expires in ${OTP_TTL_MINUTES} minutes.\n` +
      `If you did not request this, you can ignore this email.`,
  });
}
// Send email notifications to users
async function sendNotificationEmail(email, subject, message) {
  if (!email) return;

  if (!transporter) {
    console.log(`[DEV] Notification email for ${email}: ${message}`);
    return;
  }

  await transporter.sendMail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to: email,
    subject,
    text: message,
  });
}

async function audit(actorId, action, entityType, entityId, metadata, ip) {
  try {
    await pool.query(
      `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, metadata, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [actorId, action, entityType, entityId ? String(entityId) : null, metadata || {}, ip || null]
    );
  } catch (err) {
    console.error('Audit log write failed:', err.message);
  }
}

function issueSession(res, user) {
  const token = jwt.sign({ sub: user.id }, process.env.JWT_SECRET, {
    expiresIn: `${SESSION_DAYS}d`,
  });
  // Set CROSS_SITE_COOKIES=true in .env only if the frontend runs on a different
  // site than this server (the cookie then requires HTTPS).
  const crossSite = process.env.CROSS_SITE_COOKIES === 'true';
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: crossSite ? 'none' : 'lax',
    secure: crossSite || process.env.NODE_ENV === 'production',
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
  });
}

function toClient(user) {
  return {
    id: user.id,
    name: user.name,
    campus_email: user.campus_email,
    role: user.role,
    is_admin: user.is_admin,
    contact_info: user.contact_info,
    points: user.points,
  };
}

// ---- POST /api/auth/request-otp  { email } ---------------------------
router.post('/request-otp', async (req, res) => {
  const email = normalizeEmail(req.body.email);
  if (!isCampusEmail(email)) {
    return res.status(400).json({ error: 'Please use your college email address.' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT count(*) FILTER (WHERE created_at > now() - interval '10 minutes') AS recent,
              extract(epoch FROM (now() - max(created_at))) AS secs_since_last
       FROM otp_codes WHERE email = $1`,
      [email]
    );
    const recent = Number(rows[0].recent);
    const secsSinceLast = rows[0].secs_since_last === null ? null : Number(rows[0].secs_since_last);

    if (recent >= MAX_CODES_PER_10_MIN) {
      return res.status(429).json({ error: 'Too many requests. Please try again in a few minutes.' });
    }
    if (secsSinceLast !== null && secsSinceLast < RESEND_COOLDOWN_SECONDS) {
      return res.status(429).json({ error: 'Please wait a minute before requesting another code.' });
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');

    // Only the newest code is valid
    await pool.query(
      `UPDATE otp_codes SET consumed_at = now() WHERE email = $1 AND consumed_at IS NULL`,
      [email]
    );
    await pool.query(
      `INSERT INTO otp_codes (email, code_hash, expires_at)
       VALUES ($1, $2, now() + ($3 || ' minutes')::interval)`,
      [email, hashCode(email, code), String(OTP_TTL_MINUTES)]
    );

    await sendOtpEmail(email, code);
    await audit(null, 'otp_requested', 'user', email, {}, req.ip);

    res.json({ message: 'Login code sent. Check your college email.' });
  } catch (err) {
    console.error('request-otp error:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ---- POST /api/auth/verify-otp  { email, code, name?, role? } --------
// name and role are only needed the first time a person signs in.
router.post('/verify-otp', async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const code = String(req.body.code || '').trim();

  if (!isCampusEmail(email) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Enter your college email and the 6-digit code.' });
  }

  try {
    const { rows: otpRows } = await pool.query(
      `SELECT id, code_hash FROM otp_codes
       WHERE email = $1 AND consumed_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC LIMIT 1`,
      [email]
    );
    const otp = otpRows[0];
    if (!otp) {
      return res.status(400).json({ error: 'Code is invalid or expired. Request a new one.' });
    }

    // Count this attempt atomically; refuse once the limit is reached
    const counted = await pool.query(
      `UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1 AND attempts < $2`,
      [otp.id, MAX_OTP_ATTEMPTS]
    );
    if (counted.rowCount === 0) {
      return res.status(429).json({ error: 'Too many wrong attempts. Request a new code.' });
    }

    if (!safeEqualHex(otp.code_hash, hashCode(email, code))) {
      await audit(null, 'otp_failed', 'user', email, {}, req.ip);
      return res.status(400).json({ error: 'Incorrect code.' });
    }

    // Code is correct. Is this a new or returning user?
    const { rows: userRows } = await pool.query(
      `SELECT * FROM users WHERE campus_email = $1`,
      [email]
    );
    let user = userRows[0];

    if (!user) {
      const name = String(req.body.name || '').trim().slice(0, 100);
      const role = req.body.role;
      if (!name || !['student', 'faculty'].includes(role)) {
        // Code stays valid; the client should ask for name and role, then resubmit
        return res.json({ needsProfile: true });
      }
      // Consume the code, then create the account
      const consumed = await pool.query(
        `UPDATE otp_codes SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL`,
        [otp.id]
      );
      if (consumed.rowCount === 0) {
        return res.status(400).json({ error: 'Code is invalid or expired. Request a new one.' });
      }
      const inserted = await pool.query(
        `INSERT INTO users (name, campus_email, role) VALUES ($1, $2, $3) RETURNING *`,
        [name, email, role]
      );
      user = inserted.rows[0];
      await audit(user.id, 'user_created', 'user', user.id, { role }, req.ip);
    } else {
      const consumed = await pool.query(
        `UPDATE otp_codes SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL`,
        [otp.id]
      );
      if (consumed.rowCount === 0) {
        return res.status(400).json({ error: 'Code is invalid or expired. Request a new one.' });
      }
    }

    if (user.is_suspended) {
      await audit(user.id, 'login_blocked_suspended', 'user', user.id, {}, req.ip);
      return res.status(403).json({ error: 'This account has been suspended.' });
    }

    issueSession(res, user);
    await audit(user.id, 'login', 'user', user.id, {}, req.ip);
    res.json({ user: toClient(user) });
  } catch (err) {
    console.error('verify-otp error:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ---- POST /api/auth/logout -------------------------------------------
router.post('/logout', (req, res) => {
  const crossSite = process.env.CROSS_SITE_COOKIES === 'true';
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    sameSite: crossSite ? 'none' : 'lax',
    secure: crossSite || process.env.NODE_ENV === 'production',
  });
  res.json({ message: 'Signed out.' });
});

// ---- Middleware used by every protected route ------------------------
async function requireAuth(req, res, next) {
  try {
    const token = req.cookies[COOKIE_NAME];
    if (!token) return res.status(401).json({ error: 'Not signed in.' });

    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const { rows } = await pool.query(`SELECT * FROM users WHERE id = $1`, [payload.sub]);
    const user = rows[0];

    if (!user) return res.status(401).json({ error: 'Not signed in.' });
    if (user.is_suspended) return res.status(403).json({ error: 'This account has been suspended.' });

    req.user = user;
    next();
  } catch (err) {
    res.status(401).json({ error: 'Session expired. Please sign in again.' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || !req.user.is_admin) {
    return res.status(403).json({ error: 'Admins only.' });
  }
  next();
}

module.exports = {
  router,
  requireAuth,
  requireAdmin,
  toClient,
  audit,
  sendNotificationEmail,
};
