import type {AgentProvider, ProviderStatus} from '@line-agent/contracts';

type AuthProbe = {status:'authenticated'|'logged_out'|'not_installed'|'error'; detail?:string};

export async function probeInitialProviderAuth(options: {
  getAuthStatus(provider:AgentProvider):Promise<AuthProbe>;
  report(status:ProviderStatus):void;
}):Promise<void> {
  // AGY 刻意不在初始探測（登入狀態留到執行時檢查）；Hermes 的檢查只是 profile 目錄存在性（零 spawn），納入初始探測。探測失敗時以 error 狀態安全呈現，不影響其他 provider。
  await Promise.all((['codex','claude','hermes'] as const).map(async provider => {
    let auth:AuthProbe;
    try { auth=await options.getAuthStatus(provider); }
    catch { auth={status:'error',detail:'Unable to inspect the official CLI login status.'}; }
    const status=auth.status==='authenticated'?'logged_in':auth.status;
    options.report({provider,status,detail:auth.detail??null});
  }));
}
