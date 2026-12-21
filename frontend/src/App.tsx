import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiRequest } from './api/client';
import { type AppTab, Navbar } from './components/Navbar';
import type { User } from './types';
import { AuthView } from './views/AuthView';
import { ProfileView } from './views/ProfileView';
import { RecommenderView } from './views/RecommenderView';
import { WatchedView } from './views/WatchedView';

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [activeTab, setActiveTab] = useState<AppTab>('recommender');
  const [tasteVersion, setTasteVersion] = useState(0);

  const checkSession = useCallback(async () => {
    try {
      const res = await apiRequest<{ user: User }>('/auth/me');
      setUser(res.user);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
      }
    } finally {
      setCheckingAuth(false);
    }
  }, []);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  async function handleLogout() {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } finally {
      setUser(null);
      setActiveTab('recommender');
    }
  }

  if (checkingAuth) {
    return (
      <div className="auth-page">
        <div className="muted">Cargando CineMatch...</div>
      </div>
    );
  }

  if (!user) {
    return <AuthView onAuthenticated={(u) => setUser(u)} />;
  }

  return (
    <div className="app-shell">
      <Navbar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        user={user}
        onLogout={() => void handleLogout()}
      />

      <main className="main-container">
        {activeTab === 'recommender' && (
          <RecommenderView
            user={user}
            tasteVersion={tasteVersion}
            onWatchedChanged={() => setTasteVersion((v) => v + 1)}
            onOpenProfile={() => setActiveTab('profile')}
          />
        )}
        {activeTab === 'watched' && (
          <WatchedView onWatchedChanged={() => setTasteVersion((v) => v + 1)} />
        )}
        {activeTab === 'profile' && (
          <ProfileView
            user={user}
            onUserUpdated={(u) => setUser(u)}
            onProfileChanged={() => setTasteVersion((v) => v + 1)}
            onLogout={() => void handleLogout()}
          />
        )}
      </main>
    </div>
  );
}
