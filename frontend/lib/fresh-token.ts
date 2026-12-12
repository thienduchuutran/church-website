import { supabase } from './supabase'

/** freshToken reads the admin's login token at the moment of a request.
 *  Supabase refreshes it when it is about to expire, so a long upload batch
 *  never sends one that went stale while earlier photos were uploading, which
 *  a token captured once at the start of the batch would. */
export async function freshToken(): Promise<string> {
  const { data, error } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (error || !token) throw new Error('Your login expired. Sign in again, then Retry.')
  return token
}
