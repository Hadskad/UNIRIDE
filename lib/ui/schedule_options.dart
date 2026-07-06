class ScheduleDateOption {
  const ScheduleDateOption({required this.label, required this.value});

  final String label;
  final String value;
}

enum ScheduleTimeAvailability { available, sharedCutoffPassed, departurePassed }

class ScheduledRideSchedule {
  const ScheduledRideSchedule({
    required this.scheduledDate,
    required this.scheduledTimeLabel,
    required this.scheduledDepartureAt,
    required this.latestArrivalAt,
    required this.dispatchAt,
  });

  final String scheduledDate;
  final String scheduledTimeLabel;
  final int scheduledDepartureAt;
  final int latestArrivalAt;
  final int dispatchAt;

  bool isFuture({DateTime? nowUtc}) {
    final now = (nowUtc ?? DateTime.now()).toUtc();
    return scheduledDepartureAt > now.millisecondsSinceEpoch;
  }

  bool canBookSharedScheduled({
    DateTime? nowUtc,
    Duration bookingCutoffBuffer = kSharedScheduledBookingCutoffBuffer,
  }) {
    final now = (nowUtc ?? DateTime.now()).toUtc();
    final bookingCutoffAt = dispatchAt - bookingCutoffBuffer.inMilliseconds;
    return scheduledDepartureAt > now.millisecondsSinceEpoch &&
        now.millisecondsSinceEpoch < bookingCutoffAt;
  }

  bool hasOpenDispatchWindow({
    DateTime? nowUtc,
    Duration bookingCutoffBuffer = Duration.zero,
  }) {
    final now = (nowUtc ?? DateTime.now()).toUtc();
    return now.millisecondsSinceEpoch <
        dispatchAt - bookingCutoffBuffer.inMilliseconds;
  }
}

class ScheduleTimeOption {
  const ScheduleTimeOption({
    required this.timeLabel,
    required this.schedule,
    required this.availability,
    this.unavailableMessage,
  });

  final String timeLabel;
  final ScheduledRideSchedule schedule;
  final ScheduleTimeAvailability availability;
  final String? unavailableMessage;

  bool get isAvailable => availability == ScheduleTimeAvailability.available;
}

const Duration kAfricaLagosUtcOffset = Duration(hours: 1);
const Duration kSharedScheduledDispatchLead = Duration(minutes: 60);
const Duration kSharedScheduledBookingCutoffBuffer = Duration(minutes: 5);
const Duration kSharedScheduledLatestArrivalWindow = Duration(minutes: 40);
const int kSharedScheduledStartMinutes = 6 * 60;
const int kSharedScheduledEndMinutes = 18 * 60;
const int kSharedScheduledIntervalMinutes = 20;
const int kSharedScheduledBookingDaysAhead = 1;

List<String> buildScheduleTimeOptions({
  int startMinutes = kSharedScheduledStartMinutes,
  int endMinutes = kSharedScheduledEndMinutes,
  int intervalMinutes = kSharedScheduledIntervalMinutes,
}) {
  const excludedTimes = {
    '6:00 AM',
    '7:00 AM',
    '8:00 AM',
    '9:00 AM',
    '10:00 AM',
    '11:00 AM',
    '12:00 PM',
    '1:00 PM',
    '2:00 PM',
    '3:00 PM',
    '4:00 PM',
    '5:00 PM',
    '6:00 PM',
  };
  final safeStart = startMinutes.clamp(0, 23 * 60 + 59).toInt();
  final safeEnd = endMinutes.clamp(safeStart, 23 * 60 + 59).toInt();
  final safeInterval = intervalMinutes < 1 ? 1 : intervalMinutes;
  final options = <String>[];

  for (
    var totalMinutes = safeStart;
    totalMinutes <= safeEnd;
    totalMinutes += safeInterval
  ) {
    final hour = totalMinutes ~/ 60;
    final minute = totalMinutes % 60;
    final label = _formatHourMinute(hour, minute);
    if (excludedTimes.contains(label)) continue;
    options.add(label);
  }
  return options;
}

