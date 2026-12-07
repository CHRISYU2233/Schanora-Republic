import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { isPackagePathAllowed, packProject, requiredPackageFiles } from '../scripts/pack.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'schanora-pack-test-'));
  t.after(async () => {
    assert.equal(path.dirname(root), os.tmpdir());
    assert.match(path.basename(root), /^schanora-pack-test-/);
    await rm(root, { recursive: true, force: true });
  });
  const put = async (name, content = 'fixture') => {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), content);
  };
  for (const file of requiredPackageFiles) await put(file);
  await put('package.json', JSON.stringify({ name: 'schanora', version: '0.9.0' }));
  await put('docs/images/知识库.png', Buffer.from([1, 2, 3, 4]));
  await put('README.md', '# Schanora\n![工作台](docs/images/知识库.png)\n[使用说明](#使用说明)\n[GitHub](https://github.com)\n<img src="brand/schanora-symbol.png">');
  return { root, put };
}

// Read the ZIP central directory, then extract using the public ZIP headers and Node inflate.
function archiveEntries(zip) {
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  const result = new Map();
  let cursor = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    assert.equal(zip.readUInt32LE(cursor), 0x02014b50);
    assert.equal(zip.readUInt16LE(cursor + 8) & 0x800, 0x800);
    assert.equal(zip.readUInt16LE(cursor + 10), 8);
    const length = zip.readUInt16LE(cursor + 28);
    const name = zip.subarray(cursor + 46, cursor + 46 + length).toString('utf8');
    const local = zip.readUInt32LE(cursor + 42);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    const offset = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const content = inflateRawSync(zip.subarray(offset, offset + zip.readUInt32LE(cursor + 20)));
    assert.equal(content.length, zip.readUInt32LE(cursor + 24));
    assert.equal(result.has(name), false);
    result.set(name, content);
    cursor += 46 + length + zip.readUInt16LE(cursor + 30) + zip.readUInt16LE(cursor + 32);
  }
  return result;
}

test('a no-Git source folder produces a complete UTF-8 ZIP and matching file/ZIP checksums', async (t) => {
  const { root, put } = await fixture(t);
  await put('config/new-agent.yaml', 'new engineering assistant');
  await put('integrations/new-client.example.json', '{}');
  const result = await packProject(root);
  const archive = await readFile(result.archive);
  const entries = archiveEntries(archive);
  const prefix = 'Schanora-Republic-v0.9.0/';
  for (const name of [...requiredPackageFiles, 'config/new-agent.yaml', 'integrations/new-client.example.json', 'docs/images/知识库.png']) {
    assert.deepEqual(entries.get(prefix + name), await readFile(path.join(root, name)), name);
  }
  const manifest = JSON.parse(entries.get(prefix + 'PACKAGE-MANIFEST.json'));
  assert.equal(manifest.version, '0.9.0');
  assert.equal(manifest.files.length, entries.size - 1);
  for (const item of manifest.files) {
    const bytes = entries.get(prefix + item.path);
    assert.equal(bytes.length, item.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), item.sha256);
  }
  assert.equal(createHash('sha256').update(archive).digest('hex'), result.sha256);
  assert.equal(await readFile(result.checksum, 'utf8'), `${result.sha256}  Schanora-Republic-v0.9.0.zip\n`);
});

test('nested private configuration, databases, runtime and caches stay outside deployment packages', async (t) => {
  const { root, put } = await fixture(t);
  const excluded = [
    'config/.env', 'config/.env.production', 'config/.weknora-secrets.json', 'web/config.env',
    'scripts/.mcp.json', 'config/credentials.json', 'docs/schanora-backup-2026.json',
    'plugins/.tmp-verify/profile', 'plugins/node_modules/dependency.js', 'plugins/runtime/backend.exe',
    'plugins/data/documents.json', 'config/weknora.db', 'config/weknora.db-wal',
    'web/cache.sqlite', 'web/cache.sqlite3-shm', 'config/signing.key', 'docs/run.log',
    'runtime/WeKnora-lite.exe', 'private-notes.md',
  ];
  for (const file of excluded) await put(file, 'DO NOT DISTRIBUTE');
  await put('config/.env.example', 'API_KEY=');
  const result = await packProject(root);
  const entries = archiveEntries(await readFile(result.archive));
  for (const name of excluded) assert.equal(entries.has(`Schanora-Republic-v0.9.0/${name}`), false, name);
  assert.equal(entries.has('Schanora-Republic-v0.9.0/config/.env.example'), true);
});

test('repack is repeatable and removes stale output files without touching source data', async (t) => {
  const { root, put } = await fixture(t);
  const first = await packProject(root);
  await writeFile(path.join(first.folder, 'old-secret.json'), 'stale');
  await put('runtime/keep.db', 'local data');
  const second = await packProject(root);
  assert.equal(first.sha256, second.sha256);
  await assert.rejects(readFile(path.join(second.folder, 'old-secret.json')), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(root, 'runtime/keep.db'), 'utf8'), 'local data');
});

test('missing launcher or README asset fails before publishing a new deployment', async (t) => {
  const { root, put } = await fixture(t);
  const good = await packProject(root);
  await put('README.md', '![Missing](docs/images/missing.png)');
  await assert.rejects(packProject(root), /README.*missing\.png/);
  assert.equal(createHash('sha256').update(await readFile(good.archive)).digest('hex'), good.sha256);
  await rm(path.join(root, 'open-schanora.cmd'));
  await assert.rejects(packProject(root), { code: 'ENOENT' });
});

test('directory junctions cannot import files from outside the package or redirect output', async (t) => {
  const { root } = await fixture(t);
  const external = await mkdtemp(path.join(os.tmpdir(), 'schanora-pack-external-'));
  t.after(async () => {
    assert.equal(path.dirname(external), os.tmpdir());
    assert.match(path.basename(external), /^schanora-pack-external-/);
    await rm(external, { recursive: true, force: true });
  });
  await writeFile(path.join(external, 'private.txt'), 'keep');
  const link = path.join(root, 'docs', 'external');
  await symlink(external, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(packProject(root), /符号链接或目录联接/);
  await rm(link);
  await symlink(external, path.join(root, 'dist'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(packProject(root), /dist 不能/);
  assert.equal(await readFile(path.join(external, 'private.txt'), 'utf8'), 'keep');
});

test('path filter rejects traversal and hidden caches while allowing documented example configuration', () => {
  for (const name of ['../outside', '/etc/passwd', 'docs/../file', 'docs\\file', '.tmp-test/file', 'config/.env.local', 'config/local.db-shm']) {
    assert.equal(isPackagePathAllowed(name), false, name);
  }
  for (const name of ['config/.env.example', 'config/.env.production.example', 'integrations/http.mcp.example.json', 'docs/images/知识库.png']) {
    assert.equal(isPackagePathAllowed(name), true, name);
  }
});
