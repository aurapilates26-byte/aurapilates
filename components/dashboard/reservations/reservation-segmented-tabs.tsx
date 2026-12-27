"use client";

import type { ReactNode } from "react";
import type { ReservationsListTab } from "@/lib/reservation-display";
import { RESERVATION_TAB_LABELS } from "@/lib/reservation-display";
import type { ReservationHistoryCourseCount } from "@/lib/reservation-history-counts";
import { formatHistoryCourseBreakdown } from "@/lib/reservation-history-counts";

const tabBtnBase =
  "flex flex-1 items-center justify-center rounded-lg px-2 py-2 text-center text-[11px] font-semibold transition sm:px-3 sm:text-xs md:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-medium/40";
const tabBtnActive = "border border-brand-medium/25 bg-white text-brand-dark shadow-sm";
const tabBtnIdle = "text-brand-dark/70 hover:bg-white/60 hover:text-brand-dark";

const DEFAULT_TAB_ORDER: readonly ReservationsListTab[] = ["upcoming", "history", "packs"];

type ReservationSegmentedTabsProps = {
  value: ReservationsListTab;
  onChange: (tab: ReservationsListTab) => void;
  ariaLabel?: string;
  className?: string;
  /** Onglets affichés (défaut : prochaines / historique / packs). */
  tabs?: readonly ReservationsListTab[];
  /** Libellé personnalisé pour un usage spécifique (les autres usages gardent les valeurs par défaut). */
  tabLabels?: Partial<Record<ReservationsListTab, string>>;
  /** Nombre de séances / packs par onglet (affiché à côté du libellé). */
  counts?: Partial<Record<ReservationsListTab, number>>;
  /** Libellés empilés sur deux lignes pour les interfaces compactes. */
  tabLabelLines?: Partial<Record<ReservationsListTab, readonly [string, string]>>;
  /** Détail par cours pour l'onglet Historique (pack Reformer + Mat, etc.). */
  historyCourseBreakdown?: ReservationHistoryCourseCount[];
  /** Détail personnalisé sous l'onglet Historique. */
  historyBreakdownText?: string;
  /** Couleurs spécifiques aux onglets, sans changer le style des autres usages. */
  tabToneClasses?: Partial<
    Record<ReservationsListTab, { active: string; idle: string; selectedCount?: string }>
  >;
};

function TabCountBadge({
  count,
  selected,
  selectedClassName,
}: {
  count: number;
  selected: boolean;
  selectedClassName?: string;
}) {
  return (
    <span
      className={`ml-1.5 inline-flex min-w-[1.25rem] shrink-0 items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
        selected
          ? selectedClassName ?? "bg-brand-dark/10 text-brand-dark"
          : "bg-brand-dark/5 text-brand-dark/65"
      }`}
    >
      {count}
    </span>
  );
}

function StackedTabLabel({
  lines,
  countBadge,
}: {
  lines: readonly [string, string];
  countBadge: ReactNode;
}) {
  const countColumnClass = countBadge ? "grid-cols-[auto_1.875rem]" : "grid-cols-1";

  return (
    <span
      className={`inline-grid shrink-0 ${countColumnClass} grid-rows-2 items-center gap-y-0.5 leading-tight lg:inline-flex lg:grid-cols-none lg:grid-rows-none lg:gap-x-1`}
    >
      <span className="col-start-1 row-start-1 whitespace-nowrap text-center lg:col-auto lg:row-auto">{lines[0]}</span>
      <span className="relative col-start-1 row-start-2 whitespace-nowrap text-center lg:hidden">
        {lines[1]}
        {countBadge ? (
          <span className="absolute left-full top-1/2 -translate-y-1/2">{countBadge}</span>
        ) : null}
      </span>
      {countBadge ? (
        <span className="hidden items-center whitespace-nowrap lg:inline-flex">
          {lines[1]}
          {countBadge}
        </span>
      ) : (
        <span className="hidden whitespace-nowrap lg:inline-flex">{lines[1]}</span>
      )}
    </span>
  );
}

