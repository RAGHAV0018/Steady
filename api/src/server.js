const express = require('express');
require('express-async-errors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { connectMongo, closeConnections } = require('./db');
require('dotenv').config();

const authRoutes = require('./routes/auth');
const taskRoutes = require('./routes/tasks');
const focusRoutes = require('./routes/focus');
const projectRoutes = require('./routes/projects');
const planRoutes = require('./routes/plans');
const checkinRoutes = require('./routes/checkins');
const deviceRoutes = require('./routes/devices');
const reportRoutes = require('./routes/reports');

const app = express();
const PORT = process.env.PORT || 3000;

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
    },
  },
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
  frameguard: { action: 'deny' },
  noSniff: true,
  xssFilter: true,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200, // limit each IP to 200 requests per windowMs
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(limiter);

// Body parsing
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Trust proxy for rate limiting behind reverse proxy
app.set('trust proxy', 1);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/focus', focusRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/plans', planRoutes);
app.use('/api/checkins', checkinRoutes);
app.use('/api/devices', deviceRoutes);
app.use('/api/reports', reportRoutes);

// API 404 fallback
app.all('/api/*', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

// Serve static frontend
app.use(express.static('web'));

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile('index.html', { root: 'web' });
});

// Error handler
app.use((err, req, res, next) => {
  console.error('Error:', err);
  if (err.name === 'ZodError') {
    return res.status(400).json({ error: 'Validation error', details: err.flatten() });
  }
  if (err.code === '22P02') {
    return res.status(400).json({ error: 'Invalid identifier or parameter format' });
  }
  if (err.code === '23505') {
    return res.status(409).json({ error: 'Duplicate entry' });
  }
  if (err.code === '23503') {
    return res.status(400).json({ error: 'Referenced record not found' });
  }
  res.status(500).json({ error: 'Internal server error' });
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('SIGTERM received, shutting down gracefully');
  await closeConnections();
  process.exit(0);
});

connectMongo().catch(() => {});

app.listen(PORT, () => {
  console.log(`Steady API server running on http://localhost:${PORT}`);
});

module.exports = app;
