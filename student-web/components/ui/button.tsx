"use client";

import type { ButtonHTMLAttributes } from "react";

import { cn } from "@/lib/cn";

type ButtonVariant = "primary" | "secondary" | "ghost";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
};

export function Button({
  className,
  type = "button",
  variant = "primary",
  ...props
}: ButtonProps) {
  return (
    <button
      className={cn(
        "inline-flex items-center justify-center rounded-full px-5 py-3 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60",
        variant === "primary" &&
          "bg-[var(--accent)] text-[var(--accent-ink)] hover:brightness-105",
        variant === "secondary" &&
          "border border-white/10 bg-white/[0.08] text-white hover:bg-white/[0.12]",
        variant === "ghost" &&
          "text-[var(--muted)] hover:bg-white/[0.08] hover:text-white",
        className,
      )}
      type={type}
      {...props}
    />
  );
}
