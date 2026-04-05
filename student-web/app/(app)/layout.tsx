import { SignedInGate } from "@/components/auth/signed-in-gate";

export default function AuthenticatedLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return <SignedInGate>{children}</SignedInGate>;
}
