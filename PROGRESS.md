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

## 2026-12-10 階段②b：HermesEvents 事件解析器

- `hermes.ts` 新增 `HermesEvents`（＋98 行）：JSONL 逐行解析、chunk 邊界半行接合；init 記 session id（為空時由終尾 `result.session_id` 補）；text 增量→`text_delta` 並累計 `messageText`；`tool_use`→先 flush 步驟文字為 `interim_text` 再吐 `tool_started`（工具名映射中文標籤：讀取檔案／搜尋中／執行指令／編輯檔案／未知為「使用工具：<name>」）；`tool_result` 僅記活動旗標；`result` 成功→`completed`（含 usage），exit_code 非零或含 error→`PROVIDER_FAILED`，完全無文字→`NO_ASSISTANT_TEXT`；非法行／未知 type 靜默忽略；斷尾由 index.ts 既有逾時／中斷路徑以 `messageText` 承接部分回覆、`pendingFailure()` 收斂。
- `failure.ts`：`classifyProviderFailure` 的 name 聯集加 'hermes'，既有 provider 行為不變。
- `index.ts`：`run()` 於 hermes 改用 `HermesEvents`。假樁新增 split（半行切分）與 truncated（斷尾）場景；`hermes.test.ts` 17→30 項。
- 主代理獨立驗證：typecheck 全綠；agent-bridge 25 檔／441 測試通過（淨增 13）；git diff --check 通過；261 新增行遮罩零命中、47 個唯一 CJK 字元逐字為繁中。全庫 vitest 44 項失敗經分類皆既有／環境性（DB 閘門、symlink EPERM、toISOString 缺陷、正則漂移），agent-workspace 以乾淨 HEAD 重跑證實與本次無關。

## 裁決記錄（2026-12-10）：選定路線 2 provider 接入（階段③），C 線試跑暫緩

使用者裁決：「那我要第 2 條路 provider 接入的路線」。實作與測試按小包裝派子代理（一包一個範圍、一包一個 commit），主代理獨立驗證後 commit。

## 2026-12-10 階段③包1：agent-bridge 帳號邊界 hermes 分支（commit db3f56c）

- `child-environment.ts`：`accountEnvironment` 加 hermes 分支——system／undefined 回 `{}`（不賦 CODEX_HOME／CLAUDE_CONFIG_DIR；Hermes 隔離靠 CLI 自身 `-p line-enterprise-ai` 引數）；managed 帳號比照 AGY 拒絕。
- `index.ts`：`prepare()` 對 managed hermes 早退 `HERMES_ACCOUNT_UNSUPPORTED`（比照 `AGY_ACCOUNT_UNSUPPORTED`）。
- `auth.ts`：`authAction` 對 hermes 拒絕（app 不管理 Hermes 登入）；狀態檢查＝profile 目錄存在性檢查 `<LOCALAPPDATA>\hermes\profiles\line-enterprise-ai`，不生成程序（實測 `hermes --version` 約 2.7 秒，對狀態檢查太慢）；缺失回報 `logged_out` 並附說明，未設 LOCALAPPDATA 回報 `error`，絕不假設已就緒。
- 環境變數最小方案裁決：不注入任何家目錄變數（原始碼三點依據：`buildChildEnvironment` 白名單已含 LOCALAPPDATA；HERMES_HOME 不在白名單、注入會被靜默剪除；`process-runner` 只轉發 CODEX_HOME／CLAUDE_CONFIG_DIR 兩個 account 鍵）。
- 主代理獨立驗證：typecheck 全綠；agent-bridge 25 檔／450 通過（淨增 9）；126 新增行碼點級掃描零命中。

## 2026-12-10 階段③包2：agent-service 派工分流＋/agent hermes 指令鏈（commit 75e62b4）

