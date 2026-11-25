/**
 * AI assistant: rewrites part of a LaTeX file following the author's instruction (tidy the
 * formatting, turn notes into LaTeX, fix compile errors, translate...).
 *
 * Each request runs omp once in print mode with every tool, extension, skill and context file
 * turned off: the model sees only what it is sent and can only answer with text, which the author
 * reviews as a diff before anything in the document changes. Which model answers, and with whose
 * credentials, is up to omp: `omp login`, or a provider key in the environment, plus AI_MODEL.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { AI_AGENT, AI_MODEL, AI_THINKING, AI_TIMEOUT_MS } from './config.js';

const execFileAsync = promisify(execFile);

/** Largest piece of source sent in one request (about 40k tokens). */
export const AI_MAX_CHARS = 150_000;
/** Requests running at once on the server; each person gets one at a time. */
const MAX_RUNNING = 3;
/** AI_MODEL may list several models: when one fails before answering (busy, rate limited...), the next one is tried. */
const MODELS = AI_MODEL.split(',').map((m) => m.trim()).filter(Boolean);
/** With another model left to try, give up on one that has not started answering after this long. */
const FIRST_OUTPUT_MS = 90_000;

export interface AssistRequest {
  instruction: string;
  file: string;
  text: string;
  /** Lines of the file the text covers; null when it is the whole file. */
  lines: { from: number; to: number; total: number } | null;
  /** The main file's preamble, so the model knows the document class and packages. */
  preamble: { file: string; text: string } | null;
  /** Errors from the last compile in this part of the file. */
  errors: { line: number | null; message: string }[];
}

export type AssistEvent =
  | { type: 'thinking' }
  /** The previous model failed before answering; this one is tried next. */
  | { type: 'fallback'; model: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; text: string; note: string; model: string | null }
  | { type: 'error'; message: string };

const SYSTEM_PROMPT = `You are the writing assistant in Latism, a collaborative LaTeX editor. The author sends you a piece of a LaTeX project (some lines of a file, or a whole file) and an instruction. You return the piece with the instruction applied. It replaces the original in the editor once the author has reviewed the difference.

- Change only what the instruction asks for, and keep everything else as it is: the wording, the language, comments, \\label and \\cite keys.
- Return the whole piece, including the lines that do not change. Never use Markdown code fences.
- The result must compile with the document class and packages already loaded. Load another package only if the piece contains the preamble; otherwise keep to what is loaded and say in your note what to add.
- Reply in this form, with nothing before <latex>:
<latex>
the new version of the piece
</latex>
Then one or two short sentences, in the author's language, saying what you changed, or why nothing needed to change.`;

function buildPrompt(req: AssistRequest): string {
  const where = req.lines
    ? `lines ${req.lines.from}-${req.lines.to} of ${req.lines.total} in ${req.file}`
    : `the whole file ${req.file}`;
  const parts = [`Instruction: ${req.instruction.trim()}`, '', `The piece: ${where}.`];
  if (req.errors.length) {
    parts.push('', 'Errors from the last compile in this piece:');
    for (const e of req.errors) parts.push(`- ${e.line !== null ? `line ${e.line}: ` : ''}${e.message}`);
  }
  if (req.preamble) {
    parts.push(
      '',
      `Preamble of the main file (${req.preamble.file}), for reference only; do not return it:`,
      '<preamble>',
      req.preamble.text,
      '</preamble>',
    );
  }
  parts.push('', '<latex>', req.text, '</latex>');
  return parts.join('\n');
}

/** The part of a main file before \begin{document}, or null if it is not a main file. */
export function preambleOf(source: string): string | null {
  if (!/\\documentclass/.test(source)) return null;
  const end = source.indexOf('\\begin{document}');
  return (end === -1 ? source : source.slice(0, end)).trim().slice(0, 12_000);
}

/** Splits "<latex>…</latex> note" into the new text and the note. */
export function parseReply(reply: string): { text: string; note: string } | null {
  const r = reply.replace(/\r\n/g, '\n');
  const start = r.indexOf('<latex>');
  const end = r.lastIndexOf('</latex>');
  let text: string;
  let note: string;
  if (start !== -1 && end > start) {
    text = r.slice(start + '<latex>'.length, end).replace(/^\n/, '').replace(/\n$/, '');
    note = (r.slice(0, start) + r.slice(end + '</latex>'.length)).trim();
  } else {
    // Some models still answer with a fenced block.
    const fence = /```[\w-]*\n([\s\S]*?)\n```/.exec(r);
    if (!fence) return null;
    text = fence[1];
    note = r.replace(fence[0], '').trim();
  }
  const inner = /^```[\w-]*\n([\s\S]*)\n```$/.exec(text);
  return { text: inner ? inner[1] : text, note };
}

