/** Imports, downloads and uploads that are running behind the game. */
import { useEffect } from 'react';
import { AlertCircle, Check, Loader2, X } from 'lucide-react';
import { activities, Activity, isPending, removeActivity } from '../background/activity';
import { useStore } from '../background/store';

/** How long a result stays up. The clock only runs while the row is on screen. */
const DONE_MS = 7000;
const ERROR_MS = 15000;
const ORDER: Record<Activity['state'], number> = { running: 0, error: 1, done: 2, waiting: 3 };
const MAX_ROWS = 2;

function Row({ task }: { task: Activity }) {
  const { id, state, title, detail, progress, action } = task;
  useEffect(() => {
    if (state !== 'done' && state !== 'error') return;
    const timer = setTimeout(() => removeActivity(id), state === 'done' ? DONE_MS : ERROR_MS);
    return () => clearTimeout(timer);
  }, [id, state]);

  return (
    <li
      data-task={task.kind}
      data-task-state={state}
      role={state === 'error' ? 'alert' : state === 'done' ? 'status' : undefined}
      className="relative flex min-h-[42px] items-center gap-2 overflow-hidden rounded-lg bg-[#171C25] pl-3 pr-1 short:side:min-h-[36px]"
    >
      {state === 'done' ? (
        <Check className="h-4 w-4 shrink-0 text-[#38B2AC]" aria-hidden="true" />
      ) : state === 'error' ? (
        <AlertCircle className="h-4 w-4 shrink-0 text-[#E05A47]" aria-hidden="true" />
      ) : (
        <Loader2
          className={`h-4 w-4 shrink-0 text-[#E5A93C] ${state === 'running' ? 'animate-spin' : 'opacity-40'}`}
          aria-hidden="true"
        />
      )}
      <span className="min-w-0 flex-1 py-1">
        <span className="block truncate text-xs font-semibold text-[#F4F2ED]">{title}</span>
        <span
          className={`block font-mono text-[11px] leading-snug tabular-nums ${
            state === 'error' ? 'text-[#E05A47]' : 'truncate text-[#F4F2ED]/55'
          }`}
        >
          {detail}
        </span>
      </span>
      {action && (
        <button
          type="button"
          onClick={action.run}
          className="min-h-[36px] shrink-0 rounded-md px-2.5 text-xs font-semibold text-[#E5A93C] hover:bg-[#232A36] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
        >
          {action.label}
        </button>
      )}
      {!isPending(task) && (
        <button
          type="button"
          aria-label={`Dismiss ${title}`}
          onClick={() => removeActivity(id)}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#F4F2ED]/45 hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
      {state === 'running' && (
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-[#F4F2ED]/8">
          {progress === null ? (
            <span className="task-sweep block h-full w-1/3 bg-[#E5A93C]" />
          ) : (
            // Scaled, not resized: no layout work while something else animates.
            <span
              className="block h-full w-full origin-left bg-[#E5A93C] transition-transform duration-200"
              style={{ transform: `scaleX(${Math.max(0.02, progress)})` }}
            />
          )}
        </span>
      )}
    </li>
  );
}

/** Rows for the song menu. */
export function TaskTray() {
  const tasks = useStore(activities);
  if (!tasks.length) return null;
  const rows = [...tasks].sort((a, b) => ORDER[a.state] - ORDER[b.state]);
  const more = rows.length - MAX_ROWS;
  return (
    <div data-testid="task-tray" className="mt-2 shrink-0">
      {/* A phone held sideways only has room for one row. */}
      <ul className="space-y-1 short:side:[&>li:nth-child(n+2)]:hidden">
        {rows.slice(0, MAX_ROWS).map((task) => (
          <Row key={task.id} task={task} />
        ))}
      </ul>
      {more > 0 && (
        <p className="mt-1 px-1 font-mono text-[11px] text-[#F4F2ED]/45 short:side:hidden">+{more} more</p>
      )}
    </div>
  );
}

/** One quiet line for the pause screen. Nothing is added to a moving highway. */
export function TaskPill() {
  const pending = useStore(activities).filter(isPending);
  if (!pending.length) return null;
  const current = pending.find((t) => t.state === 'running') ?? pending[0];
  return (
    <span
      data-testid="task-pill"
      className="flex max-w-[min(20rem,90vw)] items-center gap-2 rounded-full bg-[#0B0D10]/65 px-3 py-1 font-mono text-[11px] text-[#F4F2ED]/70 ring-1 ring-[#F4F2ED]/15"
    >
      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[#E5A93C]" aria-hidden="true" />
      <span className="truncate">
        {current.kind === 'import' ? 'Adding' : current.kind === 'download' ? 'Downloading' : 'Sharing'} in the
        background
        {current.progress !== null && current.kind !== 'import' ? ` · ${Math.round(current.progress * 100)}%` : ''}
      </span>
    </span>
  );
}
