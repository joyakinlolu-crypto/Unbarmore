import crypto from 'node:crypto';

/** Redis keys and tokens shared by the "preview, then Confirm" flows (records.ts, catalogueImport.ts). */
export const pendingKey = (phone: string, token: string) => `pending:${phone}:${token}`;
export const undoKey = (phone: string, token: string) => `undo:${phone}:${token}`;
export const newToken = () => crypto.randomBytes(4).toString('hex');