/** Keeps the original's final line break (or its absence): models often add or drop it. */
function sameEnding(original: string, text: string): string {
  const stripped = text.replace(/\n+$/, '');
  const ending = /\n+$/.exec(original)?.[0] ?? '';
  return stripped + ending;
}

/** Turns what omp or the provider said into something the author can act on. */
function explain(raw: string): string {
  const text = raw.replace(/\s*raw-http-request=\S+/g, '').trim();
  if (/No default model selected|No API key|API key not valid|API_KEY_INVALID|invalid.{0,20}key|\b401\b/i.test(text)) {
    return 'The assistant has no working model sign-in. On the server, set GEMINI_API_KEY in /etc/latism/latism.env (or run "omp login") and restart Latism.';
  }
  if (/\b429\b|quota|rate.?limit|RESOURCE_EXHAUSTED|too many requests/i.test(text)) {
    return 'The model is over its rate limit or free quota. Wait a minute and try again.';
  }
  const first = text.split('\n').find((l) => l.trim()) ?? '';
  return first.length > 300 ? `${first.slice(0, 300)}…` : first || 'The assistant stopped without saying why.';
}

let agentVersion: Promise<string | null> | null = null;

/** "omp/19.1.1" when the assistant can run, null when it is turned off or omp is missing. */
export function assistantVersion(): Promise<string | null> {
  agentVersion ??=
    !AI_AGENT || AI_AGENT === 'off'
      ? Promise.resolve(null)
      : execFileAsync(AI_AGENT, ['--version'], { timeout: 20_000, windowsHide: true }).then(
          ({ stdout }) => stdout.trim() || AI_AGENT,
          () => null,
        );
  return agentVersion;
}

const running = new Set<string>();

/** Why `who` cannot start a request right now, or null. */
export function assistantBusy(who: string): string | null {
  if (running.has(who)) return 'The assistant is still working on your previous request';
  if (running.size >= MAX_RUNNING) return 'The assistant is busy with other requests, try again in a moment';
  return null;
}

/** Synchronously checks capacity and reserves `who` before any async preamble/disk I/O. */
export function acquireAssistant(who: string): string | null {
  const busy = assistantBusy(who);
  if (busy) return busy;
  running.add(who);
  return null;
}

export function releaseAssistant(who: string): void {
  running.delete(who);
}

interface OmpMessage {
  role?: string;
  content?: { type: string; text?: string }[];
  model?: string;
  stopReason?: string;
  errorMessage?: string;
}

