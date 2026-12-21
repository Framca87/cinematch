import type { User } from '../types';

export type AppTab = 'recommender' | 'watched' | 'profile';

interface NavbarProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  user: User;
  onLogout: () => void;
}

const NAV_ITEMS: Array<{ id: AppTab; label: string; short: string; icon: string }> = [
  { id: 'recommender', label: 'Recomendador', short: 'Descubrir', icon: '✦' },
  { id: 'watched', label: 'Mis películas vistas', short: 'Vistas', icon: '✓' },
  { id: 'profile', label: 'Perfil y Ajustes', short: 'Perfil', icon: '⚙' },
];

export function Navbar({ activeTab, onSelectTab, user, onLogout }: NavbarProps) {
  return (
    <>
      <header className="navbar">
        <div className="navbar-inner">
          <div className="brand" onClick={() => onSelectTab('recommender')} role="button" tabIndex={0}>
            <div className="brand-mark">C</div>
            <span>
              Cine<span className="brand-accent">Match</span>
            </span>
          </div>

          <nav className="nav-links-desktop" aria-label="Navegación principal">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`nav-btn ${activeTab === item.id ? 'active' : ''}`}
                onClick={() => onSelectTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="nav-user">
            <span className="tiny" style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {user.displayName || user.email}
            </span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onLogout}>
              Salir
            </button>
          </div>
        </div>
      </header>

      <nav className="nav-bottom-mobile" aria-label="Navegación móvil">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`nav-mobile-btn ${activeTab === item.id ? 'active' : ''}`}
            onClick={() => onSelectTab(item.id)}
          >
            <span style={{ fontSize: '1.1rem' }}>{item.icon}</span>
            <span>{item.short}</span>
          </button>
        ))}
      </nav>
    </>
  );
}
