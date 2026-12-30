import "server-only";

import { Prisma } from "@prisma/client";
import {
  countEnrollmentConsumedSessionsInPeriod,
} from "@/lib/admin/member-pack-enrollment";
import { listMemberOwnedPacks } from "@/lib/admin/member-owned-packs";
import { resetMemberPackBalancesForPack } from "@/lib/admin/member-pack-renewal";
import {
  isPackPaymentMethod,
  type PackPaymentMethodValue,
} from "@/lib/pack-payment-method";
import {
  precomputePackPayment,
  resolveFinalPackPaymentAmount,
  type PersonalDiscountInput,
} from "@/lib/admin/pack-payment";
import { startOfLocalToday } from "@/lib/calendar-day";
import { creditMemberPackSession } from "@/lib/member-pack-session-ledger";
import { normalizePackCategory } from "@/lib/pack-categories";
import {
  getEligibilityForPack,
  isCourseAllowedForPack,
} from "@/lib/pack-eligibility";
import { prisma } from "@/lib/prisma";

export function changeMemberPackEnrollmentErrorMessage(code: string): string {
  if (code === "NOT_FOUND") return "Inscription pack introuvable";
  if (code === "PACK_NOT_FOUND") return "Pack introuvable";
  if (code === "PACK_INACTIVE") return "Ce pack n'est plus actif";
  if (code === "CATEGORY_MISMATCH") {
    return "Le nouveau pack doit rester dans la même catégorie";
  }
  if (code === "INVALID_ADDITIONAL_SESSIONS") {
    return "Le nombre de séances supplémentaires est invalide";
  }
  if (code === "INVALID_PAYMENT_METHOD") return "Mode de paiement invalide";
  if (code === "NO_CHANGE") return "Aucune modification";
  return "Modification impossible";
}

export type ChangeMemberPackEnrollmentInput = {
  memberId: string;
  enrollmentId: string;
  packId: string;
  /** Séances en plus du catalogue du nouveau pack (report / conversion manuelle). */
  additionalSessions?: number;
  paymentMethod?: PackPaymentMethodValue | null;
  personalDiscount?: PersonalDiscountInput & { reason?: string } | null;
};

type PackBalanceShape = {
  id: string;
  category: string | null;
  sessionCount: number | null;
  courseQuotas: { courseSlug: string; sessionCount: number }[];
};

function enrollmentFutureSessionDateFilter(input: {
  periodStart: Date | null;
  periodEndExclusive: Date | null;
}): Prisma.DateTimeFilter {
  const today = startOfLocalToday();
  const gte =
    input.periodStart != null && input.periodStart.getTime() > today.getTime()
      ? input.periodStart
      : today;
  return {
    gte,
    ...(input.periodEndExclusive ? { lt: input.periodEndExclusive } : {}),
  };
}

/** Annule les réservations futures incompatibles avec la nouvelle catégorie du pack. */
async function releaseFutureIncompatibleReservations(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    packId: string;
    newPack: PackBalanceShape;
    periodStart: Date | null;
    periodEndExclusive: Date | null;
  },
): Promise<void> {
  const eligibility = getEligibilityForPack({
    category: input.newPack.category,
    courseQuotas: input.newPack.courseQuotas,
  });

  const reservations = await tx.reservation.findMany({
    where: {
      memberId: input.memberId,
      debitedPackId: input.packId,
      status: { in: ["BOOKED", "WAITLIST"] },
      sessionDate: enrollmentFutureSessionDateFilter(input),
    },
    select: {
      id: true,
      status: true,
      packRefundedAt: true,
      planning: { select: { courseSlug: true } },
      debitedPack: {
        select: {
          id: true,
          sessionCount: true,
          courseQuotas: { select: { courseSlug: true, sessionCount: true } },
        },
      },
    },
  });

  for (const reservation of reservations) {
    if (isCourseAllowedForPack(eligibility, reservation.planning.courseSlug)) continue;

    const wasBooked = reservation.status === "BOOKED";
    await tx.reservation.update({
      where: { id: reservation.id },
      data: {
        status: "CANCELLED",
        packRefundedAt: wasBooked ? new Date() : null,
      },
    });

    if (wasBooked && reservation.packRefundedAt == null && reservation.debitedPack) {
      await creditMemberPackSession(tx, {
        memberId: input.memberId,
        pack: reservation.debitedPack,
        courseSlug: reservation.planning.courseSlug,
      });
    }
  }
}

