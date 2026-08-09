import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../models/map_location.dart';
import 'selection_field.dart';
import 'state_panel.dart';

class DestinationSelector extends StatefulWidget {
  const DestinationSelector({
    super.key,
    required this.selected,
    required this.onSelected,
    this.destinations,
    this.assetPath = 'assets/data/destination_hubs.json',
    this.fieldIconExtent = 50,
    this.fieldVerticalPadding = 12,
    this.fieldIconSize = 25,
    this.fieldLabelFontSize = 14,
    this.fieldValueFontSize = 16,
  });

  final MapLocation? selected;
  final ValueChanged<MapLocation> onSelected;
  final List<MapLocation>? destinations;
  final String assetPath;
  final double fieldIconExtent;
  final double fieldVerticalPadding;
  final double fieldIconSize;
  final double fieldLabelFontSize;
  final double fieldValueFontSize;

  @override
  State<DestinationSelector> createState() => _DestinationSelectorState();
}

class _DestinationSelectorState extends State<DestinationSelector> {
  List<MapLocation>? _destinations;

  @override
  void initState() {
    super.initState();
    _syncDestinationsFromWidget();
  }

  @override
  void didUpdateWidget(covariant DestinationSelector oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.destinations != widget.destinations ||
        oldWidget.assetPath != widget.assetPath) {
      _syncDestinationsFromWidget();
    }
  }

  void _syncDestinationsFromWidget() {
    final provided = widget.destinations;
    if (provided != null) {
      _destinations = List<MapLocation>.unmodifiable(provided);
      return;
    }

    _destinations = null;
    _load();
  }

  Future<void> _load() async {
    final assetPath = widget.assetPath;
    try {
      final raw = await rootBundle.loadString(assetPath);
      final decoded = jsonDecode(raw);
      if (decoded is! List) return;
      final items = decoded
          .whereType<Map>()
          .map((m) => _parse(m.cast<String, dynamic>()))
          .where((l) => l.id.trim().isNotEmpty && l.name.trim().isNotEmpty)
          .toList();
      if (!mounted ||
          widget.destinations != null ||
          widget.assetPath != assetPath) {
        return;
      }
      setState(() => _destinations = items);
    } catch (_) {
      if (!mounted ||
          widget.destinations != null ||
          widget.assetPath != assetPath) {
        return;
      }
      setState(() => _destinations = const []);
    }
  }

  @override
  Widget build(BuildContext context) {
    final selected = widget.selected;
    final destinations = _destinations;
    final enabled = destinations != null;
    final value = selected?.name ?? '';

    return SelectionField(
      icon: Icons.flag,
      label: 'Destination',
      value: value,
      enabled: enabled,
      onTap: enabled ? () => _openSheet(context) : null,
      iconExtent: widget.fieldIconExtent,
      verticalPadding: widget.fieldVerticalPadding,
      iconSize: widget.fieldIconSize,
      labelFontSize: widget.fieldLabelFontSize,
      valueFontSize: widget.fieldValueFontSize,
      trailing: enabled
          ? null
          : const SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator(strokeWidth: 2),
            ),
    );
  }

  Future<void> _openSheet(BuildContext context) async {
    final destinations = _destinations;
    if (destinations == null) return;

    final selected = await showModalBottomSheet<MapLocation>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (context) {
        if (destinations.isEmpty) {
          return SafeArea(
            child: StatePanel(
              icon: Icons.flag_outlined,
              title: 'No destinations found',
              message:
                  'Destination hubs are missing or failed to load on this device.',
              action: TextButton(
                onPressed: () => Navigator.of(context).pop(),
                child: const Text('Close'),
              ),
            ),
          );
        }

        return _DestinationSearchSheet(
          destinations: destinations,
          selectedId: widget.selected?.id,
        );
      },
    );

    if (!context.mounted || selected == null) return;
    widget.onSelected(selected);
  }

  MapLocation _parse(Map<String, dynamic> json) {
    final lat = (json['lat'] as num?)?.toDouble() ?? 0;
    final lng = (json['lng'] as num?)?.toDouble() ?? 0;
    return MapLocation(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? '').toString(),
      latitude: lat,
      longitude: lng,
    );
  }
}

class _DestinationSearchSheet extends StatefulWidget {
  const _DestinationSearchSheet({
    required this.destinations,
    required this.selectedId,
  });

  final List<MapLocation> destinations;
  final String? selectedId;

  @override
  State<_DestinationSearchSheet> createState() =>
      _DestinationSearchSheetState();
}

class _DestinationSearchSheetState extends State<_DestinationSearchSheet> {
  final _controller = TextEditingController();

  @override
  Widget build(BuildContext context) {
    final query = _controller.text.trim().toLowerCase();
    final filtered = query.isEmpty
        ? widget.destinations
        : widget.destinations
              .where((d) => d.name.toLowerCase().contains(query))
              .toList();

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(
          left: 16,
          right: 16,
          bottom: MediaQuery.of(context).viewInsets.bottom,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 6),
            TextField(
              controller: _controller,
              decoration: const InputDecoration(
                prefixIcon: Icon(Icons.search),
                hintText: 'Search lecture/exam venues',
              ),
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: 12),
            Flexible(
              child: ListView.separated(
                shrinkWrap: true,
                itemCount: filtered.length,
                separatorBuilder: (_, __) => const Divider(height: 1),
                itemBuilder: (context, index) {
                  final d = filtered[index];
                  final isSelected = d.id == widget.selectedId;
                  return ListTile(
                    leading: Icon(
                      isSelected ? Icons.check_circle : Icons.place,
                    ),
                    title: Text(d.name),
                    onTap: () => Navigator.of(context).pop(d),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }
}