- `agent-service.ts`：hermes job 不進 failover 路由（入口 guard）；比照 agy 走無帳號來源分支（`{id:'hermes',kind:'system'}`）；不建 turnContext，failover turn 生命週期全部短路；新增 `hermesOneShot` 共用 codex one-shot 逾時；resident 判定天然不含 hermes（bridge 已 INVALID_REQUEST 拒絕 resident hermes）。失敗收斂＝appendEvent(failed)＋failJob：不回退其他 provider、不建重試輪、不自癒、不清 session 重跑。
- `trigger-router.ts`：`/agent` 兩個正規式加 hermes（獨立切換與 `/agent hermes <text>` 前綴）——指令鏈卡點在解析層；持久化層現成可通（應用層無 enum 校驗＋migration 180 DB 已可存）。`/agent default` 等既有行為未動。
- `line-service.ts`：`providerLabel` 加 'Hermes' 分支。
- 新檔 `agent-service-hermes.test.ts`：7 個 fake harness 案例（one-shot 派工成功＋codex 逾時、專用逾時共用、排程 job、PROVIDER_LIMIT／HERMES_ACCOUNT_UNSUPPORTED 安全收斂、RATE_LIMITED 不建重試輪、claude 路由回歸）；trigger-router +4、line-service +2。
- 主代理獨立驗證：typecheck 全綠；agent-bridge 450 維持；目標三套件 178 通過 0 失敗（46 跳過皆既有環境性，修改前後一致）；274 新增行（含新檔）碼點級掃描零命中。

## 2026-12-10 階段④a：hermes 選擇器與狀態面板接通（commit 715d0ca）

- `providerLabel.ts`：`PROVIDER_OPTIONS` 加 'hermes' → defaultAgent 下拉、AgentRoom 逐室、ScheduleForm 助理下拉、Jobs 篩選自動生效（查證：ScheduleForm／AgentRoom 本來就走 PROVIDER_OPTIONS，選擇器邏輯未改）。
- `provider-auth.ts`：初始探測加 'hermes'（profile 目錄檢查、零 spawn；agy 維持刻意不探測）。`connected-facade.ts`：探測呼叫處 quotaAccount 只給 codex／claude（比照 judgeAccount 模式）；`distillRetired`  provider 循環加 'hermes'；`conversation-service.ts` `RetiredGenerations` 型別加 'hermes'。
- 移除兩處過時 stub（階段①殘留）：`line-login.ts` 的 hermes refresh 從硬編碼「尚未接入」改走 bridge `agentRefreshStatus('hermes')` 真實檢查；`health-service.ts` 的 hermes not_installed 佔位移除、統一 generic unknown。
- `AgentProviderAuthControl.tsx`：hermes 面板顯示狀態明細、無登入／登出／帳號操作（App.test 斷言徽章「尚未登入」＋detail＋零按鈕）。
- 主代理獨立驗證：typecheck 0；agent-bridge 451 維持；動到的 5 測試檔 317 通過 27 既有跳過 0 失敗；82 新增行碼點級掃描零命中。
- 已知 Cosmetic 債：hermes 面板 detail 直接顯示 bridge 英文原文（'The dedicated Hermes profile is missing.'），與「介面繁中」政策不符→後續小包處理（renderer 對 hermes 狀態映射繁中文案，需四語言 copy key）。

## 2026-12-10 階段④b：環境檢查 Hermes 項目＋Dashboard＋指令說明（commit 1202365）

- `environment-check-protocol.ts`：`ENVIRONMENT_ITEM_IDS` 加 'hermes'。`environment-check.ts`：`hermesProbe()`＝resolver 偵測 hermes.exe 安裝＋版本（比照 agyProbe：不 spawn、不讀登入）；`install('hermes')` 回 false（裁決：hermes 由本機安裝管理，無一鍵安裝動作）。`main.ts`：`hermesInstall` 接線比照 `agyInstall`（environmentBridge.health('hermes')）。
- `EnvironmentCheck.tsx`：hermes 列 missing 時顯示四語言說明「Hermes Agent 由本機安裝與管理，應用不提供安裝程式。」取代安裝按鈕；`desktop-environment-copy.ts` hermesName／hermesPurpose／hermesInstallNote 四語言一次補齊。
- `Dashboard.tsx`：optional agents 過濾加 hermes。`Settings.tsx`：cmdHelp 列補 `/agent agy`、`/agent hermes`（查證：四語言 cmdHelpAgentSwitch* 文案本就通用、無需改，過時的只有表格列）。
- 新檔 `EnvironmentCheck.test.tsx`（ok／missing 兩案例）＋environment-check／Dashboard／Settings 測試補 hermes 案例。
- 主代理獨立驗證：typecheck 0；agent-bridge 451 維持；動到的 4 測試檔 105 通過 0 失敗；新檔與 diff 新增行碼點級掃描零命中。

