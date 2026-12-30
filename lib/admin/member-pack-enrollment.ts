import "server-only";

import { Prisma, type MemberPackEnrollmentStatus } from "@prisma/client";
import { formatYmdLocal, parseYmdToPrismaDate, startOfLocalToday } from "@/lib/calendar-day";
import { addPackDurationToStartDate } from "@/lib/pack-duration";
import { packExpiresAtLocal, packStartDateLocal } from "@/lib/member-pack-period";
import { getEligibilityForPack } from "@/lib/pack-eligibility";
import {
  PACK_SESSION_CONSUMED_WHERE,
  PACK_SESSION_DEBITED_WHERE,
} from "@/lib/pack-session-consumption";
import {
  assignConsumedReservationsToEnrollments,
  type EnrollmentConsumptionAlloc,
  type EnrollmentConsumptionTarget,
} from "@/lib/member-pack-consumption-assign";
import { prisma } from "@/lib/prisma";

const CONSUMING_RESERVATION_STATUSES = PACK_SESSION_DEBITED_WHERE;

/** Présence réelle ou annulation tardive — pour l'affichage « séances consommées ». */
const DISPLAY_CONSUMED_RESERVATION_STATUSES = PACK_SESSION_CONSUMED_WHERE;

function toPrismaDateLocal(d: Date): Date {
  return parseYmdToPrismaDate(formatYmdLocal(d))!;
}

/**
 * Un BOOKED dont la date de séance est passée n'occupe plus le solde réservable
 * (créneau passé sans présence / sans annulation formelle).
 */
function reservationOccupiesDebitBalance(
  row: { status: string; sessionDate: Date },
  today: Date = startOfLocalToday(),
): boolean {
  if (row.status !== "BOOKED") return true;
  return toPrismaDateLocal(row.sessionDate).getTime() >= today.getTime();
}

export async function closeOpenEnrollmentsForPack(
  tx: Prisma.TransactionClient,
  memberId: string,
  packId: string,
  status: Extract<MemberPackEnrollmentStatus, "REPLACED" | "EXPIRED">,
): Promise<void> {
  const now = new Date();
  await tx.memberPackEnrollment.updateMany({
    where: {
      memberId,
      packId,
      status: { in: ["PENDING_START", "ACTIVE"] },
    },
    data: { status, closedAt: now },
  });
}

export async function createPackEnrollmentAfterPayment(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    packId: string;
    /** null = renouvellement / création en mode Crédit (pas d'encaissement). */
    packPaymentId: string | null;
    purchasedAt: Date;
  },
): Promise<string> {
  const row = await tx.memberPackEnrollment.create({
    data: {
      memberId: input.memberId,
      packId: input.packId,
      packPaymentId: input.packPaymentId,
      purchasedAt: input.purchasedAt,
      status: "PENDING_START",
    },
  });
  return row.id;
}

