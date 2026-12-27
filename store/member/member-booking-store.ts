import { create } from "zustand";
import type { MemberOwnedPackDto } from "@/lib/admin/member-owned-packs";
import type {
  MemberBookingRules,
  MemberPackSummary,
  MemberPlanningOccurrence,
  MemberPlanningPeriodMeta,
  MemberPlanningWindow,
  MemberReservationItem,
} from "@/types/member/booking";

type MemberBookingState = {
  occurrences: MemberPlanningOccurrence[];
  myReservations: MemberReservationItem[];
  reservationHistory: MemberReservationItem[];
  planningRange: { from: string; to: string } | null;
  planningWindow: MemberPlanningWindow;
  periodMeta: MemberPlanningPeriodMeta | null;
  eligibility: { mode: "mixed" | "single" | "unknown"; allowedCourseSlugs: string[] } | null;
  bookableCourseSlugs: string[];
  packSummary: MemberPackSummary | null;
  ownedPacks: MemberOwnedPackDto[] | null;
  ownedPacksError: string | null;
  bookingRules: MemberBookingRules | null;
  /** Charge planning + réservations + solde pack (source unique). */
  loadAll: () => Promise<void>;
};

let ownedPacksRequest: Promise<MemberOwnedPackDto[]> | null = null;

function fetchOwnedPacks(): Promise<MemberOwnedPackDto[]> {
  if (!ownedPacksRequest) {
    ownedPacksRequest = (async () => {
      const response = await fetch("/api/member/owned-packs", { cache: "no-store" });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error ?? "Impossible de charger vos packs.");
      }

      const data = (await response.json()) as { items?: MemberOwnedPackDto[] };
      if (!Array.isArray(data.items)) throw new Error("Données de packs invalides.");
      return data.items;
    })().finally(() => {
      ownedPacksRequest = null;
    });
  }
  return ownedPacksRequest;
}

export const useMemberBookingStore = create<MemberBookingState>((set) => ({
  occurrences: [],
  myReservations: [],
  reservationHistory: [],
  planningRange: null,
  planningWindow: "WEEKLY",
  periodMeta: null,
  eligibility: null,
  bookableCourseSlugs: [],
  packSummary: null,
  ownedPacks: null,
  ownedPacksError: null,
  bookingRules: null,
  loadAll: async () => {
    const [oRes, mRes] = await Promise.all([
      fetch("/api/member/planning", { cache: "no-store" }),
      fetch("/api/member/reservations", { cache: "no-store" }),
    ]);
    if (!oRes.ok) {
      const d = (await oRes.json().catch(() => null)) as { error?: string };
      throw new Error(d?.error ?? "Impossible de charger le planning.");
    }
    if (!mRes.ok) {
      const d = (await mRes.json().catch(() => null)) as { error?: string };
      throw new Error(d?.error ?? "Impossible de charger vos réservations.");
    }
    const oData = (await oRes.json()) as {
      occurrences: MemberPlanningOccurrence[];
      range?: { from: string; to: string };
      bookingWindow?: MemberPlanningWindow;
      periodMeta?: MemberPlanningPeriodMeta;
      eligibility?: { mode: "mixed" | "single" | "unknown"; allowedCourseSlugs: string[] };
      bookableCourseSlugs?: string[];
      bookingRules?: MemberBookingRules;
    };
    const mData = (await mRes.json()) as {
      items: MemberReservationItem[];
      history?: MemberReservationItem[];
      packSummary?: MemberPackSummary;
    };
    set({
      occurrences: oData.occurrences,
      myReservations: mData.items,
      reservationHistory: mData.history ?? [],
      planningRange: oData.range ?? null,
      planningWindow: oData.bookingWindow ?? "WEEKLY",
      periodMeta: oData.periodMeta ?? null,
      eligibility: oData.eligibility ?? null,
      bookableCourseSlugs: oData.bookableCourseSlugs ?? oData.eligibility?.allowedCourseSlugs ?? [],
      packSummary: mData.packSummary ?? null,
      bookingRules: oData.bookingRules ?? null,
    });
    set({ ownedPacksError: null });
    void fetchOwnedPacks()
      .then((ownedPacks) => set({ ownedPacks, ownedPacksError: null }))
      .catch((error: unknown) =>
        set({
          ownedPacksError: error instanceof Error ? error.message : "Impossible de charger vos packs.",
        }),
      );
  },
}));
