import 'package:supabase_flutter/supabase_flutter.dart';

class SupabaseClientService {
  SupabaseClientService._({
    required this.url,
    required this.publishableKey,
    required this.client,
  });

  final String? url;
  final String? publishableKey;
  final SupabaseClient? client;

  bool get isConfigured => client != null;

  static SupabaseClientService fromEnvironment() {
    final rawUrl = const String.fromEnvironment('UNIRIDE_SUPABASE_URL').trim();
    final rawKey =
        const String.fromEnvironment('UNIRIDE_SUPABASE_PUBLISHABLE_KEY').trim();

    if (rawUrl.isEmpty || rawKey.isEmpty) {
      return SupabaseClientService._(
        url: rawUrl.isEmpty ? null : rawUrl,
        publishableKey: rawKey.isEmpty ? null : rawKey,
        client: null,
      );
    }

    return SupabaseClientService._(
      url: rawUrl,
      publishableKey: rawKey,
      client: SupabaseClient(rawUrl, rawKey),
    );
  }
}
