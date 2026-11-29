import { execFile } from 'node:child_process';
import path from 'node:path';
import type { GameCloudRuntimeStatus } from '../../../shared/game-contract.ts';
import type { GameCloudManifest } from '../contract.ts';
import { BACKEND_DIR, ensureIsolatedSupabaseFiles } from '../isolation.ts';

export type CliCommandResult = {
  code: number;
  stdout: string;
  stderr: string;
};

export type SupabaseCliExecutor = {
  runSupabase(args: string[], options?: { cwd?: string; timeoutMs?: number }): Promise<CliCommandResult>;
  checkDocker(): Promise<boolean>;
};

function runProcess(command: string, args: string[], cwd?: string, timeoutMs = 120_000): Promise<CliCommandResult> {
  return new Promise(resolve => {
    execFile(command, args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) {
        resolve({ code: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
        return;
      }
      const code = typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
        ? (err as unknown as { code: number }).code
        : (err as NodeJS.ErrnoException).code === 'ENOENT' ? 127 : 1;
      resolve({
        code,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? '') || err.message,
      });
    });
  });
}

const defaultExecutor: SupabaseCliExecutor = {
  runSupabase: (args, options) => runProcess('supabase', args, options?.cwd, options?.timeoutMs),
  checkDocker: async () => (await runProcess('docker', ['info', '--format', '{{.ServerVersion}}'], undefined, 6_000)).code === 0,
};

let customExecutor: SupabaseCliExecutor | null = null;

export function setSupabaseCliExecutorForTests(executor: SupabaseCliExecutor | null): void {
  customExecutor = executor;
}

function executor(): SupabaseCliExecutor {
  return customExecutor ?? defaultExecutor;
}

export type LocalSupabaseSecrets = {
  apiUrl?: string;
  anonKey?: string;
  serviceRoleKey?: string;
  studioUrl?: string;
};

export async function detectSupabasePrerequisites(): Promise<{
  cliInstalled: boolean;
  dockerRunning: boolean;
  missingPrerequisites: string[];
  setupCommands: string[];
}> {
  const exec = executor();
  const [cliRes, dockerRunning] = await Promise.all([
    exec.runSupabase(['--version'], { timeoutMs: 5_000 }).catch(() => ({ code: 127, stdout: '', stderr: 'not found' })),
    exec.checkDocker().catch(() => false),
  ]);
  const cliInstalled = cliRes.code === 0;
  const missingPrerequisites: string[] = [];
  const setupCommands: string[] = [];
  if (!cliInstalled) {
    missingPrerequisites.push('Supabase CLI');
    setupCommands.push(process.platform === 'darwin' ? 'brew install supabase/tap/supabase' : 'npx supabase --version');
  }
  if (!dockerRunning) {
    missingPrerequisites.push('Docker daemon (OrbStack or Docker Desktop)');
    setupCommands.push(
      process.platform === 'darwin'
        ? 'brew install --cask orbstack && open -a OrbStack'
        : 'Start Docker Engine and verify with `docker info`',
    );
  }
  return { cliInstalled, dockerRunning, missingPrerequisites, setupCommands };
}

function parseSupabaseStatusPayload(raw: string, manifest: GameCloudManifest): LocalSupabaseSecrets {
  const text = raw.trim();
  if (!text) return {};
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text) as Record<string, unknown>;
      return {
        apiUrl: typeof obj.API_URL === 'string' ? obj.API_URL : (typeof obj.api_url === 'string' ? obj.api_url : undefined),
        anonKey: typeof obj.ANON_KEY === 'string' ? obj.ANON_KEY : (typeof obj.anon_key === 'string' ? obj.anon_key : undefined),
        serviceRoleKey: typeof obj.SERVICE_ROLE_KEY === 'string'
          ? obj.SERVICE_ROLE_KEY
          : (typeof obj.service_role_key === 'string' ? obj.service_role_key : undefined),
        studioUrl: typeof obj.STUDIO_URL === 'string'
          ? obj.STUDIO_URL
          : (typeof obj.studio_url === 'string' ? obj.studio_url : undefined),
      };
    } catch {
      // Fall back to line parsing.
    }
  }
  const map: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*[:=]\s*"?([^"\r\n]+)"?\s*$/i.exec(line);
    if (match) map[match[1].toUpperCase()] = match[2].trim();
  }
  return {
    apiUrl: map.API_URL || `http://127.0.0.1:${manifest.ports.api}`,
    anonKey: map.ANON_KEY || map.PUBLISHABLE_KEY,
    serviceRoleKey: map.SERVICE_ROLE_KEY || map.SECRET_KEY,
    studioUrl: map.STUDIO_URL || `http://127.0.0.1:${manifest.ports.studio}`,
  };
}