## 2026-12-10 階段④c：Hermes 面板狀態明細在地化（commit 051e562）

- 新檔 `renderer/hermesStatusCopy.ts`：`hermesStatusCopyKey(status, detail)`——logged_in 或 detail 為 null 回 null（徽章已表達）；logged_out＋bridge 固定字串 'The dedicated Hermes profile is missing.' → hermesProfileMissing；其餘任何非 null detail（home 未設／非目錄／探測例外／未知字串）一律退回 hermesCheckFailed，永不外洩英文原文。
- `AgentProviderAuthControl.tsx` hermes 分支改經映射＋desktopText 顯示；copy key 四語言齊備（zh-TW：「尚未建立專用 Hermes profile（line-enterprise-ai）。請由管理者在應用外建立後重新檢查。」／「Hermes 狀態檢查失敗，請聯絡管理者。」；ja／ko 於 part2 檔，coverage 測試鎖定每英文 key 恰覆蓋一次）。
- 連動查證（子代理 grep）：全 renderer 僅此一处顯示 providerStatus.detail；Schedules／逐室只有選單無明細。回報未改：LINE /status 屬 service 層（bridge 英文 detail 仍是源頭）；LineLogin.tsx 的 detail 是 LINE QR 登入（另一系統）。
- 掃描注記：BAD 碼點 0x72B6「状」在 ja 文案檔為 legitimately 日文「状態」——ja/ko 文案檔掃描需排除共用 CJK 字（zh-TW 檔照舊零簡體，本次 zh-TW 行逐字驗證為「狀態」U+72C0）。
- 主代理獨立驗證：typecheck 0；agent-bridge 451 維持；App.test＋Agents.test 246 通過 3 既有跳過 0 失敗；ja 命中確認為共用字誤報。

## 2026-12-10 上游 v1.0.550 併入（commit fa420a6）

- 使用者指名上游新版有針對「CLI 來源不可用」情境的修改。merge-base＝v1.0.541 原 hash，乾淨 3-way；備份分支 backup-before-merge-550＋bundle（backup-before-merge-550-20261210.bundle，verify 通過）先行。
- 衝突僅 2 檔：line-service.ts（保留 THREAD_ROUTE_TYPES 上游新結構＋our providerLabel Hermes 分支；applyAgentCommand 採上游 ReplyConversationKey 型別＋our hermes 註解）、agent-bridge index.ts（匯出行 union：上游 agy 擴充匯出＋our hermes 匯出）。
- 語意更新：trigger-router 一次性 `/agent <provider> <text>` 前綴 → providerPinned: true（provider-failover-service：pinned job 直接偏好該 provider）。our「/agent hermes」測試預期同步補 providerPinned 欄位。一次性前綴 regex 保留 our hermes 擴充（codex|claude|agy|hermes）。
- 新 migration 180_community_thread／181_agent_job_provider_pinned／182_external_observation_native_chat_index：逐一審為非破壞性（僅 ADD COLUMN DEFAULT false、chat_type CHECK 放寬加 'thread'、CREATE INDEX IF NOT EXISTS）；180 與 our 180_hermes_provider 以檔名為主鍵不衝突。重啟 app 即套用。
- 驗證：typecheck 0；agent-bridge 457（451＋上游 6 新 AGY 測試）；trigger-router 71；line-service／agent-service-hermes／provider-failover 綠；④ UI 109；App／Schedules／Agents／health 314＋1 負載性失敗單檔重跑通過（既有分類規則）。

