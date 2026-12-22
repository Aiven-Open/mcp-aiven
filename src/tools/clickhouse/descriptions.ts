import { UNTRUSTED_DATA_SUFFIX } from '../../prompts.js';
import { MAX_ROWS, DEFAULT_LIMIT } from './schemas.js';

export const CLICKHOUSE_READ_DESCRIPTION = `Run a read-only SQL query against an Aiven for ClickHouse service.

The MCP server connects directly to the service's ClickHouse HTTPS endpoint and runs the query in read-only mode, as the service's main user. The hosted MCP server can reach only services that are publicly reachable; a service that is only on a private network (VPC without public access) needs a local MCP server inside that network.

**Rules:**
- Exactly ONE statement per call.
- Allowed statement types: SELECT, WITH, SHOW, DESCRIBE, EXPLAIN, EXISTS. Anything else is rejected.
- Do not add a FORMAT clause; results always come back as columns and rows.

Refused when an organization admin has disabled MCP connections for the project's organization.

**Paging:** \`limit\` (default ${DEFAULT_LIMIT}, max ${MAX_ROWS}) and \`offset\` (default 0). The result has \`hasMore\` when more rows exist. Each page re-runs the query, so use ORDER BY for stable pages. With UNION ALL the row limit applies to each branch separately.

**Values:** 64-bit and larger integers and all decimals come back as strings, so they stay exact. NULL, NaN, Infinity and -Infinity all come back as null.

**Discover the schema first:**
\`\`\`
SHOW DATABASES
SHOW TABLES FROM my_db
DESCRIBE TABLE my_db.my_table
\`\`\`

**Example:**
\`\`\`
aiven_clickhouse_read(project="my-project", service_name="my-clickhouse", query="SELECT event, count() AS n FROM analytics.events GROUP BY event ORDER BY n DESC", limit=20)
\`\`\`

${UNTRUSTED_DATA_SUFFIX}`;

export const CLICKHOUSE_WRITE_DESCRIPTION = `Run one write SQL statement against an Aiven for ClickHouse service.

The MCP server connects directly to the service's ClickHouse HTTPS endpoint and runs the statement as the service's main user. The hosted MCP server can reach only services that are publicly reachable.

**Rules:**
- Exactly ONE statement per call.
- Allowed statement types: INSERT INTO, ALTER TABLE, DELETE FROM, UPDATE, OPTIMIZE TABLE, RENAME TABLE, EXCHANGE TABLES, CREATE [OR REPLACE] TABLE, CREATE [OR REPLACE] VIEW, CREATE MATERIALIZED VIEW. Anything else is rejected.
- Reads (SELECT, SHOW, DESCRIBE, ...) must use aiven_clickhouse_read.
- The statement runs with the privileges of the service's main user; the tool checks only the statement type. Not accepted: DROP, TRUNCATE, user and role management, SYSTEM, KILL, INSERT INTO FUNCTION.
- ALTER TABLE ... UPDATE / DELETE return when the change is queued, not when it is applied.

Refused unless the project's organization has MCP connections enabled and not restricted to read-only.

**Errors and timeouts:** when ClickHouse rejects the statement before running it (syntax error, unknown table or column, missing privilege) nothing was applied; any other ClickHouse error may have been raised while it was running and may leave part of it applied. When no answer arrives (timeout, dropped connection) the write may still be running or may have completed. The tool never retries a write. The result and every error that may have left changes carry a \`queryId\`; check \`system.query_log\` with aiven_clickhouse_read before repeating a statement.

**Result:** \`{ writtenRows, queryId }\` (\`writtenRows\` when ClickHouse reports it).

**Example:**
\`\`\`
aiven_clickhouse_write(project="my-project", service_name="my-clickhouse", query="INSERT INTO analytics.events (event, ts) VALUES ('signup', now())")
\`\`\``;