export async function inspectLocalSupabase(
  gameDir: string,
  manifest: GameCloudManifest,
): Promise<{ status: GameCloudRuntimeStatus; credentials: LocalSupabaseSecrets }> {
  const workdir = path.join(gameDir, BACKEND_DIR);
  const prereq = await detectSupabasePrerequisites();
  const baseStatus: GameCloudRuntimeStatus = {
    state: prereq.missingPrerequisites.length ? 'prerequisites_missing' : 'stopped',
    isolatedWorkdir: `${BACKEND_DIR}/supabase`,
    projectId: manifest.projectSlug,
    ports: {
      api: manifest.ports.api,
      db: manifest.ports.db,
      shadowDb: manifest.ports.shadowDb,
      studio: manifest.ports.studio,
      inbucket: manifest.ports.inbucket,
    },
    cliInstalled: prereq.cliInstalled,
    dockerRunning: prereq.dockerRunning,
    ...(prereq.missingPrerequisites.length ? { missingPrerequisites: prereq.missingPrerequisites } : {}),
    ...(prereq.setupCommands.length ? { setupCommands: prereq.setupCommands } : {}),
  };

  if (prereq.missingPrerequisites.length) {
    return { status: baseStatus, credentials: {} };
  }

  const res = await executor().runSupabase(['--workdir', workdir, 'status', '-o', 'json'], {
    cwd: workdir,
    timeoutMs: 12_000,
  });
  if (res.code !== 0) {
    return {
      status: { ...baseStatus, state: 'stopped' },
      credentials: {},
    };
  }

  const creds = parseSupabaseStatusPayload(res.stdout, manifest);
  if (!creds.apiUrl && !creds.anonKey) {
    return {
      status: { ...baseStatus, state: 'stopped' },
      credentials: {},
    };
  }
  return {
    status: {
      ...baseStatus,
      state: 'running',
      apiUrl: creds.apiUrl || `http://127.0.0.1:${manifest.ports.api}`,
      studioUrl: creds.studioUrl || `http://127.0.0.1:${manifest.ports.studio}`,
    },
    credentials: creds,
  };
}

export async function startLocalSupabase(
  gameDir: string,
  manifest: GameCloudManifest,
): Promise<{ status: GameCloudRuntimeStatus; credentials: LocalSupabaseSecrets }> {
  await ensureIsolatedSupabaseFiles(gameDir, manifest);
  const prereq = await detectSupabasePrerequisites();
  if (prereq.missingPrerequisites.length) {
    return inspectLocalSupabase(gameDir, manifest);
  }
  const workdir = path.join(gameDir, BACKEND_DIR);
  const started = await executor().runSupabase(['--workdir', workdir, 'start'], {
    cwd: workdir,
    timeoutMs: 180_000,
  });
  if (started.code !== 0) {
    const fallback = await inspectLocalSupabase(gameDir, manifest);
    if (fallback.status.state === 'running') return fallback;
    return {
      status: {
        ...fallback.status,
        state: 'error',
        error: (started.stderr || started.stdout || 'Failed to start isolated Supabase stack').slice(0, 300),
      },
      credentials: {},
    };
  }
  return inspectLocalSupabase(gameDir, manifest);
}

export async function stopLocalSupabase(
  gameDir: string,
  manifest: GameCloudManifest,
): Promise<GameCloudRuntimeStatus> {
  const workdir = path.join(gameDir, BACKEND_DIR);
  const prereq = await detectSupabasePrerequisites();
  if (!prereq.cliInstalled) {
    return (await inspectLocalSupabase(gameDir, manifest)).status;
  }
  await executor().runSupabase(['--workdir', workdir, 'stop'], {
    cwd: workdir,
    timeoutMs: 60_000,
  });
  return (await inspectLocalSupabase(gameDir, manifest)).status;
}

export async function resetLocalSupabaseDb(
  gameDir: string,
  manifest: GameCloudManifest,
): Promise<GameCloudRuntimeStatus> {
  await ensureIsolatedSupabaseFiles(gameDir, manifest);
  const workdir = path.join(gameDir, BACKEND_DIR);
  const current = await inspectLocalSupabase(gameDir, manifest);
  if (current.status.state !== 'running') {
    return current.status;
  }
  const reset = await executor().runSupabase(['--workdir', workdir, 'db', 'reset'], {
    cwd: workdir,
    timeoutMs: 120_000,
  });
  if (reset.code !== 0) {
    return {
      ...current.status,
      state: 'error',
      error: (reset.stderr || reset.stdout || 'Database reset failed').slice(0, 300),
    };
  }
  return (await inspectLocalSupabase(gameDir, manifest)).status;
}
