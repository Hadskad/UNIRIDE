import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/ride_state_ordering.dart';

void main() {
  test('rejects delayed lower-version ride-state events', () {
    final shouldApplyAcceptedAfterCompleted = RideStateOrdering.shouldApply(
      currentStateVersion: 5,
      currentUpdatedAt: 5000,
      incomingStateVersion: 4,
      incomingUpdatedAt: 4000,
    );

    expect(shouldApplyAcceptedAfterCompleted, isFalse);
  });

  test('accepts higher stateVersion before consulting updatedAt fallback', () {
    final shouldApply = RideStateOrdering.shouldApply(
      currentStateVersion: 4,
      currentUpdatedAt: 8000,
      incomingStateVersion: 5,
      incomingUpdatedAt: 7000,
    );

    expect(shouldApply, isTrue);
  });

  test('falls back to updatedAt for old payloads without stateVersion', () {
    final shouldApply = RideStateOrdering.shouldApply(
      currentStateVersion: null,
      currentUpdatedAt: 4000,
      incomingStateVersion: null,
      incomingUpdatedAt: 5000,
    );

    expect(shouldApply, isTrue);
  });

  test('accepts newer updatedAt when stateVersion is unchanged', () {
    final shouldApply = RideStateOrdering.shouldApply(
      currentStateVersion: 9,
      currentUpdatedAt: 4000,
      incomingStateVersion: 9,
      incomingUpdatedAt: 5000,
    );

    expect(shouldApply, isTrue);
  });

  test('falls back to updatedAt when current stateVersion is missing', () {
    final shouldApply = RideStateOrdering.shouldApply(
      currentStateVersion: null,
      currentUpdatedAt: 4000,
      incomingStateVersion: 9,
      incomingUpdatedAt: 5000,
    );

    expect(shouldApply, isTrue);
  });

  test('rejects incoming version-only payload when updatedAt is older', () {
    final shouldApply = RideStateOrdering.shouldApply(
      currentStateVersion: null,
      currentUpdatedAt: 5000,
      incomingStateVersion: 9,
      incomingUpdatedAt: 4000,
    );

    expect(shouldApply, isFalse);
  });

  test('falls back to updatedAt when incoming stateVersion is missing', () {
    final shouldApply = RideStateOrdering.shouldApply(
      currentStateVersion: 9,
      currentUpdatedAt: 4000,
      incomingStateVersion: null,
      incomingUpdatedAt: 5000,
    );

    expect(shouldApply, isTrue);
  });

  test('treats identical version and identical timestamp as duplicate', () {
    final shouldApply = RideStateOrdering.shouldApply(
      currentStateVersion: 9,
      currentUpdatedAt: 5000,
      incomingStateVersion: 9,
      incomingUpdatedAt: 5000,
    );

    expect(shouldApply, isFalse);
  });
}
