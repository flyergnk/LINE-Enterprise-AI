import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {mkdir, realpath, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import type {AgentEvent, AgentRunRequest, AgentToolPolicy} from '@line-agent/contracts';
import {AgentCliBridge} from './index.js';
import {HERMES_INLINE_QUERY_MAX_CHARS, HERMES_PROFILE, hermesArguments} from './hermes.js';
import {WindowsExecutableResolver} from './executable-resolver.js';
import type {ProcessRunner, ProcessSpec, RunningProcess} from './process-runner.js';
import {cleanup, fixtures, temporaryDirectory} from './test-support.js';

let root:string;
beforeEach(async()=>{ root=await temporaryDirectory(); });
afterEach(async()=>{ await cleanup(root); });

const tools:AgentToolPolicy={localTools:true,fileRead:true,fileWrite:true,linkedReadDirs:[],projectDirs:[],workspaceRootDir:null,level:'workspace_write',webTools:false,interactiveApproval:false};
const hermesRequest=(workspacePath:string, extra:Partial<AgentRunRequest>={}):AgentRunRequest => ({
  jobId:'job-hermes',provider:'hermes',prompt:'Hello',workspacePath,tools,source:{type:'ui',requestId:'req-hermes'},...extra,
});
async function collect(events:AsyncIterable<AgentEvent>) { const results:AgentEvent[]=[]; for await(const event of events) results.push(event); return results; }
/** A fake CLI child that writes the given stdout lines and exits with `code`. */
function fakeChild(lines:string[],code=0):RunningProcess {
  const encoder=new TextEncoder();
  return {
    stdout:(async function*(){for(const line of lines) yield encoder.encode(line+'\n');})(),
    stderr:(async function*(){})(),
    exited:Promise.resolve({code,signal:null}),
    cancel:async()=>undefined,
  };
}

describe('hermesArguments',()=>{
  it('builds the one-shot arguments of a fresh job',()=>{
    // The profile is the fixed dedicated constant; the job runs it with `-p` before the `chat` subcommand.
    expect(HERMES_PROFILE).toBe('line-enterprise-ai');
    expect(hermesArguments(hermesRequest(root))).toEqual(['-p','line-enterprise-ai','chat','-q','Hello','--format','stream-json','--source','tool']);
  });
  it('resumes a stored session with --resume',()=>{
    const session='local-8afb65d5898314a57f77c0716f2c5cfc4b48496d18c0f43e1b6c9c48cb4894c8';
    expect(hermesArguments(hermesRequest(root,{resumeSessionId:session}))).toEqual(['-p','line-enterprise-ai','chat','--resume',session,'-q','Hello','--format','stream-json','--source','tool']);
  });
  it('passes a long prompt through stdin',()=>{
    const args=hermesArguments(hermesRequest(root,{prompt:'x'.repeat(HERMES_INLINE_QUERY_MAX_CHARS+1)}));
    expect(args).toContain('--query-file');expect(args).not.toContain('-q');
  });
  it.each([
    ['a newline','第一行\n第二行'],
    ['a double quote','say "hi"'],
    ['a backtick','run `ls`'],
    ['a leading dash','-hello'],
  ])('passes a prompt with %s through stdin',(_label,prompt)=>{
    const args=hermesArguments(hermesRequest(root,{prompt}));
    expect(args).toContain('--query-file');expect(args).not.toContain('-q');
  });
  it('honours the reserved extension points',()=>{
    const args=hermesArguments(hermesRequest(root),{profile:'other-profile',maxTurns:5});
    expect(args.slice(0,3)).toEqual(['-p','other-profile','chat']);
    expect(args.slice(-2)).toEqual(['--max-turns','5']);
  });
});

describe('Hermes executable resolution',()=>{
  const stubRunner=(stdout:string,code=0):ProcessRunner=>({start:()=>({
    stdout:(async function*(){yield Buffer.from(stdout);})(),stderr:(async function*(){})(),exited:Promise.resolve({code,signal:null}),cancel:async()=>undefined,
  })});
  // The real `hermes --version` banner of v0.23.6.
  const BANNER='Hermes Agent v0.23.6+3360.g13c2475 (2026.9.24) · stable · local 13c2475a8ca6';
  it('finds hermes.exe in %LOCALAPPDATA%\\hermes\\bin and returns null when it is missing',async()=>{
    const environment={LOCALAPPDATA:root,PATH:''} as NodeJS.ProcessEnv;
    const missing=new WindowsExecutableResolver({runner:stubRunner(BANNER),environment});
    expect(await missing.resolve('hermes')).toBeNull();
    await mkdir(join(root,'hermes','bin'),{recursive:true});
    await writeFile(join(root,'hermes','bin','hermes.exe'),Buffer.from('MZ-fake'));
    const found=await new WindowsExecutableResolver({runner:stubRunner(BANNER),environment}).resolve('hermes');
    expect(found).toMatchObject({prefixArgs:[],version:'0.23.6',kind:'native'});
    expect(found?.file.toLowerCase()).toBe(join(root,'hermes','bin','hermes.exe').toLowerCase());
  });
  it('treats a failing --version as not installed',async()=>{
    await mkdir(join(root,'hermes','bin'),{recursive:true});
    await writeFile(join(root,'hermes','bin','hermes.exe'),Buffer.from('MZ-fake'));
    expect(await new WindowsExecutableResolver({runner:stubRunner('',1),environment:{LOCALAPPDATA:root,PATH:''} as NodeJS.ProcessEnv}).resolve('hermes')).toBeNull();
  });
  it('treats a file without the Hermes banner as not installed',async()=>{
    await mkdir(join(root,'hermes','bin'),{recursive:true});
    await writeFile(join(root,'hermes','bin','hermes.exe'),Buffer.from('MZ-fake'));
    expect(await new WindowsExecutableResolver({runner:stubRunner('codex-cli 0.144.5'),environment:{LOCALAPPDATA:root,PATH:''} as NodeJS.ProcessEnv}).resolve('hermes')).toBeNull();
  });
});

describe('Hermes bridge launch',()=>{
  it('launches the one-shot Hermes run with the job prompt on stdin',async()=>{
    let specification:ProcessSpec|undefined;
    // The simulated stream-json lines of the echo scenario (the real schema arrives with the stage 2b parser).
    const lines=[
      JSON.stringify({type:'system',subtype:'init',model:'synthetic',session_id:'',timestamp:1}),
      JSON.stringify({type:'tool_use',name:'fake_tool',tool_call_id:'call_fake_1',input:{echo:'Hello'},timestamp:2}),
      JSON.stringify({type:'tool_result',name:'fake_tool',tool_call_id:'call_fake_1',output:'ok',duration_ms:1,is_error:false,timestamp:3}),
      JSON.stringify({type:'text',text:'合成回覆',timestamp:4}),
      JSON.stringify({type:'result',session_id:'local-8afb65d5898314a57f77c0716f2c5cfc4b48496d18c0f43e1b6c9c48cb4894c8',exit_code:0,text:'{}',tokens:{input:1,output:2,total:3,cache_read:0,cache_write:0},duration_ms:5,timestamp:6}),
    ];
    const instance=new AgentCliBridge({enabled:true,workspaceRoots:[root],
      resolver:{resolve:async()=>({file:process.execPath,prefixArgs:[join(fixtures,'hermes-cli.cjs'),'echo'],version:'0.23.6',kind:'native'})},
      runner:{start(spec){specification=spec;return fakeChild(lines);}}});
    const events=await collect(instance.run(hermesRequest(root)));
    expect(specification?.args).toEqual([join(fixtures,'hermes-cli.cjs'),'echo','-p',HERMES_PROFILE,'chat','-q','Hello','--format','stream-json','--source','tool']);
    expect(specification?.input).toBe('Hello');
    expect(specification?.cwd).toBe(await realpath(root));
    // Until stage 2b the Claude parser is the fallback; a successful run still ends in a completed event.
    expect(events.at(-1)?.type).toBe('completed');
    await instance.shutdown();
  });
  it('fails with NOT_INSTALLED when the resolver finds no Hermes executable',async()=>{
    const instance=new AgentCliBridge({enabled:true,workspaceRoots:[root],
      resolver:{resolve:async()=>null},
      runner:{start(){throw new Error('unexpected launch');}}});
    const events=await collect(instance.run(hermesRequest(root)));
    expect(events.at(-1)).toMatchObject({type:'failed',code:'NOT_INSTALLED'});
    await instance.shutdown();
  });
  it('keeps a Hermes job out of the resident path',async()=>{
    const instance=new AgentCliBridge({enabled:true,workspaceRoots:[root],
      resolver:{resolve:async()=>({file:'C:\\hermes\\hermes.exe',prefixArgs:[],version:'0.23.6',kind:'native'})},
      runner:{start(){throw new Error('unexpected launch');}}});
    const turn={key:'job-hermes',mcpEndpoint:null,bindMcp:()=>null,timeoutMs:1000,stallMs:0};
    const events=await collect(instance.runResident(hermesRequest(root),turn));
    expect(events.at(-1)).toMatchObject({type:'failed',code:'INVALID_REQUEST'});
    await instance.shutdown();
  });
});

describe('hermes-cli fixture',()=>{
  it('answers --version with the Hermes banner',()=>{
    const result=spawnSync(process.execPath,[join(fixtures,'hermes-cli.cjs'),'--version'],{encoding:'utf8'});
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Hermes Agent v\d+\.\d+\.\d+/);
  });
  it('streams the simulated stream-json schema on echo',()=>{
    const result=spawnSync(process.execPath,[join(fixtures,'hermes-cli.cjs'),'echo'],{input:'Hello\n',encoding:'utf8'});
    expect(result.status).toBe(0);
    const events=result.stdout.split('\n').filter(Boolean).map(line=>JSON.parse(line) as Record<string,unknown>);
    expect(events[0]).toMatchObject({type:'system',subtype:'init'});
    expect(events[1]).toMatchObject({type:'tool_use',name:'fake_tool'});
    expect(events[2]).toMatchObject({type:'tool_result',is_error:false});
    expect(events[3]).toMatchObject({type:'text'});
    const last=events.at(-1) as {session_id?:string;text?:string;exit_code?:number};
    expect(last).toMatchObject({type:'result',exit_code:0});
    // The real session id shape is `local-<64 hex>`; `--resume` names one of these.
    expect(last.session_id).toMatch(/^local-[0-9a-f]{64}$/);
    const payload=JSON.parse(last.text ?? '{}') as {args:string[];input:string};
    expect(payload.input).toBe('Hello\n');
    expect(payload.args).toEqual([]);
  });
  it('writes a failed result event on fail',()=>{
    const result=spawnSync(process.execPath,[join(fixtures,'hermes-cli.cjs'),'fail'],{input:'',encoding:'utf8'});
    expect(result.status).toBe(1);
    const last=JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}') as {type?:string;exit_code?:number;error?:string};
    expect(last).toMatchObject({type:'result',exit_code:1});
    expect(last.error).toBe('synthetic failure');
  });
});