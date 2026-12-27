"use client";

import { useState } from "react";
import { signOut } from "next-auth/react";

export function LogoutButton({ iconOnly = false }: { iconOnly?: boolean }) {
  const [isLoading, setIsLoading] = useState(false);

  const handleLogout = async () => {
    setIsLoading(true);
    await signOut({ callbackUrl: "/connexion", redirect: true });
  };

  return (
    <button
      type="button"
      onClick={() => void handleLogout()}
      disabled={isLoading}
      aria-label={iconOnly ? "Se déconnecter" : undefined}
      title={iconOnly ? "Se déconnecter" : undefined}
      aria-busy={isLoading}
      className={
        iconOnly
          ? "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-brand-dark transition hover:bg-brand-dark/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-dark/30 disabled:cursor-not-allowed disabled:opacity-60 sm:h-9 sm:w-9"
          : "w-full rounded-lg border border-brand-medium/30 bg-white px-3 py-2 text-left text-sm font-medium text-brand-dark transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-70"
      }
    >
      {iconOnly ? (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-4 w-4 sm:h-5 sm:w-5"
          aria-hidden="true"
        >
          <path d="M14 7l5 5-5 5" />
          <path d="M19 12H9" />
          <path d="M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4" />
        </svg>
      ) : isLoading ? (
        "Déconnexion…"
      ) : (
        "Se déconnecter"
      )}
    </button>
  );
}
