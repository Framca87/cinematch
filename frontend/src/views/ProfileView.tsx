import { type ChangeEvent, type FormEvent, useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../api/client';
import type {
  ConnectorStatus,
  CountryOption,
  NotInterestedItem,
  StreamingPlatform,
  User,
} from '../types';

interface ProfileViewProps {
  user: User;
  onUserUpdated: (user: User) => void;
  onProfileChanged: () => void;
  onLogout: () => void;
}

interface ImportSummary {
  totalParsed: number;
  imported: number;
  updated: number;
  skippedDuplicates: number;
  createdCatalogMovies: number;
}

export function ProfileView({
  user,
  onUserUpdated,
  onProfileChanged,
  onLogout,
}: ProfileViewProps) {
  const [displayName, setDisplayName] = useState(user.displayName || '');
  const [countryCode, setCountryCode] = useState(user.preferredCountryCode || 'ES');
  const [countries, setCountries] = useState<CountryOption[]>([]);
  const [platforms, setPlatforms] = useState<StreamingPlatform[]>([]);
  const [selectedPlatformIds, setSelectedPlatformIds] = useState<string[]>([]);
  const [connectors, setConnectors] = useState<ConnectorStatus | null>(null);
  const [notInterested, setNotInterested] = useState<NotInterestedItem[]>([]);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const [letterboxdInput, setLetterboxdInput] = useState(user.letterboxdUsername || '');
  const [loading, setLoading] = useState(true);
  const [savingPlatforms, setSavingPlatforms] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [syncingLb, setSyncingLb] = useState(false);
  const [uploadingLb, setUploadingLb] = useState(false);

  const [message, setMessage] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);

  const loadProfile = useCallback(async (targetCountry: string) => {
    setLoading(true);
    try {
      const [res, dismissed] = await Promise.all([
        apiRequest<{
          user: User;
          selectedPlatformIds: string[];
          availablePlatforms: StreamingPlatform[];
          countries: CountryOption[];
          connectors: ConnectorStatus;
        }>(`/profile?country=${encodeURIComponent(targetCountry)}`),
        apiRequest<{ items: NotInterestedItem[] }>('/recommendations/not-interested'),
      ]);
      onUserUpdated(res.user);
      setDisplayName(res.user.displayName || '');
      setLetterboxdInput(res.user.letterboxdUsername || '');
      setPlatforms(res.availablePlatforms);
      setCountries(res.countries);
      setConnectors(res.connectors);
      setSelectedPlatformIds(res.selectedPlatformIds);
      setNotInterested(dismissed.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar tu perfil.');
    } finally {
      setLoading(false);
    }
  }, [onUserUpdated]);

  async function handleRestoreNotInterested(movieId: string, title: string) {
    clearAlerts();
    setRestoringId(movieId);
    try {
      await apiRequest(`/recommendations/not-interested/${encodeURIComponent(movieId)}`, {
        method: 'DELETE',
      });
      setNotInterested((prev) => prev.filter((item) => item.movieId !== movieId));
      onProfileChanged();
      setMessage(`«${title}» eliminada de descartadas. Volverá a poder recomendarse.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo restaurar la película.');
    } finally {
      setRestoringId(null);
    }
  }

  async function handleRestoreAllNotInterested() {
    clearAlerts();
    setRestoringId('ALL');
    try {
      await apiRequest('/recommendations/not-interested', { method: 'DELETE' });
      setNotInterested([]);
      onProfileChanged();
      setMessage('Todas las películas descartadas han sido restauradas.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron restaurar las películas.');
    } finally {
      setRestoringId(null);
    }
  }

  useEffect(() => {
    void loadProfile(countryCode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countryCode]);

  function clearAlerts() {
    setMessage(null);
    setWarning(null);
    setError(null);
  }

  async function handleSaveAccount(e: FormEvent) {
    e.preventDefault();
    clearAlerts();
    setSavingAccount(true);
    try {
      const res = await apiRequest<{ user: User }>('/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: displayName.trim() || null,
          preferredCountryCode: countryCode,
        }),
      });
      onUserUpdated(res.user);
      onProfileChanged();
      setMessage('Preferencias de cuenta guardadas.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando tus preferencias.');
    } finally {
      setSavingAccount(false);
    }
  }

  function togglePlatform(id: string) {
    setSelectedPlatformIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  async function handleSavePlatforms() {
    clearAlerts();
    setSavingPlatforms(true);
    try {
      const countryPlatformSet = new Set(platforms.map((p) => p.id));
      const idsForCountry = selectedPlatformIds.filter((id) => countryPlatformSet.has(id));
      await apiRequest('/profile/platforms', {
        method: 'PUT',
        body: JSON.stringify({
          platformIds: idsForCountry,
          countryCode,
        }),
      });
      onProfileChanged();
      setMessage('Tus plataformas de streaming se han guardado correctamente.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron guardar las plataformas.');
    } finally {
      setSavingPlatforms(false);
    }
  }

  async function handleConnectLetterboxd(e: FormEvent) {
    e.preventDefault();
    clearAlerts();
    setImportSummary(null);
    setSyncingLb(true);
    try {
      const res = await apiRequest<{
        connected: boolean;
        username: string;
        synced: boolean;
        warning?: string;
        summary: ImportSummary | null;
      }>('/letterboxd/connect', {
        method: 'POST',
        body: JSON.stringify({ username: letterboxdInput }),
      });

      if (res.summary) setImportSummary(res.summary);
      if (res.synced) {
        setMessage(`Cuenta @${res.username} conectada y sincronizada con éxito.`);
        onProfileChanged();
      } else {
        setWarning(res.warning || 'Cuenta guardada, pero no se pudo leer el RSS en este momento.');
      }
      await loadProfile(countryCode);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo conectar Letterboxd.');
    } finally {
      setSyncingLb(false);
    }
  }

  async function handleSyncLetterboxd() {
    clearAlerts();
    setImportSummary(null);
    setSyncingLb(true);
    try {
      const res = await apiRequest<{ synced: boolean; summary: ImportSummary }>('/letterboxd/sync', {
        method: 'POST',
      });
      setImportSummary(res.summary);
      setMessage('Sincronización de Letterboxd completada.');
      onProfileChanged();
      await loadProfile(countryCode);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo sincronizar ahora.');
    } finally {
      setSyncingLb(false);
    }
  }

  async function handleDisconnectLetterboxd() {
    clearAlerts();
    try {
      await apiRequest('/letterboxd/connect', { method: 'DELETE' });
      setLetterboxdInput('');
      setMessage('Cuenta de Letterboxd desvinculada.');
      await loadProfile(countryCode);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo desvincular.');
    }
  }

  async function handleUploadLetterboxd(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    clearAlerts();
    setImportSummary(null);
    setUploadingLb(true);

    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await apiRequest<{ filename: string; summary: ImportSummary }>(
        '/letterboxd/import',
        {
          method: 'POST',
          body: formData,
        }
      );
      setImportSummary(res.summary);
      setMessage(`Archivo «${res.filename}» importado correctamente. Recomendaciones actualizadas.`);
      onProfileChanged();
      await loadProfile(countryCode);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error importando el archivo de Letterboxd.');
    } finally {
      setUploadingLb(false);
      e.target.value = '';
    }
  }

  return (
    <div className="stack-md">
      <div className="row-between">
        <div>
          <h2>Perfil y Ajustes</h2>
          <p className="muted">
            Tu cuenta es completamente privada. Solo tú puedes ver y editar estos ajustes.
          </p>
        </div>
        <button type="button" className="btn btn-danger btn-sm" onClick={onLogout}>
          Cerrar sesión
        </button>
      </div>

      {message && <div className="alert alert-success">{message}</div>}
      {warning && <div className="alert alert-info">{warning}</div>}
      {error && <div className="alert alert-error">{error}</div>}

      <div className="profile-grid">
        {/* Cuenta y Plataformas */}
        <div className="stack-md">
          <section className="card stack-md">
            <h3>Cuenta privada</h3>
            <form onSubmit={handleSaveAccount} className="stack-sm">
              <div className="field">
                <label>Correo electrónico</label>
                <input className="input" value={user.email} disabled />
              </div>
              <div className="field">
                <label htmlFor="profile-name">Nombre para mostrar</label>
                <input
                  id="profile-name"
                  className="input"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Tu nombre"
                />
              </div>
              <div className="field">
                <label htmlFor="profile-country">País / Región por defecto</label>
                <select
                  id="profile-country"
                  className="select"
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value)}
                >
                  {(countries.length > 0 ? countries : [{ code: 'ES', label: 'España (es-ES)' }]).map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" className="btn btn-primary" disabled={savingAccount}>
                {savingAccount ? 'Guardando...' : 'Guardar preferencias'}
              </button>
            </form>
          </section>

          <section className="card stack-md">
            <div>
              <h3>Plataformas contratadas ({countryCode})</h3>
              <p className="muted" style={{ marginTop: 4 }}>
                El recomendador priorizará únicamente películas incluidas en suscripción dentro de estas plataformas.
              </p>
            </div>
            {loading ? (
              <p className="tiny">Cargando plataformas...</p>
            ) : (
              <div className="platforms-grid">
                {platforms.map((p) => {
                  const active = selectedPlatformIds.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`platform-tile ${active ? 'selected' : ''}`}
                      onClick={() => togglePlatform(p.id)}
                    >
                      <span
                        className="platform-dot"
                        style={{ background: p.brandColor || '#f4b942' }}
                      />
                      <span>{p.name}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <button
              type="button"
              className="btn btn-primary"
              disabled={savingPlatforms}
              onClick={() => void handleSavePlatforms()}
            >
              {savingPlatforms ? 'Guardando...' : 'Guardar mis plataformas'}
            </button>
          </section>
        </div>

        {/* Conexión Letterboxd + Conectores */}
        <div className="stack-md">
          <section className="card stack-md">
            <div>
              <h3>Conexión con Letterboxd</h3>
              <p className="muted" style={{ marginTop: 4 }}>
                Sincroniza tu diario público mediante RSS o sube tu archivo ZIP/CSV exportado desde
                Letterboxd. Las notas de 0.5–5 estrellas se convierten automáticamente a 1–10 sin crear duplicados.
              </p>
            </div>

            <form onSubmit={handleConnectLetterboxd} className="stack-sm">
              <div className="field">
                <label htmlFor="lb-user">Usuario público de Letterboxd</label>
                <input
                  id="lb-user"
                  className="input"
                  placeholder="ej. cinefilo_es"
                  value={letterboxdInput}
                  onChange={(e) => setLetterboxdInput(e.target.value)}
                />
              </div>
              <div className="feedback-actions">
                <button type="submit" className="btn btn-primary" disabled={syncingLb || !letterboxdInput.trim()}>
                  {syncingLb ? 'Sincronizando...' : 'Conectar y sincronizar'}
                </button>
                {user.letterboxdUsername && (
                  <>
                    <button
                      type="button"
                      className="btn"
                      disabled={syncingLb}
                      onClick={() => void handleSyncLetterboxd()}
                    >
                      Resincronizar ahora
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => void handleDisconnectLetterboxd()}
                    >
                      Desvincular
                    </button>
                  </>
                )}
              </div>
            </form>

            {user.letterboxdLastSyncedAt && (
              <div className="tiny">
                Última sincronización:{' '}
                {new Date(user.letterboxdLastSyncedAt).toLocaleString('es-ES')}
              </div>
            )}

            <hr style={{ border: 'none', borderTop: '1px solid var(--border-subtle)', margin: '4px 0' }} />

            <div className="stack-sm">
              <label htmlFor="lb-file" style={{ fontSize: '0.86rem', fontWeight: 600 }}>
                Alternativa fiable: subir exportación ZIP o CSV
              </label>
              <p className="tiny">
                En Letterboxd → Settings → Import &amp; Export → Export Your Data. Sube el archivo
                `.zip` completo o `ratings.csv` / `watched.csv` / `diary.csv`.
              </p>
              <input
                id="lb-file"
                type="file"
                accept=".zip,.csv"
                className="input"
                disabled={uploadingLb}
                onChange={handleUploadLetterboxd}
              />
              {uploadingLb && <p className="tiny">Importando películas y evitando duplicados...</p>}
            </div>

            {importSummary && (
              <div className="alert alert-info">
                <strong>Resumen de importación:</strong> {importSummary.totalParsed} leídas ·{' '}
                {importSummary.imported} nuevas · {importSummary.updated} notas actualizadas ·{' '}
                {importSummary.skippedDuplicates} duplicados evitados.
              </div>
            )}
          </section>

          <section className="card stack-md">
            <div className="row-between">
              <div>
                <h3>Películas descartadas (No me interesa)</h3>
                <p className="muted" style={{ marginTop: 4 }}>
                  Quita cualquier título de esta lista para que el recomendador vuelva a sugerírtelo.
                </p>
              </div>
              {notInterested.length > 1 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={restoringId === 'ALL'}
                  onClick={() => void handleRestoreAllNotInterested()}
                >
                  Restaurar todas ({notInterested.length})
                </button>
              )}
            </div>

            {notInterested.length === 0 ? (
              <p className="tiny">No tienes películas descartadas ahora mismo.</p>
            ) : (
              <div className="stack-sm">
                {notInterested.map((item) => (
                  <div
                    key={item.movieId}
                    className="row-between"
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      background: '#0d111b',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div>
                      <strong>{item.title}</strong>{' '}
                      {item.year && <span className="tiny">({item.year})</span>}
                      {item.director && <div className="tiny">{item.director}</div>}
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={restoringId === item.movieId}
                      onClick={() => void handleRestoreNotInterested(item.movieId, item.title)}
                    >
                      {restoringId === item.movieId ? 'Restaurando...' : 'Quitar de descartadas'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {connectors && (
            <section className="card stack-sm">
              <h3>Fuentes de catálogo</h3>
              <div className="row-between">
                <span className="muted">TMDb API (es-ES)</span>
                <span className={`badge ${connectors.tmdb.configured ? 'badge-teal' : 'badge-gold'}`}>
                  {connectors.tmdb.configured ? 'Activa' : 'Modo seed local (añade TMDB_API_KEY)'}
                </span>
              </div>
              <div className="row-between">
                <span className="muted">IMDb (es-ES)</span>
                <span className="badge badge-blue">Respaldo / enriquecimiento</span>
              </div>
              <div className="row-between">
                <span className="muted">JustWatch regional</span>
                <span className="badge badge-blue">Respaldo disponibilidad</span>
              </div>
              <div className="row-between">
                <span className="muted">Letterboxd</span>
                <span className="badge badge-teal">RSS + ZIP/CSV</span>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
