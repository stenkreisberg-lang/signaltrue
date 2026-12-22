import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import semver from 'semver';

function readLock(relativePath) {
  return JSON.parse(readFileSync(new URL(relativePath, import.meta.url), 'utf8'));
}

describe('dependency security lockfile regression', () => {
  const frontend = readLock('../../package-lock.json');
  const backend = readLock('../package-lock.json');

  test.each([
    ['frontend', frontend],
    ['backend', backend],
  ])('%s locks a patched follow-redirects', (_name, lock) => {
    const version = lock.packages?.['node_modules/follow-redirects']?.version;
    expect(semver.valid(version)).not.toBeNull();
    expect(semver.gte(version, '1.16.1')).toBe(true);
  });

  test.each([
    ['body-parser', '2.4.0'],
    ['multer', '2.5.0'],
    ['parse5', '8.1.1'],
    ['ip-address', '10.7.4'],
    ['nodemailer', '10.1.4'],
  ])('backend locks a patched %s', (name, minimum) => {
    const version = backend.packages?.[`node_modules/${name}`]?.version;
    expect(semver.valid(version)).not.toBeNull();
    expect(semver.gte(version, minimum)).toBe(true);
  });

  test('the HTML importer no longer pulls in the retired parser and HTTP stack', () => {
    const retired = Object.keys(backend.packages).filter((path) =>
      /(?:^|\/)node_modules\/(?:cheerio|domutils|undici)$/.test(path)
    );
    expect(retired).toEqual([]);
  });

  test.each([
    ['frontend', frontend],
    ['backend', backend],
  ])('%s uses patched Axios throughout the tree', (_name, lock) => {
    const versions = Object.entries(lock.packages)
      .filter(([path]) => path.endsWith('node_modules/axios'))
      .map(([, pkg]) => pkg.version);
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) expect(semver.gte(version, '1.23.0')).toBe(true);
  });

  test('frontend locks patched Zod', () => {
    const version = frontend.packages?.['node_modules/zod']?.version;
    expect(semver.valid(version)).not.toBeNull();
    expect(semver.gte(version, '4.6.6')).toBe(true);
  });
});