## 2026-12-10 階段⑥a：Hermes 工具白名單政策層＋引數層（commit 08ca5c2）

- contracts：HERMES_TOOLSET_NAME_PATTERN／HERMES_TOOLSET_LIMIT(24)；AgentRunRequestSchema 加 hermesToolsets（僅 hermes 用）。
- bridge hermes.ts：toolsets 選項→ ['-t', names.join(',')]；名稱不合格或超限整批拋錯；空清單永不送出（-t '' falsy 落回 CLI 預設）；未給選項＝行為與既有一致。
- app 側 hermes-tool-policy.ts（新）：HERMES_DEFAULT_TOOLSETS=['code_execution','todo','clarify']；resolveHermesToolPolicy 純函式（形態／空／超限／壞名四類降級碼＋READ_FAILED）；降級只記固定原因碼不記儲存內容（SafeDiagnostic 受控列舉，settings 列可含任意手打字串；內容審視留給⑥b UI）。
- 接線：agent-service 建 AgentRunRequest 讀政策；connected-facade 注入 readHermesToolPolicy（比照 segmentMode）。settings-repository 紅清單加 'hermes_tool_policy'。
- ⑥b 預先發現：setAppSetting 值型別不含物件，寫入需比照 setOfficialBuildTrust 直接 pool.query $2::jsonb。
- 主代理獨立驗證：掃描零命中；typecheck 0；agent-bridge 467（+10）；agent-service-hermes 12＋hermes-tool-policy 8 全綠；settings-repository 3 通過 20 環境性跳過無退步。

## 2026-12-10 階段⑥c＋⑥b：Hermes 工具限制閉環（⑥c 管理端實測＋commit db6524c ⑥b UI）

- ⑥c（管理端，非 commit）：fork profile line-enterprise-ai 內 MCP 候選池確認七庫齊備（農藥五庫＋北農蔬果＋糧價；另有 telemetry shared_metrics=off）；config 追加 agent.disabled_toolsets 封頂 [terminal,browser,computer_use,delegation,memory,session_search,cronjob,connections,skills,file]。實證：封頂後 session 中 terminal 不存在（tool_search 無結果、tool_describe 明確拒絕）；execute_code python kernel 的 subprocess 類呼叫被 unattended 核准門 BLOCKED（「execute_code runs arbitrary local Python (including subprocess calls…)」）——封頂＋白名單＋核准門三層皆生效。
- ⑥b：IPC 六處慣例全齊（ipc-actions／contracts request＋result／preload／ipc-dispatch settings.ts handler／四語言 18 鍵／Settings.tsx:616 掛卡片）；寫入路徑 settings.setHermesToolPolicy 走 pool.query jsonb UPSERT；壞輸入（空／超限／壞名）domain error 且不寫入；handler 不呼叫 publishSnapshot（比照 setAgentResidentLimits：政策只影響未來執行）。
- 主代理獨立驗證：掃描零命中；typecheck 0；agent-bridge 467 維持；新 dispatch 6＋卡片 4＋Settings 批 96；App＋AgentResidentSettings 247＋3 既有跳過；desktop-i18n.test 6 失敗與 ④c 已證實的既有集合同名同因（硬編碼 747 指紋過時），非新增回歸——該檔清理屬既有技術債，處置留待使用者裁決。
- 待辦：重建 dist＋重啟 app 讓卡片上線；DB 閘門測試需可丟棄 DB 環境才跑（已就緒）。

### 階段⑦：逐用戶 Hermes 權限管理（7529695 ＋ bdc6c3c UI）

