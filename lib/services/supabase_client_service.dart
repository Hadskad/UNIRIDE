import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:flutter/foundation.dart';

class SupabaseClientService {
  SupabaseClientService._({
    required this.url,
    required this.publishableKey,
    required this.client,
    required this.ownsInitializedInstance,
  });

  final String? url;
  final String? publishableKey;
  final SupabaseClient? client;
  final bool ownsInitializedInstance;
  bool _disposed = false;

  bool get isConfigured => client != null;

  static Future<SupabaseClientService> fromEnvironment() async {
    final rawUrl = const String.fromEnvironment('UNIRIDE_SUPABASE_URL').trim();
    final rawKey =
        const String.fromEnvironment('UNIRIDE_SUPABASE_PUBLISHABLE_KEY').trim();

    if (rawUrl.isEmpty || rawKey.isEmpty) {
      return SupabaseClientService._(
        url: rawUrl.isEmpty ? null : rawUrl,
        publishableKey: rawKey.isEmpty ? null : rawKey,
        client: null,
        ownsInitializedInstance: false,
      );
    }

    await Supabase.initialize(
      url: rawUrl,
      anonKey: rawKey,
      realtimeClientOptions: RealtimeClientOptions(
        logLevel: kReleaseMode ? null : RealtimeLogLevel.info,
      ),
    );

    return SupabaseClientService._(
      url: rawUrl,
      publishableKey: rawKey,
      client: Supabase.instance.client,
      ownsInitializedInstance: true,
    );
  }

  Future<void> dispose() async {
    if (_disposed || !ownsInitializedInstance || !isConfigured) return;
    _disposed = true;
    await Supabase.instance.dispose();
  }
}
