"use client";

import React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LogOut, Moon, Sun, Ticket, User as UserIcon } from "lucide-react";
import { useTheme } from "./ThemeProvider";
import { useAuth } from "./AuthProvider";

export function Header() {
  const pathname = usePathname();
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();
  const { user, logout } = useAuth();

  const handleLogout = async () => {
    await logout();
    router.push("/");
  };

  const navLink = (href: string, label: string) => {
    const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
    return (
      <Link
        href={href}
        className="pressable focus-ring px-2.5 sm:px-3 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap"
        style={{
          backgroundColor: active ? "var(--surface-muted)" : "transparent",
          color: active ? "var(--ink)" : "var(--ink-secondary)",
        }}
      >
        {label}
      </Link>
    );
  };

  return (
    <header
      className="sticky top-0 z-30 border-b backdrop-blur-md"
      style={{
        borderColor: "var(--border)",
        backgroundColor: "color-mix(in srgb, var(--surface) 88%, transparent)",
      }}
    >
      <div className="max-w-6xl mx-auto px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 sm:gap-5 min-w-0">
          <Link
            href="/"
            className="focus-ring flex items-center gap-2 rounded-lg shrink-0"
            aria-label="Dhaka Stage home"
          >
            <span
              className="w-8 h-8 rounded-lg flex items-center justify-center border"
              style={{
                backgroundColor: "var(--accent)",
                borderColor: "var(--accent)",
                color: "var(--accent-ink)",
              }}
            >
              <Ticket className="w-4 h-4" strokeWidth={2.2} />
            </span>
            <span className="font-semibold tracking-tight text-sm sm:text-base hidden xs:inline sm:inline">
              Dhaka Stage
            </span>
          </Link>

          <nav className="flex items-center gap-0.5 sm:gap-1" aria-label="Main navigation">
            {navLink("/", "Seats")}
            {user && navLink("/bookings", "Bookings")}
            {user?.role === "ORGANIZER" && navLink("/organizer", "Organizer")}
          </nav>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            className="pressable focus-ring w-9 h-9 rounded-lg border flex items-center justify-center cursor-pointer"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--border)",
              color: "var(--ink)",
            }}
          >
            {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          {user ? (
            <div className="flex items-center gap-1.5">
              <span
                className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border"
                style={{
                  borderColor: "var(--border)",
                  backgroundColor: "var(--surface-muted)",
                  color: "var(--ink-secondary)",
                }}
              >
                <UserIcon className="w-3.5 h-3.5" />
                <span className="max-w-[140px] truncate">{user.email}</span>
              </span>
              <button
                type="button"
                onClick={handleLogout}
                aria-label="Sign out"
                className="pressable focus-ring h-9 px-2.5 sm:px-3 rounded-lg border text-xs sm:text-sm font-medium flex items-center gap-1.5 cursor-pointer"
                style={{
                  borderColor: "var(--border)",
                  backgroundColor: "var(--surface)",
                  color: "var(--ink)",
                }}
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </div>
          ) : (
            <Link
              href="/login"
              className="pressable focus-ring h-9 px-3 sm:px-4 rounded-lg text-xs sm:text-sm font-semibold flex items-center"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-ink)",
              }}
            >
              Sign in
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
