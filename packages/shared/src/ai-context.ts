import { z } from 'zod';

/**
 * The note a question is about (2.15.0: AI panel in the vault): the server reads it with the user's rights;
 * `note: false` sends only the selection. Its own module so that ai.ts and ai-live.ts can both use it.
 */
export const aiNoteContextSchema = z.object({ vaultId: z.string().min(1).max(64), path: z.string().min(1).max(1000), selection: z.string().max(20_000).optional(), note: z.boolean().optional() });
export type AiNoteContextInput = z.infer<typeof aiNoteContextSchema>;
