class RideStateOrdering {
  const RideStateOrdering._();

  static bool shouldApply({
    int? currentStateVersion,
    int? currentUpdatedAt,
    required int? incomingStateVersion,
    required int? incomingUpdatedAt,
  }) {
    if (incomingStateVersion != null && currentStateVersion != null) {
      return incomingStateVersion > currentStateVersion;
    }

    if (incomingStateVersion != null) {
      return true;
    }

    if (incomingUpdatedAt != null && currentUpdatedAt != null) {
      return incomingUpdatedAt > currentUpdatedAt;
    }

    if (incomingUpdatedAt != null) {
      return true;
    }

    return currentStateVersion == null && currentUpdatedAt == null;
  }
}
