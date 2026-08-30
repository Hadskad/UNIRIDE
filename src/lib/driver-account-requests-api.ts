import { User } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import { getFirebaseFunctions } from '@/lib/firebase-client';
import {
  DriverAccountRequestApprovalResponse,
  DriverAccountRequestFilter,
  DriverAccountRequestListResponse,
} from '@/types/driver-account-requests';

export async function listDriverAccountCreationRequests(
  user: User,
  options: {
    status: DriverAccountRequestFilter;
    limit?: number;
    cursor?: string | null;
  }
) {
  await user.getIdToken();
  const callable = httpsCallable<
    {
      status: DriverAccountRequestFilter;
      limit: number;
      cursor?: string;
    },
    DriverAccountRequestListResponse
  >(getFirebaseFunctions(), 'listDriverAccountCreationRequests');
  const result = await callable({
    status: options.status,
    limit: options.limit ?? 50,
    ...(options.cursor ? { cursor: options.cursor } : {}),
  });
  return result.data;
}

export async function approveDriverAccountCreationRequest(
  user: User,
  requestId: string
) {
  await user.getIdToken();
  const callable = httpsCallable<
    { requestId: string },
    DriverAccountRequestApprovalResponse
  >(getFirebaseFunctions(), 'approveDriverAccountCreationRequest');
  const result = await callable({ requestId });
  return result.data;
}
