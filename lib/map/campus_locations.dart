import '../models/map_location.dart';

class CampusLocations {
  // Keep the default camera inside the exported MBTiles bounds.
  // (assets/mbtiles/unimaid-2.mbtiles metadata bounds: 13.178..13.217, 11.792..11.824)
  static const double defaultLatitude = 11.805586479508412;
  static const double defaultLongitude = 13.200066595094543;
  static const double defaultZoom = 16;

  static const List<MapLocation> locations = [
    MapLocation(id: 'campus_unimaid_quarters', name: 'Quarters', latitude: 11.81556705734327, longitude: 13.198506100561536),
    MapLocation(id: 'campus_park', name: 'Park', latitude: 11.799671521952714, longitude: 13.19489448208298),
    MapLocation(id: 'campus_complex', name: 'Complex', latitude: 11.811501437064111, longitude: 13.204300494794253),
    MapLocation(id: 'campus_nuga_hall', name: 'Nuga Hall', latitude: 11.800191352783788, longitude: 13.198494193735636),
    MapLocation(id: 'campus_senate', name: 'Senate building', latitude: 11.801857055305284, longitude: 13.192486257489582),
    MapLocation(id: 'campus_ict', name: 'ICT', latitude: 11.802647412215764, longitude: 13.196904450481922),
    MapLocation(id: 'campus_new_male_a', name: 'New Male A Hostel', latitude: 11.80037770327665, longitude: 13.204279051514254),
    MapLocation(id: 'campus_aisha_buhari', name: 'Aisha Buhari Hostel', latitude: 11.80517124840681, longitude: 13.207646932699504),
    MapLocation(id: 'campus_unimaid_garden', name: 'Unimaid Garden', latitude: 11.806867944372987, longitude: 13.19621416524352),
    MapLocation(id: 'campus_new_male_b', name: 'New Male B Hostel', latitude: 11.807985626169566, longitude: 13.202420293357987),
    MapLocation(id: 'campus_d_block', name: 'D Block Male Hostel', latitude: 11.804270378174687, longitude: 13.201012479168837),
    MapLocation(id: 'campus_clinic', name: 'Clinic', latitude: 11.80369045163252, longitude: 13.197639628987458),
    MapLocation(id: 'campus_central_mosque', name: 'Central Mosque', latitude: 11.806784723242572, longitude: 13.201783229628049),
  ];
}
