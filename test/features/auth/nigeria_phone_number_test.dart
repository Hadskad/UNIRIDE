import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/auth/auth_service.dart';
import 'package:uniride/features/auth/nigeria_phone_number.dart';

void main() {
  test('normalizes local Nigerian numbers to E.164', () {
    expect(normalizeNigeriaPhoneNumber('09167193299'), '+2349167193299');
    expect(normalizeNigeriaPhoneNumber('9167193299'), '+2349167193299');
    expect(normalizeNigeriaPhoneNumber('2349167193299'), '+2349167193299');
    expect(normalizeNigeriaPhoneNumber('+234 916 719 3299'), '+2349167193299');
  });

  test('recognizes valid Nigerian phone numbers after normalization', () {
    expect(isValidNigeriaPhoneNumber('09167193299'), isTrue);
    expect(isValidNigeriaPhoneNumber('+2349167193299'), isTrue);
    expect(isValidNigeriaPhoneNumber('12345'), isFalse);
  });

  test(
    'Driver validation accepts only Nigerian mobile prefixes and length',
    () {
      expect(isValidNigeriaMobilePhoneNumber('08012345678'), isTrue);
      expect(isValidNigeriaMobilePhoneNumber('+2349167193299'), isTrue);
      expect(isValidNigeriaMobilePhoneNumber('+2346012345678'), isFalse);
      expect(isValidNigeriaMobilePhoneNumber('+234801234567'), isFalse);
      expect(isValidNigeriaMobilePhoneNumber('+15551234567'), isFalse);
    },
  );

  test('recognizes only reserved opaque Driver aliases', () {
    expect(
      AuthService.isDriverAliasEmail(
        'driver-v1-AbC_123@uniride-142c3.firebaseapp.com',
      ),
      isTrue,
    );
    expect(AuthService.isDriverAliasEmail('driver@example.com'), isFalse);
    expect(AuthService.isDriverAliasEmail('+2349167193299'), isFalse);
    expect(AuthService.isDriverAliasEmail(null), isFalse);
  });

  test(
    'recognizes reserved User aliases without treating contact email as internal',
    () {
      const userAlias = 'student-v1-AbC_123@uniride-staging.firebaseapp.com';
      expect(AuthService.isUserAliasEmail(userAlias), isTrue);
      expect(AuthService.isInternalPhoneAliasEmail(userAlias), isTrue);
      expect(
        AuthService.isInternalPhoneAliasEmail(
          'driver-v1-AbC_123@uniride-staging.firebaseapp.com',
        ),
        isTrue,
      );
      expect(AuthService.isUserAliasEmail('student@example.com'), isFalse);
      expect(
        AuthService.isInternalPhoneAliasEmail('student@example.com'),
        isFalse,
      );
    },
  );
}
