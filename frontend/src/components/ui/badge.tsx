import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-tight transition-colors",
  {
    variants: {
      variant: {
        default:
          "border-[var(--border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]",
        success:
          "border-[var(--ok-border)] bg-[var(--ok-bg)] text-[var(--ok)]",
        warning:
          "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn)]",
        danger:
          "border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger)]",
        accent:
          "border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--accent)]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
