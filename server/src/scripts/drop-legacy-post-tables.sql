-- 确认已执行 `pnpm --filter @blogus/server migrate-spaces` 且线上验收无误后再执行本清理脚本。
-- 建议执行前先做好数据库备份（pg_dump）。

BEGIN;

DROP TABLE IF EXISTS post_date_events;
DROP TABLE IF EXISTS posts;
DROP TABLE IF EXISTS folders;

COMMIT;
