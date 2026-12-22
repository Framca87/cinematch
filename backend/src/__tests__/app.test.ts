import AdmZip from 'adm-zip';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createDbClient, type DbClient } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { seedDatabase } from '../db/seed.js';
import { ImdbConnector } from '../ingestion/connectors/imdbConnector.js';
import { JustWatchConnector } from '../ingestion/connectors/justwatchConnector.js';
import { SourceGuard } from '../ingestion/rateLimiter.js';
import { mergeLetterboxdEntries, scaleLetterboxdRating } from '../letterboxd/parser.js';
import {
  ACTOR_PROFILE_WEIGHTS,
  ACTOR_SCORE_MULTIPLIERS,
  computeRecencyFactor,
  computeRewatchAdjustment,
} from '../recommendations/engine.js';

describe('CineMatch API & Seguridad End-to-End', () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>['app'];

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = await createDbClient('memory://');
    await runMigrations(db);
    await seedDatabase(db);
    ({ app } = createApp(db));
  });

  afterAll(async () => {
    await db.close();
  });

  it('responde OK en /api/health', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.db).toBe('pglite');
  });

  it('normaliza email, hashea contraseña con bcrypt, usa cookie HttpOnly y evita enumeración', async () => {
    const reg1 = await request(app)
      .post('/api/auth/register')
      .send({
        email: '  Ana.Cine@Example.COM  ',
        password: 'Password123',
        displayName: 'Ana',
      });

    expect(reg1.status).toBe(201);
    expect(reg1.body.user.email).toBe('ana.cine@example.com');
    expect(reg1.body.user.password_hash).toBeUndefined();
    expect(reg1.body.user.passwordHash).toBeUndefined();

    const setCookies = reg1.headers['set-cookie'] as unknown as string[];
    expect(Array.isArray(setCookies)).toBe(true);
    const cookieHeader = setCookies.join('; ');
    expect(cookieHeader).toMatch(/HttpOnly/i);
    expect(cookieHeader).toMatch(/SameSite=Lax/i);

    // Verificar hash en DB
    const dbUser = await db.query<{ email: string; password_hash: string }>(
      'SELECT email, password_hash FROM users WHERE email = $1',
      ['ana.cine@example.com']
    );
    expect(dbUser.rows).toHaveLength(1);
    expect(dbUser.rows[0].password_hash).not.toBe('Password123');
    expect(await bcrypt.compare('Password123', dbUser.rows[0].password_hash)).toBe(true);

    // Registro duplicado (diferente capitalización/espacios) devuelve error genérico
    const regDup = await request(app)
      .post('/api/auth/register')
      .send({
        email: 'ana.cine@example.com',
        password: 'AnotherPassword123',
      });
    expect(regDup.status).toBe(400);
    expect(regDup.body.error.toLowerCase()).not.toContain('ya existe');
    expect(regDup.body.error.toLowerCase()).not.toContain('duplicad');

    // Login erróneo devuelve exactamente el mismo mensaje que correo inexistente
    const badPass = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ana.cine@example.com', password: 'WrongPassword1' });
    const badEmail = await request(app)
      .post('/api/auth/login')
      .send({ email: 'noexiste@example.com', password: 'WrongPassword1' });
    expect(badPass.status).toBe(401);
    expect(badEmail.status).toBe(401);
    expect(badPass.body.error).toBe(badEmail.body.error);

    // Recuperación de contraseña siempre responde idéntico
    const forgot1 = await request(app).post('/api/auth/forgot-password').send({ email: 'ana.cine@example.com' });
    const forgot2 = await request(app).post('/api/auth/forgot-password').send({ email: 'desconocido@example.com' });
    expect(forgot1.status).toBe(200);
    expect(forgot2.status).toBe(200);
    expect(forgot1.body.message).toBe(forgot2.body.message);
  });

  it('mantiene la lista de usuarios privada y aísla datos entre usuarios', async () => {
    const noList = await request(app).get('/api/users');
    expect(noList.status).toBe(404);

    const agentA = request.agent(app);
    const agentB = request.agent(app);

    await agentA.post('/api/auth/register').send({ email: 'user.a@example.com', password: 'Password123' });
    await agentB.post('/api/auth/register').send({ email: 'user.b@example.com', password: 'Password123' });

    // Buscar una película y añadirla al historial de A
    const searchRes = await agentA.get('/api/movies/search?q=Parásitos');
    expect(searchRes.status).toBe(200);
    const parasiteId = searchRes.body.results[0].id as string;

    const addRes = await agentA.post('/api/watched').send({
      movieId: parasiteId,
      rating: 10,
      source: 'manual',
    });
    expect(addRes.status).toBe(201);

    // B no ve la película de A en su historial ni puede editarla o borrarla
    const bWatched = await agentB.get('/api/watched');
    expect(bWatched.status).toBe(200);
    expect(bWatched.body.items).toHaveLength(0);

    const bPatch = await agentB.patch(`/api/watched/${parasiteId}`).send({ rating: 1 });
    expect(bPatch.status).toBe(404);

    const bDelete = await agentB.delete(`/api/watched/${parasiteId}`);
    expect(bDelete.status).toBe(404);

    // Confirmar que A sigue teniendo su película con nota 10
    const aWatched = await agentA.get('/api/watched');
    expect(aWatched.body.items).toHaveLength(1);
    expect(aWatched.body.items[0].rating).toBe(10);
  });

  it('filtra recomendaciones por plataforma, idioma original, género, duración y nota mínima', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ email: 'filtros@example.com', password: 'Password123' });

    const meta = await agent.get('/api/movies/metadata?country=ES');
    expect(meta.status).toBe(200);
    const netflix = meta.body.platforms.find((p: { slug: string }) => p.slug === 'netflix');
    expect(netflix).toBeDefined();

    // Guardar Netflix como plataforma contratada
    const savePlat = await agent.put('/api/profile/platforms').send({
      platformIds: [netflix.id],
      countryCode: 'ES',
    });
    expect(savePlat.status).toBe(200);

    // Pedir película japonesa en Netflix, con audio en español (nativo o doblado), duración <= 135 y nota >= 8
    const recRes = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      onlyUnwatched: true,
      originalLanguages: ['ja'],
      dubMode: 'dubbed_es',
      maxRuntime: 135,
      minRating: 8.0,
      ratingSource: 'combined',
    });

    expect(recRes.status).toBe(200);
    const rec = recRes.body.recommendation;
    expect(rec).not.toBeNull();
    expect(rec.originalLanguage).toBe('ja');
    expect(rec.runtime).toBeLessThanOrEqual(135);
    expect(rec.combinedRating).toBeGreaterThanOrEqual(8.0);
    expect(rec.platforms.some((p: { slug: string }) => p.slug === 'netflix')).toBe(true);
    expect(rec.availableLanguages.audio).toContain('es');

    // Excluir género Animación debería excluir Chihiro / Your Name / Mononoke
    const excludedRes = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      onlyUnwatched: true,
      originalLanguages: ['ja'],
      excludeGenres: ['Animación'],
    });
    expect(excludedRes.status).toBe(200);
    if (excludedRes.body.recommendation) {
      expect(excludedRes.body.recommendation.genres).not.toContain('Animación');
    }
  });

  it('ejecuta el flujo post-recomendación (vista+nota, omitir, no me interesa) y recalcula', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ email: 'feedback@example.com', password: 'Password123' });

    const first = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      onlyUnwatched: true,
    });
    const firstMovie = first.body.recommendation;
    expect(firstMovie).not.toBeNull();

    // 1) Marcar como vista con calificación 9
    const fbWatched = await agent.post('/api/recommendations/feedback').send({
      movieId: firstMovie.id,
      status: 'watched',
      rating: 9,
    });
    expect(fbWatched.status).toBe(200);

    // Debe aparecer en "Mis películas vistas" con source='recommendation' y rating=9
    const watched = await agent.get('/api/watched');
    expect(watched.body.items.some((i: { movieId: string; source: string; rating: number }) =>
      i.movieId === firstMovie.id && i.source === 'recommendation' && i.rating === 9
    )).toBe(true);

    // 2) Siguiente recomendación NO debe repetir la ya vista
    const second = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      onlyUnwatched: true,
    });
    const secondMovie = second.body.recommendation;
    expect(secondMovie).not.toBeNull();
    expect(secondMovie.id).not.toBe(firstMovie.id);

    // 3) Marcar segunda como "No me interesa"
    const fbNo = await agent.post('/api/recommendations/feedback').send({
      movieId: secondMovie.id,
      status: 'not_interested',
    });
    expect(fbNo.status).toBe(200);

    // Incluso con onlyUnwatched=false, NO debe volver a sugerirla
    const third = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      onlyUnwatched: false,
    });
    expect(third.body.recommendation.id).not.toBe(secondMovie.id);
  });

  it('permite pasar a otra película en la sesión sin penalizarla en futuras recomendaciones', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ email: 'pass.movie@example.com', password: 'Password123' });

    const firstRes = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      onlyUnwatched: true,
    });
    expect(firstRes.status).toBe(200);
    const first = firstRes.body.recommendation;
    expect(first).not.toBeNull();

    // Pasar la primera película solo en esta sesión (excludeMovieIds)
    const secondRes = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      onlyUnwatched: true,
      excludeMovieIds: [first.id],
    });
    expect(secondRes.status).toBe(200);
    const second = secondRes.body.recommendation;
    expect(second).not.toBeNull();
    expect(second.id).not.toBe(first.id);

    // No debe haberse guardado ninguna penalización en recommendation_feedback
    const userRow = await db.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1',
      ['pass.movie@example.com']
    );
    const fbRows = await db.query(
      'SELECT * FROM recommendation_feedback WHERE user_id = $1',
      [userRow.rows[0].id]
    );
    expect(fbRows.rows).toHaveLength(0);

    // En otro momento (sin excludeMovieIds), la primera película vuelve a aparecer con el mismo matchScore
    const laterRes = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      onlyUnwatched: true,
    });
    expect(laterRes.status).toBe(200);
    expect(laterRes.body.recommendation.id).toBe(first.id);
    expect(laterRes.body.recommendation.matchScore).toBe(first.matchScore);
  });

  it('importa exportación ZIP de Letterboxd, convierte escala 0.5–5 a 1–10 y evita duplicados', async () => {
    expect(scaleLetterboxdRating(0.5)).toBe(1);
    expect(scaleLetterboxdRating(3.5)).toBe(7);
    expect(scaleLetterboxdRating(4.5)).toBe(9);
    expect(scaleLetterboxdRating(5)).toBe(10);

    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ email: 'lb@example.com', password: 'Password123' });

    // Añadir "Parásitos" manualmente con nota 9 primero
    const searchRes = await agent.get('/api/movies/search?q=Parásitos');
    const parasiteId = searchRes.body.results[0].id as string;
    await agent.post('/api/watched').send({ movieId: parasiteId, rating: 9, source: 'manual' });

    // Crear ZIP real simulando exportación de Letterboxd
    const zip = new AdmZip();
    zip.addFile(
      'ratings.csv',
      Buffer.from(
        [
          'Date,Name,Year,Letterboxd URI,Rating',
          '2025-11-10,Parásitos,2019,https://boxd.it/1,4.0',
          '2025-12-01,Oldboy,2003,https://boxd.it/2,4.5',
          '2025-12-15,Amélie,2001,https://boxd.it/3,3.5',
        ].join('\n'),
        'utf8'
      )
    );

    const importRes = await agent
      .post('/api/letterboxd/import')
      .attach('file', zip.toBuffer(), 'letterboxd-export.zip');

    expect(importRes.status).toBe(200);
    expect(importRes.body.summary.totalParsed).toBe(3);
    expect(importRes.body.summary.imported).toBe(2);
    expect(importRes.body.summary.skippedDuplicates).toBe(1);

    const watched = await agent.get('/api/watched');
    expect(watched.body.items).toHaveLength(3);

    const parasiteEntry = watched.body.items.find((i: { title: string }) => i.title === 'Parásitos');
    expect(parasiteEntry.source).toBe('manual');
    expect(parasiteEntry.rating).toBe(9); // Conserva nota manual

    const oldboyEntry = watched.body.items.find((i: { title: string }) => i.title === 'Oldboy');
    expect(oldboyEntry.source).toBe('letterboxd');
    expect(oldboyEntry.rating).toBe(9); // 4.5 * 2

    const amelieEntry = watched.body.items.find((i: { title: string }) => i.title === 'Amélie');
    expect(amelieEntry.source).toBe('letterboxd');
    expect(amelieEntry.rating).toBe(7); // 3.5 * 2
  });

  it('aplica fallback seguro cuando IMDb o JustWatch devuelven 403/503', async () => {
    const failingFetch: typeof fetch = async () =>
      new Response('Forbidden', { status: 403 });

    const guard = new SourceGuard({ tmdb: 0, imdb: 0, justwatch: 0, letterboxd: 0 }, 2, 1000);
    const imdb = new ImdbConnector(failingFetch, guard);
    const justwatch = new JustWatchConnector(failingFetch, guard);

    expect(await imdb.fetchMovieEnrichment('tt6751668')).toBeNull();
    expect(await justwatch.fetchRegionalOffers('Parásitos', 2019, 'ES')).toBeNull();
    expect(guard.getCircuitStatus('imdb').open).toBe(true);
    expect(guard.getCircuitStatus('justwatch').open).toBe(true);
  });

  it('incluye RTVE Play, las plataformas gratuitas de TV española y RaiPlay con disponibilidad', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ email: 'tv.gratis@example.com', password: 'Password123' });

    const metaEs = await agent.get('/api/movies/metadata?country=ES');
    expect(metaEs.status).toBe(200);
    const esSlugs = metaEs.body.platforms.map((p: { slug: string }) => p.slug);

    for (const slug of [
      'rtve-play',
      'atresplayer',
      'mitele',
      '3cat',
      'eitb-primeran',
      'canalsur-mas',
      'agalega',
      'a-punt',
      'telemadrid',
      'aragon-tv',
      'tivify',
      'pluto-tv',
      'rakuten-tv',
      'raiplay',
    ]) {
      expect(esSlugs).toContain(slug);
    }

    const rtve = metaEs.body.platforms.find((p: { slug: string }) => p.slug === 'rtve-play');
    const recRtve = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      platformIds: [rtve.id],
      onlyUnwatched: true,
    });
    expect(recRtve.status).toBe(200);
    expect(recRtve.body.recommendation).not.toBeNull();
    expect(recRtve.body.recommendation.platforms.some((p: { slug: string }) => p.slug === 'rtve-play')).toBe(true);

    const metaIt = await agent.get('/api/movies/metadata?country=IT');
    expect(metaIt.status).toBe(200);
    const raiIt = metaIt.body.platforms.find((p: { slug: string }) => p.slug === 'raiplay');
    expect(raiIt).toBeDefined();

    const recRai = await agent.post('/api/recommendations/next').send({
      countryCode: 'IT',
      platformIds: [raiIt.id],
      onlyUnwatched: true,
    });
    expect(recRai.status).toBe(200);
    expect(recRai.body.recommendation).not.toBeNull();
    expect(recRai.body.recommendation.platforms.some((p: { slug: string }) => p.slug === 'raiplay')).toBe(true);
  });

  it('pondera por recencia y usa 5 pesos individuales decrecientes para el reparto', () => {
    // 5 variables individuales de reparto estrictamente decrecientes
    expect(ACTOR_PROFILE_WEIGHTS).toHaveLength(5);
    expect(ACTOR_SCORE_MULTIPLIERS).toHaveLength(5);
    for (let i = 0; i < 4; i++) {
      expect(ACTOR_PROFILE_WEIGHTS[i]).toBeGreaterThan(ACTOR_PROFILE_WEIGHTS[i + 1]);
      expect(ACTOR_SCORE_MULTIPLIERS[i]).toBeGreaterThan(ACTOR_SCORE_MULTIPLIERS[i + 1]);
    }

    // Decaimiento temporal: hoy (~1.0) > 1 año (~0.68) > 4 años (~0.39) >= suelo 0.35
    const now = Date.parse('2026-12-22T00:00:00Z');
    const today = computeRecencyFactor(new Date(now), now);
    const oneYearAgo = computeRecencyFactor(new Date(now - 365 * 86_400_000), now);
    const fourYearsAgo = computeRecencyFactor(new Date(now - 4 * 365 * 86_400_000), now);
    const twentyYearsAgo = computeRecencyFactor(new Date(now - 20 * 365 * 86_400_000), now);

    expect(today).toBeCloseTo(1.0, 2);
    expect(oneYearAgo).toBeCloseTo(0.675, 2);
    expect(today).toBeGreaterThan(oneYearAgo);
    expect(oneYearAgo).toBeGreaterThan(fourYearsAgo);
    expect(twentyYearsAgo).toBeGreaterThanOrEqual(0.35);
    expect(computeRecencyFactor(null, now)).toBeCloseTo(0.65, 2);
  });

  it('aplica aleatoriedad controlada dentro del top cuando randomize=true', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ email: 'random.rec@example.com', password: 'Password123' });

    const picks = new Set<string>();
    for (let i = 0; i < 18; i++) {
      const res = await agent.post('/api/recommendations/next').send({
        countryCode: 'ES',
        onlyUnwatched: true,
        randomize: true,
      });
      expect(res.status).toBe(200);
      expect(res.body.recommendation).not.toBeNull();
      expect(Array.isArray(res.body.tasteSummary.topActors)).toBe(true);
      picks.add(res.body.recommendation.id);
    }

    // Con 18 tiradas sobre el top 5, deben aparecer al menos 2 películas distintas
    expect(picks.size).toBeGreaterThanOrEqual(2);
  });

  it('filtra recomendaciones por actor/es y por director', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ email: 'cast.dir@example.com', password: 'Password123' });

    const meta = await agent.get('/api/movies/metadata?country=ES');
    expect(meta.status).toBe(200);
    expect(meta.body.actors).toContain('Ricardo Darín');
    expect(meta.body.directors).toContain('Denis Villeneuve');

    // Filtrar por actor
    const byActor = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      onlyUnwatched: true,
      actors: ['Ricardo Darín'],
      actorsMatch: 'any',
      randomize: false,
    });
    expect(byActor.status).toBe(200);
    expect(byActor.body.recommendation).not.toBeNull();
    expect(byActor.body.recommendation.cast).toContain('Ricardo Darín');

    // Filtrar por director
    const byDirector = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      onlyUnwatched: true,
      directors: ['Denis Villeneuve'],
      randomize: false,
    });
    expect(byDirector.status).toBe(200);
    expect(byDirector.body.recommendation).not.toBeNull();
    expect(byDirector.body.recommendation.director).toBe('Denis Villeneuve');
  });

  it('nunca se queda sin ideas, respeta siempre la plataforma elegida y no repite en la misma sesión', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ email: 'never.empty@example.com', password: 'Password123' });

    const meta = await agent.get('/api/movies/metadata?country=ES');
    const rtve = meta.body.platforms.find((p: { slug: string }) => p.slug === 'rtve-play');
    expect(rtve).toBeDefined();

    // Filtro imposible combinado con plataforma concreta: relaja filtros pero NUNCA sale de RTVE Play
    const impossible = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      platformIds: [rtve.id],
      onlyUnwatched: true,
      directors: ['Director Que No Existe'],
      minRating: 9.9,
      maxRuntime: 35,
      randomize: false,
    });
    expect(impossible.status).toBe(200);
    expect(impossible.body.recommendation).not.toBeNull();
    expect(impossible.body.relaxedFilters).toBe(true);
    expect(typeof impossible.body.fallbackReason).toBe('string');
    expect(
      impossible.body.recommendation.platforms.some((p: { slug: string }) => p.slug === 'rtve-play')
    ).toBe(true);

    // Pasar 6 películas en la misma sesión: ninguna debe repetirse
    const seenInSession: string[] = [];
    for (let i = 0; i < 6; i++) {
      const next = await agent.post('/api/recommendations/next').send({
        countryCode: 'ES',
        onlyUnwatched: true,
        excludeMovieIds: seenInSession,
        randomize: false,
      });
      expect(next.status).toBe(200);
      const id = next.body.recommendation.id as string;
      expect(seenInSession).not.toContain(id);
      seenInSession.push(id);
    }
    expect(new Set(seenInSession).size).toBe(6);
  });

  it('permite listar y eliminar películas de not_interested', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ email: 'restore.ni@example.com', password: 'Password123' });

    const first = await agent.post('/api/recommendations/next').send({
      countryCode: 'ES',
      onlyUnwatched: true,
      randomize: false,
    });
    const movieId = first.body.recommendation.id as string;

    await agent.post('/api/recommendations/feedback').send({
      movieId,
      status: 'not_interested',
    });

    const list1 = await agent.get('/api/recommendations/not-interested');
    expect(list1.status).toBe(200);
    expect(list1.body.items.some((i: { movieId: string }) => i.movieId === movieId)).toBe(true);

    const del = await agent.delete(`/api/recommendations/not-interested/${movieId}`);
    expect(del.status).toBe(200);
    expect(del.body.restored).toBe(true);

    const list2 = await agent.get('/api/recommendations/not-interested');
    expect(list2.body.items.some((i: { movieId: string }) => i.movieId === movieId)).toBe(false);
  });

  it('pondera inversamente películas ya vistas y usa solo la última calificación ante re-visionados', async () => {
    const now = Date.parse('2026-12-22T00:00:00Z');
    const seenYesterday = computeRewatchAdjustment(new Date(now - 1 * 86_400_000), 9, now);
    const seenSixMonths = computeRewatchAdjustment(new Date(now - 180 * 86_400_000), 9, now);
    const seenThreeYears = computeRewatchAdjustment(new Date(now - 3 * 365 * 86_400_000), 9, now);

    // Cuanto más tiempo lleve sin verse, mejor puntuación de re-visionado
    expect(seenThreeYears.scoreDelta).toBeGreaterThan(seenSixMonths.scoreDelta);
    expect(seenSixMonths.scoreDelta).toBeGreaterThan(seenYesterday.scoreDelta);
    expect(seenThreeYears.scoreDelta).toBeGreaterThan(0);

    // Letterboxd merge: si aparece dos veces, conserva la última fecha y última calificación
    const merged = mergeLetterboxdEntries([
      {
        title: 'Oldboy',
        year: 2003,
        rating1To10: 9,
        watchedAt: new Date('2026-06-01T00:00:00Z'),
        tmdbId: 670,
      },
      {
        title: 'Oldboy',
        year: 2003,
        rating1To10: 4,
        watchedAt: new Date('2021-01-10T00:00:00Z'),
        tmdbId: 670,
      },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].rating1To10).toBe(9);
    expect(merged[0].watchedAt?.toISOString().startsWith('2026-06-01')).toBe(true);

    // En POST /api/watched, un visionado más reciente reemplaza la nota y uno más antiguo no la pisa
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ email: 'rewatch.latest@example.com', password: 'Password123' });
    const search = await agent.get('/api/movies/search?q=Oldboy');
    const oldboyId = search.body.results[0].id as string;

    await agent.post('/api/watched').send({
      movieId: oldboyId,
      rating: 5,
      watchedAt: '2023-05-01',
      source: 'manual',
    });
    await agent.post('/api/watched').send({
      movieId: oldboyId,
      rating: 9,
      watchedAt: '2026-10-01',
      source: 'manual',
    });
    // Visionado más antiguo posterior no debe pisar la última nota (9)
    await agent.post('/api/watched').send({
      movieId: oldboyId,
      rating: 3,
      watchedAt: '2020-02-01',
      source: 'manual',
    });

    const watched = await agent.get('/api/watched');
    const item = watched.body.items.find((i: { movieId: string }) => i.movieId === oldboyId);
    expect(item.rating).toBe(9);
    expect(String(item.watchedAt).startsWith('2026-10-01')).toBe(true);
  });
});