List<ScheduleTimeOption> buildScheduleTimeOptionsForDate({
  required String scheduledDate,
  DateTime? nowUtc,
  Duration dispatchLead = kSharedScheduledDispatchLead,
  Duration bookingCutoffBuffer = kSharedScheduledBookingCutoffBuffer,
  Duration utcOffset = kAfricaLagosUtcOffset,
  Duration latestArrivalWindow = kSharedScheduledLatestArrivalWindow,
  int startMinutes = kSharedScheduledStartMinutes,
  int endMinutes = kSharedScheduledEndMinutes,
  int intervalMinutes = kSharedScheduledIntervalMinutes,
}) {
  final options = buildScheduleTimeOptions(
    startMinutes: startMinutes,
    endMinutes: endMinutes,
    intervalMinutes: intervalMinutes,
  );
  final date = _parseDate(scheduledDate);
  if (date == null) return const <ScheduleTimeOption>[];

  final now = (nowUtc ?? DateTime.now()).toUtc();
  return options
      .map((timeLabel) {
        final schedule = buildScheduledRideSchedule(
          scheduledDate: scheduledDate,
          scheduledTimeLabel: timeLabel,
          dispatchLead: dispatchLead,
          utcOffset: utcOffset,
          latestArrivalWindow: latestArrivalWindow,
        );
        if (schedule == null) return null;

        if (!schedule.isFuture(nowUtc: now)) {
          return ScheduleTimeOption(
            timeLabel: timeLabel,
            schedule: schedule,
            availability: ScheduleTimeAvailability.departurePassed,
            unavailableMessage:
                'This departure time has already passed. Choose a later time or Tomorrow.',
          );
        }

        if (!schedule.canBookSharedScheduled(
          nowUtc: now,
          bookingCutoffBuffer: bookingCutoffBuffer,
        )) {
          return ScheduleTimeOption(
            timeLabel: timeLabel,
            schedule: schedule,
            availability: ScheduleTimeAvailability.sharedCutoffPassed,
            unavailableMessage:
                'Shared rides close ${formatDispatchLeadLabel(dispatchLead + bookingCutoffBuffer)} before pickup. '
                'For trips this soon, request a private ride instead.',
          );
        }

        return ScheduleTimeOption(
          timeLabel: timeLabel,
          schedule: schedule,
          availability: ScheduleTimeAvailability.available,
        );
      })
      .whereType<ScheduleTimeOption>()
      .toList(growable: false);
}

List<String> buildFutureScheduleTimeOptions({
  required String scheduledDate,
  DateTime? nowUtc,
  Duration dispatchLead = kSharedScheduledDispatchLead,
  Duration bookingCutoffBuffer = kSharedScheduledBookingCutoffBuffer,
  Duration utcOffset = kAfricaLagosUtcOffset,
  Duration latestArrivalWindow = kSharedScheduledLatestArrivalWindow,
  int startMinutes = kSharedScheduledStartMinutes,
  int endMinutes = kSharedScheduledEndMinutes,
  int intervalMinutes = kSharedScheduledIntervalMinutes,
}) {
  return buildScheduleTimeOptionsForDate(
        scheduledDate: scheduledDate,
        nowUtc: nowUtc,
        dispatchLead: dispatchLead,
        bookingCutoffBuffer: bookingCutoffBuffer,
        utcOffset: utcOffset,
        latestArrivalWindow: latestArrivalWindow,
        startMinutes: startMinutes,
        endMinutes: endMinutes,
        intervalMinutes: intervalMinutes,
      )
      .where((option) => option.isAvailable)
      .map((option) => option.timeLabel)
      .toList(growable: false);
}

List<ScheduleDateOption> buildScheduleDateOptions({
  DateTime? nowUtc,
  Duration dispatchLead = kSharedScheduledDispatchLead,
  Duration bookingCutoffBuffer = kSharedScheduledBookingCutoffBuffer,
  Duration utcOffset = kAfricaLagosUtcOffset,
  Duration latestArrivalWindow = kSharedScheduledLatestArrivalWindow,
  int startMinutes = kSharedScheduledStartMinutes,
  int endMinutes = kSharedScheduledEndMinutes,
  int intervalMinutes = kSharedScheduledIntervalMinutes,
  int bookingDaysAhead = kSharedScheduledBookingDaysAhead,
}) {
  final today = _localDateOnly(nowUtc, utcOffset);
  final options = <ScheduleDateOption>[];
  for (var dayOffset = 0; dayOffset <= bookingDaysAhead; dayOffset += 1) {
    final date = today.add(Duration(days: dayOffset));
    final value = _formatDate(date);
    final timeOptions = buildScheduleTimeOptionsForDate(
      scheduledDate: value,
      nowUtc: nowUtc,
      dispatchLead: dispatchLead,
      bookingCutoffBuffer: bookingCutoffBuffer,
      utcOffset: utcOffset,
      latestArrivalWindow: latestArrivalWindow,
      startMinutes: startMinutes,
      endMinutes: endMinutes,
      intervalMinutes: intervalMinutes,
    );
    final hasFutureSlot = timeOptions.any(
      (option) =>
          option.availability != ScheduleTimeAvailability.departurePassed,
    );
    if (dayOffset == 0 && !hasFutureSlot) continue;
    options.add(ScheduleDateOption(label: _dayLabel(dayOffset), value: value));
  }
  return options;
}

