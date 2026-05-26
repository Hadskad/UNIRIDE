import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('completeUserProfile does not run a short client-side claim gate', () {
    final source = File(
      'lib/features/auth/auth_service.dart',
    ).readAsStringSync();

    expect(source, isNot(contains('_refreshClaimsUntilRole')));
    expect(source, isNot(contains('claim refresh did not complete')));
  });
}
