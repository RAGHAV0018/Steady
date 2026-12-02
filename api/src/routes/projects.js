const express = require('express');
const { query, getClient } = require('../db');
const { createProjectSchema } = require('../validation');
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
  const result = await query(
    `SELECT * FROM projects WHERE user_id = $1 ORDER BY created_at DESC`,
    [req.user.id]
  );
  res.json({ projects: result.rows });
});

router.post('/', requireAuth, async (req, res) => {
  const parsed = createProjectSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { name } = parsed.data;

  const client = await getClient();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `INSERT INTO projects (user_id, name) VALUES ($1, $2) RETURNING *`,
      [req.user.id, name]
    );
    await client.query('COMMIT');
    res.status(201).json({ project: result.rows[0] });
  } catch (e) {
    await client.query('ROLLBACK');
    if (e.code === '23505') { // unique violation
      return res.status(409).json({ error: 'Project name already exists' });
    }
    throw e;
  } finally {
    client.release();
  }
});

router.patch('/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  const { name } = req.body;
  if (!name || name.trim().length === 0) {
    return res.status(400).json({ error: 'Name is required' });
  }
  if (name.length > 150) {
    return res.status(400).json({ error: 'Name too long' });
  }

  const result = await query(
    `UPDATE projects SET name = $1 WHERE user_id = $2 AND id = $3 RETURNING *`,
    [name.trim(), req.user.id, id]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: 'Project not found' });
  }
  res.json({ project: result.rows[0] });
});

router.delete('/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  await query('DELETE FROM projects WHERE user_id = $1 AND id = $2', [req.user.id, id]);
  res.json({ success: true });
});

module.exports = router;
