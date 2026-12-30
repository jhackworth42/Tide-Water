"use client";

import { Badge } from "@/components/ui";
import { diffDays, formatShort } from "@/lib/dates";
import { useToday } from "@/lib/hooks";

export function StaleBadge({ date }: { date: string | null }) {
  const today = useToday();
  if (!date || !today || diffDays(date, today) <= 7) return null;
  return <Badge tone="warn">Stale link · {formatShort(date)}</Badge>;
}
