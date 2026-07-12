import 'package:flutter_test/flutter_test.dart';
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
}
