"use client";

import { Badge, Button, Card, CardHead, Empty, Loading, PageHead, Progress, Stat } from "@/components/ui";
import { send, useApi } from "@/lib/api";
import { addDays, formatShort } from "@/lib/dates";
import { money, money0 } from "@/lib/format";
import { useToday } from "@/lib/hooks";
import type { getCardBenefits } from "@/server/card-benefits";

type Benefits = Awaited<ReturnType<typeof getCardBenefits>>;

export default function CardBenefitsPage() {
  const today = useToday();
  const { data, error, mutate } = useApi<Benefits>("/card-benefits");
  if (!data || !today) return <Loading error={error} retry={() => mutate()} />;
  if (data.cards.length === 0) {
    return (
      <>
        <PageHead title="Card Benefits" />
        <Card><Empty title="No catalog loaded">Push the card benefit catalog to PUT /api/v1/card-benefits/catalog.</Empty></Card>
      </>
    );
  }
  return (
    <>
      <PageHead title="Card Benefits" sub={`${data.year} usage from statement credits`} />
      <div className="grid gap-4">
        {data.cards.map((card) => (
          <Card key={card.account_id}>
            <CardHead title={card.name ?? card.product ?? card.account_id} sub={[card.product, card.mask].filter(Boolean).join(" · ")} />
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Stat label="Annual credit value" value={money0(card.annual_credit_value)} />
              <Stat label="Used YTD" value={money0(card.used_ytd)} tone="good" />
              <Stat label="Annual fee" value={money0(card.annual_fee)} />
              <Stat label="Net of fee" value={money0(card.net_of_fee)} tone={card.net_of_fee >= 0 ? "good" : "bad"} />
            </dl>
          </Card>
        ))}
      </div>

      {data.expiring.length > 0 && (
        <Card className="mt-4">
          <CardHead title="Expiring soon" sub="Unused credits whose period ends within 30 days" />
          <ul className="scroll-quiet -mx-1 flex gap-3 overflow-x-auto px-1 pb-1">
            {data.expiring.map((item) => (
              <li key={item.benefit_id} className="min-w-44 shrink-0 rounded-xl border bg-bg p-3">
                <p className="truncate text-sm font-medium">{item.name}</p>
                <p className="text-[13px] text-muted">{item.card_name}</p>
                <p className="mt-2 text-lg font-semibold">{money(item.remaining)}</p>
                <p className="text-[13px] text-muted">{item.days_left} days left</p>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {data.cards.map((card) => (
        <Card key={`${card.account_id}-rows`} className="mt-4">
          <CardHead title={card.name ?? card.account_id} sub="Benefits this year" />
          <ul className="-mb-2">
            {card.benefits.map((benefit) => (
              <li key={benefit.benefit_id} className="border-t py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <span>{benefit.name}</span>
                      <Badge tone={benefit.current.status === "used" ? "good" : benefit.current.status === "unused" ? "warn" : "plain"}>
                        {benefit.current.status.replace("_", " ")}
                      </Badge>
                      {benefit.in_app_only && <Badge>In app only</Badge>}
                      {benefit.uncertain && <Badge tone="warn">Uncertain</Badge>}
                    </p>
                    <p className="text-[13px] text-muted">
                      {money(benefit.current.used)} of {money(benefit.current.available)} · {benefit.current.days_left} days left
                      {benefit.current.last_credit ? ` · Last credit ${formatShort(benefit.current.last_credit.date)} ${money(benefit.current.last_credit.amount)}` : " · No matched credit yet"}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => void send("PATCH", `/card-benefits/${benefit.benefit_id}`, { manual_used: benefit.current.available }, "Marked used").then(() => mutate())}>Mark used</Button>
                    <Button size="sm" onClick={() => void send("PATCH", `/card-benefits/${benefit.benefit_id}`, { snoozed_until: addDays(today, 30) }, "Snoozed").then(() => mutate())}>Snooze</Button>
                    <Button size="sm" onClick={() => void send("PATCH", `/card-benefits/${benefit.benefit_id}`, { dont_care: true }, "Marked don't care").then(() => mutate())}>Don&apos;t care</Button>
                  </div>
                </div>
                <div className="mt-2 grid grid-cols-4 gap-1 sm:grid-cols-6 lg:grid-cols-12">
                  {benefit.periods.map((period) => (
                    <div key={period.start} title={`${period.start}: ${money(period.used)} of ${money(period.available)}`}>
                      <Progress value={period.available ? period.used / period.available : 0} label={`${benefit.name} ${period.start}`} />
                      <p className="mt-1 text-center text-[11px] text-muted">{formatShort(period.start)}</p>
                    </div>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ))}

      {(data.routing.length > 0 || data.missing_credits.length > 0) && (
        <Card className="mt-4">
          <CardHead title="Card routing" sub="Charges that could earn a credit on another card, or that posted with no matching credit" />
          <ul className="-mb-2">
            {data.routing.map((row) => (
              <li key={`${row.recurring_id}-${row.benefit_id}`} className="border-t py-2.5 text-sm">
                <p className="font-medium">{row.series_name} is on {row.charged_account_name ?? "another card"}</p>
                <p className="text-[13px] text-muted">Move it to {row.better_card_name} for {row.benefit_name}. {money0(row.recoverable_annual)} a year recoverable.</p>
              </li>
            ))}
            {data.missing_credits.map((row) => (
              <li key={row.transaction_id} className="border-t py-2.5 text-sm">
                <p className="font-medium">{row.merchant} on {formatShort(row.date)} · {money(row.amount)}</p>
                <p className="text-[13px] text-muted">{row.benefit_name}: no matching credit within 7 days{row.enrollment_required ? ". Possibly not enrolled." : "."}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