- 使用者裁決：新用戶建檔預設＝零外部能力地板 `["todo"]`（源碼實證：`-t` 空清單落回全權限、未知 toolset 名 fail-closed，故真正的零工具不可表達）；用戶白名單直接生效（覆蓋全域政策）；profile `disabled_toolsets` 仍是最後一道牆；範圍僅 Hermes job。
- ⑦a 資料層：migration 183 `user_tool_policies`（mid 主鍵、toolsets jsonb 預設 `["todo"]`＋三組 CHECK 已由真實集群實證防呆）＋`agent_jobs.requesting_mid`。直接聊天入庫（message-repository.findOrInsertLineJob 交易內）自動建檔：UID＋line_contacts 名稱（COALESCE 暱稱→顯示名，未知仍以 null 建檔）；跟進 job 繼承 requesting_mid。
- 解析優先序（agent-service.resolveHermesToolsetsForJob）：用戶列（經 ⑥a 同源形態驗證）直接送達 > 全域 `hermes_tool_policy` > 內建預設；壞列固定原因碼 `HERMES_USER_TOOL_POLICY_INVALID` 落穿，讀取失敗沿用 READ 碼；無 requestingMid 的 job 完全不碰用戶表。
- ⑦b 管理 UI：IPC 三動作（list/set/delete）＋Settings「用戶權限」分頁（列表、逐用戶白名單編輯、刪除＝重置預設、空狀態）＋四語言文案。
- 驗證：typecheck 全綠；agent-bridge 467；hermes-tool-policy 8＋agent-service-hermes 18；repository 7/7（臨時 trust 集群 port 54330，測後拆除）；diff 掃描繁中零簡體。


### 階段⑧a：Hermes resume 失敗自愈（3f2f159）

- 使用者回報：1:1 訊息沒回應＋氣泡「Agent 無法完成這次工作／LINE 工具未載入」。源碼外 CLI 實測定錨根因：hermes resume 不存在的 session → EXIT 1；resume 既有 session 但本次 -t 白名單與該 session 建立時的政策不同 → EXIT 2（resume 禁止變更工具政策）。⑥ 白名單部署後舊 session（無 -t 時代）.resume 必衝突；失敗輸出空 session_id 使 DB 卡死指向壞 session，每輪必挂。
- 修復：鏡像 codex「retry without resume」先例——resume 型失敗（指紋 no session found／unsupported on resume／--toolsets differs，純函式 hermes-resume-retry.ts）→ 同 job 以不帶 resume 的 fresh 重跑一次；成功後 bindSession 寫回新 session id 覆蓋舊值；heal 被拒（LINE 已送／deadline）時仍清除死 session，下一個 job 直接 fresh。診斷固定碼 hermes_resume_retry，不含敏感內容。
- not_loaded 氣泡標籤＝hermes job 必然逾 MCP 觀察窗（hermes 無 MCP 通道）的既有展示現象，非失敗原因；mint 區塊的 hermes 跳過另有包（⑧b 候選）。
- 測試：agent-service-hermes 27（既有 18＋新 9）；agent-bridge 467 不退步；typecheck 全綠。

### 階段⑨：renderer 白屏自動偵測與恢復（commit 見 git log 最新一筆）

- 使用者回報「視窗在但沒反應（白屏/卡死）」時機不定。實證：Windows 事件紀錄無 Application Error、內嵌 pg 正常關启、無資源洩漏、無殭屍子程 → 判定 Electron renderer 層消失；现行程式對此無任何自救。
- 新增 renderer-resilience.ts（純策略＋薄接線，比照 hermes-resume-retry 風格）：render-process-gone 可恢復原因自動 reload；unresponsive 5 秒寬限後 reload；responsive 記 recovered。防風暴：60 秒窗內上限 3 次；quitting 不 reload；listener 生命週期完整（closed 拆、重複 install 不殘留）。
- 診斷固定碼 8 個進系統紀錄卡片（操作 renderer／stage execute，沿用 ipc.ts 先例；138 migration 鎖 trigger 詞彙故不用 runtime 一詞）。白屏事故今後在卡片留原因碼。
- 測試：新增 39（純函式 18＋固定碼 9＋薄接線 12）；橋 467、hermes 35、ipc 13 不退步；typecheck 全綠。

### 階段⑩：用戶權限工具白名單改下拉選單（commit 見 git log 最新一筆）

