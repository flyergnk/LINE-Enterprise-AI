import { HERMES_TOOLSET_LIMIT, HERMES_TOOLSET_NAME_PATTERN, type AgentEvent, type AgentRunRequest } from '@line-agent/contracts';
import {asIdentifier,asObject,asText} from './jsonl.js';
import {classifyProviderFailure,providerMessage} from './failure.js';

/**
 * Hermes Agent CLI provider (PLAN.md Hermes integration plan item 2).
 *
 * One Hermes job is a single one-shot `hermes -p <profile> chat` run that streams stream-json events on stdout
 * (parsed by HermesEvents below, the Hermes counterpart of ClaudeEvents and CodexEvents).
 * Hermes never runs resident: a multi-turn job resumes the stored session with `--resume <session-id>` (the same
 * one-shot + resume model as Codex).
 *
 * Verified against Hermes Agent v0.23.6 (2026-12-10, real CLI):
 * - `-p <profile>` is a global flag: it goes before the `chat` subcommand.
 * - `--format stream-json` implies `--quiet` and cannot be combined with `--tui`.
 * - `-q <query>` and `--query-file <path>` are mutually exclusive; `--query-file -` reads the whole query from
 *   stdin verbatim, so quotes, `$(...)` and backticks survive (the same stdin approach as a Codex run).
 * - `--source tool` keeps app jobs out of the user's session list.
 * - `-t <names>` (a comma-separated list) enables only the listed toolsets: a toolset that is not listed does not
 *   exist in the session. An empty value is falsy and falls back to the CLI defaults, so an empty whitelist is never
 *   emitted (stage 6a, the app tool whitelist policy).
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
  /**
   * Stage 6a: the toolset whitelist of the run (`-t <names>`): only the listed toolsets exist in the session.
   * An empty value is falsy on the CLI side and would fall back to its defaults, so an empty list is never emitted;
   * an absent list means "no whitelist" and the CLI defaults apply. Every name is re-validated here: the run request
   * is main-resolved content, but the CLI arguments are the last gate before the process starts.
   */
  toolsets?:string[];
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
  // Stage 6a: the tool whitelist becomes the `-t` hard whitelist. An empty list is never sent: an empty `-t` value is
  // falsy on the CLI side and silently falls back to the default toolsets. One bad name rejects the whole batch.
  if(options.toolsets!==undefined&&options.toolsets.length>0){
    if(options.toolsets.length>HERMES_TOOLSET_LIMIT) throw new Error(`Too many Hermes toolsets: ${options.toolsets.length} exceeds ${HERMES_TOOLSET_LIMIT}`);
    for(const name of options.toolsets){
      if(!HERMES_TOOLSET_NAME_PATTERN.test(name)) throw new Error(`Invalid Hermes toolset name: ${JSON.stringify(name)}`);
    }
    args.push('-t',options.toolsets.join(','));
  }
  if(options.maxTurns!==undefined) args.push('--max-turns',String(options.maxTurns));
  return args;
}

/**
 * Hermes stream-json reader: the Hermes counterpart of ClaudeEvents (claude.ts) and CodexEvents (codex.ts).
 * Same contract: one `accept` call per JSONL line, a line or field of the wrong type is skipped and never fails
 * the job, events after the first terminal event are ignored, and new event types are skipped for forward
 * compatibility. Verified against Hermes Agent v0.23.6 sample streams: `system/init`, `tool_use`, `tool_result`,
 * incremental `text` deltas and exactly one final `result` line (`exit_code`, `text`, `tokens`, and `error` on
 * failure). A run killed before its `result` leaves no terminal event; the runner's exit and timeout paths handle
 * it, and `messageText` carries the partial reply.
 */
