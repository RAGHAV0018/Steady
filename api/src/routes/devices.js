const express = require('express');
const { query, getClient, connectMongo, getMongo } = require('../db');
const { devicePairSchema, consentSchema, activityEventSchema } = require('../validation');
const { hashToken, generateToken } = require('../security');

const router = express.Router();

// Middleware: Authenticate via session cookie (web dashboard)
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

// Middleware: Authenticate via bearer token (extension)
async function requireDeviceAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid authorization header' });
  }
  const token = authHeader.slice(7);
  const tokenHash = hashToken(token);

  const resDevice = await query(
    `SELECT d.*, u.id as user_id, u.time_zone
     FROM devices d
     JOIN users u ON u.id = d.user_id
     WHERE d.token_hash = $1 AND d.expires_at > NOW() AND d.revoked = FALSE`,
    [tokenHash]
  );
  if (resDevice.rows.length === 0) {
    return res.status(401).json({ error: 'Device not found, expired, or revoked' });
  }
  req.device = resDevice.rows[0];
  next();
}

// Dashboard: Get paired devices
router.get('/', requireAuth, async (req, res) => {
  const result = await query(
    `SELECT id, consent_state, expires_at, revoked, created_at
     FROM devices WHERE user_id = $1 ORDER BY created_at DESC`,
    [req.user.id]
  );
  res.json({ devices: result.rows });
});

// Dashboard: Generate pairing token
router.post('/pair/token', requireAuth, async (req, res) => {
  const token = generateToken(32);
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // 30 days

  const result = await query(
    `INSERT INTO devices (user_id, token_hash, consent_state, expires_at)
     VALUES ($1, $2, FALSE, $3)
     RETURNING id`,
    [req.user.id, tokenHash, expiresAt]
  );

  res.json({ token, device_id: result.rows[0].id, expires_at: expiresAt.toISOString() });
});

