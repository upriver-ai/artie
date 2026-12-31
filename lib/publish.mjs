import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { git, github, run, vercel, withCheckout } from './system.mjs';
import {
  commentsHostingConfig,
  gitBlob,
  hostingConfig,
  isAllowedHostingConfig,
  isAllowedHostingConfigSha,
  marker,
  markerFile,
} from './page.mjs';

const branch = 'main';
const ref = `refs/heads/${branch}`;
const refspec = `HEAD:${ref}`;
const remote = ({ repository }) => `https://github.com/${repository}.git`;
const pageFile = (slug) => `public/p/${slug}.html`;
const commentsTemplateDir = fileURLToPath(new URL('../templates/comments', import.meta.url));
export const commentsVersionFile = '.artie-comments-version';
export const artieVersion = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;
const defaultIndexHtml =
  '<!doctype html><html lang="en"><meta charset="utf-8"><title>Artie</title>' +
  '<body><h1>Artie</h1><p>Open the specific link you were given.</p></body></html>\n';
const commentsIndexHtml =
  '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="artie-comments" content="off"><title>Artie</title></head>' +
  '<body><h1>Artie</h1><p>Open the specific link you were given.</p></body></html>\n';
const requiredGitignoreLines = ['node_modules/', 'dist/', '.vercel/', '.env*'];
export const pageUrl = ({ url }, slug) => `${url}/p/${slug}`;

function collectTemplateEntries(root, rel = '', dirs = [], files = []) {
  for (const ent of readdirSync(join(root, rel), { withFileTypes: true })) {
    const nextRel = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      dirs.push(nextRel);
      collectTemplateEntries(root, nextRel, dirs, files);
    } else if (ent.isFile()) {
      files.push(nextRel);
    }
  }
  return { dirs, files };
}

function assertSafeDir(directory, relPath) {
  const parts = relPath.split('/').filter(Boolean);
  let cur = directory;
  for (const part of parts) {
    cur = join(cur, part);
    const info = pathType(cur);
    if (info && (info.isSymbolicLink() || !info.isDirectory())) {
      throw new Error(`Refusing to write through unexpected path: ${relPath}`);
    }
  }
}

function assertSafeFile(directory, relPath) {
  const parent = dirname(relPath);
  if (parent && parent !== '.') assertSafeDir(directory, parent);
  const info = pathType(join(directory, relPath));
  if (info && (info.isSymbolicLink() || !info.isFile())) {
    throw new Error(`Refusing to write through unexpected path: ${relPath}`);
  }
}

function scaffoldCommentsFiles(directory) {
  const { dirs, files } = collectTemplateEntries(commentsTemplateDir);
  // Verify every ancestor directory and destination file before writing anything.
  for (const dir of ['public', ...dirs]) assertSafeDir(directory, dir);
  for (const file of [...files, 'vercel.json', 'public/index.html', '.gitignore', commentsVersionFile]) {
    assertSafeFile(directory, file);
  }

  for (const dir of dirs) {
    mkdirSync(join(directory, dir), { recursive: true });
  }
  const stagedPaths = new Set(['vercel.json', 'public/index.html', '.gitignore', commentsVersionFile]);
  for (const file of files) {
    const dest = join(directory, file);
    // Preserve generated roster/author files if a customized copy already exists? Always refresh
    // template runtime files safely after symlink verification.
    copyFileSync(join(commentsTemplateDir, file), dest);
    stagedPaths.add(file);
  }

  writeFileSync(join(directory, 'vercel.json'), commentsHostingConfig);
  writeFileSync(join(directory, commentsVersionFile), `${artieVersion}\n`);

  const indexPath = join(directory, 'public/index.html');
  const indexInfo = pathType(indexPath);
  if (!indexInfo || readFileSync(indexPath, 'utf8') === defaultIndexHtml) {
    writeFileSync(indexPath, commentsIndexHtml);
  }

  const gitignorePath = join(directory, '.gitignore');
  const gitignoreInfo = pathType(gitignorePath);
  const existingIgnore = gitignoreInfo ? readFileSync(gitignorePath, 'utf8') : '';
  const existingLines = new Set(existingIgnore.split(/\r?\n/).map((l) => l.trim()));
  const missing = requiredGitignoreLines.filter((line) => !existingLines.has(line));
  if (missing.length > 0) {
    const sep = existingIgnore && !existingIgnore.endsWith('\n') ? '\n' : '';
    writeFileSync(gitignorePath, `${existingIgnore}${sep}${missing.join('\n')}\n`);
  }

  return Array.from(stagedPaths);
}

function privateRepo(target, optional = false) {
  const repo = github(`repos/${target.repository}`, { optional });
  if (repo && (repo.visibility !== 'private' || repo.fork || repo.archived ||
      repo.full_name?.toLowerCase() !== target.repository)) {
    throw new Error(`${target.repository} must be a private, writable GitHub repo created for Artie.`);
  }
  return repo;
}

