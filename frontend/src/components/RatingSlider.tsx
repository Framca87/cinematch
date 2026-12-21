interface RatingSliderProps {
  value: number;
  onChange: (next: number) => void;
  label?: string;
}

const RATING_TEXT: Record<number, string> = {
  1: 'Pésima',
  2: 'Muy floja',
  3: 'Mala',
  4: 'Regular',
  5: 'Pasable',
  6: 'Correcta',
  7: 'Buena',
  8: 'Muy buena',
  9: 'Excelente',
  10: 'Obra maestra',
};

function ratingColor(val: number): string {
  if (val >= 8) return '#2ec4b6';
  if (val >= 6) return '#f4b942';
  if (val >= 4) return '#fb923c';
  return '#e5484d';
}

export function RatingSlider({ value, onChange, label = 'Tu puntuación' }: RatingSliderProps) {
  const safeVal = Math.min(10, Math.max(1, value));
  const color = ratingColor(safeVal);

  return (
    <div className="rating-slider-box">
      <div className="rating-slider-header">
        <span className="muted" style={{ fontWeight: 600 }}>
          {label}
        </span>
        <span className="rating-value-badge" style={{ color }}>
          {safeVal} / 10 · {RATING_TEXT[safeVal]}
        </span>
      </div>

      <input
        type="range"
        min={1}
        max={10}
        step={1}
        value={safeVal}
        aria-label={label}
        className="rating-range"
        onChange={(e) => onChange(Number(e.target.value))}
      />

      <div className="rating-ticks" role="group" aria-label="Selector rápido de puntuación del 1 al 10">
        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => (
          <button
            key={num}
            type="button"
            className={`rating-tick ${num === safeVal ? 'active' : ''}`}
            onClick={() => onChange(num)}
          >
            {num}
          </button>
        ))}
      </div>
    </div>
  );
}
