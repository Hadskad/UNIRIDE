final RegExp _e164PhonePattern = RegExp(r'^\+[1-9]\d{7,14}$');
final RegExp _nigeriaMobilePhonePattern = RegExp(r'^\+234[789]\d{9}$');
final RegExp _phoneSeparatorPattern = RegExp(r'[\s\-\(\)\.]');

String normalizeNigeriaPhoneNumber(String input) {
  final trimmed = input.trim();
  if (trimmed.isEmpty) return '';

  final compact = trimmed.replaceAll(_phoneSeparatorPattern, '');
  if (compact.isEmpty) return '';

  if (compact.startsWith('+')) {
    return compact;
  }

  final digitsOnly = compact.replaceAll(RegExp(r'\D'), '');
  if (digitsOnly.isEmpty) return '';

  if (digitsOnly.startsWith('234') && digitsOnly.length == 13) {
    return '+$digitsOnly';
  }

  if (digitsOnly.startsWith('0') && digitsOnly.length == 11) {
    return '+234${digitsOnly.substring(1)}';
  }

  if (digitsOnly.length == 10) {
    return '+234$digitsOnly';
  }

  return compact;
}

bool isE164PhoneNumber(String input) {
  return _e164PhonePattern.hasMatch(input);
}

bool isValidNigeriaPhoneNumber(String input) {
  final normalized = normalizeNigeriaPhoneNumber(input);
  return normalized.isNotEmpty && isE164PhoneNumber(normalized);
}

bool isValidNigeriaMobilePhoneNumber(String input) {
  return _nigeriaMobilePhonePattern.hasMatch(
    normalizeNigeriaPhoneNumber(input),
  );
}
