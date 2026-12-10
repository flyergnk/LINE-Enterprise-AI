import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {mkdir, realpath, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import type {AgentEvent, AgentRunRequest, AgentToolPolicy} from '@line-agent/contracts';
import {AgentCliBridge} from './index.js';
import {HERMES_INLINE_QUERY_MAX_CHARS, HERMES_PROFILE, hermesArguments, HermesEvents} from './hermes.js';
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
  // Stage 6a: the app tool whitelist policy becomes the CLI `-t` hard whitelist: only the listed toolsets exist in
  // the session. An empty value is falsy on the CLI side and would fall back to its defaults, so it is never emitted.
  it('appends the toolset whitelist as -t',()=>{
    const args=hermesArguments(hermesRequest(root),{toolsets:['code_execution','todo','clarify']});
    expect(args).toEqual(['-p','line-enterprise-ai','chat','-q','Hello','--format','stream-json','--source','tool','-t','code_execution,todo,clarify']);
  });
  it('accepts an mcp- toolset name and the longest valid name',()=>{
    const name=`a${'b'.repeat(63)}`;// 64 characters: the longest name the pattern allows
    const args=hermesArguments(hermesRequest(root),{toolsets:['terminal','mcp-agri_data',name]});
    expect(args.at(-2)).toBe('-t');
    expect(args.at(-1)).toBe(['terminal','mcp-agri_data',name].join(','));
  });
  it('sends no -t flag when the toolset list is absent or empty',()=>{
    expect(hermesArguments(hermesRequest(root),{})).not.toContain('-t');
    expect(hermesArguments(hermesRequest(root),{toolsets:[]})).not.toContain('-t');
    expect(hermesArguments(hermesRequest(root))).not.toContain('-t');
  });
  it.each([
    ['an uppercase name','Terminal'],
    ['a leading digit','1terminal'],
    ['a dot','tool.name'],
    ['a space','tool name'],
    ['an empty name',''],
    ['a name over 64 characters','a'.repeat(65)],
  ])('rejects the whole batch for %s',(_label,name)=>{
    expect(()=>hermesArguments(hermesRequest(root),{toolsets:['terminal',name]})).toThrow(/Invalid Hermes toolset name/);
  });
  it('rejects a whitelist over the name limit',()=>{
    const toolsets=Array.from({length:25},(_unused,index)=>`tool_${index}`);
    expect(()=>hermesArguments(hermesRequest(root),{toolsets})).toThrow(/exceeds 24/);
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
    // The simulated stream-json lines of the echo scenario (the real v0.23.6 schema).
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
    // The Hermes parser reports the tools, the text deltas, the session of the final result and the completed event.
    expect(events.map(event=>event.type)).toEqual(['tool_started','text_delta','started','completed']);
    expect(events[0]).toMatchObject({type:'tool_started',toolName:'使用工具：fake_tool',toolUseId:'call_fake_1'});
    expect(events[2]).toMatchObject({type:'started',externalSessionId:'local-8afb65d5898314a57f77c0716f2c5cfc4b48496d18c0f43e1b6c9c48cb4894c8'});
    expect(events[3]).toMatchObject({type:'completed',finalText:'{}',usage:{inputTokens:1,outputTokens:2}});
    await instance.shutdown();
  });
  it('reassembles events split across stdout chunks',async()=>{
    // One result line split in two chunks, cut inside a multi-byte character.
    const line=Buffer.from(JSON.stringify({type:'result',session_id:'local-8afb65d5898314a57f77c0716f2c5cfc4b48496d18c0f43e1b6c9c48cb4894c8',exit_code:0,text:'前半後半',timestamp:1})+'\n');
    const cut=line.indexOf(Buffer.from('前','utf8'))+1;
    const instance=new AgentCliBridge({enabled:true,workspaceRoots:[root],
      resolver:{resolve:async()=>({file:process.execPath,prefixArgs:[],version:'0.23.6',kind:'native'})},
      runner:{start(){return {stdout:(async function*(){yield line.subarray(0,cut);yield line.subarray(cut);})(),stderr:(async function*(){})(),exited:Promise.resolve({code:0,signal:null}),cancel:async()=>undefined};}}});
    const events=await collect(instance.run(hermesRequest(root)));
    expect(events.at(-1)).toMatchObject({type:'completed',finalText:'前半後半'});
    await instance.shutdown();
  });
  it('reports MISSING_TERMINAL when the stream ends without a result',async()=>{
    const lines=[JSON.stringify({type:'system',subtype:'init',model:'synthetic',session_id:'',timestamp:1}),JSON.stringify({type:'text',text:'合成中斷回覆',timestamp:2})];
    const instance=new AgentCliBridge({enabled:true,workspaceRoots:[root],
      resolver:{resolve:async()=>({file:process.execPath,prefixArgs:[],version:'0.23.6',kind:'native'})},
      runner:{start(){return fakeChild(lines,0);}}});
    const events=await collect(instance.run(hermesRequest(root)));
    expect(events.map(event=>event.type)).toEqual(['text_delta','failed']);
    expect(events.at(-1)).toMatchObject({type:'failed',code:'MISSING_TERMINAL',hadToolActivity:false,hadEffectiveOutput:true});
    await instance.shutdown();
  });
  it('reports CLI_EXIT when the run is killed without a result',async()=>{
    const lines=[JSON.stringify({type:'system',subtype:'init',model:'synthetic',session_id:'',timestamp:1}),JSON.stringify({type:'text',text:'合成中斷回覆',timestamp:2})];
    const instance=new AgentCliBridge({enabled:true,workspaceRoots:[root],
      resolver:{resolve:async()=>({file:process.execPath,prefixArgs:[],version:'0.23.6',kind:'native'})},
      runner:{start(){return fakeChild(lines,1);}}});
    const events=await collect(instance.run(hermesRequest(root)));
    expect(events.at(-1)).toMatchObject({type:'failed',code:'CLI_EXIT',hadToolActivity:false,hadEffectiveOutput:true});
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
  it('assigns no account home variable to a Hermes run',async()=>{
    // Hermes 以 `-p` profile 引數隔離：即使父環境有 USERPROFILE，也不得被指派 CODEX_HOME 或 CLAUDE_CONFIG_DIR。
    let specification:ProcessSpec|undefined;
    const instance=new AgentCliBridge({enabled:true,workspaceRoots:[root],
      environment:{USERPROFILE:root,PATH:''},
      resolver:{resolve:async()=>({file:process.execPath,prefixArgs:[],version:'0.23.6',kind:'native'})},
      runner:{start(spec){specification=spec;return fakeChild([],0);}}});
    const events=await collect(instance.run(hermesRequest(root)));
    expect(specification?.accountEnv).toBeUndefined();
    expect(specification?.env?.CODEX_HOME).toBeUndefined();
    expect(specification?.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(events.at(-1)).toMatchObject({type:'failed'});
    await instance.shutdown();
  });
  it('refuses a managed Hermes account instead of mapping it to another provider',async()=>{
    const instance=new AgentCliBridge({enabled:true,workspaceRoots:[root],
      resolver:{resolve:async()=>({file:process.execPath,prefixArgs:[],version:'0.23.6',kind:'native'})},
      runner:{start(){throw new Error('unexpected launch');}}});
    const events=await collect(instance.run(hermesRequest(root,{account:{id:'acct-aaaaaaaaaa',kind:'managed'}})));
    expect(events.at(-1)).toMatchObject({type:'failed',code:'HERMES_ACCOUNT_UNSUPPORTED'});
    await instance.shutdown();
  });
  it('keeps the Hermes quota query away from the Codex app-server',async()=>{
    // 即便父環境指向一份「已登入」的 Codex，Hermes 的配額查詢也不得拿到 CODEX_HOME，更不得啟動 Codex。
    const codexHome=await temporaryDirectory();
    try {
      await writeFile(join(codexHome,'auth.json'),JSON.stringify({OPENAI_API_KEY:'fake-key'}));
      const bridge=new AgentCliBridge({enabled:true,workspaceRoots:[root],
        environment:{CODEX_HOME:codexHome},
        resolver:{resolve:async(provider)=>provider==='codex'?{file:process.execPath,prefixArgs:[],version:'0.144.5',kind:'native' as const}:null},
        runner:{start(){throw new Error('unexpected launch');}}});
      await expect(bridge.queryQuota('hermes')).rejects.toThrow('Codex CLI is not signed in');
      await bridge.shutdown();
    } finally {await cleanup(codexHome);}
  });
});

describe('HermesEvents parsing',()=>{
  const SESSION='local-8afb65d5898314a57f77c0716f2c5cfc4b48496d18c0f43e1b6c9c48cb4894c8';
  /** Feeds JSONL values to a fresh parser, the same shape as the bridge output-protocol tests. */
  const parse=(lines:unknown[])=>{const parser=new HermesEvents();const events:AgentEvent[]=[];for(const line of lines) events.push(...parser.accept(line));return {parser,events};};
  it('reports the session once and completes with the result text and token usage',()=>{
    const {events}=parse([
      {type:'system',subtype:'init',model:'synthetic',session_id:SESSION,timestamp:1},
      {type:'text',text:'你'},
      {type:'text',text:'好'},
      {type:'result',session_id:SESSION,exit_code:0,text:'你好',tokens:{input:2,output:3,total:5,cache_read:1,cache_write:0},duration_ms:9,timestamp:2},
    ]);
    expect(events).toEqual([
      {type:'started',externalSessionId:SESSION},
      {type:'text_delta',text:'你'},
      {type:'text_delta',text:'好'},
      {type:'completed',finalText:'你好',usage:{inputTokens:2,outputTokens:3}},
    ]);
  });
  it('takes the session from the final result when init carries none (the real v0.23.6 shape)',()=>{
    const {events}=parse([
      {type:'system',subtype:'init',model:'synthetic',session_id:'',timestamp:1},
      {type:'result',session_id:SESSION,exit_code:0,text:'ok',timestamp:2},
    ]);
    expect(events.map(event=>event.type)).toEqual(['started','completed']);
    expect(events[0]).toMatchObject({type:'started',externalSessionId:SESSION});
  });
  it('flushes the step text before a tool call and labels each tool',()=>{
    const {parser,events}=parse([
      {type:'text',text:'先'},
      {type:'tool_use',name:'read_file',tool_call_id:'call_1',input:{path:'a.txt'},timestamp:1},
      {type:'tool_result',name:'read_file',tool_call_id:'call_1',output:'{}',duration_ms:1,is_error:false,timestamp:2},
      {type:'tool_use',name:'fake_tool',tool_call_id:'call_2',input:{},timestamp:3},
      {type:'text',text:'答案'},
      {type:'result',session_id:'',exit_code:0,text:'答案',timestamp:4},
    ]);
    expect(events).toEqual([
      {type:'text_delta',text:'先'},
      {type:'interim_text',text:'先'},
      {type:'tool_started',toolName:'讀取檔案',toolUseId:'call_1'},
      {type:'tool_started',toolName:'使用工具：fake_tool',toolUseId:'call_2'},
      {type:'text_delta',text:'答案'},
      {type:'completed',finalText:'答案'},
    ]);
    expect([parser.hadToolActivity,parser.hadEffectiveOutput]).toEqual([true,true]);
  });
  it('falls back to the accumulated deltas and fails when there is no text at all',()=>{
    expect(parse([{type:'text',text:'累'},{type:'text',text:'積'},{type:'result',session_id:'',exit_code:0,text:'',timestamp:1}]).events.at(-1)).toEqual({type:'completed',finalText:'累積'});
    expect(parse([{type:'result',session_id:'',exit_code:0,text:'   ',timestamp:1}]).events.at(-1)).toMatchObject({type:'failed',code:'NO_ASSISTANT_TEXT',detail:'no_assistant_text'});
  });
  it('fails on an error result and keeps the flags of the run',()=>{
    const {parser,events}=parse([
      {type:'tool_use',name:'fake_tool',tool_call_id:'c1',input:{},timestamp:1},
      {type:'result',session_id:SESSION,exit_code:1,text:'',tokens:{input:0,output:0,total:0,cache_read:0,cache_write:0},duration_ms:1,timestamp:2,error:'synthetic failure'},
    ]);
    expect(events.map(event=>event.type)).toEqual(['tool_started','started','failed']);
    expect(events[1]).toMatchObject({type:'started',externalSessionId:SESSION});
    expect(events.at(-1)).toMatchObject({type:'failed',code:'PROVIDER_FAILED',message:expect.stringContaining('synthetic failure')});
    expect(parser.hadToolActivity).toBe(true);
  });
  it('treats a non-zero exit without an error field as a failure',()=>{
    expect(parse([{type:'result',session_id:'',exit_code:2,text:'x',timestamp:1}]).events.at(-1)).toMatchObject({type:'failed',code:'PROVIDER_FAILED'});
  });
  it('ignores events after the terminal result and tolerates invalid lines',()=>{
    const {events}=parse([
      1,'text',null,{type:'future_event',x:1},{type:'text'},{type:'text',text:5},
      {type:'result',session_id:'',exit_code:0,text:'ok',tokens:'bad',timestamp:1},
      {type:'text',text:'late'},{type:'result',session_id:'',exit_code:0,text:'late',timestamp:2},
    ]);
    expect(events).toEqual([{type:'completed',finalText:'ok'}]);
  });
  it('exposes the partial reply for the timeout path',()=>{
    const {parser}=parse([{type:'text',text:'部分 '},{type:'text',text:'回覆'}]);
    expect(parser.messageText).toBe('部分 回覆');
    expect(parser.pendingFailure()).toBeUndefined();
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
  it('reassembles events written in split chunks on split',()=>{
    const result=spawnSync(process.execPath,[join(fixtures,'hermes-cli.cjs'),'split'],{input:'Hello\n',encoding:'utf8'});
    expect(result.status).toBe(0);
    const events=result.stdout.split('\n').filter(Boolean).map(line=>JSON.parse(line) as Record<string,unknown>);
    expect(events.map(event=>event.type)).toEqual(['system','tool_use','tool_result','text','result']);
    expect(events.at(-1)).toMatchObject({type:'result',exit_code:0});
  });
  it('writes no result event on truncated',()=>{
    const result=spawnSync(process.execPath,[join(fixtures,'hermes-cli.cjs'),'truncated'],{input:'',encoding:'utf8'});
    expect(result.status).toBe(1);
    const events=result.stdout.split('\n').filter(Boolean).map(line=>JSON.parse(line) as Record<string,unknown>);
    expect(events.map(event=>event.type)).toEqual(['system','text']);
  });
});