import { updateBusiness, type Actor } from '../db/supabase.js';
import { can, ownerOnlyReply } from '../lib/permissions.js';
import { reply, type Reply } from '../services/whatsapp.js';

/**
 * STAFF EXPENSES ON / OFF / (nothing = show). The owner's one switch: may staff record expenses and restock? Default OFF.
 * OWNER ONLY, checked here as well as in the router. The setting lives on the owner's own business row, so it can only ever affect that business.
 */
export async function staffExpenseSettingReply(actor: Actor, action?: 'ON' | 'OFF'): Promise<Reply> {
  if (!can(actor, 'staff_expense_setting')) return ownerOnlyReply(actor, 'staff_expense_setting');
  const on = actor.business.staff_can_record_expenses_and_restock === true;
  if (!action) {
    return reply(actor.phone).text(
      on ? '✅ Your staff CAN record expenses and stock purchases. You are told about each one.' : '🔒 Your staff can NOT record expenses or stock purchases. Sales and customer payments are always allowed.',
      '', on ? 'To turn it off: *STAFF EXPENSES OFF*' : 'To allow it: *STAFF EXPENSES ON*',
    );
  }
  try {
    await updateBusiness(actor.business.id, { staff_can_record_expenses_and_restock: action === 'ON' });
  } catch {
    return reply(actor.phone).text('I could not save that yet. It needs a quick database update (migration 022). Run it in Supabase, then try again.');
  }
  return reply(actor.phone).text(
    action === 'ON' ? '✅ Done. Your staff can now record expenses and stock purchases, and you will be told about each one.' : '✅ Done. Your staff can no longer record expenses or stock purchases.',
  );
}

/**
 * STAFF CUSTOMERS ON / OFF / (nothing = show). The owner's switch: may staff see the NAMES of the shop's customers in the app (a name list, and name suggestions when they record a sale)? Default OFF.
 * Names only: never what a customer spent, their phone number or what they owe. OWNER ONLY, checked here as well as in the router.
 */
export async function staffCustomerSettingReply(actor: Actor, action?: 'ON' | 'OFF'): Promise<Reply> {
  if (!can(actor, 'staff_customer_setting')) return ownerOnlyReply(actor, 'staff_customer_setting');
  const on = actor.business.staff_can_see_customer_names === true;
  if (!action) {
    return reply(actor.phone).text(
      on ? '✅ Your staff CAN see the names of your customers in the app (names only: never what they spent, their numbers or what they owe).' : '🔒 Your staff can NOT see your customers\' names. They can still name the buyer when they record a sale.',
      '', on ? 'To turn it off: *STAFF CUSTOMERS OFF*' : 'To allow it: *STAFF CUSTOMERS ON*',
    );
  }
  try {
    await updateBusiness(actor.business.id, { staff_can_see_customer_names: action === 'ON' });
  } catch {
    return reply(actor.phone).text('I could not save that yet. It needs a quick database update (migration 051). Run it in Supabase, then try again.');
  }
  return reply(actor.phone).text(action === 'ON' ? '✅ Done. Your staff can now see your customers\' names in the app. Names only.' : '✅ Done. Your staff can no longer see your customers\' names.');
}
