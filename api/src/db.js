const { Pool, types } = require('pg');
const { MongoClient } = require('mongodb');
require('dotenv').config();

// Preserve PostgreSQL DATE (OID 1082) as YYYY-MM-DD strings without local-timezone Date shifting
types.setTypeParser(1082, (val) => val);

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

function resolveMongoDbName(uri) {
  try {
    const pathname = new URL(uri).pathname.replace(/^\//, '');
    return pathname || 'steady_observations';
  } catch {
    return 'steady_observations';
  }
}

async function connectMongo() {
  if (mongoDb) return mongoDb;
  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/steady_observations';
  try {
    mongoClient = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    await mongoClient.connect();
    mongoDb = mongoClient.db(resolveMongoDbName(uri));

    // Create collections & indexes for MongoDB observation store
    await mongoDb.collection('activity_events').createIndex(
      { user_id: 1, device_id: 1, event_id: 1 },
      { unique: true }
    );
    await mongoDb.collection('activity_events').createIndex(
      { expires_at: 1 },
      { expireAfterSeconds: 0 } // TTL Index
    );
    await mongoDb.collection('task_events').createIndex(
      { outbox_id: 1 },
      { unique: true }
    );

    console.log('Connected to MongoDB successfully.');
    return mongoDb;
  } catch (err) {
    console.warn('MongoDB connection warning (running in degraded or SQL-only mode if unavailable):', err.message);
    mongoClient = null;
    mongoDb = null;
    return null;
  }
}

async function closeConnections() {
  await pool.end();
  if (mongoClient) {
    await mongoClient.close();
    mongoClient = null;
    mongoDb = null;
  }
}

async function query(text, params) {
  const res = await pool.query(text, params);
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
  closeConnections,
  getMongo: () => mongoDb,
};
