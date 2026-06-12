class ScheduledBatchAlternative {
  const ScheduledBatchAlternative({
    required this.scheduledDate,
    required this.scheduledTimeLabel,
    required this.scheduledDepartureAt,
    this.latestArrivalAt,
    this.dispatchAt,
    this.batchCapacity,
    this.bookedSeats,
    this.availableSeats,
  });

  final String scheduledDate;
  final String scheduledTimeLabel;
  final int scheduledDepartureAt;
  final int? latestArrivalAt;
  final int? dispatchAt;
  final int? batchCapacity;
  final int? bookedSeats;
  final int? availableSeats;

  static ScheduledBatchAlternative? fromJson(Object? json) {
    if (json is! Map) return null;
    final scheduledDate = (json['scheduledDate'] as String?)?.trim();
    final scheduledTimeLabel = (json['scheduledTimeLabel'] as String?)?.trim();
    final scheduledDepartureAt = (json['scheduledDepartureAt'] as num?)
        ?.toInt();
    if (scheduledDate == null ||
        scheduledDate.isEmpty ||
        scheduledTimeLabel == null ||
        scheduledTimeLabel.isEmpty ||
        scheduledDepartureAt == null) {
      return null;
    }
    return ScheduledBatchAlternative(
      scheduledDate: scheduledDate,
      scheduledTimeLabel: scheduledTimeLabel,
      scheduledDepartureAt: scheduledDepartureAt,
      latestArrivalAt: (json['latestArrivalAt'] as num?)?.toInt(),
      dispatchAt: (json['dispatchAt'] as num?)?.toInt(),
      batchCapacity: (json['batchCapacity'] as num?)?.toInt(),
      bookedSeats: (json['bookedSeats'] as num?)?.toInt(),
      availableSeats: (json['availableSeats'] as num?)?.toInt(),
    );
  }

  Map<String, dynamic> toJson() => {
    'scheduledDate': scheduledDate,
    'scheduledTimeLabel': scheduledTimeLabel,
    'scheduledDepartureAt': scheduledDepartureAt,
    'latestArrivalAt': latestArrivalAt,
    'dispatchAt': dispatchAt,
    'batchCapacity': batchCapacity,
    'bookedSeats': bookedSeats,
    'availableSeats': availableSeats,
  };
}
