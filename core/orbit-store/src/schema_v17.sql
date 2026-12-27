-- Orbit store, schema 17 (ADR-084): the result of the last test of an MCP server. A test starts the command of the plugin,
-- asks it for its tools, and stops it. `test_status` is `ready` or `failed`. `test_detail` is text that Orbit wrote (never text from the server).
-- `test_tools` is a JSON array of tool names. All three are NULL until a test ran. Forward only.
ALTER TABLE plugins ADD COLUMN test_status TEXT CHECK (test_status IS NULL OR test_status IN ('ready', 'failed'));
ALTER TABLE plugins ADD COLUMN test_detail TEXT;
ALTER TABLE plugins ADD COLUMN test_tools TEXT;
