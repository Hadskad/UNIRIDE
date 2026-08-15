import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';

import 'auth_scaffold.dart';
import 'auth_service.dart';

class DriverAccountRequestStatusScreen extends StatefulWidget {
  const DriverAccountRequestStatusScreen({
    super.key,
    required this.authService,
    required this.user,
    required this.initialRequest,
  });

  final AuthService authService;
  final User user;
  final DriverAccountCreationRequest initialRequest;

  @override
  State<DriverAccountRequestStatusScreen> createState() =>
      _DriverAccountRequestStatusScreenState();
}

class _DriverAccountRequestStatusScreenState
    extends State<DriverAccountRequestStatusScreen> {
  late Stream<DriverAccountCreationRequest?> _requestStream;

  @override
  void initState() {
    super.initState();
    _resetStream();
  }

  void _resetStream() {
    _requestStream = widget.authService.watchDriverAccountCreationRequest(
      widget.user.uid,
    );
  }

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<DriverAccountCreationRequest?>(
      stream: _requestStream,
      initialData: widget.initialRequest,
      builder: (context, snapshot) {
        final request = snapshot.data ?? widget.initialRequest;
        final approved =
            request.status == DriverAccountCreationRequestStatus.approved;
        final streamFailed = snapshot.hasError;

        return AuthScaffold(
          title: 'Driver account review',
          subtitle: approved
              ? 'Your approval is being finalized.'
              : 'Your request is waiting for an administrator.',
          actions: [
            TextButton(
              onPressed: widget.authService.signOut,
              child: const Text('Sign out'),
            ),
          ],
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Icon(
                approved ? Icons.verified_outlined : Icons.hourglass_top,
                size: 48,
                color: Colors.white,
              ),
              const SizedBox(height: 20),
              Text(
                approved
                    ? 'Finalizing your Driver account.'
                    : 'Processing your Driver account creation.',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.titleLarge?.copyWith(
                  color: Colors.white,
                  fontWeight: FontWeight.w700,
                ),
              ),
              const SizedBox(height: 12),
              Text(
                approved
                    ? 'Keep this screen open or sign in again shortly. Access opens only after your Driver profile and role are ready.'
                    : 'You can sign in to check this status. Driver access remains unavailable until an administrator approves the request.',
                textAlign: TextAlign.center,
                style: Theme.of(
                  context,
                ).textTheme.bodyMedium?.copyWith(color: Colors.white70),
              ),
              if (streamFailed) ...[
                const SizedBox(height: 20),
                Text(
                  'Status updates are temporarily unavailable.',
                  textAlign: TextAlign.center,
                  style: Theme.of(
                    context,
                  ).textTheme.bodyMedium?.copyWith(color: Colors.amberAccent),
                ),
                const SizedBox(height: 12),
                OutlinedButton(
                  onPressed: () => setState(_resetStream),
                  child: const Text('Retry status updates'),
                ),
              ],
              const SizedBox(height: 20),
              OutlinedButton(
                onPressed: widget.authService.signOut,
                child: const Text('Sign out'),
              ),
            ],
          ),
        );
      },
    );
  }
}
