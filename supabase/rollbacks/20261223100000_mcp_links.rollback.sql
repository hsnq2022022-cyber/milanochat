-- Rollback of 20261223100000_mcp_links (deletes all connection links).
BEGIN;
DROP FUNCTION IF EXISTS public.mcp_link_resolve(text);
DROP FUNCTION IF EXISTS public.mcp_link_revoke();
DROP FUNCTION IF EXISTS public.mcp_link_status();
DROP FUNCTION IF EXISTS public.mcp_link_create();
DROP FUNCTION IF EXISTS public.mcp_link_tenant();
DROP TABLE IF EXISTS public.mcp_links;
COMMIT;
