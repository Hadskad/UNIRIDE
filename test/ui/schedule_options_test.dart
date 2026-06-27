import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/ride_config_service.dart';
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

  test(
    'buildScheduleDateOptions keeps Today visible when only cutoff-blocked future slots remain',
    () {
      final options = buildScheduleDateOptions(
        nowUtc: DateTime.utc(2026, 6, 4, 16, 10),
      );

      expect(options[0].label, 'Today');
      expect(options[0].value, '2026-06-04');
      expect(options[1].label, 'Tomorrow');
    },
  );

  test('buildScheduleDateOptions omits Today when no future slots remain', () {
    final options = buildScheduleDateOptions(
      nowUtc: DateTime.utc(2026, 6, 4, 17, 5),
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
    'buildScheduleTimeOptionsForDate marks passed, cutoff-blocked, and buffer-cutoff slots correctly',
    () {
      final options = buildScheduleTimeOptionsForDate(
        scheduledDate: '2026-06-04',
        nowUtc: DateTime.utc(2026, 6, 4, 8, 20),
      );

      final passed = options.firstWhere(
        (option) => option.timeLabel == '8:40 AM',
      );
      final blocked = options.firstWhere(
        (option) => option.timeLabel == '10:00 AM',
      );
      final bufferCutoff = options.firstWhere(
        (option) => option.timeLabel == '10:20 AM',
      );
      final nextAvailable = options.firstWhere(
        (option) => option.timeLabel == '10:40 AM',
      );

      expect(passed.availability, ScheduleTimeAvailability.departurePassed);
      expect(blocked.availability, ScheduleTimeAvailability.sharedCutoffPassed);
      expect(blocked.unavailableMessage, contains('65 minutes before pickup'));
      expect(
        bufferCutoff.availability,
        ScheduleTimeAvailability.sharedCutoffPassed,
      );
      expect(
        bufferCutoff.schedule.canBookSharedScheduled(
          nowUtc: DateTime.utc(2026, 6, 4, 8, 20),
        ),
        isFalse,
      );
      expect(nextAvailable.availability, ScheduleTimeAvailability.available);
    },
  );

  test('buildFutureScheduleTimeOptions excludes the buffer cutoff slot', () {
    final options = buildFutureScheduleTimeOptions(
      scheduledDate: '2026-06-04',
      nowUtc: DateTime.utc(2026, 6, 4, 8, 20),
    );

    expect(options.first, '10:40 AM');
    expect(options, isNot(contains('10:20 AM')));
    expect(options, isNot(contains('10:00 AM')));
  });

  test('defaultScheduledRideSchedule chooses the next bookable batch', () {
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
        nowUtc: DateTime.utc(2026, 6, 4, 17, 5),
      );

      expect(schedule, isNotNull);
      expect(schedule!.scheduledDate, '2026-06-05');
      expect(schedule.scheduledTimeLabel, '6:00 AM');
    },
  );

  test('formatDispatchLeadLabel renders hours and minutes cleanly', () {
    expect(formatDispatchLeadLabel(const Duration(minutes: 60)), '1 hour');
    expect(formatDispatchLeadLabel(const Duration(minutes: 120)), '2 hours');
    expect(formatDispatchLeadLabel(const Duration(minutes: 45)), '45 minutes');
  });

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

  test(
    'scheduleTimeWithRelativeDayLabel renders time followed by relative day',
    () {
      final now = DateTime.utc(2026, 6, 3, 10);

      expect(
        scheduleTimeWithRelativeDayLabel(
          scheduledDate: '2026-06-03',
          scheduledTimeLabel: '7:00 AM',
          scheduledDepartureAt: null,
          nowUtc: now,
        ),
        '7:00 AM Today',
      );
      expect(
        scheduleTimeWithRelativeDayLabel(
          scheduledDate: '2026-06-04',
          scheduledTimeLabel: '7:00 AM',
          scheduledDepartureAt: null,
          nowUtc: now,
        ),
        '7:00 AM Tomorrow',
      );
    },
  );

  test(
    'scheduleTimeWithRelativeDayLabel falls back to departure timestamp and later dates',
    () {
      final now = DateTime.utc(2026, 6, 3, 10);

      expect(
        scheduleTimeWithRelativeDayLabel(
          scheduledDate: null,
          scheduledTimeLabel: null,
          scheduledDepartureAt: DateTime.utc(
            2026,
            6,
            5,
            6,
          ).millisecondsSinceEpoch,
          nowUtc: now,
        ),
        '7:00 AM 2026-06-05',
      );
      expect(
        scheduleTimeWithRelativeDayLabel(
          scheduledDate: null,
          scheduledTimeLabel: null,
          scheduledDepartureAt: null,
          nowUtc: now,
        ),
        'Not set',
      );
    },
  );

  test(
    'mobile-visible slots and dates follow the shared policy fixture',
    () async {
      final fixture =
          jsonDecode(
                await File(
                  'test/fixtures/shared_scheduled_policy.json',
                ).readAsString(),
              )
              as Map<String, dynamic>;
      final policy = SharedScheduledRidePolicy.fromJson(
        fixture['sharedScheduledRide'] as Map<String, dynamic>,
      );
      final options = buildScheduleTimeOptionsForDate(
        scheduledDate: '2026-06-01',
        nowUtc: DateTime.utc(2026, 6, 1, 6, 5),
        dispatchLead: Duration(minutes: policy.dispatchLeadMinutes),
        bookingCutoffBuffer: Duration(
          minutes: policy.bookingCutoffBufferMinutes,
        ),
        utcOffset: Duration(minutes: policy.utcOffsetMinutes),
        latestArrivalWindow: Duration(
          minutes: policy.latestArrivalWindowMinutes,
        ),
        startMinutes: policy.startMinutes,
        endMinutes: policy.endMinutes,
        intervalMinutes: policy.intervalMinutes,
      );

      expect(options.map((option) => option.timeLabel), [
        '8:00 AM',
        '8:30 AM',
        '9:00 AM',
        '9:30 AM',
        '10:00 AM',
      ]);
      expect(
        options.first.availability,
        ScheduleTimeAvailability.sharedCutoffPassed,
      );
      expect(options[1].availability, ScheduleTimeAvailability.available);

      final dates = buildScheduleDateOptions(
        nowUtc: DateTime.utc(2026, 6, 1, 5),
        dispatchLead: Duration(minutes: policy.dispatchLeadMinutes),
        bookingCutoffBuffer: Duration(
          minutes: policy.bookingCutoffBufferMinutes,
        ),
        utcOffset: Duration(minutes: policy.utcOffsetMinutes),
        latestArrivalWindow: Duration(
          minutes: policy.latestArrivalWindowMinutes,
        ),
        startMinutes: policy.startMinutes,
        endMinutes: policy.endMinutes,
        intervalMinutes: policy.intervalMinutes,
        bookingDaysAhead: policy.bookingDaysAhead,
      );
      expect(dates.map((option) => option.value), [
        '2026-06-01',
        '2026-06-02',
        '2026-06-03',
      ]);
    },
  );
}
