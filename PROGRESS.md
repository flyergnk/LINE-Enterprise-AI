# 開發進度

## 2026-12-10 重新 fork（v2 起點）

- 舊 fork（基線 v1.0.509→v1.0.516，含企業固定工具模式全套）依使用者裁決刪除；完整歷史與標籤已備份於 `line-enterprise-ai-full-backup-20261210.bundle`（git bundle verify 通過：含 v1.0.509、v1.0.516 與最終 HEAD `e5b51ec`；64-位元 hex 命中均為合法檔案完整性雜湊）。
- 嵌入式應用資料庫已重置：停止 fork app（4 個 electron）與嵌入 postgres（port 45432，pg_ctl fast 優雅停止）；刪除 SID 下 `data/` 與 `bootstrap.json`；保留 `18.6/` 二進位與 logs。業務 PostgreSQL（port 5432）全程未受影響。
- 新 fork：`git clone https://github.com/Saxo0213/line-agent-assistant.git` → HEAD `89579e2`（v1.0.541，2026-12-09；上游新增功能：AGY provider、ACP external bots、/freeAll、chat 附件 folder、to-do judge settings、LINE auto reconnect）。
- 建置資源還原：`.references/runtime-cache/sqlite3mc-2.5.1`（含 DLL）自 `C:\dev\refs-backup-20261210` 複製；系統 Node 即 v24.22.1，符合需求。
- 新方向與紅線見 PLAN.md（接入計畫與開發規範節）：Hermes 為第三 provider，Codex 對等起步，企業固定工具模式不再保留。

## 2026-12-10 階段①：hermes 進入 provider 型別與資料庫（contracts＋migration）

- 子代理實作、主代理獨立驗證通過：typecheck 全綠；contracts 29 檔／300 測試通過；修改測試抽樣（health-service、connected-facade、provider-failover）通過；git diff --check 通過；受改行零 U+2026／`***` 遮罩破損（health-service 兩檔共 3 處 U+2026 為上游既有）；無簨體字形混入。
- contracts：`AgentProviderSchema` 末尾加 `hermes`（維持 PROVIDER_LOCK_ORDER 鎖序慣例）；`AgentCliProviderSchema` 與帳號來源約束不動——Hermes 無帳號來源，比照 AGY 模式。
- 新增 `180_hermes_provider.sql`：12 張表 provider CHECK 加 'hermes' ＋ 審計觸發白名單改寫，比照 176 範本（找不到目標行即 RAISE EXCEPTION）；`agent_account_sources` 刻意不放寬。尚未於可丟棄資料庫實測套用，列入待辦。
- 波及 18 檔（57 增／24 刪）皆最小修正：health-service 與 line-login 以 not_installed 誠實顯示；line-service /model 以 HERMES_MODEL_UNSUPPORTED 固定碼拒絕 hermes（鏡像 AGY）；renderer 僅型別驅動最小修改（providerLabel、AuthControl 回 null、Settings 排序與帳號來源條件顯式化）；agent-bridge 僅放寬參數型別簽名，引數構造未動，hermes 派工路徑於本階段不可達。
- 已知缺口（刻意留待後續階段）：hermes 不進入 failover 輪換（FAILOVER_PROVIDER_ORDER 不動）；docs/architecture/agy-provider.md 此 clone 不存在，AGY 行為記載於 docs/releases/v1.0.541.md。

## 2026-12-10 階段②a：agent-bridge 的 Hermes 引數構造與可執行檔解析

- 新增 `hermes.ts`：固定 profile 常數 `line-enterprise-ai`（由管理者設定，見待辦）；`-p` 置於 `chat` 前；resume→`--resume`；短 prompt 走 `-q`，過長（＞2000 字）／含控制字元／引號／起頭 dash 走 `--query-file -` 經 stdin；恆加 `--format stream-json --source tool`；`--max-turns` 為預留延伸點。依實測事實不輸出 `--run-budget`／`--usage-file`（本版本 CLI 不可用）；逾時由應用層 runner 終止程序負責。
- `executable-resolver.ts`：比照 AGY 加 `%LOCALAPPDATA%\hermes\bin\hermes.exe` 候選與信任根；版本偵測須見 `Hermes Agent vX.Y.Z` 標語（比 AGY 嚴，防誤判其他 CLI）。
- `index.ts`：引數分支改 codex／hermes／claude；hermes 共用 codex 的 one-shot 逾時；resident 入口以 INVALID_REQUEST 拒絕（有測試）；事件解析暫為 ClaudeEvents 中性 fallback（②b 替換）。
- 新增合成假樁 `fixtures/hermes-cli.cjs`（事件 schema 與實測取樣逐項一致，含失敗 result）與 `hermes.test.ts` 17 項。主代理獨立驗證：typecheck 全綠；agent-bridge 全數 25 檔／428 測試通過；git diff --check 通過；遮罩與簡體掃描零命中。
- 實測事件 schema（Hermes v0.23.6，取樣存於 scratch 目錄 events-normal.jsonl／events-tool.jsonl）：`system/init`、`tool_use`、`tool_result`、`text` 增量、終尾必發 `result`（含 session_id、exit_code、tokens 五欄、duration_ms、失敗含 error）；session id 格式 `local-<64hex>`。
- 待辦與已知缺口：事件解析器②b；child-environment 的 accountEnvironment 無 hermes 分支（現落入 codex 分支會被賦 CODEX_HOME）與 accountLaunch 拒 managed 帳號須比照 agy（③）；管理者前置作業：建立 `line-enterprise-ai` Hermes profile 並設定本機端點。
