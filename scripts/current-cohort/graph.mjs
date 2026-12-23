import assert from 'node:assert/strict';

export const COHORT = Object.freeze({ footprintjs: '14.0.0', foottrace: '2.1.0' });
export const ENGINE_CANDIDATE = Object.freeze({ footprintjs: '15.0.0', foottrace: '3.3.1' });

export const READER_4 = Object.freeze({ footprintjs: '15.2.0', foottrace: '4.0.0' });

export const ENGINE_16 = Object.freeze({ footprintjs: '16.0.0', foottrace: '4.6.2' });

/** A fresh registry lock is required for each additional host check. npm ci checks the retained integrity values. */
export function assertCandidateLock(lock, pair = ENGINE_CANDIDATE) {
  assert.ok(pair === ENGINE_CANDIDATE || pair === READER_4 || pair === ENGINE_16, 'Unknown cohort');
  for (const [name, version] of Object.entries(pair)) {
    assert.equal(lock.packages[''].dependencies[name], version, `${name}: host must request the exact version`);
    const entry = lock.packages[`node_modules/${name}`];
    assert.equal(entry?.version, version, `${name}: wrong locked candidate`);
    assert.equal(entry.resolved, `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`, `${name}: expected a public registry archive`);
    assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, `${name}: missing archive integrity`);
  }
}

/** Ordinary npm package-owner facts, never entry-file equality across ESM/CJS conditions. */
export function assertCohort(facts, candidateVersion, expected = COHORT) {
  assert.ok(expected === COHORT || expected === ENGINE_CANDIDATE || expected === READER_4 || expected === ENGINE_16, 'Unknown cohort');
  assert.equal(facts.versions['footprintjs-datapipeline'], candidateVersion, 'Installed candidate version drift');
  for (const [name, version] of Object.entries(expected)) {
    assert.equal(facts.versions[name], version, `${name}: wrong current cohort`);
    assert.deepEqual(facts.lockPaths[name], [`node_modules/${name}`], `${name}: nested lock owner`);
    assert.equal(facts.physical[name].length, 1, `${name}: duplicate physical owner, even if versions agree`);
    assert.equal(facts.root[name], facts.physical[name][0], `${name}: root is not the only physical owner`);
    assert.equal(facts.dp[name], facts.root[name], `${name}: candidate resolves another physical owner`);
  }
  return facts;
}
