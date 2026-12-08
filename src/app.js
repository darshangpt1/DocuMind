import express from 'express';
import multer from 'multer';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { randomBytes, scrypt as sc, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { cfg } from './config.js';
import { pool, redis, tx, log } from './db.js';
import { hash, fileType, fail, searchInput } from './core.js';
import { enqueue } from './ingest.js';
const scrypt = promisify(sc);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const publicCols =
  'id,title,file_type,status,generation,progress,error,model,chunk_count,created_at,updated_at';
import { retrieve } from './retrieval.js';
async function credentials(body) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = body?.password;
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 254 ||
    typeof password !== 'string' ||
    password.length < 8 ||
    password.length > 128
  )
    throw fail(400, 'Valid email and password (8–128 chars) required');
  return { email, password };
}
async function passwordHash(p) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await scrypt(p, salt, 64)).toString('hex')}`;
}
async function verify(p, stored) {
  const [salt, h] = stored.split(':');
  return timingSafeEqual(await scrypt(p, salt, 64), Buffer.from(h, 'hex'));
}
const token = (id) => jwt.sign({ sub: id }, cfg.secret, { expiresIn: '8h', algorithm: 'HS256' });
async function schedule(d) {
  try {
    await enqueue(d.id, d.generation);
  } catch {
    log('enqueue_deferred', { id: d.id });
  }
}
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '128kb' }));
  app.use(
    '/api/auth',
    rateLimit({
      windowMs: 60000,
      limit: process.env.NODE_ENV === 'test' ? 10000 : 30,
      standardHeaders: true,
      legacyHeaders: false,
    })
  );
  app.get(
    '/api/health',
    wrap(async (req, res) => {
      await pool.query('SELECT 1');
      await redis.ping();
      res.json({ ok: true, provider: cfg.provider });
    })
  );
  app.post(
    '/api/auth/register',
    wrap(async (req, res) => {
      const { email, password } = await credentials(req.body);
      const p = await passwordHash(password);
      const r = await pool.query(
        'INSERT INTO users(email,password_hash) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id',
        [email, p]
      );
      if (!r.rowCount) throw fail(409, 'Account exists');
      res.status(201).json({ token: token(r.rows[0].id) });
    })
  );
  app.post(
    '/api/auth/login',
    wrap(async (req, res) => {
      const { email, password } = await credentials(req.body);
      const {
        rows: [u],
      } = await pool.query('SELECT id,password_hash FROM users WHERE email=$1', [email]);
      if (!u || !(await verify(password, u.password_hash))) throw fail(401, 'Invalid credentials');
      res.json({ token: token(u.id) });
    })
  );
  app.use('/api', (req, res, next) => {
    try {
      const auth = req.get('authorization') ?? '';
      if (!auth.startsWith('Bearer ')) throw Error();
      req.user = jwt.verify(auth.slice(7), cfg.secret, { algorithms: ['HS256'] }).sub;
      next();
    } catch {
      next(fail(401, 'Authentication required'));
    }
  });
  app.param('id', (req, res, next, id) =>
    uuid.test(id) ? next() : next(fail(400, 'Invalid document ID'))
  );
  app.get(
    '/api/documents',
    wrap(async (req, res) =>
      res.json(
        (
          await pool.query(
            `SELECT ${publicCols} FROM documents WHERE owner_id=$1 ORDER BY created_at DESC`,
            [req.user]
          )
        ).rows
      )
    )
  );
  app.post(
    '/api/documents',
    multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 0 },
    }).single('file'),
    wrap(async (req, res) => {
      if (!req.file) throw fail(400, 'File required');
      const { originalname, buffer } = req.file;
      const title = originalname.slice(0, 255);
      const type = fileType(title, buffer);
      const h = hash(buffer);
      const { d, duplicate } = await tx(async (c) => {
        const r = await c.query(
          `INSERT INTO documents(owner_id,title,content_hash,file_type,content) VALUES($1,$2,$3,$4,$5) ON CONFLICT(owner_id,content_hash) DO NOTHING RETURNING ${publicCols}`,
          [req.user, title, h, type, buffer]
        );
        if (r.rowCount) {
          await c.query('UPDATE users SET revision=revision+1 WHERE id=$1', [req.user]);
          return { d: r.rows[0], duplicate: false };
        }
        const existing = await c.query(
          `SELECT ${publicCols} FROM documents WHERE owner_id=$1 AND content_hash=$2`,
          [req.user, h]
        );
        if (!existing.rowCount) throw fail(409, 'Concurrent deletion; retry upload');
        return { d: existing.rows[0], duplicate: true };
      });
      if (['pending', 'processing'].includes(d.status)) await schedule(d);
      log('upload', { id: d.id, duplicate });
      res.status(duplicate ? 200 : 202).json({ ...d, duplicate });
    })
  );
  app.get(
    '/api/documents/:id',
    wrap(async (req, res) => {
      const {
        rows: [d],
      } = await pool.query(`SELECT ${publicCols} FROM documents WHERE owner_id=$1 AND id=$2`, [
        req.user,
        req.params.id,
      ]);
      if (!d) throw fail(404, 'Document not found');
      res.json(d);
    })
  );
  app.post(
    '/api/documents/:id/reindex',
    wrap(async (req, res) => {
      const d = await tx(async (c) => {
        const r = await c.query(
          `UPDATE documents SET generation=generation+1,status='pending',claim=NULL,progress=0,error=NULL,chunk_count=0,updated_at=now() WHERE owner_id=$1 AND id=$2 RETURNING ${publicCols}`,
          [req.user, req.params.id]
        );
        if (!r.rowCount) throw fail(404, 'Document not found');
        await c.query('UPDATE users SET revision=revision+1 WHERE id=$1', [req.user]);
        return r.rows[0];
      });
      await schedule(d);
      res.status(202).json(d);
    })
  );
  app.delete(
    '/api/documents/:id',
    wrap(async (req, res) => {
      await tx(async (c) => {
        const r = await c.query('DELETE FROM documents WHERE owner_id=$1 AND id=$2', [
          req.user,
          req.params.id,
        ]);
        if (!r.rowCount) throw fail(404, 'Document not found');
        await c.query('UPDATE users SET revision=revision+1 WHERE id=$1', [req.user]);
      });
      res.status(204).end();
    })
  );
  app.post(
    '/api/search',
    wrap(async (req, res) => res.json(await retrieve(req.user, searchInput(req.body))))
  );
  app.post(
    '/api/ask',
    wrap(async (req, res) =>
      res.json(await retrieve(req.user, searchInput(req.body), { answer: true }))
    )
  );
  app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
  app.use((e, req, res, next) => {
    const status =
      e instanceof multer.MulterError
        ? e.code === 'LIMIT_FILE_SIZE'
          ? 413
          : 400
        : (e.status ?? 500);
    if (status >= 500)
      log('request_error', {
        status,
        name: e.name,
        code: e.code,
        reason: /^Gemini request failed \([\w-]+\)$/.test(e.message) ? e.message : undefined,
        frames: e.stack?.split('\n').slice(1, 5),
      });
    res.status(status).json({ error: status >= 500 ? 'Internal service error' : e.message });
  });
  return app;
}