export async function syncActiveEnrollmentDates(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    packId: string;
    packStartedAt: Date;
    durationDays: string | null;
  },
): Promise<void> {
  // FIFO : démarrer la plus ancienne inscription pas encore démarrée, sinon l'ACTIVE courante.
  const enrollment =
    (await tx.memberPackEnrollment.findFirst({
      where: {
        memberId: input.memberId,
        packId: input.packId,
        status: "PENDING_START",
      },
      orderBy: [{ purchasedAt: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        purchasedAt: true,
        packStartedAt: true,
        packExpiresAt: true,
        prolongedAt: true,
        status: true,
      },
    })) ??
    (await tx.memberPackEnrollment.findFirst({
      where: {
        memberId: input.memberId,
        packId: input.packId,
        status: "ACTIVE",
      },
      orderBy: [{ purchasedAt: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        purchasedAt: true,
        packStartedAt: true,
        packExpiresAt: true,
        prolongedAt: true,
        status: true,
      },
    }));
  if (!enrollment) return;

  // Pack prolongé : conserver début, fin et marqueur de prolongation (séances déjà consommées).
  if (enrollment.prolongedAt && enrollment.packStartedAt) {
    if (enrollment.status === "PENDING_START") {
      await tx.memberPackEnrollment.update({
        where: { id: enrollment.id },
        data: { status: "ACTIVE", closedAt: null },
      });
    }
    return;
  }

  // Inscription déjà démarrée : ne recaler que si la séance est plus ancienne.
  if (enrollment.packStartedAt && enrollment.status === "ACTIVE") {
    const existingYmd = formatYmdLocal(enrollment.packStartedAt);
    const incomingYmd = formatYmdLocal(input.packStartedAt);
    if (incomingYmd >= existingYmd) return;
  }

  // Ne jamais démarrer une inscription avant sa date d'achat (évite de coller le début du pack précédent sur le renouvellement).
  const purchasedYmd = formatYmdLocal(enrollment.purchasedAt);
  const startedYmd = formatYmdLocal(input.packStartedAt);
  const clampedStart =
    startedYmd < purchasedYmd
      ? parseYmdToPrismaDate(purchasedYmd)!
      : input.packStartedAt;

  const packExpiresAt = enrollment.prolongedAt
    ? enrollment.packExpiresAt
    : addPackDurationToStartDate(clampedStart, input.durationDays) ?? null;

  await tx.memberPackEnrollment.update({
    where: { id: enrollment.id },
    data: {
      packStartedAt: clampedStart,
      packExpiresAt,
      status: "ACTIVE",
      closedAt: null,
    },
  });
}

export type FifoEnrollmentAllocation = {
  enrollmentId: string;
  consumedTotal: number;
  consumedByCourse: Map<string, number>;
  firstSessionDate: Date | null;
  remainingTotal: number;
  remainingByCourse: Map<string, number>;
};

/** `debit` = réservations futures BOOKED comptent (solde / débit). `display` = présence réelle seulement (affichage fiche). */
export type FifoCountingMode = "debit" | "display";

/**
 * Attribue les séances consommées aux inscriptions du même pack catalogue en FIFO :
 * on remplit d'abord le pack le plus ancien, puis le suivant.
 * (Corrige le cas « 2 packs En cours » consommés en parallèle.)
 */
export async function allocateFifoPackConsumptions(input: {
  memberId: string;
  packId: string;
  enrollmentsAsc: { id: string; additionalSessionsCredit?: number }[];
  courseQuotas: { courseSlug: string; sessionCount: number }[];
  sessionCount: number | null;
  category?: string | null;
  countingMode?: FifoCountingMode;
}): Promise<Map<string, FifoEnrollmentAllocation>> {
  const result = new Map<string, FifoEnrollmentAllocation>();
  const quotas = input.courseQuotas;
  const hasQuotas = quotas.length > 0;
  const catalogCap = hasQuotas
    ? quotas.reduce((sum, q) => sum + q.sessionCount, 0)
    : input.sessionCount;

  for (const enrollment of input.enrollmentsAsc) {
    const credit = Math.max(0, enrollment.additionalSessionsCredit ?? 0);
    const totalCap = catalogCap != null ? catalogCap + credit : null;
    const consumedByCourse = new Map<string, number>();
    const remainingByCourse = new Map<string, number>();
    if (hasQuotas) {
      quotas.forEach((q, index) => {
        consumedByCourse.set(q.courseSlug, 0);
        remainingByCourse.set(q.courseSlug, q.sessionCount + (index === 0 ? credit : 0));
      });
    }
    result.set(enrollment.id, {
      enrollmentId: enrollment.id,
      consumedTotal: 0,
      consumedByCourse,
      firstSessionDate: null,
      remainingTotal: totalCap ?? 0,
      remainingByCourse,
    });
  }

  if (input.enrollmentsAsc.length === 0) return result;

  const eligibilitySlugs = hasQuotas
    ? quotas.map((q) => q.courseSlug)
    : getEligibilityForPack({
        category: input.category ?? null,
        courseQuotas: [],
      }).allowedCourseSlugs;

  const statusFilter =
    input.countingMode === "display"
      ? DISPLAY_CONSUMED_RESERVATION_STATUSES
      : CONSUMING_RESERVATION_STATUSES;

  const reservations = await prisma.reservation.findMany({
    where: {
      memberId: input.memberId,
      AND: [
        statusFilter,
        {
          OR: [
            { debitedPackId: input.packId },
            { debitedPackId: null, status: "ATTENDED" },
          ],
        },
      ],
      ...(eligibilitySlugs.length > 0
        ? { planning: { courseSlug: { in: eligibilitySlugs } } }
        : {}),
    },
    orderBy: [{ sessionDate: "asc" }, { createdAt: "asc" }],
    select: {
      status: true,
      sessionDate: true,
      planning: { select: { courseSlug: true } },
    },
  });

  const occupying =
    input.countingMode === "display"
      ? reservations
      : reservations.filter((row) => reservationOccupiesDebitBalance(row));

  for (const reservation of occupying) {
    const courseSlug = reservation.planning.courseSlug;
    for (const enrollment of input.enrollmentsAsc) {
      const alloc = result.get(enrollment.id)!;
      // Pack encore ouvert : on ne passe au suivant que lorsqu'il est plein.
      if (alloc.remainingTotal <= 0) continue;

      if (hasQuotas) {
        const remainingForCourse = alloc.remainingByCourse.get(courseSlug) ?? 0;
        if (remainingForCourse <= 0) {
          // Quota de ce cours épuisé sur cette inscription → essayer l'inscription suivante.
          continue;
        }
        alloc.remainingByCourse.set(courseSlug, remainingForCourse - 1);
        alloc.consumedByCourse.set(
          courseSlug,
          (alloc.consumedByCourse.get(courseSlug) ?? 0) + 1,
        );
        alloc.consumedTotal += 1;
        alloc.remainingTotal = Math.max(0, alloc.remainingTotal - 1);
        if (!alloc.firstSessionDate) alloc.firstSessionDate = reservation.sessionDate;
        break;
      }

      alloc.consumedTotal += 1;
      const credit = Math.max(
        0,
        input.enrollmentsAsc.find((e) => e.id === enrollment.id)?.additionalSessionsCredit ?? 0,
      );
      const enrollmentCap = catalogCap != null ? catalogCap + credit : null;
      alloc.remainingTotal =
        enrollmentCap != null ? Math.max(0, enrollmentCap - alloc.consumedTotal) : 0;
      if (!alloc.firstSessionDate) alloc.firstSessionDate = reservation.sessionDate;
      break;
    }
  }

  return result;
}

/**
 * Attribution unique des séances consommées à toutes les inscriptions de l'adhérente
 * (tous packs catalogue). Les présences sans `debitedPackId` ne sont plus comptées
 * en parallèle sur chaque pack.
 */
export async function allocateConsumedSessionsAcrossMemberEnrollments(input: {
  memberId: string;
  enrollmentsAsc: EnrollmentConsumptionTarget[];
  countingMode?: FifoCountingMode;
  db?: Prisma.TransactionClient | typeof prisma;
}): Promise<Map<string, EnrollmentConsumptionAlloc>> {
  if (input.enrollmentsAsc.length === 0) return new Map();

  const db = input.db ?? prisma;
  const statusFilter =
    input.countingMode === "debit"
      ? CONSUMING_RESERVATION_STATUSES
      : DISPLAY_CONSUMED_RESERVATION_STATUSES;

  const reservations = await db.reservation.findMany({
    where: {
      memberId: input.memberId,
      AND: [statusFilter],
    },
    orderBy: [{ sessionDate: "asc" }, { createdAt: "asc" }],
    select: {
      status: true,
      sessionDate: true,
      debitedPackId: true,
      planning: { select: { courseSlug: true } },
    },
  });

  const forAssign =
    input.countingMode === "debit"
      ? reservations.filter((row) => reservationOccupiesDebitBalance(row))
      : reservations;

  return assignConsumedReservationsToEnrollments(
    input.enrollmentsAsc,
    forAssign.map((row) => ({
      sessionDate: row.sessionDate,
      courseSlug: row.planning.courseSlug,
      debitedPackId: row.debitedPackId,
    })),
  );
}

function samePrismaDay(a: Date | null | undefined, b: Date | null | undefined): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return toPrismaDateLocal(a).getTime() === toPrismaDateLocal(b).getTime();
}

/**
 * Réalignement DB pour toute l'adhérente : packStartedAt / packExpiresAt / status
 * selon la **même** attribution FIFO que l'affichage fiche
 * (`allocateConsumedSessionsAcrossMemberEnrollments`, mode display).
 *
 * Évite le conflit UI vs réservation (ex. Expiration affichée 16/10 alors que
 * le toast bloquait au 07/08 car la DB gardait une ancienne date d'activation).
 * Les inscriptions prolongées (`prolongedAt`) ne sont pas écrasées.
 */
export async function repairFifoEnrollmentActivationForMember(memberId: string): Promise<void> {
  const enrollments = await prisma.memberPackEnrollment.findMany({
    where: { memberId },
    orderBy: [{ purchasedAt: "asc" }, { createdAt: "asc" }],
    include: {
      pack: {
        select: {
          durationDays: true,
          sessionCount: true,
          category: true,
          courseQuotas: { select: { courseSlug: true, sessionCount: true } },
        },
      },
    },
  });
  if (enrollments.length === 0) return;

  const allocations = await allocateConsumedSessionsAcrossMemberEnrollments({
    memberId,
    enrollmentsAsc: enrollments,
    countingMode: "display",
  });

  for (const enrollment of enrollments) {
    if (enrollment.status !== "PENDING_START" && enrollment.status !== "ACTIVE") continue;
    // Prolongation admin : la date de fin stockée prime.
    if (enrollment.prolongedAt != null) continue;

    const alloc = allocations.get(enrollment.id);
    if (!alloc) continue;

    if (alloc.consumedTotal <= 0) {
      if (
        enrollment.packStartedAt != null ||
        enrollment.packExpiresAt != null ||
        enrollment.status !== "PENDING_START"
      ) {
        await prisma.memberPackEnrollment.update({
          where: { id: enrollment.id },
          data: {
            packStartedAt: null,
            packExpiresAt: null,
            status: "PENDING_START",
            closedAt: null,
          },
        });
      }
      continue;
    }

    const packStartedAt = alloc.firstSessionDate;
    if (!packStartedAt) continue;
    const packExpiresAt =
      addPackDurationToStartDate(packStartedAt, enrollment.pack.durationDays) ?? null;

    const startedSame = samePrismaDay(enrollment.packStartedAt, packStartedAt);
    const expiresSame = samePrismaDay(enrollment.packExpiresAt, packExpiresAt);
    if (startedSame && expiresSame && enrollment.status === "ACTIVE") continue;

    await prisma.memberPackEnrollment.update({
      where: { id: enrollment.id },
      data: {
        packStartedAt,
        packExpiresAt,
        status: "ACTIVE",
        closedAt: null,
      },
    });
  }
}

/**
 * @deprecated Préférer `repairFifoEnrollmentActivationForMember` (source unique FIFO).
 * Conservé pour compat : délègue au réalignement adhérente entière.
 */
export async function repairFifoEnrollmentActivationForPack(input: {
  memberId: string;
  packId: string;
  durationDays: string | null;
  courseQuotas: { courseSlug: string; sessionCount: number }[];
  sessionCount: number | null;
  category?: string | null;
}): Promise<void> {
  void input.packId;
  void input.durationDays;
  void input.courseQuotas;
  void input.sessionCount;
  void input.category;
  await repairFifoEnrollmentActivationForMember(input.memberId);
}

/**
 * Après un débit de séance : démarre uniquement l'inscription FIFO courante
 * (plus ancienne encore non pleine). Ne démarre jamais le pack suivant tant que
 * le précédent du même catalogue a encore des séances.
 */
export async function consumeOldestOpenEnrollmentOnDebit(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    packId: string;
    sessionDateDb: Date;
    durationDays: string | null;
  },
): Promise<void> {
  const pack = await tx.pack.findUnique({
    where: { id: input.packId },
    select: {
      sessionCount: true,
      category: true,
      courseQuotas: { select: { courseSlug: true, sessionCount: true } },
    },
  });
  if (!pack) return;

  const openEnrollments = await tx.memberPackEnrollment.findMany({
    where: {
      memberId: input.memberId,
      packId: input.packId,
      status: { in: ["PENDING_START", "ACTIVE"] },
    },
    orderBy: [{ purchasedAt: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      purchasedAt: true,
      status: true,
      packStartedAt: true,
      additionalSessionsCredit: true,
    },
  });
  if (openEnrollments.length === 0) return;

  const allocations = await allocateFifoPackConsumptions({
    memberId: input.memberId,
    packId: input.packId,
    enrollmentsAsc: openEnrollments,
    courseQuotas: pack.courseQuotas,
    sessionCount: pack.sessionCount,
    category: pack.category,
  });

  // Cible = plus ancienne inscription encore non pleine (FIFO).
  let targetId: string | null = null;
  for (const enrollment of openEnrollments) {
    const alloc = allocations.get(enrollment.id);
    if (!alloc) continue;
    if (alloc.remainingTotal > 0) {
      targetId = enrollment.id;
      break;
    }
  }
  if (!targetId) {
    targetId = openEnrollments[openEnrollments.length - 1]!.id;
  }

  const target = openEnrollments.find((e) => e.id === targetId);
  if (!target || target.packStartedAt) return;

  // Ne démarre le pack suivant que s'il est bien la cible FIFO
  // (tous les packs plus anciens sont déjà pleins).
  const olderStillOpen = openEnrollments.some((e) => {
    if (e.id === target.id) return false;
    if (e.purchasedAt.getTime() > target.purchasedAt.getTime()) return false;
    const olderAlloc = allocations.get(e.id);
    return (olderAlloc?.remainingTotal ?? 0) > 0;
  });
  if (olderStillOpen) return;

  const alloc = allocations.get(targetId);
  const packStartedAt = alloc?.firstSessionDate ?? input.sessionDateDb;
  const packExpiresAt = addPackDurationToStartDate(packStartedAt, input.durationDays) ?? null;
  await tx.memberPackEnrollment.update({
    where: { id: target.id },
    data: {
      packStartedAt,
      packExpiresAt,
      status: "ACTIVE",
      closedAt: null,
    },
  });
}

async function countPackConsumingReservations(
  tx: Prisma.TransactionClient,
  memberId: string,
  packId: string,
): Promise<number> {
  const rows = await tx.reservation.findMany({
    where: {
      memberId,
      debitedPackId: packId,
      AND: [CONSUMING_RESERVATION_STATUSES],
    },
    select: { status: true, sessionDate: true },
  });
  return rows.filter((row) => reservationOccupiesDebitBalance(row)).length;
}

/**
 * Si plus aucune réservation ne consomme le pack, efface packStartedAt (inscription + membre)
 * pour que « 1ʳᵉ réservation » redevienne « Pas encore démarré ».
 */
export async function resetPackStartWhenNoConsumption(
  tx: Prisma.TransactionClient,
  input: { memberId: string; packId: string; enrollmentId?: string },
): Promise<boolean> {
  const stillConsuming = await countPackConsumingReservations(tx, input.memberId, input.packId);
  if (stillConsuming > 0) return false;

  await tx.memberPackEnrollment.updateMany({
    where: {
      memberId: input.memberId,
      packId: input.packId,
      status: { in: ["PENDING_START", "ACTIVE"] },
      packStartedAt: { not: null },
      ...(input.enrollmentId ? { id: input.enrollmentId } : {}),
    },
    data: {
      packStartedAt: null,
      packExpiresAt: null,
      status: "PENDING_START",
      closedAt: null,
    },
  });

  const member = await tx.member.findUnique({
    where: { id: input.memberId },
    select: { packId: true, packStartedAt: true },
  });
  if (member?.packId === input.packId && member.packStartedAt) {
    await tx.member.update({
      where: { id: input.memberId },
      data: { packStartedAt: null },
    });
  }

  return true;
}

/**
 * Pack « 1 séance » : après remboursement intégral, efface packStartedAt pour que le pack
 * ne reste pas « Terminé » (l'affichage / le solde traitent packStartedAt comme consommation).
 */
export async function reopenSingleSessionPackAfterFullRefund(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    packId: string;
    sessionCount: number | null;
    courseQuotas: { courseSlug: string; sessionCount: number }[];
  },
): Promise<boolean> {
  const reset = await resetPackStartWhenNoConsumption(tx, {
    memberId: input.memberId,
    packId: input.packId,
  });
  if (!reset) return false;

  if (input.courseQuotas.length > 0) return true;
  if (input.sessionCount !== 1) return true;

  await tx.memberPackBalance.deleteMany({
    where: { memberId: input.memberId, packId: input.packId },
  });
  await tx.memberPackBalance.create({
    data: {
      memberId: input.memberId,
      packId: input.packId,
      courseSlug: null,
      remaining: 1,
    },
  });

  return true;
}

