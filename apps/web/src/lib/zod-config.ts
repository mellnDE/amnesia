import { config } from 'zod';

/**
 * Imported first by main.tsx, before any schema is built (W1-10, 2.24): zod would otherwise probe `new Function('')`
 * for its fast path, which the app's CSP (no 'unsafe-eval') refuses – a CSP violation on every page load that hides
 * real ones. Without the probe zod parses the same, just without generated code.
 */
config({ jitless: true });
