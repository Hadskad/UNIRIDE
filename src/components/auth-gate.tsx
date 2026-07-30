'use client';

import { Loader2 } from 'lucide-react';
import { AdminSignIn } from '@/app/auth/sign-in/sign-in';
import { useAuth } from '@/lib/auth-context';

export function AuthGate({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-slate-100 text-slate-500">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span className="ml-2 text-sm">Verifying admin access</span>
      </main>
    );
  }

  if (!user) return <AdminSignIn />;
  return children;
}
