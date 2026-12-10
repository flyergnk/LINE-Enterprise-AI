-- 階段⑦a：用戶登記＋逐用戶 Hermes 工具白名單（資料層）。
-- user_tool_policies：每個 LINE 用戶（mid）一列。toolsets 是該用戶的 Hermes 工具白名單，
-- 預設為零外部能力地板 ["todo"]：CLI 實證空清單會落回全權限，所以地板只能是 todo。
-- 用戶列只由管理端（⑦b UI）修改；直接聊天派工入庫時自動建檔（見 message-repository）。
CREATE TABLE user_tool_policies (
  mid text PRIMARY KEY CHECK (mid <> '' AND length(mid) <= 512),
  display_name text CHECK (display_name IS NULL OR (display_name <> '' AND length(display_name) <= 256)),
  toolsets jsonb NOT NULL DEFAULT '["todo"]' CHECK (jsonb_typeof(toolsets) = 'array'),
  first_seen timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE user_tool_policies IS
  '階段⑦a：逐用戶 Hermes 工具白名單登記。每個 LINE 用戶 MID 一列；toolsets 預設零能力地板 ["todo"]，只由管理端修改。';

-- agent_jobs.requesting_mid：直接聊天 job 記錄發起用戶的 MID（agent_jobs 於 migration 183 前沒有 sender 欄）。
-- 非直接聊天 job 為 NULL。派工解析時此欄非 null 且 user_tool_policies 有該列 → 該列 toolsets 優先於全域政策；
-- 列不存在或壞列 → 回退全域 hermes_tool_policy（agent-service.resolveHermesToolsetsForJob）。
ALTER TABLE agent_jobs ADD COLUMN requesting_mid text NULL;