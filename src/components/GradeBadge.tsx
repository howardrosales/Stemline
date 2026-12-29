import { GRADE_COLORS, Grade, LAMP_LABELS, Lamp } from '../game/meta/grade';

/** The letter a run or a song has earned. */
export function GradeBadge({ grade, lamp, large }: { grade: Grade; lamp?: Lamp; large?: boolean }) {
  const color = GRADE_COLORS[grade];
  const full = lamp === 'fc' || lamp === 'ap';
  return (
    <span
      role="img"
      aria-label={`Grade ${grade}${lamp && lamp !== 'none' ? `, ${LAMP_LABELS[lamp]}` : ''}`}
      className={`inline-flex shrink-0 items-center justify-center font-bold leading-none ${
        large ? 'h-12 min-w-12 rounded-2xl px-2 text-2xl' : 'h-[15px] min-w-[18px] rounded px-1 text-[10px]'
      }`}
      style={{
        color: full ? '#0B0D10' : color,
        background: full ? color : 'transparent',
        boxShadow: `inset 0 0 0 1.5px ${color}`,
      }}
    >
      {grade}
    </span>
  );
}
