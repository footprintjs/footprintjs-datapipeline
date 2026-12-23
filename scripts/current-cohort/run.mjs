import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCandidateLock, COHORT, ENGINE_CANDIDATE, READER_4, ENGINE_16 } from './graph.mjs';
import { inspectInstalled } from './installed.mjs';

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const ownFolder = fileURLToPath(new URL('.', import.meta.url));
const inside = (parent, child) => {
  const name = relative(parent, child);
  return name === '' || (!isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`));
};

function consumerLock(locked, consumerManifest, manifest, archiveBytes) {
  const { name, version, dependencies, devDependencies } = consumerManifest;
  // The fixture needs two native packages, two compiler tools and the Node
  // types' transitive package. Use the checkout's immutable registry inputs.
  const packages = { '': { name, version, dependencies, devDependencies } };
  for (const packageName of [...Object.keys(COHORT), ...Object.keys(devDependencies), 'undici-types']) {
    const path = `node_modules/${packageName}`;
    const entry = locked[path];
    assert.ok(entry?.integrity, `Consumer package ${path} has no checked-in registry input`);
    packages[path] = { ...entry };
    if (Object.hasOwn(COHORT, packageName)) delete packages[path].dev;
  }
  packages[`node_modules/${manifest.name}`] = {
    version: manifest.version,
    resolved: dependencies[manifest.name],
    integrity: `sha512-${createHash('sha512').update(archiveBytes).digest('base64')}`,
    license: manifest.license,
    engines: manifest.engines,
    dependencies: manifest.dependencies,
    optionalDependencies: manifest.optionalDependencies,
    peerDependencies: manifest.peerDependencies,
    peerDependenciesMeta: manifest.peerDependenciesMeta,
  };
  return { name, version, lockfileVersion: 3, requires: true, packages };
}

/** Hosted proof driver only. No publication or consumer/source manifest rewriting. */
export async function runCurrentCohort(sourceInput, evidenceInput) {
  return runProof(sourceInput, evidenceInput, COHORT);
}

export async function runEngineCandidate(sourceInput, floor) {
  assert.ok(isAbsolute(floor), 'Pass the original absolute evidence directory');
  assert.equal(json(join(floor, 'RESULT.json')).status, 'PASSED');
  assert.deepEqual(json(join(floor, 'cohort.json')).dependencies, COHORT);
  await runProof(sourceInput, join(floor, 'engine-candidate'), ENGINE_CANDIDATE, floor);
  await runProof(sourceInput, join(floor, 'reader-4'), READER_4, floor);
  return runProof(sourceInput, join(floor, 'engine-16'), ENGINE_16, floor);
}

async function runProof(sourceInput, evidenceInput, pair, floor) {
  assert.ok(typeof evidenceInput === 'string' && isAbsolute(evidenceInput), 'Pass one fresh absolute evidence directory');
  const source = realpathSync(sourceInput);
  const evidence = resolve(evidenceInput);
  mkdirSync(evidence); // Fails on existing output instead of mixing histories.
  const work = realpathSync(mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'dp-current-cohort-')));
  assert.ok(!inside(source, work) && !inside(work, source), 'Consumer must be outside the source checkout');
  assert.ok(!inside(work, evidence) && !inside(evidence, work), 'Evidence must not include the install tree');
  const userConfig = join(work, 'empty-user.npmrc');
  const globalConfig = join(work, 'empty-global.npmrc');
  writeFileSync(userConfig, '', { flag: 'wx', mode: 0o600 });
  writeFileSync(globalConfig, '', { flag: 'wx', mode: 0o600 });
  const environment = { ...process.env, NPM_CONFIG_USERCONFIG: userConfig,
    NPM_CONFIG_GLOBALCONFIG: globalConfig, NPM_CONFIG_REGISTRY: 'https://registry.npmjs.org/',
    NPM_CONFIG_FETCH_RETRIES: '0' };
  const errors = [];
  let count = 0;
  let timedOut = false;
  const save = (name, value) => writeFileSync(join(evidence, name), JSON.stringify(value, null, 2) + '\n');
  save('cohort.json', { dependencies: pair });
  const command = (program, args, cwd) => {
    const id = String(++count).padStart(2, '0');
    const result = spawnSync(program, args, { cwd, env: environment, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
      timeout: 240_000, killSignal: 'SIGKILL' });
    writeFileSync(join(evidence, `${id}-stdout.log`), result.stdout || '');
    writeFileSync(join(evidence, `${id}-stderr.log`), result.stderr || '');
    save(`${id}-command.json`, { program, args, cwd, status: result.status, signal: result.signal,
      ...(result.error ? { error: { code: result.error.code, message: result.error.message } } : {}) });
    if (result.error?.code === 'ETIMEDOUT') timedOut = true;
    assert.ok(!result.error && result.status === 0 && result.signal === null, `Current-cohort command ${id} failed; see retained command/log files`);
    return result.stdout;
  };
  try {
    const manifest = json(join(source, 'package.json'));
    assert.equal(manifest.name, 'footprintjs-datapipeline');
    const locked = json(join(source, 'package-lock.json')).packages;
    const pack = join(work, 'pack'); mkdirSync(pack);
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    if (pair === COHORT) command(npm, ['pack', '--pack-destination', pack], source); // Normal prepack/build.
    else copyFileSync(join(floor, 'candidate.tgz'), join(pack, 'candidate.tgz'));
    const entries = readdirSync(pack);
    assert.equal(entries.length, 1, 'Own pack must produce exactly one candidate');
    assert.equal(basename(entries[0]), entries[0]); assert.match(entries[0], /\.tgz$/);
    const archive = join(pack, entries[0]);
    const stat = lstatSync(archive);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size > 0 && stat.size <= 64 * 1024 * 1024);
    const bytes = readFileSync(archive);
    const archiveSha256 = createHash('sha256').update(bytes).digest('hex');
    const identity = { name: manifest.name, version: manifest.version, bytes: bytes.length, sha256: archiveSha256 };
    if (pair === COHORT) copyFileSync(archive, join(evidence, 'candidate.tgz'));
    else assert.deepEqual(identity, json(join(floor, 'candidate.json')), 'Archive differs from tested floor');
    save('candidate.json', identity);
    const consumer = join(work, 'consumer'); mkdirSync(consumer);
    const archiveSpec = `file:${relative(consumer, archive).split(sep).join('/')}`;
    const consumerManifest = { name: 'datapipeline-current-cohort-check', version: '0.0.0', private: true, type: 'module',
      dependencies: { [manifest.name]: archiveSpec, ...pair },
      devDependencies: { typescript: locked['node_modules/typescript'].version, '@types/node': locked['node_modules/@types/node'].version } };
    writeFileSync(join(consumer, 'package.json'), JSON.stringify(consumerManifest, null, 2) + '\n');
    writeFileSync(join(consumer, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
      target: 'ES2023', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true,
      skipLibCheck: false, types: ['node'], typeRoots: ['./node_modules/@types'], outDir: 'dist',
    }, include: ['consumer.ts'] }, null, 2) + '\n');
    copyFileSync(join(ownFolder, 'consumer.ts'), join(consumer, 'consumer.ts'));
    copyFileSync(join(ownFolder, 'prepared.ts'), join(consumer, 'prepared.ts'));
    const consumerLockfile = join(consumer, 'package-lock.json');
    const flags = ['--strict-peer-deps', '--ignore-scripts', '--no-audit', '--no-fund'];
    if (pair === COHORT) {
      // npm 10 can re-resolve a seeded lock during install. Keep the closed floor fixture offline.
      writeFileSync(consumerLockfile, JSON.stringify(consumerLock(locked, consumerManifest, manifest, bytes), null, 2) + '\n');
    } else {
      command(npm, ['install', '--package-lock-only', ...flags], consumer);
      assertCandidateLock(json(consumerLockfile), pair);
    }
    const lockSha256 = createHash('sha256').update(readFileSync(consumerLockfile)).digest('hex');
    copyFileSync(consumerLockfile, join(evidence, 'consumer-lock.json'));
    copyFileSync(join(consumer, 'package.json'), join(evidence, 'consumer-package.json'));
    command(npm, ['ci', ...(pair === COHORT ? ['--offline'] : []), ...flags], consumer);
    assert.deepEqual(json(join(consumer, 'node_modules', manifest.name, 'package.json')), manifest, 'Packed manifest drift');
    command(npm, ['ls', '--all', '--json'], consumer);
    save('installed-before.json', inspectInstalled(consumer, manifest.version, pair));
    command('python3', [join(ownFolder, 'archive_payload.py'), archive, consumer,
      join(evidence, 'archive-before.json'), manifest.version, archiveSha256, lockSha256], consumer);
    command(process.execPath, [join(consumer, 'node_modules/typescript/bin/tsc'), '--project', join(consumer, 'tsconfig.json')], consumer);
    command(process.execPath, [join(consumer, 'dist/consumer.js')], consumer);
    command('python3', [join(ownFolder, 'archive_payload.py'), archive, consumer,
      join(evidence, 'archive-after.json'), manifest.version, archiveSha256, lockSha256], consumer);
    save('installed-after.json', inspectInstalled(consumer, manifest.version, pair));
  } catch (error) { errors.push(error); }
  // Do not assert, throw or write evidence from a finally block that could hide the primary error.
  // A timed-out hosted job owns process-tree teardown; this driver does not claim descendant cleanup.
  if (!timedOut) {
    try { rmSync(work, { recursive: true, force: true }); } catch (error) { errors.push(error); }
  }
  save('RESULT.json', { status: errors.length ? 'FAILED' : 'PASSED', node: process.version,
    commands: count, work, cleanup: timedOut ? 'host-teardown-required' : 'owned-directory-removal-attempted',
    errors: errors.map(error => ({ name: error?.name, message: error?.message })) });
  if (errors.length) throw new AggregateError(errors, 'Current-cohort packed check failed; see evidence');
}
