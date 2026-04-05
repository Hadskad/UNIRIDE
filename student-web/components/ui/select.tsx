"use client";

import type { SelectHTMLAttributes } from "react";

import { cn } from "@/lib/cn";

export function Select({
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "uniride-select w-full rounded-2xl border border-[rgba(17,54,91,0.18)] bg-[#f5f9ff] px-4 py-3 text-[#0b1e31] outline-none transition focus:border-[var(--accent)] focus:bg-white",
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}