export async function createContentRepo(target, audience, { comments = false } = {}) {
  if (comments && audience !== 'team') {
    throw new Error('Comments are supported only on team destinations.');
  }
  await withCheckout((directory) => {
    const existing = privateRepo(target, true);
    if (existing && git(directory, 'ls-remote', '--heads', remote(target))) {
      throw new Error(`${target.repository} already contains branches. For an existing Artie repo, run init without --create-repo.`);
    }
    git(directory, 'init', '-q', '-b', branch);
    mkdirSync(join(directory, 'public'));
    writeFileSync(join(directory, 'public', markerFile), marker(audience));
    writeFileSync(join(directory, 'public/index.html'), defaultIndexHtml);
    writeFileSync(join(directory, 'vercel.json'), hostingConfig);
    let toStage = ['public', 'vercel.json'];
    if (comments) {
      toStage = [...toStage, ...scaffoldCommentsFiles(directory)];
    }
    git(directory, 'add', '--', ...Array.from(new Set(toStage)));
    git(directory, 'commit', '-qm', comments ? 'Initialize Artie hosting with team comments' : 'Initialize Artie hosting');
    if (!existing) run('gh', ['repo', 'create', target.repository, '--private']);
    privateRepo(target);
    git(directory, 'push', remote(target), refspec);
  });
}

export async function installComments(target, { verifyRemote = true } = {}) {
  if (verifyRemote) privateRepo(target);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const state = await withCheckout((directory) => {
      git(directory, 'clone', '-q', '--depth', '1', '--single-branch', '--branch', branch,
        remote(target), '.');
      const base = git(directory, 'rev-parse', 'HEAD');
      const staticDirectory = join(directory, 'public');
      if (!pathType(staticDirectory)?.isDirectory() ||
          !pathType(join(directory, 'vercel.json'))?.isFile() ||
          !pathType(join(staticDirectory, markerFile))?.isFile() ||
          !isAllowedHostingConfig(readFileSync(join(directory, 'vercel.json'), 'utf8'), 'team') ||
          readFileSync(join(staticDirectory, markerFile), 'utf8') !== marker('team')) {
        throw new Error('The team content repo must contain the Artie hosting scaffold before enabling comments.');
      }
      const stagedPaths = scaffoldCommentsFiles(directory);
      git(directory, 'add', '--', ...stagedPaths);
      if (!git(directory, 'status', '--porcelain')) return 'unchanged';
      git(directory, 'commit', '-qm', 'Enable Artie team comments');
      try {
        git(directory, 'push', 'origin', refspec);
        return 'pushed';
      } catch (error) {
        const tip = git(directory, 'ls-remote', 'origin', ref).split(/\s+/)[0];
        if (!tip || tip === base) throw error;
        return 'retry';
      }
    });
    if (state !== 'retry') return { state, url: target.url };
  }
  throw new Error('The content branch kept changing. Retry enabling comments.');
}

async function anonymous(url) {
  return fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(12_000) });
}

