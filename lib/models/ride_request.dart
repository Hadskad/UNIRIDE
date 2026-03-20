import 'map_location.dart';

class RideRequest {
  const RideRequest({
    required this.id,
    required this.pickupLat,
    required this.pickupLng,
    required this.destLat,
    required this.destLng,
    required this.pickupName,
    required this.destinationName,
    required this.createdAt,
    required this.status,
    required this.synced,
    required this.statusSynced,
    this.studentName,
    this.studentPhone,
    this.driverId,
    this.driverName,
    this.driverPhone,
    this.vehicleInfo,
  });

  static const String statusWaiting = 'waiting';
  static const String statusAccepted = 'accepted';
  static const String statusArriving = 'arriving';
  static const String statusPickedUp = 'picked_up';
  static const String statusInProgress = 'in_progress';
  static const String statusCompleted = 'completed';
  static const String statusCancelled = 'cancelled';

  final String id;
  final double pickupLat;
  final double pickupLng;
  final double destLat;
  final double destLng;
  final String pickupName;
  final String destinationName;
  final DateTime createdAt;
  final String status;
  final bool synced;
  final bool statusSynced;

  final String? studentName;
  final String? studentPhone;

  final String? driverId;
  final String? driverName;
  final String? driverPhone;
  final String? vehicleInfo;

  RideRequest copyWith({
    String? id,
    double? pickupLat,
    double? pickupLng,
    double? destLat,
    double? destLng,
    String? pickupName,
    String? destinationName,
    DateTime? createdAt,
    String? status,
    bool? synced,
    bool? statusSynced,
    String? studentName,
    String? studentPhone,
    String? driverId,
    String? driverName,
    String? driverPhone,
    String? vehicleInfo,
  }) {
    return RideRequest(
      id: id ?? this.id,
      pickupLat: pickupLat ?? this.pickupLat,
      pickupLng: pickupLng ?? this.pickupLng,
      destLat: destLat ?? this.destLat,
      destLng: destLng ?? this.destLng,
      pickupName: pickupName ?? this.pickupName,
      destinationName: destinationName ?? this.destinationName,
      createdAt: createdAt ?? this.createdAt,
      status: status ?? this.status,
      synced: synced ?? this.synced,
      statusSynced: statusSynced ?? this.statusSynced,
      studentName: studentName ?? this.studentName,
      studentPhone: studentPhone ?? this.studentPhone,
      driverId: driverId ?? this.driverId,
      driverName: driverName ?? this.driverName,
      driverPhone: driverPhone ?? this.driverPhone,
      vehicleInfo: vehicleInfo ?? this.vehicleInfo,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'pickupLat': pickupLat,
        'pickupLng': pickupLng,
        'destLat': destLat,
        'destLng': destLng,
        'pickupName': pickupName,
        'destinationName': destinationName,
        'createdAtMs': createdAt.millisecondsSinceEpoch,
        'status': status,
        'synced': synced,
        'statusSynced': statusSynced,
        'studentName': studentName,
        'studentPhone': studentPhone,
        'driverId': driverId,
        'driverName': driverName,
        'driverPhone': driverPhone,
        'vehicleInfo': vehicleInfo,
      };

  factory RideRequest.fromJson(Map<String, dynamic> json) {
    final createdAtMs = (json['createdAtMs'] as num?)?.toInt();
    final createdAt = createdAtMs == null ? DateTime.now() : DateTime.fromMillisecondsSinceEpoch(createdAtMs);

    // Back-compat: older builds stored pickup as a nested MapLocation.
    final pickupRaw = json['pickup'];
    final pickupLocation = pickupRaw is Map ? MapLocation.fromJson(pickupRaw.cast<String, dynamic>()) : null;

    final pickupLat = (json['pickupLat'] as num?)?.toDouble() ?? pickupLocation?.latitude ?? 0;
    final pickupLng = (json['pickupLng'] as num?)?.toDouble() ?? pickupLocation?.longitude ?? 0;
    final pickupName = (json['pickupName'] ?? '').toString().trim();
    final pickupNameResolved = pickupName.isEmpty ? (pickupLocation?.name ?? 'Pickup') : pickupName;

    final destLat = (json['destLat'] as num?)?.toDouble() ?? 0;
    final destLng = (json['destLng'] as num?)?.toDouble() ?? 0;
    final destinationName = (json['destinationName'] ?? '').toString().trim();

    final statusRaw = (json['status'] ?? '').toString().trim().toLowerCase();
    final status = switch (statusRaw) {
      statusWaiting ||
      statusAccepted ||
      statusArriving ||
      statusPickedUp ||
      statusInProgress ||
      statusCompleted ||
      statusCancelled =>
        statusRaw,
      // Back-compat for older request statuses.
      'queued' || 'pending' => statusWaiting,
      'assigned' => statusAccepted,
      _ => statusWaiting,
    };

    final synced = (json['synced'] as bool?) ??
        // Back-compat: queued requests were offline and not synced.
        (statusRaw.isNotEmpty && statusRaw != 'queued');

    final statusSynced = (json['statusSynced'] as bool?) ?? true;
    final studentName = (json['studentName'] as String?)?.trim();
    final studentPhone = (json['studentPhone'] as String?)?.trim();
    final driverId = (json['driverId'] as String?)?.trim();
    final driverName = (json['driverName'] as String?)?.trim();
    final driverPhone = (json['driverPhone'] as String?)?.trim();
    final vehicleInfo = (json['vehicleInfo'] as String?)?.trim();

    return RideRequest(
      id: (json['id'] ?? '').toString(),
      pickupLat: pickupLat,
      pickupLng: pickupLng,
      destLat: destLat,
      destLng: destLng,
      pickupName: pickupNameResolved,
      destinationName: destinationName,
      createdAt: createdAt,
      status: status,
      synced: synced,
      statusSynced: statusSynced,
      studentName: studentName == null || studentName.isEmpty ? null : studentName,
      studentPhone: studentPhone == null || studentPhone.isEmpty ? null : studentPhone,
      driverId: driverId == null || driverId.isEmpty ? null : driverId,
      driverName: driverName == null || driverName.isEmpty ? null : driverName,
      driverPhone: driverPhone == null || driverPhone.isEmpty ? null : driverPhone,
      vehicleInfo: vehicleInfo == null || vehicleInfo.isEmpty ? null : vehicleInfo,
    );
  }
}
