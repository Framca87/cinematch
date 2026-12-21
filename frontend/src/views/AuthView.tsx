import { type FormEvent, useState } from 'react';
import { apiRequest } from '../api/client';
import type { User } from '../types';

type Mode = 'login' | 'register' | 'forgot';

interface AuthViewProps {
  onAuthenticated: (user: User) => void;
}

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);

    try {
      if (mode === 'login') {
        const res = await apiRequest<{ user: User }>('/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
        });
        onAuthenticated(res.user);
      } else if (mode === 'register') {
        const res = await apiRequest<{ user: User }>('/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            email: email.trim().toLowerCase(),
            password,
            displayName: displayName.trim() || undefined,
          }),
        });
        onAuthenticated(res.user);
      } else {
        const res = await apiRequest<{ message: string }>('/auth/forgot-password', {
          method: 'POST',
          body: JSON.stringify({ email: email.trim().toLowerCase() }),
        });
        setInfo(res.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo completar la operación.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-shell">
        <div className="auth-hero">
          <div className="brand" style={{ cursor: 'default' }}>
            <div className="brand-mark">C</div>
            <span>
              Cine<span className="brand-accent">Match</span>
            </span>
          </div>
          <h1>Tu próxima gran película, lista en tus plataformas.</h1>
          <p>
            Descubre recomendaciones afinadas a tu gusto real usando tus valoraciones, tu historial
            de Letterboxd y las suscripciones de streaming que ya pagas.
          </p>
          <div className="auth-features">
            <div className="auth-feature">
              <span className="badge badge-gold">Privado</span>
              <span>Tu historial y valoraciones son estrictamente privados.</span>
            </div>
            <div className="auth-feature">
              <span className="badge badge-teal">Letterboxd</span>
              <span>Importa tu diario por usuario RSS o archivo ZIP/CSV.</span>
            </div>
            <div className="auth-feature">
              <span className="badge badge-blue">Multi-idioma</span>
              <span>Filtra por idioma original, doblaje y subtítulos en español.</span>
            </div>
          </div>
        </div>

        <div className="card card-elevated" style={{ padding: 26 }}>
          {mode !== 'forgot' ? (
            <div className="auth-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                className={`auth-tab ${mode === 'login' ? 'active' : ''}`}
                onClick={() => {
                  setMode('login');
                  setError(null);
                  setInfo(null);
                }}
              >
                Iniciar sesión
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'register'}
                className={`auth-tab ${mode === 'register' ? 'active' : ''}`}
                onClick={() => {
                  setMode('register');
                  setError(null);
                  setInfo(null);
                }}
              >
                Crear cuenta
              </button>
            </div>
          ) : (
            <div className="row-between" style={{ marginBottom: 16 }}>
              <h3>Recuperar acceso</h3>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setMode('login');
                  setError(null);
                  setInfo(null);
                }}
              >
                ← Volver
              </button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="stack-md">
            {mode === 'register' && (
              <div className="field">
                <label htmlFor="auth-name">Nombre (opcional)</label>
                <input
                  id="auth-name"
                  className="input"
                  type="text"
                  autoComplete="name"
                  placeholder="¿Cómo quieres que te llamemos?"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </div>
            )}

            <div className="field">
              <label htmlFor="auth-email">Correo electrónico</label>
              <input
                id="auth-email"
                className="input"
                type="email"
                required
                autoComplete="email"
                placeholder="tu@correo.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            {mode !== 'forgot' && (
              <div className="field">
                <label htmlFor="auth-password">Contraseña</label>
                <input
                  id="auth-password"
                  className="input"
                  type="password"
                  required
                  minLength={mode === 'register' ? 8 : 1}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  placeholder={mode === 'register' ? 'Mín. 8 caracteres, letras y números' : 'Tu contraseña'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            )}

            {error && <div className="alert alert-error">{error}</div>}
            {info && <div className="alert alert-success">{info}</div>}

            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading
                ? 'Procesando...'
                : mode === 'login'
                  ? 'Entrar'
                  : mode === 'register'
                    ? 'Registrarme y empezar'
                    : 'Enviar instrucciones'}
            </button>

            {mode === 'login' && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setMode('forgot');
                  setError(null);
                  setInfo(null);
                }}
              >
                ¿Has olvidado tu contraseña?
              </button>
            )}
          </form>
        </div>
      </div>
    </div>
  );
}
