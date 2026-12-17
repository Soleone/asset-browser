import { cn } from "cn"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/soleone/tooltip/tooltip"
import { ClaudeLogo, OpenAILogo } from "./logos"

/** A usage window: the percent of it left, and when it resets in epoch ms; no reset before its first use. */
export type UsageWindow = { left: number; resets?: number }

export type UsageProvider = "claude" | "openai"

// Brand colors stay fixed across themes. OpenAI's mark is monochrome, so it takes the surrounding text color:
// foreground on the page, background inside the inverted tooltip.
const PROVIDERS = {
  claude: { name: "Claude", color: "#D97757", Logo: ClaudeLogo },
  openai: { name: "OpenAI", color: "currentColor", Logo: OpenAILogo },
}

const WARN_AT = 20
const MINUTE = 60_000
const DAY = 1440 * MINUTE
/** Past this age a number misleads more than it informs. */
const MAX_AGE = 30 * MINUTE

/**
 * One provider's usage as a ring: the outline is what's left of the 7-day window, the number what's
 * left of the 5-hour window. The tooltip leads with the time until each window resets. With asOf, the reading is an old one and
 * the ring fades; past 30 minutes it shows "?" and only the tooltip keeps the reading.
 */
export function UsageRing({
  provider,
  fiveHour,
  sevenDay,
  asOf,
  className,
}: {
  provider: UsageProvider
  fiveHour: UsageWindow
  sevenDay: UsageWindow
  asOf?: number
  className?: string
}) {
  const { name, color, Logo } = PROVIDERS[provider]
  // An empty week leaves nothing to spend in the next 5 hours either.
  const usable = sevenDay.left <= 0 ? 0 : fiveHour.left
  const unknown = asOf !== undefined && Date.now() - asOf > MAX_AGE
  const ink = unknown ? "var(--foreground)" : usable <= 0 ? "var(--destructive)" : usable <= WARN_AT ? "var(--warning)" : "var(--foreground)"
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span tabIndex={0} />}
        aria-label={
          unknown
            ? `${name}: no recent usage reading`
            : `${name}: ${fiveHour.left}% of 5 hours and ${sevenDay.left}% of 7 days left`
        }
        className={cn(
          "inline-flex cursor-default select-none rounded-full",
          asOf !== undefined && "opacity-50",
          className,
        )}
      >
        <svg width={28} height={28} viewBox="0 0 36 36" aria-hidden>
          <circle cx={18} cy={18} r={15.6} fill="none" stroke="var(--border)" strokeWidth={3} />
          {!unknown && sevenDay.left > 0 && (
            <circle
              cx={18}
              cy={18}
              r={15.6}
              fill="none"
              stroke={color}
              strokeWidth={3}
              strokeLinecap="round"
              pathLength={100}
              strokeDasharray={`${sevenDay.left} 100`}
              transform="rotate(-90 18 18)"
            />
          )}
          {/* Capped at 99 so the number never needs a third digit; the tooltip has the exact value. */}
          <text
            x={18}
            y={18}
            dy="0.36em"
            textAnchor="middle"
            fontSize={14}
            fill={ink}
            className="font-mono font-semibold tabular-nums"
          >
            {unknown ? "?" : Math.min(99, Math.round(usable))}
          </text>
        </svg>
      </TooltipTrigger>
      <TooltipContent className="block">
        <div className="mb-1 flex items-center gap-1.5 font-semibold">
          <Logo className="size-3.5" style={{ color }} />
          {name}
        </div>
        <div className="flex gap-7 whitespace-nowrap">
          <Tile label="5 hours" window={fiveHour} ink={!unknown && usable <= WARN_AT ? ink : undefined} />
          <Tile label="7 days" window={sevenDay} withDay className="text-[0.8em] opacity-80" />
        </div>
        {asOf !== undefined && (
          <div className="mt-1 opacity-70">As of {clock(asOf, Date.now() - asOf > DAY)}, no newer reading</div>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

/** One window as a tile led by the time until it resets, the thing you look for first. */
function Tile({
  label,
  window,
  withDay,
  ink,
  className,
}: {
  label: string
  window: UsageWindow
  withDay?: boolean
  /** Only a warning color: the default foreground would vanish on the inverted tooltip background. */
  ink?: string
  className?: string
}) {
  const left = window.left <= 0 ? "empty" : `${Math.round(window.left)}% left`
  return (
    <div className={cn("grid", className)}>
      <span className="text-[0.75em] uppercase tracking-wider opacity-70">{label}</span>
      <span className="font-mono text-[1.6em] font-bold leading-tight tabular-nums" style={{ color: ink }}>
        {window.resets === undefined ? "Full" : until(window.resets)}
      </span>
      <span className="opacity-70">
        {window.resets === undefined ? "starts on first use" : `${clock(window.resets, withDay)} · ${left}`}
      </span>
    </div>
  )
}

function clock(at: number, withDay?: boolean) {
  return new Date(at).toLocaleString(undefined, {
    ...(withDay && { weekday: "short" }),
    hour: "numeric",
    minute: "2-digit",
  })
}

function until(at: number) {
  const minutes = Math.max(0, Math.round((at - Date.now()) / MINUTE))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const rest = String(minutes % 60).padStart(2, "0")
  return days ? `${days}d ${hours}h` : hours ? `${hours}h ${rest}m` : `${minutes}m`
}
