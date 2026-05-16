class RidePassenger {
  const RidePassenger({
    this.id,
    this.rideId,
    this.studentId,
    this.studentName,
    this.studentPhone,
    required this.seatCount,
    this.status,
  });

  final String? id;
  final String? rideId;
  final String? studentId;
  final String? studentName;
  final String? studentPhone;
  final int seatCount;
  final String? status;

  factory RidePassenger.fromJson(Map<Object?, Object?> json) {
    return RidePassenger(
      id: _asTrimmedString(json['id']),
      rideId: _asTrimmedString(json['rideId']),
      studentId: _asTrimmedString(json['studentId']),
      studentName: _asTrimmedString(json['studentName']),
      studentPhone: _asTrimmedString(json['studentPhone']),
      seatCount: _asInt(json['seatCount']) ?? 1,
      status: _asTrimmedString(json['status']),
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'rideId': rideId,
    'studentId': studentId,
    'studentName': studentName,
    'studentPhone': studentPhone,
    'seatCount': seatCount,
    'status': status,
  };

  static int? _asInt(Object? value) {
    if (value is int) return value;
    if (value is num) return value.toInt();
    return int.tryParse((value ?? '').toString());
  }

  static String? _asTrimmedString(Object? value) {
    final trimmed = (value ?? '').toString().trim();
    return trimmed.isEmpty ? null : trimmed;
  }
}
