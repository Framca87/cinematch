import { useState } from 'react';

interface MoviePosterProps {
  title: string;
  originalLanguage: string;
  year?: number | null;
  director?: string | null;
  genres?: string[];
  posterUrl?: string | null;
  compact?: boolean;
}

const PALETTES = [
  'linear-gradient(155deg, #2b2d42 0%, #8d2f45 100%)',
  'linear-gradient(155deg, #0f2027 0%, #2c5364 100%)',
  'linear-gradient(155deg, #1a1b41 0%, #6b3fa0 100%)',
  'linear-gradient(155deg, #1e2a38 0%, #b5651d 100%)',
  'linear-gradient(155deg, #0d2b2b 0%, #1d7874 100%)',
  'linear-gradient(155deg, #2e1a2b 0%, #c0394f 100%)',
  'linear-gradient(155deg, #141e30 0%, #243b55 100%)',
  'linear-gradient(155deg, #2b1d0e 0%, #8a5a19 100%)',
];

function pickGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return PALETTES[hash % PALETTES.length];
}

export function MoviePoster({
  title,
  originalLanguage,
  year,
  director,
  genres,
  posterUrl,
  compact = false,
}: MoviePosterProps) {
  const [failed, setFailed] = useState(false);

  const showImage = Boolean(posterUrl) && !failed;
  const gradient = pickGradient(`${title}:${genres?.[0] || originalLanguage}`);

  return (
    <div className="poster-frame" style={compact ? { borderRadius: 10 } : undefined}>
      {showImage ? (
        <img
          src={posterUrl!}
          alt={`Póster de ${title}`}
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        <div
          className="poster-fallback"
          style={{
            background: gradient,
            padding: compact ? '8px' : '18px 16px',
          }}
        >
          <div className="poster-fallback-top" style={{ fontSize: compact ? '0.6rem' : '0.72rem' }}>
            <span>{originalLanguage.toUpperCase()}</span>
            {!compact && year ? <span>{year}</span> : null}
          </div>
          <div>
            <div
              className="poster-fallback-title"
              style={{ fontSize: compact ? '0.7rem' : '1.22rem' }}
            >
              {compact ? title.slice(0, 18) : title}
            </div>
            {!compact && (director || genres?.[0]) ? (
              <div className="poster-fallback-sub">
                {director ? director : genres?.[0]}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
