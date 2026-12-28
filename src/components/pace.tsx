import { money0 } from "@/lib/format";
import type { getBudgetStatus } from "@/server/budgets";
import { Progress } from "./ui";

export type Budget = Awaited<ReturnType<typeof getBudgetStatus>>;

export function PaceSummary({ budget }: { budget: Pick<Budget, "total_budget" | "total_spent" | "expected_to_date" | "pace_difference" | "is_current" | "remaining" | "day" | "days_in_month"> }) {
  const left = budget.remaining;
  return (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-2xl font-semibold tracking-tight">
          {money0(Math.abs(left))} <span className="text-base font-medium text-muted">{left >= 0 ? "left" : "over"}</span>
        </p>
        <p className="text-sm text-muted">{money0(budget.total_spent)} of {money0(budget.total_budget)}</p>
      </div>
      <Progress
        className="mt-3 h-3"
        value={budget.total_budget > 0 ? budget.total_spent / budget.total_budget : 1}
        mark={budget.is_current && budget.total_budget > 0 ? budget.expected_to_date / budget.total_budget : undefined}
        color={budget.pace_difference >= 0 ? "var(--good)" : "var(--warn)"}
        label="Budget used"
      />
      {budget.is_current && (
        <p className="mt-2.5 text-sm">
          <span className={budget.pace_difference >= 0 ? "text-good" : "text-warn"}>
            {money0(Math.abs(budget.pace_difference))} {budget.pace_difference >= 0 ? "under" : "over"} pace
          </span>
          <span className="text-muted"> on day {budget.day} of {budget.days_in_month}. The line marks where you&apos;d be on pace.</span>
        </p>
      )}
    </>
  );
}

