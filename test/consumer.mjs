// Installs the built package in new projects, with the oldest and the latest supported dependencies
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const PROJECTS = [
  { express: '4', zod: '4.0.0' },
  { express: '5', zod: '4' },
];
const root = path.resolve(import.meta.dirname, '..');
const run = promisify(execFile);

async function check(folder, tarball, { express, zod }) {
  const cwd = path.join(folder, `express-${express}`);
  await mkdir(cwd);
  await writeFile(path.join(cwd, 'package.json'), '{ "type": "module", "private": true }');
  await copyFile(path.join(root, 'test/consumer/index.ts'), path.join(cwd, 'index.ts'));
  const packages = [
    `express@${express}`,
    `@types/express@${express}`,
    `zod@${zod}`,
    '@types/node@22',
    'typescript@5.9',
  ];
  await run(
    'npm',
    ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball, ...packages],
    {
      cwd,
    },
  );
  const options = ['--strict', '--module', 'nodenext', '--target', 'es2022', '--outDir', 'out'];
  await run('npx', ['tsc', ...options, 'index.ts'], { cwd });
  await run('node', ['out/index.js'], { cwd });
  console.log(`OK with Express ${express} and Zod ${zod}`);
}

const folder = await mkdtemp(path.join(tmpdir(), 'express-zod-validations-'));
try {
  const { stdout } = await run(
    'npm',
    ['pack', '--json', '--ignore-scripts', '--pack-destination', folder],
    { cwd: root },
  );
  const [{ filename }] = Object.values(JSON.parse(stdout));
  await Promise.all(PROJECTS.map((project) => check(folder, path.join(folder, filename), project)));
} catch (error) {
  console.error(error.stdout || error);
  process.exitCode = 1;
} finally {
  await rm(folder, { recursive: true, force: true });
}
