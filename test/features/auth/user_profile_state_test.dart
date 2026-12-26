import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/auth/auth_service.dart';

void main() {
  group('UserProfileState', () {
    test('treats cached missing user doc as loading', () {
      final state = UserProfileState.fromFirestoreData(
        uid: 'user_1',
        exists: false,
        data: null,
        isFromCache: true,
      );

      expect(state.status, UserProfileStatus.loading);
      expect(state.isFromCache, isTrue);
      expect(state.doc, isNull);
    });

    test('treats server-confirmed missing user doc as missing', () {
      final state = UserProfileState.fromFirestoreData(
        uid: 'user_1',
        exists: false,
        data: null,
        isFromCache: false,
      );

      expect(state.status, UserProfileStatus.missing);
      expect(state.isFromCache, isFalse);
      expect(state.doc, isNull);
    });

    test('treats cached incomplete user doc as loading', () {
      final state = UserProfileState.fromFirestoreData(
        uid: 'user_1',
        exists: true,
        data: const {'name': 'Ada', 'phone': '+2348000000000'},
        isFromCache: true,
      );

      expect(state.status, UserProfileStatus.loading);
      expect(state.doc, isNull);
    });

    test('uses cached complete student user doc for optimistic routing', () {
      final state = UserProfileState.fromFirestoreData(
        uid: 'user_1',
        exists: true,
        data: const {
          'name': 'Ada',
          'phone': '+2348000000000',
          'role': 'student',
        },
        isFromCache: true,
      );

      expect(state.status, UserProfileStatus.complete);
      expect(state.isFromCache, isTrue);
      expect(state.doc?.uid, 'user_1');
      expect(state.doc?.role, AppRole.student);
    });

    test('uses cached complete rider user doc for optimistic routing', () {
      final state = UserProfileState.fromFirestoreData(
        uid: 'user_1',
        exists: true,
        data: const {
          'name': 'Ada',
          'phone': '+2348000000000',
          'role': 'rider',
          'plateNumber': 'ABC-123',
        },
        isFromCache: true,
      );

      expect(state.status, UserProfileStatus.complete);
      expect(state.isFromCache, isTrue);
      expect(state.doc?.role, AppRole.rider);
      expect(state.doc?.plateNumber, 'ABC-123');
    });

    test('treats server-confirmed incomplete user doc as incomplete', () {
      final state = UserProfileState.fromFirestoreData(
        uid: 'user_1',
        exists: true,
        data: const {'name': 'Ada', 'phone': '+2348000000000'},
        isFromCache: false,
      );

      expect(state.status, UserProfileStatus.incomplete);
      expect(state.doc, isNull);
    });

    test('parses a complete user doc and claims sync metadata', () {
      final state = UserProfileState.fromFirestoreData(
        uid: 'user_1',
        exists: true,
        data: const {
          'name': 'Ada',
          'phone': '+2348000000000',
          'role': 'student',
          'claimsSync': {'state': 'synced'},
        },
        isFromCache: false,
      );

      expect(state.status, UserProfileStatus.complete);
      expect(state.doc?.uid, 'user_1');
      expect(state.doc?.role, AppRole.student);
      expect(state.claimsSync?.isSynced, isTrue);
    });

    test('malformed optional fields fail closed without throwing', () {
      final state = UserProfileState.fromFirestoreData(
        uid: 'user_1',
        exists: true,
        data: const {
          'name': 'Ada',
          'phone': '+2348000000000',
          'role': 'rider',
          'plateNumber': 12345,
          'claimsSync': {'state': 1, 'errorMessage': <String>[]},
        },
        isFromCache: false,
      );

      expect(state.status, UserProfileStatus.incomplete);
      expect(state.doc?.plateNumber, isNull);
      expect(state.claimsSync?.state, isNull);
      expect(state.claimsSync?.errorMessage, isNull);
    });
  });
}
