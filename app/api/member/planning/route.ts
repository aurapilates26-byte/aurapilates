import { courseLabel } from "@/lib/course-labels";
import {
  formatYmdLocal,
  formatYmdPrismaDate,
  isSessionSlotEndedLocal,
  isYmdInInclusiveWindow,
  parseYmdLocal,
  prismaDateInclusiveUtcRange,
  startOfLocalToday,
} from "@/lib/calendar-day";
import { getPlanningPeriodConfigEnriched } from "@/lib/admin/planning-period-config";
import {
  isPlanningOccurrenceVisibleToPublic,
  memberBookingWindowFromContext,
  readStaggeredPublicationContext,
} from "@/lib/admin/planning-staggered-publish";
import { planningSlotOccurrenceDates } from "@/lib/planning-slot-occurrences";
import { getMemberBookableCourseSlugs } from "@/lib/admin/member-pack-selection";
import { PLANNING_NO_COURSE_SLUG } from "@/lib/planning-course-level";
import { effectivePlanningCapacity } from "@/lib/planning-session-slot";
import { prisma } from "@/lib/prisma";
import { requireMemberSession } from "@/lib/require-member";
import { getStudioBookingRules } from "@/lib/studio-booking-rules-server";

function compareTime(a: string, b: string) {
  return a.localeCompare(b);
}

export async function GET(request: Request) {
  const guard = await requireMemberSession();
  if ("error" in guard) return guard.error;
  const { member } = guard;

  const periodConfig = await getPlanningPeriodConfigEnriched();
  const staggeredCtx = await readStaggeredPublicationContext();
  if (!staggeredCtx) {
    return Response.json({ occurrences: [] as const });
  }

  const bookingRange = memberBookingWindowFromContext(staggeredCtx);
  const fromDay = parseYmdLocal(bookingRange.fromYmd) ?? startOfLocalToday();
  const maxToDay = parseYmdLocal(bookingRange.toYmd) ?? fromDay;
  const windowFromYmd = bookingRange.fromYmd;
  const windowToYmd = bookingRange.toYmd;

  const plannings = await prisma.planning.findMany({
    where: staggeredCtx.mode === "partial" ? undefined : { isDraft: false },
    include: {
      coach: { select: { firstName: true, lastName: true, imageUrl: true } },
    },
    orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }],
  });

  if (plannings.length === 0) {
    return Response.json({ occurrences: [] as const });
  }

  const bookableCourseSlugs = await getMemberBookableCourseSlugs(member.id);
  const eligibility = {
    mode: bookableCourseSlugs.length > 1 ? ("mixed" as const) : bookableCourseSlugs.length === 1 ? ("single" as const) : ("unknown" as const),
    allowedCourseSlugs: bookableCourseSlugs,
  };

  const globalBookingWindow = periodConfig.bookingWindow;
  const sessionBounds = prismaDateInclusiveUtcRange(fromDay, maxToDay);

  const planningIds = plannings.map((p) => p.id);

  const reservationsRaw = await prisma.reservation.findMany({
    where: {
      planningId: { in: planningIds },
      sessionDate: { gte: sessionBounds.gte, lte: sessionBounds.lte },
      status: { in: ["BOOKED", "WAITLIST", "ATTENDED"] },
    },
    select: {
      id: true,
      planningId: true,
      sessionDate: true,
      status: true,
      memberId: true,
    },
  });

  /** Sécurise le périmètre : exclusion des dérives de borne côté Prisma/timestamps. */
  const reservations = reservationsRaw.filter((r) => {
    const k = formatYmdPrismaDate(new Date(r.sessionDate));
    return isYmdInInclusiveWindow(k, windowFromYmd, windowToYmd);
  });

  type OccRow = {
    planningId: string;
    sessionDate: string;
    courseSlug: string;
    courseLabel: string;
    startTime: string;
    endTime: string;
    level: string | null;
    coachName: string | null;
    coachImageUrl: string | null;
    capacity: number;
    waitlistCapacity: number | null;
    mainOccupied: number;
    waitlistCount: number;
    spotsRemaining: number;
    waitSpotsRemaining: number | null;
    myReservation: { id: string; status: string } | null;
    isPast: boolean;
  };

  const occurrences: OccRow[] = [];

  function ymdKeysForDbDate(sessionDate: Date): Set<string> {
    const x = new Date(sessionDate);
    return new Set([formatYmdPrismaDate(x), formatYmdLocal(x)]);
  }

  for (const p of plannings) {
    if (p.courseSlug === PLANNING_NO_COURSE_SLUG) continue;
    if (staggeredCtx.mode === "normal" && p.isDraft) continue;

    const dates = planningSlotOccurrenceDates(
      { dayOfWeek: p.dayOfWeek, anchorSessionYmd: p.anchorSessionYmd },
      fromDay,
      maxToDay,
    );
    for (const d of dates) {
      const sessionKey = formatYmdLocal(d);
      if (!isPlanningOccurrenceVisibleToPublic(staggeredCtx, p, sessionKey)) {
        continue;
      }
      const isPast = isSessionSlotEndedLocal(sessionKey, p.endTime);
      const rows = reservations.filter(
        (r) => r.planningId === p.id && ymdKeysForDbDate(new Date(r.sessionDate)).has(sessionKey),
      );
      const mainOccupied = rows.filter((r) => r.status === "BOOKED" || r.status === "ATTENDED").length;
      const waitlistCount = rows.filter((r) => r.status === "WAITLIST").length;
      const mine = rows.find((r) => r.memberId === member.id) ?? null;

      const capacity = effectivePlanningCapacity(p.courseSlug, p.capacity);
      const spotsRemaining = Math.max(0, capacity - mainOccupied);
      const waitSpotsRemaining =
        p.waitlistCapacity == null ? null : Math.max(0, p.waitlistCapacity - waitlistCount);

      occurrences.push({
        planningId: p.id,
        sessionDate: sessionKey,
        courseSlug: p.courseSlug,
        courseLabel: courseLabel(p.courseSlug),
        startTime: p.startTime,
        endTime: p.endTime,
        level: p.level,
        coachName: p.coach ? `${p.coach.firstName} ${p.coach.lastName}`.trim() : null,
        coachImageUrl: p.coach?.imageUrl ?? null,
        capacity,
        waitlistCapacity: p.waitlistCapacity,
        mainOccupied,
        waitlistCount,
        spotsRemaining,
        waitSpotsRemaining,
        myReservation: mine ? { id: mine.id, status: mine.status } : null,
        isPast,
      });
    }
  }

  occurrences.sort((a, b) => {
    const dc = a.sessionDate.localeCompare(b.sessionDate);
    if (dc !== 0) return dc;
    return compareTime(a.startTime, b.startTime);
  });

  const bookingRules = await getStudioBookingRules();

  return Response.json({
    occurrences,
    range: {
      from: windowFromYmd,
      to: windowToYmd,
    },
    bookingWindow: globalBookingWindow,
    eligibility,
    bookableCourseSlugs,
    periodStatus: periodConfig.status,
    periodMeta: {
      status: periodConfig.status,
      daysUntilEnd: periodConfig.daysUntilEnd,
      daysSinceExpiry: periodConfig.daysSinceExpiry,
      daysUntilStart: periodConfig.daysUntilStart,
      periodLabel: periodConfig.periodLabel,
      periodEndYmd: periodConfig.periodEndYmd,
      periodStartYmd: bookingRange.fromYmd,
    },
    staggeredPublication: staggeredCtx.mode === "partial",
    bookingRules,
  });
}
