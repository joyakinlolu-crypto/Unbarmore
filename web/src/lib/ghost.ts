import { firstMessage } from '@/lib/pricing';

/** An outreach lead's own code (8 letters/digits, see src/outreach/routes.ts in the bot): it ties their sign-up to the lead, even from another phone. */
const LEAD_CODE = /^[a-z2-9]{8}$/;
/** The first message the Ghost Money page's button types for them: a lead's code when they came from outreach, else the #ghost tag. */
export const startMessage = (code: string | undefined): string => (code && LEAD_CODE.test(code) ? `Hi Unbarmore #outreach ${code}` : firstMessage(null, 'ghost'));