async function countFutureBookedOnPack(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    packId: string;
    pack: PackBalanceShape;
    periodStart: Date | null;
    periodEndExclusive: Date | null;
  },
): Promise<number> {
  const eligibility = getEligibilityForPack({
    category: input.pack.category,
    courseQuotas: input.pack.courseQuotas,
  });

  return tx.reservation.count({
    where: {
      memberId: input.memberId,
      debitedPackId: input.packId,
      status: "BOOKED",
      sessionDate: enrollmentFutureSessionDateFilter(input),
      ...(eligibility.allowedCourseSlugs.length > 0
        ? { planning: { courseSlug: { in: eligibility.allowedCourseSlugs } } }
        : {}),
    },
  });
}

async function applyPackBalanceWithAdditional(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    pack: PackBalanceShape;
    additionalSessions: number;
    consumedSessions: number;
    futureBookedCount?: number;
    oldPackId?: string;
  },
): Promise<void> {
  const { memberId, pack, oldPackId } = input;

  if (oldPackId && oldPackId !== pack.id) {
    const otherOpenOld = await tx.memberPackEnrollment.count({
      where: {
        memberId,
        packId: oldPackId,
        status: { in: ["PENDING_START", "ACTIVE"] },
      },
    });
    if (otherOpenOld === 0) {
      await tx.memberPackBalance.deleteMany({
        where: { memberId, packId: oldPackId },
      });
    }
  }

  // Solde partagé par packId = somme des restants de TOUTES les inscriptions ouvertes
  // (évite d'écraser le stock d'un 2e AURA GLOW parallèle).
  const allEnrollments = await tx.memberPackEnrollment.findMany({
    where: { memberId },
    orderBy: [{ purchasedAt: "asc" }, { createdAt: "asc" }],
    include: {
      pack: {
        select: {
          sessionCount: true,
          category: true,
          courseQuotas: { select: { courseSlug: true, sessionCount: true } },
        },
      },
    },
  });

  const { allocateConsumedSessionsAcrossMemberEnrollments } = await import(
    "@/lib/admin/member-pack-enrollment"
  );
  const allocations = await allocateConsumedSessionsAcrossMemberEnrollments({
    memberId,
    enrollmentsAsc: allEnrollments,
    countingMode: "debit",
    db: tx,
  });

  const openSamePack = allEnrollments.filter(
    (row) =>
      row.packId === pack.id &&
      (row.status === "ACTIVE" || row.status === "PENDING_START"),
  );

  await tx.memberPackBalance.deleteMany({
    where: { memberId, packId: pack.id },
  });

  if (pack.courseQuotas.length > 0) {
    const remainingBySlug = new Map<string, number>();
    for (const quota of pack.courseQuotas) {
      remainingBySlug.set(quota.courseSlug, 0);
    }
    for (const enrollment of openSamePack) {
      const alloc = allocations.get(enrollment.id);
      if (!alloc) continue;
      for (const quota of pack.courseQuotas) {
        remainingBySlug.set(
          quota.courseSlug,
          (remainingBySlug.get(quota.courseSlug) ?? 0) +
            (alloc.remainingByCourse.get(quota.courseSlug) ?? 0),
        );
      }
    }
    const rows = [...remainingBySlug.entries()].map(([courseSlug, remaining]) => ({
      memberId,
      packId: pack.id,
      courseSlug,
      remaining,
    }));
    if (rows.length > 0) {
      await tx.memberPackBalance.createMany({ data: rows, skipDuplicates: true });
    }
    return;
  }

  if (pack.sessionCount == null) return;

  let remainingTotal = 0;
  for (const enrollment of openSamePack) {
    const remaining = allocations.get(enrollment.id)?.remainingTotal ?? 0;
    if (Number.isFinite(remaining)) remainingTotal += remaining;
  }
  await tx.memberPackBalance.create({
    data: {
      memberId,
      packId: pack.id,
      courseSlug: null,
      remaining: remainingTotal,
    },
  });
}

