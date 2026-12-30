import { AdminOverview } from "@/components/dashboard/admin-overview/admin-overview";
import { DashboardOverviewCardsMember } from "@/components/dashboard/overview-cards-member";
import { DashboardHeader } from "@/components/dashboard/header";
import { MemberMyReservations } from "@/components/dashboard/member-my-reservations";
import { MemberReservationsClient } from "@/components/dashboard/member-reservations-client";
import { MemberPackSummaryAccordion } from "@/components/dashboard/member-pack-summary-accordion";
import { fetchAdminOverviewSnapshot } from "@/lib/admin/overview-metrics";
import { redirect } from "next/navigation";
import { coachLandingPath, parseDashboardRole } from "@/lib/admin/access";
import { requireUser } from "@/lib/auth";
import { getMemberPackSummary } from "@/lib/member/member-pack-summary";
import { prisma } from "@/lib/prisma";
import {
  formatYmdLocal,
  formatYmdPrismaDate,
  isSessionSlotEndedLocal,
  parseYmdLocal,
  prismaDateGteFromLocal,
  startOfLocalToday,
} from "@/lib/calendar-day";

const contentByRole = {
  MEMBRE: {
    title: "Votre espace personnel",
    highlightsTitle: "Mes réservations",
    highlights: [
      "Consulter les cours disponibles selon votre abonnement.",
      "Retrouver rapidement vos réservations à venir.",
      "Mettre à jour vos informations personnelles et suivre votre progression.",
    ],
  },
} as const;

export default async function DashboardPage() {
  const session = await requireUser();
  const role = parseDashboardRole(session.user.role);
  const memberContent = contentByRole.MEMBRE;

  if (role === "ADMIN") {
    redirect("/dashboard/planning");
  }
  if (role === "COACH") {
    redirect(coachLandingPath());
  }

  const adminOverview =
    role === "SUPER_ADMIN"
      ? await fetchAdminOverviewSnapshot(session.user.name?.trim() || null)
      : null;

  const memberStats =
    role === "MEMBRE"
      ? await (async () => {
          const member = await prisma.member.findUnique({
            where: { userId: session.user.id },
            select: {
              id: true,
              firstName: true,
              lastName: true,
            },
          });

          if (!member) {
            return {
              displayName: null as string | null,
              packName: null as string | null,
              subscriptionStatusLine: null as string | null,
              reservedThisWeek: 0,
              reservedWaitlist: 0,
              nextSessionDateYmd: "—",
              nextSessionDayAndTime: "—",
            };
          }
          const displayName = `${member.firstName ?? ""} ${member.lastName ?? ""}`.trim() || null;

          const packSummary = await getMemberPackSummary(member.id);
          const today = startOfLocalToday();

          const fromYmd = formatYmdLocal(today);
          const upcomingCandidates = await prisma.reservation.findMany({
            where: {
              memberId: member.id,
              sessionDate: { gte: prismaDateGteFromLocal(today) },
              status: { in: ["BOOKED", "WAITLIST"] },
            },
            orderBy: [{ sessionDate: "asc" }, { createdAt: "asc" }],
            take: 40,
            include: { planning: true },
          });
          const upcoming =
            upcomingCandidates.find((r) => {
              const ymd = formatYmdPrismaDate(new Date(r.sessionDate));
              return ymd >= fromYmd && !isSessionSlotEndedLocal(ymd, r.planning.endTime);
            }) ?? null;

          const reservedThisWeek = packSummary.reservedConfirmed;
          const reservedWaitlist = packSummary.reservedWaitlist;

          const nextSessionDateYmd = !upcoming ? "—" : formatYmdPrismaDate(new Date(upcoming.sessionDate));
          const nextSessionDayAndTime = !upcoming
            ? "—"
            : (() => {
                const cal = parseYmdLocal(formatYmdPrismaDate(new Date(upcoming.sessionDate)));
                if (!cal) return "—";
                const weekday = cal
                  .toLocaleDateString("fr-FR", { weekday: "long" })
                  .replace(/^\p{L}/u, (c) => c.toUpperCase());
                return `${weekday} · ${upcoming.planning.startTime}`;
              })();
          const nextSessionDateLabel = (() => {
            if (nextSessionDateYmd === "—") return "—";
            const cal = parseYmdLocal(nextSessionDateYmd);
            if (!cal) return nextSessionDateYmd;
            const day = String(cal.getDate()).padStart(2, "0");
            const month = String(cal.getMonth() + 1).padStart(2, "0");
            const year = cal.getFullYear();
            return `${day}/${month}/${year}`;
          })();

          return {
            displayName,
            packName: packSummary.packName,
            subscriptionStatusLine: packSummary.subscriptionStatusLine,
            reservedThisWeek,
            reservedWaitlist,
            nextSessionDateYmd: nextSessionDateLabel,
            nextSessionDayAndTime,
          };
        })()
      : undefined;

  return (
    <>
      <DashboardHeader
        role={role}
        showRoleLine={false}
        description={
          role === "MEMBRE" && memberStats?.packName ? (
            <MemberPackSummaryAccordion
              packName={memberStats.packName}
              subscriptionStatusLine={memberStats.subscriptionStatusLine}
            />
          ) : undefined
        }
        title={
          role === "SUPER_ADMIN" && adminOverview ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-brand-dark/50">
                {adminOverview.dayLabel}
              </p>
              <h1 className="min-w-0 text-2xl font-semibold leading-tight tracking-tight text-brand-dark sm:text-3xl">
                {adminOverview.greetingName ? `Bonjour, ${adminOverview.greetingName}` : "Bonjour"}
              </h1>
            </div>
          ) : role === "MEMBRE" ? (
            memberStats?.displayName ?? memberContent.title
          ) : (
            "Vue d'ensemble"
          )
        }
      />
      {role === "MEMBRE" && memberStats ? (
        <>
          <DashboardOverviewCardsMember initialStats={memberStats} />
          <MemberMyReservations />
          <MemberReservationsClient embedded />
        </>
      ) : adminOverview ? (
        <AdminOverview data={adminOverview} />
      ) : null}
    </>
  );
}
