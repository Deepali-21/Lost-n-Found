
const express = require('express');
const pool = require('./db');
const { requireAuth } = require('./auth');

const leaderboardRouter = express.Router();

// GET /api/leaderboard?period=week
leaderboardRouter.get('/', requireAuth, async (req, res) => {
  const period = req.query.period || 'all-time';

  if (!['week', 'month', 'all-time'].includes(period)) {
    return res.status(400).json({
      error: 'Period must be week, month, or all-time.',
    });
  }

  const limit = Number(req.query.limit || 50);

  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    return res.status(400).json({
      error: 'Limit must be between 1 and 50.',
    });
  }

  try {
    const { rows } = await pool.query(
      `SELECT *
       FROM leaderboard(
         CASE
           WHEN $1 = 'week' THEN date_trunc('week', now())
           WHEN $1 = 'month' THEN date_trunc('month', now())
           ELSE NULL::timestamptz
         END,
         $2
       )`,
      [period, limit]
    );

    res.json({
      period,
      leaderboard: rows,
    });

  } catch (err) {
    console.error('Leaderboard error:', err);
    res.status(500).json({
      error: 'Something went wrong.',
    });
  }
});

module.exports = { leaderboardRouter };
