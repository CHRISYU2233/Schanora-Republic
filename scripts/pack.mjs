/** Build a complete, versioned source deployment package. Node.js only; Git is optional. */
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

// Whole maintained directories keep new agents, integrations and guide images together.
const roots = [
  '.gitignore', 'README.md', 'LICENSE', 'DESIGN.md', 'package.json',
  'open-schanora.cmd', 'start-web.cmd', 'brand', 'config', 'design', 'docs',
  'integrations', 'patches', 'plugins', 'preview', 'scripts', 'test', 'web',
];
export const requiredPackageFiles = [
  'README.md', 'LICENSE', 'package.json', 'open-schanora.cmd', 'start-web.cmd',
  'config/schanora-builtin-agents.yaml',
  'integrations/copilot-cli.mcp.example.json', 'integrations/http.mcp.example.json',
  'integrations/vscode.mcp.example.json', 'patches/weknora-company-accounts.patch',
  'plugins/schanora/client/client.js', 'plugins/schanora/client/index.js',
  'plugins/schanora/client/package.json', 'plugins/schanora/client/cordis.patch.yml',
  'plugins/schanora/weknora-workspace/client.js', 'plugins/schanora/weknora-workspace/index.js',
  'plugins/schanora/weknora-workspace/package.json', 'plugins/schanora/weknora-workspace/cordis.patch.yml',
  'scripts/install-weknora.ps1', 'scripts/start-weknora.mjs', 'scripts/schanora-prompts.mjs',
  'scripts/account-ticket.mjs', 'scripts/approve-account.mjs', 'scripts/check-mcp.mjs',
  'scripts/sync-onedrive.mjs', 'web/weknora.html', 'web/workspace.js', 'web/workspace.css',
  'web/weknora-api.js', 'web/weknora-start.js', 'web/engineering-tools.js',
  'preview/vendor/react.production.min.js', 'preview/vendor/react-dom.production.min.js',
  'brand/schanora-symbol.png',
];
const excludedNames = new Set([
  '.git', '.workbuddy', '.idea', '.vscode', '.cursor', '.mcp.json', 'node_modules', 'runtime',
  'dist', '.schanora-data', 'schanoradata', 'data', 'backups', '.chrome-profile',
  '.ds_store', 'thumbs.db', '.weknora-secrets.json', 'secrets.json', 'credentials.json',
  'tokens.json', 'auth.json', '__pycache__', '.venv', 'venv',
]);

export function isPackagePathAllowed(relative) {
  if (!relative || path.posix.isAbsolute(relative) || relative.includes('\\')) return false;
  return relative.split('/').every((part) => {
    const name = part.toLowerCase();
    return part && part !== '.' && part !== '..' && !excludedNames.has(name)
      && !name.startsWith('.tmp-') && !name.startsWith('schanora-backup')
      && !(/^\.env(?:\.|$)/.test(name) && !name.endsWith('.example'))
      && !/\.(?:env|log|zip|bak|pem|key|pfx|p12|pyc)$/.test(name)
      && !/\.(?:db|sqlite|sqlite3)(?:$|[-.])/.test(name);
  });
}

function inside(parent, target) {
  const relative = path.relative(parent, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`打包路径超出目标目录：${target}`);
  }
  return target;
}

