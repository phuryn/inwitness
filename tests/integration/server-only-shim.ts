// Shim for Vitest (Node environment) so integration tests can import server-only modules.
// Next.js build still uses the real `server-only` package to fail client imports.
export {};
