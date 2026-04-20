export type AdminRideBucket = "waiting" | "active" | "completed";

export type AdminRide = {
  id: string;
  status: string;
  pickupName: string | null;
  destinationName: string | null;
  studentName: string | null;
  studentPhone: string | null;
  driverId: string | null;
  driverName: string | null;
  driverPhone: string | null;
  vehicleInfo: string | null;
  scheduledTimeLabel: string | null;
  fareNaira: number | null;
  createdAt: number | null;
  updatedAt: number | null;
  completedAt: number | null;
  cancelledAt: number | null;
};

export type AdminRideListResponse = {
  bucket: AdminRideBucket;
  rides: AdminRide[];
};

export type AdminDriverStatus = "online" | "offline";

export type AdminDriver = {
  driverId: string;
  name: string | null;
  phone: string | null;
  plateNumber: string | null;
  status: AdminDriverStatus;
  available: boolean;
  lastSeenAt: number | null;
};

export type AdminDriverListResponse = {
  drivers: AdminDriver[];
};
