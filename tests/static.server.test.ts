// The server's file answers (server/static.ts): streamed from disk, so an unread download holds no copy of the file;
// ranges, HEAD, missing files and the cache headers.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveStatic } from '../server/static';

const BIG = 32 * 1024 * 1024;

describe('static files', () => {
  let root = '';
  let server: Server;
  let port = 0;
  let last: ServerResponse;
  /** the largest single piece the server handed to the last response */
  let biggest = 0;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'fa-static-'));
    writeFileSync(join(root, 'big.ogg'), Buffer.alloc(BIG, 7));
    writeFileSync(join(root, 'a.txt'), '0123456789');
    writeFileSync(join(root, 'empty.txt'), '');
    writeFileSync(join(root, 'index.html'), '<p>hi</p>');
    server = createServer((req, res) => {
      last = res;
      biggest = 0;
      for (const name of ['write', 'end'] as const) {
        const real = res[name].bind(res) as (...a: unknown[]) => unknown;
        (res as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => {
          if (a[0] instanceof Uint8Array) biggest = Math.max(biggest, a[0].length);
          return real(...a);
        };
      }
      void serveStatic(root, req, res).then((found) => {
        if (!found) res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    rmSync(root, { recursive: true, force: true });
  });

  const ask = (path: string, method = 'GET', headers: Record<string, string> = {}): Promise<IncomingMessage> =>
    new Promise((done, fail) => {
      request({ host: '127.0.0.1', port, path, method, headers, agent: false }, done).on('error', fail).end();
    });
  const body = async (r: IncomingMessage): Promise<string> => {
    let text = '';
    for await (const c of r) text += c;
    return text;
  };

  it('answers whole files, ranges, HEAD and empty files with the same headers as before', async () => {
    const whole = await ask('/a.txt');
    expect(whole.statusCode).toBe(200);
    expect(whole.headers).toMatchObject({ 'content-length': '10', 'cache-control': 'public, max-age=3600', 'accept-ranges': 'bytes' });
    expect(await body(whole)).toBe('0123456789');
    const part = await ask('/a.txt', 'GET', { range: 'bytes=2-4' });
    expect(part.statusCode).toBe(206);
    expect(part.headers).toMatchObject({ 'content-length': '3', 'content-range': 'bytes 2-4/10' });
    expect(await body(part)).toBe('234');
    const beyond = await ask('/a.txt', 'GET', { range: 'bytes=20-' });
    expect(beyond.statusCode).toBe(416);
    expect(beyond.headers['content-range']).toBe('bytes */10');
    await body(beyond);
    const head = await ask('/big.ogg', 'HEAD');
    expect(head.headers['content-length']).toBe(String(BIG));
    expect(await body(head)).toBe('');
    const empty = await ask('/empty.txt');
    expect(empty.statusCode).toBe(200);
    expect(await body(empty)).toBe('');
    const page = await ask('/some/page');
    expect(page.headers['cache-control']).toBe('no-cache');
    expect(await body(page)).toBe('<p>hi</p>');
    const gone = await ask('/gone.txt');
    expect(gone.statusCode).toBe(404);
    await body(gone);
  });

  it('hands a file over in small pieces, never whole, and lets go when the client leaves', async () => {
    const r = await ask('/big.ogg'); // nothing reads r: the socket backs up
    await new Promise((done) => setTimeout(done, 300));
    expect(biggest).toBeGreaterThan(0);
    expect(biggest).toBeLessThan(1024 * 1024);
    const closed = last.closed ? Promise.resolve() : new Promise((done) => last.once('close', done));
    r.destroy();
    await closed;
    const next = await ask('/a.txt');
    expect(await body(next)).toBe('0123456789');
  });
});
