class ScheduleDateOption {
  const ScheduleDateOption({required this.label, required this.value});

  final String label;
  final String value;
}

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

  bool hasOpenDispatchWindow({DateTime? nowUtc}) {
    final now = (nowUtc ?? DateTime.now()).toUtc();
    return dispatchAt > now.millisecondsSinceEpoch;
  }
}

// Shared scheduled policy. Keep aligned with server/storage/sqliteStores.js and
// the Supabase shared scheduled migration until this is served from config.
const Duration kAfricaLagosUtcOffset = Duration(hours: 1);
const Duration kSharedScheduledDispatchLead = Duration(minutes: 60);
const Duration kSharedScheduledLatestArrivalWindow = Duration(minutes: 40);

List<String> buildScheduleTimeOptions() {
  final options = <String>[];
  const startMinutes = 6 * 60;
  const endMinutes = 18 * 60;

  for (
    var totalMinutes = startMinutes;
    totalMinutes <= endMinutes;
    totalMinutes += 20
  ) {
    final hour = totalMinutes ~/ 60;
    final minute = totalMinutes % 60;
    options.add(_formatHourMinute(hour, minute));
  }
  return options;
}

List<String> buildFutureScheduleTimeOptions({
  required String scheduledDate,
  DateTime? nowUtc,
  Duration dispatchLead = kSharedScheduledDispatchLead,
}) {
  final options = buildScheduleTimeOptions();
  final date = _parseDate(scheduledDate);
  if (date == null) return options;

  final today = _lagosDateOnly(nowUtc);
  if (!_sameDate(date, today)) return options;

  final now = (nowUtc ?? DateTime.now()).toUtc();
  return options
      .where((timeLabel) {
        final schedule = buildScheduledRideSchedule(
          scheduledDate: scheduledDate,
          scheduledTimeLabel: timeLabel,
          dispatchLead: dispatchLead,
        );
        return schedule != null && schedule.hasOpenDispatchWindow(nowUtc: now);
      })
      .toList(growable: false);
}

List<ScheduleDateOption> buildScheduleDateOptions({
  DateTime? nowUtc,
  Duration dispatchLead = kSharedScheduledDispatchLead,
}) {
  final today = _lagosDateOnly(nowUtc);
  final tomorrow = today.add(const Duration(days: 1));
  final options = <ScheduleDateOption>[];
  final todayValue = _formatDate(today);
  if (buildFutureScheduleTimeOptions(
    scheduledDate: todayValue,
    nowUtc: nowUtc,
    dispatchLead: dispatchLead,
  ).isNotEmpty) {
    options.add(ScheduleDateOption(label: 'Today', value: todayValue));
  }
  options.add(
    ScheduleDateOption(label: 'Tomorrow', value: _formatDate(tomorrow)),
  );
  return options;
}

ScheduledRideSchedule? defaultScheduledRideSchedule({
  DateTime? nowUtc,
  Duration dispatchLead = kSharedScheduledDispatchLead,
}) {
  final dateOptions = buildScheduleDateOptions(
    nowUtc: nowUtc,
    dispatchLead: dispatchLead,
  );
  for (final dateOption in dateOptions) {
    final timeOptions = buildFutureScheduleTimeOptions(
      scheduledDate: dateOption.value,
      nowUtc: nowUtc,
      dispatchLead: dispatchLead,
    );
    if (timeOptions.isEmpty) continue;
    return buildScheduledRideSchedule(
      scheduledDate: dateOption.value,
      scheduledTimeLabel: timeOptions.first,
      dispatchLead: dispatchLead,
    );
  }
  return null;
}

ScheduledRideSchedule? buildScheduledRideSchedule({
  required String scheduledDate,
  required String scheduledTimeLabel,
  Duration dispatchLead = kSharedScheduledDispatchLead,
}) {
  final date = _parseDate(scheduledDate);
  final minutes = _parseTimeLabel(scheduledTimeLabel);
  if (date == null || minutes == null) return null;

  final hour = minutes ~/ 60;
  final minute = minutes % 60;
  final departureUtc = DateTime.utc(
    date.year,
    date.month,
    date.day,
    hour - kAfricaLagosUtcOffset.inHours,
    minute,
  );
  final departureAt = departureUtc.millisecondsSinceEpoch;
  return ScheduledRideSchedule(
    scheduledDate: _formatDate(date),
    scheduledTimeLabel: scheduledTimeLabel.trim(),
    scheduledDepartureAt: departureAt,
    latestArrivalAt: departureUtc
        .add(kSharedScheduledLatestArrivalWindow)
        .millisecondsSinceEpoch,
    dispatchAt: departureUtc.subtract(dispatchLead).millisecondsSinceEpoch,
  );
}

String scheduleDateLabel(String scheduledDate, {DateTime? nowUtc}) {
  final date = _parseDate(scheduledDate);
  if (date == null) return scheduledDate.trim();

  final today = _lagosDateOnly(nowUtc);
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

String _formatHourMinute(int hour24, int minute) {
  final period = hour24 < 12 ? 'AM' : 'PM';
  final hour12Base = hour24 % 12;
  final hour12 = hour12Base == 0 ? 12 : hour12Base;
  final minuteText = minute.toString().padLeft(2, '0');
  return '$hour12:$minuteText $period';
}

DateTime _lagosDateOnly(DateTime? nowUtc) {
  final lagosNow = (nowUtc ?? DateTime.now()).toUtc().add(
    kAfricaLagosUtcOffset,
  );
  return DateTime(lagosNow.year, lagosNow.month, lagosNow.day);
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
