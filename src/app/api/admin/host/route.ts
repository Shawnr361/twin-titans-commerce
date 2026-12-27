import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { UnauthorizedError, requireAdmin } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * What is actually installed on the host, read from the running worker.
 *
 * WHY THIS EXISTS
 * ---------------
 * A deploy ships `.next` and nothing else — node_modules on the host was
 * installed once and has been frozen ever since. So the version of Next in
 * this repo says nothing about the version serving the store, and the server
 * runtime is the half that matters: App Router resolves React Server
 * Components out of `next/dist/compiled/`, so the host's copy of Next decides
 * which RSC code runs, not the copy the build was made with.
 *
 * That gap became urgent with CVE-2025-55182 ("React2Shell"), a pre-auth RCE
 * in RSC payload handling that is on CISA's exploited list. Answering "is the
 * live site patched?" meant a human reading a file over DirectAdmin, which is
 * exactly the kind of question that should not need a human.
 *
 * WRITES NOTHING, AND FORKS NOTHING
 * ---------------------------------
 * Every answer here comes from reading files already on disk. It never shells
 * out: on this host an external binary needs a free LVE process slot, and
 * spending one to ask a question is how the store goes down.
 *
 * It returns versions and directory names only. No file contents, no
 * environment, nothing from .env — an admin route is not a file browser.
 */

/** Packages whose version decides whether the RSC flaw is present. */
const WATCHED = ['next', 'react', 'react-dom', 'react-server-dom-webpack'] as const;

function readVersion(packageDir: string): string | null {
  try {
    const raw = readFileSync(path.join(packageDir, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    return null;
  }
}

/**
 * Where the running process would find a package.
 *
 * require.resolve is the honest answer — it walks the same lookup the server
 * itself does — but it throws for a package with no main entry point, which is
 * most of them when asked for package.json. So it is tried and then fallen
 * back to a plain path under the app, which is where a flat npm install puts
 * things anyway.
 */
function installedVersion(appRoot: string, name: string): string | null {
  const direct = readVersion(path.join(appRoot, 'node_modules', name));
  if (direct) return direct;
  // Next vendors its own React copies; this is the one that serves RSC.
  return readVersion(path.join(appRoot, 'node_modules', 'next', 'node_modules', name));
}

/** The declared range, which is what a dependency scanner reads. */
function declaredRange(appRoot: string, name: string): string | null {
  try {
    const raw = readFileSync(path.join(appRoot, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return parsed.dependencies?.[name] ?? parsed.devDependencies?.[name] ?? null;
  } catch {
    return null;
  }
}

/**
 * Every tree in the home directory that looks like a copy of this app.
 *
 * The abuse report counted two: the live app and the deploy checkout the
 * deploy script pulls into. An old backup nobody remembers is the thing worth
 * finding here, so this lists candidates and leaves the judgement to a human
 * rather than guessing which are disposable.
 */
function appCopies(home: string) {
  let entries: string[];
  try {
    entries = readdirSync(home, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .slice(0, 100);
  } catch {
    return [];
  }

  const copies: Array<Record<string, unknown>> = [];
  for (const name of entries) {
    const dir = path.join(home, name);
    const declared = declaredRange(dir, 'next');
    const installed = installedVersion(dir, 'next');
    if (!declared && !installed) continue;

    let modified: string | null = null;
    try {
      modified = statSync(dir).mtime.toISOString();
    } catch {
      modified = null;
    }

    copies.push({
      dir: name,
      declaresNext: declared,
      installedNext: installed,
      hasBuild: (() => {
        try {
          return readFileSync(path.join(dir, '.next', 'BUILD_ID'), 'utf8').trim() || null;
        } catch {
          return null;
        }
      })(),
      modified,
    });
  }
  return copies;
}

export async function GET() {
  try {
    await requireAdmin();
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return NextResponse.json({ error: 'Not signed in.' }, { status: 401 });
    }
    throw err;
  }

  const appRoot = process.cwd();
  const home = homedir();

  const installed: Record<string, string | null> = {};
  const declared: Record<string, string | null> = {};
  for (const name of WATCHED) {
    installed[name] = installedVersion(appRoot, name);
    declared[name] = declaredRange(appRoot, name);
  }

  return NextResponse.json({
    node: process.version,
    appRoot,
    buildId: (() => {
      try {
        return readFileSync(path.join(appRoot, '.next', 'BUILD_ID'), 'utf8').trim();
      } catch {
        return null;
      }
    })(),
    installed,
    declared,
    copies: appCopies(home),
  });
}