/** Backfill depuis pack_payments pour les adhérentes existantes (une fois par membre). */
export async function ensureMemberPackEnrollmentsBackfilled(memberId: string): Promise<void> {
  const existingCount = await prisma.memberPackEnrollment.count({ where: { memberId } });
  if (existingCount > 0) return;

  const [member, payments] = await Promise.all([
    prisma.member.findUnique({
      where: { id: memberId },
      select: { packId: true, packStartedAt: true },
    }),
    prisma.packPayment.findMany({
      where: { memberId, paymentKind: { in: ["FULL", "DEPOSIT"] } },
      orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        packId: true,
        paidAt: true,
        createdAt: true,
      },
    }),
  ]);

  if (!member || payments.length === 0) return;

  const packIds = [...new Set(payments.map((p) => p.packId))];
  const packs = await prisma.pack.findMany({
    where: { id: { in: packIds } },
    select: { id: true, durationDays: true },
  });
  const durationByPackId = new Map(packs.map((p) => [p.id, p.durationDays]));

  try {
    await prisma.$transaction(async (tx) => {
      // Re-check inside the transaction to avoid concurrent double-backfill races.
      const lockedCount = await tx.memberPackEnrollment.count({ where: { memberId } });
      if (lockedCount > 0) return;

      const enrollmentIds: { id: string; packId: string; purchasedAt: Date }[] = [];

      for (const payment of payments) {
        const existingForPayment = await tx.memberPackEnrollment.findUnique({
          where: { packPaymentId: payment.id },
          select: { id: true, packId: true, purchasedAt: true, memberId: true },
        });
        if (existingForPayment) {
          if (existingForPayment.memberId === memberId) {
            enrollmentIds.push({
              id: existingForPayment.id,
              packId: existingForPayment.packId,
              purchasedAt: existingForPayment.purchasedAt,
            });
          }
          continue;
        }

        const row = await tx.memberPackEnrollment.create({
          data: {
            memberId,
            packId: payment.packId,
            packPaymentId: payment.id,
            purchasedAt: payment.paidAt ?? payment.createdAt,
            status: "PENDING_START",
          },
        });
        enrollmentIds.push({ id: row.id, packId: payment.packId, purchasedAt: row.purchasedAt });
      }

      if (enrollmentIds.length === 0) return;

      const byPack = new Map<string, typeof enrollmentIds>();
      for (const row of enrollmentIds) {
        const list = byPack.get(row.packId) ?? [];
        list.push(row);
        byPack.set(row.packId, list);
      }

      for (const [packId, rows] of byPack) {
        const sorted = [...rows].sort((a, b) => a.purchasedAt.getTime() - b.purchasedAt.getTime());
        const isCurrentPack = member.packId === packId;
        const latest = sorted[sorted.length - 1]!;

        for (let i = 0; i < sorted.length - 1; i++) {
          await tx.memberPackEnrollment.update({
            where: { id: sorted[i]!.id },
            data: { status: "REPLACED", closedAt: sorted[i + 1]!.purchasedAt },
          });
        }

        if (isCurrentPack && member.packStartedAt) {
          const durationDays = durationByPackId.get(packId) ?? null;
          const packExpiresAt = addPackDurationToStartDate(member.packStartedAt, durationDays);
          await tx.memberPackEnrollment.update({
            where: { id: latest.id },
            data: {
              packStartedAt: member.packStartedAt,
              packExpiresAt: packExpiresAt ?? null,
              status: "ACTIVE",
            },
          });
        } else if (!isCurrentPack || !member.packStartedAt) {
          if (sorted.length > 1 || !isCurrentPack) {
            const lastStatus = isCurrentPack ? "PENDING_START" : "REPLACED";
            await tx.memberPackEnrollment.update({
              where: { id: latest.id },
              data:
                lastStatus === "REPLACED"
                  ? { status: "REPLACED", closedAt: new Date() }
                  : { status: "PENDING_START" },
            });
          }
        }
      }
    });
  } catch (error) {
    // Concurrent request already created the enrollments — treat as success.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002" &&
      Array.isArray(error.meta?.target) &&
      error.meta.target.includes("packPaymentId")
    ) {
      return;
    }
    throw error;
  }
}

