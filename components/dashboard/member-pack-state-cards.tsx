"use client";

import { DashboardStatCards } from "@/components/ui/dashboard-stat-cards";
import {
  StatExpiredIcon,
  StatFinishedIcon,
  StatPlayIcon,
  StatProlongedIcon,
  StatUsersIcon,
} from "@/components/ui/dashboard-stat-card-icons";
import type {
  MemberPackStateFilter,
  MemberPrimaryPackStateCounts,
} from "@/lib/member-primary-pack-state";
import {
  memberPrimaryPackStatCardActiveClass,
  memberPrimaryPackStatCardIdleClass,
} from "@/lib/member-primary-pack-state";

type MemberPackStateCardsProps = {
  counts: MemberPrimaryPackStateCounts;
  value: MemberPackStateFilter;
  onChange: (value: MemberPackStateFilter) => void;
};

export function MemberPackStateCards({ counts, value, onChange }: MemberPackStateCardsProps) {
  const items = [
    {
      id: "ALL",
      label: "Total",
      count: counts.total,
      icon: <StatUsersIcon />,
      activeClass: "border-brand-dark/40 bg-brand-dark/5 ring-2 ring-brand-dark/15",
      idleClass: "border-brand-medium/20 bg-zinc-50",
    },
    {
      id: "consuming",
      label: "En cours",
      count: counts.consuming,
      icon: <StatPlayIcon />,
      activeClass: memberPrimaryPackStatCardActiveClass("consuming"),
      idleClass: memberPrimaryPackStatCardIdleClass("consuming"),
    },
    {
      id: "expired",
      label: "Expiré",
      count: counts.expired,
      icon: <StatExpiredIcon />,
      activeClass: memberPrimaryPackStatCardActiveClass("expired"),
      idleClass: memberPrimaryPackStatCardIdleClass("expired"),
    },
    {
      id: "prolonged",
      label: "Prolongé",
      count: counts.prolonged,
      icon: <StatProlongedIcon />,
      activeClass: memberPrimaryPackStatCardActiveClass("prolonged"),
      idleClass: memberPrimaryPackStatCardIdleClass("prolonged"),
    },
    {
      id: "finished",
      label: "Terminé",
      count: counts.finished,
      icon: <StatFinishedIcon />,
      activeClass: memberPrimaryPackStatCardActiveClass("finished"),
      idleClass: memberPrimaryPackStatCardIdleClass("finished"),
    },
  ];

  return (
    <DashboardStatCards
      items={items}
      activeId={value}
      onSelect={(id) => {
        if (id === value) {
          onChange("ALL");
          return;
        }
        onChange(id as MemberPackStateFilter);
      }}
    />
  );
}
