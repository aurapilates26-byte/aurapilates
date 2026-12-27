type DashboardOverviewCardsProps = {
  memberStats?: {
    reservedThisWeek: number;
    reservedWaitlist?: number;
    nextSessionDateYmd: string;
    nextSessionDayAndTime: string;
    subscriptionPackLine: string;
    subscriptionStatusLine: string;
    packExpiresLabel: string;
    packCreatedLabel: string;
  };
};

type OverviewCard = {
  title: string;
  value: string;
  valueSecondary?: string;
  description?: string;
  toneClass: string;
  titleToneClass?: string;
  valueToneClass?: string;
  secondaryToneClass?: string;
  /** "stat" = chiffre mis en avant ; "detail" = lignes texte (abonnement, dates) */
  valueStyle: "stat" | "detail";
};

function isPlaceholderValue(value: string) {
  const t = value.trim();
  return t === "" || t === "—" || t === "-";
}

/** Chiffre (ex. cours réservés). */
function statValueClassName(textToneClass: string) {
  return `mt-2 text-[1.65rem] font-semibold leading-none tracking-tight ${textToneClass} sm:mt-2.5 sm:text-[1.85rem] lg:mt-3 lg:text-[2rem] lg:font-bold`;
}

/** Tiret vide (prochaine séance, etc.) — plus discret que le chiffre stat. */
function placeholderValueClassName(textToneClass: string) {
  return `mt-1.5 text-base font-medium leading-none ${textToneClass} sm:mt-2 sm:text-lg lg:mt-2 lg:text-xl`;
}

/** Texte informatif (pack, dates) — taille réduite et cohérente sur tous les écrans. */
function detailValueClassName(textToneClass: string) {
  return [
    `mt-1.5 text-[10px] font-medium leading-snug ${textToneClass}`,
    "line-clamp-2 break-words hyphens-auto",
    "sm:mt-1.5 sm:text-[11px]",
    "md:text-xs md:leading-snug",
    "lg:mt-2 lg:text-[13px]",
  ].join(" ");
}

function valueClassName(style: OverviewCard["valueStyle"], value: string, textToneClass = "text-brand-dark") {
  if (style === "stat") return statValueClassName(textToneClass);
  if (isPlaceholderValue(value)) return placeholderValueClassName(textToneClass);
  return detailValueClassName(textToneClass);
}

export function DashboardOverviewCards({ memberStats }: DashboardOverviewCardsProps) {
  const cards: OverviewCard[] = [
    {
      title: "Cours réservés",
      value: String(memberStats?.reservedThisWeek ?? 0),
      valueSecondary:
        (memberStats?.reservedWaitlist ?? 0) > 0
          ? `dont ${memberStats!.reservedWaitlist} en attente`
          : undefined,
      toneClass: "border-brand-medium/35 bg-brand-light/60",
      titleToneClass: "text-amber-900",
      valueToneClass: "text-amber-900",
      secondaryToneClass: "text-amber-800",
      valueStyle: "stat",
    },
    {
      title: "Prochaine séance",
      value: memberStats?.nextSessionDayAndTime ?? "—",
      valueSecondary: memberStats?.nextSessionDateYmd ?? "—",
      toneClass: "border-green-200 bg-green-50",
      titleToneClass: "text-green-900",
      valueToneClass: "text-green-900",
      valueStyle: "detail",
    },
    {
      title: "Abonnement",
      value: memberStats?.subscriptionPackLine ?? "—",
      valueSecondary: memberStats?.subscriptionStatusLine ?? "—",
      toneClass: "border-sky-200 bg-sky-50",
      titleToneClass: "text-sky-900",
      valueToneClass: "text-sky-900",
      valueStyle: "detail",
    },
    {
      title: "Fin du pack",
      value: memberStats?.packCreatedLabel ?? "—",
      valueSecondary: memberStats?.packExpiresLabel ?? "—",
      toneClass: "border-pink-200 bg-pink-50",
      titleToneClass: "text-pink-900",
      valueToneClass: "text-pink-900",
      secondaryToneClass: "text-pink-900",
      valueStyle: "detail",
    },
  ];

  const gridClass = "grid grid-cols-2 gap-3 sm:gap-4 md:gap-4 lg:grid-cols-4";

  return (
    <div className={gridClass}>
      {cards.map((card) => (
        <article
          key={card.title}
          className={`flex min-w-0 flex-col rounded-2xl border p-3 text-center shadow-sm sm:p-3.5 lg:p-4 ${card.toneClass}`}
        >
          <p className={`text-[11px] font-extrabold tracking-tight sm:text-xs lg:text-[13px] ${card.titleToneClass ?? "text-brand-dark"}`}>
            {card.title}
          </p>
          <p className={valueClassName(card.valueStyle, card.value, card.valueToneClass)} title={card.value}>
            {card.value}
          </p>
          {card.valueSecondary ? (
            <p
              className={`${
                card.valueStyle === "stat"
                  ? `mt-1 text-[10px] font-medium sm:text-[11px] ${card.secondaryToneClass ?? "text-brand-dark/70"}`
                  : `${valueClassName(card.valueStyle, card.valueSecondary, card.secondaryToneClass)} mt-0.5 sm:mt-0.5`
              }`}
              title={card.valueSecondary}
            >
              {card.valueSecondary}
            </p>
          ) : null}
          {card.description ? (
            <p className="mt-1 text-[10px] leading-relaxed text-brand-dark/75 line-clamp-2 sm:mt-1.5 sm:text-[11px] md:text-xs">
              {card.description}
            </p>
          ) : null}
        </article>
      ))}
    </div>
  );
}
