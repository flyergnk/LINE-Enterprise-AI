import type {AgentRunRequest} from '@line-agent/contracts';

/**
 * Hermes Agent CLI provider (PLAN.md Hermes integration plan item 2).
 *
 * One Hermes job is a single one-shot `hermes -p <profile> chat` run that streams stream-json events on stdout.
 * Hermes never runs resident: a multi-turn job resumes the stored session with `--resume <session-id>` (the same
 * one-shot + resume model as Codex). The stream-json event parser arrives in stage 2b; this file only builds
 * the command line.
 *
 * Verified against Hermes Agent v0.23.6 (2026-12-10, real CLI):
 * - `-p <profile>` is a global flag: it goes before the `chat` subcommand.
 * - `--format stream-json` implies `--quiet` and cannot be combined with `--tui`.
 * - `-q <query>` and `--query-file <path>` are mutually exclusive; `--query-file -` reads the whole query from
 *   stdin verbatim, so quotes, `$(...)` and backticks survive (the same stdin approach as a Codex run).
 * - `--source tool` keeps app jobs out of the user's session list.
 * - This CLI version has no `--run-budget` option and `--usage-file` is a `-z` oneshot flag (not valid on
 *   `chat`), so neither is emitted here. The wall-clock ceiling belongs to the app-layer runner terminating the
 *   process; a Hermes-side ceiling would be `--max-turns <N>` (reserved extension point below).
 */

/** The dedicated Hermes profile every app job runs. Admins configure it (custom provider, trusted local endpoint). */
export const HERMES_PROFILE='line-enterprise-ai';
/** Session source tag of app jobs: 'tool' keeps them out of the user session list (`hermes chat --help`). */
export const HERMES_SOURCE='tool';
/** A prompt longer than this many characters goes through stdin instead of the command line. */
export const HERMES_INLINE_QUERY_MAX_CHARS=2000;
/** A prompt with a control character, a quote or a backtick goes through stdin: the command line cannot carry them safely. */
const HERMES_STDIN_QUERY_FORCED=/[\x00-\x1f\x7f"'`]/;

export interface HermesArgumentsOptions {
  /** Profile name override. Default `HERMES_PROFILE`; the extension point for a per-job profile. */
  profile?:string;
  /** `--max-turns <N>`: a Hermes-side turn ceiling. Omitted when undefined; the wall-clock ceiling belongs to the runner. */
  maxTurns?:number;
}

/** The one-shot arguments of a Hermes run. The prompt rides the command line (`-q`) or stdin (`--query-file -`). */
export function hermesArguments(request:AgentRunRequest,options:HermesArgumentsOptions={}):string[] {
  const prompt=request.prompt;
  const args=['-p',options.profile??HERMES_PROFILE,'chat'];
  // A multi-turn job resumes the stored session (`--resume <session-id>`); a fresh job has no session id.
  if(request.resumeSessionId!==undefined) args.push('--resume',request.resumeSessionId);
  // A long prompt, a prompt the command line cannot carry, or one that starts with a dash goes through stdin:
  // `--query-file -` reads the whole text from stdin verbatim (the same stdin approach as a Codex run).
  if(HERMES_STDIN_QUERY_FORCED.test(prompt)||prompt.length>HERMES_INLINE_QUERY_MAX_CHARS||prompt.startsWith('-')) args.push('--query-file','-');
  else args.push('-q',prompt);
  args.push('--format','stream-json','--source',HERMES_SOURCE);
  if(options.maxTurns!==undefined) args.push('--max-turns',String(options.maxTurns));
  return args;
}