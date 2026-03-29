List<String> buildScheduleTimeOptions() {
  final options = <String>[];
  for (var hour = 0; hour < 24; hour++) {
    for (var minute = 0; minute < 60; minute += 15) {
      options.add(_formatHourMinute(hour, minute));
    }
  }
  return options;
}

String _formatHourMinute(int hour24, int minute) {
  final period = hour24 < 12 ? 'AM' : 'PM';
  final hour12Base = hour24 % 12;
  final hour12 = hour12Base == 0 ? 12 : hour12Base;
  final minuteText = minute.toString().padLeft(2, '0');
  return '$hour12:$minuteText $period';
}
