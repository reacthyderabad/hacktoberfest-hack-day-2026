import assert from 'node:assert/strict';
import test from 'node:test';
import axios from 'axios';
import { fetchRepositoryAndIssueContext, parseGitHubIssueUrl } from './github.js';

const publicRepo = {
  private: false, visibility: 'public', name: 'sample',
  full_name: 'fixture/sample', default_branch: 'main', language: 'JavaScript'
};
const issue = { number: 7, title: 'Update README.md', body: '', comments: 0 };
const repoPath = '/repos/fixture/sample';

test('requires a positive, safe GitHub issue number', () => {
  assert.equal(parseGitHubIssueUrl('https://github.com/fixture/sample/issues/7').issueNumber, 7);
  for (const number of ['0', '9007199254740993']) {
    assert.throws(() => parseGitHubIssueUrl(`https://github.com/fixture/sample/issues/${number}`), /positive whole number/);
  }
});

test('declines non-public or unconfirmed repositories before loading content', async t => {
  for (const metadata of [
    { private: true, visibility: 'private' },
    { private: false, visibility: 'internal' },
    { private: false }
  ]) {
    await t.test(JSON.stringify(metadata), async t => {
      const get = t.mock.fn(async () => ({ data: metadata }));
      t.mock.method(axios, 'create', () => ({ get }));
      const raw = t.mock.method(axios, 'get', () => assert.fail('no file downloads expected'));
      await assert.rejects(fetchRepositoryAndIssueContext('fixture', 'sample', 7, 'fixture'), /only analyzes issues in public/);
      assert.deepEqual(get.mock.calls.map(x => x.arguments[0]), [repoPath]);
      assert.equal(raw.mock.callCount(), 0);
    });
  }
});

test('handles missing repository metadata with the same public-only response', async t => {
  const get = t.mock.fn(async () => { throw Object.assign(new Error('not found'), { response: { status: 404 } }); });
  t.mock.method(axios, 'create', () => ({ get }));
  await assert.rejects(fetchRepositoryAndIssueContext('fixture', 'sample', 7, 'fixture'), /NOT_FOUND: ContribReady only analyzes issues in public/);
  assert.equal(get.mock.callCount(), 1);
});

test('returns public context with bounded, anonymous raw file downloads', async t => {
  const get = t.mock.fn(async (path) => {
    if (path === repoPath) return { data: publicRepo };
    if (path === `${repoPath}/issues/7`) return { data: issue };
    if (path === `${repoPath}/git/trees/main?recursive=1`) {
      return { data: { tree: [{ type: 'blob', path: 'README.md' }] } };
    }
    assert.fail(`unexpected API path: ${path}`);
  });
  t.mock.method(axios, 'create', () => ({ get }));
  const raw = t.mock.method(axios, 'get', async () => ({ data: '# Public guide' }));
  const result = await fetchRepositoryAndIssueContext('fixture', 'sample', 7, 'fixture');
  assert.equal(result.issue.number, 7);
  assert.equal(result.contextFiles[0].content, '# Public guide');
  assert.deepEqual(get.mock.calls.map(x => x.arguments[0]), [
    repoPath, `${repoPath}/issues/7`, `${repoPath}/git/trees/main?recursive=1`, repoPath
  ]);
  const [url, options] = raw.mock.calls[0].arguments;
  assert.equal(url, 'https://raw.githubusercontent.com/fixture/sample/main/README.md');
  assert.equal(options.maxContentLength, 512 * 1024);
  assert.equal(options.headers.Authorization, undefined);
});

test('does not return context if visibility changes before the final check', async t => {
  let metadataChecks = 0;
  const get = t.mock.fn(async (path) => {
    if (path === repoPath) {
      metadataChecks++;
      return { data: metadataChecks === 1 ? publicRepo : { private: true, visibility: 'private' } };
    }
    if (path === `${repoPath}/issues/7`) return { data: issue };
    return { data: { tree: [] } };
  });
  t.mock.method(axios, 'create', () => ({ get }));
  await assert.rejects(fetchRepositoryAndIssueContext('fixture', 'sample', 7, 'fixture'), /only analyzes issues in public/);
  assert.equal(metadataChecks, 2);
});
