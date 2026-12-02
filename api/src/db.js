const { Pool } = require('pg');
const { MongoClient } = require('mongodb');
require('dotenv').config();

const pool = new Pool({
  host: process.env.POSTGRES_HOST || 'localhost',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  database: process.env.POSTGRES_DB || 'steady',
  user: process.env.POSTGRES_USER || 'steady',
  password: process.env.POSTGRES_PASSWORD || 'steady_password_secret_change_in_prod',
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

let mongoClient = null;
let mongoDb = null;

async function connectMongo() {
  if (mongoDb) return mongoDb;
  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/steady_observations';
  try {
    mongoClient = new MongoClient(uri);
    await mongoClient.connect();
    mongoDb = mongoClient.db('steady_observations');

    // Create collections & indexes for MongoDB observation store
    await mongoDb.collection('activity_events').createIndex(
      { user_id: 1, device_id: 1, event_id: 1 },
      { unique: true }
    );
    await mongoDb.collection('activity_events').createIndex(
      { expires_at: 1 },
      { expireAfterSeconds: 0 } // TTL Index
    );

    console.log('Connected to MongoDB successfully.');
    return mongoDb;
  } catch (err) {
    console.warn('MongoDB connection warning (running in degraded or SQL-only mode if unavailable):', err.message);
    return null;
  }
}

async function query(text, params) {
  const start = Date.now();
  const res = await pool.query(text, params);
  const duration = Date.now() - start;
  return res;
}

async function getClient() {
  const client = await pool.connect();
  return client;
}

module.exports = {
  pool,
  query,
  getClient,
  connectMongo,
  getMongo: () => mongoDb,
};
