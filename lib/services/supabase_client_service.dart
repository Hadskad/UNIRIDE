import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:flutter/foundation.dart';

class SupabaseClientService {
  static const Duration defaultRealtimeTimeout = Duration(seconds: 20);

  SupabaseClientService._({
    required this.url,
    required this.publishableKey,
    required this.client,
    required this.ownsInitializedInstance,
    required this.realtimeTimeout,
  });

  final String? url;
  final String? publishableKey;
  final SupabaseClient? client;
  final bool ownsInitializedInstance;
  final Duration realtimeTimeout;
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
        realtimeTimeout: defaultRealtimeTimeout,
      );
    }

    // Give private-channel auth joins more headroom than the library default.
    await Supabase.initialize(
      url: rawUrl,
      anonKey: rawKey,
      realtimeClientOptions: RealtimeClientOptions(
        logLevel: kReleaseMode ? null : RealtimeLogLevel.info,
        timeout: defaultRealtimeTimeout,
      ),
    );

    return SupabaseClientService._(
      url: rawUrl,
      publishableKey: rawKey,
      client: Supabase.instance.client,
      ownsInitializedInstance: true,
      realtimeTimeout: defaultRealtimeTimeout,
    );
  }

  Future<void> dispose() async {
    if (_disposed || !ownsInitializedInstance || !isConfigured) return;
    _disposed = true;
    await Supabase.instance.dispose();
  }
}