export async function getEnrollmentPaymentTotals(
  memberId: string,
  packPaymentId: string | null,
): Promise<{
  totalPaidDinars: number;
  packPaymentMethod: import("@/lib/pack-payment-method").PackPaymentMethodValue | null;
  depositPaymentMethod: import("@/lib/pack-payment-method").PackPaymentMethodValue | null;
}> {
  if (!packPaymentId) {
    return { totalPaidDinars: 0, packPaymentMethod: null, depositPaymentMethod: null };
  }

  const payment = await prisma.packPayment.findUnique({
    where: { id: packPaymentId },
    select: {
      amountDinars: true,
      paymentKind: true,
      paymentMethod: true,
      packSaleTotalDinars: true,
      paidAt: true,
      packId: true,
    },
  });
  if (!payment) {
    return { totalPaidDinars: 0, packPaymentMethod: null, depositPaymentMethod: null };
  }

  if (payment.paymentKind === "CREDIT") {
    return {
      totalPaidDinars: 0,
      packPaymentMethod: payment.paymentMethod,
      depositPaymentMethod: null,
    };
  }

  if (payment.paymentKind === "DEPOSIT" && payment.packSaleTotalDinars != null) {
    const related = await prisma.packPayment.findMany({
      where: {
        memberId,
        packId: payment.packId,
        packSaleTotalDinars: payment.packSaleTotalDinars,
        paidAt: { gte: payment.paidAt },
      },
      orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }],
      select: { amountDinars: true, paymentKind: true, paymentMethod: true },
    });
    const totalPaidDinars = related.reduce((sum, row) => sum + row.amountDinars, 0);
    const deposit = related.find((r) => r.paymentKind === "DEPOSIT");
    const balance = related.find((r) => r.paymentKind === "BALANCE");
    const full = related.find((r) => r.paymentKind === "FULL");
    const packPaymentMethod = balance?.paymentMethod ?? full?.paymentMethod ?? deposit?.paymentMethod ?? null;
    const depositPaymentMethod = deposit?.paymentMethod ?? null;
    return { totalPaidDinars, packPaymentMethod, depositPaymentMethod };
  }

  return {
    totalPaidDinars: payment.amountDinars,
    packPaymentMethod: payment.paymentMethod,
    depositPaymentMethod: null,
  };
}