const textOf = (m: OmpMessage) => (m.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');

/**
 * Runs one request and reports its progress; resolves once omp has exited. Never throws: failures
 * arrive as an `error` event. `signal` stops it (the dialog was closed or the connection dropped).
 */
export async function runAssistant(
  who: string,
  req: AssistRequest,
  onEvent: (e: AssistEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  running.add(who);
  let dir: string | null = null;
  try {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'latism-ai-'));
    // omp's own retries wait minutes on an overloaded model; moving on to the next model is quicker.
    const config = path.join(dir, 'config.yml');
    await fs.writeFile(config, 'retry:\n  enabled: false\n');
    const models = MODELS.length ? MODELS : ['']; // '': omp's default model
    for (let i = 0; i < models.length; i++) {
      const next = models[i + 1];
      const failure = await runOmp(dir, config, req, models[i], next !== undefined, onEvent, signal);
      if (failure === null || signal.aborted) return;
      if (next === undefined) return onEvent({ type: 'error', message: explain(failure) });
      console.log(`[ai] ${models[i]} failed before answering (${failure.split('\n')[0].slice(0, 160)}), trying ${next}`);
      onEvent({ type: 'fallback', model: next });
    }
  } catch (err) {
    onEvent({ type: 'error', message: `The assistant could not start: ${(err as Error).message}` });
  } finally {
    running.delete(who);
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * One attempt with one model. Resolves to null once it has reported how it ended (done, or an error
 * after it started answering), or to the reason it failed before answering, so another model can try.
 */
function runOmp(
  cwd: string,
  config: string,
  req: AssistRequest,
  model: string,
  canFallBack: boolean,
  onEvent: (e: AssistEvent) => void,
  signal: AbortSignal,
): Promise<string | null> {
  const args = [
    '-p', '--mode=json', '--no-session', '--no-tools', '--no-extensions', '--no-skills', '--no-rules',
    '--no-context-files', '--no-lsp', '--no-title', `--config=${config}`, `--system-prompt=${SYSTEM_PROMPT}`,
    `--max-time=${Math.ceil(AI_TIMEOUT_MS / 1000)}`,
  ];
  if (model) args.push(`--model=${model}`);
  if (AI_THINKING) args.push(`--thinking=${AI_THINKING}`);
  // omp puts what it reads on stdin (the request) before this message.
  args.push('Apply the instruction to the piece above and reply in the required form.');

  return new Promise((resolve) => {
    // A temporary, empty working directory: nothing of the server or the project is in reach.
    const child = spawn(AI_AGENT, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let finished = false;
    let timedOut = false;
    let silent = false;
    let buffer = '';
    let plain = ''; // output that is not an event, e.g. "No default model selected"
    let stderr = '';
    let streamed = '';
    let thinking = false;
    let final: OmpMessage | null = null;

    const finish = (event: AssistEvent | null, failure: string | null = null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(firstOutput);
      signal.removeEventListener('abort', stop);
      if (event && !signal.aborted) onEvent(event);
      resolve(failure);
    };
    const stop = () => child.kill();
    signal.addEventListener('abort', stop);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, AI_TIMEOUT_MS + 15_000);
    const firstOutput = canFallBack
      ? setTimeout(() => {
          silent = true;
          child.kill();
        }, FIRST_OUTPUT_MS)
      : undefined;

    const handleLine = (line: string) => {
      let ev: { type?: string; message?: OmpMessage; assistantMessageEvent?: { type?: string; delta?: unknown } };
      try {
        ev = JSON.parse(line);
      } catch {
        if (plain.length < 4000) plain += `${line}\n`;
        return;
      }
      if (ev.type === 'message_update') {
        clearTimeout(firstOutput);
        const sub = ev.assistantMessageEvent ?? {};
        if (!thinking && sub.type?.startsWith('thinking')) {
          thinking = true;
          onEvent({ type: 'thinking' });
        }
        let next = ev.message?.role === 'assistant' ? textOf(ev.message) : null;
        if (next === null && sub.type === 'text_delta' && typeof sub.delta === 'string') next = streamed + sub.delta;
        if (next !== null && next.length > streamed.length && next.startsWith(streamed)) {
          onEvent({ type: 'delta', text: next.slice(streamed.length) });
          streamed = next;
        }
      } else if (ev.type === 'message_end' && ev.message?.role === 'assistant') {
        final = ev.message;
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) handleLine(line);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d: string) => {
      if (stderr.length < 8000) stderr += d;
    });
    child.stdin.on('error', () => {}); // omp may exit before reading everything
    child.stdin.end(buildPrompt(req));

    child.on('error', (err) => finish({ type: 'error', message: `Could not run ${AI_AGENT}: ${err.message}` }));
    child.on('close', (code) => {
      if (buffer.trim()) handleLine(buffer.trim());
      const answer = final as OmpMessage | null;
      if (timedOut) {
        return finish({ type: 'error', message: `The assistant took longer than ${Math.round(AI_TIMEOUT_MS / 60_000)} minutes. Try a smaller part of the file.` });
      }
      // Nothing written yet: let the caller try another model.
      if (!streamed && (silent || !answer || answer.stopReason === 'error' || answer.errorMessage)) {
        const reason = silent
          ? `no answer after ${FIRST_OUTPUT_MS / 1000} s`
          : (answer?.errorMessage ?? (plain || stderr || `omp exited with code ${code}`));
        return finish(null, reason);
      }
      if (!answer) return finish({ type: 'error', message: explain(plain || stderr || `omp exited with code ${code}`) });
      if (answer.stopReason === 'error' || answer.errorMessage) {
        return finish({ type: 'error', message: explain(answer.errorMessage ?? 'unknown error') });
      }
      if (answer.stopReason === 'length') {
        return finish({ type: 'error', message: 'The answer was cut off before the end. Select a smaller part of the file and try again.' });
      }
      const reply = parseReply(textOf(answer));
      if (!reply) return finish({ type: 'error', message: 'The assistant did not answer in the expected form. Try again.' });
      finish({ type: 'done', text: sameEnding(req.text, reply.text), note: reply.note, model: answer.model ?? null });
    });
  });
}