function TabLabelContent({
  tab,
  label,
  count,
  isSelected,
  labelLines,
  selectedCountClassName,
  historyCourseBreakdown,
  historyBreakdownText,
}: {
  tab: ReservationsListTab;
  label: string;
  count: number | undefined;
  isSelected: boolean;
  labelLines?: readonly [string, string];
  selectedCountClassName?: string;
  historyCourseBreakdown?: ReservationHistoryCourseCount[];
  historyBreakdownText?: string;
}) {
  const countBadge =
    typeof count === "number" ? (
      <TabCountBadge
        count={count}
        selected={isSelected}
        selectedClassName={selectedCountClassName}
      />
    ) : null;
  const breakdownText =
    historyBreakdownText ??
    (historyCourseBreakdown && historyCourseBreakdown.length >= 2
      ? formatHistoryCourseBreakdown(historyCourseBreakdown)
      : "");
  const showBreakdown = tab === "history" && Boolean(breakdownText);
  const labelContent = labelLines ? (
    <StackedTabLabel lines={labelLines} countBadge={countBadge} />
  ) : (
    <span className="inline-flex items-center justify-center">
      {label}
      {countBadge}
    </span>
  );

  if (showBreakdown) {
    return (
      <span className={`flex w-full flex-col items-center gap-0.5 ${labelLines ? "text-center" : ""}`}>
        {labelContent}
        <span
          className={`w-full text-center text-[10px] font-medium leading-tight tabular-nums ${
            isSelected ? "text-brand-dark/75" : "text-brand-dark/55"
          }`}
        >
          {breakdownText}
        </span>
      </span>
    );
  }

  return labelContent;
}

export function ReservationSegmentedTabs({
  value,
  onChange,
  ariaLabel = "Affichage des réservations",
  className = "",
  tabs = DEFAULT_TAB_ORDER,
  counts,
  tabLabels,
  tabLabelLines,
  historyCourseBreakdown,
  historyBreakdownText,
  tabToneClasses,
}: ReservationSegmentedTabsProps) {
  return (
    <div
      className={`flex rounded-xl border border-brand-medium/20 bg-zinc-50/80 p-1 ${className}`.trim()}
      role="tablist"
      aria-label={ariaLabel}
    >
      {tabs.map((tab) => {
        const isSelected = value === tab;
        const tabTone = tabToneClasses?.[tab];
        const label = tabLabels?.[tab] ?? RESERVATION_TAB_LABELS[tab];
        const labelLines = tabLabelLines?.[tab];
        const count = counts?.[tab];
        const breakdown = tab === "history" ? historyCourseBreakdown : undefined;
        const breakdownText =
          tab === "history"
            ? historyBreakdownText ??
              (breakdown && breakdown.length >= 2
                ? formatHistoryCourseBreakdown(breakdown)
                : "")
            : "";
        const breakdownSuffix =
          breakdownText ? ` — ${breakdownText}` : "";
        const unit = tab === "packs" ? "pack" : "séance";
        const tabAriaLabel =
          typeof count === "number"
            ? `${labelLines ? labelLines.join(" ") : label}, ${count} ${unit}${count > 1 ? "s" : ""}${breakdownSuffix}`
            : labelLines
              ? labelLines.join(" ")
              : label;

        const labelContent = (
          <TabLabelContent
            tab={tab}
            label={label}
            count={count}
            isSelected={isSelected}
            labelLines={labelLines}
            selectedCountClassName={isSelected ? tabTone?.selectedCount : undefined}
            historyCourseBreakdown={breakdown}
            historyBreakdownText={historyBreakdownText}
          />
        );

        if (isSelected) {
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              className={`${tabBtnBase} ${tabTone?.active ?? tabBtnActive}`}
              onClick={() => onChange(tab)}
              aria-selected="true"
              aria-label={tabAriaLabel}
            >
              {labelContent}
            </button>
          );
        }

        return (
          <button
            key={tab}
            type="button"
            role="tab"
            className={`${tabBtnBase} ${tabTone?.idle ?? tabBtnIdle}`}
            onClick={() => onChange(tab)}
            aria-selected="false"
            aria-label={tabAriaLabel}
          >
            {labelContent}
          </button>
        );
      })}
    </div>
  );
}
