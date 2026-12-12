// Run only on the publish runner, after all builds and macOS checks pass.
// Never sign arbitrary names from a release, or run an installer here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync, writeFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

const [version, directory] = process.argv.slice(2);
assert.match(version, /^\d+\.\d+\.\d+$/);
const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
assert.equal(config.plugins.updater.requireSignedVersion, true);
const decode = (s) => Buffer.from(s, 'base64');
const key = decode(decode(config.plugins.updater.pubkey).toString().split('\n')[1]);
assert.equal(key.length, 42);
const publicKey = createPublicKey({
  format: 'der',
  type: 'spki',
  key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.subarray(10)]),
});
const packages = {
  'linux-x86_64-appimage': `Nodal_${version}_amd64.AppImage`,
  'linux-x86_64-deb': `Nodal_${version}_amd64.deb`,
  'linux-x86_64-rpm': `Nodal-${version}-1.x86_64.rpm`,
  'windows-x86_64-nsis': `Nodal_${version}_x64-setup.exe`,
  'windows-x86_64-msi': `Nodal_${version}_x64_en-US.msi`,
  'darwin-x86_64-app': 'Nodal_x64.app.tar.gz',
  'darwin-aarch64-app': 'Nodal_aarch64.app.tar.gz',
};

const platforms = {};
for (const [target, name] of Object.entries(packages)) {
  const path = join(directory, name);
  const file = lstatSync(path);
  assert(file.isFile() && file.size > 0 && file.size <= 192 * 1024 * 1024);
  execFileSync('node_modules/.bin/tauri', ['signer', 'sign', '--app-version', version, path], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const signature = readFileSync(path + '.sig', 'utf8').trim();
  const [, encoded, comment, global] = decode(signature).toString().split('\n');
  const record = decode(encoded);
  assert.equal(record.subarray(0, 2).toString(), 'ED');
  assert(record.subarray(2, 10).equals(key.subarray(2, 10)), 'Wrong signing key');
  assert(comment.startsWith('trusted comment: timestamp:'));
  assert(comment.endsWith(`\tfile:${name}\tversion:${version}`));
  const sig = record.subarray(10);
  const digest = createHash('blake2b512').update(readFileSync(path)).digest();
  assert(verify(null, digest, publicKey, sig), 'Invalid package signature');
  const signed = Buffer.concat([sig, Buffer.from(comment.slice('trusted comment: '.length))]);
  assert(verify(null, signed, publicKey, decode(global)), 'Invalid signed filename or version');
  platforms[target] = {
    url: `https://github.com/iveezor/nodal/releases/download/v${version}/${name}`,
    signature,
  };
  console.log('Verified', target);
}
writeFileSync(join(directory, 'latest.json'), JSON.stringify({ version, platforms }, null, 2) + '\n');
