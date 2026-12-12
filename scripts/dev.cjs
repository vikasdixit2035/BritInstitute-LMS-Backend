const { spawn } = require('node:child_process');
const { existsSync, mkdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { parse } = require('dotenv');

async function start() {
  let mongo;
  const dotenvPath = join(__dirname, '..', '.env');
  const localConfig = existsSync(dotenvPath) ? parse(readFileSync(dotenvPath)) : {};
  let uri = process.env.MONGO_URI ?? localConfig.MONGO_URI;
  if (!/^mongodb:\/\/(?:[^/@]+@)?(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(uri || '')) {
    const dbPath = join(__dirname, '..', '.local-mongo');
    mkdirSync(dbPath, { recursive: true, mode: 0o700 });
    const cachedBinary = join(__dirname, '..', 'node_modules', '.cache', 'mongodb-memory-server', 'mongod-x64-ubuntu-7.0.24');
    mongo = await MongoMemoryServer.create({
      binary: {
        version: '7.0.24',
        systemBinary: process.env.MONGOMS_SYSTEM_BINARY || (existsSync(cachedBinary) ? cachedBinary : undefined),
      },
      instance: { dbPath, ip: '127.0.0.1', storageEngine: 'wiredTiger' },
    });
    uri = mongo.getUri('brit_lms_dev');
    console.log('Using the local brit_lms_dev database (.local-mongo).');
  }

  try {
    const inspect = process.argv.includes('--inspect');
    const child = spawn(process.execPath, [
      require.resolve('nodemon/bin/nodemon.js'), '--ignore', '.local-mongo/**',
      '--exec', inspect ? 'node --inspect-brk -r ts-node/register' : 'ts-node', 'src/app.ts',
    ], {
      stdio: 'inherit',
      env: { ...process.env, NODE_ENV: 'development', MONGO_URI: uri },
    });
    const stop = signal => child.kill(signal);
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try {
      process.exitCode = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code, signal) => resolve(code ?? (signal === 'SIGINT' ? 130 : 143)));
      });
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  } finally {
    await mongo?.stop({ doCleanup: false });
  }
}

start().catch(error => {
  console.error('Development startup failed:', error.message);
  process.exitCode = 1;
});
