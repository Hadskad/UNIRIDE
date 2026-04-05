import { StudentReadyGate } from "@/components/auth/student-ready-gate";
import { StudentShell } from "@/components/layout/student-shell";

export default function StudentLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <StudentReadyGate>
      <StudentShell>{children}</StudentShell>
    </StudentReadyGate>
  );
}
