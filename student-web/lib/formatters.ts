export function formatNaira(amount: number) {
  return `NGN ${amount.toLocaleString("en-NG")}`;
}

export function formatDistanceMeters(distanceMeters: number | null | undefined) {
  if (distanceMeters == null || !Number.isFinite(distanceMeters)) {
    return "Not available";
  }

  const kilometers = distanceMeters / 1000;
  return `${kilometers.toFixed(kilometers >= 10 ? 0 : 1)} km`;
}

export function formatTimestamp(timestampMs: number | null | undefined) {
  if (timestampMs == null || !Number.isFinite(timestampMs)) {
    return "Not available";
  }

  return new Intl.DateTimeFormat("en-NG", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(timestampMs));
}
