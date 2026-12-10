
const express = require('express');
const pool = require('./db');
const { requireAuth } = require('./auth');

const notificationsRouter = express.Router();

// Helper function to create a notification
async function notify(userId, itemId, type, message, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO notifications (user_id, item_id, type, message)
     VALUES ($1, $2, $3, $4)
     RETURNING id, user_id, item_id, type, message, created_at`,
    [userId, itemId, type, message]
  );

  return rows[0];
}

// Every notification route requires login
notificationsRouter.use(requireAuth);

// GET /api/notifications
// Fetch notifications belonging to the logged-in user
notificationsRouter.get('/', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, item_id, type, message, read, created_at
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.user.id]
    );

    const unread = await pool.query(
      `SELECT COUNT(*) 
       FROM notifications
       WHERE user_id = $1 AND read = false`,
      [req.user.id]
    );

    res.json({
      notifications: rows,
      unreadCount: Number(unread.rows[0].count),
    });

  } catch (err) {
    console.error('Notifications error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});


// PATCH /api/notifications/:id/read
// Mark one notification as read
notificationsRouter.patch('/:id/read', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE notifications
       SET read = true
       WHERE id = $1 AND user_id = $2
       RETURNING id, read`,
      [req.params.id, req.user.id]
    );

    if (!rows.length) {
      return res.status(404).json({
        error: 'Notification not found.'
      });
    }

    res.json({
      message: 'Notification marked as read.',
      notification: rows[0],
    });

  } catch (err) {
    console.error('Mark read error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});


// PATCH /api/notifications/read-all
// Mark all notifications as read
notificationsRouter.patch('/read-all', async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE notifications
       SET read = true
       WHERE user_id = $1 AND read = false`,
      [req.user.id]
    );

    res.json({
      message: 'All notifications marked as read.',
      updatedCount: result.rowCount,
    });
 
  } catch (err) {
    console.error('Mark all read error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

module.exports = { notificationsRouter, notify };
