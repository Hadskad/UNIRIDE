export const RIDE_STATUS = {
  waiting: "waiting",
  accepted: "accepted",
  arriving: "arriving",
  pickedUp: "picked_up",
  inProgress: "in_progress",
  completed: "completed",
  cancelled: "cancelled",
} as const;

export type RideStatusValue = (typeof RIDE_STATUS)[keyof typeof RIDE_STATUS];

export function rideStatusTitle(status: string) {
  switch (status) {
    case RIDE_STATUS.waiting:
      return "Searching for a rider";
    case RIDE_STATUS.accepted:
      return "Driver accepted";
    case RIDE_STATUS.arriving:
      return "Driver arriving";
    case RIDE_STATUS.pickedUp:
      return "Picked up";
    case RIDE_STATUS.inProgress:
      return "Ride in progress";
    case RIDE_STATUS.completed:
      return "Ride completed";
    case RIDE_STATUS.cancelled:
      return "Ride cancelled";
    default:
      return "Ride status";
  }
}

export function rideStatusMessage(status: string) {
  switch (status) {
    case RIDE_STATUS.waiting:
      return "Waiting for a nearby driver to accept your request.";
    case RIDE_STATUS.accepted:
      return "A driver has accepted your request and pricing details are now available.";
    case RIDE_STATUS.arriving:
      return "Your driver is getting closer to the pickup point.";
    case RIDE_STATUS.pickedUp:
      return "You have been picked up and the ride is underway.";
    case RIDE_STATUS.inProgress:
      return "The ride is in progress.";
    case RIDE_STATUS.completed:
      return "This ride has been completed.";
    case RIDE_STATUS.cancelled:
      return "This ride request has been cancelled.";
    default:
      return "We are checking the latest ride state.";
  }
}

export function rideStatusTone(status: string) {
  switch (status) {
    case RIDE_STATUS.waiting:
      return "text-[var(--accent)]";
    case RIDE_STATUS.accepted:
    case RIDE_STATUS.arriving:
    case RIDE_STATUS.pickedUp:
    case RIDE_STATUS.inProgress:
      return "text-emerald-300";
    case RIDE_STATUS.completed:
      return "text-sky-200";
    case RIDE_STATUS.cancelled:
      return "text-rose-300";
    default:
      return "text-white";
  }
}