export class HermesEvents {
  private terminal=false;
  private sessionSeen=false;
  private assistantText='';
  /** The assistant text written since the last tool call. */
  private stepText='';
  private toolCount=0;
  /** Same meaning as CliTalkAgent `provider_line_has_tool_activity` (any line of the run). */
  hadToolActivity=false;
  /** Same meaning as CliTalkAgent `provider_line_has_effective_output` (any line of the run). */
  hadEffectiveOutput=false;
  /** Every assistant delta so far, trimmed: the timeout path keeps it as the partial reply. */
  get messageText():string {return this.assistantText.trim();}
  pendingFailure():AgentEvent|undefined {return undefined;}
  accept(value:unknown):AgentEvent[] {
    const data=asObject(value);
    if(!data || this.terminal) return [];
    const events:AgentEvent[]=[];
    // The session id rides `system/init` (empty in the v0.23.6 sample) and always the final `result`; reported once.
    const sessionId=asIdentifier(data.session_id);
    if(sessionId!==undefined && !this.sessionSeen) {this.sessionSeen=true;events.push({type:'started',externalSessionId:sessionId});}
    switch(data.type) {
      case 'text': {
        const text=asText(data.text);
        if(text===undefined) break;
        this.assistantText+=text;
        this.stepText+=text;
        if(text.trim()) this.hadEffectiveOutput=true;
        events.push({type:'text_delta',text});
        break;
      }
      case 'tool_use': {
        this.hadToolActivity=true;
        // The text written since the last tool call is one step; it is reported once, before the tool.
        const step=this.stepText.trim();
        this.stepText='';
        if(step) events.push({type:'interim_text',text:step});
        const name=nonBlank(asText(data.name));
        events.push({type:'tool_started',toolName:name===undefined?'使用工具':hermesToolLabel(name),toolUseId:nonBlank(asText(data.tool_call_id)) ?? `tool-${++this.toolCount}`});
        break;
      }
      // A tool result carries no display event, the same granularity as the Claude and Codex parsers.
      case 'tool_result': this.hadToolActivity=true; break;
      case 'result': {
        this.terminal=true;
        const exitCode=typeof data.exit_code==='number'?data.exit_code:0;
        const error=providerMessage(data);
        if(error!==undefined || exitCode!==0) {events.push(classifyProviderFailure('Hermes',error));break;}
        const reply=nonBlank(asText(data.text)) ?? nonBlank(this.assistantText);
        if(reply===undefined) {events.push({type:'failed',code:'NO_ASSISTANT_TEXT',message:'Hermes 沒有回傳任何回覆文字。',retryable:false,detail:'no_assistant_text'});break;}
        const usage=hermesUsage(data.tokens);
        events.push({type:'completed',finalText:reply.trim(),...(usage?{usage}:{})});
        break;
      }
      // Forward compatibility: `system` (init and any future system line) and new CLI event types are skipped.
      default: break;
    }
    return events;
  }
}
const nonBlank=(value:string|undefined)=>value!==undefined && value.trim()?value:undefined;
/** A Hermes tool label in the style of the Claude and Codex status labels. */
function hermesToolLabel(name:string):string {
  switch(name) {
    case 'read_file': return '讀取檔案';
    case 'search_files': case 'glob': case 'grep': return '搜尋中';
    case 'terminal': case 'execute_code': case 'shell': return '執行指令';
    case 'write_file': case 'edit_file': case 'patch': return '編輯檔案';
    case 'web_search': case 'web_extract': return '查詢網路';
    default: return `使用工具：${name}`;
  }
}
/** The token usage of a `result` line: Hermes names the fields `input` and `output`; an invalid value is ignored. */
function hermesUsage(value:unknown):{inputTokens:number;outputTokens:number}|undefined {
  const tokens=asObject(value);
  if(!tokens || !Number.isSafeInteger(tokens.input) || !Number.isSafeInteger(tokens.output) || Number(tokens.input)<0 || Number(tokens.output)<0) return undefined;
  return {inputTokens:Number(tokens.input),outputTokens:Number(tokens.output)};
}