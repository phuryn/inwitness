# Performance audit, 7 Dec 2026

- **Scope:** full repository static performance audit following the signing adoption release.
- **Resolved:** seven findings, grouped by the effect on small organizations sending tens to hundreds of agreements per month.

## Fixed

- **Agreement count (Medium):** the app shell read every agreement to show one count. It now runs a dedicated counts query.
- **Invited-agreement checks (Medium):** these previously read the member's entire signer history. They are now point lookups, and the list is paged.
- **Type tab fonts (Medium):** the adopt dialog previously loaded all ten font faces (942,772 bytes) where it needed one (87,104 bytes). It now loads the active face and prefetches the next.
- **Member signing page (Medium):** it previously rendered blank until the client loaded. It now renders initial state on the server.
- **Indexes (Low):** six missing database indexes were added.
- **Landing page (Medium):** it previously hit the database on every request and failed when the database did. It now uses a three-minute cache and falls back to the last good value.
- **Agreement page (Low):** it previously read its data sequentially. It now reads in parallel and reuses the folder list it already fetched.