- 動機：逐用戶白名單是自由文字輸入（逗號分隔），管理員打字錯誤直接吃儲存拒絕。改為目錄下拉多選，零自由文字輸入。
- contracts 新增 `HERMES_CATALOG_TOOLSETS`（28 個名稱，全數通過 `HERMES_TOOLSET_NAME_PATTERN`；index.ts export * 自動帶出）。定位＝純 UI 目錄：派工驗證邊界不變（仍 pattern＋上限 24），目錄外已儲存名稱仍可儲存，派工鏈與 IPC schema 未動。
- 新共用元件 `renderer/components/ToolsetPicker.tsx`：切換按鈕（aria-haspopup=listbox＋aria-expanded，空選顯示 noneLabel、非空顯示 countLabel）；已選以膠囊 chips（沿用 .hermes-toolset-chip，每顆 × 移除鈕）；展開 listbox 多選面板＝目錄全部名稱＋目錄外已儲存名稱附加在後（儲存永不遺失非目錄名）；Escape 關閉並回focus按鈕、外部 mousedown 關閉；disabled 全禁。labels 全由父層 desktopText 傳入（不吃 i18n hook），全域卡片日後可重用。
- UserToolPolicySettings 改接：drafts 由 Record<string,string> 改 Record<string,string[]>，save 直接送陣列（不再 split）；remove／訊息／invalid 提示邏輯不變，'Bad Name' 型已儲存名仍以 chip＋選取中的附加選項呈現、可取消勾選。
- 文案四語：userToolPolicyInputAria 改下拉語意，新增 userToolPolicyPickerNone／PickerCount／ChipRemove（ja/ko 進 part9）。
- 測試：ToolsetPicker 9（含目錄 28 名稱與 pattern 驗證）、UserToolPolicySettings 原 5 情境語意保留改新 UI 選擇器；ja/ko coverage＋part9 綠；HermesToolPolicySettings 全域卡片回歸不受影響（其 hermesToolPolicyInputLabel 維持逗號輸入＝本包範圍外）；App.test 245 綠。desktop-i18n 既有 6 失敗經 stash 與 HEAD 比對＝本包前已存在（EN groupAdminRoleHelp 內嵌 /權限、ja/ko 完整度斷言滯留 747），非本包引入。typecheck 全綠。

### 上游 v1.0.556 傳訊對象限制（獨立移植）

- 只移植上游 `6495e14` 的傳訊對象限制：手動文字與附件、Agent 傳送僅接受帳號已有的可傳聊天室，或符合好友資格的新私訊；共同群組成員身分不再足以開新私訊。Agent 新私訊在實際傳送前再次確認資格；系統排程及轉送沿用既有聊天室限制。
- 保留 Hermes 派工與逐用戶工具白名單；不含 OAuth、MCP 伺服器登記、常駐排程、版本升級或資料庫遷移。
- 主代理重跑 67 項定向測試及全工作區型別檢查皆通過；獨立 PostgreSQL 搭配假 LINE worker 的核心整合案例通過。較廣的資料庫測試逾時，未列為通過；未向真實 LINE 傳送。

## 已知缺口（後續包，本輪未做）

- **judge()（包3 已修，commit 1c439ac）**：對 hermes 的 judge 呼叫在 `judge()` 早退 `HERMES_JUDGE_UNSUPPORTED`（在任何 spawn／resolve 之前）。實證依據：Hermes CLI v0.23.6 無真正零工具模式（`-t ''` 落回預設 toolsets、無空／none toolset、`--safe-mode` 保留內建工具），而 judge 契約核心是「零工具」；呼叫端（附件分類、todo judge、turn-review）對 reject 一律安全收斂（不回覆／todo 留 open）。hermes 聊天室的判斷呼叫目前為安全拒絕；若未來 Hermes 提供真正零工具模式，再審實行 hermesJudgeArguments。
- `queryQuota('hermes')` 安全失敗（測試鎖定不會誤用 Codex 來源），真實配額查詢後排。
- `provider-auth.ts` 初始探測不含 hermes；`/status` 的 hermes 狀態行、設定頁 provider 單選＝階段④。
- hermes LINE job 進 one-shot MCP 啟動塊（比照 codex，本輪未改，行為一致）。
