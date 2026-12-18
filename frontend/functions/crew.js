// Only the caller's existing Supabase session and publishable key. No admin credentials.
export async function crew(request) {
  const authorization = request.headers.get('authorization'),
    apikey = request.headers.get('apikey');
  if (!authorization?.startsWith('Bearer ') || !apikey) return null;
  async function query(path, body) {
    const response = await fetch('https://olzqrpbwayzqyvjeotvz.supabase.co/rest/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization,
        apikey,
        ...(path === 'research_requests' && body ? { Prefer: 'return=representation' } : {}),
        'content-type': 'application/json',
      },
      redirect: 'error',
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw Error('Crew request failed');
    return response.json();
  }
  return (await query('rpc/is_member', {}).catch(() => false)) === true ? query : null;
}
