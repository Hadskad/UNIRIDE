import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/ui/schedule_options.dart';

void main() {
  test('buildScheduleTimeOptions returns 6am-6pm in 20 minute intervals', () {
    final options = buildScheduleTimeOptions();

    expect(options.first, '6:00 AM');
    expect(options[1], '6:20 AM');
    expect(options[2], '6:40 AM');
    expect(options[3], '7:00 AM');
    expect(options.last, '6:00 PM');
    expect(options.length, 37);
    expect(options, isNot(contains('5:40 AM')));
    expect(options, isNot(contains('6:15 AM')));
    expect(options, isNot(contains('6:20 PM')));
  });

  test(
    'buildScheduleDateOptions returns Today and Tomorrow with date values',
    () {
      final options = buildScheduleDateOptions(
        nowUtc: DateTime.utc(2026, 6, 3, 23, 30),
      );

      expect(options[0].label, 'Today');
      expect(options[0].value, '2026-06-04');
      expect(options[1].label, 'Tomorrow');
      expect(options[1].value, '2026-06-05');
    },
  );

  test('buildScheduleDateOptions omits Today when no future slots remain', () {
    final options = buildScheduleDateOptions(
      nowUtc: DateTime.utc(2026, 6, 4, 17, 0),
    );

    expect(options, hasLength(1));
    expect(options.first.label, 'Tomorrow');
    expect(options.first.value, '2026-06-05');
  });

  test('buildScheduledRideSchedule computes Lagos timestamps', () {
    final schedule = buildScheduledRideSchedule(
      scheduledDate: '2026-06-04',
      scheduledTimeLabel: '6:20 AM',
    );

    expect(schedule, isNotNull);
    expect(
      schedule!.scheduledDepartureAt,
      DateTime.utc(2026, 6, 4, 5, 20).millisecondsSinceEpoch,
    );
    expect(
      schedule.latestArrivalAt,
      DateTime.utc(2026, 6, 4, 6).millisecondsSinceEpoch,
    );
    expect(
      schedule.dispatchAt,
      DateTime.utc(2026, 6, 4, 4, 20).millisecondsSinceEpoch,
    );
  });

  test(
    'buildFutureScheduleTimeOptions omits closed dispatch windows for Today',
    () {
      final options = buildFutureScheduleTimeOptions(
        scheduledDate: '2026-06-04',
        nowUtc: DateTime.utc(2026, 6, 4, 8, 10),
      );

      expect(options, isNot(contains('6:00 AM')));
      expect(options, isNot(contains('10:00 AM')));
      expect(options.first, '10:20 AM');
    },
  );

  test(
    'buildFutureScheduleTimeOptions starts at the next selectable batch for Today',
    () {
      final options = buildFutureScheduleTimeOptions(
        scheduledDate: '2026-06-04',
        nowUtc: DateTime.utc(2026, 6, 4, 6, 0),
      );

      expect(options.first, '8:20 AM');
      expect(options, isNot(contains('8:00 AM')));
    },
  );

  test('defaultScheduledRideSchedule chooses the next dispatchable batch', () {
    final schedule = defaultScheduledRideSchedule(
      nowUtc: DateTime.utc(2026, 6, 4, 8, 10),
    );

    expect(schedule, isNotNull);
    expect(schedule!.scheduledDate, '2026-06-04');
    expect(schedule.scheduledTimeLabel, '10:20 AM');
  });

  test(
    'defaultScheduledRideSchedule falls back to tomorrow after final batch',
    () {
      final schedule = defaultScheduledRideSchedule(
        nowUtc: DateTime.utc(2026, 6, 4, 18, 0),
      );

      expect(schedule, isNotNull);
      expect(schedule!.scheduledDate, '2026-06-05');
      expect(schedule.scheduledTimeLabel, '6:00 AM');
    },
  );

  test('scheduleDateTimeLabel derives relative labels at render time', () {
    final now = DateTime.utc(2026, 6, 3, 10);

    expect(
      scheduleDateTimeLabel(
        scheduledDate: '2026-06-03',
        scheduledTimeLabel: '8:30 AM',
        nowUtc: now,
      ),
      'Today at 8:30 AM',
    );
    expect(
      scheduleDateTimeLabel(
        scheduledDate: '2026-06-04',
        scheduledTimeLabel: '8:30 AM',
        nowUtc: now,
      ),
      'Tomorrow at 8:30 AM',
    );
  });
}