export async function countEnrollmentConsumedSessions(input: {
  memberId: string;
  packId: string;
  courseQuotas: { courseSlug: string; sessionCount: number }[];
  sessionCount: number | null;
  packStartedAt: Date | null;
  packExpiresAt: Date | null;
}): Promise<number> {
  if (!input.packStartedAt) return 0;

  const packStartDate = packStartDateLocal(input.packStartedAt);
  if (!packStartDate) return 0;

  const expiresAt = input.packExpiresAt
    ? packStartDateLocal(input.packExpiresAt)
    : packExpiresAtLocal(input.packStartedAt, null);

  const dateFilter = {
    gte: packStartDate,
    ...(expiresAt ? { lte: expiresAt } : {}),
  };

  if (input.courseQuotas.length > 0) {
    const rows = await prisma.reservation.findMany({
      where: {
        memberId: input.memberId,
        ...CONSUMING_RESERVATION_STATUSES,
        sessionDate: dateFilter,
        planning: { courseSlug: { in: input.courseQuotas.map((q) => q.courseSlug) } },
      },
      select: { id: true },
    });
    return rows.length;
  }

  if (input.sessionCount != null) {
    return prisma.reservation.count({
      where: {
        memberId: input.memberId,
        ...CONSUMING_RESERVATION_STATUSES,
        sessionDate: dateFilter,
      },
    });
  }

  return 0;
}

