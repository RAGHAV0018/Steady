const express = require('express');
const { query, getClient, connectMongo, getMongo } = require('../db');
const { hashPassword, verifyPassword, generateToken, hashToken, generateRequestToken } = require('../security');
const { registerSchema, loginSchema, preferencesSchema } = require('../validation');

const router = express.Router();

// Helper: Get user from session cookie
async function getUserFromSession(req) {
  const token = req.cookies?.session_token;
  if (!token) return null;

  const tokenHash = hashToken(token);
  const res = await query(
    `SELECT u.*, s.request_token, up.quiet_overview, up.reduced_motion
     FROM users u
     JOIN auth_sessions s ON s.user_id = u.id
     LEFT JOIN user_preferences up ON up.user_id = u.id
     WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
    [tokenHash]
  );
  return res.rows[0] || null;
}

// Helper: Create session
async function insertSession(client, userId) {
  const token = generateToken(32);
  const requestToken = generateRequestToken();
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  await client.query(
    `INSERT INTO auth_sessions (user_id, token_hash, request_token, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [userId, tokenHash, requestToken, expiresAt]
  );
  return { token, requestToken };
}

async function createSession(userId) {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const session = await insertSession(client, userId);
    await client.query('COMMIT');
    return session;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

router.post('/register', async (req, res, next) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { email, password, name, time_zone } = parsed.data;
  let client;
  let transactionStarted = false;

  try {
    const passwordHash = await hashPassword(password);
    client = await getClient();
    await client.query('BEGIN');
    transactionStarted = true;
    const result = await client.query(
      `INSERT INTO users (email, password_hash, name, time_zone)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO NOTHING
       RETURNING id, email, name, time_zone, created_at`,
      [email, passwordHash, name, time_zone]
    );
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(409).json({ error: 'Email already registered' });
    }

    const user = result.rows[0];
    await client.query(
      `INSERT INTO user_preferences (user_id) VALUES ($1) ON CONFLICT DO NOTHING`,
      [user.id]
    );
    const { token, requestToken } = await insertSession(client, user.id);
    await client.query('COMMIT');
    transactionStarted = false;

    res.cookie('session_token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
    return res.status(201).json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        time_zone: user.time_zone,
        quiet_overview: false,
        reduced_motion: false,
      },
      request_token: requestToken,
    });
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('Registration rollback failed:', rollbackError);
        client.release(rollbackError);
        client = null;
        return next(error);
      }
    }
    return next(error);
  } finally {
    if (client) client.release();
  }
});

router.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { email, password } = parsed.data;

  const resUser = await query(
    `SELECT u.*, up.quiet_overview, up.reduced_motion
     FROM users u
     LEFT JOIN user_preferences up ON up.user_id = u.id
     WHERE u.email = $1`,
    [email]
  );
  if (resUser.rows.length === 0) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  const user = resUser.rows[0];

  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const { token, requestToken } = await createSession(user.id);

  res.cookie('session_token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });

  res.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      time_zone: user.time_zone,
      quiet_overview: user.quiet_overview,
      reduced_motion: user.reduced_motion,
    },
    request_token: requestToken,
  });
});

router.post('/logout', async (req, res) => {
  const token = req.cookies?.session_token;
  if (token) {
    const tokenHash = hashToken(token);
    await query('DELETE FROM auth_sessions WHERE token_hash = $1', [tokenHash]);
  }
  res.clearCookie('session_token');
  res.json({ success: true });
});

router.get('/me', async (req, res) => {
  const user = await getUserFromSession(req);
  if (!user) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  const { password_hash, request_token, ...safeUser } = user;
  res.json({ user: safeUser });
});

router.patch('/preferences', async (req, res) => {
  const user = await getUserFromSession(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });

  const parsed = preferencesSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }

  await query(
    `INSERT INTO user_preferences (user_id, quiet_overview, reduced_motion, updated_at)
     VALUES ($3, COALESCE($1, FALSE), COALESCE($2, FALSE), NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       quiet_overview = COALESCE($1, user_preferences.quiet_overview),
       reduced_motion = COALESCE($2, user_preferences.reduced_motion),
       updated_at = NOW()`,
    [parsed.data.quiet_overview, parsed.data.reduced_motion, user.id]
  );

  res.json({ success: true });
});

router.delete('/account', async (req, res, next) => {
  const user = await getUserFromSession(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });

  const mongoDb = await connectMongo();
  if (!mongoDb) {
    return res.status(503).json({ error: 'Account data cannot be deleted while MongoDB is unavailable' });
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');
    const result = await client.query('DELETE FROM users WHERE id = $1 RETURNING id', [user.id]);
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Account not found' });
    }
    await client.query('COMMIT');
    await getMongo().collection('activity_events').deleteMany({ user_id: user.id });
    await getMongo().collection('task_events').deleteMany({ user_id: user.id });
    res.clearCookie('session_token');
    res.json({ success: true });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

module.exports = router;
