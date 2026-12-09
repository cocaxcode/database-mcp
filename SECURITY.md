# Security policy

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting feature in this repository's Security tab. Include the affected version, database engine, reproduction steps and expected impact. Do not post exploit details in public issues before a fix is available.

## Database access boundaries

The server's `read-only` mode and SQL classification are application-level safeguards, not a SQL sandbox or a database authorization boundary. SQL functions and extensions may have side effects even when called from a SELECT.

Use a database account with only the permissions required, preferably SELECT-only credentials for read-only access. Do not expose connections with write privileges to untrusted clients or queries. For SQLite, use disposable databases when evaluating untrusted SQL.

Update to the latest published version for security fixes.
