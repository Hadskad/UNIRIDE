class RideStateOrdering {
  const RideStateOrdering._();

  static bool shouldApply({
    int? currentStateVersion,
    int? currentUpdatedAt,
    required int? incomingStateVersion,
    required int? incomingUpdatedAt,
  }) {
    if (incomingStateVersion != null && currentStateVersion != null) {
      if (incomingStateVersion > currentStateVersion) {
        return true;
      }
      if (incomingStateVersion < currentStateVersion) {
        return false;
      }

      if (incomingUpdatedAt != null && currentUpdatedAt != null) {
        return incomingUpdatedAt > currentUpdatedAt;
      }

      if (incomingUpdatedAt != null) {
        return true;
      }

      return false;
    }

    return _compareUpdatedAt(
      currentUpdatedAt: currentUpdatedAt,
      incomingUpdatedAt: incomingUpdatedAt,
    );
  }

  static bool _compareUpdatedAt({
    required int? currentUpdatedAt,
    required int? incomingUpdatedAt,
  }) {
    if (incomingUpdatedAt != null && currentUpdatedAt != null) {
      return incomingUpdatedAt > currentUpdatedAt;
    }

    if (incomingUpdatedAt != null) {
      return true;
    }

    return currentUpdatedAt == null;
  }
}
