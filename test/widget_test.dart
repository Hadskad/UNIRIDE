import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/ride_request.dart';

void main() {
  test('Serializes and deserializes ride request', () {
    final request = RideRequest(
      id: 'r1',
      pickupLat: 11.0,
      pickupLng: 13.0,
      destLat: 0,
      destLng: 0,
      pickupName: 'Gate',
      destinationName: '',
      createdAt: DateTime.fromMillisecondsSinceEpoch(2),
      status: RideRequest.statusWaiting,
      synced: false,
      statusSynced: true,
      scheduledTimeLabel: '8:30 AM',
    );

    final decoded = RideRequest.fromJson(request.toJson());
    expect(decoded.id, 'r1');
    expect(decoded.pickupName, 'Gate');
    expect(decoded.status, RideRequest.statusWaiting);
    expect(decoded.scheduledTimeLabel, '8:30 AM');
  });
}
