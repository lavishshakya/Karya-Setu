// Runs the API against a throwaway in-memory MongoDB, seeded with demo data.
// For local development without a MongoDB install: `npm run dev:memory`. Data is lost on exit.
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { MongoMemoryServer } from 'mongodb-memory-server'

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
dotenv.config({ path: path.join(backendRoot, '.env') })

if (process.env.NODE_ENV === 'production') {
  console.error('dev-memory is for local development only.')
  process.exit(1)
}

const mongo = await MongoMemoryServer.create()
const uri = mongo.getUri('karya_setu')

const env = {
  ...process.env,
  NODE_ENV: 'development',
  MONGODB_URI: uri,
  OTP_PROVIDER: process.env.OTP_PROVIDER || 'console',
  // Per-run secrets when no .env is present; sessions simply reset on restart.
  JWT_ACCESS_SECRET:
    process.env.JWT_ACCESS_SECRET?.length >= 32 ? process.env.JWT_ACCESS_SECRET : crypto.randomBytes(32).toString('hex'),
  OTP_PEPPER: process.env.OTP_PEPPER?.length >= 32 ? process.env.OTP_PEPPER : crypto.randomBytes(32).toString('hex'),
}

console.info(`In-memory MongoDB ready at ${uri}`)
// Must stay async: mongod's log pipe is drained by this process's event loop.
const seedStatus = await new Promise((resolve) => {
  spawn(process.execPath, ['src/seeds/devSeed.js'], { cwd: backendRoot, env, stdio: 'inherit' }).on('exit', resolve)
})
if (seedStatus !== 0) {
  await mongo.stop()
  process.exit(seedStatus ?? 1)
}

const server = spawn(process.execPath, ['src/server.js'], { cwd: backendRoot, env, stdio: 'inherit' })

let stopping = false
async function stop(code = 0) {
  if (stopping) return
  stopping = true
  server.kill('SIGTERM')
  await mongo.stop()
  process.exit(code)
}

server.on('exit', (code) => stop(code ?? 0))
process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
