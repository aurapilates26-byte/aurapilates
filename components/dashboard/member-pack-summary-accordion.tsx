"use client";

import type { MemberOwnedPackDto } from "@/lib/admin/member-owned-packs";
import { packCategoryMenuLabel } from "@/lib/pack-categories";
import { formatPackPriceDt } from "@/lib/public-pack-display";
import {
  classifyPrimaryPackKind,
  MEMBER_PRIMARY_PACK_KIND_LABELS,
  memberPrimaryPackBadgeClass,
} from "@/lib/member-primary-pack-state";

type Props = {
  packs: MemberOwnedPackDto[];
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

export function MemberPackSummaryAccordion({ packs }: Props) {
  if (packs.length === 0) return null;

  return (
    <div className="mb-4 space-y-2">
      {packs.map((pack) => {
        const totalSessions =
          pack.totalSessions ??
          (pack.courseQuotas.length > 0
            ? pack.courseQuotas.reduce((total, quota) => total + quota.sessionCount, 0)
            : pack.sessionCount);
        const badgeKind = classifyPrimaryPackKind({
          hasPack: true,
          packStartedAt: pack.packStartedAt ? new Date(pack.packStartedAt) : null,
          packExpiresAt: pack.packExpiresAt ? new Date(pack.packExpiresAt) : null,
          prolongedAt: pack.prolongedAt ? new Date(pack.prolongedAt) : null,
          consumedSessions: pack.consumedSessions,
          totalSessions,
          remainingSessions: pack.remainingSessions,
        });
        const courseSummary =
          pack.courseQuotaRemaining.length > 0
            ? pack.courseQuotaRemaining
                .map((quota) => `${quota.courseLabel} ${quota.consumed}/${quota.total}`)
                .join(" · ")
            : null;

        return (
          <details key={pack.enrollmentId} className="group rounded-xl border border-brand-medium/20 bg-white shadow-sm">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 marker:content-none [&::-webkit-details-marker]:hidden">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-brand-dark">Pack · {pack.packName}</p>
                <p className="mt-0.5 text-[11px] font-medium text-brand-dark/55">
                  Séances {pack.consumedSessions}{totalSessions != null ? `/${totalSessions}` : ""}
                  {courseSummary ? ` · ${courseSummary}` : ""}
                  {pack.category ? ` · ${packCategoryMenuLabel(pack.category)}` : ""}
                </p>
              </div>
              <span
                className={`inline-flex shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${memberPrimaryPackBadgeClass(badgeKind)}`}
              >
                {MEMBER_PRIMARY_PACK_KIND_LABELS[badgeKind]}
              </span>
              <svg
                viewBox="0 0 20 20"
                className="h-4 w-4 shrink-0 text-brand-dark/50 transition-transform group-open:rotate-180"
                aria-hidden="true"
              >
                <path d="m5 7.5 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </summary>
            <div className="px-3 pb-3">
              <PackDetailCard pack={pack} />
            </div>
          </details>
        );
      })}
    </div>
  );
}
