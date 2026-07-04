import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/models/ride_offer.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/driver_location_service.dart';
import 'package:uniride/services/driver_offers_polling_service.dart';
import 'package:uniride/services/driver_offers_realtime_service.dart';
import 'package:uniride/services/driver_request_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/ride_session_service.dart';
import 'package:uniride/services/supabase_client_service.dart';
import 'package:uniride/state/app_controller.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'foreground FCM still alerts when the offer is already visible from fallback, but not twice',
    () async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      final connectivity = ConnectivityService();
      final controller = AppController(
        storage: storage,
        connectivity: connectivity,
      );
      await controller.init();
      await controller.setUserType(UserType.rider);

      final rideSessionService = RideSessionService(storage: storage);
      await rideSessionService.init();

      final driverLocationService = DriverLocationService(
        apiBaseUri: null,
        storage: storage,
      );
      final driverRequestService = DriverRequestService(apiBaseUri: null);
      final fallbackPollingService = _FakeDriverOffersPollingService(
        controller: controller,
        driverLocationService: driverLocationService,
        driverRequestService: driverRequestService,
        rideSessionService: rideSessionService,
      );
      final offer = RideOffer(
        id: 'ride_1',
        pickupName: 'Female Hostel',
        pickupLat: 9.10,
        pickupLng: 7.40,
        destLat: 11.86,
        destLng: 13.17,
        destinationName: 'Library',
        offerId: 'offer_1',
        driverId: 'driver_1',
        eventId: 'offer.created:offer_1',
        notificationIdentity: 'offer_1',
      );
      fallbackPollingService.setOffers([offer]);

      final service = DriverOffersRealtimeService(
        supabase: await SupabaseClientService.fromEnvironment(),
        authBridge: null,
        controller: controller,
        rideSessionService: rideSessionService,
        fallbackPollingService: fallbackPollingService,
        connectivity: connectivity,
      );

      try {
        final first = service.shouldShowForegroundFcmOfferNotification(
          rideId: 'ride_1',
          offerId: 'offer_1',
          eventId: 'offer.created:offer_1',
          driverId: 'driver_1',
          notificationIdentity: 'offer_1',
          createdAt: DateTime.fromMillisecondsSinceEpoch(1780000000000),
        );
        final second = service.shouldShowForegroundFcmOfferNotification(
          rideId: 'ride_1',
          offerId: 'offer_1',
          eventId: 'offer.created:offer_1',
          driverId: 'driver_1',
          notificationIdentity: 'offer_1',
          createdAt: DateTime.fromMillisecondsSinceEpoch(1780000000000),
        );

        expect(first, isTrue);
        expect(second, isFalse);

        final metadata = service.deliveryMetadataForOffer(offer);
        expect(metadata, isNotNull);
        expect(metadata!.notifiedByFcmAt, isNotNull);
      } finally {
        service.dispose();
        fallbackPollingService.dispose();
        rideSessionService.dispose();
        connectivity.dispose();
        controller.dispose();
      }
    },
  );
}

class _FakeDriverOffersPollingService extends DriverOffersPollingService {
  _FakeDriverOffersPollingService({
    required super.controller,
    required super.driverLocationService,
    required super.driverRequestService,
    required super.rideSessionService,
  });

  List<RideOffer> _fakeOffers = const [];

  @override
  List<RideOffer> get offers => _fakeOffers;

  void setOffers(List<RideOffer> offers) {
    _fakeOffers = List<RideOffer>.unmodifiable(offers);
    notifyListeners();
  }
}
