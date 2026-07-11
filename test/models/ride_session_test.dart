import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/ride_session.dart';

void main() {
  test('RideSession parses scheduledStatus phase', () {
    final session = RideSession.fromJson(const {
      'rideId': 'ride_1',
      'role': 'student',
      'phase': 'scheduledStatus',
      'updatedAtMs': 1000,
      'studentStatus': 'accepted',
    });

    expect(session.phase, RideSessionPhase.scheduledStatus);
    expect(session.studentStatus, 'accepted');
  });
}
