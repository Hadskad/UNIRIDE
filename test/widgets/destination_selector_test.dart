import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/map_location.dart';
import 'package:uniride/widgets/destination_selector.dart';

void main() {
  testWidgets('updates sheet destinations when provided list changes', (
    tester,
  ) async {
    Widget build(List<MapLocation> destinations) {
      return MaterialApp(
        home: Scaffold(
          body: DestinationSelector(
            selected: null,
            destinations: destinations,
            onSelected: (_) {},
          ),
        ),
      );
    }

    await tester.pumpWidget(
      build(const [
        MapLocation(id: 'old', name: 'Old Library', latitude: 1, longitude: 1),
      ]),
    );

    await tester.tap(find.text('Tap to choose'));
    await tester.pumpAndSettle();

    expect(find.text('Old Library'), findsOneWidget);
    expect(find.text('New Library'), findsNothing);

    await tester.tap(find.text('Old Library'));
    await tester.pumpAndSettle();

    await tester.pumpWidget(
      build(const [
        MapLocation(id: 'new', name: 'New Library', latitude: 2, longitude: 2),
      ]),
    );

    await tester.tap(find.text('Tap to choose'));
    await tester.pumpAndSettle();

    expect(find.text('Old Library'), findsNothing);
    expect(find.text('New Library'), findsOneWidget);
  });
}