function enrollmentPeriodSessionDateFilter(input: {
  periodStart: Date | null;
  periodEndExclusive: Date | null;
}): Prisma.DateTimeFilter | undefined {
  const filter: Prisma.DateTimeFilter = {
    ...(input.periodStart ? { gte: input.periodStart } : {}),
    ...(input.periodEndExclusive ? { lt: input.periodEndExclusive } : {}),
  };
  return Object.keys(filter).length > 0 ? filter : undefined;
}

function enrollmentConsumedWhere(input: {
  memberId: string;
  packId: string;
  courseQuotas: { courseSlug: string; sessionCount: number }[];
  /** Catégorie catalogue — filtre les cours quand le pack n'a pas de quotas. */
  category?: string | null;
  periodStart: Date | null;
  periodEndExclusive: Date | null;
}): Prisma.ReservationWhereInput {
  const sessionDate = enrollmentPeriodSessionDateFilter(input);
  const quotaSlugs = input.courseQuotas.map((q) => q.courseSlug);
  const eligibilitySlugs =
    quotaSlugs.length > 0
      ? quotaSlugs
      : getEligibilityForPack({
          category: input.category ?? null,
          courseQuotas: [],
        }).allowedCourseSlugs;

  return {
    memberId: input.memberId,
    ...(sessionDate ? { sessionDate } : {}),
    AND: [
      DISPLAY_CONSUMED_RESERVATION_STATUSES,
      {
        OR: [
          { debitedPackId: input.packId },
          { debitedPackId: null, status: "ATTENDED" },
        ],
      },
    ],
    ...(eligibilitySlugs.length > 0
      ? { planning: { courseSlug: { in: eligibilitySlugs } } }
      : {}),
  };
}

