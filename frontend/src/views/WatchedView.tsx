import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../api/client';
import { MoviePoster } from '../components/MoviePoster';
import { RatingSlider } from '../components/RatingSlider';
import type { MovieSearchResult, WatchedMovieItem, WatchedStats } from '../types';

interface WatchedViewProps {
  onWatchedChanged: () => void;
}

const SOURCE_LABELS: Record<WatchedMovieItem['source'], { text: string; className: string }> = {
  letterboxd: { text: 'Letterboxd', className: 'badge badge-teal' },
  manual: { text: 'Manual', className: 'badge badge-blue' },
  recommendation: { text: 'Recomendación', className: 'badge badge-gold' },
};

export function WatchedView({ onWatchedChanged }: WatchedViewProps) {
  const [items, setItems] = useState<WatchedMovieItem[]>([]);
  const [stats, setStats] = useState<WatchedStats>({
    total: 0,
    rated: 0,
    averageRating: null,
    bySource: { letterboxd: 0, manual: 0, recommendation: 0 },
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filtros de historial
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [sort, setSort] = useState('date_desc');

  // Edición de puntuación
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingRating, setEditingRating] = useState<number>(8);

  // Modal añadir manual
  const [showAddModal, setShowAddModal] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<MovieSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [externalEnabled, setExternalEnabled] = useState(false);
  const [selectedMovie, setSelectedMovie] = useState<MovieSearchResult | null>(null);
  const [newRating, setNewRating] = useState<number>(8);
  const [assignRating, setAssignRating] = useState(true);
  const [newDate, setNewDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [savingNew, setSavingNew] = useState(false);

  const loadWatched = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (sourceFilter) params.set('source', sourceFilter);
      params.set('sort', sort);
      const res = await apiRequest<{ items: WatchedMovieItem[]; stats: WatchedStats }>(
        `/watched?${params.toString()}`
      );
      setItems(res.items);
      setStats(res.stats);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar tu historial.');
    } finally {
      setLoading(false);
    }
  }, [query, sourceFilter, sort]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadWatched();
    }, 180);
    return () => clearTimeout(timer);
  }, [loadWatched]);

  useEffect(() => {
    if (!showAddModal) return;
    const trimmed = searchTerm.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      return;
    }

    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await apiRequest<{ results: MovieSearchResult[]; externalEnabled: boolean }>(
          `/movies/search?q=${encodeURIComponent(trimmed)}`
        );
        setSearchResults(res.results);
        setExternalEnabled(res.externalEnabled);
      } catch {
        setSearchResults([]);
      } finally {
        setSearching(false);
      }
    }, 260);

    return () => clearTimeout(timer);
  }, [searchTerm, showAddModal]);

  async function handleSaveManualMovie() {
    if (!selectedMovie) return;
    setSavingNew(true);
    setError(null);
    try {
      await apiRequest('/watched', {
        method: 'POST',
        body: JSON.stringify({
          movieId: selectedMovie.id || undefined,
          tmdbId: !selectedMovie.id && selectedMovie.tmdbId ? selectedMovie.tmdbId : undefined,
          rating: assignRating ? newRating : null,
          watchedAt: newDate,
          source: 'manual',
        }),
      });
      setNotice(`«${selectedMovie.title}» añadida a tu historial. Recomendaciones actualizadas.`);
      setShowAddModal(false);
      setSelectedMovie(null);
      setSearchTerm('');
      setSearchResults([]);
      onWatchedChanged();
      await loadWatched();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo añadir la película.');
    } finally {
      setSavingNew(false);
    }
  }

  async function handleUpdateRating(movieId: string, nextRating: number | null) {
    try {
      await apiRequest(`/watched/${movieId}`, {
        method: 'PATCH',
        body: JSON.stringify({ rating: nextRating }),
      });
      setEditingId(null);
      setNotice('Puntuación actualizada. Tus próximas recomendaciones se han recalculado.');
      onWatchedChanged();
      await loadWatched();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar la puntuación.');
    }
  }

  async function handleDelete(item: WatchedMovieItem) {
    try {
      await apiRequest(`/watched/${item.movieId}`, { method: 'DELETE' });
      setNotice(`«${item.title}» eliminada de tu historial.`);
      onWatchedChanged();
      await loadWatched();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar la película.');
    }
  }

  return (
    <div className="stack-md">
      <div className="row-between">
        <div>
          <h2>Mis películas vistas</h2>
          <p className="muted">Tu historial es privado y alimenta directamente el recomendador.</p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setShowAddModal(true);
            setNotice(null);
          }}
        >
          + Añadir película manual
        </button>
      </div>

      <div className="stats-grid">
        <div className="stat-card">
          <div className="stat-label">Total vistas</div>
          <div className="stat-value">{stats.total}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Nota media</div>
          <div className="stat-value" style={{ color: 'var(--accent-gold)' }}>
            {stats.averageRating !== null ? `${stats.averageRating}` : '—'}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Letterboxd</div>
          <div className="stat-value" style={{ color: 'var(--accent-teal)' }}>
            {stats.bySource.letterboxd}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Manual / Recom.</div>
          <div className="stat-value">
            {stats.bySource.manual + stats.bySource.recommendation}
          </div>
        </div>
      </div>

      <div className="card" style={{ padding: 14 }}>
        <div className="watched-toolbar" style={{ marginBottom: 0 }}>
          <input
            type="search"
            className="input"
            placeholder="Buscar por título o director..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            className="select"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
          >
            <option value="">Todos los orígenes</option>
            <option value="letterboxd">Letterboxd</option>
            <option value="manual">Manual</option>
            <option value="recommendation">Recomendación</option>
          </select>
          <select className="select" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="date_desc">Más recientes primero</option>
            <option value="date_asc">Más antiguas primero</option>
            <option value="rating_desc">Mayor nota primero</option>
            <option value="rating_asc">Menor nota primero</option>
            <option value="title_asc">Título (A–Z)</option>
          </select>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setQuery('');
              setSourceFilter('');
              setSort('date_desc');
            }}
          >
            Limpiar
          </button>
        </div>
      </div>

      {notice && <div className="alert alert-success">{notice}</div>}
      {error && <div className="alert alert-error">{error}</div>}

      {loading ? (
        <div className="card" style={{ padding: 36, textAlign: 'center' }}>
          <p className="muted">Cargando historial...</p>
        </div>
      ) : items.length === 0 ? (
        <div className="card" style={{ padding: 40, textAlign: 'center' }}>
          <h3>Aún no tienes películas en esta lista</h3>
          <p className="muted" style={{ marginTop: 8 }}>
            Añade títulos manualmente, puntúa recomendaciones o importa tu historial desde Letterboxd en tu perfil.
          </p>
        </div>
      ) : (
        <div className="watched-list">
          {items.map((item) => {
            const sourceMeta = SOURCE_LABELS[item.source];
            const isEditing = editingId === item.movieId;
            return (
              <div key={item.id} className="watched-item">
                <MoviePoster
                  title={item.title}
                  originalLanguage={item.originalLanguage}
                  year={item.year}
                  genres={item.genres}
                  posterUrl={item.posterUrl}
                  compact
                />

                <div className="stack-sm" style={{ gap: 6 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <strong style={{ fontSize: '1.02rem' }}>{item.title}</strong>
                    {item.year && <span className="tiny">({item.year})</span>}
                    <span className={sourceMeta.className}>{sourceMeta.text}</span>
                  </div>
                  <div className="tiny">
                    {item.director ? `${item.director} · ` : ''}
                    {item.originalLanguageLabel}
                    {' · Vista el '}
                    {new Date(item.watchedAt).toLocaleDateString('es-ES')}
                  </div>
                  {isEditing && (
                    <div style={{ marginTop: 8 }}>
                      <RatingSlider value={editingRating} onChange={setEditingRating} label="Editar nota" />
                      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void handleUpdateRating(item.movieId, editingRating)}
                        >
                          Guardar nota
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => void handleUpdateRating(item.movieId, null)}
                        >
                          Quitar nota
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setEditingId(null)}
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="watched-actions">
                  <span className="badge badge-gold" style={{ fontSize: '0.88rem', padding: '6px 11px' }}>
                    {item.rating !== null ? `★ ${item.rating}/10` : 'Sin nota'}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setEditingId(item.movieId);
                      setEditingRating(item.rating ?? 7);
                    }}
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => void handleDelete(item)}
                  >
                    Eliminar
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal para añadir película manual */}
      {showAddModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Añadir película vista manualmente"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddModal(false);
          }}
        >
          <div className="modal-card">
            <div className="row-between">
              <h3>Añadir película vista</h3>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowAddModal(false)}
              >
                ✕ Cerrar
              </button>
            </div>

            <div className="field">
              <label htmlFor="manual-search">Busca en el catálogo {externalEnabled ? 'local y TMDb' : 'local'}</label>
              <input
                id="manual-search"
                type="search"
                className="input"
                autoFocus
                placeholder="Ej. Parásitos, Dune, Interstellar, As bestas..."
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setSelectedMovie(null);
                }}
              />
            </div>

            {searching && <p className="tiny">Buscando películas...</p>}

            {!selectedMovie && searchResults.length > 0 && (
              <div className="search-results">
                {searchResults.map((movie) => (
                  <button
                    key={`${movie.source}-${movie.id || movie.tmdbId}`}
                    type="button"
                    className="search-result-row"
                    onClick={() => setSelectedMovie(movie)}
                  >
                    <div>
                      <strong>{movie.title}</strong>{' '}
                      <span className="tiny">{movie.year ? `(${movie.year})` : ''}</span>
                      <div className="tiny">
                        {movie.originalLanguageLabel}
                        {movie.director ? ` · ${movie.director}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      {movie.source === 'tmdb' && <span className="badge badge-blue">TMDb</span>}
                      {movie.alreadyWatched && <span className="badge badge-teal">Ya vista</span>}
                    </div>
                  </button>
                ))}
              </div>
            )}

            {selectedMovie && (
              <div className="stack-md">
                <div className="alert alert-info">
                  Seleccionada: <strong>{selectedMovie.title}</strong>{' '}
                  {selectedMovie.year ? `(${selectedMovie.year})` : ''}
                </div>

                <label className="muted" style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={assignRating}
                    onChange={(e) => setAssignRating(e.target.checked)}
                  />
                  Asignar calificación del 1 al 10
                </label>

                {assignRating && <RatingSlider value={newRating} onChange={setNewRating} />}

                <div className="field">
                  <label htmlFor="manual-date">Fecha de visionado</label>
                  <input
                    id="manual-date"
                    type="date"
                    className="input"
                    value={newDate}
                    onChange={(e) => setNewDate(e.target.value)}
                  />
                </div>

                <div className="feedback-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={savingNew}
                    onClick={() => void handleSaveManualMovie()}
                  >
                    {savingNew ? 'Guardando...' : 'Marcar como vista'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setSelectedMovie(null)}
                  >
                    Elegir otra
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
