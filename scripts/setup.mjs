#!/usr/bin/env node
/**
 * Steady - Environment Setup Helper
 * Validates configuration, creates .env from template, and verifies database connectivity
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

const ENV_TEMPLATE = `# Steady - Environment Configuration
# Copy this file to .env and fill in your values

# Application
NODE_ENV=development
PORT=3000

# PostgreSQL (Required)
POSTGRES_HOST=localhost
POSTGRES_PORT=5432
POSTGRES_DB=steady
POSTGRES_USER=steady
POSTGRES_PASSWORD=steady

# MongoDB (Required)
MONGODB_URI=mongodb://localhost:27017/steady

# Session Security (Required - generate with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
SESSION_SECRET=your-super-secret-session-key-at-least-32-chars

# Cookie Settings
COOKIE_DOMAIN=
TRUST_PROXY=false

# Optional: External API keys (add as needed)
# OPENAI_API_KEY=
# SENTRY_DSN=
`;

const REQUIRED_VARS = [
  'POSTGRES_HOST',
  'POSTGRES_PORT',
  'POSTGRES_DB',
  'POSTGRES_USER',
  'POSTGRES_PASSWORD',
  'MONGODB_URI',
  'SESSION_SECRET',
];

const OPTIONAL_VARS = [
  'NODE_ENV',
  'PORT',
  'COOKIE_DOMAIN',
  'TRUST_PROXY',
];

function logInfo(msg) { console.log(`\x1b[36m[INFO]\x1b[0m ${msg}`); }
function logSuccess(msg) { console.log(`\x1b[32m[OK]\x1b[0m ${msg}`); }
function logWarn(msg) { console.log(`\x1b[33m[WARN]\x1b[0m ${msg}`); }
function logError(msg) { console.log(`\x1b[31m[ERROR]\x1b[0m ${msg}`); }

function checkCommand(cmd, args = ['--version']) {
  const result = spawnSync(cmd, args, { encoding: 'utf8' });
  return result.status === 0;
}

function parseEnvFile(filePath) {
  const env = {};
  if (!fs.existsSync(filePath)) return env;

  const content = fs.readFileSync(filePath, 'utf8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex > 0) {
      const key = trimmed.slice(0, eqIndex).trim();
      const value = trimmed.slice(eqIndex + 1).trim();
      env[key] = value;
    }
  }
  return env;
}

function validateEnv(env) {
  const missing = [];
  const weak = [];

  for (const key of REQUIRED_VARS) {
    if (!env[key] || env[key].includes('your-') || env[key] === 'change-me') {
      missing.push(key);
    }
  }

  if (env.SESSION_SECRET && env.SESSION_SECRET.length < 32) {
    weak.push('SESSION_SECRET (should be at least 32 characters)');
  }

  return { missing, weak };
}

async function checkPostgres(env) {
  logInfo('Checking PostgreSQL connectivity...');
  try {
    const { Client } = await import('pg');
    const client = new Client({
      host: env.POSTGRES_HOST,
      port: parseInt(env.POSTGRES_PORT),
      database: env.POSTGRES_DB,
      user: env.POSTGRES_USER,
      password: env.POSTGRES_PASSWORD,
      connectionTimeoutMillis: 5000,
    });
    await client.connect();
    const res = await client.query('SELECT version()');
    await client.end();
    logSuccess(`PostgreSQL connected: ${res.rows[0].version.split(' ')[0]} ${res.rows[0].version.split(' ')[1]}`);
    return true;
  } catch (err) {
    logError(`PostgreSQL connection failed: ${err.message}`);
    return false;
  }
}

async function checkMongoDB(env) {
  logInfo('Checking MongoDB connectivity...');
  try {
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient(env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
    });
    await client.connect();
    const adminDb = client.db().admin();
    const info = await adminDb.serverInfo();
    await client.close();
    logSuccess(`MongoDB connected: ${info.version}`);
    return true;
  } catch (err) {
    logError(`MongoDB connection failed: ${err.message}`);
    return false;
  }
}

function checkDocker() {
  logInfo('Checking Docker availability...');
  const hasDocker = checkCommand('docker', ['--version']);
  const hasCompose = checkCommand('docker', ['compose', 'version']) || checkCommand('docker-compose', ['--version']);

  if (hasDocker && hasCompose) {
    logSuccess('Docker and Docker Compose available');
    return true;
  } else if (hasDocker) {
    logWarn('Docker available but Compose not found (try "docker compose")');
    return true;
  } else {
    logWarn('Docker not found - you can still run locally with Node.js');
    return false;
  }
}

function checkNode() {
  logInfo('Checking Node.js version...');
  const version = process.version;
  const major = parseInt(version.slice(1).split('.')[0]);
  if (major >= 20) {
    logSuccess(`Node.js ${version} (OK)`);
    return true;
  } else {
    logWarn(`Node.js ${version} - recommended v20+`);
    return true;
  }
}

function generateSessionSecret() {
  const crypto = require('crypto');
  return crypto.randomBytes(32).toString('hex');
}

async function main() {
  console.log('\n╔═══════════════════════════════════════════════════════════╗');
  console.log('║          Steady - Environment Setup Helper               ║');
  console.log('╚═══════════════════════════════════════════════════════════╝\n');

  const envPath = path.join(PROJECT_ROOT, '.env');
  const envExamplePath = path.join(PROJECT_ROOT, '.env.example');

  // 1. Check for .env.example, create if missing
  if (!fs.existsSync(envExamplePath)) {
    fs.writeFileSync(envExamplePath, ENV_TEMPLATE);
    logSuccess('Created .env.example template');
  }

  // 2. Check for .env
  let env = {};
  if (fs.existsSync(envPath)) {
    env = parseEnvFile(envPath);
    logInfo('Found existing .env file');
  } else {
    logWarn('No .env file found');
    const create = await prompt('Create .env from template? (Y/n): ');
    if (create.toLowerCase() !== 'n') {
      fs.writeFileSync(envPath, ENV_TEMPLATE);
      logSuccess('Created .env from template - please edit it with your values');
      env = parseEnvFile(envPath);
    }
  }

  // 3. Validate environment
  const { missing, weak } = validateEnv(env);
  if (missing.length > 0) {
    logError('Missing or placeholder values:');
    for (const key of missing) {
      console.log(`  - ${key}`);
    }
    console.log('\nPlease edit .env and fill in the required values.');
  }

  if (weak.length > 0) {
    logWarn('Weak configuration:');
    for (const w of weak) {
      console.log(`  - ${w}`);
    }
  }

  if (missing.length === 0 && weak.length === 0) {
    logSuccess('All required environment variables are set');
  }

  // 4. Check system dependencies
  console.log('\n--- System Dependencies ---');
  checkNode();
  checkDocker();

  // 5. Test database connections (if env is complete)
  if (missing.length === 0) {
    console.log('\n--- Database Connectivity ---');
    const pgOk = await checkPostgres(env);
    const mongoOk = await checkMongoDB(env);

    if (pgOk && mongoOk) {
      logSuccess('All database connections successful!');
    }
  }

  // 6. Summary
  console.log('\n--- Next Steps ---');
  if (missing.length > 0) {
    console.log('1. Edit .env with your database credentials');
    console.log('2. Run this script again to verify');
  } else {
    console.log('1. Start databases: docker compose up -d postgres mongodb');
    console.log('2. Run migrations: (already included in postgres init)');
    console.log('3. Start API: npm run dev (or docker compose up api)');
    console.log('4. Open http://localhost:3000');
  }

  console.log('\nFor Chrome extension development:');
  console.log('  - Load extension/ folder in chrome://extensions (Developer mode)');
  console.log('  - Generate pairing token from web dashboard');
  console.log('');

  process.exit(missing.length > 0 ? 1 : 0);
}

function prompt(question) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    process.stdin.once('data', (data) => {
      resolve(data.toString().trim());
    });
  });
}

main().catch((err) => {
  logError(`Setup failed: ${err.message}`);
  process.exit(1);
});