/**
 * Compte les séances consommées sur la période d'une inscription pack.
 * `periodStart` null = pas de borne basse (présences historiques avant la date d'achat).
 * `periodEndExclusive` = début du renouvellement suivant (`packStartedAt` / achat) ou clôture.
 */
export async function countEnrollmentConsumedSessionsInPeriod(input: {
  memberId: string;
  packId: string;
  courseQuotas: { courseSlug: string; sessionCount: number }[];
  sessionCount: number | null;
  category?: string | null;
  periodStart: Date | null;
  periodEndExclusive: Date | null;
}): Promise<number> {
  const totalCap =
    input.courseQuotas.length > 0
      ? input.courseQuotas.reduce((sum, q) => sum + q.sessionCount, 0)
      : input.sessionCount;

  const baseWhere = enrollmentConsumedWhere(input);

  if (totalCap == null) {
    return prisma.reservation.count({ where: baseWhere });
  }

  const rows = await prisma.reservation.findMany({
    where: baseWhere,
    orderBy: [{ sessionDate: "asc" }, { createdAt: "asc" }],
    take: totalCap,
    select: { id: true },
  });
  return rows.length;
}

/**
 * Répartition des séances consommées par cours (même fenêtre FIFO / plafond que le total).
 * Sert à afficher « Reformer X/15 · Mat Y/15 » cohérent avec « Séances (X+Y)/30 ».
 */
