class RidePassenger {
  const RidePassenger({
    this.id,
    this.rideId,
    this.studentId,
    this.studentName,
    this.studentPhone,
    this.fareNaira,
    required this.seatCount,
    this.status,
    this.noShowGraceStartedAtMs,
    this.noShowGraceEndsAtMs,
  });

  final String? id;
  final String? rideId;
  final String? studentId;
  final String? studentName;
  final String? studentPhone;
  final int? fareNaira;
  final int seatCount;
  final String? status;
  final int? noShowGraceStartedAtMs;
  final int? noShowGraceEndsAtMs;

  factory RidePassenger.fromJson(Map<Object?, Object?> json) {
    return RidePassenger(
      id: _asTrimmedString(json['id']),
      rideId: _asTrimmedString(json['rideId']),
      studentId: _asTrimmedString(json['studentId']),
      studentName: _asTrimmedString(json['studentName']),
      studentPhone: _asTrimmedString(json['studentPhone']),
      fareNaira: _asInt(json['fareNaira']) ?? _asInt(json['assignedFareNaira']),
      seatCount: _asInt(json['seatCount']) ?? 1,
      status: _asTrimmedString(json['status']),
      noShowGraceStartedAtMs: _asInt(json['noShowGraceStartedAt']),
      noShowGraceEndsAtMs: _asInt(json['noShowGraceEndsAt']),
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'rideId': rideId,
    'studentId': studentId,
    'studentName': studentName,
    'studentPhone': studentPhone,
    'fareNaira': fareNaira,
    'seatCount': seatCount,
    'status': status,
    'noShowGraceStartedAt': noShowGraceStartedAtMs,
    'noShowGraceEndsAt': noShowGraceEndsAtMs,
  };

  RidePassenger copyWith({
    String? id,
    String? rideId,
    String? studentId,
    String? studentName,
    String? studentPhone,
    int? fareNaira,
    int? seatCount,
    String? status,
    int? noShowGraceStartedAtMs,
    int? noShowGraceEndsAtMs,
  }) {
    return RidePassenger(
      id: id ?? this.id,
      rideId: rideId ?? this.rideId,
      studentId: studentId ?? this.studentId,
      studentName: studentName ?? this.studentName,
      studentPhone: studentPhone ?? this.studentPhone,
      fareNaira: fareNaira ?? this.fareNaira,
      seatCount: seatCount ?? this.seatCount,
      status: status ?? this.status,
      noShowGraceStartedAtMs:
          noShowGraceStartedAtMs ?? this.noShowGraceStartedAtMs,
      noShowGraceEndsAtMs: noShowGraceEndsAtMs ?? this.noShowGraceEndsAtMs,
    );
  }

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
