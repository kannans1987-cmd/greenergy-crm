import { createBrowserClient } from '@supabase/ssr'
import type { SupabaseClient, UserResponse } from '@supabase/supabase-js'

const patched = new WeakSet<object>()

export function createClient() {
  const client = createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  )
  if (!patched.has(client)) { patched.add(client); localGetUser(client) }
  return client
}

// supabase.auth.getUser() in the browser holds the sign-in lock, which every CRM tab shares, while it asks
// Supabase over the network. A page makes several of these calls at once (sidebar, banner, header, the page),
// so when Supabase is slow or another tab holds the lock, one waits over 5 seconds, the lock is taken from it
// and that page stops loading ("Lock broken by another request with the 'steal' option").
// In the browser the signed-in user only picks which rows to ask for; the database (RLS) checks every request
// and the middleware checks the session on every page load. So read the user from the saved session, which
// holds the lock for a moment only. With no saved session, fall back to the network check.
function localGetUser(client: SupabaseClient) {
  const verify = client.auth.getUser.bind(client.auth)
  client.auth.getUser = async (jwt?: string): Promise<UserResponse> => {
    if (jwt) return verify(jwt)
    const { data, error } = await client.auth.getSession()
    if (error || !data.session) return verify()
    return { data: { user: data.session.user }, error: null }
  }
}