export async function countEnrollmentConsumedSessionsByCourseInPeriod(input: {
  memberId: string;
  packId: string;
  courseQuotas: { courseSlug: string; sessionCount: number }[];
  sessionCount: number | null;
  category?: string | null;
  periodStart: Date | null;
  periodEndExclusive: Date | null;
}): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const q of input.courseQuotas) {
    counts.set(q.courseSlug, 0);
  }
  if (input.courseQuotas.length === 0) return counts;

  const totalCap = input.courseQuotas.reduce((sum, q) => sum + q.sessionCount, 0);
  const rows = await prisma.reservation.findMany({
    where: enrollmentConsumedWhere(input),
    orderBy: [{ sessionDate: "asc" }, { createdAt: "asc" }],
    take: totalCap,
    select: { planning: { select: { courseSlug: true } } },
  });

  for (const row of rows) {
    const slug = row.planning.courseSlug;
    if (!counts.has(slug)) continue;
    counts.set(slug, (counts.get(slug) ?? 0) + 1);
  }
  return counts;
}

/**
 * Première séance consommée (présence / annulation tardive) sur la période d'inscription.
 * Sert à renseigner Pack début / expiration quand `packStartedAt` n'a jamais été synchronisé
 * (ex. pack clôturé après renouvellement ou saisie historique).
 */
export async function findFirstEnrollmentConsumedSessionDate(input: {
  memberId: string;
  packId: string;
  courseQuotas: { courseSlug: string; sessionCount: number }[];
  periodStart: Date | null;
  periodEndExclusive: Date | null;
}): Promise<Date | null> {
  const row = await prisma.reservation.findFirst({
    where: enrollmentConsumedWhere(input),
    orderBy: [{ sessionDate: "asc" }, { createdAt: "asc" }],
    select: { sessionDate: true },
  });
  return row?.sessionDate ?? null;
}

/** Persiste packStartedAt / packExpiresAt sur une inscription à partir de la 1ʳᵉ consommation. */
export async function backfillEnrollmentStartFromFirstConsumption(input: {
  enrollmentId: string;
  memberId: string;
  packId: string;
  courseQuotas: { courseSlug: string; sessionCount: number }[];
  durationDays: string | null;
  periodStart: Date | null;
  periodEndExclusive: Date | null;
}): Promise<{ packStartedAt: Date; packExpiresAt: Date | null } | null> {
  const firstSessionDate = await findFirstEnrollmentConsumedSessionDate({
    memberId: input.memberId,
    packId: input.packId,
    courseQuotas: input.courseQuotas,
    periodStart: input.periodStart,
    periodEndExclusive: input.periodEndExclusive,
  });
  if (!firstSessionDate) return null;

  const packExpiresAt = addPackDurationToStartDate(firstSessionDate, input.durationDays) ?? null;
  await prisma.memberPackEnrollment.update({
    where: { id: input.enrollmentId },
    data: {
      packStartedAt: firstSessionDate,
      packExpiresAt,
      status: "ACTIVE",
      closedAt: null,
    },
  });
  return { packStartedAt: firstSessionDate, packExpiresAt };
}
