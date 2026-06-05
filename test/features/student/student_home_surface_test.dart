import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/app/uniride_bootstrap.dart';
import 'package:uniride/features/student/student_home.dart';
import 'package:uniride/screens/request_ride_screen.dart';

void main() {
  test('student home request surface compiles', () {
    expect(StudentHome, isNotNull);
    expect(RequestRideScreen, isNotNull);
    expect(UnirideBootstrap, isNotNull);
  });
}