ScheduledRideSchedule? defaultScheduledRideSchedule({
  DateTime? nowUtc,
  Duration dispatchLead = kSharedScheduledDispatchLead,
  Duration bookingCutoffBuffer = kSharedScheduledBookingCutoffBuffer,
  Duration utcOffset = kAfricaLagosUtcOffset,
  Duration latestArrivalWindow = kSharedScheduledLatestArrivalWindow,
  int startMinutes = kSharedScheduledStartMinutes,
  int endMinutes = kSharedScheduledEndMinutes,
  int intervalMinutes = kSharedScheduledIntervalMinutes,
  int bookingDaysAhead = kSharedScheduledBookingDaysAhead,
}) {
  final dateOptions = buildScheduleDateOptions(
    nowUtc: nowUtc,
    dispatchLead: dispatchLead,
    bookingCutoffBuffer: bookingCutoffBuffer,
    utcOffset: utcOffset,
    latestArrivalWindow: latestArrivalWindow,
    startMinutes: startMinutes,
    endMinutes: endMinutes,
    intervalMinutes: intervalMinutes,
    bookingDaysAhead: bookingDaysAhead,
  );
  for (final dateOption in dateOptions) {
    final timeOptions = buildScheduleTimeOptionsForDate(
      scheduledDate: dateOption.value,
      nowUtc: nowUtc,
      dispatchLead: dispatchLead,
      bookingCutoffBuffer: bookingCutoffBuffer,
      utcOffset: utcOffset,
      latestArrivalWindow: latestArrivalWindow,
      startMinutes: startMinutes,
      endMinutes: endMinutes,
      intervalMinutes: intervalMinutes,
    );
    for (final option in timeOptions) {
      if (!option.isAvailable) continue;
      return option.schedule;
    }
  }
  return null;
}

String formatDispatchLeadLabel(Duration dispatchLead) {
  final totalMinutes = dispatchLead.inMinutes;
  if (totalMinutes <= 0) return 'this time';
  if (totalMinutes % 60 == 0) {
    final hours = totalMinutes ~/ 60;
    return hours == 1 ? '1 hour' : '$hours hours';
  }
  return totalMinutes == 1 ? '1 minute' : '$totalMinutes minutes';
}

ScheduledRideSchedule? buildScheduledRideSchedule({
  required String scheduledDate,
  required String scheduledTimeLabel,
  Duration dispatchLead = kSharedScheduledDispatchLead,
  Duration utcOffset = kAfricaLagosUtcOffset,
  Duration latestArrivalWindow = kSharedScheduledLatestArrivalWindow,
}) {
  final date = _parseDate(scheduledDate);
  final minutes = _parseTimeLabel(scheduledTimeLabel);
  if (date == null || minutes == null) return null;

  final departureUtc = DateTime.utc(
    date.year,
    date.month,
    date.day,
    0,
    minutes - utcOffset.inMinutes,
  );
  final departureAt = departureUtc.millisecondsSinceEpoch;
  return ScheduledRideSchedule(
    scheduledDate: _formatDate(date),
    scheduledTimeLabel: scheduledTimeLabel.trim(),
    scheduledDepartureAt: departureAt,
    latestArrivalAt: departureUtc
        .add(latestArrivalWindow)
        .millisecondsSinceEpoch,
    dispatchAt: departureUtc.subtract(dispatchLead).millisecondsSinceEpoch,
  );
}

