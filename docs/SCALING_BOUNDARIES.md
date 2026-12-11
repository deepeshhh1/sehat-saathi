# Scaling boundaries and migration path

The current prototype is deliberately local and single-clinic. The production path is a migration plan, not a claim of implemented infrastructure.

| Current boundary | Production migration | Decision trigger |
|---|---|---|
| SQLite | PostgreSQL with transactional migrations, backups, and row-level tenant controls | Concurrent clinic users or durable operational records |
| Persistent local AASPAS session/arrival rows | Shared store with TTL, audit retention, and service ownership | Multiple application instances or rooms |
| Local supervisor | Container images, health checks, secrets management, and deployment manifests | Repeatable installation across managed hosts |
| Single clinic identifiers | Hospital/clinic tenancy on every patient, session, appointment, and audit query | More than one clinic/hospital |
| Local files and SQLite attachments | Object storage with encryption, retention, and access policy | Real document ingestion or larger records |
| Local/provider AI abstraction | Provider routing, timeout/fallback policy, evaluation and audit controls | Approved provider use and measured quality |

No migration is required merely for presentation. The prototype already isolates the meaningful interfaces: API authorization, persistent presence state, provider abstraction, and runtime service boundaries.
