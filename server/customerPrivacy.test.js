import test from 'node:test';
import assert from 'node:assert/strict';

// A database that is never reached: every query is answered here
process.env.DATABASE_URL = 'postgres://x:x@127.0.0.1:1/x';
process.env.JWT_SECRET = 'test-secret';

const { default: pool } = await import('./db.js');
const queries = [];
pool.query = async (sql) => {
  queries.push(sql);
  return { rows: [] };
};
const { default: app } = await import('./app.js');
const { default: jwt } = await import('jsonwebtoken');

test('customer details by phone are not given to anonymous callers', async (t) => {
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const get = async (path, token) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    return { status: res.status, body: await res.json() };
  };

  for (const token of [undefined, 'forged']) {
    queries.length = 0;
    assert.deepEqual(await get('/api/customers/by-phone?phone=0501234567', token), { status: 200, body: null });
    assert.deepEqual(await get('/api/orders?customerPhone=501234567', token), { status: 200, body: [] });
    assert.equal(queries.length, 0);
  }

  const staff = jwt.sign({ username: 'staff' }, 'test-secret');
  queries.length = 0;
  assert.equal((await get('/api/orders?customerPhone=501234567', staff)).status, 200);
  assert.ok(queries.length > 0);
  assert.equal((await get('/api/orders')).status, 401);
});