String scheduleDateLabel(String scheduledDate, {DateTime? nowUtc}) {
  final date = _parseDate(scheduledDate);
  if (date == null) return scheduledDate.trim();

  final today = _localDateOnly(nowUtc, kAfricaLagosUtcOffset);
  final tomorrow = today.add(const Duration(days: 1));
  if (_sameDate(date, today)) return 'Today';
  if (_sameDate(date, tomorrow)) return 'Tomorrow';
  return _formatDate(date);
}

String scheduleDateTimeLabel({
  required String? scheduledDate,
  required String? scheduledTimeLabel,
  DateTime? nowUtc,
}) {
  final time = scheduledTimeLabel?.trim();
  if (time == null || time.isEmpty) return '';

  final date = scheduledDate?.trim();
  if (date == null || date.isEmpty) return time;
  return '${scheduleDateLabel(date, nowUtc: nowUtc)} at $time';
}

String scheduleTimeWithRelativeDayLabel({
  required String? scheduledDate,
  required String? scheduledTimeLabel,
  required int? scheduledDepartureAt,
  DateTime? nowUtc,
}) {
  final trimmedTime = scheduledTimeLabel?.trim();
  final date = scheduledDate?.trim();

  if (trimmedTime != null && trimmedTime.isNotEmpty) {
    if (date != null && date.isNotEmpty) {
      return '$trimmedTime ${scheduleDateLabel(date, nowUtc: nowUtc)}';
    }
    return trimmedTime;
  }

  if (scheduledDepartureAt != null) {
    final departureUtc = DateTime.fromMillisecondsSinceEpoch(
      scheduledDepartureAt,
      isUtc: true,
    );
    final departureLagos = departureUtc.add(kAfricaLagosUtcOffset);
    final fallbackDate = _formatDate(departureLagos);
    return '${_formatHourMinute(departureLagos.hour, departureLagos.minute)} '
        '${scheduleDateLabel(fallbackDate, nowUtc: nowUtc)}';
  }

  if (date != null && date.isNotEmpty) {
    return scheduleDateLabel(date, nowUtc: nowUtc);
  }

  return 'Not set';
}

String _dayLabel(int dayOffset) {
  if (dayOffset == 0) return 'Today';
  if (dayOffset == 1) return 'Tomorrow';
  return 'In $dayOffset days';
}

String _formatHourMinute(int hour24, int minute) {
  final period = hour24 < 12 ? 'AM' : 'PM';
  final hour12Base = hour24 % 12;
  final hour12 = hour12Base == 0 ? 12 : hour12Base;
  final minuteText = minute.toString().padLeft(2, '0');
  return '$hour12:$minuteText $period';
}

DateTime _localDateOnly(DateTime? nowUtc, Duration utcOffset) {
  final localNow = (nowUtc ?? DateTime.now()).toUtc().add(utcOffset);
  return DateTime(localNow.year, localNow.month, localNow.day);
}

DateTime? _parseDate(String value) {
  final match = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$').firstMatch(value.trim());
  if (match == null) return null;
  final year = int.tryParse(match.group(1)!);
  final month = int.tryParse(match.group(2)!);
  final day = int.tryParse(match.group(3)!);
  if (year == null || month == null || day == null) return null;
  final parsed = DateTime(year, month, day);
  if (parsed.year != year || parsed.month != month || parsed.day != day) {
    return null;
  }
  return parsed;
}

int? _parseTimeLabel(String value) {
  final match = RegExp(
    r'^(\d{1,2}):(\d{2})\s*([AP]M)$',
    caseSensitive: false,
  ).firstMatch(value.trim());
  if (match == null) return null;

  final hour12 = int.tryParse(match.group(1)!);
  final minute = int.tryParse(match.group(2)!);
  final period = match.group(3)!.toUpperCase();
  if (hour12 == null ||
      minute == null ||
      hour12 < 1 ||
      hour12 > 12 ||
      minute < 0 ||
      minute > 59) {
    return null;
  }

  final hour24 = switch (period) {
    'AM' => hour12 == 12 ? 0 : hour12,
    'PM' => hour12 == 12 ? 12 : hour12 + 12,
    _ => hour12,
  };
  return (hour24 * 60) + minute;
}

String _formatDate(DateTime date) {
  return '${date.year.toString().padLeft(4, '0')}-'
      '${date.month.toString().padLeft(2, '0')}-'
      '${date.day.toString().padLeft(2, '0')}';
}

bool _sameDate(DateTime left, DateTime right) {
  return left.year == right.year &&
      left.month == right.month &&
      left.day == right.day;
}