// Dashboard: Revoke device
router.delete('/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  const client = await getClient();
  try {
    await client.query('BEGIN');

    const devRes = await client.query(
      `UPDATE devices SET consent_state = FALSE, revoked = TRUE
       WHERE user_id = $1 AND id = $2
       RETURNING id`,
      [req.user.id, id]
    );
    if (devRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Device not found' });
    }

    const epochRes = await client.query(
      `SELECT COALESCE(MAX(epoch), 0) + 1 as next_epoch
       FROM consent_events WHERE user_id = $1 AND device_id = $2`,
      [req.user.id, id]
    );
    await client.query(
      `INSERT INTO consent_events (user_id, device_id, granted, epoch)
       VALUES ($1, $2, FALSE, $3)`,
      [req.user.id, id, epochRes.rows[0].next_epoch]
    );

    await client.query('COMMIT');
    res.json({ success: true });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

// Extension: Pair with token (creates device record if valid)
router.post('/pair', async (req, res) => {
  const parsed = devicePairSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { token } = parsed.data;
  const tokenHash = hashToken(token);

  const result = await query(
    `SELECT d.*, u.time_zone
     FROM devices d
     JOIN users u ON u.id = d.user_id
     WHERE d.token_hash = $1 AND d.expires_at > NOW() AND d.revoked = FALSE`,
    [tokenHash]
  );
  if (result.rows.length === 0) {
    return res.status(401).json({ error: 'Invalid or expired pairing token' });
  }

  const device = result.rows[0];
  res.json({
    device_id: device.id,
    user_id: device.user_id,
    time_zone: device.time_zone,
    consent_state: device.consent_state,
  });
});

// Dashboard: Update consent
router.patch('/:id/consent', requireAuth, async (req, res) => {
  const { id } = req.params;
  const parsed = consentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { granted } = parsed.data;

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // Get current epoch
    const epochRes = await client.query(
      `SELECT COALESCE(MAX(epoch), 0) + 1 as next_epoch
       FROM consent_events WHERE user_id = $1 AND device_id = $2`,
      [req.user.id, id]
    );
    const epoch = epochRes.rows[0].next_epoch;

    await client.query(
      `UPDATE devices SET consent_state = $1 WHERE user_id = $2 AND id = $3`,
      [granted, req.user.id, id]
    );

    await client.query(
      `INSERT INTO consent_events (user_id, device_id, granted, epoch)
       VALUES ($1, $2, $3, $4)`,
      [req.user.id, id, granted, epoch]
    );

    await client.query('COMMIT');
    res.json({ success: true, epoch });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

// Extension: Get consent status and epoch
router.get('/consent/status', requireDeviceAuth, async (req, res) => {
  const epochRes = await query(
    `SELECT epoch FROM consent_events
     WHERE user_id = $1 AND device_id = $2
     ORDER BY epoch DESC LIMIT 1`,
    [req.device.user_id, req.device.id]
  );
  const epoch = epochRes.rows[0]?.epoch || 0;

  res.json({
    consent_state: req.device.consent_state,
    epoch,
    revoked: req.device.revoked,
  });
});

// Extension: Upload activity events (batch)
router.post('/events', requireDeviceAuth, async (req, res) => {
  // Check consent
  if (!req.device.consent_state) {
    return res.status(403).json({ error: 'Tracking not enabled' });
  }

  const { events } = req.body;
  if (!Array.isArray(events) || events.length === 0) {
    return res.status(400).json({ error: 'No events provided' });
  }

  // Fetch current consent epoch once for this device
  const epochRes = await query(
    `SELECT epoch FROM consent_events
     WHERE user_id = $1 AND device_id = $2
     ORDER BY epoch DESC LIMIT 1`,
    [req.device.user_id, req.device.id]
  );
  const currentEpoch = epochRes.rows[0]?.epoch || 0;

  // Validate all events
  const validatedEvents = [];
  for (const event of events) {
    const parsed = activityEventSchema.safeParse(event);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid event', details: parsed.error.flatten() });
    }
    if (parsed.data.epoch !== currentEpoch) {
      return res.status(409).json({ error: 'Consent epoch mismatch. Re-pair device.' });
    }
    validatedEvents.push({
      ...parsed.data,
      user_id: req.device.user_id,
      device_id: req.device.id,
      created_at: new Date(),
    });
  }

  // Insert into MongoDB
  try {
    await connectMongo();
    const mongoDb = getMongo();
    if (mongoDb) {
      const docs = validatedEvents.map(e => ({
        ...e,
        start: new Date(e.start),
        end: e.end ? new Date(e.end) : null,
        expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 30 day TTL
      }));

      // Use upsert to handle retries (unique index on user_id, device_id, event_id)
      const bulkOps = docs.map(doc => ({
        updateOne: {
          filter: { user_id: doc.user_id, device_id: doc.device_id, event_id: doc.event_id },
          update: { $set: doc },
          upsert: true,
        },
      }));

      await mongoDb.collection('activity_events').bulkWrite(bulkOps, { ordered: false });
    }
  } catch (err) {
    console.error('MongoDB insert error:', err);
    return res.status(503).json({ error: 'Observation store temporarily unavailable' });
  }

  res.json({ accepted: validatedEvents.length });
});

// Extension: Revoke consent (called when user pauses/clears)
router.post('/revoke', requireDeviceAuth, async (req, res) => {
  const client = await getClient();
  try {
    await client.query('BEGIN');

    const epochRes = await client.query(
      `SELECT COALESCE(MAX(epoch), 0) + 1 as next_epoch
       FROM consent_events WHERE user_id = $1 AND device_id = $2`,
      [req.device.user_id, req.device.id]
    );
    const epoch = epochRes.rows[0].next_epoch;

    await client.query(
      `UPDATE devices SET consent_state = FALSE, revoked = TRUE WHERE user_id = $1 AND id = $2`,
      [req.device.user_id, req.device.id]
    );

    await client.query(
      `INSERT INTO consent_events (user_id, device_id, granted, epoch)
       VALUES ($1, $2, FALSE, $3)`,
      [req.device.user_id, req.device.id, epoch]
    );

    await client.query('COMMIT');
    res.json({ success: true, epoch });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

module.exports = router;
