const express = require('express');
const pool = require('./db');
const { requireAuth, audit, toClient } = require('./auth');
const { verifyAnswer } = require('./answers');

// Mounted at /api/items (claim, reveal and handover routes for one item)
const claimsRouter = express.Router();
// Mounted at /api/me (contact details and "my claims")
const meRouter = express.Router();

claimsRouter.use(requireAuth);
meRouter.use(requireAuth);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLAIMABLE = ['open', 'claim_pending'];   // statuses that still accept claims
const MAX_ANSWER_LENGTH = 200;

// ---- Helpers ------------------------------------------------------------
async function loadItem(id) {
  const { rows } = await pool.query(
    `SELECT id, type, status, reporter_id, verified_claimer_id,
            verification_mode, pass_threshold, max_attempts
     FROM items WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

// Writes straight to the notifications table (types come from the schema enum).
// If you later add a shared notify() helper, swap this one-liner for it.
function notify(client, userId, itemId, type, message) {
  return client.query(
    `INSERT INTO notifications (user_id, item_id, type, message) VALUES ($1, $2, $3, $4)`,
    [userId, itemId, type, message]
  );
}

function lockedResponse(res) {
  return res.status(403).json({
    result: 'locked',
    error: 'You have used all your attempts for this item.',
  });
}

// =========================================================================
// GET /api/items/:id/claim
// The claimer's own status on this item, plus the question text if they
// are still allowed to attempt. Answers are never exposed.
// =========================================================================
claimsRouter.get('/:id/claim', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Item not found.' });

  try {
    const item = await loadItem(req.params.id);
    if (!item) return res.status(404).json({ error: 'Item not found.' });
    if (item.type !== 'found') {
      return res.status(400).json({ error: 'Only found items can be claimed.' });
    }
    if (item.reporter_id === req.user.id) {
      return res.status(403).json({ error: 'You cannot claim your own report.' });
    }

    const { rows } = await pool.query(
      `SELECT result, attempts FROM claims WHERE item_id = $1 AND claimer_id = $2`,
      [item.id, req.user.id]
    );
    const claim = rows[0];
    const attemptsUsed = claim ? claim.attempts : 0;
    const result = claim ? claim.result : 'none';

    const canAttempt =
      CLAIMABLE.includes(item.status) &&
      item.verification_mode === 'auto' &&
      (result === 'none' || result === 'pending' || result === 'failed') &&
      attemptsUsed < item.max_attempts;

    let questions = [];
    if (canAttempt) {
      const { rows: qRows } = await pool.query(
        `SELECT position, question FROM verification_questions
         WHERE item_id = $1 ORDER BY position`,
        [item.id]
      );
      questions = qRows;
    }

    res.json({
      claim: {
        result,
        attemptsUsed,
        attemptsLeft: Math.max(0, item.max_attempts - attemptsUsed),
        maxAttempts: item.max_attempts,
      },
      itemStatus: item.status,
      canAttempt,
      questions,
    });
  } catch (err) {
    console.error('claim status error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

// =========================================================================
// POST /api/items/:id/claim   { answers: [{ position: 1, answer: "..." }, ...] }
// The verification engine.
// =========================================================================
claimsRouter.post('/:id/claim', async (req, res) => {
  const itemId = req.params.id;
  if (!UUID_RE.test(itemId)) return res.status(404).json({ error: 'Item not found.' });

  try {
    const item = await loadItem(itemId);
    if (!item) return res.status(404).json({ error: 'Item not found.' });
    if (item.type !== 'found') {
      return res.status(400).json({
        error: 'Only found items can be claimed. For a lost report, use "I found your item".',
      });
    }
    if (item.reporter_id === req.user.id) {
      return res.status(403).json({ error: 'You cannot claim your own report.' });
    }

    // Already passed or locked? Answer without spending anything.
    const { rows: existingRows } = await pool.query(
      `SELECT result FROM claims WHERE item_id = $1 AND claimer_id = $2`,
      [itemId, req.user.id]
    );
    const existing = existingRows[0];
    if (existing && existing.result === 'passed') {
      return res.json({ result: 'passed', message: 'You are already verified for this item.' });
    }
    if (existing && existing.result === 'locked') return lockedResponse(res);

    if (!CLAIMABLE.includes(item.status)) {
      return res.status(409).json({ error: 'This item is no longer open for claims.' });
    }
    if (item.verification_mode !== 'auto') {
      return res.status(501).json({ error: 'Manual-review claims are not supported yet.' });
    }

    // Load the questions with their salted hashes
    const { rows: questions } = await pool.query(
      `SELECT position, answer_hash, answer_salt FROM verification_questions
       WHERE item_id = $1 ORDER BY position`,
      [itemId]
    );
    if (!questions.length) {
      return res.status(409).json({ error: 'This item has no verification questions.' });
    }

    // Validate the submitted answers BEFORE spending an attempt
    const submitted = new Map();
    for (const a of Array.isArray(req.body && req.body.answers) ? req.body.answers : []) {
      const pos = Number(a && a.position);
      const text = String((a && a.answer) == null ? '' : a.answer).trim();
      if (Number.isInteger(pos) && text.length > 0 && text.length <= MAX_ANSWER_LENGTH) {
        submitted.set(pos, text);
      }
    }
    const missing = questions.filter((q) => !submitted.has(q.position)).map((q) => q.position);
    if (missing.length) {
      return res.status(400).json({
        error: `Answer every question (1 to ${MAX_ANSWER_LENGTH} characters each).`,
        missingPositions: missing,
      });
    }

    // ---- Spend an attempt atomically -----------------------------------
    // The UPDATE only succeeds while attempts < max_attempts, so two
    // simultaneous guesses can never slip past the limit.
    const created = await pool.query(
      `INSERT INTO claims (item_id, claimer_id) VALUES ($1, $2)
       ON CONFLICT (item_id, claimer_id) DO NOTHING RETURNING id`,
      [itemId, req.user.id]
    );
    const isNewClaim = created.rowCount === 1;

    const reserved = await pool.query(
      `UPDATE claims SET attempts = attempts + 1
       WHERE item_id = $1 AND claimer_id = $2
         AND result IN ('pending', 'failed') AND attempts < $3
       RETURNING id, attempts`,
      [itemId, req.user.id, item.max_attempts]
    );
    if (reserved.rowCount === 0) {
      const { rows } = await pool.query(
        `SELECT result FROM claims WHERE item_id = $1 AND claimer_id = $2`,
        [itemId, req.user.id]
      );
      if (rows[0] && rows[0].result === 'passed') {
        return res.json({ result: 'passed', message: 'You are already verified for this item.' });
      }
      return lockedResponse(res);
    }
    const claimId = reserved.rows[0].id;
    const attemptNo = reserved.rows[0].attempts;

    // ---- Check every answer (no early exit, so timing reveals nothing) ---
    const checks = await Promise.all(
      questions.map((q) =>
        q.answer_hash && q.answer_salt
          ? verifyAnswer(submitted.get(q.position), q.answer_salt, q.answer_hash)
          : false
      )
    );
    const correct = checks.filter(Boolean).length;
    const threshold = item.pass_threshold || Math.ceil((questions.length * 2) / 3);
    const passed = correct >= threshold;
    const locked = !passed && attemptNo >= item.max_attempts;

    // ---- Record the outcome in one transaction ---------------------------
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Lock the item row so two claimers can't both pass at once
      const { rows: cur } = await client.query(
        `SELECT status FROM items WHERE id = $1 FOR UPDATE`,
        [itemId]
      );
      let status = cur[0].status;
      const stillClaimable = CLAIMABLE.includes(status);

      if (passed && !stillClaimable) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Someone else was verified for this item first.' });
      }

      await client.query(
        `INSERT INTO claim_attempts (claim_id, attempt_no, correct_count, total_questions, passed)
         VALUES ($1, $2, $3, $4, $5)`,
        [claimId, attemptNo, correct, questions.length, passed]
      );

      if (stillClaimable && status === 'open') {
        await client.query(`UPDATE items SET status = 'claim_pending' WHERE id = $1`, [itemId]);
        status = 'claim_pending';
      }
      if (isNewClaim && stillClaimable) {
        await notify(client, item.reporter_id, itemId, 'claim_started',
          'Someone has started a claim on the item you found.');
      }

      if (passed) {
        await client.query(
          `UPDATE items SET status = 'verified', verified_claimer_id = $2 WHERE id = $1`,
          [itemId, req.user.id]
        );
        await client.query(`UPDATE claims SET result = 'passed' WHERE id = $1`, [claimId]);

        const { rows: f } = await client.query(
          `SELECT contact_info FROM users WHERE id = $1`, [item.reporter_id]);
        const hint = f[0] && f[0].contact_info
          ? ''
          : ' Add your contact details in your profile so they can reach you.';
        await notify(client, item.reporter_id, itemId, 'claim_passed',
          'A claimer passed verification. Your contact details and the item\'s location are now visible to them.' + hint);
      } else if (locked) {
        await client.query(
          `UPDATE claims SET result = 'locked', locked_at = now() WHERE id = $1`, [claimId]);
        await notify(client, item.reporter_id, itemId, 'claim_locked',
          'A claimer used all their attempts and is locked out of this item.');

        // No one else mid-claim? Put the item back to "open".
        if (status === 'claim_pending') {
          const { rows: others } = await client.query(
            `SELECT 1 FROM claims
             WHERE item_id = $1 AND id <> $2 AND result IN ('pending', 'failed') LIMIT 1`,
            [itemId, claimId]
          );
          if (!others.length) {
            await client.query(`UPDATE items SET status = 'open' WHERE id = $1`, [itemId]);
          }
        }
      } else {
        await client.query(`UPDATE claims SET result = 'failed' WHERE id = $1`, [claimId]);
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    // Never log answers; only the outcome
    await audit(req.user.id, 'claim_attempt', 'claim', claimId,
      { itemId, attempt: attemptNo, passed, locked }, req.ip);

    // Deliberately NO correct-count in the response: "2 of 3 right" would let
    // someone work out each answer one question at a time.
    if (passed) {
      return res.json({
        result: 'passed',
        message: 'Verified! You can now see the finder\'s contact details and the item\'s location.',
      });
    }
    if (locked) {
      return res.json({
        result: 'locked',
        attemptsLeft: 0,
        message: 'Those answers did not match, and you have no attempts left for this item.',
      });
    }
    return res.json({
      result: 'failed',
      attemptsLeft: item.max_attempts - attemptNo,
      message: 'Those answers did not match.',
    });
  } catch (err) {
    if (err.code === 'P0001') {
      // A database rule (self-claim, status flow) refused the change
      return res.status(409).json({ error: 'This claim is not allowed right now.' });
    }
    console.error('claim error:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// =========================================================================
// GET /api/items/:id/reveal
// Only a claimer who PASSED (and is the item's verified claimer) sees the
// finder's contact and the held location. The finder sees who was verified.
// =========================================================================
claimsRouter.get('/:id/reveal', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Item not found.' });

  try {
    const { rows } = await pool.query(
      `SELECT i.id, i.type, i.status, i.reporter_id, i.verified_claimer_id,
              f.name AS finder_name, f.contact_info AS finder_contact,
              c.name AS claimer_name
       FROM items i
       JOIN users f ON f.id = i.reporter_id
       LEFT JOIN users c ON c.id = i.verified_claimer_id
       WHERE i.id = $1`,
      [req.params.id]
    );
    const item = rows[0];
    if (!item || item.type !== 'found') return res.status(404).json({ error: 'Item not found.' });

    // The finder: show who was verified (name only)
    if (item.reporter_id === req.user.id) {
      return res.json({
        role: 'finder',
        status: item.status,
        verifiedClaimer: item.verified_claimer_id ? { name: item.claimer_name } : null,
      });
    }

    // Everyone else: must hold a passed claim AND be the verified claimer
    const { rows: claimRows } = await pool.query(
      `SELECT 1 FROM claims WHERE item_id = $1 AND claimer_id = $2 AND result = 'passed'`,
      [item.id, req.user.id]
    );
    if (!claimRows.length || item.verified_claimer_id !== req.user.id) {
      return res.status(403).json({ error: 'Answer the verification questions first.' });
    }
    if (item.status !== 'verified') {
      return res.status(409).json({ error: 'This item has already been returned.' });
    }

    const { rows: pRows } = await pool.query(
      `SELECT p.held_location_id, l.name AS location_name,
              COALESCE(p.held_latitude, l.latitude)   AS latitude,
              COALESCE(p.held_longitude, l.longitude) AS longitude,
              p.held_note
       FROM item_private_details p
       LEFT JOIN locations l ON l.id = p.held_location_id
       WHERE p.item_id = $1`,
      [item.id]
    );
    const p = pRows[0] || {};

    await audit(req.user.id, 'contact_released', 'item', item.id, {}, req.ip);

    res.json({
      role: 'claimer',
      finder: {
        name: item.finder_name,
        contactInfo: item.finder_contact || null,
        contactMissing: !item.finder_contact,
      },
      heldLocation: {
        locationId: p.held_location_id || null,
        name: p.location_name || null,
        latitude: p.latitude ?? null,
        longitude: p.longitude ?? null,
        note: p.held_note || null,
      },
    });
  } catch (err) {
    console.error('reveal error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

// =========================================================================
// HANDOVER
// finder requests -> owner (the verified claimer) confirms -> Returned + 1 point
// =========================================================================
claimsRouter.get('/:id/return', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Item not found.' });
  try {
    const { rows } = await pool.query(
      `SELECT status, requested_at, confirmed_at, finder_id, owner_id
       FROM returns WHERE item_id = $1`,
      [req.params.id]
    );
    const r = rows[0];
    if (!r) return res.json({ return: null });
    if (r.finder_id !== req.user.id && r.owner_id !== req.user.id) {
      return res.status(403).json({ error: 'Not allowed.' });
    }
    res.json({
      return: {
        status: r.status,
        requestedAt: r.requested_at,
        confirmedAt: r.confirmed_at,
        yourRole: r.finder_id === req.user.id ? 'finder' : 'owner',
      },
    });
  } catch (err) {
    console.error('return status error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

claimsRouter.post('/:id/return/request', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Item not found.' });

  try {
    const item = await loadItem(req.params.id);
    if (!item || item.type !== 'found') return res.status(404).json({ error: 'Item not found.' });
    if (item.reporter_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the finder can request a handover confirmation.' });
    }
    if (item.status !== 'verified' || !item.verified_claimer_id) {
      return res.status(409).json({ error: 'A claimer must pass verification first.' });
    }

    const client = await pool.connect();
    let created;
    try {
      await client.query('BEGIN');
      // A cancelled request can be re-sent; anything else already exists
      const { rows } = await client.query(
        `INSERT INTO returns (item_id, finder_id, owner_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (item_id) DO UPDATE
           SET status = 'requested', requested_at = now(),
               finder_id = EXCLUDED.finder_id, owner_id = EXCLUDED.owner_id
           WHERE returns.status = 'cancelled'
         RETURNING id, status, requested_at`,
        [item.id, req.user.id, item.verified_claimer_id]
      );
      created = rows[0];
      if (!created) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'A handover request already exists for this item.' });
      }
      await notify(client, item.verified_claimer_id, item.id, 'handover_requested',
        'The finder says the item has been handed over. Please confirm once you have it.');
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    await audit(req.user.id, 'handover_requested', 'return', created.id, { itemId: item.id }, req.ip);
    res.status(201).json({ return: { status: created.status, requestedAt: created.requested_at } });
  } catch (err) {
    console.error('return request error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

claimsRouter.post('/:id/return/confirm', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Item not found.' });

  try {
    const client = await pool.connect();
    let row;
    try {
      await client.query('BEGIN');
      // The database trigger marks the item Returned and awards the finder
      // exactly one point, inside this same transaction.
      const { rows } = await client.query(
        `UPDATE returns SET status = 'confirmed', confirmed_at = now()
         WHERE item_id = $1 AND owner_id = $2 AND status = 'requested'
         RETURNING id, finder_id`,
        [req.params.id, req.user.id]
      );
      row = rows[0];
      if (row) {
        await notify(client, row.finder_id, req.params.id, 'handover_confirmed',
          'The owner confirmed the return. You earned 1 point. Thank you!');
      }
      await client.query(row ? 'COMMIT' : 'ROLLBACK');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    if (!row) {
      // Work out why, so the message is useful
      const { rows } = await pool.query(
        `SELECT owner_id, status FROM returns WHERE item_id = $1`, [req.params.id]);
      if (!rows.length) return res.status(404).json({ error: 'No handover has been requested for this item.' });
      if (rows[0].owner_id !== req.user.id) {
        return res.status(403).json({ error: 'Only the verified owner can confirm the return.' });
      }
      return res.status(409).json({ error: `This handover is already ${rows[0].status}.` });
    }

    await audit(req.user.id, 'handover_confirmed', 'return', row.id, { itemId: req.params.id }, req.ip);
    res.json({ status: 'returned', message: 'Return confirmed. The finder earned a point.' });
  } catch (err) {
    console.error('return confirm error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

claimsRouter.post('/:id/return/cancel', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Item not found.' });
  try {
    const { rows } = await pool.query(
      `UPDATE returns SET status = 'cancelled'
       WHERE item_id = $1 AND status = 'requested' AND (finder_id = $2 OR owner_id = $2)
       RETURNING id`,
      [req.params.id, req.user.id]
    );
    if (!rows.length) {
      return res.status(404).json({ error: 'No open handover request found for you on this item.' });
    }
    await audit(req.user.id, 'handover_cancelled', 'return', rows[0].id, { itemId: req.params.id }, req.ip);
    res.json({ status: 'cancelled' });
  } catch (err) {
    console.error('return cancel error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

// =========================================================================
// /api/me routes
// =========================================================================

// PATCH /api/me/contact  { contactInfo: "WhatsApp +91 ..." }  (empty clears it)
meRouter.patch('/contact', async (req, res) => {
  const raw = String(((req.body || {}).contactInfo) ?? '').trim();
  if (raw && (raw.length < 5 || raw.length > 200)) {
    return res.status(400).json({ error: 'Contact details must be 5 to 200 characters.' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE users SET contact_info = $1 WHERE id = $2 RETURNING *`,
      [raw || null, req.user.id]
    );
    // The value itself is private, so the audit entry doesn't include it
    await audit(req.user.id, 'contact_updated', 'user', req.user.id, { cleared: !raw }, req.ip);
    res.json({ user: toClient(rows[0]) });
  } catch (err) {
    console.error('contact update error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

// GET /api/me/claims : items the signed-in user has tried to claim
meRouter.get('/claims', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT c.item_id, c.result, c.attempts, c.updated_at,
              i.category, i.public_description, i.status, i.max_attempts
       FROM claims c JOIN items i ON i.id = c.item_id
       WHERE c.claimer_id = $1
       ORDER BY c.updated_at DESC`,
      [req.user.id]
    );
    res.json({
      claims: rows.map((r) => ({
        itemId: r.item_id,
        result: r.result,
        attemptsLeft: Math.max(0, r.max_attempts - r.attempts),
        itemStatus: r.status,
        category: r.category,
        description: r.public_description,
        updatedAt: r.updated_at,
      })),
    });
  } catch (err) {
    console.error('my claims error:', err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

module.exports = { claimsRouter, meRouter };