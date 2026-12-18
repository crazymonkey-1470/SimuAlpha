import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { configError, supabase } from './supabase';
import { AppContext, useLoad, useRoute, type AppData } from './lib';
import type { Episode, Profile, Topic } from './types';
import Login from './pages/Login';
import Ask from './pages/Ask';
import Simple from './pages/Simple';
import { registerPushWorker } from './components/PushSettings';
export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [head] = useRoute();

  useEffect(() => {
    if (configError) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  if (configError) return <Centered title="Not configured">{configError}</Centered>;
  if (head === 'ask') return <Ask />; // the public "Ask the show" page needs no sign-in
  if (session === undefined) return <Centered title="Loading…" />;
  if (!session) return <Login />;
  return <SignedIn key={session.user.id} session={session} />;
}

function SignedIn({ session }: { session: Session }) {
  const uid = session.user.id;
  useEffect(registerPushWorker, []);
  const profiles = useLoad(() => supabase.from('profiles').select('id, display_name, role'), []);
  const topics = useLoad(() => supabase.from('topics').select('*').order('sort_order'), []);
  const episodes = useLoad(
    () => supabase.from('episodes').select('*').order('recording_date', { ascending: true, nullsFirst: false }),
    [],
  );

  const profileMap = useMemo(
    () => new Map(((profiles.data ?? []) as Profile[]).map((p) => [p.id, p])),
    [profiles.data],
  );
  const me = profileMap.get(uid);

  const value: AppData | null = me
    ? {
        session,
        me,
        topics: (topics.data ?? []) as Topic[],
        profiles: profileMap,
        episodes: (episodes.data ?? []) as Episode[],
        reloadEpisodes: episodes.reload,
        reloadProfiles: profiles.reload,
      }
    : null;

  if (profiles.loading && !profiles.data) return <Centered title="Loading…" />;
  if (profiles.error) return <Centered title="Couldn’t load your profile">{profiles.error}</Centered>;
  if (!value) {
    return (
      <Centered title="You’re not on the crew list yet">
        <p>
          Signed in as <b>{session.user.email}</b>, but this email isn’t on the True Adam allow-list. Ask the producer
          to add it, then reload.
        </p>
        <button onClick={() => supabase.auth.signOut()}>Sign out</button>
      </Centered>
    );
  }

  return (
    <AppContext.Provider value={value}>
      <Simple />
    </AppContext.Provider>
  );
}

function Centered({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="centered">
      <h1>{title}</h1>
      {children}
    </div>
  );
}