async function regularFile(root, relative) {
  const absolute = inside(root, path.resolve(root, relative));
  const info = await lstat(absolute);
  if (info.isSymbolicLink()) throw new Error(`部署包不允许符号链接或目录联接：${relative}`);
  if (!info.isFile()) throw new Error(`部署所需文件无效：${relative}`);
  return info;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ZIP32, UTF-8 filenames, deflate and a fixed DOS timestamp make packages portable and repeatable.
function zipFiles(files, prefix) {
  const local = [], central = [];
  let offset = 0;
  if (files.length > 65535) throw new Error('部署包文件数量超出 ZIP32 限制');
  for (const { name, content } of files) {
    const filename = Buffer.from(`${prefix}/${name}`, 'utf8');
    const compressed = deflateRawSync(content, { level: 9 });
    if (filename.length > 65535) throw new Error(`部署包路径过长：${name}`);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(content), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(content.length, 22);
    header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, compressed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, filename);
    offset += header.length + filename.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

/** Exported for packaging tests; no filesystem changes happen on import. */
export async function packProject(sourceRoot) {
  const root = await realpath(sourceRoot);
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(pkg.version || '')) {
    throw new Error('package.json 必须提供有效的发行版本号');
  }
  const name = `Schanora-Republic-v${pkg.version}`;
  const files = [];
  let bytes = 0;
  async function collect(relative) {
    if (!isPackagePathAllowed(relative)) return;
    const absolute = inside(root, path.resolve(root, relative));
    const info = await lstat(absolute);
    if (info.isSymbolicLink()) throw new Error(`部署包不允许符号链接或目录联接：${relative}`);
    if (info.isDirectory()) {
      for (const entry of (await readdir(absolute)).sort()) await collect(`${relative}/${entry}`);
    } else if (info.isFile()) {
      bytes += info.size;
      if (bytes > 512 * 1024 * 1024) throw new Error('源码部署包超过 512 MB，请检查是否混入数据或运行时');
      files.push({ name: relative, content: await readFile(absolute) });
    } else throw new Error(`部署包中存在非常规文件：${relative}`);
  }
  for (const relative of requiredPackageFiles) await regularFile(root, relative);
  for (const relative of roots) {
    const exists = await lstat(path.join(root, relative)).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (exists) await collect(relative);
  }
  files.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const names = new Set(files.map((file) => file.name));
  for (const relative of requiredPackageFiles) {
    if (!names.has(relative)) throw new Error(`部署包缺少必需文件：${relative}`);
  }
  // Validate the guide's local images and files, including <img> tags.
  const readme = files.find((file) => file.name === 'README.md').content.toString('utf8');
  for (const match of readme.matchAll(/!?\[[^\]]*\]\(([^\s)]+)(?:\s+[^)]*)?\)|<img\b[^>]*\bsrc=["']([^"']+)["']/g)) {
    const link = match[1] || match[2];
    if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(link)) continue;
    const relative = path.posix.normalize(decodeURIComponent(link.split(/[?#]/)[0]).replace(/^\.\//, ''));
    if (relative && !names.has(relative) && ![...names].some((file) => file.startsWith(`${relative}/`))) {
      throw new Error(`README 引用了未打包的文件：${relative}`);
    }
  }
  const manifest = {
    version: pkg.version,
    runtime: 'Runtime and personal data are excluded; follow README to install the verified runtime.',
    files: files.map((file) => ({ path: file.name, bytes: file.content.length, sha256: createHash('sha256').update(file.content).digest('hex') })),
  };
  files.push({ name: 'PACKAGE-MANIFEST.json', content: Buffer.from(JSON.stringify(manifest, null, 2) + '\n') });
  const zip = zipFiles(files, name);
  const sha256 = createHash('sha256').update(zip).digest('hex');
  const dist = path.join(root, 'dist');
  await mkdir(dist, { recursive: true });
  if ((await lstat(dist)).isSymbolicLink() || await realpath(dist) !== dist) {
    throw new Error('dist 不能是指向其它目录的符号链接或目录联接');
  }
  const staging = await mkdtemp(path.join(dist, '.pack-'));
  try {
    const folder = inside(dist, path.join(dist, name));
    const stagedFolder = inside(staging, path.join(staging, name));
    for (const file of files) {
      const target = inside(stagedFolder, path.join(stagedFolder, file.name));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.content);
    }
    await writeFile(path.join(staging, `${name}.zip`), zip);
    await writeFile(path.join(staging, `${name}.sha256`), `${sha256}  ${name}.zip\n`);
    // Never merge into an old output directory; errors fail the build instead of mixing files.
    const old = await lstat(folder).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
    if (old?.isSymbolicLink()) throw new Error('旧部署目录不能是符号链接或目录联接');
    await rm(inside(dist, folder), { recursive: true, force: true });
    await rename(stagedFolder, folder);
    await rename(path.join(staging, `${name}.zip`), path.join(dist, `${name}.zip`));
    await rename(path.join(staging, `${name}.sha256`), path.join(dist, `${name}.sha256`));
    return { folder, archive: path.join(dist, `${name}.zip`), checksum: path.join(dist, `${name}.sha256`), files: files.length, bytes: zip.length, sha256 };
  } finally {
    await rm(inside(dist, staging), { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await packProject(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
    console.log(`[pack] ${result.archive}\n  ${result.files} 个文件，${(result.bytes / 1024 / 1024).toFixed(2)} MB\n  SHA-256 ${result.sha256}\n  校验文件 ${result.checksum}`);
  } catch (error) {
    console.error(`[pack] 失败：${error.message}`);
    process.exitCode = 1;
  }
}
