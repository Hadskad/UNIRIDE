"use client";

import type { InputHTMLAttributes } from "react";

import { cn } from "@/lib/cn";

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "w-full rounded-2xl border border-white/10 bg-white/[0.06] px-4 py-3 text-white outline-none transition placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:bg-white/10",
        className,
      )}
      {...props}
    />
  );
}
