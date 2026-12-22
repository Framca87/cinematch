import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../api/client';
import { MoviePoster } from '../components/MoviePoster';
import { RatingSlider } from '../components/RatingSlider';
import type {
  CountryOption,
  LanguageOption,
  RecommendationResponse,
  StreamingPlatform,
  User,
} from '../types';

interface RecommenderViewProps {
  user: User;
  tasteVersion: number;
  onWatchedChanged: () => void;
  onOpenProfile: () => void;
}

export function RecommenderView({
  user,
  tasteVersion,
  onWatchedChanged,
  onOpenProfile,
}: RecommenderViewProps) {
  const [countryCode, setCountryCode] = useState(user.preferredCountryCode || 'ES');
  const [countries, setCountries] = useState<CountryOption[]>([]);
  const [platforms, setPlatforms] = useState<StreamingPlatform[]>([]);
  const [selectedPlatformIds, setSelectedPlatformIds] = useState<string[]>([]);
  const [languages, setLanguages] = useState<LanguageOption[]>([]);
  const [genres, setGenres] = useState<string[]>([]);
  const [availableActors, setAvailableActors] = useState<string[]>([]);
  const [availableDirectors, setAvailableDirectors] = useState<string[]>([]);

  // Filtros de recomendación
  const [onlyUnwatched, setOnlyUnwatched] = useState(true);
  const [selectedLangs, setSelectedLangs] = useState<string[]>([]);
  const [dubMode, setDubMode] = useState<'any' | 'dubbed_es' | 'original_only'>('any');
  const [requireSpanishSubtitles, setRequireSpanishSubtitles] = useState(false);
  const [includeGenres, setIncludeGenres] = useState<string[]>([]);
  const [excludeGenres, setExcludeGenres] = useState<string[]>([]);
  const [actorFilterEnabled, setActorFilterEnabled] = useState(false);
  const [actorSearch, setActorSearch] = useState('');
  const [selectedActors, setSelectedActors] = useState<string[]>([]);
  const [actorsMatch, setActorsMatch] = useState<'any' | 'all'>('any');
  const [directorFilterEnabled, setDirectorFilterEnabled] = useState(false);
  const [directorSearch, setDirectorSearch] = useState('');
  const [selectedDirectors, setSelectedDirectors] = useState<string[]>([]);
  const [yearFrom, setYearFrom] = useState<string>('');
  const [yearTo, setYearTo] = useState<string>('');
  const [maxRuntime, setMaxRuntime] = useState<string>('');
  const [minRating, setMinRating] = useState<string>('0');
  const [ratingSource, setRatingSource] = useState<'combined' | 'tmdb' | 'imdb'>('combined');
  const [randomizeMode, setRandomizeMode] = useState(true);
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

  // Estado de recomendación
  const [data, setData] = useState<RecommendationResponse | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [loadingRec, setLoadingRec] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [sessionSeenIds, setSessionSeenIds] = useState<string[]>([]);

  // Flujo post-recomendación: "¿Ya has visto esta película?"
  const [answeredSeen, setAnsweredSeen] = useState<'idle' | 'yes' | 'no'>('idle');
  const [userRating, setUserRating] = useState<number>(8);
  const [submittingFeedback, setSubmittingFeedback] = useState(false);

  const loadMetadataAndProfile = useCallback(async (targetCountry: string) => {
    setLoadingMeta(true);
    try {
      const [meta, profile] = await Promise.all([
        apiRequest<{
          languages: LanguageOption[];
          genres: string[];
          directors: string[];
          actors: string[];
          countries: CountryOption[];
          platforms: StreamingPlatform[];
        }>(`/movies/metadata?country=${encodeURIComponent(targetCountry)}`),
        apiRequest<{
          selectedPlatformIds: string[];
        }>(`/profile?country=${encodeURIComponent(targetCountry)}`),
      ]);
      setLanguages(meta.languages);
      setGenres(meta.genres);
      setAvailableActors(meta.actors ?? []);
      setAvailableDirectors(meta.directors ?? []);
      setCountries(meta.countries);
      setPlatforms(meta.platforms);
      // Mantener solo las plataformas contratadas válidas para el país elegido
      const validIds = new Set(meta.platforms.map((p) => p.id));
      const matching = profile.selectedPlatformIds.filter((id) => validIds.has(id));
      setSelectedPlatformIds(matching);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar los filtros.');
    } finally {
      setLoadingMeta(false);
    }
  }, []);

  const fetchNext = useCallback(
    async (opts?: { excludeIds?: string[]; resetSession?: boolean }) => {
      setLoadingRec(true);
      setError(null);
      setAnsweredSeen('idle');
      const excludeList = opts?.resetSession ? [] : (opts?.excludeIds ?? sessionSeenIds);

      try {
        const res = await apiRequest<RecommendationResponse>('/recommendations/next', {
          method: 'POST',
          body: JSON.stringify({
            countryCode,
            platformIds: selectedPlatformIds.length > 0 ? selectedPlatformIds : undefined,
            onlyUnwatched,
            originalLanguages: selectedLangs.length > 0 ? selectedLangs : undefined,
            dubMode,
            requireSpanishSubtitles,
            includeGenres: includeGenres.length > 0 ? includeGenres : undefined,
            excludeGenres: excludeGenres.length > 0 ? excludeGenres : undefined,
            actors:
              actorFilterEnabled && selectedActors.length > 0 ? selectedActors : undefined,
            actorsMatch,
            directors:
              directorFilterEnabled && selectedDirectors.length > 0 ? selectedDirectors : undefined,
            yearFrom: yearFrom ? Number(yearFrom) : null,
            yearTo: yearTo ? Number(yearTo) : null,
            maxRuntime: maxRuntime ? Number(maxRuntime) : null,
            minRating: Number(minRating) > 0 ? Number(minRating) : null,
            ratingSource,
            excludeMovieIds: excludeList,
            randomize: randomizeMode,
          }),
        });
        setData(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'No se pudo obtener una recomendación.');
      } finally {
        setLoadingRec(false);
      }
    },
    [
      countryCode,
      selectedPlatformIds,
      onlyUnwatched,
      selectedLangs,
      dubMode,
      requireSpanishSubtitles,
      includeGenres,
      excludeGenres,
      actorFilterEnabled,
      selectedActors,
      actorsMatch,
      directorFilterEnabled,
      selectedDirectors,
      yearFrom,
      yearTo,
      maxRuntime,
      minRating,
      ratingSource,
      randomizeMode,
      sessionSeenIds,
    ]
  );

  useEffect(() => {
    void loadMetadataAndProfile(countryCode);
  }, [countryCode, loadMetadataAndProfile]);

  useEffect(() => {
    if (!loadingMeta) {
      void fetchNext({ resetSession: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingMeta, tasteVersion]);

  function toggleItem(list: string[], value: string, setter: (next: string[]) => void) {
    setter(list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
  }

  function cycleGenre(genre: string) {
    if (includeGenres.includes(genre)) {
      setIncludeGenres(includeGenres.filter((g) => g !== genre));
      setExcludeGenres([...excludeGenres, genre]);
    } else if (excludeGenres.includes(genre)) {
      setExcludeGenres(excludeGenres.filter((g) => g !== genre));
    } else {
      setIncludeGenres([...includeGenres, genre]);
    }
  }

  function resetAllFilters() {
    setSelectedLangs([]);
    setDubMode('any');
    setRequireSpanishSubtitles(false);
    setIncludeGenres([]);
    setExcludeGenres([]);
    setActorFilterEnabled(false);
    setActorSearch('');
    setSelectedActors([]);
    setActorsMatch('any');
    setDirectorFilterEnabled(false);
    setDirectorSearch('');
    setSelectedDirectors([]);
    setYearFrom('');
    setYearTo('');
    setMaxRuntime('');
    setMinRating('0');
    setRatingSource('combined');
    setOnlyUnwatched(true);
    setSessionSeenIds([]);
  }

  async function submitFeedback(status: 'watched' | 'skipped' | 'not_interested') {
    const rec = data?.recommendation;
    if (!rec) return;
    setSubmittingFeedback(true);
    setError(null);
    setFeedbackMessage(null);

    try {
      await apiRequest('/recommendations/feedback', {
        method: 'POST',
        body: JSON.stringify({
          movieId: rec.id,
          status,
          rating: status === 'watched' ? userRating : null,
        }),
      });

      const nextExclude = [...new Set([...sessionSeenIds, rec.id])];
      setSessionSeenIds(nextExclude);

      if (status === 'watched') {
        setFeedbackMessage(`«${rec.title}» guardada en Mis películas vistas con ${userRating}/10. Recalculando...`);
        onWatchedChanged();
      } else if (status === 'not_interested') {
        setFeedbackMessage(`Descartamos «${rec.title}». No volveremos a sugerírtela.`);
      } else {
        setFeedbackMessage(`Guardamos «${rec.title}» para otro momento. Aquí tienes otra propuesta.`);
      }

      await fetchNext({ excludeIds: nextExclude });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar tu respuesta.');
    } finally {
      setSubmittingFeedback(false);
    }
  }

  async function handlePassMovie() {
    const rec = data?.recommendation;
    if (!rec) return;

    setError(null);
    setAnsweredSeen('idle');

    const accumulated = [...new Set([...sessionSeenIds, rec.id])];
    const total = data?.totalCandidates ?? 0;
    const cycleCompleted = total > 1 && accumulated.length >= total;
    const nextExclude = cycleCompleted ? [rec.id] : accumulated;

    setSessionSeenIds(nextExclude);
    setFeedbackMessage(
      cycleCompleted
        ? `Has visto todas las propuestas disponibles. Volvemos a empezar para que no te pierdas «${rec.title}» en otro momento.`
        : `Pasamos «${rec.title}» por ahora. Seguirá pudiendo aparecer en otra ocasión.`
    );

    await fetchNext({ excludeIds: nextExclude });
  }

  async function handleResetSkipped() {
    try {
      await apiRequest('/recommendations/reset-skipped', { method: 'POST' });
      setSessionSeenIds([]);
      setFeedbackMessage('Se restauraron las películas marcadas como «La veré luego».');
      await fetchNext({ resetSession: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron restaurar las películas omitidas.');
    }
  }

  const rec = data?.recommendation ?? null;

  return (
    <div className="recommender-grid">
      {/* Panel de Filtros */}
      <aside className="card filters-panel">
        <div className="filters-header">
          <h3>Filtros</h3>
          <button type="button" className="btn btn-ghost btn-sm" onClick={resetAllFilters}>
            Limpiar
          </button>
        </div>

        <div className="field">
          <label htmlFor="filter-country">País / Región</label>
          <select
            id="filter-country"
            className="select"
            value={countryCode}
            onChange={(e) => {
              setCountryCode(e.target.value);
              setSessionSeenIds([]);
            }}
          >
            {(countries.length > 0 ? countries : [{ code: 'ES', label: 'España (es-ES)' }]).map((c) => (
              <option key={c.code} value={c.code}>
                {c.label}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <div className="row-between">
            <label>Plataformas (suscripción)</label>
            <button type="button" className="btn btn-ghost btn-sm" style={{ padding: '2px 6px' }} onClick={onOpenProfile}>
              Editar perfil
            </button>
          </div>
          <div className="chip-group">
            {platforms.map((p) => {
              const active = selectedPlatformIds.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`chip ${active ? 'selected' : ''}`}
                  onClick={() => toggleItem(selectedPlatformIds, p.id, setSelectedPlatformIds)}
                >
                  <span
                    className="platform-dot"
                    style={{ background: p.brandColor || '#f4b942' }}
                  />
                  {p.name}
                </button>
              );
            })}
          </div>
          {selectedPlatformIds.length === 0 && (
            <span className="tiny">Mostrando todas las suscripciones del país.</span>
          )}
        </div>

        <div
          className="toggle-row"
          role="switch"
          aria-checked={onlyUnwatched}
          tabIndex={0}
          onClick={() => setOnlyUnwatched((v) => !v)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setOnlyUnwatched((v) => !v);
            }
          }}
        >
          <span>Solo películas no vistas aún</span>
          <div className={`switch ${onlyUnwatched ? 'on' : ''}`} />
        </div>

        <div
          className="toggle-row"
          role="switch"
          aria-checked={randomizeMode}
          tabIndex={0}
          onClick={() => setRandomizeMode((v) => !v)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setRandomizeMode((v) => !v);
            }
          }}
        >
          <span>Variedad aleatoria (acorde a tus gustos)</span>
          <div className={`switch ${randomizeMode ? 'on' : ''}`} />
        </div>

        <div className="field">
          <label>Idioma original</label>
          <div className="chip-group">
            {languages.map((lang) => (
              <button
                key={lang.code}
                type="button"
                className={`chip ${selectedLangs.includes(lang.code) ? 'selected' : ''}`}
                onClick={() => toggleItem(selectedLangs, lang.code, setSelectedLangs)}
              >
                {lang.label}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor="filter-dub">Audio / Subtítulos</label>
          <select
            id="filter-dub"
            className="select"
            value={dubMode}
            onChange={(e) => setDubMode(e.target.value as 'any' | 'dubbed_es' | 'original_only')}
          >
            <option value="any">Cualquier pista de audio</option>
            <option value="dubbed_es">Con audio en español (nativo o doblado)</option>
            <option value="original_only">Priorizar versión original</option>
          </select>
          <label className="tiny" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={requireSpanishSubtitles}
              onChange={(e) => setRequireSpanishSubtitles(e.target.checked)}
            />
            Exigir subtítulos en español (o audio en español)
          </label>
        </div>

        <div className="field">
          <label>
            Géneros <span className="tiny">(1 clic: incluir · 2 clics: excluir)</span>
          </label>
          <div className="chip-group">
            {genres.map((g) => {
              const cls = includeGenres.includes(g)
                ? 'chip selected'
                : excludeGenres.includes(g)
                  ? 'chip excluded'
                  : 'chip';
              return (
                <button key={g} type="button" className={cls} onClick={() => cycleGenre(g)}>
                  {g}
                </button>
              );
            })}
          </div>
        </div>

        {/* Filtro activable por Actor/es */}
        <div className="stack-sm">
          <div
            className="toggle-row"
            role="switch"
            aria-checked={actorFilterEnabled}
            tabIndex={0}
            onClick={() => setActorFilterEnabled((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setActorFilterEnabled((v) => !v);
              }
            }}
          >
            <span>Filtrar por actor/es</span>
            <div className={`switch ${actorFilterEnabled ? 'on' : ''}`} />
          </div>

          {actorFilterEnabled && (
            <div className="stack-sm" style={{ gap: 8 }}>
              <input
                type="search"
                className="input"
                placeholder="Buscar actor/actriz..."
                value={actorSearch}
                onChange={(e) => setActorSearch(e.target.value)}
              />
              {selectedActors.length > 0 && (
                <div className="chip-group">
                  {selectedActors.map((actor) => (
                    <button
                      key={actor}
                      type="button"
                      className="chip selected"
                      onClick={() => toggleItem(selectedActors, actor, setSelectedActors)}
                    >
                      {actor} ✕
                    </button>
                  ))}
                </div>
              )}
              {selectedActors.length > 1 && (
                <select
                  className="select"
                  value={actorsMatch}
                  onChange={(e) => setActorsMatch(e.target.value as 'any' | 'all')}
                >
                  <option value="any">Sale al menos uno de los actores</option>
                  <option value="all">Salen todos los actores elegidos</option>
                </select>
              )}
              <div className="chip-group" style={{ maxHeight: 112, overflowY: 'auto' }}>
                {availableActors
                  .filter(
                    (a) =>
                      !selectedActors.includes(a) &&
                      a.toLowerCase().includes(actorSearch.trim().toLowerCase())
                  )
                  .slice(0, 24)
                  .map((actor) => (
                    <button
                      key={actor}
                      type="button"
                      className="chip"
                      onClick={() => toggleItem(selectedActors, actor, setSelectedActors)}
                    >
                      + {actor}
                    </button>
                  ))}
              </div>
            </div>
          )}
        </div>

        {/* Filtro activable por Director */}
        <div className="stack-sm">
          <div
            className="toggle-row"
            role="switch"
            aria-checked={directorFilterEnabled}
            tabIndex={0}
            onClick={() => setDirectorFilterEnabled((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setDirectorFilterEnabled((v) => !v);
              }
            }}
          >
            <span>Filtrar por director</span>
            <div className={`switch ${directorFilterEnabled ? 'on' : ''}`} />
          </div>

          {directorFilterEnabled && (
            <div className="stack-sm" style={{ gap: 8 }}>
              <input
                type="search"
                className="input"
                placeholder="Buscar director/a..."
                value={directorSearch}
                onChange={(e) => setDirectorSearch(e.target.value)}
              />
              {selectedDirectors.length > 0 && (
                <div className="chip-group">
                  {selectedDirectors.map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      className="chip selected"
                      onClick={() => toggleItem(selectedDirectors, dir, setSelectedDirectors)}
                    >
                      {dir} ✕
                    </button>
                  ))}
                </div>
              )}
              <div className="chip-group" style={{ maxHeight: 112, overflowY: 'auto' }}>
                {availableDirectors
                  .filter(
                    (d) =>
                      !selectedDirectors.includes(d) &&
                      d.toLowerCase().includes(directorSearch.trim().toLowerCase())
                  )
                  .slice(0, 24)
                  .map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      className="chip"
                      onClick={() => toggleItem(selectedDirectors, dir, setSelectedDirectors)}
                    >
                      + {dir}
                    </button>
                  ))}
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setShowAdvancedFilters((v) => !v)}
        >
          {showAdvancedFilters ? '▲ Ocultar año, duración y nota' : '▼ Más filtros (año, duración, nota)'}
        </button>

        {showAdvancedFilters && (
          <div className="stack-sm">
            <div className="filter-row-2">
              <div className="field">
                <label htmlFor="filter-yfrom">Año desde</label>
                <input
                  id="filter-yfrom"
                  className="input"
                  type="number"
                  min={1920}
                  max={2030}
                  placeholder="1990"
                  value={yearFrom}
                  onChange={(e) => setYearFrom(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="filter-yto">Año hasta</label>
                <input
                  id="filter-yto"
                  className="input"
                  type="number"
                  min={1920}
                  max={2030}
                  placeholder="2025"
                  value={yearTo}
                  onChange={(e) => setYearTo(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="filter-runtime">Duración máxima (min)</label>
              <input
                id="filter-runtime"
                className="input"
                type="number"
                min={60}
                max={300}
                placeholder="Ej. 140"
                value={maxRuntime}
                onChange={(e) => setMaxRuntime(e.target.value)}
              />
            </div>

            <div className="filter-row-2">
              <div className="field">
                <label htmlFor="filter-minrating">Nota mínima</label>
                <select
                  id="filter-minrating"
                  className="select"
                  value={minRating}
                  onChange={(e) => setMinRating(e.target.value)}
                >
                  <option value="0">Cualquiera</option>
                  <option value="6">≥ 6.0</option>
                  <option value="7">≥ 7.0</option>
                  <option value="7.5">≥ 7.5</option>
                  <option value="8">≥ 8.0</option>
                  <option value="8.5">≥ 8.5</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="filter-rsource">Fuente nota</label>
                <select
                  id="filter-rsource"
                  className="select"
                  value={ratingSource}
                  onChange={(e) => setRatingSource(e.target.value as 'combined' | 'tmdb' | 'imdb')}
                >
                  <option value="combined">Media TMDb/IMDb</option>
                  <option value="tmdb">Solo TMDb</option>
                  <option value="imdb">Solo IMDb</option>
                </select>
              </div>
            </div>
          </div>
        )}

        <button
          type="button"
          className="btn btn-primary"
          disabled={loadingRec}
          onClick={() => {
            setSessionSeenIds([]);
            setFeedbackMessage(null);
            void fetchNext({ resetSession: true });
          }}
        >
          {loadingRec ? 'Buscando...' : 'Aplicar filtros y recomendar'}
        </button>
      </aside>

      {/* Columna principal: Tarjeta de recomendación */}
      <section className="stack-md">
        {/* Resumen del perfil de gusto */}
        {data?.tasteSummary && (
          <div className="card" style={{ padding: '14px 18px' }}>
            <div className="row-between">
              <div className="stack-sm" style={{ gap: 4 }}>
                <span className="tiny" style={{ textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  Tu radar de afinidad
                </span>
                <div className="chip-group" style={{ alignItems: 'center' }}>
                  <span className="badge badge-gold">{data.tasteSummary.watchedCount} vistas</span>
                  {data.tasteSummary.averageRating !== null && (
                    <span className="badge badge-teal">Media {data.tasteSummary.averageRating}/10</span>
                  )}
                  {data.tasteSummary.topGenres.slice(0, 3).map((g) => (
                    <span key={g} className="badge">
                      {g}
                    </span>
                  ))}
                  {data.tasteSummary.topDirectors.slice(0, 1).map((d) => (
                    <span key={d} className="badge badge-blue">
                      Dir: {d}
                    </span>
                  ))}
                  {data.tasteSummary.topActors.slice(0, 1).map((a) => (
                    <span key={a} className="badge badge-teal">
                      Reparto: {a}
                    </span>
                  ))}
                </div>
              </div>
              <span className="tiny">{data.totalCandidates} candidatas disponibles</span>
            </div>
          </div>
        )}

        {feedbackMessage && <div className="alert alert-success">{feedbackMessage}</div>}
        {error && <div className="alert alert-error">{error}</div>}

        {loadingRec && !rec ? (
          <div className="card" style={{ padding: 48, textAlign: 'center' }}>
            <p className="muted">Analizando tu historial y tus plataformas...</p>
          </div>
        ) : !rec ? (
          <div className="card card-elevated" style={{ padding: 36, textAlign: 'center' }}>
            <h3>No encontramos películas con esos filtros</h3>
            <p className="muted" style={{ marginTop: 10 }}>
              Prueba a relajar los filtros de idioma, género, duración o plataformas para descubrir más títulos.
            </p>
            <div className="feedback-actions" style={{ justifyContent: 'center', marginTop: 18 }}>
              <button type="button" className="btn btn-primary" onClick={resetAllFilters}>
                Restablecer filtros
              </button>
              {data && data.skippedCount > 0 && (
                <button type="button" className="btn" onClick={handleResetSkipped}>
                  Restaurar omitidas ({data.skippedCount})
                </button>
              )}
            </div>
          </div>
        ) : (
          <article className="card card-elevated rec-card">
            <div className="rec-hero">
              <div>
                <MoviePoster
                  title={rec.title}
                  originalLanguage={rec.originalLanguage}
                  year={rec.year}
                  director={rec.director}
                  genres={rec.genres}
                  posterUrl={rec.posterUrl}
                />
              </div>

              <div className="rec-meta">
                <div className="rec-title-row">
                  <div>
                    <h2 className="rec-title">{rec.title}</h2>
                    {rec.originalTitle && rec.originalTitle !== rec.title && (
                      <div className="rec-original-title">
                        {rec.originalTitle} · {rec.originalLanguageLabel}
                      </div>
                    )}
                  </div>
                  <div className="match-pill">{rec.matchScore}% afinidad</div>
                </div>

                <div className="ratings-row">
                  {rec.tmdbRating !== null && (
                    <span className="badge badge-gold">TMDb ★ {rec.tmdbRating.toFixed(1)}</span>
                  )}
                  {rec.imdbRating !== null && (
                    <span className="badge badge-gold">IMDb ★ {rec.imdbRating.toFixed(1)}</span>
                  )}
                  {rec.year && <span className="badge">{rec.year}</span>}
                  {rec.runtime && <span className="badge">{rec.runtime} min</span>}
                  <span className="badge badge-blue">VO: {rec.originalLanguageLabel}</span>
                  {rec.alreadyWatched && (
                    <span className="badge badge-teal">
                      Ya vista{rec.userRating ? ` (${rec.userRating}/10)` : ''}
                    </span>
                  )}
                </div>

                <div className="chip-group">
                  {rec.genres.map((g) => (
                    <span key={g} className="chip static">
                      {g}
                    </span>
                  ))}
                </div>

                <p className="synopsis">
                  {rec.synopsis || 'Sin sinopsis disponible en español todavía.'}
                </p>

                <div className="details-grid">
                  {rec.director && (
                    <div>
                      <strong>Dirección:</strong> {rec.director}
                    </div>
                  )}
                  {rec.cast.length > 0 && (
                    <div>
                      <strong>Reparto:</strong> {rec.cast.slice(0, 5).join(', ')}
                    </div>
                  )}
                </div>

                {rec.reasons.length > 0 && (
                  <div className="reasons-box">
                    <h4>Por qué encaja contigo</h4>
                    <ul>
                      {rec.reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="stack-sm" style={{ gap: 6 }}>
                  <span className="tiny" style={{ textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                    Disponible en suscripción ({countryCode})
                  </span>
                  <div className="platform-pills">
                    {rec.platforms.map((p) => (
                      <a
                        key={`${p.platformId}-${p.availabilityType}`}
                        href={p.deepLink || '#'}
                        target="_blank"
                        rel="noreferrer"
                        className="platform-link"
                      >
                        <span
                          className="platform-dot"
                          style={{ background: p.brandColor || '#2ec4b6' }}
                        />
                        {p.name}
                        <span className="tiny">↗</span>
                      </a>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Bloque de Feedback Post-Recomendación (Req. 6) */}
            <div className="feedback-panel">
              <div className="feedback-question">¿Ya has visto esta película?</div>

              {answeredSeen === 'idle' && (
                <div className="feedback-actions">
                  <button
                    type="button"
                    className="btn btn-success"
                    disabled={submittingFeedback || loadingRec}
                    onClick={() => {
                      setUserRating(rec.userRating ?? 8);
                      setAnsweredSeen('yes');
                    }}
                  >
                    ✓ Sí, ya la he visto
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={submittingFeedback || loadingRec}
                    onClick={() => setAnsweredSeen('no')}
                  >
                    No la he visto aún
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={submittingFeedback || loadingRec}
                    onClick={() => void handlePassMovie()}
                  >
                    ↻ No me apetece ahora · Otra película
                  </button>
                </div>
              )}

              {answeredSeen === 'yes' && (
                <div className="stack-sm">
                  <RatingSlider
                    value={userRating}
                    onChange={setUserRating}
                    label="¿Qué nota le pones del 1 al 10?"
                  />
                  <div className="feedback-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={submittingFeedback}
                      onClick={() => void submitFeedback('watched')}
                    >
                      {submittingFeedback ? 'Guardando...' : 'Guardar en mis vistas y ver otra'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={submittingFeedback}
                      onClick={() => setAnsweredSeen('idle')}
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              )}

              {answeredSeen === 'no' && (
                <div className="stack-sm">
                  <p className="muted">¿Qué prefieres hacer con «{rec.title}»?</p>
                  <div className="feedback-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={submittingFeedback || loadingRec}
                      onClick={() => void handlePassMovie()}
                    >
                      La veré luego / Siguiente recomendación
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={submittingFeedback}
                      onClick={() => void submitFeedback('not_interested')}
                    >
                      No me interesa
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={submittingFeedback}
                      onClick={() => setAnsweredSeen('idle')}
                    >
                      Volver
                    </button>
                  </div>
                </div>
              )}
            </div>
          </article>
        )}
      </section>
    </div>
  );
}
