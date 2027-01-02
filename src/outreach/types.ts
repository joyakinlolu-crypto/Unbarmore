export type LeadStatus = 'queued' | 'active' | 'replied' | 'converted' | 'opted_out' | 'no_whatsapp' | 'completed';
export type Step = 1 | 2 | 3;
/** The last message a lead gets (2 Jan 2027): the first question, then ONE follow-up. The old third message brought 0 replies from 52 sends. */
export const LAST_STEP = 2 as const;
/** The most messages the daily drop hands out: sending ~30 in one stretch is what got the founder's line flagged as spam. */
export const DAILY_SEND_CAP = 15;
export type Segment = 'honey' | 'palm' | 'both';

export interface Lead {
  id: string;
  code: string;
  business_name: string;
  category: string | null;
  city_area: string | null;
  phone_e164: string;
  source_platform: 'google_maps' | 'instagram';
  source_ref: string | null;
  last_active_signal: string | null;
  search_query?: string | null;
  /** Which brand this lead belongs to: 'unbarmore' (the default; column added by migration 044) or 'acenook'. */
  campaign?: string;
  /** Which product line to talk about ('honey' | 'palm' | 'both'); null for Unbarmore leads. */
  segment?: Segment | null;
  is_whatsapp_valid: boolean | null;
  sequence_step: number;
  status: LeadStatus;
  dropped_on: string | null;
  dropped_step: number | null;
  drop_no: number | null;
  opened_at: string | null;
  last_opened_at: string | null;
  last_contacted_at: string | null;
  next_followup_at: string | null;
  opt_out_reason: string | null;
  converted_business_id: string | null;
  converted_user_id: string | null;
  converted_at: string | null;
  created_at: string;
}

/** What a scraper hands over, before the phone number is cleaned and checked against everyone we already know. */
export interface RawLead {
  business_name: string;
  category: string | null;
  city_area: string | null;
  raw_phone: string;
  source_platform: 'google_maps' | 'instagram';
  source_ref: string | null;
  last_active_signal: string | null;
}
export type NewLead = Omit<RawLead, 'raw_phone'> & { phone_e164: string; code: string; search_query?: string | null; campaign?: string; segment?: Segment | null };
