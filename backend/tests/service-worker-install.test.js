import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import express from 'express';
import { ApiRouter } from '../src/ApiRouter.js';

const worker = readFileSync(new URL('../../frontend/sw.js', import.meta.url), 'utf8');

function installWithMissingAsset(missing) {
  let install;
  let activated = false;
  const self = {
    addEventListener(name, handler) {
      if (name === 'install') install = handler;
    },
    skipWaiting() {
      activated = true;
      return Promise.resolve();
    }
  };
  const caches = {
    async open() {
      return {
        async addAll(paths) {
          if (paths.includes(missing)) throw new Error(`404 ${missing}`);
        }
      };
    }
  };
  runInNewContext(worker, { self, caches, console: { log() {}, error() {} } });

  let installation;
  install({ waitUntil(promise) { installation = promise; } });
  return { installation, skippedWaiting: () => activated };
}

test('the service worker precaches the app shell without the decorative SVG', async () => {
  const result = installWithMissingAsset('/images/wind-card-botanical.svg');
  await result.installation;
  assert.equal(result.skippedWaiting(), true);
});

test('a missing app shell file rejects the install before activation', async () => {
  const result = installWithMissingAsset('/css/main.css');
  await assert.rejects(result.installation, /404 \/css\/main\.css/);
  assert.equal(result.skippedWaiting(), false);
});

test('the version endpoint lets a legacy PWA wait for the worker instead of clearing caches', async t => {
  const api = new ApiRouter(null, null, { on() {} });
  const app = express();
  app.use('/api', api.router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/version`;

  const browserHeaders = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'empty' };
  for (const headers of [{}, browserHeaders]) {
    const legacy = await fetch(url, { headers: { ...headers, Accept: '*/*' } });
    assert.equal(legacy.status, 204);
    assert.equal(legacy.headers.get('Cache-Control'), 'no-store');
    assert.equal(legacy.headers.get('Vary'), 'Accept');
  }

  const { version } = JSON.parse(readFileSync(new URL('../../frontend/version.json', import.meta.url), 'utf8'));
  for (const headers of [{ Accept: 'text/html' }, { ...browserHeaders, Accept: 'application/json' }]) {
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Vary'), 'Accept');
    assert.equal((await response.json()).version, version);
  }
});
