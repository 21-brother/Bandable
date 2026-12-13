// Compatibility entry for existing Windows launchers. API-only installs run api.mjs.
process.argv.push('--local');
await import('./frontend.mjs');
