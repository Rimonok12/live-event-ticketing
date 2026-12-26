"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Ticket } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/components/AuthProvider";

export default function LoginPage() {
  const router = useRouter();
  const { setUser } = useAuth();

  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res =
        mode === "login"
          ? await api.login(email.trim(), password)
          : await api.register(email.trim(), password, fullName.trim());
      setUser(res.user);
      if (res.user.role === "ORGANIZER") {
        router.push("/organizer");
      } else {
        router.push("/");
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Sign-in failed."
      );
    } finally {
      setLoading(false);
    }
  };

  const fillDemo = (demoEmail: string, demoPassword: string) => {
    setMode("login");
    setEmail(demoEmail);
    setPassword(demoPassword);
    setError(null);
  };

  return (
    <div className="max-w-md mx-auto py-6 sm:py-10 space-y-5">
      <div
        className="rounded-2xl border p-6 sm:p-7 space-y-5"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
      >
        <div className="space-y-1.5 text-center">
          <div
            className="w-11 h-11 rounded-xl mx-auto flex items-center justify-center"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-ink)" }}
          >
            <Ticket className="w-5 h-5" />
          </div>
          <h1 className="text-xl font-bold tracking-tight pt-1">
            {mode === "login" ? "Sign in to Dhaka Stage" : "Create customer account"}
          </h1>
          <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
            Sessions use secure HttpOnly cookies shared across REST and WebSocket connections.
          </p>
        </div>

        <div
          className="grid grid-cols-2 p-1 rounded-xl border"
          style={{ backgroundColor: "var(--surface-muted)", borderColor: "var(--border)" }}
        >
          {(["login", "register"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => {
                setMode(tab);
                setError(null);
              }}
              className="pressable focus-ring h-9 rounded-lg text-sm font-medium cursor-pointer"
              style={{
                backgroundColor: mode === tab ? "var(--surface)" : "transparent",
                color: mode === tab ? "var(--ink)" : "var(--ink-secondary)",
              }}
            >
              {tab === "login" ? "Sign in" : "Register"}
            </button>
          ))}
        </div>

        <form onSubmit={submit} className="space-y-3.5">
          {mode === "register" && (
            <div className="space-y-1">
              <label htmlFor="name" className="text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>
                Full name
              </label>
              <input
                id="name"
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="focus-ring w-full h-10 px-3 rounded-lg border text-sm"
                style={{
                  backgroundColor: "var(--bg)",
                  borderColor: "var(--border)",
                  color: "var(--ink)",
                }}
              />
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="email" className="text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>
              Email address
            </label>
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="focus-ring w-full h-10 px-3 rounded-lg border text-sm"
              style={{
                backgroundColor: "var(--bg)",
                borderColor: "var(--border)",
                color: "var(--ink)",
              }}
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="password" className="text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>
              Password
            </label>
            <input
              id="password"
              type="password"
              required
              minLength={6}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="focus-ring w-full h-10 px-3 rounded-lg border text-sm"
              style={{
                backgroundColor: "var(--bg)",
                borderColor: "var(--border)",
                color: "var(--ink)",
              }}
            />
          </div>

          {error && (
            <p
              role="alert"
              className="text-xs rounded-lg border px-3 py-2"
              style={{
                backgroundColor: "var(--danger-bg)",
                borderColor: "var(--danger-border)",
                color: "var(--danger)",
              }}
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="pressable focus-ring w-full h-11 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-ink)" }}
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            {mode === "login" ? "Sign in" : "Create account"}
          </button>
        </form>
      </div>

      {/* Seeded demo accounts helper */}
      <div
        className="rounded-2xl border p-4 space-y-2.5"
        style={{ backgroundColor: "var(--surface-muted)", borderColor: "var(--border)" }}
      >
        <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--ink-muted)" }}>
          Seeded test accounts
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => fillDemo("customer@demo.local", "demo1234")}
            className="pressable focus-ring text-left p-3 rounded-xl border text-xs cursor-pointer"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
          >
            <p className="font-semibold">Customer</p>
            <p className="font-mono-num" style={{ color: "var(--ink-secondary)" }}>
              customer@demo.local
            </p>
            <p className="font-mono-num" style={{ color: "var(--ink-muted)" }}>
              demo1234
            </p>
          </button>
          <button
            type="button"
            onClick={() => fillDemo("organizer@demo.local", "demo1234")}
            className="pressable focus-ring text-left p-3 rounded-xl border text-xs cursor-pointer"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
          >
            <p className="font-semibold">Organizer</p>
            <p className="font-mono-num" style={{ color: "var(--ink-secondary)" }}>
              organizer@demo.local
            </p>
            <p className="font-mono-num" style={{ color: "var(--ink-muted)" }}>
              demo1234
            </p>
          </button>
        </div>
      </div>
    </div>
  );
}
