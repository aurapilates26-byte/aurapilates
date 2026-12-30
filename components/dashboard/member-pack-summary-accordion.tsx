"use client";

import type { MemberOwnedPackDto } from "@/lib/admin/member-owned-packs";
import { packCategoryMenuLabel } from "@/lib/pack-categories";
import { formatPackPriceDt } from "@/lib/public-pack-display";
import { useMemberBookingStore } from "@/store/member/member-booking-store";

type Props = {
  packName: string;
  subscriptionStatusLine: string | null;
};

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("fr-FR");
}

function formatDuration(value: string | null): string {
  if (!value) return "—";
  const days = Number(value);
  if (!Number.isFinite(days)) return value;
  return days === 1 ? "1 jour" : `${days} jours`;
}

function PackDetailCard({ pack }: { pack: MemberOwnedPackDto }) {
  const totalSessions =
    pack.totalSessions ??
    (pack.courseQuotas.length > 0
      ? pack.courseQuotas.reduce((total, quota) => total + quota.sessionCount, 0)
      : pack.sessionCount);

  const fields = [
    { label: pack.isRenewal ? "Date d'achat" : "Date d'ajout", value: formatDate(pack.purchasedAt) },
    { label: "1ʳᵉ réservation", value: pack.packStartedAt ? formatDate(pack.packStartedAt) : "Pas encore démarré" },
    { label: "Expiration", value: formatDate(pack.packExpiresAt) },
    { label: "Durée", value: formatDuration(pack.durationDays) },
    { label: "Séances", value: `${pack.consumedSessions}${totalSessions != null ? ` / ${totalSessions}` : ""}` },
    { label: "Prix", value: pack.priceCents != null ? formatPackPriceDt(pack.priceCents) : "—" },
  ];

  return (
    <div className="mt-2 rounded-xl border border-brand-medium/20 bg-white p-3 shadow-sm">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {fields.map((field) => (
          <div key={field.label} className="rounded-lg border border-brand-medium/10 bg-zinc-50/70 px-2.5 py-2">
            <p className="text-[9px] font-semibold uppercase tracking-wide text-brand-dark/45">{field.label}</p>
            <p className="mt-1 text-xs font-semibold text-brand-dark">{field.value}</p>
          </div>
        ))}
      </div>
      {pack.courseQuotaRemaining.length > 0 ? (
        <div className="mt-2 grid grid-cols-2 gap-2">
          {pack.courseQuotaRemaining.map((quota) => (
            <div key={quota.courseLabel} className="rounded-lg border border-brand-medium/10 bg-brand-light/40 px-2.5 py-2">
              <p className="text-[9px] font-semibold uppercase tracking-wide text-brand-dark/45">
                {quota.courseLabel} · restantes
              </p>
              <p className="mt-1 text-xs font-semibold text-brand-dark">{quota.remaining} / {quota.total}</p>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function MemberPackSummaryAccordion({ packName, subscriptionStatusLine }: Props) {
  const ownedPacks = useMemberBookingStore((state) => state.ownedPacks);
  const packs = ownedPacks?.filter((pack) => pack.isPrimary) ?? [];
  const displayedPacks =
    packs.length > 0
      ? packs
      : ownedPacks?.filter((pack) => pack.packName === packName).slice(0, 1) ?? [];

  return (
    <details className="group mt-2 max-w-xl">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-full border border-brand-medium/20 bg-brand-light/70 px-3 py-1.5 text-xs marker:content-none [&::-webkit-details-marker]:hidden">
        <span className="font-semibold text-brand-dark">Pack · {packName}</span>
        {subscriptionStatusLine ? (
          <span className="border-l border-brand-medium/20 pl-2 font-medium text-brand-dark/65">
            {subscriptionStatusLine}
          </span>
        ) : null}
        <svg
          viewBox="0 0 20 20"
          className="ml-auto h-3.5 w-3.5 shrink-0 text-brand-dark/50 transition-transform group-open:rotate-180"
          aria-hidden="true"
        >
          <path d="m5 7.5 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      {displayedPacks.map((pack) => (
        <div key={pack.enrollmentId}>
          {pack.category ? (
            <p className="mt-2 text-[11px] font-medium text-brand-dark/55">
              Catégorie · {packCategoryMenuLabel(pack.category)}
            </p>
          ) : null}
          <PackDetailCard pack={pack} />
        </div>
      ))}
    </details>
  );
}
