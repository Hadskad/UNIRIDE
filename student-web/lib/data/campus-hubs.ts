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

export function mergeCampusHubs(
  bundled: readonly CampusHub[],
  managed: readonly CampusHub[],
) {
  const merged = new Map<string, CampusHub>();

  for (const hub of bundled) {
    merged.set(hub.id, hub);
  }

  for (const hub of managed) {
    merged.set(hub.id, hub);
  }

  return [...merged.values()].sort((left, right) => {
    if (left.sortOrder !== right.sortOrder) {
      return left.sortOrder - right.sortOrder;
    }
    return left.name.localeCompare(right.name, "en", { sensitivity: "base" });
  });
}
