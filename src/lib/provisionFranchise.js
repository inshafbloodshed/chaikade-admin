import { supabase } from './supabase';

export async function createFranchiseWithOwner({
  display_name,
  location,
  owner_name,
  owner_phone,
  royalty_rate,
  active = true,
}) {
  const { data, error } = await supabase.functions.invoke(
    'create-franchise-owner',
    {
      body: {
        display_name,
        location,
        owner_name,
        owner_phone,
        royalty_rate: Number(royalty_rate),
        active,
      },
    }
  );

  if (error) {
    let message = error.message;
    if (error.context instanceof Response) {
      const payload = await error.context.clone().json().catch(() => null);
      if (payload?.error) message = payload.error;
    }
    if (message === 'Unexpected server error.') {
      message = 'The Edge Function returned a generic server error. Check its logs for this request and verify its server configuration.';
    }
    throw new Error(message);
  }
  if (!data?.credentials || !data?.franchise) {
    throw new Error('Franchise creation returned an incomplete response.');
  }

  return { ...data, ok: true };
}
