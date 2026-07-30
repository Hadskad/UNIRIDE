'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import {
  AlertTriangle,
  Check,
  Copy,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  cancelManualPayout,
  confirmManualPayout,
  getManualPayout,
  listManualPayoutCandidates,
  listPayoutBanks,
  saveDriverBankAccount,
  startManualPayout,
} from '@/lib/admin-api';
import {
  ManualPayoutCandidate,
  ManualPayoutIntentResponse,
  PayoutBankOption,
} from '@/types/payouts';

interface ManualPayoutDialogProps {
  user: User;
  onCompleted: () => void;
}

function formatMoney(amount: number, currency = 'NGN') {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

function candidateLabel(candidate: ManualPayoutCandidate) {
  return candidate.name || candidate.phone || candidate.driverId;
}

export function ManualPayoutDialog({
  user,
  onCompleted,
}: ManualPayoutDialogProps) {
  const [open, setOpen] = useState(false);
  const [candidates, setCandidates] = useState<ManualPayoutCandidate[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);
  const [selectedBankId, setSelectedBankId] = useState<string>('');
  const [search, setSearch] = useState('');
  const [bankEditorCandidate, setBankEditorCandidate] =
    useState<ManualPayoutCandidate | null>(null);
  const [bankOptions, setBankOptions] = useState<PayoutBankOption[]>([]);
  const [loadingBanks, setLoadingBanks] = useState(false);
  const [bankCode, setBankCode] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [active, setActive] = useState<ManualPayoutIntentResponse | null>(null);
  const [transferReference, setTransferReference] = useState('');
  const [clientRequestId, setClientRequestId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCancellation, setShowCancellation] = useState(false);
  const [noTransferMade, setNoTransferMade] = useState(false);
  const [cancellationReason, setCancellationReason] = useState(
    'Manual payout cancelled before transfer.'
  );

  const selectedCandidate = useMemo(
    () => candidates.find((candidate) => candidate.driverId === selectedDriverId) ?? null,
    [candidates, selectedDriverId]
  );
  const visibleCandidates = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return candidates;
    return candidates.filter((candidate) =>
      [candidate.name, candidate.phone, candidate.plateNumber, candidate.driverId]
        .filter(Boolean)
        .some((value) => value!.toLowerCase().includes(query))
    );
  }, [candidates, search]);

  const reset = useCallback(() => {
    setCandidates([]);
    setNextCursor(null);
    setSelectedDriverId(null);
    setSelectedBankId('');
    setSearch('');
    setBankEditorCandidate(null);
    setBankOptions([]);
    setLoadingBanks(false);
    setBankCode('');
    setAccountNumber('');
    setActive(null);
    setTransferReference('');
    setClientRequestId(null);
    setError(null);
    setShowCancellation(false);
    setNoTransferMade(false);
    setCancellationReason('Manual payout cancelled before transfer.');
  }, []);

  const loadCandidates = useCallback(
    async (cursor: string | null = null) => {
      setLoadingCandidates(true);
      setError(null);
      try {
        const response = await listManualPayoutCandidates(user, {
          limit: 25,
          cursor,
        });
        setCandidates((current) =>
          cursor ? [...current, ...response.drivers] : response.drivers
        );
        setNextCursor(response.pageInfo.nextCursor);
      } catch (loadError) {
        setError(
          loadError instanceof Error
            ? loadError.message
            : 'Unable to load payout candidates.'
        );
      } finally {
        setLoadingCandidates(false);
      }
    },
    [user]
  );

  useEffect(() => {
    if (!open || active) return;
    const task = window.setTimeout(() => void loadCandidates(), 0);
    return () => window.clearTimeout(task);
  }, [active, loadCandidates, open]);

  function selectCandidate(candidate: ManualPayoutCandidate) {
    setSelectedDriverId(candidate.driverId);
    const defaultAccount =
      candidate.bankAccounts.find((account) => account.isDefault) ??
      candidate.bankAccounts[0];
    setSelectedBankId(defaultAccount?.bankAccountId ?? '');
    setError(null);
  }

  async function openBankEditor(candidate: ManualPayoutCandidate) {
    const currentAccount =
      candidate.bankAccounts.find((account) => account.isDefault) ??
      candidate.bankAccounts[0] ??
      null;
    setBankEditorCandidate(candidate);
    setBankCode(currentAccount?.bankCode ?? '');
    setAccountNumber('');
    setError(null);
    if (bankOptions.length > 0) return;

    setLoadingBanks(true);
    try {
      const response = await listPayoutBanks(user);
      setBankOptions(
        [...response.banks].sort((left, right) => left.name.localeCompare(right.name))
      );
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : 'Unable to load banks.'
      );
    } finally {
      setLoadingBanks(false);
    }
  }

  async function saveBankAccount() {
    if (!bankEditorCandidate || !bankCode || !/^[0-9]{10,20}$/.test(accountNumber)) {
      return;
    }
    const currentAccount =
      bankEditorCandidate.bankAccounts.find((account) => account.isDefault) ??
      bankEditorCandidate.bankAccounts[0] ??
      null;
    setSubmitting(true);
    setError(null);
    try {
      const response = await saveDriverBankAccount(
        user,
        bankEditorCandidate.driverId,
        {
          ...(currentAccount
            ? { bankAccountId: currentAccount.bankAccountId }
            : {}),
          bankCode,
          accountNumber,
        }
      );
      setCandidates((current) =>
        current.map((candidate) => {
          if (candidate.driverId !== bankEditorCandidate.driverId) return candidate;
          const bankAccounts = currentAccount
            ? candidate.bankAccounts.map((account) =>
                account.bankAccountId === currentAccount.bankAccountId
                  ? response.account
                  : account
              )
            : [...candidate.bankAccounts, response.account];
          const ineligibilityReasons = candidate.ineligibilityReasons.filter(
            (reason) => reason !== 'No verified bank account'
          );
          return {
            ...candidate,
            bankAccounts,
            ineligibilityReasons,
            eligible: ineligibilityReasons.length === 0,
          };
        })
      );
      if (selectedDriverId === bankEditorCandidate.driverId) {
        setSelectedBankId(response.account.bankAccountId);
      }
      toast.success(currentAccount ? 'Bank account updated.' : 'Bank account added.');
      setBankEditorCandidate(null);
      setBankCode('');
      setAccountNumber('');
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : 'Unable to save bank account.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function beginPayout() {
    if (!selectedCandidate || !selectedBankId) return;
    setSubmitting(true);
    setError(null);
    try {
      const requestId =
        clientRequestId ?? `manual_${crypto.randomUUID().replaceAll('-', '_')}`;
      setClientRequestId(requestId);
      const response = await startManualPayout(user, {
        driverId: selectedCandidate.driverId,
        bankAccountId: selectedBankId,
        clientRequestId: requestId,
      });
      if (response.intent.status === 'confirmed') {
        toast.info('This payout was already confirmed.');
        setOpen(false);
        reset();
        onCompleted();
        return;
      }
      if (response.intent.status === 'cancelled') {
        toast.info('This payout was already cancelled.');
        setOpen(false);
        reset();
        onCompleted();
        return;
      }
      setTransferReference(response.intent.transferReference ?? '');
      setActive(response);
    } catch (startError) {
      setError(
        startError instanceof Error
          ? startError.message
          : 'Unable to start manual payout.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function resumePayout(intentId: string) {
    setSubmitting(true);
    setError(null);
    try {
      const response = await getManualPayout(user, intentId);
      setActive(response);
      setTransferReference(response.intent.transferReference ?? '');
    } catch (resumeError) {
      setError(
        resumeError instanceof Error
          ? resumeError.message
          : 'Unable to resume manual payout.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function copyValue(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied.`);
    } catch {
      toast.error(`Unable to copy ${label.toLowerCase()}.`);
    }
  }

  async function confirmPayout() {
    if (!active || !transferReference.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await confirmManualPayout(
        user,
        active.intent.intentId,
        transferReference.trim()
      );
      if (result.reviewRequired) {
        setActive((current) =>
          current
            ? {
                ...current,
                intent: {
                  ...current.intent,
                  status: 'review_required',
                  reviewReason: result.intent.reviewReason,
                },
              }
            : current
        );
        setError(
          result.intent.reviewReason ||
            'This payout requires review and remains locked.'
        );
        return;
      }
      toast.success('Payout confirmed and wallet deducted.');
      setOpen(false);
      reset();
      onCompleted();
    } catch (confirmError) {
      setError(
        confirmError instanceof Error
          ? confirmError.message
          : 'Unable to confirm manual payout.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function cancelPayout() {
    if (!active || !noTransferMade || !cancellationReason.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await cancelManualPayout(
        user,
        active.intent.intentId,
        cancellationReason.trim()
      );
      toast.success('Pending payout cancelled without a wallet deduction.');
      setOpen(false);
      reset();
      onCompleted();
    } catch (cancelError) {
      setError(
        cancelError instanceof Error
          ? cancelError.message
          : 'Unable to cancel manual payout.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  const payoutLocked = active != null;
  const reviewRequired = active?.intent.status === 'review_required';

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && payoutLocked) return;
        setOpen(nextOpen);
        if (!nextOpen) reset();
      }}
    >
      <Button type="button" onClick={() => setOpen(true)}>
        <Plus />
        New payout
      </Button>
      <DialogContent
        className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl"
        showCloseButton={!payoutLocked}
      >
        <DialogHeader>
          <DialogTitle>
            {active
              ? 'Complete manual payout'
              : bankEditorCandidate
                ? `${bankEditorCandidate.bankAccounts.length > 0 ? 'Edit' : 'Add'} bank account`
                : 'Start manual payout'}
          </DialogTitle>
          <DialogDescription>
            {active
              ? 'Transfer the captured amount externally, then record its reference.'
              : bankEditorCandidate
                ? `Verify and save payout details for ${candidateLabel(bankEditorCandidate)}.`
                : 'Select a driver and verified destination account.'}
          </DialogDescription>
        </DialogHeader>

        {error && (
          <div className="flex items-start gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {!active ? (
          bankEditorCandidate ? (
            <div className="space-y-4">
              {bankEditorCandidate.bankAccounts[0] && (
                <p className="text-sm text-slate-600">
                  Current account: {bankEditorCandidate.bankAccounts[0].bankName} ending in{' '}
                  {bankEditorCandidate.bankAccounts[0].accountNumberLast4}
                </p>
              )}
              <div className="space-y-2">
                <label className="text-xs font-medium text-slate-700">Bank</label>
                <Select
                  value={bankCode}
                  disabled={loadingBanks || submitting}
                  onValueChange={(value) => setBankCode(value ?? '')}
                >
                  <SelectTrigger className="w-full bg-white" aria-label="Bank">
                    <SelectValue
                      placeholder={loadingBanks ? 'Loading banks...' : 'Select bank'}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {bankOptions.map((bank) => (
                      <SelectItem key={`${bank.code}-${bank.id ?? bank.name}`} value={bank.code}>
                        {bank.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <label htmlFor="driver-bank-account-number" className="text-xs font-medium text-slate-700">
                  Account number
                </label>
                <Input
                  id="driver-bank-account-number"
                  value={accountNumber}
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={20}
                  disabled={submitting}
                  onChange={(event) =>
                    setAccountNumber(event.target.value.replace(/\D/g, ''))
                  }
                  placeholder="Enter account number"
                />
                <p className="text-xs text-slate-500">
                  The account name will be verified with Flutterwave before saving.
                </p>
              </div>
            </div>
          ) : (
          <div className="space-y-4">
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search current driver page"
              aria-label="Search payout candidates"
            />
            <div className="max-h-72 overflow-y-auto rounded-md border border-slate-200">
              {visibleCandidates.map((candidate) => (
                <div
                  key={candidate.driverId}
                  className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-3 py-3 last:border-b-0 sm:flex-nowrap"
                >
                  <button
                    type="button"
                    className="min-w-0 basis-full text-left outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:flex-1 sm:basis-auto"
                    disabled={!candidate.eligible}
                    onClick={() => selectCandidate(candidate)}
                  >
                    <span className="block truncate text-sm font-medium text-slate-900">
                      {candidateLabel(candidate)}
                    </span>
                    <span className="mt-1 block truncate text-xs text-slate-500">
                      {candidate.phone || candidate.driverId}
                      {candidate.plateNumber ? ` - ${candidate.plateNumber}` : ''}
                    </span>
                    {!candidate.eligible && (
                      <span className="mt-1 block text-xs text-rose-600">
                        {candidate.ineligibilityReasons.join(', ')}
                      </span>
                    )}
                  </button>
                  <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-900">
                    {formatMoney(
                      candidate.wallet?.availableBalance ?? 0,
                      candidate.wallet?.currency
                    )}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={submitting || Boolean(candidate.activeIntentId)}
                    title={
                      candidate.activeIntentId
                        ? 'Bank details are locked while this payout is active.'
                        : undefined
                    }
                    onClick={() => void openBankEditor(candidate)}
                  >
                    {candidate.bankAccounts.length > 0 ? <Pencil /> : <Plus />}
                    {candidate.bankAccounts.length > 0 ? 'Edit' : 'Add bank'}
                  </Button>
                  {candidate.activeIntentId ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={submitting}
                      onClick={() => void resumePayout(candidate.activeIntentId!)}
                    >
                      <RotateCcw />
                      Resume
                    </Button>
                  ) : (
                    <span
                      className={`size-5 rounded-full border ${
                        selectedDriverId === candidate.driverId
                          ? 'border-blue-600 bg-blue-600'
                          : 'border-slate-300'
                      }`}
                      aria-hidden="true"
                    >
                      {selectedDriverId === candidate.driverId && (
                        <Check className="size-4 text-white" />
                      )}
                    </span>
                  )}
                </div>
              ))}
              {!loadingCandidates && visibleCandidates.length === 0 && (
                <p className="px-4 py-10 text-center text-sm text-slate-500">
                  No payout candidates found.
                </p>
              )}
              {loadingCandidates && (
                <div className="flex items-center justify-center gap-2 px-4 py-8 text-sm text-slate-500">
                  <Loader2 className="animate-spin" /> Loading drivers...
                </div>
              )}
            </div>
            {nextCursor && (
              <Button
                type="button"
                variant="outline"
                disabled={loadingCandidates}
                onClick={() => void loadCandidates(nextCursor)}
              >
                Load more drivers
              </Button>
            )}
            {selectedCandidate && (
              <div className="space-y-2 border-t border-slate-200 pt-4">
                <label className="text-xs font-medium text-slate-700">
                  Destination account
                </label>
                <Select
                  value={selectedBankId}
                  onValueChange={(value) => {
                    if (value) setSelectedBankId(value);
                  }}
                >
                  <SelectTrigger className="w-full bg-white" aria-label="Destination account">
                    <SelectValue placeholder="Select bank account" />
                  </SelectTrigger>
                  <SelectContent>
                    {selectedCandidate.bankAccounts.map((account) => (
                      <SelectItem key={account.bankAccountId} value={account.bankAccountId}>
                        {account.bankName} - ****{account.accountNumberLast4}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-slate-500">
                  The payout captures the current available balance of{' '}
                  <strong className="text-slate-700">
                    {formatMoney(
                      selectedCandidate.wallet?.availableBalance ?? 0,
                      selectedCandidate.wallet?.currency
                    )}
                  </strong>.
                </p>
              </div>
            )}
          </div>
          )
        ) : (
          <div className="space-y-5">
            <div className="grid gap-px overflow-hidden rounded-md border border-slate-200 bg-slate-200 sm:grid-cols-2">
              <div className="bg-white px-4 py-3">
                <p className="text-xs text-slate-500">Amount</p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-slate-900">
                  {formatMoney(active.intent.amount, active.intent.currency)}
                </p>
              </div>
              <div className="bg-white px-4 py-3">
                <p className="text-xs text-slate-500">Bank</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <p className="truncate text-sm font-medium text-slate-900">
                    {active.destination.bankName}
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={!active.destination.bankName}
                    title="Copy bank name"
                    aria-label="Copy bank name"
                    onClick={() =>
                      void copyValue(active.destination.bankName || '', 'Bank name')
                    }
                  >
                    <Copy />
                  </Button>
                </div>
              </div>
              <div className="bg-white px-4 py-3">
                <p className="text-xs text-slate-500">Bank code</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <p className="font-mono text-sm font-medium tracking-normal text-slate-900">
                    {active.destination.bankCode}
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={!active.destination.bankCode}
                    title="Copy bank code"
                    aria-label="Copy bank code"
                    onClick={() =>
                      void copyValue(active.destination.bankCode || '', 'Bank code')
                    }
                  >
                    <Copy />
                  </Button>
                </div>
              </div>
              <div className="bg-white px-4 py-3">
                <p className="text-xs text-slate-500">Account name</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <p className="truncate text-sm font-medium text-slate-900">
                    {active.destination.accountName}
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title="Copy account name"
                    aria-label="Copy account name"
                    onClick={() => void copyValue(active.destination.accountName || '', 'Account name')}
                  >
                    <Copy />
                  </Button>
                </div>
              </div>
              <div className="bg-white px-4 py-3">
                <p className="text-xs text-slate-500">Account number</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <p className="font-mono text-base font-semibold tracking-normal text-slate-900">
                    {active.destination.accountNumber}
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title="Copy account number"
                    aria-label="Copy account number"
                    onClick={() => void copyValue(active.destination.accountNumber, 'Account number')}
                  >
                    <Copy />
                  </Button>
                </div>
              </div>
            </div>

            {!showCancellation && (
              <div className="space-y-2">
                <label htmlFor="manual-transfer-reference" className="text-xs font-medium text-slate-700">
                  Transfer reference
                </label>
                <Input
                  id="manual-transfer-reference"
                  value={transferReference}
                  maxLength={128}
                  autoComplete="off"
                  readOnly={reviewRequired}
                  onChange={(event) => setTransferReference(event.target.value)}
                  placeholder="Enter the completed bank transfer reference"
                />
              </div>
            )}

            {showCancellation && (
              <div className="space-y-3 rounded-md border border-rose-200 bg-rose-50 p-3">
                <label className="flex items-start gap-2 text-sm text-rose-800">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4"
                    checked={noTransferMade}
                    onChange={(event) => setNoTransferMade(event.target.checked)}
                  />
                  I confirm that no bank transfer was made for this payout.
                </label>
                <Input
                  value={cancellationReason}
                  maxLength={240}
                  onChange={(event) => setCancellationReason(event.target.value)}
                  aria-label="Cancellation reason"
                />
              </div>
            )}

            <p className="text-xs text-slate-500">
              Intent {active.intent.intentId}. Closing this workflow does not cancel the payout.
            </p>
          </div>
        )}

        <DialogFooter className="flex-wrap">
          {!active ? (
            bankEditorCandidate ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => {
                    setBankEditorCandidate(null);
                    setBankCode('');
                    setAccountNumber('');
                    setError(null);
                  }}
                >
                  Back
                </Button>
                <Button
                  type="button"
                  disabled={
                    submitting ||
                    loadingBanks ||
                    !bankCode ||
                    !/^[0-9]{10,20}$/.test(accountNumber)
                  }
                  onClick={() => void saveBankAccount()}
                >
                  {submitting && <Loader2 className="animate-spin" />}
                  {bankEditorCandidate.bankAccounts.length > 0
                    ? 'Save changes'
                    : 'Add account'}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                disabled={!selectedCandidate?.eligible || !selectedBankId || submitting}
                onClick={() => void beginPayout()}
              >
                {submitting && <Loader2 className="animate-spin" />}
                Start payout
              </Button>
            )
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                onClick={() => {
                  setOpen(false);
                  reset();
                }}
              >
                Leave pending
              </Button>
              {reviewRequired ? (
                <Button
                  type="button"
                  disabled={!transferReference.trim() || submitting}
                  onClick={() => void confirmPayout()}
                >
                  {submitting && <Loader2 className="animate-spin" />}
                  Retry confirmation
                </Button>
              ) : showCancellation ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={submitting}
                      onClick={() => setShowCancellation(false)}
                    >
                      Back
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={!noTransferMade || !cancellationReason.trim() || submitting}
                      onClick={() => void cancelPayout()}
                    >
                      {submitting && <Loader2 className="animate-spin" />}
                      Cancel payout
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={submitting}
                      onClick={() => setShowCancellation(true)}
                    >
                      <XCircle />
                      Cancel intent
                    </Button>
                    <Button
                      type="button"
                      disabled={!transferReference.trim() || submitting}
                      onClick={() => void confirmPayout()}
                    >
                      {submitting && <Loader2 className="animate-spin" />}
                      Confirm transfer
                    </Button>
                  </>
                )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
