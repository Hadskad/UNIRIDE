import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:firebase_auth/firebase_auth.dart';

import '../features/auth/auth_service.dart';
import '../features/auth/login_screen.dart';
import '../features/auth/role_selection_screen.dart';
import '../models/user_profile.dart';
import '../features/onboarding/profile_screen.dart';
import '../features/onboarding/user_type_screen.dart';
import '../features/rider/rider_home.dart';
import '../features/student/student_home.dart';
import '../state/app_controller.dart';

class UnirideShell extends StatelessWidget {
  const UnirideShell({super.key});

  @override
  Widget build(BuildContext context) {
    final controller = context.watch<AppController>();
    final authService = context.watch<AuthService?>();

    if (authService != null) {
      return StreamBuilder<User?>(
        stream: authService.authStateChanges(),
        builder: (context, snapshot) {
          if (snapshot.connectionState == ConnectionState.waiting && !snapshot.hasData) {
            return const _AuthLoading();
          }
          final user = snapshot.data;
          if (user == null) {
            return LoginScreen(authService: authService);
          }

          return StreamBuilder<UserDoc?>(
            stream: authService.watchUserDoc(user.uid),
            builder: (context, userDocSnapshot) {
              if (userDocSnapshot.connectionState == ConnectionState.waiting && !userDocSnapshot.hasData) {
                return const _AuthLoading();
              }
              final userDoc = userDocSnapshot.data;
              if (userDoc == null || !userDoc.isComplete) {
                return RoleSelectionScreen(
                  authService: authService,
                  user: user,
                  existingDoc: userDoc,
                );
              }

              final nextType = userDoc.role == AppRole.student ? UserType.student : UserType.rider;
              if (controller.userType != nextType ||
                  controller.profile?.id != user.uid ||
                  controller.profile?.name != userDoc.name ||
                  controller.profile?.phone != userDoc.phone ||
                  controller.profile?.plateNumber != userDoc.plateNumber) {
                WidgetsBinding.instance.addPostFrameCallback((_) {
                  controller.hydrateFromRemote(
                    type: nextType,
                    profile: UserProfile(
                      id: user.uid,
                      name: userDoc.name,
                      phone: userDoc.phone,
                      plateNumber: userDoc.plateNumber,
                    ),
                  );
                });
              }

              return _AuthedShell(controller: controller);
            },
          );
        },
      );
    }

    return _AuthedShell(controller: controller);
  }
}

class _AuthLoading extends StatelessWidget {
  const _AuthLoading();

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      body: Center(
        child: SizedBox(
          width: 32,
          height: 32,
          child: CircularProgressIndicator(),
        ),
      ),
    );
  }
}

class _AuthedShell extends StatelessWidget {
  const _AuthedShell({required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    if (controller.userType == null) {
      return const UserTypeScreen();
    }

    if (controller.profile == null) {
      return const ProfileScreen();
    }

    switch (controller.userType!) {
      case UserType.student:
        return const StudentHome();
      case UserType.rider:
        return const RiderHome();
    }
  }
}
