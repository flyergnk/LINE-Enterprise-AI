# 開發進度

## 2026-12-10 重新 fork（v2 起點）

- 舊 fork（基線 v1.0.509→v1.0.516，含企業固定工具模式全套）依使用者裁決刪除；完整歷史與標籤已備份於 `line-enterprise-ai-full-backup-20261210.bundle`（git bundle verify 通過：含 v1.0.509、v1.0.516 與最終 HEAD `e5b51ec`；64-位元 hex 命中均為合法檔案完整性雜湊）。
- 嵌入式應用資料庫已重置：停止 fork app（4 個 electron）與嵌入 postgres（port 45432，pg_ctl fast 優雅停止）；刪除 SID 下 `data/` 與 `bootstrap.json`；保留 `18.6/` 二進位與 logs。業務 PostgreSQL（port 5432）全程未受影響。
- 新 fork：`git clone https://github.com/Saxo0213/line-agent-assistant.git` → HEAD `89579e2`（v1.0.541，2026-12-09；上游新增功能：AGY provider、ACP external bots、/freeAll、chat 附件 folder、to-do judge settings、LINE auto reconnect）。
- 建置資源還原：`.references/runtime-cache/sqlite3mc-2.5.1`（含 DLL）自 `C:\dev\refs-backup-20261210` 複製；系統 Node 即 v24.22.1，符合需求。
- 新方向與紅線見 PLAN.md（接入計畫與開發規範節）：Hermes 為第三 provider，Codex 對等起步，企業固定工具模式不再保留。
