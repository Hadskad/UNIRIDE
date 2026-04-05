import rawCampusHubs from "@/lib/data/campus-hubs.generated.json";

export type CampusHub = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  enabled: boolean;
  pickupEnabled: boolean;
  destinationEnabled: boolean;
  sortOrder: number;
};

export const CAMPUS_HUBS = rawCampusHubs as CampusHub[];

export const PICKUP_CAMPUS_HUBS = CAMPUS_HUBS.filter(
  (hub) => hub.enabled && hub.pickupEnabled,
);

export const DESTINATION_CAMPUS_HUBS = CAMPUS_HUBS.filter(
  (hub) => hub.enabled && hub.destinationEnabled,
);
