"use client";

import { Badge, Button, Card, CardHead, Empty, Loading, PageHead, Progress, Stat, TableCard, td, th } from "@/components/ui";
import { send, useApi } from "@/lib/api";
import { addDays, formatShort } from "@/lib/dates";
import { money, money0 } from "@/lib/format";
import { useToday } from "@/lib/hooks";
import type { getCardBenefits } from "@/server/card-benefits";
import type { listCardOffers } from "@/server/card-offers";

type Benefits = Awaited<ReturnType<typeof getCardBenefits>>;
type Benefit = Benefits["cards"][number]["benefits"][number];
type Offers = Awaited<ReturnType<typeof listCardOffers>>;

const CHECK: Record<Benefit["check"], string> = { used: "✓", unused: "✗", unknown: "?", na: "—" };

function BenefitRows({ benefits, today, onChange }: { benefits: Benefit[]; today: string; onChange: () => void }) {
  return (
    <ul className="-mb-2">
      {benefits.map((benefit) => (
        <li key={benefit.benefit_id} className="border-t py-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                <span aria-label={benefit.check}>{CHECK[benefit.check]}</span>
                <span>{benefit.name}</span>
                <Badge tone={benefit.status === "used" ? "good" : benefit.status === "unused" ? "warn" : "plain"}>
                  {benefit.status.replace("_", " ")}
                </Badge>
                {benefit.in_app_only && <Badge>In app only</Badge>}
                {benefit.uncertain && <Badge tone="warn">Uncertain</Badge>}
              </p>
              <p className="text-[13px] text-muted">
                {benefit.kind === "credit"
                  ? `${money(benefit.used)} of ${money(benefit.available)} · ${benefit.current.days_left} days left`
                  : benefit.kind.replace("_", " ")}
                {benefit.current.last_credit ? ` · Last credit ${formatShort(benefit.current.last_credit.date)} ${money(benefit.current.last_credit.amount)}` : ""}
                {benefit.current.matched_transaction_ids?.length ? ` · Matched ${benefit.current.matched_transaction_ids.join(", ")}` : ""}
              </p>
              {benefit.how_to_use && <p className="text-[13px] text-muted">{benefit.how_to_use}</p>}
              {benefit.source_url && <a className="text-[13px] text-accent hover:underline" href={benefit.source_url}>Source</a>}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => void send("PATCH", `/card-benefits/${benefit.benefit_id}`, { period: benefit.current.start, manual_status: benefit.check === "used" ? "unused" : "used" }, benefit.check === "used" ? "Cleared" : "Ticked").then(onChange)}>
                {benefit.check === "used" ? "Clear" : "Tick"}
              </Button>
              <Button size="sm" onClick={() => void send("PATCH", `/card-benefits/${benefit.benefit_id}`, { snoozed_until: addDays(today, 30) }, "Snoozed").then(onChange)}>Snooze</Button>
              <Button size="sm" onClick={() => void send("PATCH", `/card-benefits/${benefit.benefit_id}`, { dont_care: !benefit.dont_care }, benefit.dont_care ? "Counted again" : "Marked don't care").then(onChange)}>
                {benefit.dont_care ? "Count again" : "Don't care"}
              </Button>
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
  );
}

export default function CardBenefitsPage() {
  const today = useToday();
  const { data, error, mutate } = useApi<Benefits>("/card-benefits");
  const offers = useApi<Offers>("/card-offers");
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
      <PageHead title="Card Benefits" sub={`This month: ${data.totals.monthly_captured} of ${data.totals.monthly_total} monthly credits captured`} />
      <div className="mb-4">
        <TableCard label="Credit checklist">
          <thead><tr><th className={th}>Card</th><th className={th}>Credit</th><th className={th}>Used</th><th className={th}>Left</th><th className={th}>Days</th></tr></thead>
          <tbody>
            {data.cards.flatMap((card) => card.benefits.filter((benefit) => benefit.kind === "credit" && benefit.amount > 0).map((benefit) => (
              <tr key={benefit.benefit_id} className="border-t">
                <td className={td}>{card.name ?? card.product ?? card.account_id}{card.mask ? ` · ${card.mask}` : ""}</td>
                <td className={td}>{benefit.name}{benefit.uncertain ? " · uncertain" : ""}</td>
                <td className={td}>{money(benefit.used)}</td>
                <td className={td}>{money(benefit.current.remaining)}</td>
                <td className={td}>{benefit.current.days_left}</td>
              </tr>
            )))}
          </tbody>
        </TableCard>
      </div>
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
          <CardHead title={card.name ?? card.account_id} sub={`This month: ${card.this_month.captured} of ${card.this_month.total} monthly credits captured`} />
          {card.checklist.map((group) => (
            <div key={group.group} className="mt-3">
              <p className="text-sm font-medium">{group.group}</p>
              <BenefitRows benefits={group.items} today={today} onChange={() => mutate()} />
            </div>
          ))}
        </Card>
      ))}

      {data.cards.some((card) => card.benefits.some((benefit) => benefit.other_perk)) && (
        <details className="mt-4 rounded-2xl border bg-surface p-4 sm:p-5">
          <summary className="cursor-pointer text-[15px] font-semibold">Other perks</summary>
          <p className="mt-1 text-sm text-muted">Ended, conditional, uncertain, non-cash, one-time, and don&apos;t-care items. These stay out of the annual totals.</p>
          {data.cards.map((card) => {
            const other = card.benefits.filter((benefit) => benefit.other_perk);
            if (other.length === 0) return null;
            return (
              <div key={`${card.account_id}-other`} className="mt-3">
                <p className="text-sm font-medium">{card.name ?? card.account_id}</p>
                <BenefitRows benefits={other} today={today} onChange={() => mutate()} />
              </div>
            );
          })}
        </details>
      )}

      {offers.data && (offers.data.highlighted.length > 0 || offers.data.items.length > 0) && (
        <Card className="mt-4">
          <CardHead title="Card Offers" sub="Amex Offers and Chase Offers. Highlighted rows match spending from the last 90 days." />
          <ul className="-mb-2">
            {[...offers.data.highlighted, ...offers.data.items.filter((offer) => !offers.data!.highlighted.some((hit) => hit.issuer === offer.issuer && hit.id === offer.id))].map((offer) => (
              <li key={`${offer.issuer}-${offer.id}`} className="border-t py-2.5 text-sm">
                <p className="font-medium">{offer.headline}</p>
                <p className="text-[13px] text-muted">
                  {offer.issuer} · {offer.merchant} · {money(offer.reward_amount)} back
                  {offer.spend_threshold ? ` after ${money(offer.spend_threshold)}` : ""}
                  {offer.expires_at ? ` · expires ${formatShort(offer.expires_at)}` : ""}
                  {offer.already_spends ? ` · already spending ${money(offer.matched_spend_90d)}` : ""}
                  {` · ${offer.status}`}
                </p>
                {offer.status !== "redeemed" && offer.status !== "expired" && (
                  <Button size="sm" className="mt-2" onClick={() => void send("PATCH", `/card-offers/${offer.id}`, { enrolled: true, status: "added" }, "Offer added").then(() => offers.mutate())}>
                    {offer.enrolled ? "Added" : "Mark added"}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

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
                <p className="text-[13px] text-muted">{row.benefit_name}: no matching credit within 10 days{row.period_start ? ` · ${formatShort(row.period_start)} to ${formatShort(row.period_end)}` : ""}{row.enrollment_required ? ". Possibly not enrolled." : "."}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
