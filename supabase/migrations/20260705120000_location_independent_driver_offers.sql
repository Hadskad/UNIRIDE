-- Driver offers are now dispatched from the registered-driver directory.
-- Distance is unavailable because candidate selection no longer uses coordinates.
alter table internal.driver_offers
  alter column distance_meters drop not null;
