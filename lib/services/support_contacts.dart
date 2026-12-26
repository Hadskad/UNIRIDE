const String kDigiCampSupportEmail = 'support.uniride@gmail.com';
const String kDigiCampSupportWhatsApp = '+2349167193299';

String digiCampSupportIssueMessage(String? name) {
  final normalizedName = name?.trim().replaceAll(RegExp(r'\s+'), ' ') ?? '';
  final displayName = normalizedName.isEmpty ? '...' : normalizedName;
  return 'Hello, My name is $displayName I have an issue: ';
}

Uri digiCampSupportEmailUri({String? subject, String? body}) => Uri(
  scheme: 'mailto',
  path: kDigiCampSupportEmail,
  queryParameters: {
    if (subject != null && subject.trim().isNotEmpty) 'subject': subject.trim(),
    if (body != null && body.trim().isNotEmpty) 'body': body.trim(),
  },
);

Uri digiCampSupportWhatsAppUri({String? message}) {
  final digits = kDigiCampSupportWhatsApp.replaceAll(RegExp(r'[^0-9]'), '');
  return Uri.https('wa.me', '/$digits', {
    if (message != null && message.trim().isNotEmpty) 'text': message,
  });
}
