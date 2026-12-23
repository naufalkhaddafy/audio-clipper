import { spawn } from 'node:child_process';

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface ExecOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** Working directory for the spawned binary (used for relative asset paths like ASS subtitles). */
  cwd?: string;
}

/**
 * Executes a binary directly without a shell to prevent command injection
 * and safely handle arbitrary filenames/paths.
 */
export function runBinary(
  command: string,
  args: string[],
  options: ExecOptions = {},
): Promise<ExecResult> {
  const { timeoutMs = 15 * 60 * 1000, maxOutputBytes = 20 * 1024 * 1024 } = options;

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      cwd: options.cwd,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutBytes < maxOutputBytes) {
        stdoutChunks.push(chunk);
        stdoutBytes += chunk.length;
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes < maxOutputBytes) {
        stderrChunks.push(chunk);
        stderrBytes += chunk.length;
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Failed to spawn '${command}': ${err.message}`));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');

      if (timedOut) {
        reject(new Error(`Command '${command}' timed out after ${timeoutMs}ms`));
        return;
      }

      if (code !== 0) {
        const tail = stderr.trim().split('\n').slice(-8).join('\n');
        reject(new Error(`Command '${command}' exited with code ${code}: ${tail}`));
        return;
      }

      resolve({
        stdout,
        stderr,
        exitCode: code ?? 0,
      });
    });
  });
}
