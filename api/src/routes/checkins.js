const express = require('express');
const { query } = require('../db');
const { checkinSchema } = require('../validation');
const { hashToken } = require('../security');

const router = express.Router();

async function requireAuth(req, res, next) {
  const token = req.cookies?.session_token;
  if (!token) return res.status(401).json({ error: 'Not authenticated' });

  const tokenHash = hashToken(token);
  const resUser = await query(
    `SELECT u.id FROM users u
     JOIN auth_sessions s ON s.user_id = u.id
     WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
    [tokenHash]
  );
  if (resUser.rows.length === 0) {
    return res.status(401).json({ error: 'Session expired' });
  }
  req.user = resUser.rows[0];
  next();
}

router.get('/', requireAuth, async (req, res) => {
  const { start, end } = req.query;
  let whereClause = 'WHERE user_id = $1';
  const params = [req.user.id];
  let paramIdx = 2;

  if (start) {
    whereClause += ` AND created_at >= $${paramIdx++}`;
    params.push(start);
  }
  if (end) {
    whereClause += ` AND created_at <= $${paramIdx++}`;
    params.push(end);
  }

  const result = await query(
    `SELECT * FROM checkins ${whereClause} ORDER BY created_at DESC`,
    params
  );
  res.json({ checkins: result.rows });
});

router.post('/', requireAuth, async (req, res) => {
  const parsed = checkinSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { focus_rating, stress_rating, energy_rating } = parsed.data;

  const result = await query(
    `INSERT INTO checkins (user_id, focus_rating, stress_rating, energy_rating)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [req.user.id, focus_rating, stress_rating, energy_rating]
  );
  res.status(201).json({ checkin: result.rows[0] });
});

module.exports = router;
