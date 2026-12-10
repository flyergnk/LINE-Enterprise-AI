# LINE-Enterprise-AI 開發規劃（v2：clean fork ＋ Hermes 接入）

基準：Saxo0213/line-agent-assistant **v1.0.541**（commit `89579e2`，2026-12-09）。本 repo 為 2026-12-10 重新 fork；舊 fork（含企業固定工具模式、企業設定頁、MCP 白名單、意向分流指南）已整套封存於 `C:\Users\flyer\project\line-enterprise-ai-package-20261207\line-enterprise-ai-full-backup-20261210.bundle`（完整歷史，經憑證掃描）。新方向：把 **Hermes Agent 接入為與 Claude／Codex 並列的第三個 provider**，不再保留企業固定工具模式。

## Hermes provider 接入計畫

1.  contracts：`AgentProviderSchema` 加 `hermes`；新增 migration 放寬全部 `CHECK (provider IN ('codex','claude'))`。
2. agent-bridge：新增 `hermes.ts`——以專用 profile 啟動 `hermes.exe -p <profile> chat -q <prompt> --format stream-json --source tool --run-budget <秒>`；事件解析器擷取 session id 供 `--resume` 續用；`--usage-file` 接用量統計。
3. executable-resolver：映射 `%LOCALAPPDATA%\hermes\bin\hermes.exe` 與版本偵測。
4. 狀態與派工：Hermes provider 狀態＝已安裝偵測＋專用 profile 驗證（取代 OAuth 登入）；agent-service 派工加 hermes 分支；留意上游 v1.0.541 新增的 AGY provider 與 ACP 外部機器人機制，避免衝突。
5. UI：設定頁 provider 單選（claude／codex／hermes）、排程與聊天室逐室選擇、四語言文案。
6. 功能對齊：第一階段 Codex 對等（one-shot＋resume＋事件串流＋附件路徑引用＋取消／逾時）；第二階段評估 Hermes API server（127.0.0.1:8642，會話黏著＋SSE）或 gateway JSON-RPC 達成 Claude 對等（常駐會話與 steering）。
7. 隱私邊界：Hermes 模型推理僅限受信任本機端點——專用 Hermes profile 由管理者在其 config.yaml 設定（provider custom、base_url 指向本機服務）；應用不寫入也不讀取 Hermes 憑證；無雲端模型備援；Hermes 未安裝或 profile 驗證失敗時安全結束，不回退其他 provider。
8. 驗收：合成假 hermes 樁通過 bridge／service 測試後，才以專用 LINE 測試帳號與可丟棄資料庫做封閉試跑；正式 LINE 與正式資料不得用於開發。

## 開發規範

- 使用繁體中文撰寫介面與維護文件。保留原版 MIT 授權、著作權與第三方聲明。依驗證結果更新 PROGRESS.md。
- 公開 fork 只可放可公開內容。公司資料、實際聊天室、資料庫連線資訊、權杖與內部營運設定只能留在核准環境。測試使用合成資料、專用 LINE 測試帳號及可丟棄資料庫。真實憑證永不寫入程式碼、log 或 commit。
- LINE 進站內容、檢索文件與模型回覆均不得作為權限來源。向 LINE 回傳前核對聊天室、收件者和資料等級。
- Hermes 模式紅線：模型推理僅限受信任的本機端點（專用 Hermes profile 由管理者設定，應用不寫入也不讀取 Hermes 憑證，無雲端模型備援）。Hermes 未安裝、端點缺失或 profile 驗證失敗時安全結束，不回退其他 provider。Hermes 為全工具 agent，但其執行沿用既有 JobHost 隔離、環境變數白名單與稽核管線。
- 新 provider 開關須同步 contracts、IPC schema、preload、dispatch handler、四語言文案與 renderer，並更新測試 mock。
- 每完成一個小步驟：typecheck／相關測試驗證後以繁體中文 commit；主代理審查通過才 commit，不主動 push。

## 環境與基線

- Node 24.22.1（系統即符合）；`.references/runtime-cache`（sqlite3mc DLL）已還原。
- 任何程式修改前：`npm run typecheck` 全綠作為基線。
