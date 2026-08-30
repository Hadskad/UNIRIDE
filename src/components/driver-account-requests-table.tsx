'use client';

import { AlertCircle, CheckCircle2, Clock3 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { AdminDriverAccountCreationRequest } from '@/types/driver-account-requests';

interface DriverAccountRequestsTableProps {
  requests: AdminDriverAccountCreationRequest[];
  loading: boolean;
  error: string | null;
  pageIndex: number;
  hasMore: boolean;
  approvingRequestId: string | null;
  onApprove: (request: AdminDriverAccountCreationRequest) => void;
  onPreviousPage: () => void;
  onNextPage: () => void;
}

function formatTimestamp(timestamp: number | null) {
  if (timestamp == null) return '—';
  return new Intl.DateTimeFormat('en-NG', {
    timeZone: 'Africa/Lagos',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp));
}

function displayValue(value: string | null) {
  return value?.trim() || '—';
}

function approvalInProgress(request: AdminDriverAccountCreationRequest) {
  const expiresAt = request.approvalLease?.expiresAt;
  return expiresAt != null && expiresAt > Date.now();
}

function LoadingRows() {
  return Array.from({ length: 5 }, (_, index) => (
    <TableRow key={index}>
      {Array.from({ length: 8 }, (__, cellIndex) => (
        <TableCell key={cellIndex}>
          <Skeleton className="h-5 w-24" />
        </TableCell>
      ))}
    </TableRow>
  ));
}

export function DriverAccountRequestsTable({
  requests,
  loading,
  error,
  pageIndex,
  hasMore,
  approvingRequestId,
  onApprove,
  onPreviousPage,
  onNextPage,
}: DriverAccountRequestsTableProps) {
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-200 px-5 py-4">
        <h2 className="font-semibold text-slate-900">
          Driver account creation requests
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Approval creates the Driver profile and writes the rider role claim.
        </p>
      </div>

      {error ? (
        <div
          role="alert"
          className="m-5 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      <Table>
        <TableHeader className="bg-slate-50">
          <TableRow>
            <TableHead className="pl-5">Applicant</TableHead>
            <TableHead>Email</TableHead>
            <TableHead>Phone</TableHead>
            <TableHead>Plate number</TableHead>
            <TableHead>Submitted</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Reviewed</TableHead>
            <TableHead className="pr-5 text-right">Action</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading && requests.length === 0 ? <LoadingRows /> : null}

          {!loading && requests.length === 0 && !error ? (
            <TableRow>
              <TableCell colSpan={8} className="h-36 text-center text-slate-500">
                No account creation requests match this filter.
              </TableCell>
            </TableRow>
          ) : null}

          {requests.map((request) => {
            const activeApproval = approvalInProgress(request);
            const approving = approvingRequestId === request.requestId;
            const canApprove = request.status === 'pending';
            const reviewer =
              request.approvedBy?.email || request.approvedBy?.uid || null;

            return (
              <TableRow key={request.requestId}>
                <TableCell className="pl-5">
                  <div className="font-medium text-slate-900">
                    {displayValue(request.name)}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                    {request.uid}
                  </div>
                </TableCell>
                <TableCell className="text-slate-700">
                  {displayValue(request.email)}
                </TableCell>
                <TableCell className="text-slate-700">
                  {displayValue(request.phone)}
                </TableCell>
                <TableCell className="font-medium text-slate-700">
                  {displayValue(request.plateNumber)}
                </TableCell>
                <TableCell className="text-xs text-slate-600">
                  {formatTimestamp(request.createdAt)}
                </TableCell>
                <TableCell>
                  {request.status === 'approved' ? (
                    <Badge className="bg-emerald-100 text-emerald-800">
                      <CheckCircle2 data-icon="inline-start" /> Approved
                    </Badge>
                  ) : activeApproval ? (
                    <Badge className="bg-blue-100 text-blue-800">
                      <Clock3 data-icon="inline-start" /> Approving
                    </Badge>
                  ) : (
                    <Badge className="bg-amber-100 text-amber-800">
                      <Clock3 data-icon="inline-start" /> Pending
                    </Badge>
                  )}
                  {request.lastApprovalFailure && request.status === 'pending' ? (
                    <div className="mt-1 text-[11px] text-red-600">
                      Last attempt failed
                    </div>
                  ) : null}
                </TableCell>
                <TableCell className="text-xs text-slate-600">
                  {request.status === 'approved' ? (
                    <>
                      <div>{formatTimestamp(request.approvedAt)}</div>
                      <div className="mt-0.5 text-[11px] text-slate-400">
                        {reviewer || 'Administrator'}
                      </div>
                    </>
                  ) : (
                    '—'
                  )}
                </TableCell>
                <TableCell className="pr-5 text-right">
                  {canApprove ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={loading || approving || activeApproval}
                      onClick={() => onApprove(request)}
                      aria-label={`${
                        request.lastApprovalFailure ? 'Retry approval for' : 'Approve'
                      } ${displayValue(request.name)}`}
                    >
                      {approving || activeApproval
                        ? 'Approving…'
                        : request.lastApprovalFailure
                          ? 'Retry approval'
                          : 'Approve'}
                    </Button>
                  ) : (
                    <span className="text-xs text-slate-400">Complete</span>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3">
        <span className="text-xs text-slate-500">Page {pageIndex + 1}</span>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || pageIndex === 0}
            onClick={onPreviousPage}
          >
            Previous
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || !hasMore}
            onClick={onNextPage}
          >
            Next
          </Button>
        </div>
      </div>
    </section>
  );
}
