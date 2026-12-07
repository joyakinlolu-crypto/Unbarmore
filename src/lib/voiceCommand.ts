/**
 * A voice note that says a COMMAND word ("plans", "refer", "statement") does the same as typing it. Only a short list of safe, read-only or
 * start-a-flow commands is reachable by voice: nothing that deletes, pays out or changes settings is triggered by something that might be misheard
 * (WITHDRAW still asks for the bank details typed, so a misheard word cannot send money anywhere).
 * Pure: takes what the model heard, returns the typed command to run, or null.
 */
const NORMAL = (s: string) => s.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\b(please|pls|abeg|hello|hi|unbarmore|now|for me|to me|me|show|send|give|let me see|i want to see|i want|check|open|my|the|a|i|to)\b/g, ' ').replace(/\s+/g, ' ').trim();

const PHRASES: Record<string, string> = {
  'plans': 'PLANS', 'plan': 'MY PLAN', 'see plans': 'PLANS', 'price': 'PLANS', 'prices': 'PLANS', 'subscription': 'MY PLAN', 'subscribe': 'PLANS', 'upgrade': 'PLANS',
  'refer': 'REFER', 'referral': 'REFER', 'referrals': 'REFER', 'wallet': 'REFER', 'referral wallet': 'REFER',
  'statement': 'STATEMENT', 'balance': 'MY BALANCE',
  'menu': 'MENU', 'help': 'HELP', 'commands': 'MENU',
  'boost': 'BOOST', 'buy videos': 'BUY VIDEOS', 'buy video': 'BUY VIDEOS', 'extra videos': 'BUY VIDEOS', 'more videos': 'BUY VIDEOS',
  'withdraw': 'WITHDRAW', 'cash out': 'WITHDRAW', 'withdraw money': 'WITHDRAW',
  'win back': 'WIN BACK', 'quiet customers': 'WIN BACK',
};

export function voiceCommand(transcript: string | null | undefined): string | null {
  if (!transcript) return null;
  const words = transcript.trim().split(/\s+/).length;
  if (words > 6) return null;                         // a sentence is a request for the AI, never a command
  return PHRASES[NORMAL(transcript)] ?? null;
}
