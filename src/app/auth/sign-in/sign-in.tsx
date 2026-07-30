'use client';

import { FormEvent, useState } from 'react';
import { LockKeyhole, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/lib/auth-context';

export function AdminSignIn() {
  const { signIn, error: authError } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await signIn(email, password);
    } catch (signInError) {
      setError(
        signInError instanceof Error
          ? signInError.message
          : 'Unable to sign in.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-100 px-4 py-12 flex items-center justify-center">
      <section className="w-full max-w-sm bg-white border border-slate-200 shadow-sm rounded-lg p-6">
        <div className="w-10 h-10 bg-blue-600 text-white rounded-md flex items-center justify-center mb-5">
          <LockKeyhole className="w-5 h-5" />
        </div>
        <h1 className="text-xl font-semibold text-slate-900">UniRide Admin</h1>
        <p className="text-sm text-slate-500 mt-1 mb-6">
          Sign in with an authorized operations account.
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block text-sm font-medium text-slate-700">
            Email
            <Input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              className="mt-1.5 h-10"
            />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Password
            <Input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
              className="mt-1.5 h-10"
            />
          </label>

          {(error || authError) && (
            <p role="alert" className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-md p-3">
              {error || authError}
            </p>
          )}

          <Button
            type="submit"
            disabled={submitting}
            className="w-full h-10 bg-blue-600 hover:bg-blue-700"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
            Sign in
          </Button>
        </form>
      </section>
    </main>
  );
}
