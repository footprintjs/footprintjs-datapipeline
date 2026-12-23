import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { assertCandidateLock, assertCohort, ENGINE_CANDIDATE, READER_4, ENGINE_16 } from './graph.mjs';

// Inert path/version DATA only. No fake modules, package install, runtime import or native proof.
function facts() {
  return {
    versions: { 'footprintjs-datapipeline': 'candidate-source-version', footprintjs: '14.0.0', foottrace: '2.1.0' },
    root: { footprintjs: '/consumer/node_modules/footprintjs', foottrace: '/consumer/node_modules/foottrace' },
    dp: { footprintjs: '/consumer/node_modules/footprintjs', foottrace: '/consumer/node_modules/foottrace' },
    physical: { footprintjs: ['/consumer/node_modules/footprintjs'], foottrace: ['/consumer/node_modules/foottrace'] },
    lockPaths: { footprintjs: ['node_modules/footprintjs'], foottrace: ['node_modules/foottrace'] },
  };
}
test('admits only the explicit exact current cohort with one shared physical owner', () => {
  const f = facts(); assert.equal(assertCohort(f, 'candidate-source-version'), f);
});

test('the FootPrint 16 check requires the exact shared engine and reader', () => {
  assert.deepEqual(ENGINE_16, { footprintjs: '16.0.0', foottrace: '4.6.2' });
  const f = facts();
  Object.assign(f.versions, ENGINE_16);
  const check = () => assertCohort(f, 'candidate-source-version', ENGINE_16);
  assert.equal(check(), f);
  f.versions.foottrace = '4.0.0';
  assert.throws(check, /foottrace: wrong current cohort/);
  f.versions.foottrace = ENGINE_16.foottrace;
  for (const version of ['15.3.0', '16.0.0-rc.0', '17.0.0']) {
    f.versions.footprintjs = version;
    assert.throws(check, /footprintjs: wrong current cohort/);
  }
});

test('the Foottrace 4 host rejects earlier and prerelease readers', () => {
  assert.deepEqual(READER_4, { footprintjs: '15.2.0', foottrace: '4.0.0' });
  const f = facts();
  Object.assign(f.versions, READER_4);
  const check = () => assertCohort(f, 'candidate-source-version', READER_4);
  assert.equal(check(), f);
  for (const version of ['3.3.1', '4.0.0-rc.0']) {
    f.versions.foottrace = version;
    assert.throws(check, /foottrace: wrong current cohort/);
  }
});

test('the 15.0.0 check rejects prereleases, old engines and incompatible readers', () => {
  const f = facts();
  const check15 = () => assertCohort(f, 'candidate-source-version', ENGINE_CANDIDATE);
  assert.throws(check15, /footprintjs: wrong current cohort/);
  f.versions.footprintjs = '15.0.0-rc.0';
  assert.throws(check15, /footprintjs: wrong current cohort/);
  f.versions.footprintjs = '15.0.0';
  assert.throws(check15, /foottrace: wrong current cohort/);
  f.versions.foottrace = '3.3.1';
  assert.equal(check15(), f);
  assert.throws(() => assertCohort(f, 'candidate-source-version'), /footprintjs: wrong current cohort/);
  assert.throws(() => assertCohort(f, 'candidate-source-version', {}), /Unknown cohort/);
  f.physical.footprintjs.push('/consumer/node_modules/another-engine');
  assert.throws(check15, /duplicate physical owner/);
});

test('the 15.0.0 pair requires exact public registry archives with integrity', () => {
  const packages = { '': { dependencies: { ...ENGINE_CANDIDATE } } };
  for (const [name, version] of Object.entries(ENGINE_CANDIDATE)) {
    packages[`node_modules/${name}`] = { version, integrity: 'sha512-' + Buffer.alloc(64).toString('base64'),
      resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz` };
  }
  assertCandidateLock({ packages });
  for (const name of ['footprintjs', 'foottrace']) {
    const path = `node_modules/${name}`;
    const replace = change => assertCandidateLock({ packages: { ...packages, [path]: { ...packages[path], ...change } } });
    assert.throws(() => replace({ version: name === 'footprintjs' ? '15.0.0-rc.0' : '2.1.0' }), /wrong locked candidate/);
    assert.throws(() => replace({ resolved: 'file:local.tgz' }), /public registry archive/);
    assert.throws(() => replace({ integrity: 'sha512-short' }), /missing archive integrity/);
    const changed = structuredClone(packages);
    changed[''].dependencies[name] = '*';
    assert.throws(() => assertCandidateLock({ packages: changed }), /request the exact version/);
  }
});
for (const name of ['footprintjs', 'foottrace']) {
  test(`${name}: a hidden same-version copy is refused even when the lock and root/DP resolutions look clean`, () => {
    const f = facts(); f.physical[name].push(`/consumer/node_modules/unlisted/node_modules/${name}`);
    assert.throws(() => assertCohort(f, 'candidate-source-version'), /duplicate physical owner/);
  });
  test(`${name}: wrong version, another candidate owner and nested lock path each refuse`, () => {
    const version = facts(); version.versions[name] = '0.0.0';
    assert.throws(() => assertCohort(version, 'candidate-source-version'), /wrong current cohort/);
    const resolution = facts(); resolution.dp[name] = `/consumer/other/${name}`;
    assert.throws(() => assertCohort(resolution, 'candidate-source-version'), /another physical owner/);
    const lock = facts(); lock.lockPaths[name].push(`node_modules/dependency/node_modules/${name}`);
    assert.throws(() => assertCohort(lock, 'candidate-source-version'), /nested lock owner/);
  });
}
test('does not mistake an old candidate for the newly packed source', () => {
  assert.throws(() => assertCohort(facts(), 'another-source-version'), /candidate version drift/);
});

test('refuses each old engine line and an earlier trace even at the right owner path', () => {
  for (const version of ['11.0.0', '12.0.0', '13.0.0']) {
    const f = facts(); f.versions.footprintjs = version;
    assert.throws(() => assertCohort(f, 'candidate-source-version'), /footprintjs: wrong current cohort/);
  }
  for (const version of ['1.11.1', '2.0.0']) {
    const f = facts(); f.versions.foottrace = version;
    assert.throws(() => assertCohort(f, 'candidate-source-version'), /foottrace: wrong current cohort/);
  }
});

test('the host supplies the reader on every supported line and the floor stays covered', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.peerDependencies.foottrace, '^2.1.0 || ^3.3.1 || ^4.0.0');
  assert.equal(pkg.peerDependencies.footprintjs, '^14.0.0 || ^15.0.0 || ^16.0.0');
  const lock = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8')).packages;
  assert.deepEqual(lock[''].peerDependencies, pkg.peerDependencies);
  assert.equal(lock['node_modules/footprintjs'].version, '14.0.0');
  assert.equal(lock['node_modules/foottrace'].version, '2.1.0');
  for (const name of ['footprintjs', 'foottrace']) {
    assert.equal(pkg.dependencies?.[name], undefined);
    assert.notEqual(pkg.peerDependenciesMeta?.[name]?.optional, true);
  }
});