function resolvePersonalDiscountInput(
  input: ChangeMemberPackEnrollmentInput,
  member: {
    personalDiscountType: PersonalDiscountInput["type"] | null;
    personalDiscountValue: number | null;
  } | null,
): PersonalDiscountInput | null {
  if (input.personalDiscount !== undefined) {
    return input.personalDiscount;
  }
  if (
    member?.personalDiscountType &&
    member.personalDiscountValue != null &&
    member.personalDiscountValue > 0
  ) {
    return {
      type: member.personalDiscountType,
      value: member.personalDiscountValue,
    };
  }
  return null;
}

export async function changeMemberPackEnrollment(input: ChangeMemberPackEnrollmentInput) {
  return prisma.$transaction(
    async (tx) => {
      const enrollment = await tx.memberPackEnrollment.findFirst({
        where: { id: input.enrollmentId, memberId: input.memberId },
        select: {
          id: true,
          packId: true,
          packPaymentId: true,
          packStartedAt: true,
          status: true,
          purchasedAt: true,
          closedAt: true,
          additionalSessionsCredit: true,
          categoryReassignedAt: true,
          pack: {
            select: {
              sessionCount: true,
              courseQuotas: { select: { courseSlug: true, sessionCount: true } },
              category: true,
            },
          },
        },
      });
      if (!enrollment) throw new Error("NOT_FOUND");

      const siblingEnrollments = await tx.memberPackEnrollment.findMany({
        where: { memberId: input.memberId, packId: enrollment.packId },
        orderBy: [{ purchasedAt: "asc" }, { createdAt: "asc" }],
        select: {
          id: true,
          packId: true,
          purchasedAt: true,
          packStartedAt: true,
          closedAt: true,
          status: true,
        },
      });
      const { getEnrollmentPeriodBounds } = await import("@/lib/member-pack-enrollment-period");
      const bounds = getEnrollmentPeriodBounds(enrollment, siblingEnrollments);
      const periodStart = bounds.periodStart ?? enrollment.purchasedAt;
      const periodEndExclusive = bounds.periodEndExclusive;

      const consumed = await countEnrollmentConsumedSessionsInPeriod({
        memberId: input.memberId,
        packId: enrollment.packId,
        courseQuotas: enrollment.pack.courseQuotas,
        sessionCount: enrollment.pack.sessionCount,
        category: enrollment.pack.category,
        periodStart,
        periodEndExclusive,
      });
      const hasUsage = consumed > 0 || enrollment.packStartedAt != null;

      const newPack = await tx.pack.findUnique({
        where: { id: input.packId },
        select: {
          id: true,
          name: true,
          isActive: true,
          category: true,
          sessionCount: true,
          priceCents: true,
          courseQuotas: { select: { courseSlug: true, sessionCount: true } },
        },
      });
      if (!newPack) throw new Error("PACK_NOT_FOUND");
      if (!newPack.isActive && newPack.id !== enrollment.packId) throw new Error("PACK_INACTIVE");

      const enrollmentCategory = normalizePackCategory(enrollment.pack.category ?? "");
      const newPackCategory = normalizePackCategory(newPack.category ?? "");
      const categoryChanged = enrollmentCategory !== newPackCategory;

      const additionalSessions = input.additionalSessions ?? 0;
      if (
        !Number.isInteger(additionalSessions) ||
        additionalSessions < 0 ||
        additionalSessions > 999
      ) {
        throw new Error("INVALID_ADDITIONAL_SESSIONS");
      }
      if (!categoryChanged && additionalSessions > 0 && !enrollment.categoryReassignedAt) {
        throw new Error("INVALID_ADDITIONAL_SESSIONS");
      }

      const creditTouched =
        input.additionalSessions !== undefined &&
        (categoryChanged || enrollment.categoryReassignedAt != null);

      const paymentMethod =
        input.paymentMethod === undefined
          ? undefined
          : input.paymentMethod === null
            ? null
            : isPackPaymentMethod(input.paymentMethod)
              ? input.paymentMethod
              : (() => {
                  throw new Error("INVALID_PAYMENT_METHOD");
                })();

      const packChanged = enrollment.packId !== newPack.id;
      const discountTouched = input.personalDiscount !== undefined;
      const willTouchPayment =
        paymentMethod !== undefined || discountTouched || packChanged;
      if (!packChanged && !willTouchPayment && !creditTouched) throw new Error("NO_CHANGE");

      const memberRow = await tx.member.findUnique({
        where: { id: input.memberId },
        select: {
          packId: true,
          personalDiscountType: true,
          personalDiscountValue: true,
        },
      });
      const personalDiscount = resolvePersonalDiscountInput(input, memberRow);

      if (discountTouched) {
        await tx.member.update({
          where: { id: input.memberId },
          data: input.personalDiscount
            ? {
                personalDiscountType: input.personalDiscount.type,
                personalDiscountValue: input.personalDiscount.value,
                personalDiscountReason: input.personalDiscount.reason?.trim() || null,
              }
            : {
                personalDiscountType: null,
                personalDiscountValue: null,
                personalDiscountReason: null,
              },
        });
      }

      const oldPackId = enrollment.packId;

      if (packChanged) {
        const enrollmentUpdateData: {
          packId: string;
          packStartedAt?: Date | null;
          packExpiresAt?: Date | null;
          status?: typeof enrollment.status;
          closedAt?: Date | null;
          additionalSessionsCredit?: number;
          categoryReassignedAt?: Date | null;
        } = { packId: newPack.id };

        if (categoryChanged) {
          enrollmentUpdateData.additionalSessionsCredit = additionalSessions;
          enrollmentUpdateData.categoryReassignedAt = new Date();
        } else {
          if (
            input.additionalSessions !== undefined &&
            enrollment.categoryReassignedAt != null
          ) {
            enrollmentUpdateData.additionalSessionsCredit = additionalSessions;
          }
          if (!hasUsage) {
            enrollmentUpdateData.packStartedAt = null;
            enrollmentUpdateData.packExpiresAt = null;
            enrollmentUpdateData.status = "PENDING_START";
            enrollmentUpdateData.closedAt = null;
          }
        }

        await tx.memberPackEnrollment.update({
          where: { id: enrollment.id },
          data: enrollmentUpdateData,
        });

        if (enrollment.packPaymentId) {
          const existingPayment = await tx.packPayment.findUnique({
            where: { id: enrollment.packPaymentId },
            select: {
              id: true,
              paymentKind: true,
              paidAt: true,
              note: true,
            },
          });

          const paymentUpdate: {
            packId: string;
            paymentMethod?: PackPaymentMethodValue | null;
            amountDinars?: number;
            listPriceDinars?: number | null;
            promotionId?: string | null;
            personalDiscountType?: PersonalDiscountInput["type"] | null;
            personalDiscountValue?: number | null;
            personalDiscountDinars?: number;
            packSaleTotalDinars?: number | null;
            note?: string | null;
          } = {
            packId: newPack.id,
            ...(paymentMethod !== undefined ? { paymentMethod } : {}),
          };

          if (existingPayment?.paymentKind === "FULL") {
            const precomputed = await precomputePackPayment(newPack.id, existingPayment.paidAt);
            if (precomputed) {
              const { amountDinars, personalDiscountDinars } = resolveFinalPackPaymentAmount(
                precomputed.resolved.amountDinars,
                personalDiscount,
              );
              paymentUpdate.amountDinars = amountDinars;
              paymentUpdate.listPriceDinars = precomputed.resolved.listPriceDinars;
              paymentUpdate.promotionId = precomputed.resolved.promotionId;
              paymentUpdate.personalDiscountType = personalDiscount?.type ?? null;
              paymentUpdate.personalDiscountValue = personalDiscount?.value ?? null;
              paymentUpdate.personalDiscountDinars = personalDiscountDinars;
              paymentUpdate.packSaleTotalDinars = null;
            }
          } else if (existingPayment?.paymentKind === "DEPOSIT" || existingPayment?.paymentKind === "BALANCE") {
            const precomputed = await precomputePackPayment(newPack.id, existingPayment.paidAt);
            if (precomputed?.resolved.listPriceDinars != null) {
              const { amountDinars } = resolveFinalPackPaymentAmount(
                precomputed.resolved.amountDinars,
                personalDiscount,
              );
              paymentUpdate.packSaleTotalDinars = amountDinars;
            }
          }

          const adjustmentNote = categoryChanged
            ? `Pack modifié (changement catégorie) : ${newPack.name}${
                additionalSessions > 0 ? ` · +${additionalSessions} séances reportées` : ""
              }`
            : `Pack modifié : ${newPack.name}`;
          paymentUpdate.note = existingPayment?.note
            ? `${existingPayment.note} · ${adjustmentNote}`
            : adjustmentNote;

          await tx.packPayment.update({
            where: { id: enrollment.packPaymentId },
            data: paymentUpdate,
          });
        } else if (paymentMethod !== undefined && paymentMethod !== null) {
          const unpaidPayment = await tx.packPayment.create({
            data: {
              memberId: input.memberId,
              packId: newPack.id,
              amountDinars: 0,
              listPriceDinars: newPack.priceCents,
              paidAt: enrollment.purchasedAt,
              source: "MANUAL",
              paymentKind: "FULL",
              paymentMethod,
              note: `Pack modifié : ${newPack.name}`,
            },
          });
          await tx.memberPackEnrollment.update({
            where: { id: enrollment.id },
            data: { packPaymentId: unpaidPayment.id },
          });
        }

        const member = await tx.member.findUnique({
          where: { id: input.memberId },
          select: { packId: true, packStartedAt: true },
        });
        if (member?.packId === oldPackId || member?.packId === newPack.id) {
          await tx.member.update({
            where: { id: input.memberId },
            data:
              hasUsage || categoryChanged
                ? { packId: newPack.id }
                : { packId: newPack.id, packStartedAt: null },
          });
        }

        if (categoryChanged) {
          const sessionDateFilter =
            periodStart != null
              ? {
                  gte: periodStart,
                  ...(periodEndExclusive ? { lt: periodEndExclusive } : {}),
                }
              : undefined;

          await releaseFutureIncompatibleReservations(tx, {
            memberId: input.memberId,
            packId: oldPackId,
            newPack,
            periodStart,
            periodEndExclusive,
          });

          if (hasUsage) {
            await tx.reservation.updateMany({
              where: {
                memberId: input.memberId,
                debitedPackId: oldPackId,
                ...(sessionDateFilter ? { sessionDate: sessionDateFilter } : {}),
              },
              data: { debitedPackId: newPack.id },
            });
          }

          const futureBookedCount = await countFutureBookedOnPack(tx, {
            memberId: input.memberId,
            packId: newPack.id,
            pack: newPack,
            periodStart,
            periodEndExclusive,
          });

          await applyPackBalanceWithAdditional(tx, {
            memberId: input.memberId,
            pack: newPack,
            additionalSessions,
            consumedSessions: consumed,
            futureBookedCount,
            oldPackId,
          });
        } else if (hasUsage) {
          const sessionDateFilter =
            periodStart != null
              ? {
                  gte: periodStart,
                  ...(periodEndExclusive ? { lt: periodEndExclusive } : {}),
                }
              : undefined;

          await tx.reservation.updateMany({
            where: {
              memberId: input.memberId,
              debitedPackId: oldPackId,
              ...(sessionDateFilter ? { sessionDate: sessionDateFilter } : {}),
            },
            data: { debitedPackId: newPack.id },
          });

          await tx.memberPackBalance.updateMany({
            where: { memberId: input.memberId, packId: oldPackId },
            data: { packId: newPack.id },
          });

          if (
            input.additionalSessions !== undefined &&
            (categoryChanged || enrollment.categoryReassignedAt != null)
          ) {
            await applyPackBalanceWithAdditional(tx, {
              memberId: input.memberId,
              pack: newPack,
              additionalSessions,
              consumedSessions: consumed,
              oldPackId,
            });
          }
        } else {
          const otherOpenSameOldPack = await tx.memberPackEnrollment.count({
            where: {
              memberId: input.memberId,
              packId: oldPackId,
              id: { not: enrollment.id },
              status: { in: ["PENDING_START", "ACTIVE"] },
            },
          });
          if (otherOpenSameOldPack === 0) {
            await tx.memberPackBalance.deleteMany({
              where: { memberId: input.memberId, packId: oldPackId },
            });
          }

          await resetMemberPackBalancesForPack(tx, {
            memberId: input.memberId,
            packId: newPack.id,
          });
        }
      } else if (willTouchPayment) {
        if (!enrollment.packPaymentId) {
          if (paymentMethod !== undefined && paymentMethod !== null) {
            const unpaidPayment = await tx.packPayment.create({
              data: {
                memberId: input.memberId,
                packId: newPack.id,
                amountDinars: 0,
                listPriceDinars: newPack.priceCents,
                paidAt: enrollment.purchasedAt,
                source: "MANUAL",
                paymentKind: "FULL",
                paymentMethod,
                note: `Mode de paiement renseigné : ${newPack.name}`,
              },
            });
            await tx.memberPackEnrollment.update({
              where: { id: enrollment.id },
              data: { packPaymentId: unpaidPayment.id },
            });
          }
        } else {
          const existingPayment = await tx.packPayment.findUnique({
            where: { id: enrollment.packPaymentId },
            select: {
              id: true,
              paymentKind: true,
              paidAt: true,
              note: true,
            },
          });

          const paymentUpdate: {
            paymentMethod?: PackPaymentMethodValue | null;
            amountDinars?: number;
            listPriceDinars?: number | null;
            promotionId?: string | null;
            personalDiscountType?: PersonalDiscountInput["type"] | null;
            personalDiscountValue?: number | null;
            personalDiscountDinars?: number;
            packSaleTotalDinars?: number | null;
          } = {
            ...(paymentMethod !== undefined ? { paymentMethod } : {}),
          };

          if (discountTouched && existingPayment?.paymentKind === "FULL") {
            const precomputed = await precomputePackPayment(newPack.id, existingPayment.paidAt);
            if (precomputed) {
              const { amountDinars, personalDiscountDinars } = resolveFinalPackPaymentAmount(
                precomputed.resolved.amountDinars,
                personalDiscount,
              );
              paymentUpdate.amountDinars = amountDinars;
              paymentUpdate.listPriceDinars = precomputed.resolved.listPriceDinars;
              paymentUpdate.promotionId = precomputed.resolved.promotionId;
              paymentUpdate.personalDiscountType = personalDiscount?.type ?? null;
              paymentUpdate.personalDiscountValue = personalDiscount?.value ?? null;
              paymentUpdate.personalDiscountDinars = personalDiscountDinars;
              paymentUpdate.packSaleTotalDinars = null;
            }
          }

          await tx.packPayment.update({
            where: { id: enrollment.packPaymentId },
            data: paymentUpdate,
          });
        }
      }

      // Indépendant du paiement : le dialog envoie souvent la remise à chaque save,
      // ce qui prenait la branche paiement et sautait la maj des séances supplémentaires (5→6 restait 1/6).
      if (!packChanged && creditTouched) {
        await tx.memberPackEnrollment.update({
          where: { id: enrollment.id },
          data: { additionalSessionsCredit: additionalSessions },
        });

        const futureBookedCount = await countFutureBookedOnPack(tx, {
          memberId: input.memberId,
          packId: newPack.id,
          pack: newPack,
          periodStart,
          periodEndExclusive,
        });

        await applyPackBalanceWithAdditional(tx, {
          memberId: input.memberId,
          pack: newPack,
          additionalSessions,
          consumedSessions: consumed,
          futureBookedCount,
        });
      }

      return { enrollmentId: enrollment.id, packId: newPack.id };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      maxWait: 5000,
      timeout: 10000,
    },
  );
}

export async function changeMemberPackEnrollmentAndList(input: ChangeMemberPackEnrollmentInput) {
  const result = await changeMemberPackEnrollment(input);
  const { reclaimSessionsOntoEnrollmentFromNewerPacks } = await import(
    "@/lib/admin/reclaim-pack-sessions-fifo"
  );
  const { syncBalancesFromOpenEnrollments } = await import("@/lib/admin/member-owned-packs");
  const { repairFifoEnrollmentActivationForMember } = await import(
    "@/lib/admin/member-pack-enrollment"
  );

  // Upgrade START→GLOW (même catégorie) : rapatrier les séances encore sur un pack plus récent.
  await reclaimSessionsOntoEnrollmentFromNewerPacks({
    memberId: input.memberId,
    enrollmentId: result.enrollmentId,
  });
  await syncBalancesFromOpenEnrollments(input.memberId);
  await repairFifoEnrollmentActivationForMember(input.memberId);

  const items = await listMemberOwnedPacks(input.memberId);
  return items;
}
