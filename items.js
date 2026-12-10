const express = require('express');
const pool = require('./db');
const { requireAuth, audit, sendNotificationEmail } = require('./auth');
const { notify } = require('./notifications');
const { normalizeAnswer, hashAnswer, findOverlaps } = require('./answers');

const itemsRouter = express.Router();
const locationsRouter = express.Router();

// ---- Settings (edit freely) -------------------------------------------
const CATEGORIES = [
  'bottle', 'id_card', 'electronics', 'bag', 'keys',
  'wallet', 'clothing', 'books', 'stationery', 'other',
];
const ITEM_TYPES = ['lost', 'found'];
const ITEM_STATUSES = ['open', 'claim_pending', 'verified', 'returned', 'archived'];
const MAX_REPORTS_PER_DAY = 10;   // per user, to deter spam
const MAX_EVENT_AGE_DAYS = 90;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// ---- Helpers ------------------------------------------------------------
function cleanText(value, min, max) {
  const s = String(value == null ? '' : value).trim();
  return s.length >= min && s.length <= max ? s : null;
}

function parseDate(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseOptionalInt(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : NaN;
}

// Only public fields. Reporter identity and private details are never included.
function publicItem(row, userId) {
  return {
    id: row.id,
    type: row.type,
    category: row.category,
    description: row.public_description,
    locationId: row.public_location_id,
    locationName: row.location_name || null,
    placeText: row.public_place_text,
    eventTime: row.event_time,
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    isMine: row.reporter_id === userId,
  };
}

const ITEM_SELECT = `
  SELECT i.id, i.type, i.category, i.public_description, i.public_location_id,
         l.name AS location_name, i.public_place_text, i.event_time, i.status,
         i.created_at, i.expires_at, i.reporter_id
  FROM items i
  LEFT JOIN locations l ON l.id = i.public_location_id`;

// ---- GET /api/locations : named campus spots ----------------------------
locationsRouter.get('/', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, latitude, longitude, is_safe_default
       FROM locations ORDER BY name`
    );
    res.json({
      locations: rows.map((r) => ({
        id: r.id,
        name: r.name,
        latitude: r.latitude,
        longitude: r.longitude,
        isSafeDefault: r.is_safe_default,
      })),
    });
  } catch (err) {
    console.error('locations error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

itemsRouter.use(requireAuth);

// ---- POST /api/items/:id/found-response -------------------------------
itemsRouter.post('/:id/found-response', async (req, res) => {
  const itemId = req.params.id;
  const finderId = req.user.id;
  const message = cleanText(req.body?.message, 1, 500);

  if (!UUID_RE.test(itemId)) {
    return res.status(400).json({ error: 'Invalid item ID.' });
  }

  if (!message) {
    return res.status(400).json({
      error: 'Message must be between 1 and 500 characters.',
    });
  }

  let client;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const { rows } = await client.query(
      `SELECT reporter_id, type, status
       FROM items
       WHERE id = $1`,
      [itemId]
    );

    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found.' });
    }

    const item = rows[0];

    if (item.type !== 'lost') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: 'You can only respond to lost-item reports.',
      });
    }

    if (item.status !== 'open') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'This report is no longer accepting responses.',
      });
    }

    if (item.reporter_id === finderId) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        error: 'You cannot respond to your own report.',
      });
    }

    const { rows: responseRows } = await client.query(
      `INSERT INTO finder_responses (item_id, finder_id, message)
       VALUES ($1, $2, $3)
       RETURNING id, item_id, finder_id, message, status, created_at`,
      [itemId, finderId, message]
    );

      await notify(
      item.reporter_id,
      itemId,
      'finder_response',
      'Someone may have found your lost item. Check your notifications.',
      client
    );

    await client.query('COMMIT');
    // Send email notification to the item reporter
try {
  const recipient = await pool.query(
    `SELECT campus_email FROM users WHERE id = $1`,
    [item.reporter_id]
  );

  if (recipient.rows.length) {
    await sendNotificationEmail(
      recipient.rows[0].campus_email,
      'Someone may have found your lost item!',
      'Someone has responded to your lost-item report. Please log in and check your notifications.'
    );
  }
} catch (emailErr) {
  console.error('Notification email failed:', emailErr.message);
}

    await audit(
      req.user.id,
      'finder_response_created',
      'item',
      itemId,
      {},
      req.ip
    );

    return res.status(201).json({
      message: 'Your response has been sent to the item reporter.',
      response: responseRows[0],
    });

  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }

    if (err.code === '23505') {
      return res.status(409).json({
        error: 'You have already responded to this report.',
      });
    }

    console.error('finder response error:', err);

    return res.status(500).json({
      error: 'Something went wrong. Please try again.',
    });

  } finally {
    if (client) client.release();
  }
});

// ---- GET /api/items/categories ------------------------------------------
itemsRouter.get('/categories', (req, res) => res.json({ categories: CATEGORIES }));

// ---- POST /api/items : report a lost or found item ----------------------
itemsRouter.post('/', async (req, res) => {
  const b = req.body || {};
  const errors = [];

  const type = b.type;
  if (!ITEM_TYPES.includes(type)) errors.push('type must be "lost" or "found".');

  const category = String(b.category || '').toLowerCase();
  if (!CATEGORIES.includes(category)) {
    errors.push(`category must be one of: ${CATEGORIES.join(', ')}.`);
  }

  const description = cleanText(b.publicDescription, 10, 500);
  if (!description) errors.push('publicDescription must be 10 to 500 characters.');

  const placeText = cleanText(b.publicPlaceText, 2, 200);
  const publicLocationId = parseOptionalInt(b.publicLocationId);
  if (Number.isNaN(publicLocationId)) errors.push('publicLocationId must be a number.');
  if (!publicLocationId && !placeText) {
    errors.push('Say where it was lost or found: pick a campus spot or describe the place.');
  }

  const eventTime = parseDate(b.eventTime);
  if (!eventTime) {
    errors.push('eventTime must be a valid date and time.');
  } else if (eventTime.getTime() > Date.now() + 5 * 60 * 1000) {
    errors.push('eventTime cannot be in the future.');
  } else if (eventTime.getTime() < Date.now() - MAX_EVENT_AGE_DAYS * 86400000) {
    errors.push(`eventTime cannot be more than ${MAX_EVENT_AGE_DAYS} days ago.`);
  }

  // Found-item extras: verification questions and where the item is held now
  let questions = [];
  let threshold = null;
  let heldLocationId = null;
  let heldLat = null;
  let heldLng = null;
  let heldNote = null;

  if (type === 'found') {
    const rawQuestions = Array.isArray(b.questions) ? b.questions : [];
    if (rawQuestions.length < 2 || rawQuestions.length > 5) {
      errors.push('Add 2 to 5 verification questions.');
    }
    questions = rawQuestions.map((q) => ({
      question: cleanText(q && q.question, 5, 200),
      answer: String((q && q.answer) || '').trim(),
    }));
    questions.forEach((q, i) => {
      if (!q.question) errors.push(`Question ${i + 1} must be 5 to 200 characters.`);
      if (!normalizeAnswer(q.answer) || q.answer.length > 100) {
        errors.push(`Answer ${i + 1} must be 1 to 100 characters.`);
      }
    });

    threshold =
      b.passThreshold === undefined || b.passThreshold === null
        ? Math.ceil((rawQuestions.length * 2) / 3)   // 2 of 3, 2 of 2, 3 of 4 ...
        : Number(b.passThreshold);
    if (!Number.isInteger(threshold) || threshold < 1 || threshold > rawQuestions.length) {
      errors.push('passThreshold must be between 1 and the number of questions.');
    }

    heldLocationId = parseOptionalInt(b.heldLocationId);
    if (Number.isNaN(heldLocationId)) errors.push('heldLocationId must be a number.');
    if (b.heldLatitude !== undefined && b.heldLatitude !== null) heldLat = Number(b.heldLatitude);
    if (b.heldLongitude !== undefined && b.heldLongitude !== null) heldLng = Number(b.heldLongitude);
    const pinOk =
      Number.isFinite(heldLat) && Number.isFinite(heldLng) &&
      Math.abs(heldLat) <= 90 && Math.abs(heldLng) <= 180;
    if (!heldLocationId && !pinOk) {
      errors.push('Say where the item is held now: pick a campus spot or drop a pin.');
    }
    heldNote = cleanText(b.heldNote, 1, 300);
  }

  if (errors.length) {
    return res.status(400).json({ error: 'Please fix the following.', details: errors });
  }

  // Warn when a question can be answered from the public text
  if (type === 'found' && b.ignoreWarnings !== true) {
    const overlaps = findOverlaps(`${description} ${placeText || ''}`, category, questions);
    if (overlaps.length) {
      return res.status(422).json({
        error: 'Some questions could be answered from the public description.',
        overlapWarnings: overlaps,
        hint: 'Rewrite them, or resend with "ignoreWarnings": true to keep them.',
      });
    }
  }

  try {
    const { rows: countRows } = await pool.query(
      `SELECT count(*) AS n FROM items
       WHERE reporter_id = $1 AND created_at > now() - interval '24 hours'`,
      [req.user.id]
    );
    if (Number(countRows[0].n) >= MAX_REPORTS_PER_DAY) {
      return res.status(429).json({ error: 'Daily report limit reached. Please try again tomorrow.' });
    }

    // Hash answers before opening the transaction (hashing is slow on purpose)
    const hashed = await Promise.all(questions.map((q) => hashAnswer(q.answer)));

    const client = await pool.connect();
    let itemId;
    try {
      await client.query('BEGIN');

      const inserted = await client.query(
        `INSERT INTO items
           (type, category, public_description, public_location_id, public_place_text,
            event_time, reporter_id, pass_threshold)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id`,
        [type, category, description, publicLocationId, placeText, eventTime, req.user.id, threshold]
      );
      itemId = inserted.rows[0].id;

      if (type === 'found') {
        await client.query(
          `INSERT INTO item_private_details
             (item_id, held_location_id, held_latitude, held_longitude, held_note)
           VALUES ($1, $2, $3, $4, $5)`,
          [itemId, heldLocationId, heldLat, heldLng, heldNote]
        );
        await client.query(
          `INSERT INTO item_location_updates
             (item_id, updated_by, held_location_id, held_latitude, held_longitude, held_note)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [itemId, req.user.id, heldLocationId, heldLat, heldLng, heldNote]
        );
        for (let i = 0; i < questions.length; i++) {
          await client.query(
            `INSERT INTO verification_questions (item_id, position, question, answer_hash, answer_salt)
             VALUES ($1, $2, $3, $4, $5)`,
            [itemId, i + 1, questions[i].question, hashed[i].hash, hashed[i].salt]
          );
        }
      }

      await client.query('COMMIT');
       
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    await audit(req.user.id, 'report_created', 'item', itemId, { type, category }, req.ip);

    const { rows } = await pool.query(`${ITEM_SELECT} WHERE i.id = $1`, [itemId]);
    res.status(201).json({ item: publicItem(rows[0], req.user.id) });
  } catch (err) {
    if (err.code === '23503') {
      return res.status(400).json({ error: 'That campus location does not exist.' });
    }
    if (err.code === '23514') {
      return res.status(400).json({ error: 'Some of the details are not valid.' });
    }
    console.error('create item error:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// ---- GET /api/items : browse with filters and keyword search -----------
// ?type=&category=&status=&locationId=&from=&to=&q=&page=&pageSize=
itemsRouter.get('/', async (req, res) => {
  const { type, category, status, locationId, from, to, q } = req.query;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(50, Math.max(1, parseInt(req.query.pageSize, 10) || 20));

  const where = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };

  if (type) {
    if (!ITEM_TYPES.includes(type)) return res.status(400).json({ error: 'Invalid type.' });
    add('i.type = ?', type);
  }
  if (status) {
    if (!ITEM_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status.' });
    add('i.status = ?', status);
  }
  if (category) {
    add('i.category = ?', String(category).toLowerCase());
  }
  if (locationId) {
    const id = Number(locationId);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid locationId.' });
    add('i.public_location_id = ?', id);
  }
  if (from) {
    const d = parseDate(from);
    if (!d) return res.status(400).json({ error: 'Invalid from date.' });
    add('i.event_time >= ?', d);
  }
  if (to) {
    const d = parseDate(to);
    if (!d) return res.status(400).json({ error: 'Invalid to date.' });
    add('i.event_time <= ?', d);
  }

  let orderBy = 'i.created_at DESC';
  if (q && String(q).trim()) {
    params.push(String(q).trim());
    const n = params.length;
    where.push(`i.search_vector @@ websearch_to_tsquery('english', $${n})`);
    orderBy = `ts_rank(i.search_vector, websearch_to_tsquery('english', $${n})) DESC, i.created_at DESC`;
  }

  params.push(pageSize, (page - 1) * pageSize);
  const limitIdx = params.length - 1;
  const offsetIdx = params.length;

  try {
    const { rows } = await pool.query(
      `${ITEM_SELECT.replace('i.reporter_id', 'i.reporter_id, count(*) OVER() AS total')}
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY ${orderBy}
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params
    );
    res.json({
      items: rows.map((r) => publicItem(r, req.user.id)),
      page,
      pageSize,
      total: rows.length ? Number(rows[0].total) : 0,
    });
  } catch (err) {
    console.error('browse error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

// ---- GET /api/items/mine : the signed-in user's own reports -------------
itemsRouter.get('/mine', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `${ITEM_SELECT} WHERE i.reporter_id = $1 ORDER BY i.created_at DESC`,
      [req.user.id]
    );
    res.json({ items: rows.map((r) => publicItem(r, req.user.id)) });
  } catch (err) {
    console.error('mine error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

// ---- GET /api/items/:id : one report ------------------------------------
// Everyone sees public fields. Only the reporter also sees their own
// private details and question text. Answers are never returned.
itemsRouter.get('/:id', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Item not found.' });

  try {
    const { rows } = await pool.query(`${ITEM_SELECT} WHERE i.id = $1`, [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Item not found.' });

    const row = rows[0];
    const item = publicItem(row, req.user.id);

    if (row.type === 'found') {
      const { rows: qRows } = await pool.query(
        `SELECT position, question FROM verification_questions
         WHERE item_id = $1 ORDER BY position`,
        [row.id]
      );
      item.questionCount = qRows.length;

      if (row.reporter_id === req.user.id) {
        const { rows: pRows } = await pool.query(
          `SELECT p.held_location_id, l.name AS held_location_name,
                  p.held_latitude, p.held_longitude, p.held_note
           FROM item_private_details p
           LEFT JOIN locations l ON l.id = p.held_location_id
           WHERE p.item_id = $1`,
          [row.id]
        );
        const p = pRows[0] || {};
        item.private = {
          heldLocationId: p.held_location_id || null,
          heldLocationName: p.held_location_name || null,
          heldLatitude: p.held_latitude ?? null,
          heldLongitude: p.held_longitude ?? null,
          heldNote: p.held_note || null,
          questions: qRows,
        };
      }
    }

    res.json({ item });
  } catch (err) {
    console.error('item detail error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

// ---- POST /api/items/:id/archive : reporter (or admin) closes a report --
itemsRouter.post('/:id/archive', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Item not found.' });

  try {
    const { rows } = await pool.query(`SELECT reporter_id, status FROM items WHERE id = $1`, [
      req.params.id,
    ]);
    if (!rows.length) return res.status(404).json({ error: 'Item not found.' });

    if (rows[0].reporter_id !== req.user.id && !req.user.is_admin) {
      return res.status(403).json({ error: 'Only the person who posted this can close it.' });
    }

    await pool.query(`UPDATE items SET status = 'archived' WHERE id = $1`, [req.params.id]);
    await audit(req.user.id, 'report_archived', 'item', req.params.id, { from: rows[0].status }, req.ip);
    res.json({ status: 'archived' });
  } catch (err) {
    // The status-flow trigger raises this when the change isn't allowed (e.g. already returned)
    if (err.code === 'P0001') {
      return res.status(409).json({ error: 'This report cannot be archived in its current state.' });
    }
    console.error('archive error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

// ---- PATCH /api/items/:id/location : finder updates held location ------
itemsRouter.patch('/:id/location', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Item not found.' });

  const b = req.body || {};
  const heldLocationId = parseOptionalInt(b.heldLocationId);
  if (Number.isNaN(heldLocationId)) {
    return res.status(400).json({ error: 'heldLocationId must be a number.' });
  }

  let heldLat = null;
  let heldLng = null;
  if (b.heldLatitude !== undefined && b.heldLatitude !== null) heldLat = Number(b.heldLatitude);
  if (b.heldLongitude !== undefined && b.heldLongitude !== null) heldLng = Number(b.heldLongitude);

  const pinOk =
    Number.isFinite(heldLat) && Number.isFinite(heldLng) &&
    Math.abs(heldLat) <= 90 && Math.abs(heldLng) <= 180;

  if (!heldLocationId && !pinOk) {
    return res.status(400).json({ error: 'Pick a named campus spot or provide valid coordinates.' });
  }
  const heldNote = cleanText(b.heldNote, 1, 300);

  try {
    const { rows } = await pool.query(
      `SELECT type, status, reporter_id FROM items WHERE id = $1`,
      [req.params.id]
    );
    const item = rows[0];
    if (!item) return res.status(404).json({ error: 'Item not found.' });
    if (item.type !== 'found') {
      return res.status(400).json({ error: 'Only found items have a held location.' });
    }
    if (item.reporter_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the finder can update the held location.' });
    }
    if (['returned', 'archived'].includes(item.status)) {
      return res.status(409).json({ error: 'Cannot update location on a closed or returned item.' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE item_private_details
         SET held_location_id = $1, held_latitude = $2, held_longitude = $3, held_note = $4
         WHERE item_id = $5`,
        [heldLocationId, heldLat, heldLng, heldNote, req.params.id]
      );
      await client.query(
        `INSERT INTO item_location_updates
           (item_id, updated_by, held_location_id, held_latitude, held_longitude, held_note)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [req.params.id, req.user.id, heldLocationId, heldLat, heldLng, heldNote]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    await audit(req.user.id, 'location_updated', 'item', req.params.id, { heldLocationId }, req.ip);
    res.json({ ok: true });
  } catch (err) {
    if (err.code === '23503') {
      return res.status(400).json({ error: 'That campus location does not exist.' });
    }
    console.error('update location error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

module.exports = { itemsRouter, locationsRouter };