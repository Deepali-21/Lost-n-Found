
const express = require('express');
const pool = require('./db');
const { requireAuth, requireAdmin, audit } = require('./auth');

const flagsRouter = express.Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const cleanText = (value, min, max) => {
  const text = String(value == null ? '' : value).trim();
  return text.length >= min && text.length <= max ? text : null;
};

// All flag routes require login
flagsRouter.use(requireAuth);

// POST /api/flags - Submit a report
flagsRouter.post('/', async (req, res) => {
  const itemId = req.body.itemId || null;
  const reportedUserId = req.body.reportedUserId || null;
  const reason = cleanText(req.body.reason, 3, 80);
  const details = req.body.details == null
    ? null
    : cleanText(req.body.details, 1, 1000);

  if (!itemId && !reportedUserId) {
    return res.status(400).json({
      error: 'You must report an item or a user.',
    });
  }

  if (itemId && !UUID_RE.test(itemId)) {
    return res.status(400).json({ error: 'Invalid item ID.' });
  }

  if (reportedUserId && !UUID_RE.test(reportedUserId)) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }

  if (!reason) {
    return res.status(400).json({
      error: 'Reason must be between 3 and 80 characters.',
    });
  }

  if (req.body.details != null && !details) {
    return res.status(400).json({
      error: 'Details must not exceed 1000 characters.',
    });
  }

  if (reportedUserId === req.user.id) {
    return res.status(400).json({
      error: 'You cannot report yourself.',
    });
  }

  try {
    if (itemId) {
      const item = await pool.query(
        'SELECT reporter_id FROM items WHERE id = $1',
        [itemId]
      );

      if (!item.rows.length) {
        return res.status(404).json({ error: 'Item not found.' });
      }

      if (item.rows[0].reporter_id === req.user.id) {
        return res.status(403).json({
          error: 'You cannot report your own item.',
        });
      }
    }

    if (reportedUserId) {
      const user = await pool.query(
        'SELECT id FROM users WHERE id = $1',
        [reportedUserId]
      );

      if (!user.rows.length) {
        return res.status(404).json({ error: 'User not found.' });
      }
    }

    const { rows } = await pool.query(
      `INSERT INTO flags
       (reporter_id, item_id, reported_user_id, reason, details)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, status, created_at`,
      [req.user.id, itemId, reportedUserId, reason, details]
    );

    await audit(
      req.user.id,
      'flag_created',
      'flag',
      rows[0].id,
      { reason },
      req.ip
    );

    return res.status(201).json({
      message: 'Report submitted successfully.',
      flag: rows[0],
    });
  } catch (err) {
    console.error('Flag creation error:', err);
    return res.status(500).json({
      error: 'Something went wrong.',
    });
  }
});

// GET /api/flags - Admin views reports
flagsRouter.get('/', requireAdmin, async (req, res) => {
  const status = req.query.status || 'open';
  const allowedStatuses = [
    'open',
    'under_review',
    'actioned',
    'dismissed',
  ];

  if (!allowedStatuses.includes(status)) {
    return res.status(400).json({
      error: 'Invalid flag status.',
    });
  }

  try {
    const { rows } = await pool.query(
      `SELECT
         f.id,
         f.reason,
         f.details,
         f.status,
         f.resolution_note,
         f.created_at,
         f.reviewed_at,
         reporter.name AS reporter_name,
         reported.name AS reported_user_name,
         i.id AS item_id,
         i.category AS item_category,
         i.public_description AS item_description
       FROM flags f
       JOIN users reporter ON reporter.id = f.reporter_id
       LEFT JOIN users reported ON reported.id = f.reported_user_id
       LEFT JOIN items i ON i.id = f.item_id
       WHERE f.status = $1
       ORDER BY f.created_at DESC`,
      [status]
    );

    return res.json({
      status,
      flags: rows,
    });
  } catch (err) {
    console.error('Admin flags error:', err);
    return res.status(500).json({
      error: 'Something went wrong.',
    });
  }
});

// PATCH /api/flags/:id - Admin reviews a report
flagsRouter.patch('/:id', requireAdmin, async (req, res) => {
  const flagId = req.params.id;
  const status = req.body.status;
  const resolutionNote = req.body.resolutionNote == null
    ? null
    : cleanText(req.body.resolutionNote, 1, 1000);

  if (!UUID_RE.test(flagId)) {
    return res.status(400).json({ error: 'Invalid flag ID.' });
  }

  if (!['under_review', 'actioned', 'dismissed'].includes(status)) {
    return res.status(400).json({
      error: 'Status must be under_review, actioned, or dismissed.',
    });
  }

  if (req.body.resolutionNote != null && !resolutionNote) {
    return res.status(400).json({
      error: 'Resolution note must not exceed 1000 characters.',
    });
  }

  try {
    const { rows } = await pool.query(
      `UPDATE flags
       SET status = $1,
           reviewed_by = $2,
           reviewed_at = now(),
           resolution_note = $3
       WHERE id = $4
       RETURNING id, status, reviewed_by, reviewed_at, resolution_note`,
      [status, req.user.id, resolutionNote, flagId]
    );

    if (!rows.length) {
      return res.status(404).json({ error: 'Flag not found.' });
    }

    await audit(
      req.user.id,
      'flag_reviewed',
      'flag',
      flagId,
      { status, resolutionNote },
      req.ip
    );

    return res.json({
      message: 'Report reviewed successfully.',
      flag: rows[0],
    });
  } catch (err) {
    console.error('Flag review error:', err);
    return res.status(500).json({
      error: 'Something went wrong.',
    });
  }
});

module.exports = { flagsRouter };
