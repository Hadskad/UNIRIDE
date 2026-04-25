import { apiRequest } from "@/lib/api/client";

export type RideEntitlement = {
  completedRides: number;
  freeRideLimit: number;
  remainingFreeRides: number;
  blocked: boolean;
  paywallDisabled: boolean;
  hasActiveSubscription: boolean;
  subscriptionStatus: string;
  billingMonthlyAmountNaira: number;
};

export type BillingStatus = {
  status: string;
  billingEmail: string | null;
  hasActiveSubscription: boolean;
  hasSubscriptionAccess: boolean;
  currentPeriodEnd: number | null;
  startedAt: number | null;
  cancelledAt: number | null;
  amountNaira: number;
};

export type RideStatusSnapshot = {
  rideId?: string;
  id?: string;
  pickupId?: string | null;
  pickupName?: string | null;
  destinationId?: string | null;
  destinationName?: string | null;
  status: string;
  studentName?: string | null;
  studentPhone?: string | null;
  driverId?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  vehicleInfo?: string | null;
  scheduledTimeLabel?: string | null;
  driverToPickupMeters?: number | null;
  pickupToDestinationMeters?: number | null;
  totalMeters?: number | null;
  routeBaseFareNaira?: number | null;
  driverPickupSurchargeNaira?: number | null;
  fareNaira?: number | null;
  fareMessage?: string | null;
  fareCalculatedAt?: number | null;
  createdAt?: number | null;
  updatedAt?: number | null;
  searchProgress?: {
    notifiedDriversCount?: number | null;
    currentStep?: number | null;
    maxStep?: number | null;
    currentRadiusMeters?: number | null;
    maxRadiusMeters?: number | null;
    lastNotifiedAt?: number | null;
    lastNotifiedStep?: number | null;
  } | null;
};

export type CurrentRideResponse = {
  ride: RideStatusSnapshot | null;
};

export type CheckoutSession = {
  checkoutUrl: string;
  txRef: string;
  amountNaira: number;
};

export type PickupPoint = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  createdAt: number;
};

export type ManagedLocation = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  enabled: boolean;
  pickupEnabled: boolean;
  destinationEnabled: boolean;
  sortOrder: number;
  updatedAt?: number | null;
};

export type CreateRideRequestInput = {
  id?: string;
  pickupId?: string;
  pickupLat: number;
  pickupLng: number;
  pickupName: string;
  destinationId?: string;
  destLat: number;
  destLng: number;
  destinationName: string;
  studentName?: string;
  studentPhone?: string;
  scheduledTimeLabel?: string | null;
};

export type UpdateRideStatusInput = {
  rideId: string;
  status: string;
};

export async function getRideEntitlement() {
  return apiRequest<RideEntitlement>("/ride-entitlement");
}

export async function getBillingStatus() {
  return apiRequest<BillingStatus>("/billing/status");
}

export async function createSubscribeSession(billingEmail: string) {
  return apiRequest<CheckoutSession>("/billing/subscribe-session", {
    method: "POST",
    body: { billingEmail },
  });
}

export async function cancelSubscription() {
  return apiRequest<BillingStatus>("/billing/cancel", {
    method: "POST",
    body: {},
  });
}

export async function refreshSubscription() {
  return apiRequest<BillingStatus>("/billing/refresh", {
    method: "POST",
    body: {},
  });
}

export async function createRideRequest(payload: CreateRideRequestInput) {
  return apiRequest<RideStatusSnapshot>("/ride-requests", {
    method: "POST",
    body: payload,
  });
}

export async function getRideStatus(rideId: string) {
  return apiRequest<RideStatusSnapshot>(`/ride-status/${encodeURIComponent(rideId)}`);
}

export async function getCurrentRide() {
  return apiRequest<CurrentRideResponse>("/rides/current", {
    timeoutMs: 8_000,
  });
}

export async function updateRideStatus(payload: UpdateRideStatusInput) {
  return apiRequest<{ ok: boolean }>("/ride-status-update", {
    method: "POST",
    body: payload,
  });
}

export async function getPickupPoints(sinceMs?: number) {
  const query =
    typeof sinceMs === "number"
      ? `/pickup-points?sinceMs=${encodeURIComponent(`${sinceMs}`)}`
      : "/pickup-points";
  return apiRequest<PickupPoint[]>(query);
}

export async function getManagedLocations() {
  return apiRequest<ManagedLocation[]>("/managed-locations");
}

export async function deleteAccount() {
  return apiRequest<{ ok: boolean }>("/account/delete", {
    method: "POST",
    body: {},
  });
}
