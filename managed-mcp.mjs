// Dedicated managed stdio entry. Even a missing environment variable can never
// select the uncoordinated single-client executor from this file.
if(process.argv.length!==2)throw new Error('MANAGED_ENTRY_TAKES_NO_ARGUMENTS');
process.argv.push('--managed');
await import('./plugins/chrome-live-cdp/server/main.mjs');