async function authWall(response) {
  if (response.headers.get('server')?.toLowerCase() !== 'vercel') return false;
  if ([302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get('location');
    if (!location || !URL.canParse(location)) return false;
    const { hostname, pathname, protocol } = new URL(location);
    return protocol === 'https:' && hostname === 'vercel.com' &&
      (pathname.startsWith('/sso-api') || pathname === '/login');
  }
  return response.status === 401 && /authentication required/i.test(await response.text());
}

function hasNoindex(response) {
  return /(?:^|,\s*)noindex(?:\s*,|$)/i.test(response.headers.get('x-robots-tag')?.trim() ?? '');
}

function gitFileSha(target, path, commit = branch) {
  const data = github(`repos/${target.repository}/contents/${path}?ref=${commit}`, {
    optional: true,
    fields: ['-H', 'Accept: application/vnd.github.object+json', '--jq', '{sha, type}'],
  });
  return data?.type === 'file' ? data.sha : null;
}

export async function checkDestination(target, audience) {
  const repo = privateRepo(target);
  const projectPath = `/v9/projects/${target.project}`;
  const project = vercel(target.scope, projectPath);
  const hostname = new URL(target.url).hostname;
  const domain = vercel(target.scope, `${projectPath}/domains/${hostname}`);

  if (repo.default_branch !== branch || project.link?.type !== 'github' ||
      String(project.link.repoId) !== String(repo.id) ||
      project.link.productionBranch !== branch ||
      (project.rootDirectory && project.rootDirectory !== '.')) {
    throw new Error('Link the Vercel project to the configured GitHub repo, with main as production and the repository root as Root Directory.');
  }
  if (!domain.verified || domain.name !== hostname || domain.redirect || domain.gitBranch ||
      domain.customEnvironmentId) {
    throw new Error(`${hostname} must be a verified Vercel production domain for this project.`);
  }
  if (audience === 'team' && project.ssoProtection?.deploymentType !== 'all') {
    throw new Error('Enable Vercel Authentication for All Deployments on the team project.');
  }
  if (!isAllowedHostingConfigSha(gitFileSha(target, 'vercel.json'), audience) ||
      gitFileSha(target, `public/${markerFile}`) !== gitBlob(Buffer.from(marker(audience)))) {
    throw new Error('The content repo must contain the Artie hosting scaffold for this audience.');
  }
  const response = await anonymous(`${target.url}/${markerFile}`);
  if (audience === 'team') {
    if (!await authWall(response)) throw new Error('The team domain did not require Vercel login.');
  } else if (!response.ok || !hasNoindex(response) || await response.text() !== marker(audience)) {
    throw new Error('The public project must serve its Artie check file with X-Robots-Tag: noindex.');
  }
  return project.id;
}

function pathType(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

export function commentsRuntimeStatus(target) {
  const vercelSha = gitFileSha(target, 'vercel.json');
  if (vercelSha !== gitBlob(Buffer.from(commentsHostingConfig))) {
    return { enabled: false, status: 'none', expected: artieVersion };
  }
  const expectedSha = gitBlob(Buffer.from(`${artieVersion}\n`));
  const actualSha = gitFileSha(target, commentsVersionFile);
  if (actualSha === expectedSha) {
    return { enabled: true, status: 'current', expected: artieVersion };
  }
  return {
    enabled: true,
    status: 'outdated',
    expected: artieVersion,
    warning: `Comments runtime is out of date with Artie v${artieVersion}. Run artie comments init to update.`,
  };
}

export async function pushPage(target, audience, slug, content) {
  const wanted = gitBlob(content);
  let firstSha;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const state = await withCheckout((directory) => {
      git(
        directory,
        'clone',
        '-q',
        '--depth',
        '1',
        '--filter=blob:none',
        '--sparse',
        '--single-branch',
        '--branch',
        branch,
        remote(target),
        '.',
      );
      git(
        directory,
        'sparse-checkout',
        'set',
        '--no-cone',
        '/vercel.json',
        `/public/${markerFile}`,
        `/${pageFile(slug)}`,
      );
      const base = git(directory, 'rev-parse', 'HEAD');
      const staticDirectory = join(directory, 'public');
      const pagesDirectory = join(staticDirectory, 'p');
      const destination = join(directory, pageFile(slug));
      const pagesInfo = pathType(pagesDirectory);
      const pageInfo = pathType(destination);
      if (!pathType(staticDirectory)?.isDirectory() ||
          (pagesInfo && !pagesInfo.isDirectory()) || (pageInfo && !pageInfo.isFile())) {
        throw new Error('The content repo uses an unexpected path for published pages.');
      }
      if (!pathType(join(directory, 'vercel.json'))?.isFile() ||
          !pathType(join(staticDirectory, markerFile))?.isFile() ||
          !isAllowedHostingConfig(readFileSync(join(directory, 'vercel.json'), 'utf8'), audience) ||
          readFileSync(join(staticDirectory, markerFile), 'utf8') !== marker(audience)) {
        throw new Error('The hosting scaffold changed. Run artie doctor before publishing.');
      }
      const current = pageInfo ? gitBlob(readFileSync(destination)) : null;
      if (current === wanted) return 'unchanged';
      if (attempt === 0) firstSha = current;
      if (current !== firstSha) throw new Error(`Another publish updated ${slug}. Review it before retrying.`);
      mkdirSync(pagesDirectory, { recursive: true });
      writeFileSync(destination, content);
      git(directory, 'add', '--', pageFile(slug));
      git(directory, 'commit', '-qm', `Publish ${slug}`);
      try {
        git(directory, 'push', 'origin', refspec);
        return 'pushed';
      } catch (error) {
        const tip = git(directory, 'ls-remote', 'origin', ref).split(/\s+/)[0];
        if (!tip || tip === base) throw error;
        return 'retry';
      }
    });
    if (state !== 'retry') return { state, sha: wanted, url: pageUrl(target, slug) };
  }
  throw new Error('The content branch kept changing. Retry the publish.');
}

export function desiredBlob(target, slug) {
  return gitFileSha(target, pageFile(slug));
}

export async function livePage(target, projectId, audience, slug, sha) {
  const url = pageUrl(target, slug);
  const response = await anonymous(url);
  if (audience === 'public') {
    if (!response.ok) return false;
    if (!hasNoindex(response)) {
      throw new Error('The live public page is missing X-Robots-Tag: noindex.');
    }
    return gitBlob(Buffer.from(await response.arrayBuffer())) === sha;
  }
  if (!await authWall(response)) throw new Error('The team page did not require Vercel login.');

  // Confirm the stable domain is serving a production commit with these
  // bytes. The signed-out request alone cannot distinguish a gated 404.
  const hostname = new URL(target.url).hostname;
  const deployment = vercel(target.scope, `/v13/deployments/${hostname}`, { optional: true });
  const commit = deployment?.gitSource?.sha ?? deployment?.meta?.githubCommitSha;
  if (deployment?.readyState !== 'READY' || deployment.projectId !== projectId ||
      deployment.target !== 'production' || !/^[0-9a-f]{40}$/.test(commit ?? '')) return false;
  return gitFileSha(target, pageFile(slug), commit) === sha;
}

export async function waitForPage(target, projectId, audience, slug, sha, seconds) {
  const deadline = Date.now() + seconds * 1_000;
  while (true) {
    if (await livePage(target, projectId, audience, slug, sha)) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await delay(Math.min(5_000, remaining));
  }
}
